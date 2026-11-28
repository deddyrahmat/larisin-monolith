---
title: Alur Manajemen Profil & Unggah Avatar Media
module: user-module
doc_type: explanation
status: stable
owner: "@team-identity"
last_reviewed: 2026-11-23
source_of_truth:
  - src/modules/user/controller/profile.controller.ts
  - src/modules/user/service/profile.service.ts
  - src/modules/user/dto/create-profile.dto.ts
  - src/modules/user/controller/user-media.controller.ts
  - src/modules/media/media.controller.ts
  - src/core/infrastructure/file-gateway/file-uploader.service.ts
  - src/core/infrastructure/file-gateway/media-upload.policy.ts
  - src/core/infrastructure/file-gateway/media-upload-rate-limiter.service.ts
  - src/core/validators/safe-storage-url.validator.ts
---

# Alur Manajemen Profil & Unggah Avatar Media

Dokumen ini menjelaskan alur lengkap pengelolaan biodata pengguna (`GET/PATCH /api/v1/profile/me`) serta pipeline **Stateless Media Upload** untuk foto profil (avatar) melalui endpoint kanonik `POST /api/v1/media/upload/profile-avatar` dan alias legacy `POST /api/v1/users/:userId/media/avatar`. Alur ini mencakup pola **Crop-First 1:1 UX**, validasi *magic bytes* anti-SVG/XSS, batas dimensi anti-*decompression bomb*, *rate limiting* 15 unggahan/menit/user, validasi `@IsSafeStorageUrl()`, dan pola **orphan-safe retry**.

---

## 1. Konteks, Aktor & Prakondisi

- **Tujuan Bisnis**: Memisahkan unggahan biner gambar ke *File Gateway / Object Storage* agar server API dan PostgreSQL tetap ringan, sekaligus melindungi pengguna dari serangan XSS (melalui unggahan SVG atau URL `javascript:`), SSRF/open-origin URL injection, dan penyalahgunaan kuota storage (*storage flood*).
- **Aktor Terlibat**:
  - **Pengguna Terautentikasi (`JwtAuthGuard`)**: Hanya dapat membaca/mengubah profil miliknya sendiri (`req.user.sub`) dan hanya boleh mengunggah avatar ke folder miliknya (`users/{userId}/avatar`).
  - **Frontend Web / Mobile**: Menyediakan editor **Crop-First 1:1** sebelum mengunggah biner ke endpoint upload, lalu mengirim URL hasil upload ke `PATCH /api/v1/profile/me`.
  - **Sistem (`MediaController`, `UserMediaController`, `FileUploaderService`, `MediaUploadRateLimiter`, `ProfileService`)**: Menegakkan rate limit, kebijakan media, validasi URL aman, dan transaksi update profil.
- **Prakondisi**:
  - Pengguna memiliki Access Token JWT valid.
  - Kebijakan `MEDIA_UPLOAD_POLICIES['profile-avatar']`:
    - Format MIME diizinkan: `image/jpeg`, `image/png`, `image/webp` (**SVG, GIF, BMP, PDF ditolak**).
    - Ukuran file maksimal: **5 MB** (`5 * 1024 * 1024` bytes).
    - Dimensi gambar maksimal: **4096 × 4096 piksel**.
    - Rate limit unggah: **15 request / 60 detik / user** (bersama lintas semua endpoint upload media).
  - Untuk `PATCH /api/v1/profile/me`, URL avatar harus lolos validator `@IsSafeStorageUrl()` (origin storage/CDN resmi atau path relatif `/files/`, `/uploads/`, `/storage/` tanpa `..`).

---

## 2. Diagram Alur (Sequence Diagram)

```mermaid
sequenceDiagram
    autonumber
    actor User as Pengguna
    participant UI as Frontend (Crop-First 1:1)
    participant Media as MediaController / UserMediaController
    participant RL as MediaUploadRateLimiter (Redis/Mem)
    participant Upload as FileUploaderService
    participant FG as File Gateway (Object Storage)
    participant Prof as ProfileController / ProfileService
    participant DB as PostgreSQL (users & profiles)

    User->>UI: Pilih foto & potong rasio 1:1 di Canvas
    UI->>Media: POST /api/v1/media/upload/profile-avatar (multipart/form-data)
    Media->>RL: enforce(userId, 15 req / 60s)
    alt Melebihi 15 req/menit
        RL-->>UI: 429 RATE_LIMIT_EXCEEDED { retryAfterSeconds }
    else Lolos Rate Limit
        Media->>Upload: uploadWithPolicy(req, "users/{userId}/avatar", policy)
        Upload->>Upload: Cek stream size <= 5 MB, magic bytes (JPEG/PNG/WEBP), dimensi <= 4096x4096px
        Upload->>FG: uploadFile(buffer, safeFilename, detectedMime, folder)
        Note right of FG: Optimasi WebP dilakukan di File Gateway (isOptimized)
        FG-->>Upload: { file_id, public_url, mime_type, size, is_optimized }
        Upload-->>Media: UploadedMediaResult
        Media-->>UI: 201 Created { fileId, url, public_url, originalName, mimeType, size, isOptimized }
    end

    Note over UI,DB: Fase 2 — Komit URL ke Profil (Orphan-Safe Retry: jika PATCH gagal, ulang PATCH dengan URL yang sama)

    UI->>Prof: PATCH /api/v1/profile/me { name?, phone?, profileImage: url, bio? }
    Prof->>Prof: ValidationPipe + @IsSafeStorageUrl() pada profileImage / avatar
    Prof->>DB: $transaction: cek user aktif, update users.name (jika diisi), upsert profiles
    DB-->>Prof: ProfileEntity
    Prof-->>UI: 200 OK (Profil & Avatar Terbarui)
```

---

## 3. Tahapan Eksekusi & Aturan Bisnis

### 3.1 Endpoint Unggah Avatar: Kanonik vs Legacy Alias

| Aspek | Endpoint Kanonik (Direkomendasikan) | Endpoint Legacy Alias |
|---|---|---|
| **Method & Path** | `POST /api/v1/media/upload/profile-avatar` | `POST /api/v1/users/:userId/media/avatar` |
| **Controller** | `MediaController` (`src/modules/media/media.controller.ts`) | `UserMediaController` (`src/modules/user/controller/user-media.controller.ts`) |
| **HTTP Status Sukses** | `201 Created` | `201 Created` |
| **Kontrol Kepemilikan** | Otomatis mengambil `userId` dari `JwtAuthGuard` (`user.sub`) | **Strict Self-Only Anti-IDOR**: wajib `param.userId === authUserId`, selain itu `403 FORBIDDEN` |
| **Rate Limit & Policy** | `MediaUploadRateLimiter` (15/min) + `MEDIA_UPLOAD_POLICIES['profile-avatar']` | Identik (berbagi rate limiter & policy yang sama) |
| **Storage Folder** | `users/${userId}/avatar` | `users/${userId}/avatar` |

### 3.2 Pipeline Keamanan Unggahan (`FileUploaderService.uploadWithPolicy`)

1. **Per-User Upload Rate Limiter (`MediaUploadRateLimiter`)**:
   - Memakai Redis `INCR` + `EXPIRE` pada key `ratelimit:media-upload:{userId}` (batas **15 req / 60 detik**).
   - **Fail-Safe In-Memory Fallback**: Jika Redis tidak tersedia, limiter beralih ke *bounded in-memory Map* (maks 10.000 key dengan eviksi FIFO) sehingga endpoint upload **tidak pernah *fail-open*** terhadap serangan *storage flood*.
2. **Stream Size Limit**: Fastify multipart membatasi pembacaan stream maksimal `5 MB` dan hanya `1` file (`files: 1`). Kelebihan ukuran langsung diputus dengan **`413 Payload Too Large`** (`MEDIA_TOO_LARGE`).
3. **Inspeksi Magic Bytes O(1) (`verifyFileMagicBytes`)**:
   - Memeriksa header biner asli file (`FF D8 FF` untuk JPEG, `89 50 4E 47...` untuk PNG, `RIFF....WEBP` untuk WebP).
   - Menolak *MIME spoofing* (misalnya file `.svg` atau script HTML yang diganti ekstensinya menjadi `.png`) dengan **`400 Bad Request`** (`MEDIA_TYPE_NOT_ALLOWED`).
4. **Parser Dimensi Header Anti-Decompression-Bomb (`parseImageDimensions`)**:
   - Membaca lebar & tinggi piksel langsung dari header biner (PNG `IHDR`, JPEG `SOF*`, WebP `VP8/VP8L/VP8X`) tanpa men-decode seluruh gambar ke RAM.
   - Jika lebar atau tinggi `> 4096px` (atau `<= 0`), langsung ditolak dengan **`415 Unsupported Media Type`** (`MEDIA_TYPE_NOT_ALLOWED`).
5. **Sanitasi Nama File & Forward ke File Gateway**:
   - Nama file disanitasi (`/[^\w.-]+/g → '_'`, maks 120 karakter) dan dikirim ke File Gateway (yang dapat mengoptimalkannya ke WebP, ditandai lewat `isOptimized: true`).
   - Bentuk respons `data` pada `201 Created`:

     ```json
     {
       "fileId": "f-uuid-987",
       "url": "https://cdn.larisin.com/files/users/usr-1/avatar/photo.webp",
       "public_url": "https://cdn.larisin.com/files/users/usr-1/avatar/photo.webp",
       "originalName": "photo.png",
       "mimeType": "image/webp",
       "size": 48210,
       "isOptimized": true
     }
     ```

### 3.3 Pembaruan Profil & Validasi `@IsSafeStorageUrl()` (`PATCH /api/v1/profile/me`)

1. **Field & Alias pada `UpdateProfileDto`**:
   - `name` (maks 100 karakter): memperbarui kolom `users.name` (diabaikan jika kosong/spasi saja).
   - `phoneNumber` / alias `phone` (maks 50 karakter): memperbarui `profiles.phoneNumber` (jika keduanya dikirim, `phone` menimpa `phoneNumber`).
   - `birthDate` (ISO 8601 date string): dikonversi ke `Date`.
   - `gender` (maks 20 karakter).
   - `profileImage` / alias `avatar` (maks 1000 karakter): keduanya divalidasi dengan `@IsSafeStorageUrl()`. Mengirim string kosong `""` akan **menghapus foto profil** (`profileImage = null`).
   - `bio` (maks 500 karakter).
2. **Aturan `@IsSafeStorageUrl()` (`safe-storage-url.validator.ts`)**:
   - Memblokir skema berbahaya: `javascript:`, `vbscript:`, `data:`, `file:`.
   - Mengizinkan path relatif hanya jika diawali `/files/`, `/uploads/`, atau `/storage/` dan **tidak mengandung `..`** (anti path traversal).
   - Mengizinkan URL `http:`/`https:` hanya jika `origin`-nya terdaftar pada allowlist env (`ALLOWED_STORAGE_ORIGINS`, `FILE_GATEWAY_PUBLIC_URL`, `FILE_GATEWAY_BASE_URL`, `STORAGE_PUBLIC_URL`, `NEXT_PUBLIC_STORAGE_URL`, `CDN_URL`, serta origin lokal/CDN bawaan).
3. **Transaksi Atomik (`ProfileService.update`)**:
   - Menjalankan pengecekan `user.findFirst({ deletedAt: null })`, pembaruan opsional `users.name`, dan `profile.upsert({ where: { userId } })` di dalam 1 Prisma `$transaction`.

### 3.4 Pola UX Crop-First 1:1 & Orphan-Safe Retry

1. **Crop-First 1:1**: Frontend memotong dan mengecilkan gambar ke rasio 1:1 (misal 512×512px WebP/JPEG) di browser sebelum upload agar file jauh di bawah 5 MB dan tampil proporsional di seluruh komponen avatar.
2. **Orphan-Safe Retry**: Karena tahap upload bersifat *stateless*, jika langkah 1 (`POST /media/upload/profile-avatar`) sukses namun langkah 2 (`PATCH /profile/me`) gagal karena koneksi putus, frontend menyimpan `url` di state sementara dan cukup mengulang `PATCH /profile/me` saja — menghindari pengunggahan biner berulang dan penumpukan *orphan files* di Object Storage.

---

## 4. Matriks Edge Cases, Kegagalan & Rollback

| Skenario / Edge Case | Perilaku Sistem | HTTP Status & `error.code` | Dampak / Rollback |
|---|---|---|---|
| Request upload bukan `multipart/form-data` atau file kosong | Ditolak oleh `FileUploaderService` | `400 BAD_REQUEST` | Tidak ada panggilan ke File Gateway |
| Ukuran file > 5 MB | Diputus saat streaming oleh Fastify multipart | `413 MEDIA_TOO_LARGE` | Memori server tidak habis; `details.maxFileSizeBytes` dikembalikan |
| File SVG / HTML / PDF / ekstensi palsu dikirim ke `profile-avatar` | Ditolak oleh `verifyFileMagicBytes()` | `400 MEDIA_TYPE_NOT_ALLOWED` | File tidak diteruskan ke storage |
| Dimensi gambar > 4096 × 4096 px | Ditolak oleh `parseImageDimensions()` | `415 MEDIA_TYPE_NOT_ALLOWED` | Anti-*decompression bomb* |
| Pengguna mengunggah > 15 kali dalam 60 detik | Diblokir oleh `MediaUploadRateLimiter` | `429 RATE_LIMIT_EXCEEDED` | Header `Retry-After` + `details.retryAfterSeconds` |
| Pengguna mencoba upload ke `POST /users/:otherUserId/media/avatar` | Ditolak oleh pengecekan strict self-only | `403 FORBIDDEN` | Anti-IDOR |
| `PATCH /profile/me` mengirim URL eksternal tak dikenal atau `javascript:alert(1)` | Ditolak oleh `@IsSafeStorageUrl()` di `ValidationPipe` | `400 VALIDATION_ERROR` | Profil tidak berubah |
| `PATCH /profile/me` mengirim `{ "profileImage": "" }` atau `{ "avatar": "" }` | `ProfileService` mengubah string kosong menjadi `null` | `200 OK` | Avatar dihapus dari profil |
| User belum memiliki baris `profiles` saat `GET /profile/me` | Mengembalikan `ProfileEntity` virtual (`profileImage: null`); baris dibuat saat `PATCH /profile/me` (`upsert`) | `200 OK` | Tidak error 404 |

---

## 5. Concurrency & Race Conditions

1. **Pembaruan Profil Bersamaan (`PATCH /profile/me`)**:
   - Menggunakan Prisma `$transaction` dengan `profile.upsert({ where: { userId } })`. Karena `profiles.userId` bersifat unik, dua request paralel pada profil yang sudah ada akan di-serialize pada level baris PostgreSQL (*last-write-wins*).
2. **Unggah Avatar Paralel oleh User yang Sama**:
   - `MediaUploadRateLimiter` memakai perintah atomik Redis `INCR` (atau counter in-memory sinkron pada single event-loop Node.js), sehingga kuota 15 req/menit tetap akurat walau beberapa unggahan masuk serentak.

---

## 6. Observability, Audit & Domain Events

- **Log Aplikasi**:
  - `MediaUploadRateLimiter` mencatat warning apabila terjadi fallback dari Redis ke *in-memory rate limiter*.
  - Khusus konteks PII (`vendor-onboarding-ktp` / `npwp`), `MediaController` mencatat `[PII_MEDIA_UPLOAD]`; untuk `profile-avatar` (`isSensitivePii` tidak aktif) hanya tercatat log HTTP standar.
- **Domain Events**:
  - `ProfileService` dan `MediaController` tidak memancarkan domain event `EventEmitter2`.
- **Sinyal Monitoring Produksi**:
  - Pantau `429 RATE_LIMIT_EXCEEDED` pada endpoint media dan latensi *upstream* File Gateway (`FILE_GATEWAY_BASE_URL`).

---

## 7. Referensi Silang

- Kontrak API Profil & Media: [API Reference — Profile & Media](../30-api-reference/profile-and-media.md)
- Katalog Error Codes: [Error Codes](../30-api-reference/error-codes.md)
- Kontrol Keamanan Upload & URL: [Security Controls](../40-security/security-controls.md)
- Model Data `users` & `profiles`: [ERD & Data Dictionary](../10-data-model/erd-and-data-dictionary.md)
