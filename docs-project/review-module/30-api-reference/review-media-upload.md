---
title: API Unggah Media Foto & Video Multipart (ReviewMediaController)
module: review-module
doc_type: reference
status: stable
owner: "@team-review"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/review/controller/review-media.controller.ts
  - src/core/infrastructure/file-gateway/file-uploader.service.ts
  - src/core/infrastructure/file-gateway/file-gateway.adapter.ts
  - src/core/infrastructure/file-gateway/file-gateway.module.ts
  - src/modules/review/review.module.ts
  - src/main.ts
  - .env.example
---

# API Unggah Media Foto & Video Multipart (`ReviewMediaController`)

Dokumen ini mendokumentasikan seluruh **6 endpoint** pada `ReviewMediaController` (`@Controller('reviews/:reviewId/media')`) untuk mengunggah foto ulasan, menjalankan siklus unggah video *multipart* 4-langkah (*initiate → part → complete / abort*), serta menghapus catatan media ulasan.

---

## Arsitektur Upstream & Pemetaan File Gateway

`ReviewModule` mendaftarkan `FileGatewayModule.register('REVIEW_FILE_GATEWAY_TOKEN')` (`src/modules/review/review.module.ts` baris 25). `FileGatewayAdapter` mengirim permintaan HTTP ke layanan eksternal **File Gateway** (`FILE_GATEWAY_BASE_URL`, default `http://127.0.0.1:8001/api/v1` pada `.env.example`) dengan header `Authorization: Bearer <REVIEW_FILE_GATEWAY_TOKEN>` (jika `REVIEW_FILE_GATEWAY_TOKEN` kosong, `FileGatewayModule` fallback ke `CHAT_FILE_GATEWAY_TOKEN`, lalu `PRODUCT_FILE_GATEWAY_TOKEN`).

| Endpoint Review Module | Upstream File Gateway Endpoint | Timeout | Folder Target / Pemetaan Field |
|---|---|---|---|
| `POST /reviews/:reviewId/media/photo` | `POST /files/upload` (`multipart/form-data`) | `60s` | `target_folder = "reviews/{reviewId}/photos"` |
| `POST /reviews/:reviewId/media/video/initiate` | `POST /files/video/multipart/initiate` (`JSON`) | `60s` | `target_folder = "reviews/{reviewId}/videos"`, konversi `camelCase` → `snake_case` |
| `POST /reviews/:reviewId/media/video/part` | `POST /files/video/multipart/part` (`multipart/form-data`) | `120s` | Field `file`, `upload_id`, `file_path`, `part_number` |
| `POST /reviews/:reviewId/media/video/abort` | `POST /files/video/multipart/abort` (`JSON`) | Default fetch | Body `{ upload_id, file_path }` |
| `POST /reviews/:reviewId/media/video/complete` | `POST /files/video/multipart/complete` (`JSON`) | `120s` | Mapping `parts[].partNumber` → `parts[].part_number` + `etag` |
| `DELETE /reviews/:reviewId/media/:mediaId` | **Tidak memanggil File Gateway** | — | Hanya `prisma.reviewMedia.delete()` di DB `larisin_reviews` |

### Rumus Chunk 5 MB & Alur Direct PUT vs Proxy `/video/part`

```mermaid
flowchart TD
    A["Client: Pilih File Video"] --> B["POST /video/initiate<br/>(fileName, mimeType, fileSize)"]
    B --> C["Backend Hitung totalParts =<br/>Math.ceil(fileSize / 5_242_880)"]
    C --> D{"Apakah parts[i].uploadUrl<br/>tidak kosong?"}
    D -->|"Ya (Presigned URL)"| E["Client Direct PUT Chunk 5MB<br/>ke uploadUrl (baca header ETag)"]
    D -->|"Tidak (uploadUrl === '')"| F["Client POST /video/part<br/>(multipart proxy ke Backend -> File Gateway)"]
    E --> G["Kumpulkan Array<br/>{ partNumber, etag }"]
    F --> G
    G --> H{"Semua Part Sukses?"}
    H -->|"Ya"| I["POST /video/complete<br/>(sessionId, parts, thumbnail, duration)"]
    H -->|"Batal / Gagal"| J["POST /video/abort<br/>(sessionId)"]
```

- **Ukuran Chunk**: `5 * 1024 * 1024` byte = **5.242.880 byte (5 MB)**.
- **Jumlah Part**: `totalParts = Math.ceil(fileSize / (5 * 1024 * 1024))`.
- **Direct PUT vs Proxy `/video/part`**: Saat `video/initiate` merespons, controller memetakan `initiateData.parts` ke format `{ partNumber, uploadUrl }`. Jika File Gateway **tidak** mengembalikan presigned `upload_url`, controller secara deterministik membentuk array fallback dengan `uploadUrl: ""`. Klien frontend harus memeriksa: apabila `part.uploadUrl` non-kosong, lakukan HTTP `PUT` langsung ke URL tersebut dan baca response header `ETag`; apabila `part.uploadUrl` kosong (`""`), unggah chunk melalui endpoint proxy `POST /reviews/:reviewId/media/video/part`.

---

## Ringkasan Rute `ReviewMediaController`

| Method | Endpoint | Guard | Rate Tier | Status Sukses |
|---|---|---|---|---|
| `POST` | `/api/v1/reviews/:reviewId/media/photo` | `JwtAuthGuard` | `mutation` | `201` |
| `POST` | `/api/v1/reviews/:reviewId/media/video/initiate` | `JwtAuthGuard` | `mutation` | `201` |
| `POST` | `/api/v1/reviews/:reviewId/media/video/part` | `JwtAuthGuard` | `mutation` | `201` |
| `POST` | `/api/v1/reviews/:reviewId/media/video/abort` | `JwtAuthGuard` | `mutation` | `201` |
| `POST` | `/api/v1/reviews/:reviewId/media/video/complete` | `JwtAuthGuard` | `mutation` | `201` |
| `DELETE` | `/api/v1/reviews/:reviewId/media/:mediaId` | `JwtAuthGuard` | `mutation` | `200` |

---

## 1. `POST /api/v1/reviews/:reviewId/media/photo`

Mengunggah satu file foto untuk ulasan yang sudah dibuat (*review-first flow*). Foto diteruskan ke File Gateway pada folder `reviews/{reviewId}/photos` lalu dicatat ke tabel `review_media` dengan `type: 'IMAGE'`.

- **Autentikasi**: Wajib (`JwtAuthGuard`, pemilik ulasan `review.userId === req.user.userId`)
- **Rate Limit Tier**: `mutation` (90 req / 60 detik per IP)
- **Content-Type**: `multipart/form-data` (batas global Fastify: **50 MB**)
- **HTTP Status Sukses**: `201 Created`

### Multipart Form-Data & Path Parameters

| Parameter | Lokasi | Tipe | Wajib | Keterangan |
|---|---|---|---|---|
| `reviewId` | Path | `string` | **Ya** | ID ulasan milik pengguna |
| `file` | Form-Data | Binary (`image/*`) | **Ya** | File pertama yang dibaca `req.file()`; header `mimetype` harus diawali `image/` |

### Contoh cURL

```bash
curl -X POST "http://localhost:8010/api/v1/reviews/rev_clx100/media/photo" \
  -H "Authorization: Bearer <ACCESS_TOKEN>" \
  -F "file=@./foto-produk.jpg;type=image/jpeg"
```

### Contoh Response (`201 Created`)

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Foto berhasil diunggah",
  "data": {
    "id": "med_clx301",
    "reviewId": "rev_clx100",
    "type": "IMAGE",
    "url": "https://cdn.larisin.local/reviews/rev_clx100/photos/foto-produk.webp",
    "fileId": "fg_img_001",
    "createdAt": "2026-11-24T11:20:00.000Z"
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T11:20:00.210Z",
    "path": "/api/v1/reviews/rev_clx100/media/photo",
    "requestId": "req-photo-001",
    "durationMs": 215
  }
}
```

### Error Cases

- `404 REVIEW_NOT_FOUND`: `reviewId` tidak ditemukan.
- `403 FORBIDDEN`: `review.userId !== req.user.userId` (`Bukan pemilik ulasan.`).
- `400 Bad Request` (raw `BadRequestException` dari `FileUploaderService` / `FileGatewayAdapter`): Request bukan multipart, file kosong, mimetype bukan `image/*`, atau File Gateway menolak unggahan.
- `500 Internal Server Error` (raw `InternalServerErrorException`): Timeout 60s atau gangguan koneksi File Gateway.

> [!WARNING] Implementation Note
>
> 1. **Risiko Stored SVG XSS (Legacy `uploadImageFromRequest`)**: Handler ini memanggil `this.uploaderService.uploadImageFromRequest(req, folder)` **tanpa** argumen `options` dan **tidak** memakai `uploadWithPolicy()` yang memiliki verifikasi *magic bytes* serta batas dimensi. Karena hanya mengecek `data.mimetype.startsWith('image/')`, file **`image/svg+xml`** bermuatan JavaScript dapat lolos dan tersimpan!
> 2. **Tanpa Batas Kuota, Tanpa Cek `editableUntil` / Status, Tanpa `MediaUploadRateLimiter`**: Backend tidak membatasi maksimal 5 foto per ulasan, tidak membatasi ukuran foto di bawah 50 MB, tidak memeriksa apakah ulasan masih dalam masa edit 30 hari (`editableUntil`) atau berstatus `PUBLISHED`, dan tidak memanggil `MediaUploadRateLimiter`.

---

## 2. `POST /api/v1/reviews/:reviewId/media/video/initiate`

Menginisiasi sesi unggah video *multipart* di File Gateway dan mencatat entri `VideoUploadSession` di database dengan `status: 'INITIATED'` dan `expiresAt: now + 24 jam`.

- **Autentikasi**: Wajib (`JwtAuthGuard`, pemilik ulasan)
- **Rate Limit Tier**: `mutation` (90 req / 60 detik per IP)
- **Content-Type**: `application/json`
- **HTTP Status Sukses**: `201 Created`

### Request Body (`application/json`)

| Field | Tipe | Wajib | Keterangan |
|---|---|---|---|
| `fileName` | `string` | **Ya** | Nama file video asli (mis. `unboxing.mp4`) |
| `mimeType` | `string` | **Ya** | Harus diawali `video/` (diverifikasi di `FileUploaderService.initiateVideoUpload`) |
| `fileSize` | `number` (bytes) | **Ya** | Ukuran total file dalam byte; dipakai menghitung `totalParts = Math.ceil(fileSize / 5_242_880)` |

### Contoh cURL

```bash
curl -X POST "http://localhost:8010/api/v1/reviews/rev_clx100/media/video/initiate" \
  -H "Authorization: Bearer <ACCESS_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{
    "fileName": "unboxing-keyboard.mp4",
    "mimeType": "video/mp4",
    "fileSize": 12582912
  }'
```

### Contoh Response (`201 Created`)

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Success",
  "data": {
    "sessionId": "vsess_clx501",
    "uploadId": "fg_upload_abc123",
    "filePath": "reviews/rev_clx100/videos/unboxing-keyboard.mp4",
    "parts": [
      { "partNumber": 1, "uploadUrl": "" },
      { "partNumber": 2, "uploadUrl": "" },
      { "partNumber": 3, "uploadUrl": "" }
    ],
    "totalParts": 3,
    "expiresAt": "2026-11-25T11:25:00.000Z"
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T11:25:00.150Z",
    "path": "/api/v1/reviews/rev_clx100/media/video/initiate",
    "requestId": "req-vinit-001",
    "durationMs": 140
  }
}
```

### Error Cases

- `400 BAD_REQUEST`: `fileName`, `mimeType`, atau `fileSize` tidak diisi (`falsy`).
- `403 FORBIDDEN`: Ulasan tidak ditemukan **atau** bukan milik pengguna (mengembalikan pesan generik `'Akses ditolak.'` agar tidak membocorkan eksistensi ulasan).
- `400 Bad Request` (raw `BadRequestException`): `mimeType` tidak diawali `'video/'` atau File Gateway menolak inisiasi.

> [!WARNING] Implementation Note
>
> - **Tidak Ada Endpoint `GET /reviews/:reviewId/media/video/session/:sessionId`**: Controller hanya menyediakan 4 endpoint aksi video (`initiate`, `part`, `abort`, `complete`). Klien tidak dapat menanyakan status sesi atau daftar `completedParts` dari server untuk *cross-tab resume* dan wajib menyimpan state `sessionId` serta daftar `{ partNumber, etag }` di memori/storage klien.
> - **Tanpa Batas Kuota & Ukuran File Maksimum**: Tidak ada validasi batas maksimal 1 video per ulasan, batas ukuran video (misal 50 MB / 100 MB), maupun pengecekan `editableUntil`/`review.status`. Nilai `fileSize` yang melebihi batas 32-bit `Int` PostgreSQL (`2.147.483.647`) akan gagal dengan error DB HTTP 500.

---

## 3. `POST /api/v1/reviews/:reviewId/media/video/part`

Mengunggah satu potongan (*chunk*) video melalui proxy backend ke File Gateway. Digunakan ketika File Gateway tidak menyediakan presigned `uploadUrl` (atau klien memilih jalur proxy backend). Jika status sesi masih `INITIATED`, backend otomatis memperbaruinya menjadi `UPLOADING`.

- **Autentikasi**: Wajib (`JwtAuthGuard`, pemilik sesi)
- **Rate Limit Tier**: `mutation` (90 req / 60 detik per IP)
- **Content-Type**: `multipart/form-data`
- **HTTP Status Sukses**: `201 Created`

### Multipart Form-Data Fields

| Field | Tipe | Wajib | Deskripsi |
|---|---|---|---|
| `sessionId` | `string` (text field) | **Ya** | ID sesi dari `video/initiate` |
| `partNumber` | `integer` (text field, 1-indexed) | **Ya** | Nomor urut chunk (`parseInt(val, 10)`) |
| `file` (nama field bebas bertipe `file`) | Binary | **Ya** | Chunk biner video (standar 5 MB; chunk terakhir boleh < 5 MB) |

### Contoh cURL

```bash
curl -X POST "http://localhost:8010/api/v1/reviews/rev_clx100/media/video/part" \
  -H "Authorization: Bearer <ACCESS_TOKEN>" \
  -F "sessionId=vsess_clx501" \
  -F "partNumber=1" \
  -F "file=@./chunk-1.bin;type=application/octet-stream"
```

### Contoh Response (`201 Created`)

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Part 1 berhasil diunggah",
  "data": {
    "partNumber": 1,
    "etag": "\"9b2cf535f27731c974343645a3985328\""
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T11:25:12.000Z",
    "path": "/api/v1/reviews/rev_clx100/media/video/part",
    "requestId": "req-vpart-001",
    "durationMs": 420
  }
}
```

### Error Cases

- `400 BAD_REQUEST`: Bukan `multipart/form-data`, `sessionId`/`partNumber`/file tidak lengkap, atau `session.status` bukan `INITIATED`/`UPLOADING`.
- `403 FORBIDDEN`: Sesi tidak ditemukan, `session.userId !== req.user.userId`, atau `session.reviewId !== reviewId`.
- `400 Bad Request` / `500 Internal Server Error` (raw NestJS exception): Kegagalan atau timeout 120s pada File Gateway.

> [!WARNING] Implementation Note
> Handler `uploadVideoPart()` **tidak** menyimpan hasil `{ partNumber, etag }` ke kolom `VideoUploadSession.completedParts` di database (kolom tersebut baru diisi sekaligus pada tahap `video/complete`), dan **tidak** memvalidasi apakah `partNumber` berada dalam rentang `1..session.totalParts` atau apakah `session.expiresAt` sudah terlewati.

---

## 4. `POST /api/v1/reviews/:reviewId/media/video/abort`

Membatalkan sesi unggah video *multipart* di File Gateway (untuk membebaskan part sementara di object storage) dan memperbarui status `VideoUploadSession` menjadi `ABORTED`.

- **Autentikasi**: Wajib (`JwtAuthGuard`, pemilik sesi)
- **Rate Limit Tier**: `mutation` (90 req / 60 detik per IP)
- **Content-Type**: `application/json`
- **HTTP Status Sukses**: `201 Created`

### Request Body (`application/json`)

| Field | Tipe | Wajib | Deskripsi |
|---|---|---|---|
| `sessionId` | `string` | **Ya** | ID sesi unggah video yang ingin dibatalkan |

### Contoh cURL

```bash
curl -X POST "http://localhost:8010/api/v1/reviews/rev_clx100/media/video/abort" \
  -H "Authorization: Bearer <ACCESS_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{ "sessionId": "vsess_clx501" }'
```

### Contoh Response (`201 Created`)

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Sesi upload video berhasil dibatalkan.",
  "data": null,
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T11:26:00.000Z",
    "path": "/api/v1/reviews/rev_clx100/media/video/abort",
    "requestId": "req-vabort-001",
    "durationMs": 85
  }
}
```

---

## 5. `POST /api/v1/reviews/:reviewId/media/video/complete`

Menggabungkan seluruh chunk video yang telah diunggah di File Gateway, lalu secara atomik (dalam transaksi Prisma) membuat record `ReviewMedia` bertipe `VIDEO` dan memperbarui `VideoUploadSession` menjadi `COMPLETED` beserta `fileId`, `publicUrl`, dan `completedParts`.

Endpoint ini memiliki **Idempotent Recovery**: jika `session.status === 'COMPLETED'` dan `session.publicUrl` sudah tercatat serta `ReviewMedia` terkait ditemukan, backend langsung mengembalikan data media tersebut tanpa memanggil File Gateway ulang.

- **Autentikasi**: Wajib (`JwtAuthGuard`, pemilik sesi)
- **Rate Limit Tier**: `mutation` (90 req / 60 detik per IP)
- **Content-Type**: `application/json`
- **HTTP Status Sukses**: `201 Created`

### Request Body (`application/json`)

| Field | Tipe | Wajib | Deskripsi |
|---|---|---|---|
| `sessionId` | `string` | **Ya** | ID sesi unggah video |
| `parts` | `Array<{ partNumber?: number, part_number?: number, etag: string }>` | **Ya** | Daftar minimal 1 part beserta ETag (mendukung camelCase `partNumber` maupun snake_case `part_number`) |
| `thumbnail` | `string` | Tidak | URL/data thumbnail video |
| `thumbnailUrl` | `string` | Tidak | Alias untuk `thumbnail` (`body.thumbnail \|\| body.thumbnailUrl \|\| null`) |
| `duration` | `number` | Tidak | Durasi video dalam detik (hanya dipantulkan balik di response JSON; **tidak** disimpan ke tabel `review_media`) |

### Contoh cURL

```bash
curl -X POST "http://localhost:8010/api/v1/reviews/rev_clx100/media/video/complete" \
  -H "Authorization: Bearer <ACCESS_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{
    "sessionId": "vsess_clx501",
    "parts": [
      { "partNumber": 1, "etag": "\"9b2cf535f27731c974343645a3985328\"" },
      { "partNumber": 2, "etag": "\"4e1243bd22c66e76c2ba9eddc1f91394\"" },
      { "partNumber": 3, "etag": "\"d41d8cd98f00b204e9800998ecf8427e\"" }
    ],
    "thumbnailUrl": "https://cdn.larisin.local/reviews/rev_clx100/thumb.webp",
    "duration": 18
  }'
```

### Contoh Response (`201 Created`)

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Video berhasil diunggah",
  "data": {
    "id": "med_clx302",
    "reviewId": "rev_clx100",
    "type": "VIDEO",
    "url": "https://cdn.larisin.local/reviews/rev_clx100/videos/unboxing-keyboard.mp4",
    "thumbnail": "https://cdn.larisin.local/reviews/rev_clx100/thumb.webp",
    "thumbnailUrl": "https://cdn.larisin.local/reviews/rev_clx100/thumb.webp",
    "duration": 18,
    "fileId": "fg_vid_001",
    "sessionId": "vsess_clx501"
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T11:27:00.500Z",
    "path": "/api/v1/reviews/rev_clx100/media/video/complete",
    "requestId": "req-vcomp-001",
    "durationMs": 620
  }
}
```

### Error Cases

- `403 FORBIDDEN`: Sesi tidak valid atau bukan milik pengguna/ulasan.
- `400 BAD_REQUEST`: Sesi berstatus `ABORTED`, atau `parts` kosong/bukan array.
- Kegagalan File Gateway saat `completeVideoUpload`: status sesi diperbarui menjadi `FAILED` dengan `failReason: error.message`, lalu error asli dilempar kembali (`400 Bad Request` atau `500 Internal Server Error`).

> [!WARNING] Implementation Note
> **Race Condition *Double-Complete***: Transisi status ke `COMPLETING` pada baris 310–313 dilakukan dengan `prisma.videoUploadSession.update({ where: { id: session.id }, data: { status: 'COMPLETING' } })` **tanpa** pengecekan *compare-and-swap* (`status !== 'COMPLETING'`). Jika dua permintaan `video/complete` tiba secara bersamaan sebelum permintaan pertama selesai, keduanya dapat lolos ke File Gateway dan menyisipkan **dua baris `ReviewMedia` duplikat** untuk video yang sama. Selain itu, bila `body.sessionId` kosong (`undefined`), `findUnique` melempar `PrismaClientValidationError` HTTP 500.

---

## 6. `DELETE /api/v1/reviews/:reviewId/media/:mediaId`

Menghapus satu entri media (`IMAGE` atau `VIDEO`) dari sebuah ulasan. Satu-satunya endpoint di `ReviewMediaController` yang menegakkan jendela waktu penyuntingan `editableUntil`.

- **Autentikasi**: Wajib (`JwtAuthGuard`, pemilik ulasan)
- **Rate Limit Tier**: `mutation` (90 req / 60 detik per IP)
- **HTTP Status Sukses**: `200 OK`

### Contoh cURL

```bash
curl -X DELETE "http://localhost:8010/api/v1/reviews/rev_clx100/media/med_clx301" \
  -H "Authorization: Bearer <ACCESS_TOKEN>"
```

### Contoh Response (`200 OK`)

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Media berhasil dihapus.",
  "data": null,
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T11:30:00.000Z",
    "path": "/api/v1/reviews/rev_clx100/media/med_clx301",
    "requestId": "req-mdel-001",
    "durationMs": 18
  }
}
```

### Error Cases

- `403 FORBIDDEN`: Ulasan tidak ditemukan atau bukan milik pengguna (`Akses ditolak.`).
- `400 BAD_REQUEST`: Jendela edit 30 hari sudah berakhir (`Waktu edit sudah berakhir.`).
- `404 NOT_FOUND`: `mediaId` tidak ditemukan pada ulasan tersebut (`Media tidak ditemukan.`).

> [!WARNING] Implementation Note
> **Tidak Ada Penghapusan Fisik di File Gateway**: Sesuai komentar di `review-media.controller.ts` baris 407–408 (`// In a real scenario, we would also call FileGateway to delete the physical file. For now, we clean up the database record.`), endpoint ini **hanya menghapus baris DB `review_media`** tanpa memanggil `FileGatewayAdapter.deleteFile(media.fileId)`. File gambar/video fisik tetap tertinggal sebagai *orphan file* di MinIO/File Gateway dan URL publiknya tetap dapat diakses jika diketahui.

---

## Dokumen Terkait

- [Referensi API & Kontrak — Index](./README.md)
- [API Ulasan, Eligibility & Helpful Vote](./reviews-and-eligibility.md)
- [Alur Pipeline Unggah Media](../20-business-flows/media-upload-pipeline.md)
- [Katalog Kode Error](./error-codes.md)
- [Integrasi Frontend B2C — Product Reviews & Media UX](../60-frontend-integration/b2c-product-reviews-and-media-ux.md)
