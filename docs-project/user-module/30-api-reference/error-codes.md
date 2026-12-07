---
title: Katalog Kode Error (ErrorCode) User Module
module: user-module
doc_type: api-reference
status: active
owner: Core Platform / User & Identity Engineering
last_reviewed: 2026-12-07
source_of_truth:
  - src/core/exceptions/error-codes.ts
  - src/core/exceptions/app.exception.ts
  - src/core/exceptions/GlobalExceptionFilter.ts
  - src/core/guards/permissions.guard.ts
  - src/core/security/api-rate-limit.guard.ts
  - src/core/infrastructure/file-gateway/file-uploader.service.ts
  - src/core/infrastructure/file-gateway/media-upload.policy.ts
  - src/core/infrastructure/file-gateway/media-upload-rate-limiter.service.ts
  - src/modules/auth/auth.service.ts
  - src/modules/auth/jwt-auth.guard.ts
  - src/modules/auth/service/brute-force-protection.service.ts
  - src/modules/auth/service/otp-auth.service.ts
  - src/modules/auth/service/register.service.ts
  - src/modules/auth/service/token.service.ts
  - src/modules/notification/service/otp.service.ts
  - src/modules/wishlist/service/wishlist.service.ts
---

# Katalog Kode Error (`ErrorCode`) User Module

Seluruh error HTTP pada Larisin Monolith distandarisasi oleh `GlobalExceptionFilter` (`src/core/exceptions/GlobalExceptionFilter.ts`) menggunakan konstanta enum `ErrorCode` (`src/core/exceptions/error-codes.ts`).

Dokumen ini menjadi referensi tunggal (*single source of truth*) bagi tim Frontend Web, Mobile, dan QA dalam menangani error secara deterministik menggunakan `error.code` (bukan mencocokkan string `message`).

---

## Struktur Standar Error Envelope

Setiap respons gagal (`4xx` / `5xx`) selalu memiliki struktur JSON berikut dan menyertakan response header `x-trace-id` (ditambah header RFC 9110 `Retry-After` pada status `429`):

```json
{
  "success": false,
  "statusCode": 400,
  "message": "Pesan ramah pengguna dalam Bahasa Indonesia",
  "data": null,
  "error": {
    "code": "ERROR_CODE_ENUM",
    "details": null
  },
  "meta": {
    "timestamp": "2026-11-23T12:20:00.000Z",
    "path": "/api/v1/...",
    "requestId": "req-err-001"
  }
}
```

> [!WARNING] Implementation Note
> - `RolesService` (`src/modules/user/service/roles.service.ts`) saat ini masih melempar raw NestJS `BadRequestException` dan `NotFoundException`, sehingga `error.code` pada endpoint RBAC tertentu bernilai `"Bad Request"` atau `"Not Found"` alih-alih enum `ErrorCode`.
> - Beberapa nilai di enum `ErrorCode` (`SESSION_EXPIRED`, `LOGIN_FAILED_ATTEMPTS_EXCEEDED`, `OTP_INVALID`) tetap reserved; `SSO_TOKEN_INVALID` kini aktif untuk tiket SSO invalid/kedaluwarsa/sudah dipakai.

---

## 1. Error Umum, Validasi & Rate Limit

| `error.code` | HTTP Status | Sumber / Pemicu Aktual | Rekomendasi Aksi UI (Frontend / Mobile) |
| :--- | :--- | :--- | :--- |
| `VALIDATION_ERROR` | `400` | Global `ValidationPipe` (gagal validasi `class-validator` DTO) atau `ValidationAppException`. | Tandai field form terkait sebagai tidak valid dan tampilkan `message`. |
| `BAD_REQUEST` | `400` | Parameter wajib hilang di luar DTO (mis. email/token kosong, kompleksitas password lemah, konteks upload tidak dikenal). | Tampilkan pesan inline atau toast error sesuai `message`. |
| `UNAUTHORIZED` | `401` *(atau `400` pada mismatch password saat `changePassword`)* | Token tidak dikirim (`JwtAuthGuard`), email/password login salah (`details.remainingAttempts`), akun nonaktif, atau password lama tidak cocok di `/change-password`. | Pada `401` di endpoint terproteksi: coba silent refresh (`POST /auth/refresh`) 1x, jika tetap gagal arahkan ke halaman login. Pada `/login`: tampilkan sisa percobaan dari `error.details.remainingAttempts`. |
| `FORBIDDEN` | `403` | Aksi dilarang, mis. mencoba mengunggah avatar ke `:userId` orang lain pada `POST /users/:userId/media/avatar`. | Tampilkan toast peringatan akses ditolak; jangan retry otomatis. |
| `INSUFFICIENT_PERMISSION` | `403` | `PermissionsGuard` menolak akses karena izin tidak cukup atau pelanggaran Strict Portal Segregation (`details.required`). | Sembunyikan fitur yang tidak berhak diakses atau tampilkan halaman *403 Access Denied*. |
| `NOT_FOUND` | `404` | Resource tidak ditemukan atau bukan milik pengguna (mis. alamat ID tidak ditemukan pada `AddressService`). | Refresh state daftar lokal dan tampilkan empty/not-found state. |
| `CONFLICT` | `409` | Duplikasi data unik (mis. nama custom role tenant sudah dipakai / nama sistem reserved di `UserContractImpl`). | Minta pengguna memilih nama/nilai lain dan pertahankan input form. |
| `UNPROCESSABLE_ENTITY` | `422` | Payload valid secara sintaks namun tidak dapat diproses secara semantik bisnis. | Tampilkan pesan error bisnis spesifik kepada pengguna. |
| `RATE_LIMIT_EXCEEDED` | `429` + `Retry-After` | `ApiRateLimitGuard`, `RegisterService` (5 req/mnt/IP), atau `MediaUploadRateLimiter` (15 req/mnt/user). `details` berisi `retryAfterSeconds` atau `remainingSeconds`. | Nonaktifkan tombol submit selama durasi header `Retry-After` (atau `details.retryAfterSeconds`) dan tampilkan hitung mundur. |
| `INTERNAL_SERVER_ERROR` | `500` *(atau `503` via `ServiceUnavailableAppException`)* | Kegagalan tak terduga server atau layanan tidak tersedia. | Tampilkan pesan generik "Terjadi gangguan sistem, coba lagi nanti" + tampilkan `meta.requestId` untuk laporan ke CS. |
| `UNKNOWN_ERROR` | Bervariasi | Fallback terakhir pada `GlobalExceptionFilter`. | Tampilkan pesan fallback generik dan laporkan ke telemetry/Sentry dengan `meta.requestId`. |

---

## 2. Error Autentikasi, Sesi, Akun & SSO

| `error.code` | HTTP Status | Sumber / Pemicu Aktual | Rekomendasi Aksi UI (Frontend / Mobile) |
| :--- | :--- | :--- | :--- |
| `USER_ALREADY_EXISTS` | `400` | Email sudah terdaftar saat `POST /auth/register`, `POST /users`, atau `POST /admin/users/staff` (`details: { email }`). | Tampilkan tautan cepat "Sudah punya akun? Masuk sekarang" atau "Lupa kata sandi?". |
| `USER_NOT_FOUND` | `404` *(atau `400` di `OtpAuthService` / `AddressService.create`)* | ID pengguna atau email tidak ditemukan / nonaktif. `verifyResetPasswordOtp` menggunakan `OTP_EXPIRED_OR_NOT_FOUND` untuk mencegah enumerasi. | Pada form login OTP: tawarkan tombol "Daftar Akun Baru". Pada panel admin: refresh tabel pengguna. |
| `ROLE_NOT_FOUND` | `404` | `roleId` tidak ditemukan saat `POST /admin/users/staff`. | Muat ulang daftar pilihan role (`GET /api/v1/roles`). |
| `INVALID_TOKEN` | `401` | Access token kedaluwarsa/rusak (`JwtAuthGuard`) atau Refresh token kedaluwarsa/dicabut/terdeteksi reuse (`TokenService`). | Untuk Access Token: jalankan silent refresh 1x. Untuk Refresh Token: bersihkan state sesi lokal dan arahkan ke halaman login. |
| `SESSION_AUDIENCE_MISMATCH` | `401` | Token `b2c-storefront` digunakan dengan header `X-Client-App: b2b-portal` (atau sebaliknya) di `JwtAuthGuard`. | Periksa konfigurasi header `X-Client-App` di HTTP client dan arahkan ke portal/alur login yang tepat. |
| `SELLER_CENTER_NOT_ELIGIBLE` | `403` | Admin/Staf Platform mencoba `POST /auth/sso-handoff`, `POST /auth/sso-verify`, atau unggah berkas `vendor-onboarding-*`. | Tampilkan modal informasi bahwa akun Admin Platform tidak dapat membuka/mengelola toko dan harus memakai akun terpisah. |
| `ACCOUNT_LOCKED_OUT` | `403` | `BruteForceProtectionService`: 5x gagal login kata sandi → terkunci 15 menit (`details: { remainingSeconds, lockoutMinutes }`). | Nonaktifkan tombol login dengan timer hitung mundur dari `details.remainingSeconds` dan sarankan fitur "Lupa Kata Sandi". |
| `SESSION_EXPIRED` | `401` *(Reserved)* | Terdefinisi di `ErrorCode`; runtime saat ini memancarkan `INVALID_TOKEN` untuk token kedaluwarsa. | Tangani sama seperti `INVALID_TOKEN` (silent refresh → login). |
| `SSO_TOKEN_INVALID` | `401` | Tiket `sso:{token}` tidak ada, kedaluwarsa, rusak, sudah dipakai, atau terikat pada sesi sumber yang sudah dicabut (`AuthService.ssoExchange`). | Pada halaman `/sso`, tampilkan pesan tautan kedaluwarsa dan tombol "Kembali ke Storefront & Ulangi SSO". |
| `LOGIN_FAILED_ATTEMPTS_EXCEEDED` | `403` *(Reserved)* | Terdefinisi di `ErrorCode`; `BruteForceProtectionService` saat ini memancarkan `ACCOUNT_LOCKED_OUT`. | Tangani sama seperti `ACCOUNT_LOCKED_OUT`. |

---

## 3. Error OTP & Step-Up 2FA

| `error.code` | HTTP Status | Sumber / Pemicu Aktual | Rekomendasi Aksi UI (Frontend / Mobile) |
| :--- | :--- | :--- | :--- |
| `OTP_COOLDOWN_ACTIVE` | `400` | Meminta/kirim ulang OTP sebelum jeda 60 detik berakhir (`details: { remainingSeconds }`). | Sinkronkan timer hitung mundur tombol "Kirim Ulang OTP" menggunakan `details.remainingSeconds`. |
| `OTP_HOURLY_LIMIT_EXCEEDED` | `400` | Permintaan OTP mencapai batas 5 kali dalam 1 jam (`details: { remainingSeconds }`). | Nonaktifkan tombol kirim ulang OTP dan informasikan waktu tunggu kepada pengguna. |
| `OTP_LOCKED` | `403` | Identitas diblokir OTP selama 15 menit akibat salah verifikasi 5 kali (`details: { remainingSeconds }`). | Tutup input OTP, tampilkan timer blokir dari `details.remainingSeconds`. |
| `OTP_EXPIRED_OR_NOT_FOUND` | `400` | OTP sudah melewati TTL 5 menit, sudah dipakai, atau sesi pending registrasi (10 menit) kedaluwarsa. | Kosongkan input OTP dan sorot tombol "Kirim Ulang Kode OTP". |
| `OTP_INVALID_CODE` | `400` | Kode 6 digit tidak sesuai hash SHA-256 (`details: { remainingAttempts }`). | Goyang (*shake*) input OTP, bersihkan digit, dan tampilkan sisa percobaan dari `details.remainingAttempts`. |
| `OTP_MAX_ATTEMPTS_EXCEEDED` | `400` | Salah memasukkan OTP sebanyak 5 kali; OTP dihapus dan akun masuk lockout 15 menit (`details: { remainingAttempts: 0, lockoutSeconds: 900 }`). | Alihkan UI ke tampilan terkunci sementara selama `details.lockoutSeconds`. |
| `OTP_INVALID` | `400` *(Reserved)* | Terdefinisi di `ErrorCode`; `OtpService` aktif memancarkan `OTP_INVALID_CODE` / `OTP_EXPIRED_OR_NOT_FOUND`. | Tangani sama seperti `OTP_INVALID_CODE`. |
| `STEP_UP_OTP_REQUIRED` | `400` | `/auth/change-password` dipanggil tanpa OTP, atau `/auth/password` dipakai oleh akun privileged / customer tanpa sesi segar atau trusted device valid. | Buka modal Step-Up OTP dan panggil `POST /api/v1/auth/step-up/request-otp`. |
| `PRIVILEGED_2FA_REQUIRED` | **`400`** | `OtpAuthService` menolak login OTP passwordless untuk akun `isPrivilegedAccount()`, serta menolak resend/verifikasi tanpa pre-auth password yang sah; direct password-change tanpa OTP juga ditolak saat enforcement aktif. | Alihkan pengguna otomatis ke tab **Login dengan Kata Sandi** atau modal Step-Up, sesuai alurnya. |

---

## 4. Error Unggah Media & Wishlist

| `error.code` | HTTP Status | Sumber / Pemicu Aktual | Rekomendasi Aksi UI (Frontend / Mobile) |
| :--- | :--- | :--- | :--- |
| `MEDIA_TYPE_NOT_ALLOWED` | `400` *(MIME/magic bytes)* atau `415` *(dimensi > 4096×4096 px)* | `verifyFileMagicBytes()` atau `FileUploaderService.uploadWithPolicy()` (`details: { declaredMime, detectedMime }` atau `{ width, height, maxDimensionPx }`). | Tampilkan pesan format/dimensi yang didukung (JPEG/PNG/WEBP, maks 4096×4096 px) dan reset file picker. |
| `MEDIA_TOO_LARGE` | `413` | `FileUploaderService.uploadWithPolicy()` saat ukuran file > batas konteks (5 MB untuk `profile-avatar`, `details: { maxFileSizeBytes }`). | Tampilkan batas ukuran maksimal (5 MB) dan sarankan kompresi gambar sebelum unggah ulang. |
| `PRODUCT_NOT_FOUND` | `404` | `WishlistService.add()` saat produk tidak ditemukan atau tidak layak beli (`details: { productId }`). | Hapus status optimistik Love dan tampilkan toast "Produk sudah tidak tersedia". |
| `WISHLIST_LIMIT_REACHED` | `409` | `WishlistService.add()` saat pengguna sudah memiliki 500 produk di wishlist (`details: { limit: 500 }`). | Rollback tombol Love dan tampilkan dialog "Wishlist penuh (maks 500). Kelola Wishlist" dengan tautan ke halaman Wishlist. |

---

## Contoh Respons JSON Error Lengkap

### 1. `VALIDATION_ERROR` (`400 Bad Request`)

```json
{
  "success": false,
  "statusCode": 400,
  "message": "Email tidak valid, Password minimal 8 karakter",
  "data": null,
  "error": {
    "code": "VALIDATION_ERROR",
    "details": null
  },
  "meta": {
    "timestamp": "2026-11-23T12:21:00.000Z",
    "path": "/api/v1/auth/register",
    "requestId": "req-err-val"
  }
}
```

### 2. `OTP_INVALID_CODE` (`400 Bad Request`)

```json
{
  "success": false,
  "statusCode": 400,
  "message": "Kode OTP tidak sesuai. Sisa kesempatan mencoba: 4 kali.",
  "data": null,
  "error": {
    "code": "OTP_INVALID_CODE",
    "details": {
      "remainingAttempts": 4
    }
  },
  "meta": {
    "timestamp": "2026-11-23T12:22:00.000Z",
    "path": "/api/v1/auth/login-otp/verify",
    "requestId": "req-err-otp"
  }
}
```

### 3. `RATE_LIMIT_EXCEEDED` (`429 Too Many Requests` + Header `Retry-After`)

Response Headers:

```http
HTTP/1.1 429 Too Many Requests
X-Trace-Id: req-err-429
X-RateLimit-Limit: 25
X-RateLimit-Remaining: 0
X-RateLimit-Reset: 1795436580
Retry-After: 48
```

Response Body:

```json
{
  "success": false,
  "statusCode": 429,
  "message": "Terlalu banyak permintaan. Silakan coba lagi dalam 48 detik.",
  "data": null,
  "error": {
    "code": "RATE_LIMIT_EXCEEDED",
    "details": {
      "retryAfterSeconds": 48,
      "tier": "auth_sensitive"
    }
  },
  "meta": {
    "timestamp": "2026-11-23T12:23:00.000Z",
    "path": "/api/v1/auth/login",
    "requestId": "req-err-429"
  }
}
```

### 4. `INSUFFICIENT_PERMISSION` (`403 Forbidden`)

```json
{
  "success": false,
  "statusCode": 403,
  "message": "Akses ditolak: izin \"user:read atau user:manage\" diperlukan",
  "data": null,
  "error": {
    "code": "INSUFFICIENT_PERMISSION",
    "details": {
      "required": ["user:read", "user:manage"]
    }
  },
  "meta": {
    "timestamp": "2026-11-23T12:24:00.000Z",
    "path": "/api/v1/admin/users",
    "requestId": "req-err-perm"
  }
}
```

---

## Dokumen Terkait

- [Panduan Standar API & Envelope](./README.md)
- [Referensi API Autentikasi](./auth.md)
- [Kontrol Keamanan User Module](../40-security/security-controls.md)
