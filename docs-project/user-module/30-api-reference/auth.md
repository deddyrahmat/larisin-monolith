---
title: Referensi API Autentikasi & Sesi (Auth)
module: user-module
doc_type: api-reference
status: active
owner: Core Platform / User & Identity Engineering
last_reviewed: 2026-12-09
source_of_truth:
  - src/modules/auth/auth.controller.ts
  - src/modules/auth/auth.service.ts
  - src/modules/auth/service/password-management.service.ts
  - src/modules/auth/service/sso-auth.service.ts
  - src/modules/auth/service/session-logout.service.ts
  - src/modules/auth/session/auth-http.helper.ts
  - src/modules/auth/utils/password-policy.util.ts
  - src/modules/auth/dto/register.dto.ts
  - src/modules/auth/dto/login.dto.ts
  - src/modules/auth/dto/otp.dto.ts
  - src/modules/auth/dto/password.dto.ts
  - src/modules/auth/dto/logout.dto.ts
  - src/modules/auth/service/register.service.ts
  - src/modules/auth/service/password-auth.service.ts
  - src/modules/auth/service/otp-auth.service.ts
  - src/modules/auth/service/token.service.ts
  - src/modules/auth/service/brute-force-protection.service.ts
  - src/modules/auth/session/auth-claims.service.ts
  - src/modules/auth/session/auth-cookie.service.ts
  - src/modules/auth/session/auth-session.store.ts
  - src/modules/auth/session/trusted-device.service.ts
  - src/modules/auth/session/security-audit.service.ts
  - src/modules/auth/jwt-auth.guard.ts
  - src/modules/auth/optional-jwt-auth.guard.ts
  - src/modules/notification/service/otp.service.ts
---

# Referensi API Autentikasi & Sesi (`/api/v1/auth`)

Dokumen ini mendokumentasikan secara lengkap seluruh **25 handler method** (**31 jalur URL** termasuk 6 rute alias legacy) pada `AuthController`. Setiap endpoint mengikuti standar pembungkus `ResponseInterceptor` dan `GlobalExceptionFilter` (lihat [Panduan Standar API](./README.md)).

## Peta Cepat Seluruh Endpoint Auth

| No | Method | Path Kanonis | Alias Legacy | Guard | HTTP Sukses |
| :--- | :--- | :--- | :--- | :--- | :--- |
| 1 | `POST` | `/api/v1/auth/register` | — | Publik | `201 Created` |
| 2 | `POST` | `/api/v1/auth/verify-otp` | — | Publik | `200 OK` |
| 3 | `POST` | `/api/v1/auth/resend-otp` | — | Publik | `200 OK` |
| 4 | `POST` | `/api/v1/auth/login` | — | Publik | `200 OK` |
| 5 | `POST` | `/api/v1/auth/login-otp/request` | `/api/v1/auth/request-login-otp` | Publik | `200 OK` |
| 6 | `POST` | `/api/v1/auth/login-otp/verify` | `/api/v1/auth/verify-login-otp` | Publik | `200 OK` |
| 7 | `POST` | `/api/v1/auth/login-otp/resend` | `/api/v1/auth/resend-login-otp` | Publik | `200 OK` |
| 8 | `GET` | `/api/v1/auth/me` | — | `JwtAuthGuard` | `200 OK` |
| 9 | `GET` | `/api/v1/auth/session` | — | `OptionalJwtAuthGuard` | `200 OK` |
| 10 | `POST` | `/api/v1/auth/refresh` | — | Publik (Refresh Token) | `200 OK` |
| 11 | `POST` | `/api/v1/auth/logout` | — | `OptionalJwtAuthGuard` | `200 OK` |
| 12 | `POST` | `/api/v1/auth/step-up/request-otp` | `/api/v1/auth/password/otp` | `JwtAuthGuard` | `200 OK` |
| 13 | `POST` | `/api/v1/auth/change-password` | — | `JwtAuthGuard` | `200 OK` |
| 14 | `POST` | `/api/v1/auth/password` | — | `JwtAuthGuard` | `200 OK` |
| 15 | `POST` | `/api/v1/auth/forgot-password` | — | Publik | `200 OK` |
| 16 | `POST` | `/api/v1/auth/reset-password/verify-otp` | `/api/v1/auth/forgot-password/verify-otp` | Publik | `200 OK` |
| 17 | `POST` | `/api/v1/auth/reset-password/resend-otp` | `/api/v1/auth/forgot-password/resend-otp` | Publik | `200 OK` |
| 18 | `POST` | `/api/v1/auth/reset-password/verify` | — | Publik | `200 OK` |
| 19 | `POST` | `/api/v1/auth/reset-password` | — | Publik | `200 OK` |
| 20 | `GET` | `/api/v1/auth/security-audit?limit=20` | — | `JwtAuthGuard` | `200 OK` |
| 21 | `GET` | `/api/v1/auth/trusted-devices` | — | `JwtAuthGuard` | `200 OK` |
| 22 | `DELETE` | `/api/v1/auth/trusted-devices/:deviceId` | — | `JwtAuthGuard` | `200 OK` |
| 23 | `DELETE` | `/api/v1/auth/trusted-devices` | — | `JwtAuthGuard` | `200 OK` |
| 24 | `POST` | `/api/v1/auth/sso-handoff` | — | `JwtAuthGuard` | `200 OK` |
| 25 | `POST` | `/api/v1/auth/sso-verify` | — | Publik (One-Time SSO Token) | `200 OK` |

> [!NOTE] Konvensi Claims RBAC & Channel OTP
> - Untuk akun `CUSTOMER`, `VENDOR_OWNER`, dan `VENDOR_STAFF`, nilai `global_permissions` selalu `[]`. Hanya akun Admin/Staf Platform (`SUPER_ADMIN`, `ADMIN`, `CS`, `STAFF_PROMO`, dll.) yang memiliki `global_permissions` non-kosong, dan sesuai kebijakan *Strict Portal Segregation*, `tenant_permissions` mereka selalu `{}`.
> - Properti `channel?: "EMAIL" | "WHATSAPP"` diterima dan divalidasi oleh DTO OTP, namun saat ini `OtpService.sendOtp()` selalu mengirim melalui `[NotificationChannel.EMAIL]`.

---

## 1. Registrasi & Verifikasi Email

### 1.1 Registrasi Akun Pelanggan (`POST /api/v1/auth/register`)

Mendaftarkan akun baru dengan peran bawaan `CUSTOMER`. Mendukung dua mode berdasarkan variabel lingkungan `ENABLE_REGISTRATION_OTP`:

- **Default (`ENABLE_REGISTRATION_OTP !== 'true'`)**: *Seamless 1-Click Registration* — akun dibuat bersama profil dan role `Customer`, token sesi diterbitkan; untuk web backend menetapkan cookie sesi HttpOnly dan mengembalikan `autoLoggedIn: true` beserta profil pengguna. Raw access/refresh token tidak disertakan pada respons web.
- **Mode OTP (`ENABLE_REGISTRATION_OTP === 'true'`)**: menyimpan data pending di Redis (`otp:reg:{email}`, TTL 600 detik) dan mengirim OTP 6 digit (`OtpPurpose.REGISTRATION`, TTL 300 detik).

**Metadata Endpoint:**

- **Autentikasi**: Publik (tidak memerlukan token)
- **Guards**: Global `ApiRateLimitGuard` (`auth_sensitive`: 25 req/60 dtk per IP)
- **Rate Limit Domain**: `REGISTER_RATE_LIMIT_PER_MINUTE` (default 5 req/60 dtk per IP non-loopback, Redis `ratelimit:register:ip:{ip}`)

**Validasi Request Body (`RegisterDto`):**

| Field | Tipe | Wajib | Aturan Validasi |
| :--- | :--- | :--- | :--- |
| `email` | `string` | Ya | Format email valid (`@IsEmail`), maksimal 255 karakter, dinormalisasi ke lowercase & trimmed (`normalizeEmail`). |
| `name` | `string` | Ya | String, otomatis `.trim()`, panjang 2–100 karakter. |
| `password` | `string` | Ya | Panjang 8–72 karakter dan maksimal 72 byte UTF-8 (batas bcrypt), wajib mengandung huruf besar, huruf kecil, serta angka atau simbol. |
| `trustDevice` | `boolean` | Tidak | Mendaftarkan perangkat sebagai trusted device setelah registrasi berhasil. |
| `deviceName` | `string` | Tidak | Nama perangkat opsional, maksimal 100 karakter. |

**Contoh cURL:**

```bash
curl -X POST http://localhost:8010/api/v1/auth/register \
  -H "Content-Type: application/json" \
  -H "X-Client-App: b2c-storefront" \
  -d '{
    "email": "budi.santoso@example.com",
    "name": "Budi Santoso",
    "password": "Password123!"
  }'
```

**Respons Sukses `201 Created` (Mode Default / Seamless — set 3 cookie HttpOnly untuk Web; access/refresh token hanya untuk Mobile):**

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Pendaftaran berhasil. Selamat datang di Larisin.",
  "data": {
    "requiresOtp": false,
    "autoLoggedIn": true,
    "user": {
      "id": "usr_clx9reg0001",
      "email": "budi.santoso@example.com",
      "name": "Budi Santoso",
      "role": "CUSTOMER",
      "primaryRole": "CUSTOMER",
      "avatarUrl": null,
      "global_permissions": [],
      "tenant_permissions": {}
    }
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-23T10:20:00.000Z",
    "path": "/api/v1/auth/register",
    "requestId": "req-reg-01",
    "durationMs": 142
  }
}
```

**Respons Sukses `201 Created` (Mode `ENABLE_REGISTRATION_OTP=true`):**

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Kode OTP verifikasi telah dikirim ke email Anda. Berlaku selama 5 menit.",
  "data": {
    "requiresOtp": true,
    "email": "budi.santoso@example.com",
    "maskedEmail": "bu***o@example.com"
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-23T10:20:00.000Z",
    "path": "/api/v1/auth/register",
    "requestId": "req-reg-02",
    "durationMs": 95
  }
}
```

**Kemungkinan Error:**

| HTTP Status | `error.code` | Kondisi |
| :--- | :--- | :--- |
| `400` | `VALIDATION_ERROR` | Payload gagal validasi DTO (`email`, `name`, atau kompleksitas `password`). |
| `400` | `USER_ALREADY_EXISTS` | Email sudah terdaftar di database (`details: { email }`). |
| `400` | `OTP_COOLDOWN_ACTIVE` | Mode OTP aktif dan cooldown 60 detik belum habis (`details: { remainingSeconds }`). |
| `400` | `OTP_HOURLY_LIMIT_EXCEEDED` | Mode OTP aktif dan kuota 5 OTP/jam tercapai. |
| `403` | `OTP_LOCKED` | Identitas email sedang terkunci OTP selama 15 menit. |
| `429` | `RATE_LIMIT_EXCEEDED` | Melebihi kuota pendaftaran per menit per IP (`Retry-After` header dilampirkan). |

---

### 1.2 Verifikasi OTP Registrasi (`POST /api/v1/auth/verify-otp`)

Menyelesaikan pendaftaran pada mode `ENABLE_REGISTRATION_OTP=true` dengan memverifikasi OTP 6 digit, membuat akun di PostgreSQL, dan secara opsional mendaftarkan *Trusted Device*.

**Metadata Endpoint:**

- **Autentikasi**: Publik
- **Konteks aplikasi**: Hanya `b2c-storefront`; endpoint menolak request dari `b2b-portal`.
- **Guards**: Global `ApiRateLimitGuard` (`auth_sensitive`: 25 req/60 dtk)
- **Rate Limit Domain**: Maksimal 5 kali salah OTP → lockout 15 menit (`otp:lockout:{email}`)

**Validasi Request Body (`VerifyOtpDto`):**

| Field | Tipe | Wajib | Aturan Validasi |
| :--- | :--- | :--- | :--- |
| `email` | `string` | Salah satu (`email` / `identifier`) | Format email valid (`@IsEmail`). |
| `identifier` | `string` | Salah satu (`email` / `identifier`) | Alias email untuk kompatibilitas klien. |
| `otp` | `string` | Ya | Tepat 6 digit angka (`/^[0-9]{6}$/`). |
| `trustDevice` | `boolean` | Tidak | Jika `true`, mendaftarkan perangkat ke Redis (TTL 30 hari). |
| `deviceName` | `string` | Tidak | Label perangkat opsional (contoh: `"MacBook Pro Chrome"`). |

**Contoh cURL:**

```bash
curl -X POST http://localhost:8010/api/v1/auth/verify-otp \
  -H "Content-Type: application/json" \
  -H "X-Client-App: b2c-storefront" \
  -c cookies.txt \
  -d '{
    "email": "budi.santoso@example.com",
    "otp": "482910",
    "trustDevice": true,
    "deviceName": "Chrome Windows"
  }'
```

**Respons Sukses `200 OK` (Web — menulis 3 cookie sesi dan cookie `trusted_device` bila diminta; token sesi dan `trustedDevice.rawToken` tidak dikirim di body):**

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Pendaftaran berhasil. Selamat datang di Larisin.",
  "data": {
    "requiresOtp": false,
    "autoLoggedIn": true,
    "user": {
      "id": "usr_clx9reg0001",
      "email": "budi.santoso@example.com",
      "name": "Budi Santoso",
      "role": "CUSTOMER",
      "primaryRole": "CUSTOMER",
      "global_permissions": [],
      "tenant_permissions": {}
    },
    "trustedDevice": {
      "deviceId": "dev-9f2a10c4-41d2-4d71-8c34-b0827f60d2e1",
      "deviceName": "Chrome Windows"
    }
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-23T10:21:00.000Z",
    "path": "/api/v1/auth/verify-otp",
    "requestId": "req-votp-01",
    "durationMs": 68
  }
}
```

**Respons Sukses `200 OK` (Mobile — header `X-Client-Type: mobile`, menyertakan `rawToken` di `trustedDevice`):**

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Pendaftaran berhasil. Selamat datang di Larisin.",
  "data": {
    "requiresOtp": false,
    "autoLoggedIn": true,
    "user": {
      "id": "usr_clx9reg0001",
      "email": "budi.santoso@example.com",
      "name": "Budi Santoso",
      "role": "CUSTOMER",
      "primaryRole": "CUSTOMER",
      "global_permissions": [],
      "tenant_permissions": {}
    },
    "accessToken": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
    "refreshToken": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
    "expiresIn": 900,
    "trustedDevice": {
      "deviceId": "dev-9f2a10c4-41d2-4d71-8c34-b0827f60d2e1",
      "rawToken": "8f3c9d1a0b2e4f6a8c0d2e4f6a8b0c2d4e6f8a0b2c4d6e8f0a2b4c6d8e0f2a4b",
      "deviceName": "Larisin Android"
    }
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-23T10:21:00.000Z",
    "path": "/api/v1/auth/verify-otp",
    "requestId": "req-votp-02",
    "durationMs": 71
  }
}
```

**Kemungkinan Error:**

| HTTP Status | `error.code` | Kondisi |
| :--- | :--- | :--- |
| `400` | `BAD_REQUEST` | Baik `email` maupun `identifier` tidak disertakan. |
| `400` | `OTP_EXPIRED_OR_NOT_FOUND` | Sesi registrasi pending (`otp:reg:{email}`) atau OTP telah kedaluwarsa. |
| `400` | `OTP_INVALID_CODE` | Kode OTP salah (`details: { remainingAttempts }`). |
| `400` | `OTP_MAX_ATTEMPTS_EXCEEDED` | Salah 5 kali; OTP dihapus dan akun terkunci OTP 15 menit. |
| `400` | `USER_ALREADY_EXISTS` | Race condition: email sudah terbuat di DB. |
| `403` | `OTP_LOCKED` | Email sedang dalam masa blokir OTP (`details: { remainingSeconds }`). |

---

### 1.3 Kirim Ulang OTP Registrasi (`POST /api/v1/auth/resend-otp`)

Mengirim ulang OTP registrasi selama sesi pending di Redis (`otp:reg:{email}`) masih aktif dan memperpanjang TTL sesi pending ke 600 detik.

**Metadata Endpoint:**

- **Autentikasi**: Publik
- **Guards**: Global `ApiRateLimitGuard` (`auth_sensitive`: 25 req/60 dtk)
- **Rate Limit Domain**: Cooldown 60 detik per email, maksimal 5 permintaan/jam

**Validasi Request Body (`ResendOtpDto`):**

| Field | Tipe | Wajib | Aturan Validasi |
| :--- | :--- | :--- | :--- |
| `email` | `string` | Salah satu (`email` / `identifier`) | Format email valid (`@IsEmail`). |
| `identifier` | `string` | Salah satu (`email` / `identifier`) | Alias email. |
| `channel` | `'EMAIL' \| 'WHATSAPP'` | Tidak | Opsional (`@IsIn(['EMAIL', 'WHATSAPP'])`). |

**Contoh cURL:**

```bash
curl -X POST http://localhost:8010/api/v1/auth/resend-otp \
  -H "Content-Type: application/json" \
  -d '{
    "email": "budi.santoso@example.com",
    "channel": "EMAIL"
  }'
```

**Respons Sukses `200 OK`:**

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Kode OTP baru telah dikirim ke email Anda. Berlaku selama 5 menit.",
  "data": {
    "email": "budi.santoso@example.com",
    "maskedEmail": "bu***o@example.com"
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-23T10:22:00.000Z",
    "path": "/api/v1/auth/resend-otp",
    "requestId": "req-rotp-01",
    "durationMs": 45
  }
}
```

**Kemungkinan Error:**

| HTTP Status | `error.code` | Kondisi |
| :--- | :--- | :--- |
| `400` | `BAD_REQUEST` | Email tidak disertakan atau tidak ada sesi registrasi aktif untuk email ini. |
| `400` | `OTP_COOLDOWN_ACTIVE` | Jeda 60 detik belum selesai (`details: { remainingSeconds }`). |
| `400` | `OTP_HOURLY_LIMIT_EXCEEDED` | Kuota 5 pengiriman per jam tercapai. |
| `403` | `OTP_LOCKED` | Akun sedang terkunci OTP 15 menit. |

---

## 2. Login Kata Sandi & Login OTP (Passwordless / 2FA)

### 2.1 Login dengan Email & Kata Sandi (`POST /api/v1/auth/login`)

Mengautentikasi pengguna dengan kata sandi (dilindungi *Constant-Time Dummy Bcrypt* terhadap timing-attack dan brute-force lockout 5x gagal → blokir 15 menit).

Jika `ENFORCE_PRIVILEGED_2FA=true` dan pengguna memiliki peran istimewa (`VENDOR_OWNER`, `VENDOR_STAFF`, `SUPER_ADMIN`, `ADMIN`) serta perangkat belum dipercaya (`trusted_device` tidak valid), respons mengembalikan `requiresOtp: true` tanpa menerbitkan token; klien wajib melanjutkan ke `POST /api/v1/auth/login-otp/verify`.

**Metadata Endpoint:**

- **Autentikasi**: Publik
- **Guards**: Global `ApiRateLimitGuard` (`auth_sensitive`: 25 req/60 dtk)
- **Rate Limit Domain**: Brute-force 5 percobaan gagal per 15 menit (`auth:attempts:{email}`) → lockout 15 menit (`auth:lockout:{email}`)

**Validasi Request Body (`LoginDto`):**

| Field | Tipe | Wajib | Aturan Validasi |
| :--- | :--- | :--- | :--- |
| `email` | `string` | Ya | Format email valid (`@IsEmail`). |
| `password` | `string` | Ya | String, minimal 6 karakter (`@MinLength(6)`). |
| `trustDevice` | `boolean` | Tidak | Jika `true`, mendaftarkan perangkat sebagai Trusted Device (30 hari). |
| `deviceName` | `string` | Tidak | Nama perangkat opsional (bila kosong diparsing dari `User-Agent`). |
| `deviceId` | `string` | Tidak | Alternatif body untuk header `X-Device-Id`. |
| `trustedDeviceToken` | `string` | Tidak | Alternatif body untuk header `X-Device-Token` / cookie `trusted_device`. |
| `clientType` | `'web' \| 'mobile'` | Tidak | Alternatif body untuk header `X-Client-Type: mobile`. |

**Contoh cURL (Web Browser):**

```bash
curl -X POST http://localhost:8010/api/v1/auth/login \
  -H "Content-Type: application/json" \
  -H "X-Client-App: b2c-storefront" \
  -c cookies.txt \
  -d '{
    "email": "budi.santoso@example.com",
    "password": "Password123!",
    "trustDevice": false
  }'
```

**Respons Sukses `200 OK` (Web — menulis 3 `HttpOnly` cookie: `lrs_b2c_at`, `lrs_b2c_rt`, `lrs_b2c_sid`; `accessToken`, `refreshToken`, dan `trustedDevice.rawToken` diredaksi dari JSON):**

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Login berhasil",
  "data": {
    "requiresOtp": false,
    "user": {
      "id": "usr_clx9reg0001",
      "name": "Budi Santoso",
      "role": "CUSTOMER",
      "avatarUrl": "/files/public/users/usr_clx9reg0001/avatar/photo.webp",
      "sub": "usr_clx9reg0001",
      "email": "budi.santoso@example.com",
      "primaryRole": "CUSTOMER",
      "global_permissions": [],
      "tenant_permissions": {}
    }
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-23T10:25:00.000Z",
    "path": "/api/v1/auth/login",
    "requestId": "req-login-web",
    "durationMs": 89
  }
}
```

**Respons Sukses `200 OK` (Mobile — header `X-Client-Type: mobile`, tanpa `Set-Cookie`):**

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Login berhasil",
  "data": {
    "user": {
      "id": "usr_vendor_001",
      "name": "Toko Berkah Owner",
      "role": "VENDOR_OWNER",
      "avatarUrl": null,
      "sub": "usr_vendor_001",
      "email": "seller@larisin.com",
      "primaryRole": "VENDOR_OWNER",
      "global_permissions": [],
      "tenant_permissions": {
        "shop_001": ["shop:manage", "product:manage", "order:manage"]
      }
    },
    "accessToken": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
    "refreshToken": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
    "expiresIn": 900,
    "trustedDevice": {
      "deviceId": "dev-a1b2c3d4",
      "rawToken": "8f3c9d1a0b2e4f6a...",
      "deviceName": "Aplikasi Larisin (Android)"
    }
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-23T10:25:05.000Z",
    "path": "/api/v1/auth/login",
    "requestId": "req-login-mob",
    "durationMs": 94
  }
}
```

**Respons Sukses `200 OK` (Memerlukan 2FA untuk Akun Istimewa):**

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Verifikasi 2FA wajib untuk akun Merchant/Admin. Kode OTP telah dikirim ke email.",
  "data": {
    "email": "admin@larisin.com",
    "requiresOtp": true
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-23T10:25:10.000Z",
    "path": "/api/v1/auth/login",
    "requestId": "req-login-2fa",
    "durationMs": 120
  }
}
```

**Kemungkinan Error:**

| HTTP Status | `error.code` | Kondisi |
| :--- | :--- | :--- |
| `400` | `VALIDATION_ERROR` | Format email/password tidak sesuai DTO. |
| `401` | `UNAUTHORIZED` | Email atau kata sandi salah (`details: { remainingAttempts }`). |
| `403` | `ACCOUNT_LOCKED_OUT` | Akun terkunci sementara 15 menit setelah 5x gagal login (`details: { remainingSeconds, lockoutMinutes }`). |
| `429` | `RATE_LIMIT_EXCEEDED` | Melebihi 25 req/60 dtk per IP. |

---

### 2.2 Permintaan OTP Login (`POST /api/v1/auth/login-otp/request`)

**Rute Alias Legacy**: `POST /api/v1/auth/request-login-otp`

Meminta OTP 6 digit untuk login tanpa kata sandi (*Passwordless Login*). Ditolak bila `ENFORCE_PRIVILEGED_2FA=true` dan `isPrivilegedAccount()` bernilai true (Platform Admin/Staf atau seluruh Vendor Owner/Staff, termasuk role tenant custom).

**Metadata Endpoint:**

- **Autentikasi**: Publik
- **Guards**: Global `ApiRateLimitGuard` (`auth_sensitive`: 25 req/60 dtk)
- **Rate Limit Domain**: Cooldown 60 detik, maksimal 5 OTP/jam per email

**Validasi Request Body (`RequestLoginOtpDto`):**

| Field | Tipe | Wajib | Aturan Validasi |
| :--- | :--- | :--- | :--- |
| `email` | `string` | Ya | Format email valid (`@IsEmail`). |
| `channel` | `'EMAIL' \| 'WHATSAPP'` | Tidak | Opsional (`@IsIn(['EMAIL', 'WHATSAPP'])`). |

**Contoh cURL:**

```bash
curl -X POST http://localhost:8010/api/v1/auth/login-otp/request \
  -H "Content-Type: application/json" \
  -d '{
    "email": "budi.santoso@example.com",
    "channel": "EMAIL"
  }'
```

**Respons Sukses `200 OK`:**

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Kode OTP login telah dikirim ke email Anda. Berlaku selama 5 menit.",
  "data": {
    "email": "budi.santoso@example.com",
    "maskedEmail": "bu***o@example.com",
    "requiresOtp": true
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-23T10:26:00.000Z",
    "path": "/api/v1/auth/login-otp/request",
    "requestId": "req-lotp-req",
    "durationMs": 54
  }
}
```

**Kemungkinan Error:**

| HTTP Status | `error.code` | Kondisi |
| :--- | :--- | :--- |
| `400` | `USER_NOT_FOUND` | Alamat email belum terdaftar atau nonaktif. |
| `400` | `PRIVILEGED_2FA_REQUIRED` | Akun Merchant/Admin tidak boleh login passwordless saat `ENFORCE_PRIVILEGED_2FA=true` (wajib login via `POST /auth/login` + 2FA). |
| `400` | `OTP_COOLDOWN_ACTIVE` | Cooldown 60 detik masih aktif. |
| `400` | `OTP_HOURLY_LIMIT_EXCEEDED` | Batas 5 OTP/jam tercapai. |
| `403` | `OTP_LOCKED` | Email terkunci sementara selama 15 menit. |

---

### 2.3 Verifikasi OTP Login (`POST /api/v1/auth/login-otp/verify`)

**Rute Alias Legacy**: `POST /api/v1/auth/verify-login-otp`

Memverifikasi OTP 6 digit (`OtpPurpose.LOGIN_2FA`) — digunakan untuk *Passwordless Login* dan tahap kedua *Privileged 2FA* — lalu menerbitkan sesi baru (3-Cookie untuk Web atau Token JSON untuk Mobile). Untuk akun privileged saat enforcement aktif, endpoint mewajibkan `preAuth.passwordVerified === true` dan `preAuth.userId === user.id`; syarat yang sama berlaku pada kirim ulang OTP.

**Metadata Endpoint:**

- **Autentikasi**: Publik
- **Guards**: Global `ApiRateLimitGuard` (`auth_sensitive`: 25 req/60 dtk)
- **Rate Limit Domain**: Maksimal 5x salah OTP → lockout 15 menit

**Validasi Request Body (`VerifyOtpDto`):**

| Field | Tipe | Wajib | Aturan Validasi |
| :--- | :--- | :--- | :--- |
| `email` | `string` | Salah satu (`email` / `identifier`) | Format email valid (`@IsEmail`). |
| `identifier` | `string` | Salah satu (`email` / `identifier`) | Alias email. |
| `otp` | `string` | Ya | Tepat 6 digit angka (`/^[0-9]{6}$/`). |
| `trustDevice` | `boolean` | Tidak | Jika `true`, menyimpan perangkat sebagai Trusted Device (30 hari). |
| `deviceName` | `string` | Tidak | Label perangkat opsional. |

**Contoh cURL:**

```bash
curl -X POST http://localhost:8010/api/v1/auth/login-otp/verify \
  -H "Content-Type: application/json" \
  -H "X-Client-App: b2b-portal" \
  -c cookies.txt \
  -d '{
    "email": "seller@larisin.com",
    "otp": "739201",
    "trustDevice": true,
    "deviceName": "MacBook Chrome"
  }'
```

**Respons Sukses `200 OK` (Web — menulis 3 cookie sesi `lrs_b2b_*` dan cookie `trusted_device` bila `trustDevice: true`; token mentah trusted device diredaksi dari JSON):**

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Login berhasil diverifikasi",
  "data": {
    "user": {
      "id": "usr_vendor_001",
      "name": "Toko Berkah Owner",
      "role": "VENDOR_OWNER",
      "avatarUrl": "/files/public/users/usr_vendor_001/avatar/pic.webp",
      "sub": "usr_vendor_001",
      "email": "seller@larisin.com",
      "primaryRole": "VENDOR_OWNER",
      "global_permissions": [],
      "tenant_permissions": {
        "shop_001": ["shop:manage", "product:manage"]
      }
    },
    "trustedDevice": {
      "deviceId": "dev-45e9f1b2",
      "rawToken": "8f3c9d1a0b2e4f6a...",
      "deviceName": "MacBook Chrome"
    }
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-23T10:27:00.000Z",
    "path": "/api/v1/auth/login-otp/verify",
    "requestId": "req-lotp-ver-web",
    "durationMs": 72
  }
}
```

**Respons Sukses `200 OK` (Mobile — header `X-Client-Type: mobile`):**

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Login berhasil diverifikasi",
  "data": {
    "user": {
      "id": "usr_vendor_001",
      "name": "Toko Berkah Owner",
      "role": "VENDOR_OWNER",
      "avatarUrl": "/files/public/users/usr_vendor_001/avatar/pic.webp",
      "sub": "usr_vendor_001",
      "email": "seller@larisin.com",
      "primaryRole": "VENDOR_OWNER",
      "global_permissions": [],
      "tenant_permissions": {
        "shop_001": ["shop:manage", "product:manage"]
      }
    },
    "accessToken": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
    "refreshToken": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
    "expiresIn": 900,
    "trustedDevice": {
      "deviceId": "dev-45e9f1b2",
      "rawToken": "8f3c9d1a0b2e4f6a...",
      "deviceName": "Aplikasi Larisin (iOS)"
    }
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-23T10:27:05.000Z",
    "path": "/api/v1/auth/login-otp/verify",
    "requestId": "req-lotp-ver-mob",
    "durationMs": 74
  }
}
```

**Kemungkinan Error:**

| HTTP Status | `error.code` | Kondisi |
| :--- | :--- | :--- |
| `400` | `BAD_REQUEST` | Email tidak disertakan. |
| `400` | `OTP_EXPIRED_OR_NOT_FOUND` | OTP sudah kedaluwarsa atau belum diminta. |
| `400` | `OTP_INVALID_CODE` | Kode OTP salah (`details: { remainingAttempts }`). |
| `400` | `OTP_MAX_ATTEMPTS_EXCEEDED` | Salah 5x; OTP dibatalkan & terkunci 15 menit. |
| `401` | `UNAUTHORIZED` | Pengguna tidak ditemukan atau akun dinonaktifkan. |
| `403` | `OTP_LOCKED` | Identitas sedang terkunci OTP. |

---

### 2.4 Kirim Ulang OTP Login (`POST /api/v1/auth/login-otp/resend`)

**Rute Alias Legacy**: `POST /api/v1/auth/resend-login-otp`

Mengirim ulang OTP `OtpPurpose.LOGIN_2FA` dengan perlindungan anti-self-DoS (cooldown 60 detik diperiksa sebelum menimpa hash OTP lama).

**Metadata Endpoint:**

- **Autentikasi**: Publik
- **Guards**: Global `ApiRateLimitGuard` (`auth_sensitive`: 25 req/60 dtk)

**Validasi Request Body (`ResendOtpDto`):**

| Field | Tipe | Wajib | Aturan Validasi |
| :--- | :--- | :--- | :--- |
| `email` | `string` | Salah satu (`email` / `identifier`) | Format email valid. |
| `identifier` | `string` | Salah satu (`email` / `identifier`) | Alias email. |
| `channel` | `'EMAIL' \| 'WHATSAPP'` | Tidak | Opsional (`@IsIn(['EMAIL', 'WHATSAPP'])`). |

**Contoh cURL:**

```bash
curl -X POST http://localhost:8010/api/v1/auth/login-otp/resend \
  -H "Content-Type: application/json" \
  -d '{ "email": "budi.santoso@example.com" }'
```

**Respons Sukses `200 OK`:**

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Kode OTP login baru telah dikirim ke email Anda. Berlaku selama 5 menit.",
  "data": {
    "email": "budi.santoso@example.com",
    "maskedEmail": "bu***o@example.com"
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-23T10:28:00.000Z",
    "path": "/api/v1/auth/login-otp/resend",
    "requestId": "req-lotp-res",
    "durationMs": 41
  }
}
```

**Kemungkinan Error:**

| HTTP Status | `error.code` | Kondisi |
| :--- | :--- | :--- |
| `400` | `BAD_REQUEST` | Email/identifier tidak disertakan. |
| `400` | `OTP_COOLDOWN_ACTIVE` | Cooldown 60 detik belum habis. |
| `400` | `OTP_HOURLY_LIMIT_EXCEEDED` | Kuota 5 permintaan/jam terlampaui. |
| `403` | `OTP_LOCKED` | Akun sedang terkunci OTP 15 menit. |

---

## 3. Manajemen Sesi, Silent Probe, Refresh & Logout

### 3.1 Profil Sesi Aktif (`GET /api/v1/auth/me`)

Mengambil data pengguna terbaru beserta klaim RBAC terhitung langsung dari PostgreSQL (`AuthClaimsService.loadUserWithClaims`). Mengembalikan `401` bila belum terautentikasi.

**Metadata Endpoint:**

- **Autentikasi**: Wajib (Access Cookie atau `Authorization: Bearer <token>`)
- **Guards**: `JwtAuthGuard`, Global `ApiRateLimitGuard` (`public_read`: 240 req/60 dtk)

**Contoh cURL:**

```bash
curl -X GET http://localhost:8010/api/v1/auth/me \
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
    "id": "usr_clx9reg0001",
    "name": "Budi Santoso",
    "role": "CUSTOMER",
    "avatarUrl": "/files/public/users/usr_clx9reg0001/avatar/photo.webp",
    "sub": "usr_clx9reg0001",
    "email": "budi.santoso@example.com",
    "primaryRole": "CUSTOMER",
    "global_permissions": [],
    "tenant_permissions": {}
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-23T10:30:00.000Z",
    "path": "/api/v1/auth/me",
    "requestId": "req-me-01",
    "durationMs": 14
  }
}
```

**Kemungkinan Error:**

| HTTP Status | `error.code` | Kondisi |
| :--- | :--- | :--- |
| `401` | `UNAUTHORIZED` | Token tidak ada atau akun telah dinonaktifkan/dihapus di DB. |
| `401` | `INVALID_TOKEN` | Token tidak valid, kedaluwarsa, atau `typ !== 'access'`. |
| `401` | `SESSION_AUDIENCE_MISMATCH` | Token `b2c-storefront` dipakai untuk `X-Client-App: b2b-portal` (atau sebaliknya). |

---

### 3.2 Zero-401 Silent Session Probe (`GET /api/v1/auth/session`)

Endpoint standar 2026 untuk inisialisasi *auth bootstrap* di Frontend Web (Next.js / SPA) **tanpa pernah mengembalikan error `401` di browser console** untuk pengunjung anonim (menjaga skor Lighthouse/DevTools bersih).

Perilaku cerdasnya:

1. Selalu menyetel header `Cache-Control: no-store, no-cache, must-revalidate, private` dan `Vary: Cookie`.
2. Jika Access Token valid dan sesi Redis (`sid`) belum dicabut: mengembalikan `authenticated: true` + `user`, dan otomatis menulis ulang cookie session hint (`_sid`) bila hilang.
3. Jika Access Token masih berlaku secara kriptografis tetapi sesi telah dicabut, `OptionalJwtAuthGuard` memperlakukannya sebagai guest; refresh cookie yang juga telah dicabut gagal secara senyap, cookie sesi dibersihkan, dan endpoint mengembalikan `authenticated: false`.
4. Jika Access Token tidak ada/kedaluwarsa tetapi Refresh Cookie tersedia: melakukan **silent Refresh Token Rotation** secara transparan, menyetel 3 cookie baru, dan mengembalikan `authenticated: true` + `user`.
5. Jika pengunjung adalah guest (tanpa cookie) atau refresh gagal: menghapus cookie stale (bila ada) dan mengembalikan `200 OK` dengan `{ authenticated: false, user: null }` (0 query database untuk guest!).

**Metadata Endpoint:**

- **Autentikasi**: Opsional (mendukung guest dan user login)
- **Guards**: `OptionalJwtAuthGuard`, Global `ApiRateLimitGuard` (`public_read`: 240 req/60 dtk)

**Contoh cURL:**

```bash
curl -X GET http://localhost:8010/api/v1/auth/session \
  -H "X-Client-App: b2c-storefront" \
  -b cookies.txt -c cookies.txt
```

**Respons Sukses `200 OK` (Terautentikasi / Berhasil Silent Refresh):**

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": {
    "authenticated": true,
    "user": {
      "id": "usr_clx9reg0001",
      "name": "Budi Santoso",
      "role": "CUSTOMER",
      "avatarUrl": "/files/public/users/usr_clx9reg0001/avatar/photo.webp",
      "sub": "usr_clx9reg0001",
      "email": "budi.santoso@example.com",
      "primaryRole": "CUSTOMER",
      "global_permissions": [],
      "tenant_permissions": {}
    }
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-23T10:31:00.000Z",
    "path": "/api/v1/auth/session",
    "requestId": "req-sess-01",
    "durationMs": 12
  }
}
```

**Respons Sukses `200 OK` (Guest / Sesi Kedaluwarsa):**

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": {
    "authenticated": false,
    "user": null
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-23T10:31:05.000Z",
    "path": "/api/v1/auth/session",
    "requestId": "req-sess-02",
    "durationMs": 2
  }
}
```

**Kemungkinan Error:**

| HTTP Status | `error.code` | Kondisi |
| :--- | :--- | :--- |
| `429` | `RATE_LIMIT_EXCEEDED` | Melebihi 240 req/60 dtk per IP (tidak pernah mengembalikan `401`). |

---

### 3.3 Rotasi Refresh Token (`POST /api/v1/auth/refresh`)

Memperbarui pasangan Access Token (15 menit) dan Refresh Token (30 hari) menggunakan **Refresh Token Rotation (RTR)** stateful di Redis (`auth:session:{userId}:{jti}`). Access Token baru berisi `sid` yang sama dengan `jti` Refresh Token pasangannya; guard REST, probe sesi, verifikasi token, dan autentikasi WebSocket memeriksa status `sid` di Redis.

- **Grace Window 30 Detik**: jika beberapa tab browser mengirim refresh secara bersamaan memakai `oldJti` yang baru saja dirotasi (`auth:session:rotated:{userId}:{oldJti}`, TTL 30 detik), request tetap diterima hanya selama sesi tujuan rotasi pertama masih aktif. Operasi rotasi atomik; replay grace tidak dapat membangkitkan sesi yang sudah dicabut.
- **Pencabutan Global**: logout `all`, ganti/reset kata sandi, dan deteksi reuse mencatat `auth:revoked_before:{userId}` selama 30 hari, sehingga token lama juga ditolak pada seluruh jalur verifikasi.
- **Reuse / Theft Detection**: jika `oldJti` dipakai ulang setelah grace window habis, backend menganggap token dicuri dan mencabut **seluruh sesi** milik `userId` tersebut di Redis (`revokeAllUserSessions`) serta menghapus cookie auth browser.

**Metadata Endpoint:**

- **Autentikasi**: Refresh Token (via Refresh Cookie untuk Web, atau `body.refreshToken` untuk Mobile)
- **Guards**: Global `ApiRateLimitGuard` (`auth_sensitive`: 25 req/60 dtk)

**Request Body (Opsional untuk Web, Wajib untuk Mobile):**

| Field | Tipe | Wajib | Keterangan |
| :--- | :--- | :--- | :--- |
| `refreshToken` | `string` | Wajib untuk Mobile | Jika dikirim di body (atau header `X-Client-Type: mobile`), respons mengembalikan token baru di JSON body. |

**Contoh cURL (Web):**

```bash
curl -X POST http://localhost:8010/api/v1/auth/refresh \
  -H "X-Client-App: b2c-storefront" \
  -b cookies.txt -c cookies.txt
```

**Contoh cURL (Mobile):**

```bash
curl -X POST http://localhost:8010/api/v1/auth/refresh \
  -H "Content-Type: application/json" \
  -H "X-Client-App: b2c-storefront" \
  -H "X-Client-Type: mobile" \
  -d '{ "refreshToken": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9..." }'
```

**Respons Sukses `200 OK` (Web — menulis 3 cookie baru):**

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Token berhasil diperbarui",
  "data": null,
  "error": null,
  "meta": {
    "timestamp": "2026-11-23T10:35:00.000Z",
    "path": "/api/v1/auth/refresh",
    "requestId": "req-ref-web",
    "durationMs": 22
  }
}
```

**Respons Sukses `200 OK` (Mobile):**

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Token berhasil diperbarui",
  "data": {
    "accessToken": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
    "refreshToken": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
    "expiresIn": 900
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-23T10:35:05.000Z",
    "path": "/api/v1/auth/refresh",
    "requestId": "req-ref-mob",
    "durationMs": 24
  }
}
```

**Kemungkinan Error:**

| HTTP Status | `error.code` | Kondisi |
| :--- | :--- | :--- |
| `401` | `INVALID_TOKEN` | Refresh token tidak ada, kedaluwarsa, audience tidak cocok, atau terdeteksi reuse di luar grace period 30 detik (semua cookie dihapus). |
| `401` | `UNAUTHORIZED` | Pengguna telah dinonaktifkan atau dihapus di DB. |

---

### 3.4 Keluar Sesi / Logout (`POST /api/v1/auth/logout`)

Menghapus cookie sesi browser dan mencabut sesi di Redis, serta mencatat audit log `LOGOUT`. Menggunakan `OptionalJwtAuthGuard` agar logout perangkat saat ini tetap idempoten meskipun Access Token sudah kedaluwarsa. Pencabutan seluruh sesi memerlukan Access Token valid atau refresh token terverifikasi yang masih aktif di Redis.

**Metadata Endpoint:**

- **Autentikasi**: Opsional (`OptionalJwtAuthGuard`)
- **Guards**: `OptionalJwtAuthGuard`, Global `ApiRateLimitGuard` (`mutation`: 90 req/60 dtk)

**Request Body (Opsional):**

| Field | Tipe | Wajib | Keterangan |
| :--- | :--- | :--- | :--- |
| `scope` | `'current' \| 'all'` | Tidak | DTO menolak nilai lain; default `'current'` mencabut sesi memakai `jti` refresh terverifikasi atau fallback `sid` Access Token, lalu menghapus cookie aplikasi aktif. `'all'` mencabut seluruh sesi dan trusted-device records setelah otorisasi, lalu menghapus cookie B2C, B2B, serta `trusted_device`. |
| `refreshToken` | `string` | Tidak | Maksimal 2048 karakter. Token refresh aktif untuk klien native yang tidak memakai cookie; diverifikasi sebelum `jti` digunakan. Klien web menggunakan cookie refresh `HttpOnly`. |

Body divalidasi oleh `LogoutDto`: `scope` hanya boleh `'current'` atau `'all'`, dan `refreshToken` harus string maksimal 2048 karakter. `scope: 'current'` idempoten: bila identitas sesi tersedia, backend mencabut sesi dari refresh token terverifikasi yang cocok atau fallback `sid` Access Token, beserta seluruh anggota linked session group dan key grace rotation. Cookie pasangan hanya dibersihkan setelah tokennya terverifikasi dan `userId` cocok; sesi akun lain tidak disentuh. Klien native sebaiknya mengirim refresh token aktif; klien web B2C/B2B menggunakan cookie refresh otomatis.

Untuk `scope: 'all'`, backend memerlukan Access Token terautentikasi (termasuk `sid` valid) atau Refresh Token terverifikasi yang sesi Redis-nya masih aktif. Tanpa bukti tersebut, backend mengembalikan `401 UNAUTHORIZED` dan tidak membalas sukses palsu. Identitas refresh token yang berbeda dari Access Token diabaikan sehingga `jti` milik pengguna lain tidak digunakan. Logout semua mencabut seluruh sesi dan trusted-device record, lalu menghapus cookie B2C, B2B, dan `trusted_device`.

Handoff B2C ke Seller Center mengikat sesi B2C aktif dan sesi B2B hasil exchange pada `sessionGroupId` yang disimpan di Redis. Group binding diwariskan pada setiap refresh-token rotation. Logout `current` mencabut sesi yang ditargetkan dan linked sessions; saat Vendor melakukan logout dari web B2B, sesi web B2C pengguna ikut dicabut, sementara sesi mobile tidak ikut dalam revocation tersebut. Respons `current` melaporkan `revokedSession`, `revokedLinkedSessions`, dan `revokedB2cSessions`. Klien web yang terdampak menerima event `auth:session_revoked`.

**Contoh cURL:**

```bash
curl -X POST http://localhost:8010/api/v1/auth/logout \
  -H "Content-Type: application/json" \
  -H "X-Client-App: b2c-storefront" \
  -b cookies.txt -c cookies.txt \
  -d '{ "scope": "all" }'
```

**Respons Sukses `200 OK` (`scope: "all"`):**

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Global logout berhasil",
  "data": {
    "scope": "all",
    "revokedAllSessions": true,
    "revokedTrustedDevices": true
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-23T10:40:00.000Z",
    "path": "/api/v1/auth/logout",
    "requestId": "req-out-01",
    "durationMs": 15
  }
}
```

**Respons Sukses `200 OK` (`scope: "current"` atau tanpa body):**

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Logout dari b2c-storefront berhasil",
  "data": {
    "scope": "current",
    "revokedSession": true,
    "revokedLinkedSessions": 1,
    "revokedB2cSessions": 0
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-23T10:40:05.000Z",
    "path": "/api/v1/auth/logout",
    "requestId": "req-out-02",
    "durationMs": 11
  }
}
```

**Kemungkinan Error Logout:**

| HTTP Status | `error.code` | Kondisi |
| :--- | :--- | :--- |
| `400` | `VALIDATION_ERROR` | `scope` bukan `current`/`all`, `refreshToken` bukan string, atau melebihi 2048 karakter. |
| `401` | `UNAUTHORIZED` | `scope: 'all'` tanpa Access Token terautentikasi atau Refresh Token dengan sesi aktif. |

---

## 4. Step-Up 2FA & Ubah Kata Sandi (Terautentikasi)

### 4.1 Permintaan Step-Up OTP (`POST /api/v1/auth/step-up/request-otp`)

**Rute Alias Legacy**: `POST /api/v1/auth/password/otp`

Mengirim kode OTP 6 digit ke email akun yang sedang login untuk otorisasi tindakan sensitif (seperti ubah kata sandi).

**Metadata Endpoint:**

- **Autentikasi**: Wajib (`JwtAuthGuard`)
- **Guards**: `JwtAuthGuard`, Global `ApiRateLimitGuard` (`auth_sensitive`: 25 req/60 dtk)
- **Rate Limit Domain**: Cooldown 60 detik, maksimal 5 OTP/jam per email

**Validasi Request Body (`RequestStepUpOtpDto`, Opsional):**

| Field | Tipe | Wajib | Aturan Validasi |
| :--- | :--- | :--- | :--- |
| `channel` | `'EMAIL' \| 'WHATSAPP'` | Tidak | Opsional (`@IsIn(['EMAIL', 'WHATSAPP'])`). |

**Contoh cURL:**

```bash
curl -X POST http://localhost:8010/api/v1/auth/step-up/request-otp \
  -H "Content-Type: application/json" \
  -H "X-Client-App: b2c-storefront" \
  -b cookies.txt \
  -d '{ "channel": "EMAIL" }'
```

**Respons Sukses `200 OK`:**

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Kode OTP otorisasi keamanan telah dikirim ke email Anda. Berlaku selama 5 menit.",
  "data": {
    "email": "budi.santoso@example.com",
    "expiresIn": 300,
    "devOtp": "591024"
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-23T10:45:00.000Z",
    "path": "/api/v1/auth/step-up/request-otp",
    "requestId": "req-stepup-01",
    "durationMs": 55
  }
}
```

> [!NOTE] Field `devOtp`
> Properti `devOtp` hanya terisi saat `NODE_ENV !== 'production'` untuk mempermudah pengujian lokal/staging, dan otomatis bernilai `undefined` (tidak muncul di JSON) pada lingkungan `production`.

**Kemungkinan Error:**

| HTTP Status | `error.code` | Kondisi |
| :--- | :--- | :--- |
| `401` | `UNAUTHORIZED` | Token tidak ada atau akun tidak aktif. |
| `400` | `OTP_COOLDOWN_ACTIVE` | Cooldown 60 detik masih berjalan. |
| `400` | `OTP_HOURLY_LIMIT_EXCEEDED` | Batas 5 OTP/jam tercapai. |
| `403` | `OTP_LOCKED` | Email sedang terkunci OTP 15 menit. |

---

### 4.2 Ubah Kata Sandi dengan Step-Up OTP (`POST /api/v1/auth/change-password`)

Mengubah kata sandi akun yang sedang login dengan **mewajibkan** verifikasi kata sandi lama dan Step-Up OTP 6 digit. Setelah berhasil, **seluruh sesi Refresh Token aktif di semua perangkat dicabut di Redis** (`revokeAllSessions`) dan dicatat ke audit log `PASSWORD_CHANGED`.

**Metadata Endpoint:**

- **Autentikasi**: Wajib (`JwtAuthGuard`)
- **Guards**: `JwtAuthGuard`, Global `ApiRateLimitGuard` (`auth_sensitive`: 25 req/60 dtk)

**Validasi Request Body (`ChangePasswordDto`):**

| Field | Tipe | Wajib | Aturan Validasi |
| :--- | :--- | :--- | :--- |
| `currentPassword` | `string` | Salah satu (`currentPassword` / `oldPassword`) | Kata sandi saat ini. |
| `oldPassword` | `string` | Salah satu (`currentPassword` / `oldPassword`) | Alias legacy untuk `currentPassword`. |
| `newPassword` | `string` | Ya | 8–72 karakter dan maksimal 72 byte UTF-8, wajib kombinasi huruf besar, huruf kecil, serta angka atau simbol; tidak boleh sama dengan password saat ini. |
| `otp` | `string` | Wajib di `/change-password` (`otp` / `otpCode`) | Tepat 6 digit angka (`/^[0-9]{6}$/`). |
| `otpCode` | `string` | Alias untuk `otp` | Tepat 6 digit angka (`/^[0-9]{6}$/`). |

**Contoh cURL:**

```bash
curl -X POST http://localhost:8010/api/v1/auth/change-password \
  -H "Content-Type: application/json" \
  -H "X-Client-App: b2c-storefront" \
  -b cookies.txt \
  -d '{
    "currentPassword": "Password123!",
    "newPassword": "NewPassword2026!",
    "otp": "591024"
  }'
```

**Respons Sukses `200 OK`:**

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Kata sandi akun Anda berhasil diperbarui. Seluruh sesi aktif telah diakhiri demi keamanan.",
  "data": {
    "passwordUpdated": true,
    "sessionsRevoked": true,
    "trustedDevicesRevoked": true,
    "mode": "STEP_UP_OTP"
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-23T10:46:00.000Z",
    "path": "/api/v1/auth/change-password",
    "requestId": "req-chpwd-01",
    "durationMs": 115
  }
}
```

**Kemungkinan Error:**

| HTTP Status | `error.code` | Kondisi |
| :--- | :--- | :--- |
| `400` | `BAD_REQUEST` | `currentPassword`/`oldPassword` kosong, atau `newPassword` tidak memenuhi kompleksitas keamanan. |
| `400` | `BAD_REQUEST` | `currentPassword`/`oldPassword` tidak cocok pada percobaan 1–4; `details.remainingAttempts` menunjukkan sisa percobaan dan respons ini tidak memicu refresh JWT. |
| `403` | `ACCOUNT_LOCKED_OUT` | Password lama gagal 5 kali dalam 15 menit. |
| `400` | `STEP_UP_OTP_REQUIRED` | Field `otp` dan `otpCode` tidak dikirim pada `/change-password`. |
| `400` | `OTP_INVALID_CODE` / `OTP_EXPIRED_OR_NOT_FOUND` | Kode Step-Up OTP salah atau kedaluwarsa. |
| `401` | `UNAUTHORIZED` | Sesi tidak valid atau pengguna nonaktif. |

---

### 4.3 Ubah Kata Sandi Direct Hardened (`POST /api/v1/auth/password`)

Endpoint direct berfriksi rendah dengan kontrol risiko; ini bukan bypass autentikasi. Password lama selalu wajib. Tanpa OTP, hanya akun non-privileged yang dapat melanjutkan dengan sesi maksimal `PASSWORD_DIRECT_MAX_SESSION_AGE_SEC` (default 900 detik) atau trusted device valid. Akun privileged tetap memerlukan OTP `CRITICAL_OPERATION`; bila OTP diberikan, endpoint beroperasi dalam mode `STEP_UP_OTP`.

Kedua endpoint menolak password baru yang sama dengan password saat ini. Keduanya mencabut semua sesi dan trusted device, menghapus cookie B2C/B2B/`trusted_device`, mengirim `auth.sessions_revoked`, dan mencatat `PASSWORD_CHANGED`. Mode direct juga mengirim `security.alert`.

**Metadata Endpoint:**

- **Autentikasi**: Wajib (`JwtAuthGuard`)
- **Guards**: `JwtAuthGuard`, Global `ApiRateLimitGuard` (`auth_sensitive`: 25 req/60 dtk)

**Validasi Request Body (`ChangePasswordDto`):**

Identik dengan [4.2 `ChangePasswordDto`](#42-ubah-kata-sandi-dengan-step-up-otp-post-apiv1authchange-password), dengan perbedaan `otp` / `otpCode` bersifat **opsional**.

**Contoh cURL:**

```bash
curl -X POST http://localhost:8010/api/v1/auth/password \
  -H "Content-Type: application/json" \
  -H "X-Client-App: b2c-storefront" \
  -b cookies.txt \
  -d '{
    "currentPassword": "Password123!",
    "newPassword": "NewPassword2026!"
  }'
```

**Respons Sukses `200 OK`:**

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Kata sandi akun Anda berhasil diperbarui. Seluruh sesi aktif telah diakhiri demi keamanan.",
  "data": {
    "passwordUpdated": true,
    "sessionsRevoked": true,
    "trustedDevicesRevoked": true,
    "mode": "DIRECT_PASSWORD"
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-23T10:47:00.000Z",
    "path": "/api/v1/auth/password",
    "requestId": "req-chpwd-leg",
    "durationMs": 109
  }
}
```

**Kemungkinan Error:** Mencakup error pada `/auth/change-password` serta `400 STEP_UP_OTP_REQUIRED` bila akun privileged tidak mengirim OTP atau customer tidak memiliki sesi segar / trusted device valid.

| Varian | Keuntungan | Kekurangan | Use-case ideal |
|---|---|---|---|
| `/auth/change-password` (OTP wajib) | Assurance tinggi untuk semua akun | Memerlukan akses OTP | Akun privileged atau perubahan berisiko tinggi |
| `/auth/password` (direct hardened) | Friksi rendah untuk customer non-privileged dengan sesi segar/perangkat tepercaya | Tetap membutuhkan password lama dan kontrol lockout | Penggantian rutin customer pada sesi yang baru diverifikasi |

---

## 5. Pemulihan Kata Sandi (Forgot & Reset Password)

Alur 3 langkah terverifikasi: `POST /forgot-password` → `POST /reset-password/verify-otp` (mendapat `resetToken` berlaku 10 menit, opsional dicek via `POST /reset-password/verify` dengan body) → `POST /reset-password`.

### 5.1 Permintaan Lupa Kata Sandi (`POST /api/v1/auth/forgot-password`)

Mengirim OTP 6 digit (`OtpPurpose.PASSWORD_RESET`) ke email pengguna. Menerapkan *Defensive Anti-User Enumeration* (OWASP 2026): bila email tidak terdaftar atau nonaktif, endpoint tetap mengembalikan `200 OK` dengan pesan generik dan memasang cooldown 60 detik.

**Metadata Endpoint:**

- **Autentikasi**: Publik
- **Guards**: Global `ApiRateLimitGuard` (`auth_sensitive`: 25 req/60 dtk)
- **Rate Limit Domain**: Lockout 15 mnt, cooldown 60 dtk, batas 5 permintaan/jam per email

**Validasi Request Body (`ForgotPasswordDto`):**

| Field | Tipe | Wajib | Aturan Validasi |
| :--- | :--- | :--- | :--- |
| `email` | `string` | Ya | Format email valid (`@IsEmail`). |
| `channel` | `'EMAIL' \| 'WHATSAPP'` | Tidak | Opsional (`@IsIn(['EMAIL', 'WHATSAPP'])`). |

**Contoh cURL:**

```bash
curl -X POST http://localhost:8010/api/v1/auth/forgot-password \
  -H "Content-Type: application/json" \
  -d '{ "email": "budi.santoso@example.com", "channel": "EMAIL" }'
```

**Respons Sukses `200 OK`:**

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Jika alamat email Anda terdaftar dan aktif, kode OTP verifikasi 6 digit telah dikirimkan ke email Anda. Berlaku selama 5 menit.",
  "data": {
    "email": "budi.santoso@example.com",
    "requiresOtp": true
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-23T10:50:00.000Z",
    "path": "/api/v1/auth/forgot-password",
    "requestId": "req-fp-01",
    "durationMs": 58
  }
}
```

**Kemungkinan Error:**

| HTTP Status | `error.code` | Kondisi |
| :--- | :--- | :--- |
| `400` | `VALIDATION_ERROR` | Email kosong atau tidak valid. |
| `400` | `OTP_COOLDOWN_ACTIVE` | Cooldown 60 detik masih aktif (`details: { remainingSeconds }`). |
| `400` | `OTP_HOURLY_LIMIT_EXCEEDED` | Batas 5 permintaan OTP per jam terlampaui. |
| `403` | `OTP_LOCKED` | Akun sedang terkunci OTP 15 menit. |

---

### 5.2 Verifikasi OTP Reset Kata Sandi (`POST /api/v1/auth/reset-password/verify-otp`)

**Rute Alias Legacy**: `POST /api/v1/auth/forgot-password/verify-otp`

Memverifikasi OTP 6 digit `PASSWORD_RESET` dan menerbitkan token kriptografis berentropi tinggi (`resetToken` 32-byte hex = 64 karakter) yang disimpan sebagai hash SHA-256 di Redis selama 10 menit (600 detik) dengan *One-Active-Session Policy* (meminvalidasi `resetToken` lama milik user).

**Metadata Endpoint:**

- **Autentikasi**: Publik
- **Guards**: Global `ApiRateLimitGuard` (`auth_sensitive`: 25 req/60 dtk)

**Validasi Request Body (`VerifyResetPasswordOtpDto`):**

| Field | Tipe | Wajib | Aturan Validasi |
| :--- | :--- | :--- | :--- |
| `email` | `string` | Ya | Format email valid (`@IsEmail`). |
| `otp` | `string` | Ya | Tepat 6 digit numerik (`@Length(6, 6)` dan `/^[0-9]{6}$/`). |

**Contoh cURL:**

```bash
curl -X POST http://localhost:8010/api/v1/auth/reset-password/verify-otp \
  -H "Content-Type: application/json" \
  -d '{
    "email": "budi.santoso@example.com",
    "otp": "391847"
  }'
```

**Respons Sukses `200 OK`:**

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Kode OTP berhasil diverifikasi.",
  "data": {
    "resetToken": "c4f8a2e9b1d3407fa9c28b5e6d1a3f7c9b0e2d4a6f8c1e3b5d7a9c1e3f5b7d9a",
    "email": "bu***o@example.com"
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-23T10:51:00.000Z",
    "path": "/api/v1/auth/reset-password/verify-otp",
    "requestId": "req-fp-ver",
    "durationMs": 42
  }
}
```

> [!NOTE] Field `data.email` Tersamarkan
> Pada respons endpoint ini, nilai `data.email` sudah disamarkan (*masked*, contoh: `bu***o@example.com`) untuk privasi tampilan UI form ganti kata sandi. Simpan nilai `data.resetToken` untuk dikirim sebagai field `token` pada `POST /api/v1/auth/reset-password`.

**Kemungkinan Error:**

| HTTP Status | `error.code` | Kondisi |
| :--- | :--- | :--- |
| `400` | `OTP_EXPIRED_OR_NOT_FOUND` | OTP tidak valid/kedaluwarsa atau email tidak terkait akun aktif (respons anti-enumeration). |
| `400` | `OTP_INVALID_CODE` | Kode OTP tidak sesuai (`details: { remainingAttempts }`). |
| `400` | `OTP_MAX_ATTEMPTS_EXCEEDED` | Salah 5x → terkunci 15 menit. |
| `403` | `OTP_LOCKED` | Identitas sedang terkunci OTP. |

---

### 5.3 Kirim Ulang OTP Reset Kata Sandi (`POST /api/v1/auth/reset-password/resend-otp`)

**Rute Alias Legacy**: `POST /api/v1/auth/forgot-password/resend-otp`

Mengirim ulang OTP `PASSWORD_RESET` dengan perlindungan *anti-enumeration* bila email tidak terdaftar.

**Metadata Endpoint:**

- **Autentikasi**: Publik
- **Guards**: Global `ApiRateLimitGuard` (`auth_sensitive`: 25 req/60 dtk)

**Validasi Request Body (`ResendResetPasswordOtpDto`):**

| Field | Tipe | Wajib | Aturan Validasi |
| :--- | :--- | :--- | :--- |
| `email` | `string` | Ya | Format email valid (`@IsEmail`). |
| `channel` | `'EMAIL' \| 'WHATSAPP'` | Tidak | Opsional (`@IsIn(['EMAIL', 'WHATSAPP'])`). |

**Contoh cURL:**

```bash
curl -X POST http://localhost:8010/api/v1/auth/reset-password/resend-otp \
  -H "Content-Type: application/json" \
  -d '{ "email": "budi.santoso@example.com" }'
```

**Respons Sukses `200 OK`:**

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Jika alamat email Anda terdaftar dan aktif, kode OTP verifikasi 6 digit telah dikirimkan ke email Anda. Berlaku selama 5 menit.",
  "data": {
    "email": "budi.santoso@example.com"
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-23T10:52:00.000Z",
    "path": "/api/v1/auth/reset-password/resend-otp",
    "requestId": "req-fp-res",
    "durationMs": 47
  }
}
```

**Kemungkinan Error:** `400 OTP_COOLDOWN_ACTIVE`, `400 OTP_HOURLY_LIMIT_EXCEEDED`, `403 OTP_LOCKED`.

---

### 5.4 Validasi Sesi Reset Token (`POST /api/v1/auth/reset-password/verify`)

Memeriksa apakah `resetToken` di URL/state frontend masih aktif di Redis (sebelum menampilkan form kata sandi baru).

**Metadata Endpoint:**

- **Autentikasi**: Publik
- **Guards**: Global `ApiRateLimitGuard` (`auth_sensitive`: 25 req/60 dtk)

**Request Body:**

| Field | Tipe | Wajib | Keterangan |
| :--- | :--- | :--- | :--- |
| `token` | `string` | Ya | Nilai `resetToken` (64 karakter hex) dari `POST /reset-password/verify-otp`. Dikirim melalui POST body agar tidak tercatat pada URL/log akses. |

**Contoh cURL:**

```bash
curl -X POST http://localhost:8010/api/v1/auth/reset-password/verify \
  -H "Content-Type: application/json" \
  -d '{"token":"c4f8a2e9b1d3407fa9c28b5e6d1a3f7c9b0e2d4a6f8c1e3b5d7a9c1e3f5b7d9a"}'
```

**Respons Sukses `200 OK`:**

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": {
    "valid": true,
    "email": "bu***o@example.com"
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-23T10:53:00.000Z",
    "path": "/api/v1/auth/reset-password/verify",
    "requestId": "req-fp-chk",
    "durationMs": 8
  }
}
```

**Kemungkinan Error:**

| HTTP Status | `error.code` | Kondisi |
| :--- | :--- | :--- |
| `400` | `BAD_REQUEST` | Body `token` kosong/tidak valid, atau sesi reset (10 menit) telah kedaluwarsa. |

---

### 5.5 Eksekusi Reset Kata Sandi (`POST /api/v1/auth/reset-password`)

Mengganti kata sandi di PostgreSQL, mengonsumsi `resetToken` satu kali (request paralel yang kalah ditolak), membersihkan `preAuth`, mencabut seluruh sesi dan trusted device, memancarkan `auth.sessions_revoked`, dan mencatat audit log `PASSWORD_RESET_SUCCESS`.

**Metadata Endpoint:**

- **Autentikasi**: Publik (membawa `resetToken`)
- **Guards**: Global `ApiRateLimitGuard` (`auth_sensitive`: 25 req/60 dtk)

**Validasi Request Body (`ResetPasswordDto`):**

| Field | Tipe | Wajib | Aturan Validasi |
| :--- | :--- | :--- | :--- |
| `token` | `string` | Ya | Nilai `resetToken` dari tahap verifikasi OTP. |
| `password` | `string` | Ya | **Perhatian: nama field adalah `password`** (bukan `newPassword`). Panjang 8–72 karakter dan maksimal 72 byte UTF-8, wajib kombinasi huruf besar, huruf kecil, serta angka atau simbol. |
| `email` | `string` | Tidak | Opsional (`@IsEmail`). Jika disertakan, harus cocok dengan email pada sesi `resetToken`. |

**Contoh cURL:**

```bash
curl -X POST http://localhost:8010/api/v1/auth/reset-password \
  -H "Content-Type: application/json" \
  -d '{
    "token": "c4f8a2e9b1d3407fa9c28b5e6d1a3f7c9b0e2d4a6f8c1e3b5d7a9c1e3f5b7d9a",
    "password": "RecoveredPassword2026!"
  }'
```

**Respons Sukses `200 OK`:**

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Kata sandi berhasil diperbarui. Silakan masuk menggunakan kata sandi baru Anda.",
  "data": {
    "passwordUpdated": true,
    "sessionsRevoked": true
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-23T10:54:00.000Z",
    "path": "/api/v1/auth/reset-password",
    "requestId": "req-fp-exec",
    "durationMs": 112
  }
}
```

**Kemungkinan Error:**

| HTTP Status | `error.code` | Kondisi |
| :--- | :--- | :--- |
| `400` | `VALIDATION_ERROR` | `token` atau `password` tidak sesuai aturan DTO. |
| `400` | `BAD_REQUEST` | Kata sandi kurang kompleks, `token` kedaluwarsa/sudah terpakai, `email` tidak cocok dengan sesi, atau akun nonaktif. |

Token reset dikonsumsi secara atomik satu kali setelah validasi payload dan sesi; permintaan paralel tidak dapat memakai token yang sama lebih dari sekali.

---

## 6. Pusat Keamanan: Security Audit & Trusted Devices

### 6.1 Riwayat Aktivitas Keamanan (`GET /api/v1/auth/security-audit?limit=20`)

Mengambil hingga **50 aktivitas keamanan terbaru** milik pengguna dari ring buffer Redis (`audit:user:{userId}`, fallback `audit:auth:{email}`, kapasitas 50 item, TTL 30 hari). Parameter `limit` opsional bernilai integer 1–50 dan default-nya 20.

**Metadata Endpoint:**

- **Autentikasi**: Wajib (`JwtAuthGuard`)
- **Guards**: `JwtAuthGuard`, Global `ApiRateLimitGuard` (`public_read`: 240 req/60 dtk)

**Contoh cURL:**

```bash
curl -X GET 'http://localhost:8010/api/v1/auth/security-audit?limit=20' \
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
    "events": [
      {
        "userId": "usr_clx9reg0001",
        "email": "budi.santoso@example.com",
        "action": "LOGIN_PASSWORD_SUCCESS",
        "status": "SUCCESS",
        "ipAddress": "203.0.113.45",
        "userAgent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0",
        "timestamp": "2026-11-23T10:25:00.000Z"
      },
      {
        "userId": "usr_clx9reg0001",
        "email": "budi.santoso@example.com",
        "action": "PASSWORD_CHANGED",
        "status": "SUCCESS",
        "ipAddress": "203.0.113.45",
        "userAgent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0",
        "timestamp": "2026-11-23T10:46:00.000Z"
      }
    ]
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-23T10:55:00.000Z",
    "path": "/api/v1/auth/security-audit",
    "requestId": "req-aud-01",
    "durationMs": 7
  }
}
```

Nilai `action` yang mungkin muncul (`SecurityAuditAction`): `REGISTER_INITIATED`, `REGISTER_VERIFIED`, `OTP_REQUESTED`, `OTP_RESENT`, `OTP_VERIFY_SUCCESS`, `OTP_VERIFY_FAILED`, `ACCOUNT_LOCKED_OUT`, `LOGIN_PASSWORD_SUCCESS`, `LOGIN_PASSWORD_FAILED`, `LOGIN_PASSWORD_LOCKED`, `LOGIN_OTP_SUCCESS`, `TRUSTED_DEVICE_USED`, `TRUSTED_DEVICE_REGISTERED`, `TRUSTED_DEVICE_REVOKED`, `PASSWORD_RESET_REQUESTED`, `PASSWORD_RESET_SUCCESS`, `PASSWORD_CHANGED`, `LOGOUT`, `SSO_HANDOFF_INITIATED`, `SSO_EXCHANGE_SUCCESS`, `SSO_EXCHANGE_FAILED`, `OTP_LOCKED_OUT`, `VENDOR_CROSS_APP_LOGOUT`. Respons diurutkan terbaru terlebih dahulu; nilai di luar rentang 1–50 menghasilkan `400 BAD_REQUEST`.

**Kemungkinan Error:** `400 BAD_REQUEST` untuk `limit` non-integer atau di luar rentang 1–50; `401 UNAUTHORIZED`, `401 INVALID_TOKEN`, `401 SESSION_AUDIENCE_MISMATCH`.

---

### 6.2 Daftar Perangkat Tepercaya (`GET /api/v1/auth/trusted-devices`)

Menampilkan daftar seluruh perangkat tepercaya aktif (TTL 30 hari *sliding window*) milik pengguna, diurutkan berdasarkan `lastUsedAt` terbaru. Menandai `isCurrentDevice: true` bila cocok dengan header `X-Device-Id` atau cookie `trusted_device`.

**Metadata Endpoint:**

- **Autentikasi**: Wajib (`JwtAuthGuard`)
- **Guards**: `JwtAuthGuard`, Global `ApiRateLimitGuard` (`public_read`: 240 req/60 dtk)

**Contoh cURL:**

```bash
curl -X GET http://localhost:8010/api/v1/auth/trusted-devices \
  -H "X-Client-App: b2c-storefront" \
  -H "X-Device-Id: dev-45e9f1b2" \
  -b cookies.txt
```

**Respons Sukses `200 OK`:**

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": {
    "devices": [
      {
        "deviceId": "dev-45e9f1b2",
        "deviceName": "Google Chrome (Windows)",
        "ipAddress": "203.0.113.45",
        "userAgent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0",
        "trustedAt": "2026-11-20T08:00:00.000Z",
        "lastUsedAt": "2026-11-23T10:25:00.000Z",
        "isCurrentDevice": true
      }
    ]
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-23T10:56:00.000Z",
    "path": "/api/v1/auth/trusted-devices",
    "requestId": "req-tdev-list",
    "durationMs": 9
  }
}
```

**Kemungkinan Error:** `401 UNAUTHORIZED`, `401 INVALID_TOKEN`.

---

### 6.3 Cabut Satu Perangkat Tepercaya (`DELETE /api/v1/auth/trusted-devices/:deviceId`)

Mencabut satu perangkat tertentu milik pengguna dari Redis (`device:trusted:{userId}:{deviceId}`) dan mencatat audit log `TRUSTED_DEVICE_REVOKED`. Jika `deviceId` cocok dengan perangkat browser saat ini, response juga menghapus cookie `trusted_device`.

**Metadata Endpoint:**

- **Autentikasi**: Wajib (`JwtAuthGuard`)
- **Guards**: `JwtAuthGuard`, Global `ApiRateLimitGuard` (`mutation`: 90 req/60 dtk)

**Path Parameters:**

| Parameter | Tipe | Wajib | Keterangan |
| :--- | :--- | :--- | :--- |
| `deviceId` | `string` | Ya | ID perangkat yang akan dicabut. |

**Contoh cURL:**

```bash
curl -X DELETE http://localhost:8010/api/v1/auth/trusted-devices/dev-45e9f1b2 \
  -H "X-Client-App: b2c-storefront" \
  -b cookies.txt
```

**Respons Sukses `200 OK`:**

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Perangkat berhasil dicabut dari daftar perangkat tepercaya.",
  "data": null,
  "error": null,
  "meta": {
    "timestamp": "2026-11-23T10:57:00.000Z",
    "path": "/api/v1/auth/trusted-devices/dev-45e9f1b2",
    "requestId": "req-tdev-del1",
    "durationMs": 10
  }
}
```

**Kemungkinan Error:** `401 UNAUTHORIZED`, `401 INVALID_TOKEN`.

---

### 6.4 Cabut Seluruh Perangkat Tepercaya (`DELETE /api/v1/auth/trusted-devices`)

Mencabut **semua** perangkat tepercaya milik pengguna secara sekaligus melalui Redis pipeline, menghapus cookie `trusted_device`, dan mencatat audit log `TRUSTED_DEVICE_REVOKED` (`details: { scope: "ALL_DEVICES" }`).

**Metadata Endpoint:**

- **Autentikasi**: Wajib (`JwtAuthGuard`)
- **Guards**: `JwtAuthGuard`, Global `ApiRateLimitGuard` (`mutation`: 90 req/60 dtk)

**Contoh cURL:**

```bash
curl -X DELETE http://localhost:8010/api/v1/auth/trusted-devices \
  -H "X-Client-App: b2c-storefront" \
  -b cookies.txt
```

**Respons Sukses `200 OK`:**

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Semua perangkat tepercaya berhasil dicabut.",
  "data": null,
  "error": null,
  "meta": {
    "timestamp": "2026-11-23T10:58:00.000Z",
    "path": "/api/v1/auth/trusted-devices",
    "requestId": "req-tdev-delall",
    "durationMs": 11
  }
}
```

**Kemungkinan Error:** `401 UNAUTHORIZED`, `401 INVALID_TOKEN`.

---

## 7. SSO Handoff & Exchange (B2C ↔ B2B Seller Center)

Memungkinkan pengguna B2C Storefront (Customer / Vendor Owner / Vendor Staff) berpindah mulus ke Seller Center (B2B Portal) pada domain/port berbeda menggunakan tiket sekali pakai (*one-time CSPRNG ticket* 32-byte base64url, TTL 60 detik di Redis `sso:{token}`) melalui URL fragment (`#token=...`) agar tidak bocor ke server access log atau header `Referer`.

### 7.1 Membuat Tiket SSO Handoff (`POST /api/v1/auth/sso-handoff`)

Membuat tiket SSO sekali pakai (berlaku 60 detik) dan mengembalikan `redirectUrl` dengan URL fragment `#token=<token>&next=<encodedNext>`. Endpoint hanya menerima konteks aplikasi `b2c-storefront`, memvalidasi `SsoHandoffDto`, mengikat tiket pada `sourceSessionJti` dan `sessionGroupId` bila tersedia, serta mencatat `SSO_HANDOFF_INITIATED`.

- **Allowlist `next`**: hanya `["/", "/onboarding", "/settings/verification"]`. Nilai lain otomatis jatuh ke `"/"` (anti open-redirect).
- **Strict Portal Segregation**: akun Admin/Staf Platform (`SUPER_ADMIN`, `ADMIN`, `CS`, dll.) langsung ditolak dengan `403 SELLER_CENTER_NOT_ELIGIBLE`.

**Metadata Endpoint:**

- **Autentikasi**: Wajib (`JwtAuthGuard`)
- **Guards**: `JwtAuthGuard`, Global `ApiRateLimitGuard` (`auth_sensitive`: 25 req/60 dtk)

**Request Body (Opsional):**

| Field | Tipe | Wajib | Keterangan |
| :--- | :--- | :--- | :--- |
| `target` | `'seller-center'` | Tidak | Default `'seller-center'`. |
| `next` | `string` | Tidak | Path tujuan di Seller Center. Hanya nilai dalam allowlist `['/', '/onboarding', '/settings/verification']` yang diterima. |

**Contoh cURL:**

```bash
curl -X POST http://localhost:8010/api/v1/auth/sso-handoff \
  -H "Content-Type: application/json" \
  -H "X-Client-App: b2c-storefront" \
  -b cookies.txt \
  -d '{
    "target": "seller-center",
    "next": "/onboarding"
  }'
```

**Respons Sukses `200 OK`:**

```json
{
  "success": true,
  "statusCode": 200,
  "message": "SSO Handoff URL generated",
  "data": {
    "ssoToken": "k9P3xL8mQ2vR7wN1yB5cF0hJ4tZ6sA8dE2gU9iO1pW4",
    "redirectUrl": "http://localhost:4000/sso#token=k9P3xL8mQ2vR7wN1yB5cF0hJ4tZ6sA8dE2gU9iO1pW4&next=%2Fonboarding"
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-23T11:00:00.000Z",
    "path": "/api/v1/auth/sso-handoff",
    "requestId": "req-sso-01",
    "durationMs": 19
  }
}
```

**Kemungkinan Error:**

| HTTP Status | `error.code` | Kondisi |
| :--- | :--- | :--- |
| `401` | `UNAUTHORIZED` / `INVALID_TOKEN` | Sesi pengguna di B2C tidak valid. |
| `403` | `SELLER_CENTER_NOT_ELIGIBLE` | Akun Admin/Staf Platform dilarang mengakses Seller Center. |
| `403` | `FORBIDDEN` | Request `sso-handoff` berasal dari konteks aplikasi selain `b2c-storefront`. |

---

### 7.2 Menukar Tiket SSO (`POST /api/v1/auth/sso-verify`)

Dipanggil oleh halaman `/sso` di Seller Center untuk menukar `ssoToken` sekali pakai menjadi sesi aktif `b2b-portal` (menulis 3 cookie `lrs_b2b_*`). Payload divalidasi oleh `SsoVerifyDto`; skrip Lua mengonsumsi tiket dengan GET+DEL atomik. Backend memaksa `app = 'b2b-portal'`, memvalidasi sesi sumber bila terikat, dan mencatat `SSO_EXCHANGE_SUCCESS` atau `SSO_EXCHANGE_FAILED`.

> [!IMPORTANT] Konteks B2B Dipaksa oleh Backend
> `AuthController.ssoVerify()` secara eksplisit menerbitkan dan menulis cookie untuk `b2b-portal`; cookie tidak bergantung pada `X-Client-App`. Frontend sebaiknya tetap mengirim header tersebut agar konfigurasi request konsisten, tetapi keamanan pemisahan cookie tidak bergantung padanya.

**Metadata Endpoint:**

- **Autentikasi**: Publik (membawa `ssoToken` sekali pakai)
- **Guards**: Global `ApiRateLimitGuard` (`auth_sensitive`: 25 req/60 dtk)

**Request Body:**

| Field | Tipe | Wajib | Keterangan |
| :--- | :--- | :--- | :--- |
| `ssoToken` | `string` | Ya | Tiket SSO 32-byte base64url yang dibaca dari `window.location.hash`. |

**Contoh cURL:**

```bash
curl -X POST http://localhost:8010/api/v1/auth/sso-verify \
  -H "Content-Type: application/json" \
  -H "X-Client-App: b2b-portal" \
  -c b2b-cookies.txt \
  -d '{
    "ssoToken": "k9P3xL8mQ2vR7wN1yB5cF0hJ4tZ6sA8dE2gU9iO1pW4"
  }'
```

**Respons Sukses `200 OK` (menulis 3 cookie `lrs_b2b_at`, `lrs_b2b_rt`, `lrs_b2b_sid`):**

```json
{
  "success": true,
  "statusCode": 200,
  "message": "SSO Login berhasil",
  "data": {
    "user": {
      "id": "usr_vendor_001",
      "name": "Toko Berkah Owner",
      "sub": "usr_vendor_001",
      "email": "seller@larisin.com",
      "role": "VENDOR_OWNER",
      "avatarUrl": null,
      "primaryRole": "VENDOR_OWNER",
      "global_permissions": [],
      "tenant_permissions": {
        "shop_001": ["shop:manage", "product:manage"]
      }
    }
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-23T11:00:05.000Z",
    "path": "/api/v1/auth/sso-verify",
    "requestId": "req-sso-02",
    "durationMs": 33
  }
}
```

**Kemungkinan Error:**

| HTTP Status | `error.code` | Kondisi |
| :--- | :--- | :--- |
| `401` | `SSO_TOKEN_INVALID` | Tiket SSO tidak ditemukan, kedaluwarsa, sudah pernah ditukar, atau format rusak. |
| `401` | `SSO_TOKEN_INVALID` | Sesi sumber SSO sudah dicabut atau tidak valid. |
| `401` | `UNAUTHORIZED` | Pengguna tidak ditemukan atau akun sedang tidak aktif. |
| `403` | `SELLER_CENTER_NOT_ELIGIBLE` | Akun Admin/Staf Platform dilarang masuk ke Seller Center. |
| `400` | `VALIDATION_ERROR` | `ssoToken` tidak lolos validasi DTO. |

---

## Dokumen Terkait

- [Alur Login Password & OTP](../20-business-flows/login-password-and-otp.md)
- [Alur Pemulihan Kata Sandi](../20-business-flows/password-recovery.md)
- [Alur Sesi, Refresh Token Rotation & Logout](../20-business-flows/session-token-refresh-logout.md)
- [Alur SSO B2C ↔ B2B](../20-business-flows/sso-b2c-to-b2b.md)
- [Integrasi Frontend B2B SSO](../60-frontend-integration/b2b-sso-handoff.md)
- [Katalog Kode Error](./error-codes.md)
