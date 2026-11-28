---
title: Alur Pipeline Media Upload & External File Gateway
module: platform-core
doc_type: explanation
status: stable
owner: "@platform-eng"
last_reviewed: 2026-11-28
source_of_truth:
  - src/modules/media/media.module.ts
  - src/modules/media/media.controller.ts
  - src/core/infrastructure/file-gateway/file-gateway.module.ts
  - src/core/infrastructure/file-gateway/file-uploader.service.ts
  - src/core/infrastructure/file-gateway/media-upload.policy.ts
  - src/core/infrastructure/file-gateway/media-upload-rate-limiter.service.ts
  - src/core/infrastructure/file-gateway/file-gateway.adapter.ts
  - src/core/ports/file-storage.port.ts
  - src/core/auth/portal-policy.ts
  - src/main.ts
---

# Alur Pipeline Media Upload & External File Gateway

Dokumen ini menjelaskan secara menyeluruh arsitektur dan alur unggah media pada **Larisin Monolith**, mencakup *stateless upload* tervalidasi kebijakan (`POST /api/v1/media/upload/:context`), proteksi biner anti-spoofing, *auto-chunked multipart video*, serta celah teknis pada jalur legacy dan fallback token.

---

## 1. Ringkasan Eksekutif & Tujuan Alur

Larisin Monolith **tidak menyimpan berkas biner di disk lokal server aplikasi**. Seluruh media (avatar, KTP/NPWP KYC, logo/banner toko, gambar produk, lampiran chat, ulasan, dan artikel blog) diteruskan ke layanan **External File Gateway (MinIO Object Storage)** melalui pola **Stateless 2-Step Media Upload**:

1. Klien mengunggah file ke Monolith (`multipart/form-data`). Monolith memvalidasi autentikasi, hak akses portal, rate limit per-user, batas ukuran stream, *magic bytes*, *polyglot check*, dan dimensi piksel sebelum meneruskannya ke File Gateway.
2. Klien menerima `public_url` lalu menyimpannya melalui endpoint JSON bisnis (mis. `PATCH /api/v1/users/:id/profile` atau `POST /api/v1/vendors/register`).

---

## 2. Aktor & Prasyarat

- **Aktor**: Pengguna terautentikasi (`Customer`, `Vendor Owner`, `Vendor Staff`; akun `Platform Admin/Staff` diblokir pada konteks `vendor-onboarding-*`).
- **Prasyarat Infrastruktur**:
  - `@fastify/multipart` terdaftar di `src/main.ts:26-30` dengan batas global `50 MB`.
  - Layanan External File Gateway berjalan di `FILE_GATEWAY_BASE_URL` (`.env.example`: `http://127.0.0.1:8001/api/v1`).
  - Token modul (`USER_FILE_GATEWAY_TOKEN`, `VENDOR_FILE_GATEWAY_TOKEN`, dll.) terisi di `.env`.
  - Redis aktif untuk `MediaUploadRateLimiter` (bila mati, otomatis jatuh ke in-memory FIFO 10.000 key).

---

## 3. Diagram Alur (*Sequence Diagram*)

```mermaid
sequenceDiagram
  autonumber
  participant C as "Klien (B2C / B2B)"
  participant MC as "MediaController"
  participant RL as "MediaUploadRateLimiter"
  participant FU as "FileUploaderService"
  participant POL as "media-upload.policy.ts"
  participant FG as "FileGatewayAdapter -> MinIO GW"

  C->>MC: "POST /api/v1/media/upload/:context (JWT + multipart)"
  MC->>MC: "Validasi context & cek blockPlatformStaff"
  MC->>RL: "enforce(userId) [15 req / 60s]"
  alt "Melebihi 15 req/menit"
    RL-->>C: "429 RATE_LIMIT_EXCEEDED + Retry-After"
  else "Lolos Rate Limit"
    MC->>FU: "uploadWithPolicy(req, folder, policy, adapter)"
    FU->>FU: "req.file({ limits: { fileSize: maxBytes, files: 1 } })"
    alt "Stream > maxBytes (FST_REQ_FILE_TOO_LARGE)"
      FU-->>C: "413 MEDIA_TOO_LARGE"
    else "Buffer Aman"
      FU->>POL: "verifyFileMagicBytes(buffer, declaredMime, allowed)"
      FU->>POL: "parseImageDimensions(buffer, detectedMime) <= 4096px"
      alt "Magic Byte / Polyglot / Dimensi Invalid"
        POL-->>C: "400 / 415 MEDIA_TYPE_NOT_ALLOWED"
      else "Validasi Biner Lulus"
        FU->>FG: "POST /files/upload (Axios timeout 60s, Bearer token)"
        FG-->>FU: "{ file_id, public_url, mime_type, size, is_optimized }"
        FU-->>MC: "UploadedMediaResult (camelCase + public_url)"
        MC->>MC: "Log [PII_MEDIA_UPLOAD] jika isSensitivePii"
        MC-->>C: "201 ApiResponse { fileId, url, public_url, ... }"
      end
    end
  end
```

---

## 4. Langkah Eksekusi Detail

### 4.1 Pipeline Aman: `FileUploaderService.uploadWithPolicy()`

1. **Validasi Konteks & Portal Segregation (`media.controller.ts:69-91`)**:
   - Mengecek `isMediaUploadContext(context)` terhadap 5 konteks valid (`profile-avatar`, `vendor-onboarding-ktp`, `vendor-onboarding-npwp`, `vendor-onboarding-logo`, `vendor-onboarding-banner`).
   - Bila `policy.blockPlatformStaff === true`, memanggil `isPlatformAdminOrStaff()` dan menolak Admin/Staf Platform dengan `403 SELLER_CENTER_NOT_ELIGIBLE`.
2. **Per-User Upload Rate Limiter (`media-upload-rate-limiter.service.ts`)**:
   - Menjalankan Redis atomic `INCR` + `EXPIRE` pada key `ratelimit:media-upload:<userId>` (batas default **`15` request / `60` detik**).
   - Jika Redis tidak siap/error, jatuh ke `fallbackBuckets` in-memory berkapasitas maks **`10.000` key** dengan penggusuran FIFO (*fail-closed*).
3. **Stream Cap di Fastify (`file-uploader.service.ts:53-99`)**:
   - Memanggil `req.file({ limits: { fileSize: policy.maxFileSizeBytes, files: 1 } })` sehingga payload raksasa diputus saat streaming sebelum memenuhi RAM.
   - Menangkap kode `FST_REQ_FILE_TOO_LARGE` atau `data.file.truncated` dan melempar `413 Payload Too Large` (`ErrorCode.MEDIA_TOO_LARGE`).
   - Menolak berkas kosong (`buffer.length === 0`) dengan `400 BAD_REQUEST`.
4. **Magic-Byte & Polyglot Verification (`media-upload.policy.ts:127-216`)**:
   - Membaca byte awal biner (*O(1) slice*): JPEG (`FF D8 FF`), PNG (`89 50 4E 47 0D 0A 1A 0A`), WEBP (`RIFF....WEBP`), AVIF (`....ftypavif`/`avis`), PDF (`%PDF-`).
   - Menormalisasi `image/jpg` → `image/jpeg`.
   - **Polyglot Check**: Menolak berkas bila `declaredIsPdf !== detectedIsPdf` (mis. file biner PDF disamarkan sebagai `image/jpeg`). Gagal validasi melempar `400 MEDIA_TYPE_NOT_ALLOWED`.
5. **Decompression Bomb Guard (`media-upload.policy.ts:222-294`)**:
   - Mem-parsing dimensi piksel dari header PNG (`IHDR`), JPEG (`SOF0..SOF15`), atau WEBP (`VP8`, `VP8L`, `VP8X`).
   - Jika lebar atau tinggi melebihi `maxDimensionPx` (`4096 px`), menolak dengan `415 Unsupported Media Type` (`ErrorCode.MEDIA_TYPE_NOT_ALLOWED`).
6. **Sanitasi Nama Berkas & Pengiriman ke File Gateway (`file-uploader.service.ts:132-154`)**:
   - Nama berkas disanitasi `replace(/[^\w.-]+/g, '_').slice(0, 120)` dan MIME yang dikirim adalah `detectedMime` hasil verifikasi biner (bukan header mentah dari klien).
   - `FileGatewayAdapter.uploadFile()` mengirim `FormData` via Axios dengan timeout `60.000 ms`.
7. **Audit Log PII (`media.controller.ts:103-107`)**:
   - Untuk konteks `isSensitivePii: true` (KTP & NPWP), mencatat log `[PII_MEDIA_UPLOAD] context=... userId=... fileId=...` tanpa mencetak URL rahasia ke log error publik.

### 4.2 Pipeline Auto-Chunked Multipart Video (`file-uploader.service.ts:250-327`)

Saat modul (seperti `ChatModule` atau `ReviewModule`) memanggil `uploadFilePayload()` untuk file `video/*` berukuran **`> 10 MB`** (hingga batas Fastify `50 MB`):

1. `initiateMultipartUpload()` dipanggil (`fetch`, timeout `60s`) untuk mendapatkan `upload_id` dan `file_path`.
2. Buffer dipotong secara sekuensial menjadi pecahan **`5 MB` (`CHUNK_SIZE = 5 * 1024 * 1024`)**.
3. Setiap chunk diunggah ke `POST /files/video/multipart/part` via Axios (timeout `120s` per part) dan `etag`-nya dikumpulkan.
4. `completeMultipartUpload()` menggabungkan seluruh part (`fetch`, timeout `120s`).
5. **Rollback Otomatis**: Bila terjadi error di tengah part mana pun, blok `catch` otomatis memanggil `abortMultipartUpload(uploadId, filePath)` agar part sementara di MinIO terhapus bersih.

---

## 5. Dampak Data, Header & State

- **Database Monolith**: **Tidak ada penulisan DB** selama `POST /api/v1/media/upload/:context` (sepenuhnya stateless).
- **MinIO Object Storage**: File tersimpan di sub-folder terisolasi per user (`users/{userId}/avatar`, `vendors/pending/{userId}/{ktp|npwp|logo|banner}`).
- **Redis**: Key `ratelimit:media-upload:<userId>` bertambah 1 dengan TTL `60` detik.
- **Bentuk Respons Kanonis (`UploadedMediaResult`)**: Mengembalikan `fileId`, `url`, `public_url` (backward-compatible), `originalName`, `mimeType`, `size`, dan `isOptimized`.

---

## 6. Skenario Error, Edge Cases & Mitigasi

> [!WARNING] Implementation Note — 2 Temuan Keamanan & Isolasi di Kode Media Aktual
> 1. **Bug Fallback Token Lintas-Bucket (`file-gateway.module.ts:22-25` & `media.controller.ts:48-52`)**:
>    - Pada `FileGatewayModule.register(tokenEnvKey)`, jika env token modul yang diminta kosong, kode diam-diam jatuh ke `CHAT_FILE_GATEWAY_TOKEN` lalu `PRODUCT_FILE_GATEWAY_TOKEN`.
>    - Pada `MediaController.resolveStorageAdapter(tokenEnvKey)`, urutan fallback-nya adalah `tokenEnvKey` → `USER_FILE_GATEWAY_TOKEN` → `CHAT_FILE_GATEWAY_TOKEN` → `PRODUCT_FILE_GATEWAY_TOKEN`.
>    - **Dampak**: Jika `VENDOR_FILE_GATEWAY_TOKEN` lupa diisi di `.env`, dokumen PII sensitif (KTP/NPWP) bisa diam-diam terunggah ke bucket User/Chat/Product! **Mitigasi**: Pastikan seluruh 7 variabel `*_FILE_GATEWAY_TOKEN` selalu terisi eksplisit di setiap environment.
> 2. **Method Legacy Tidak Aman Masih Aktif**:
>    - `FileUploaderService.uploadImageFromRequest()` (`L160-L210`) dan `uploadGenericFileFromRequest()` (`L215-L245`) **tidak menerapkan** stream cap `req.file({ limits })`, **tidak memanggil** `verifyFileMagicBytes()`, dan **tidak memeriksa** dimensi piksel (`parseImageDimensions`).
>    - Modul baru wajib menggunakan `uploadWithPolicy()`, bukan dua method legacy tersebut.

---

## 7. Implementasi & Referensi Kode

- Stateless endpoint: `src/modules/media/media.controller.ts`, `src/modules/media/media.module.ts`
- Dynamic module & token binding: `src/core/infrastructure/file-gateway/file-gateway.module.ts`
- Policy, magic-byte & dimension parser: `src/core/infrastructure/file-gateway/media-upload.policy.ts`
- Uploader & chunked video orchestrator: `src/core/infrastructure/file-gateway/file-uploader.service.ts`
- Per-user rate limiter: `src/core/infrastructure/file-gateway/media-upload-rate-limiter.service.ts`
- HTTP adapter ke File Gateway: `src/core/infrastructure/file-gateway/file-gateway.adapter.ts`
- Kontrak REST lengkap: [`../30-api-reference/stateless-media-upload-api.md`](../30-api-reference/stateless-media-upload-api.md) & [`../30-api-reference/external-file-gateway-api.md`](../30-api-reference/external-file-gateway-api.md)
