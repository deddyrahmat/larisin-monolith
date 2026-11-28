---
title: Referensi API Profil Pengguna & Unggah Media Avatar
module: user-module
doc_type: api-reference
status: active
owner: Core Platform / User & Identity Engineering
last_reviewed: 2026-11-23
source_of_truth:
  - src/modules/user/controller/profile.controller.ts
  - src/modules/user/service/profile.service.ts
  - src/modules/user/dto/create-profile.dto.ts
  - src/modules/user/entities/profile.entity.ts
  - src/modules/user/controller/user-media.controller.ts
  - src/modules/media/media.controller.ts
  - src/core/infrastructure/file-gateway/media-upload.policy.ts
  - src/core/infrastructure/file-gateway/file-uploader.service.ts
  - src/core/infrastructure/file-gateway/media-upload-rate-limiter.service.ts
  - src/core/validators/safe-storage-url.validator.ts
---

# Referensi API Profil & Media Avatar

Dokumen ini menjelaskan seluruh endpoint pengelolaan profil pribadi pengguna (`/api/v1/profile/me`) serta alur unggah foto profil (avatar) menggunakan **File Gateway** yang tervalidasi *magic bytes*, dimensi gambar, dan *safe storage URL*.

## Alur Pembaruan Foto Profil (2-Step Stateless Upload)

Untuk mencegah unggahan berkas menghambat transaksi database utama, Larisin menerapkan pola **2-Step Stateless Upload**:

```mermaid
sequenceDiagram
    participant FE as "Frontend / Mobile"
    participant Media as "POST /api/v1/media/upload/profile-avatar"
    participant GW as "File Gateway Storage"
    participant Prof as "PATCH /api/v1/profile/me"

    FE->>Media: "multipart/form-data (file)"
    Media->>Media: "Rate limit 15/min + Magic Bytes + Max 5MB + Max 4096x4096px"
    Media->>GW: "Upload ke users/{userId}/avatar"
    GW-->>Media: "{ fileId, url, public_url, ... }"
    Media-->>FE: "201 Created (data.url)"
    FE->>Prof: "{ profileImage: data.url }"
    Prof->>Prof: "Validasi @IsSafeStorageUrl() + Prisma $transaction"
    Prof-->>FE: "200 OK (ProfileEntity)"
```

---

## 1. Ambil Profil Pribadi (`GET /api/v1/profile/me`)

Mengambil data profil lengkap milik pengguna yang sedang login, digabungkan dengan informasi akun utama (`name`, `email`, `role`). Properti gambar selalu disinkronkan pada tiga field (`profileImage`, `avatar`, `avatarUrl`) demi kompatibilitas lintas-klien.

**Metadata Endpoint:**

- **Autentikasi**: Wajib (`JwtAuthGuard`)
- **Guards**: `JwtAuthGuard`, Global `ApiRateLimitGuard` (`public_read`: 240 req/60 dtk)
- **Ownership**: Diambil langsung dari klaim JWT (`req.user.sub || req.user.userId`)

**Contoh cURL:**

```bash
curl -X GET http://localhost:8010/api/v1/profile/me \
  -H "X-Client-App: b2c-storefront" \
  -b cookies.txt
```

**Respons Sukses `200 OK`:**

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": {
    "id": "prf_clx9prof0001",
    "userId": "usr_clx9reg0001",
    "name": "Budi Santoso",
    "email": "budi.santoso@example.com",
    "role": "CUSTOMER",
    "phoneNumber": "+6281234567890",
    "birthDate": "1995-08-17T00:00:00.000Z",
    "gender": "MALE",
    "profileImage": "/files/public/users/usr_clx9reg0001/avatar/photo-173235.webp",
    "avatar": "/files/public/users/usr_clx9reg0001/avatar/photo-173235.webp",
    "avatarUrl": "/files/public/users/usr_clx9reg0001/avatar/photo-173235.webp",
    "bio": "Penggemar gadget dan kopi nusantara.",
    "createdAt": "2026-11-20T08:00:00.000Z",
    "updatedAt": "2026-11-23T11:05:00.000Z"
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-23T11:06:00.000Z",
    "path": "/api/v1/profile/me",
    "requestId": "req-prof-get",
    "durationMs": 11
  }
}
```

> [!NOTE] Pengguna Tanpa Baris Profil
> Jika akun belum pernah memiliki baris di tabel `profiles`, endpoint tetap mengembalikan `200 OK` dengan `ProfileEntity` minimal (`{ userId, name, email, role, profileImage: null, avatar: null, avatarUrl: null }`).

**Kemungkinan Error:**

| HTTP Status | `error.code` | Kondisi |
| :--- | :--- | :--- |
| `401` | `UNAUTHORIZED` / `INVALID_TOKEN` | Belum login atau Access Token tidak valid/kedaluwarsa. |
| `401` | `SESSION_AUDIENCE_MISMATCH` | Token portal tidak sesuai header `X-Client-App`. |

---

## 2. Perbarui Profil Pribadi (`PATCH /api/v1/profile/me`)

Memperbarui sebagian atau seluruh field profil pengguna dalam satu transaksi atomik (`prisma.$transaction`) yang memperbarui `users.name` (bila dikirim dan tidak kosong setelah `.trim()`) serta melakukan `upsert` pada tabel `profiles`.

**Metadata Endpoint:**

- **Autentikasi**: Wajib (`JwtAuthGuard`)
- **Guards**: `JwtAuthGuard`, Global `ApiRateLimitGuard` (`mutation`: 90 req/60 dtk)

**Validasi Request Body (`UpdateProfileDto`):**

| Field | Tipe | Wajib | Aturan Validasi & Perilaku |
| :--- | :--- | :--- | :--- |
| `name` | `string` | Tidak | Maksimal 100 karakter. Memperbarui kolom `users.name` jika tidak kosong setelah `.trim()`. |
| `phoneNumber` | `string` | Tidak | Maksimal 50 karakter, otomatis `.trim()`. |
| `phone` | `string` | Tidak | Alias untuk `phoneNumber` (maksimal 50 karakter). Jika keduanya dikirim, `phone` menimpa `phoneNumber`. |
| `birthDate` | `string` | Tidak | Format ISO-8601 (`@IsDateString()`, contoh: `"1995-08-17"`). Disimpan sebagai `Date`. |
| `gender` | `string` | Tidak | Maksimal 20 karakter (contoh: `"MALE"`, `"FEMALE"`). |
| `profileImage` | `string` | Tidak | Maksimal 1000 karakter, wajib lolos `@IsSafeStorageUrl()`. Kirim string kosong `""` untuk menghapus avatar (`null`). |
| `avatar` | `string` | Tidak | Alias untuk `profileImage` (maksimal 1000 karakter, `@IsSafeStorageUrl()`). Jika keduanya dikirim, `avatar` menimpa `profileImage`. |
| `bio` | `string` | Tidak | Maksimal 500 karakter, otomatis `.trim()`. |

### Aturan Keamanan `@IsSafeStorageUrl()`

Validator `IsSafeStorageUrl` (`src/core/validators/safe-storage-url.validator.ts`) melindungi sistem dari Stored XSS dan SSRF:

- **Diizinkan**:
  - Nilai kosong (`""`, `null`, `undefined`).
  - Path relatif yang diawali `/files/`, `/uploads/`, atau `/storage/` dan **tidak** mengandung `..` (anti path-traversal). Contoh: `/files/public/users/usr_clx9reg0001/avatar/photo.webp`.
  - URL absolut `http://` atau `https://` yang origin-nya terdaftar pada allowlist (`ALLOWED_STORAGE_ORIGINS`, `FILE_GATEWAY_PUBLIC_URL`, `FILE_GATEWAY_BASE_URL`, `STORAGE_PUBLIC_URL`, `NEXT_PUBLIC_STORAGE_URL`, `CDN_URL`, `http://localhost:9000|8000|8001`, `https://cdn.larisin.com`, `https://cdn.projectsdeddy.my.id`).
- **Ditolak (`400 VALIDATION_ERROR`)**:
  - Skema berbahaya: `javascript:`, `vbscript:`, `data:`, `file:`.
  - Domain eksternal asing yang tidak ada di allowlist storage.

**Contoh cURL:**

```bash
curl -X PATCH http://localhost:8010/api/v1/profile/me \
  -H "Content-Type: application/json" \
  -H "X-Client-App: b2c-storefront" \
  -b cookies.txt \
  -d '{
    "name": "Budi Santoso Pratama",
    "phoneNumber": "+6281234567890",
    "birthDate": "1995-08-17",
    "gender": "MALE",
    "profileImage": "/files/public/users/usr_clx9reg0001/avatar/photo-173235.webp",
    "bio": "Penggemar gadget dan kopi nusantara."
  }'
```

**Respons Sukses `200 OK`:**

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": {
    "id": "prf_clx9prof0001",
    "userId": "usr_clx9reg0001",
    "name": "Budi Santoso Pratama",
    "email": "budi.santoso@example.com",
    "role": "CUSTOMER",
    "phoneNumber": "+6281234567890",
    "birthDate": "1995-08-17T00:00:00.000Z",
    "gender": "MALE",
    "profileImage": "/files/public/users/usr_clx9reg0001/avatar/photo-173235.webp",
    "avatar": "/files/public/users/usr_clx9reg0001/avatar/photo-173235.webp",
    "avatarUrl": "/files/public/users/usr_clx9reg0001/avatar/photo-173235.webp",
    "bio": "Penggemar gadget dan kopi nusantara.",
    "createdAt": "2026-11-20T08:00:00.000Z",
    "updatedAt": "2026-11-23T11:10:00.000Z"
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-23T11:10:00.000Z",
    "path": "/api/v1/profile/me",
    "requestId": "req-prof-patch",
    "durationMs": 28
  }
}
```

**Contoh Error Envelope (`400 VALIDATION_ERROR` — URL avatar dari domain tidak tepercaya):**

```json
{
  "success": false,
  "statusCode": 400,
  "message": "profileImage harus berupa URL penyimpanan file yang sah",
  "data": null,
  "error": {
    "code": "VALIDATION_ERROR",
    "details": null
  },
  "meta": {
    "timestamp": "2026-11-23T11:10:15.000Z",
    "path": "/api/v1/profile/me",
    "requestId": "req-prof-err"
  }
}
```

**Kemungkinan Error:**

| HTTP Status | `error.code` | Kondisi |
| :--- | :--- | :--- |
| `400` | `VALIDATION_ERROR` | URL avatar ditolak `@IsSafeStorageUrl()`, format `birthDate` tidak valid, atau panjang karakter melebihi batas. |
| `401` | `UNAUTHORIZED` / `INVALID_TOKEN` | Belum terautentikasi. |
| `404` | `USER_NOT_FOUND` | Akun tidak ditemukan atau sudah di-soft-delete. |

---

## 3. Unggah Media Kanonis (`POST /api/v1/media/upload/:context`)

Endpoint kanonis untuk mengunggah berkas secara stateless ke File Gateway sesuai kebijakan `MEDIA_UPLOAD_POLICIES`. Untuk foto profil, gunakan `:context = profile-avatar`.

**Metadata Endpoint:**

- **Autentikasi**: Wajib (`JwtAuthGuard`)
- **Guards**: `JwtAuthGuard`, Global `ApiRateLimitGuard` (`mutation`: 90 req/60 dtk)
- **Rate Limit Khusus Upload**: `MediaUploadRateLimiter` = **15 permintaan per 60 detik per pengguna** (Redis `ratelimit:media-upload:{userId}` dengan fallback in-memory FIFO)
- **HTTP Status Sukses**: `201 Created`

**Kebijakan Konteks yang Didukung (`MEDIA_UPLOAD_POLICIES`):**

| `:context` | MIME Diizinkan (Declared + Magic Bytes) | Ukuran Maks | Dimensi Maks | Folder Target | Catatan |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `profile-avatar` | `image/jpeg`, `image/png`, `image/webp` | **5 MB** | **4096 × 4096 px** | `users/{userId}/avatar` | Kanonis untuk foto profil pengguna. |
| `vendor-onboarding-ktp` | `image/jpeg`, `image/png`, `image/webp`, `application/pdf` | 5 MB | 4096 × 4096 px | `vendors/pending/{userId}/ktp` | PII sensitif; memblokir Platform Admin/Staff (`403 SELLER_CENTER_NOT_ELIGIBLE`). |
| `vendor-onboarding-npwp` | `image/jpeg`, `image/png`, `image/webp`, `application/pdf` | 5 MB | 4096 × 4096 px | `vendors/pending/{userId}/npwp` | PII sensitif; memblokir Platform Admin/Staff. |
| `vendor-onboarding-logo` | `image/jpeg`, `image/png`, `image/webp` | 2 MB | 4096 × 4096 px | `vendors/pending/{userId}/logo` | Memblokir Platform Admin/Staff. |
| `vendor-onboarding-banner` | `image/jpeg`, `image/png`, `image/webp` | 5 MB | 4096 × 4096 px | `vendors/pending/{userId}/banner` | Memblokir Platform Admin/Staff. |

**Contoh cURL (`multipart/form-data`):**

```bash
curl -X POST http://localhost:8010/api/v1/media/upload/profile-avatar \
  -H "X-Client-App: b2c-storefront" \
  -b cookies.txt \
  -F "file=@./avatar.webp"
```

**Respons Sukses `201 Created`:**

```json
{
  "success": true,
  "statusCode": 201,
  "message": "File berhasil diunggah",
  "data": {
    "fileId": "file_9a8b7c6d5e4f",
    "url": "/files/public/users/usr_clx9reg0001/avatar/photo-173235.webp",
    "public_url": "/files/public/users/usr_clx9reg0001/avatar/photo-173235.webp",
    "originalName": "avatar.webp",
    "mimeType": "image/webp",
    "size": 184320,
    "isOptimized": true
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-23T11:12:00.000Z",
    "path": "/api/v1/media/upload/profile-avatar",
    "requestId": "req-media-01",
    "durationMs": 215
  }
}
```

**Contoh Error Envelope (`413 Payload Too Large`):**

```json
{
  "success": false,
  "statusCode": 413,
  "message": "Ukuran file melebihi batas maksimal 5 MB",
  "data": null,
  "error": {
    "code": "MEDIA_TOO_LARGE",
    "details": {
      "maxFileSizeBytes": 5242880
    }
  },
  "meta": {
    "timestamp": "2026-11-23T11:12:30.000Z",
    "path": "/api/v1/media/upload/profile-avatar",
    "requestId": "req-media-413"
  }
}
```

**Contoh Error Envelope (`429 Too Many Requests` + Header `Retry-After`):**

```json
{
  "success": false,
  "statusCode": 429,
  "message": "Terlalu banyak permintaan unggah file. Silakan tunggu beberapa saat.",
  "data": null,
  "error": {
    "code": "RATE_LIMIT_EXCEEDED",
    "details": {
      "retryAfterSeconds": 42
    }
  },
  "meta": {
    "timestamp": "2026-11-23T11:13:00.000Z",
    "path": "/api/v1/media/upload/profile-avatar",
    "requestId": "req-media-429"
  }
}
```

**Kemungkinan Error:**

| HTTP Status | `error.code` | Kondisi |
| :--- | :--- | :--- |
| `400` | `BAD_REQUEST` | `:context` tidak dikenal, request bukan `multipart/form-data`, file tidak ditemukan dalam form-data, atau file berukuran 0 byte. |
| `400` | `MEDIA_TYPE_NOT_ALLOWED` | MIME header tidak diizinkan, magic bytes binary tidak cocok (anti-spoofing), atau polyglot mismatch. |
| `401` | `UNAUTHORIZED` / `INVALID_TOKEN` | Belum terautentikasi. |
| `403` | `SELLER_CENTER_NOT_ELIGIBLE` | Admin/Staf Platform mencoba mengunggah berkas `vendor-onboarding-*`. |
| `413` | `MEDIA_TOO_LARGE` | Ukuran berkas melebihi batas konteks (5 MB untuk `profile-avatar`). |
| `415` | `MEDIA_TYPE_NOT_ALLOWED` | Dimensi gambar melebihi `4096 × 4096 px` (anti decompression bomb). |
| `429` | `RATE_LIMIT_EXCEEDED` | Melebihi 15 unggahan per menit per pengguna (`Retry-After` dilampirkan). |

---

## 4. Legacy Alias Unggah Avatar (`POST /api/v1/users/:userId/media/avatar`)

Endpoint alias untuk kompatibilitas mundur klien lama. Menggunakan pipeline keamanan, validasi magic bytes, batas 5 MB, batas 4096 × 4096 px, dan `MediaUploadRateLimiter` (15 req/mnt/user) yang **identik** dengan `POST /api/v1/media/upload/profile-avatar`, ditambah validasi ketat **anti-IDOR self-only**.

> [!NOTE] Preferensi Rute Baru
> Untuk seluruh fitur frontend/mobile baru, gunakan rute kanonis `POST /api/v1/media/upload/profile-avatar` karena tidak memerlukan `:userId` pada URL.

**Metadata Endpoint:**

- **Autentikasi**: Wajib (`JwtAuthGuard`)
- **Kontrol Kepemilikan**: Strict self-only (`:userId === (currentUser.sub || currentUser.id)`). Bahkan Admin pun ditolak jika mencoba mengunggah ke `:userId` milik orang lain.
- **HTTP Status Sukses**: `201 Created`

**Contoh cURL:**

```bash
curl -X POST http://localhost:8010/api/v1/users/usr_clx9reg0001/media/avatar \
  -H "X-Client-App: b2c-storefront" \
  -b cookies.txt \
  -F "file=@./avatar.jpg"
```

**Respons Sukses `201 Created`:**

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Foto profil berhasil diunggah",
  "data": {
    "fileId": "file_1b2c3d4e5f6a",
    "url": "/files/public/users/usr_clx9reg0001/avatar/avatar-173236.jpg",
    "public_url": "/files/public/users/usr_clx9reg0001/avatar/avatar-173236.jpg",
    "originalName": "avatar.jpg",
    "mimeType": "image/jpeg",
    "size": 245760,
    "isOptimized": true
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-23T11:15:00.000Z",
    "path": "/api/v1/users/usr_clx9reg0001/media/avatar",
    "requestId": "req-leg-avatar",
    "durationMs": 198
  }
}
```

**Contoh Error Envelope (`403 FORBIDDEN` — Anti-IDOR):**

```json
{
  "success": false,
  "statusCode": 403,
  "message": "Anda tidak memiliki izin untuk mengunggah foto profil pengguna lain.",
  "data": null,
  "error": {
    "code": "FORBIDDEN",
    "details": {
      "userId": "usr_other_999"
    }
  },
  "meta": {
    "timestamp": "2026-11-23T11:15:10.000Z",
    "path": "/api/v1/users/usr_other_999/media/avatar",
    "requestId": "req-leg-idor"
  }
}
```

**Kemungkinan Error:** Sama seperti `POST /api/v1/media/upload/profile-avatar`, ditambah `403 FORBIDDEN` bila `:userId` tidak sama dengan `sub` pengguna pada JWT.

---

## Dokumen Terkait

- [Alur Bisnis Profil & Avatar](../20-business-flows/profile-and-avatar.md)
- [Kontrol Keamanan Upload & SSRF](../40-security/security-controls.md)
- [Katalog Kode Error](./error-codes.md)
