---
title: Pipeline Unggah Media Ulasan (Foto & Multipart Video)
module: review-module
doc_type: explanation
status: stable
owner: "@team-review"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/review/controller/review-media.controller.ts
  - src/core/infrastructure/file-gateway/file-uploader.service.ts
  - src/core/infrastructure/file-gateway/file-gateway.adapter.ts
  - src/core/infrastructure/file-gateway/media-upload.policy.ts
  - src/core/infrastructure/file-gateway/media-upload-rate-limiter.service.ts
  - src/modules/review/review.module.ts
  - src/prisma/review/schema.prisma
  - src/main.ts
---

# Pipeline Unggah Media Ulasan (Foto & Multipart Video)

Dokumen ini menjelaskan arsitektur unggah lampiran ulasan pada `ReviewMediaController` (`/api/v1/reviews/:reviewId/media/*`), meliputi unggah foto sinkron menuju File Gateway (optimasi WebP 1920×1080), alur 4 langkah **Multipart Video Upload** (initiate → upload part langsung atau melalui proxy monolith untuk melewati kendala CORS `ETag` MinIO → complete idempoten / abort) dengan potongan 5 MB dan sesi `VideoUploadSession` 24 jam, penghapusan metadata media, serta audit celah keamanan dan validasi pada implementasi saat ini.

---

## 1. Konteks, Aktor & Prakondisi

- **Tujuan Bisnis**: Memberikan bukti visual autentik (foto dan video *unboxing*) pada ulasan pembeli agar meningkatkan kepercayaan calon pembeli, dengan mekanisme *chunked multipart upload* (5 MB per bagian) agar unggahan video beresolusi tinggi tetap stabil di jaringan seluler Indonesia.
- **Aktor Terlibat**:
  - **Customer (Pemilik Ulasan)**: Mengunggah foto, menginisiasi/mengirim chunk/menyelesaikan/membatalkan unggahan video, atau menghapus media dari ulasannya.
  - **`ReviewMediaController`**: Endpoint REST `/api/v1/reviews/:reviewId/media/*` berproteksi `JwtAuthGuard`.
  - **`FileUploaderService` & `FileGatewayAdapter`**: Terdaftar di `ReviewModule` dengan `FileGatewayModule.register('REVIEW_FILE_GATEWAY_TOKEN')` untuk berkomunikasi ke layanan File Gateway eksternal (MinIO/S3).
  - **`ReviewPrismaService`**: Menyimpan metadata media (`review_media`) dan state sesi unggah video (`video_upload_sessions`).
- **Prakondisi**:
  - Ulasan (`reviewId`) sudah dibuat terlebih dahulu melalui `POST /api/v1/reviews` (*review-first architecture*) dan `review.userId === req.user.userId`.
  - Environment variable `FILE_GATEWAY_BASE_URL` dan `REVIEW_FILE_GATEWAY_TOKEN` telah terkonfigurasi.
  - Plugin `@fastify/multipart` terdaftar global di `src/main.ts` dengan batas `fileSize: 50 * 1024 * 1024` (50 MB).

---

## 2. Diagram Alur (Sequence Diagram)

```mermaid
sequenceDiagram
    autonumber
    actor Buyer as Customer (Storefront B2C)
    participant Ctrl as ReviewMediaController (JwtAuthGuard)
    participant Up as FileUploaderService
    participant FG as File Gateway (MinIO/S3)
    participant DB as ReviewPrismaService (PostgreSQL)

    Note over Buyer,DB: Jalur A — Unggah Foto Ulasan (POST /api/v1/reviews/:reviewId/media/photo)
    Buyer->>Ctrl: POST /media/photo (multipart/form-data)
    Ctrl->>DB: review.findUnique({ where: { id: reviewId } }) + cek userId
    Ctrl->>Up: uploadImageFromRequest(req, "reviews/{reviewId}/photos")
    Up->>FG: POST /files/upload (Bearer REVIEW_FILE_GATEWAY_TOKEN)
    FG-->>Up: { file_id, public_url } (WebP 1920x1080)
    Ctrl->>DB: reviewMedia.create({ reviewId, type: "IMAGE", url, fileId })
    Ctrl-->>Buyer: 201 Created (ResponseInterceptor Envelope)

    Note over Buyer,DB: Jalur B — Multipart Video Upload 4 Langkah (Chunk 5 MB, Sesi 24 Jam)
    Buyer->>Ctrl: 1. POST /media/video/initiate { fileName, mimeType, fileSize }
    Ctrl->>DB: Cek kepemilikan review
    Ctrl->>Up: initiateVideoUpload(fileName, mimeType, fileSize, "reviews/{reviewId}/videos")
    Up->>FG: POST /files/video/multipart/initiate
    FG-->>Up: { upload_id, file_path, parts? }
    Ctrl->>DB: videoUploadSession.create(status: INITIATED, expiresAt: now + 24h)
    Ctrl-->>Buyer: 201 Created { sessionId, uploadId, filePath, parts[], totalParts, expiresAt }

    loop Untuk setiap chunk 5 MB (partNumber 1..totalParts)
        alt Mode Proxy Monolith (melewati kendala CORS ETag MinIO)
            Buyer->>Ctrl: 2a. POST /media/video/part (multipart: sessionId, partNumber, file)
            Ctrl->>DB: Validasi session (INITIATED/UPLOADING) → update UPLOADING
            Ctrl->>Up: uploadVideoPart(uploadId, filePath, partNumber, chunkBuffer)
            Up->>FG: POST /files/video/multipart/part (timeout 120s)
            FG-->>Up: { part_number, etag }
            Ctrl-->>Buyer: 201 Created { partNumber, etag }
        else Mode Direct PUT (jika presigned uploadUrl tersedia & CORS mengizinkan)
            Buyer->>FG: 2b. PUT presigned uploadUrl (binary chunk)
            FG-->>Buyer: 200 OK (Header ETag)
        end
    end

    alt Semua part berhasil diunggah
        Buyer->>Ctrl: 3. POST /media/video/complete { sessionId, parts[], thumbnail?, duration? }
        Ctrl->>DB: Cek session (jika COMPLETED + publicUrl → return idempoten)
        Ctrl->>DB: videoUploadSession.update(status: COMPLETING)
        Ctrl->>Up: completeVideoUpload(uploadId, filePath, ..., mappedParts)
        Up->>FG: POST /files/video/multipart/complete (timeout 120s)
        FG-->>Up: { file_id, public_url }
        Ctrl->>DB: $transaction: reviewMedia.create(VIDEO) + session.update(COMPLETED)
        Ctrl-->>Buyer: 201 Created { id, url, thumbnail, fileId, sessionId }
    else Pengguna membatalkan unggahan
        Buyer->>Ctrl: 4. POST /media/video/abort { sessionId }
        Ctrl->>Up: abortVideoUpload(uploadId, filePath)
        Up->>FG: POST /files/video/multipart/abort
        Ctrl->>DB: videoUploadSession.update(status: ABORTED)
        Ctrl-->>Buyer: 201 Created (Sesi dibatalkan)
    end
```

---

## 3. Tahapan Eksekusi & Aturan Bisnis

### 3.1 Unggah Foto (`POST /api/v1/reviews/:reviewId/media/photo`)

1. `ReviewMediaController.uploadPhoto()` memverifikasi keberadaan `Review` (`404 REVIEW_NOT_FOUND`) dan kepemilikan `review.userId === req.user.userId` (`403 FORBIDDEN`).
2. Memanggil `FileUploaderService.uploadImageFromRequest(req, "reviews/${reviewId}/photos")` tanpa argumen `options`.
3. `FileUploaderService` memeriksa `req.isMultipart()`, membaca 1 file via `req.file()`, memeriksa `data.mimetype.startsWith('image/')`, membaca buffer penuh via `data.toBuffer()`, lalu meneruskannya ke `FileGatewayAdapter.uploadFile()` (`POST ${baseUrl}/files/upload`, timeout 60 detik). File Gateway melakukan optimasi gambar (konversi WebP hingga resolusi 1920×1080) dan mengembalikan `public_url` serta `file_id`.
4. Controller menyimpan baris baru di `review_media` dengan `type: 'IMAGE'` dan mengembalikan payload media.

### 3.2 Multipart Video Upload 4 Langkah (`video/initiate`, `video/part`, `video/complete`, `video/abort`)

| Langkah | Endpoint | Perubahan `VideoUploadSession.status` | Perilaku Kunci |
|---|---|---|---|
| **1. Initiate** | `POST /api/v1/reviews/:reviewId/media/video/initiate` | `→ INITIATED` | Wajib `fileName`, `mimeType` (`video/*`), `fileSize`. Hitung `totalParts = Math.ceil(fileSize / (5 * 1024 * 1024))`. TTL sesi 24 jam (`expiresAt = now + 24h`). Jika File Gateway tidak mengembalikan array `parts`, controller men-generate fallback `[{ partNumber: 1..N, uploadUrl: '' }]` secara deterministik agar loop chunk di frontend tetap berjalan. |
| **2. Upload Part (Proxy)** | `POST /api/v1/reviews/:reviewId/media/video/part` | `INITIATED → UPLOADING` | Menerima `multipart/form-data` berisi field `sessionId`, `partNumber`, dan file chunk. Mem-proxy chunk melalui Monolith ke File Gateway `/files/video/multipart/part` (timeout 120s) dan mengembalikan `{ partNumber, etag }`. Jalur proxy ini menyelesaikan masalah klasik browser yang memblokir pembacaan header `ETag` dari direct PUT ke MinIO akibat kebijakan CORS `Access-Control-Expose-Headers`. |
| **3. Complete** | `POST /api/v1/reviews/:reviewId/media/video/complete` | `→ COMPLETING → COMPLETED` (atau `FAILED`) | **Idempotent Recovery**: Jika `session.status === 'COMPLETED' && session.publicUrl`, controller mencari `reviewMedia` eksisting dan langsung mengembalikan sukses tanpa memanggil File Gateway ulang. Jika belum, mapping `partNumber → part_number`, panggil File Gateway `/complete` (timeout 120s), lalu simpan `ReviewMedia` (`VIDEO`) + update `session` menjadi `COMPLETED` di dalam `prisma.$transaction()`. Bila terjadi error, status sesi diubah menjadi `FAILED` beserta `failReason`. |
| **4. Abort** | `POST /api/v1/reviews/:reviewId/media/video/abort` | `→ ABORTED` | Memanggil `uploaderService.abortVideoUpload(session.uploadId, session.filePath)` agar part sementara di MinIO/S3 dibersihkan, lalu memperbarui `session.status = 'ABORTED'`. |

### 3.3 Penghapusan Media (`DELETE /api/v1/reviews/:reviewId/media/:mediaId`)

1. Memeriksa keberadaan `review` (beserta relasi `media`) dan kepemilikan `review.userId === req.user.userId` (`403 FORBIDDEN`).
2. Memeriksa batas waktu edit: `if (review.editableUntil && review.editableUntil < now)` → `400 BAD_REQUEST` (*"Waktu edit sudah berakhir."*).
3. Memeriksa keberadaan `mediaId` dalam `review.media` (`404 NOT_FOUND`).
4. Menghapus baris dari tabel `review_media` via `prisma.reviewMedia.delete()`.

> [!WARNING] Implementation Note
> Audit kode `ReviewMediaController` dan `FileUploaderService` menemukan sejumlah celah keamanan dan operasional kritis yang wajib diketahui developer:
>
> 1. **Legacy `uploadImageFromRequest()` Rentan Stored XSS (`image/svg+xml`) & Tanpa Rate Limit**: `uploadPhoto()` memanggil metode legacy `uploadImageFromRequest(req, folder)` (bukan `uploadWithPolicy()` yang sudah digunakan modul User dan Vendor). Akibatnya:
>    - Pemeriksaan hanya `data.mimetype.startsWith('image/')`, sehingga file berbahaya **`image/svg+xml`** (vektor *Stored XSS* jika dibuka langsung dari URL publik) diizinkan lewat.
>    - **Zero magic-byte verification** (`verifyFileMagicBytes` tidak dijalankan) dan **zero dimension check** (`parseImageDimensions` tidak dijalankan — rentan *decompression bomb*).
>    - Tidak ada `maxFileSizeBytes` khusus foto; ukuran file hanya dibatasi batas global Fastify **50 MB** (`src/main.ts`), dan tidak ada panggilan ke `MediaUploadRateLimiter` (`ratelimit:media-upload:{userId}`).
> 2. **Tidak Ada Batas Jumlah Media di Backend**: Target UX produk adalah maksimal **5 foto dan 1 video per ulasan**, tetapi `ReviewMediaController` sama sekali tidak menghitung jumlah `review_media` eksisting sebelum menyimpan foto atau menginisiasi video baru. Klien dapat mengunggah ratusan foto/video ke satu ulasan.
> 3. **`initiateVideoUpload()` Tanpa Batas `fileSize` (Memory / Storage DoS)**: Endpoint hanya memeriksa truthiness `!body.fileSize`, tanpa validasi tipe angka positif atau batas maksimum ukuran video (misalnya 100 MB). Klien jahat dapat mengirim `fileSize: 999_999_999_999`, sehingga `totalParts = Math.ceil(fileSize / 5MB)` menghasilkan array fallback `mappedParts` berisi ratusan ribu objek dan memicu **OOM (Out-of-Memory) crash** pada proses Node.js.
> 4. **Unggah Foto & Video Tidak Memeriksa `editableUntil`, `editCount`, maupun `review.status`**: Berbeda dengan `deleteMedia()` yang memeriksa `editableUntil`, endpoint `uploadPhoto()`, `initiateVideoUpload()`, `uploadVideoPart()`, dan `completeVideoUpload()` **tidak** memeriksa apakah masa edit 30 hari sudah habis, apakah kuota edit 1× sudah terpakai (`editCount >= 1`), atau apakah ulasan telah disembunyikan/dihapus Admin (`HIDDEN`/`DELETED`).
> 5. **`uploadVideoPart()` Tidak Memvalidasi `expiresAt` dan Rentang `partNumber`**: Endpoint hanya memeriksa `status === 'INITIATED' || status === 'UPLOADING'`. Sesi yang sudah lewat `expiresAt` (sebelum cron tiap jam berjalan) masih bisa menerima part, dan `partNumber` tidak divalidasi harus berada pada `1 <= partNumber <= session.totalParts` (nilai negatif atau di luar rentang tetap diteruskan ke File Gateway).
> 6. **`completeVideoUpload()` Rentan Null `sessionId` & Concurrent Double-Complete**:
>    - Jika `body.sessionId` kosong/`undefined`, `prisma.videoUploadSession.findUnique({ where: { id: undefined } })` melempar `PrismaClientValidationError` (**HTTP 500**), bukan `400 BAD_REQUEST`.
>    - Tidak ada guard untuk `session.status === 'COMPLETING'` atau transisi atomik *compare-and-swap* (`updateMany where status in ['INITIATED', 'UPLOADING']`). Dua request `/video/complete` paralel dapat sama-sama masuk ke blok `try`, memanggil File Gateway dua kali, dan menciptakan baris `ReviewMedia` duplikat atau memicu salah satunya gagal lalu menimpa status sesi yang sudah selesai menjadi `FAILED`!
> 7. **`deleteMedia()` Sengaja Melewati Penghapusan Fisik di File Gateway**: Sesuai komentar di `review-media.controller.ts` baris 407–408, penghapusan media hanya menghapus baris PostgreSQL tanpa memanggil `FileGatewayAdapter.deleteFile(media.fileId)`. File fisik tetap tersimpan di MinIO/S3 (*orphan file*). Selain itu, `deleteMedia()` juga tidak memeriksa `editCount >= 1` atau `review.status`.

---

## 4. Matriks Edge Cases, Kegagalan & Rollback

| Skenario / Edge Case | Perilaku Sistem | HTTP Status & `error.code` | Dampak / Rollback |
|---|---|---|---|
| Upload foto non-multipart atau tanpa file | `FileUploaderService` melempar Nest `BadRequestException` | `400 VALIDATION_ERROR` | Tidak ada panggilan ke File Gateway atau DB. |
| Upload foto melebihi 50 MB | Ditolak oleh `@fastify/multipart` global limit | `413` / `500` (tergantung error Fastify) | Stream dihentikan; tidak ada baris `ReviewMedia`. |
| File Gateway timeout (60s foto / 120s part & complete) | `FileGatewayAdapter` melempar `InternalServerErrorException`; khusus `complete`, `session.status` di-set `FAILED` | `500 INTERNAL_SERVER_ERROR` | Pada `complete`, `failReason` tercatat di `video_upload_sessions`; part di MinIO dibersihkan manual atau via cron jika belum `FAILED`. |
| Retry `POST /video/complete` setelah sesi sudah `COMPLETED` | Jalur *idempotent recovery* menemukan `reviewMedia` eksisting | `201 Created` | Mengembalikan data video yang sama tanpa memanggil File Gateway ulang. |
| `POST /video/complete` pada sesi `ABORTED` | Ditolak secara eksplisit oleh controller | `400 BAD_REQUEST` | Tidak ada panggilan ke File Gateway. |
| `POST /video/complete` tanpa `parts` atau `parts: []` | Ditolak oleh validasi array kosong | `400 BAD_REQUEST` | Status sesi tidak berubah. |
| `POST /video/part` untuk sesi milik user lain atau `reviewId` berbeda | Ditolak oleh cek `session.userId !== userId || session.reviewId !== reviewId` | `403 FORBIDDEN` | Chunk tidak diteruskan ke File Gateway. |
| `DELETE /:mediaId` setelah 30 hari (`editableUntil < now`) | Ditolak sebelum menghapus baris | `400 BAD_REQUEST` | Metadata media tetap utuh. |
| Klien mengirim `POST /video/abort` saat upload gagal di tengah jalan | File Gateway membatalkan multipart upload di S3/MinIO, DB set `ABORTED` | `201 Created` | Ruang penyimpanan sementara di MinIO langsung dibebaskan. |

---

## 5. Concurrency & Race Conditions

1. **Upload Banyak Part Paralel (`POST /video/part`)**:
   - Frontend biasanya mengunggah 2–3 chunk secara paralel untuk mempercepat waktu upload. Saat `session.status === 'INITIATED'`, beberapa part awal dapat sama-sama mengeksekusi `videoUploadSession.update({ data: { status: 'UPLOADING' } })`. Operasi ini aman dan idempoten karena hanya menetapkan nilai enum yang sama (`UPLOADING`), serta tiap `partNumber` berdiri sendiri di S3/MinIO.
2. **Concurrent Double-Complete (`POST /video/complete`)**:
   - **Rentan**: Tidak ada *optimistic locking* saat transisi ke `COMPLETING`. Request A dan B bisa sama-sama melewati cek `status === 'COMPLETED'`, lalu keduanya memanggil `completeVideoUpload()` di File Gateway. Request A sukses dan menulis `COMPLETED`, sementara Request B kemungkinan ditolak File Gateway (`NoSuchUpload`) lalu masuk blok `catch` dan menimpa status sesi yang sudah berhasil menjadi `FAILED`!
   - **Mitigasi Rekomendasi**: Gunakan `updateMany({ where: { id: sessionId, status: { in: ['INITIATED', 'UPLOADING'] } }, data: { status: 'COMPLETING' } })` dan tolak request paralel jika `count === 0`.
3. **Interaksi dengan Cron Pembersihan Sesi Tiap Jam**:
   - Jika unggahan video berlangsung melewati batas 24 jam, `ReviewScheduler.cleanupExpiredVideoSessions()` dapat membatalkan `uploadId` di File Gateway dan menghapus baris `video_upload_sessions` di tengah proses upload part berikutnya.

---

## 6. Observability, Audit & Domain Events

- **Audit Log**: Progres dan kegagalan unggah video terlacak pada tabel `video_upload_sessions` (`status`, `failReason`, `completedParts`, `fileId`, `publicUrl`, `expiresAt`).
- **Domain Events**: `ReviewMediaController` **tidak** memancarkan event `EventEmitter2` apa pun saat foto/video ditambahkan atau dihapus.
- **Sinyal Monitoring**:
  - Pantau jumlah baris `video_upload_sessions` berstatus `FAILED` dan `COMPLETING` yang macet (*stuck sessions*) — cron pembersihan saat ini hanya membersihkan `INITIATED` dan `UPLOADING` (lihat [Pengingat Ulasan & Cron Pembersihan](./reminders-and-cleanup-schedulers.md)).
  - Pantau log error `FileGatewayAdapter` (*"Gagal mengunggah file/part ke File Gateway"*) dan penggunaan memori heap Node.js terhadap potensi lonjakan payload `fileSize` besar pada `/video/initiate`.

---

## 7. Referensi Silang

- Prasyarat pembuatan ulasan: [Pembuatan & Penyuntingan Ulasan](./create-and-edit-review.md)
- Pembersihan sesi video kadaluwarsa: [Pengingat Ulasan & Cron Pembersihan](./reminders-and-cleanup-schedulers.md)
- Kontrak API Media Ulasan: [Review Media Upload API](../30-api-reference/review-media-upload.md)
- Panduan Integrasi Media & Event: [Integrasi Review Media & Events](../50-guides/integrating-review-media-and-events.md)
- Kontrol Keamanan Upload: [Security Controls](../40-security/security-controls.md)
- UX Media di Storefront: [B2C Product Reviews & Media UX](../60-frontend-integration/b2c-product-reviews-and-media-ux.md)
- Sejarah Evolusi Proxy & Multipart: [2026 Review Media Multipart & Proxy Evolution](../99-history/2026-review-media-multipart-and-proxy-evolution.md)
