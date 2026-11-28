---
title: Panduan Standar & Indeks Referensi API User Module
module: user-module
doc_type: api-reference
status: active
owner: Core Platform / User & Identity Engineering
last_reviewed: 2026-11-23
source_of_truth:
  - src/main.ts
  - src/app.module.ts
  - src/core/interceptors/ResponseInterceptor.ts
  - src/core/exceptions/GlobalExceptionFilter.ts
  - src/core/security/api-rate-limit.guard.ts
  - src/core/utils/pagination.ts
  - src/modules/auth/session/auth-cookie.service.ts
  - src/modules/auth/session/client-app.ts
  - src/modules/auth/jwt-auth.guard.ts
---

# Referensi API User Module (Larisin Monolith)

Dokumen ini menjadi panduan standar kontrak HTTP/REST untuk seluruh endpoint pada **User Module** (Autentikasi, Profil & Media, Manajemen Pengguna & Admin, RBAC, Buku Alamat & Wilayah Indonesia, serta Wishlist), termasuk kontrak internal antar-modul (*In-Process Contracts*) dan *Domain Events*.

Seluruh spesifikasi di dalam direktori `30-api-reference/` telah diverifikasi langsung terhadap kode sumber aktif pada NestJS 12 (Fastify Adapter), Prisma 7 (`@prisma/adapter-pg`), dan Redis.

---

## Ringkasan Base URL & Arsitektur Transport

- **Base URL Lokal (`.env.example`)**: `http://localhost:8010/api/v1` (fallback bawaan di `src/main.ts` adalah `PORT=8000` jika variabel lingkungan `PORT` tidak disetel).
- **Global Prefix**: `/api/v1` (diatur melalui `app.setGlobalPrefix('api/v1')` di `src/main.ts`).
- **Format Payload**: `application/json` (kecuali unggah berkas media yang menggunakan `multipart/form-data`, batas maksimum gateway Fastify 50 MB dengan batas ketat per konteks di `MediaUploadPolicy`).
- **Global Validation Pipe**: `new ValidationPipe({ whitelist: true, transform: true })`. Properti asing (*unknown properties*) yang tidak terdeklarasi di DTO otomatis dihapus (*stripped*), dan tipe primitif query/param otomatis ditransformasi.
- **Trust Proxy**: `FastifyAdapter({ trustProxy: true })` aktif agar IP klien asli dapat diekstrak secara aman dari reverse proxy.

---

## Indeks Dokumen API Reference

| No | Dokumen | Cakupan Endpoint / Kontrak |
| :--- | :--- | :--- |
| 1 | [Autentikasi & Sesi (`auth.md`)](./auth.md) | 25 handler (31 URL termasuk alias): Registrasi, Login Password & OTP, Silent Session Probe (`/auth/session`), Refresh Token Rotation, Logout, Step-Up 2FA, Password Recovery, Security Audit, Trusted Devices, dan SSO B2C ↔ B2B. |
| 2 | [Profil & Media Avatar (`profile-and-media.md`)](./profile-and-media.md) | `GET/PATCH /profile/me`, `POST /media/upload/:context` (`profile-avatar`), dan legacy alias `POST /users/:userId/media/avatar`. |
| 3 | [Manajemen Pengguna & Admin (`users-and-admin.md`)](./users-and-admin.md) | 8 endpoint CRUD pengguna (`/users`) dan manajemen pengguna/staf panel admin (`/admin/users`). |
| 4 | [Role & Permission RBAC (`roles-and-permissions.md`)](./roles-and-permissions.md) | 5 endpoint RBAC (`/permissions`, `/roles`, `/roles/:id`, `/users/assign-role`) + Strict Portal Segregation. |
| 5 | [Buku Alamat & Wilayah Indonesia (`address-and-regions.md`)](./address-and-regions.md) | 7 endpoint Buku Alamat (`/address`) dan 4 endpoint master wilayah 4-tingkat (`/regions`). |
| 6 | [Wishlist Pelanggan (`wishlist.md`)](./wishlist.md) | 4 endpoint Wishlist idempotent (`/wishlist`, `/wishlist/ids`, `PUT/DELETE /wishlist/:productId`). |
| 7 | [Katalog Kode Error (`error-codes.md`)](./error-codes.md) | Katalog lengkap `ErrorCode`, pemetaan HTTP status, contoh JSON envelope, dan rekomendasi aksi UI. |
| 8 | [Internal Contract & Domain Events (`internal-contract-and-events.md`)](./internal-contract-and-events.md) | 20 method `IUserContract` (`USER_CONTRACT`), 5 method `IAuthContract` (`AUTH_CONTRACT`), dan katalog Domain Events `EventEmitter2`. |

---

## Standar Response Envelope

Seluruh endpoint REST HTTP dibungkus secara otomatis oleh `ResponseInterceptor` (sukses) dan `GlobalExceptionFilter` (gagal). Tidak ada field `traceId` atau `timestamp` di level paling atas (*root*) JSON — seluruh metadata observability disimpan konsisten di dalam objek `meta`.

### Envelope Sukses (`ResponseInterceptor`)

Setiap respons sukses mengembalikan struktur berikut, disertai response header `x-trace-id` dan `x-response-time` (contoh: `14ms`):

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": {
    "id": "usr_clx9k2a100001"
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-23T10:15:30.123Z",
    "path": "/api/v1/profile/me",
    "requestId": "req-7b92c4e1",
    "durationMs": 14
  }
}
```

Aturan penting pada `ResponseInterceptor`:

- Jika handler mengembalikan `{ message, data, meta }`, maka nilai `message`, `data`, dan seluruh properti di dalam `meta` (seperti paginasi) akan digabung (*merged*) bersama `timestamp`, `path`, `requestId`, dan `durationMs`.
- Jika handler mengembalikan objek/array mentah (contoh: `AddressEntity[]` atau `ProfileEntity`), nilai tersebut otomatis ditempatkan di `data` dengan `message: "Success"`.
- Jika `durationMs >= 1000`, backend mencatat peringatan `[SLOW REQUEST]` di log server untuk profiling.
- Respons binary (`StreamableFile`, `Buffer`), SSE (`@Sse()` / `Accept: text/event-stream`), dan WebSocket (`ws`) otomatis melewati pembungkus ini.

### Envelope Error (`GlobalExceptionFilter`)

Setiap exception (baik `AppException`, `ValidationPipe` error, maupun unhandled error) diformat menjadi:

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
    "timestamp": "2026-11-23T10:15:30.456Z",
    "path": "/api/v1/auth/register",
    "requestId": "req-7b92c4e2"
  }
}
```

Aturan penting pada `GlobalExceptionFilter`:

- Header `x-trace-id` selalu dilampirkan untuk memudahkan pelacakan log end-to-end.
- Khusus status `429 Too Many Requests`, header standar RFC 9110 `Retry-After` (dalam satuan detik) selalu dilampirkan secara otomatis bila belum disetel oleh guard.
- Pada mode `production`, stack trace tidak pernah diekspos pada unhandled error (`details` hanya berisi `{ "name": "Error" }`).
- Untuk daftar lengkap nilai `error.code`, lihat [Katalog Kode Error](./error-codes.md).

---

## Standar Paginasi

Endpoint daftar (*listing*) menggunakan paginasi berbasis `page` (mulai dari `1`) dan `limit` (maksimal `100`).

### Format Paginasi Standar (`createPaginationMeta`)

Digunakan pada `GET /api/v1/wishlist` dan `GET /api/v1/permissions`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": [],
  "error": null,
  "meta": {
    "total": 56,
    "page": 1,
    "limit": 20,
    "totalPages": 3,
    "timestamp": "2026-11-23T10:15:30.123Z",
    "path": "/api/v1/permissions?page=1&limit=20",
    "requestId": "req-101",
    "durationMs": 9
  }
}
```

### Format Paginasi Diperluas (`UserService.findAll`)

Digunakan pada `GET /api/v1/admin/users` dan `GET /api/v1/users`, menambahkan `hasNext`, `hasPrev`, dan agregasi tab `statusCounts`:

```json
{
  "meta": {
    "total": 42,
    "page": 1,
    "limit": 20,
    "totalPages": 3,
    "hasNext": true,
    "hasPrev": false,
    "statusCounts": {
      "all": 42,
      "active": 39,
      "inactive": 3,
      "suspended": 3
    },
    "timestamp": "2026-11-23T10:15:30.123Z",
    "path": "/api/v1/admin/users?page=1&limit=20",
    "requestId": "req-102",
    "durationMs": 18
  }
}
```

---

## Request Headers, Response Headers & Kebijakan CORS

### Daftar Request Headers

| Header | Wajib? | Terdaftar di CORS `allowedHeaders`? | Fungsi di Backend |
| :--- | :--- | :--- | :--- |
| `Content-Type` | Ya (untuk body) | Ya | `application/json` atau `multipart/form-data`. |
| `Authorization` | Kondisional | Ya | `Bearer <accessToken>` untuk Native Mobile / API client. Diprioritaskan oleh `JwtAuthGuard` sebelum membaca cookie. |
| `X-Client-App` | Sangat disarankan | Ya | Isolasi portal & audience JWT: `b2c-storefront` (default jika kosong) atau `b2b-portal`. |
| `X-Client-Type` | Kondisional | Ya | Isi `mobile` agar endpoint auth mengembalikan token di JSON body alih-alih menulis `Set-Cookie`. |
| `X-Device-Id` | Opsional | Ya | Identifier perangkat klien untuk fitur Trusted Device & penanda `isCurrentDevice`. |
| `X-Device-Token` | Opsional | Tidak (lihat catatan) | Token mentah Trusted Device untuk klien Mobile saat melewati 2FA login (`AuthController.extractClientMeta`). |
| `X-Shop-Id` | Kondisional | Ya | Konteks tenant/toko aktif saat mengakses endpoint `@RequirePermissions({ isTenantSpecific: true })`. |
| `X-Tenant-Id` | Opsional | Ya | Header konteks tenant untuk integrasi multi-tenant. |
| `X-Request-ID` | Opsional | Ya | ID korelasi permintaan dari klien / API gateway. |
| `X-Trace-Id` | Opsional | Tidak (lihat catatan) | ID trace terdistribusi yang dibaca `ResponseInterceptor` & `GlobalExceptionFilter` untuk mengisi `meta.requestId` dan response header `x-trace-id`. |
| `Idempotency-Key` / `X-Idempotency-Key` | Opsional | Ya | Kunci idempotensi pada operasi mutasi kritis. |

> [!WARNING] Implementation Note
> Di `src/main.ts`, daftar `allowedHeaders` CORS saat ini mencakup `Content-Type`, `Authorization`, `X-Request-ID`, `Idempotency-Key`, `X-Idempotency-Key`, `X-Shop-Id`, `X-Tenant-Id`, `X-Client-App`, `X-Client-Type`, dan `X-Device-Id`. Header `X-Device-Token` dan `X-Trace-Id` dibaca langsung oleh kode server (`AuthController` dan `ResponseInterceptor`), sehingga bekerja normal untuk Native Mobile, server-to-server, atau request same-origin, tetapi akan ditolak oleh browser *CORS preflight* jika dikirim dari origin berbeda sebelum ditambahkan ke `allowedHeaders`.

### Daftar Response Headers

| Header | Terdaftar di CORS `exposedHeaders`? | Keterangan |
| :--- | :--- | :--- |
| `X-Trace-Id` (`x-trace-id`) | Ya | ID korelasi request yang sama dengan `meta.requestId`. |
| `X-Request-ID` | Ya | Disediakan untuk korelasi klien lintas-origin. |
| `X-RateLimit-Limit` | Ya | Kuota maksimum permintaan dalam jendela waktu aktif (`ApiRateLimitGuard`). |
| `X-RateLimit-Remaining` | Ya | Sisa kuota permintaan pada jendela waktu saat ini. |
| `X-RateLimit-Reset` | Ya | Unix timestamp (detik) saat kuota di-reset. |
| `Retry-After` | Ya | Detik tunggu sebelum klien boleh mencoba ulang saat menerima `429 Too Many Requests`. |
| `x-response-time` | Tidak | Durasi eksekusi server dalam milidetik (contoh: `12ms`), dikirim oleh `ResponseInterceptor`. |

### Konfigurasi CORS (`withCredentials: true`)

Backend mengaktifkan `credentials: true` agar browser dapat mengirim dan menerima `HttpOnly` cookie secara aman antar-port/subdomain terdaftar.

- **Default Allowed Origins** (`src/main.ts`): `http://localhost:3000`, `http://localhost:3001`, `http://127.0.0.1:3000`, `http://127.0.0.1:3001`, `http://localhost:4000`, `http://localhost:4001`, `http://localhost:4002`, `http://127.0.0.1:4000`, `http://127.0.0.1:4001`, `http://127.0.0.1:4002`.
- **Dynamic Env Origins**: digabungkan dari `CORS_ORIGINS`, `CORS_ORIGIN`, `FRONTEND_URL`, `STOREFRONT_URL`, `SITE_URL`, `B2B_FRONTEND_URL`, dan `SELLER_CENTER_URL` (dipisahkan koma jika lebih dari satu).
- **Wajib di Frontend Web**: setiap klien HTTP browser harus menyalakan kredensial cookie:

```ts
// Contoh Fetch API
const res = await fetch('http://localhost:8010/api/v1/auth/session', {
  method: 'GET',
  credentials: 'include',
  headers: {
    'X-Client-App': 'b2c-storefront',
  },
});

// Contoh Axios
import axios from 'axios';

export const apiClient = axios.create({
  baseURL: 'http://localhost:8010/api/v1',
  withCredentials: true,
  headers: {
    'X-Client-App': 'b2c-storefront',
  },
});
```

---

## Model Autentikasi: 3-Cookie Web & Mobile Hybrid

Larisin memisahkan sesi B2C Storefront dan B2B Seller Center/Admin Portal secara ketat melalui header `X-Client-App` (`src/modules/auth/session/client-app.ts`).

| `X-Client-App` | JWT Audience (`aud`) | Cookie Prefix | Default? |
| :--- | :--- | :--- | :--- |
| `b2c-storefront` | `larisin:storefront` | `lrs_b2c` | Ya (fallback jika header kosong/tidak dikenal) |
| `b2b-portal` | `larisin:portal` | `lrs_b2b` | Tidak |

### 3-Cookie Model untuk Browser Web (`AuthCookieService`)

Untuk melindungi token dari serangan XSS (`document.cookie` tidak bisa membacanya) dan tetap mendukung *Edge Middleware* Next.js, setiap login Web menerbitkan 3 cookie inti plus 1 cookie opsional Trusted Device. Semua cookie menggunakan `HttpOnly: true`, `SameSite: Lax`, dan `Secure: true` saat `NODE_ENV=production`.

| Cookie | Nama di Development | Nama di Production | `Path` | `Max-Age` | Fungsi |
| :--- | :--- | :--- | :--- | :--- | :--- |
| Access Token | `lrs_{b2c\|b2b}_at` | `__Host-lrs_{b2c\|b2b}_at` | `/` | 900 dtk (15 mnt) | Membawa HS256 Access JWT ke seluruh endpoint API. |
| Refresh Token | `lrs_{b2c\|b2b}_rt` | `__Secure-lrs_{b2c\|b2b}_rt` | `/api/v1/auth` | 2.592.000 dtk (30 hari) | Hanya terkirim ke route `/api/v1/auth/*` (meminimalkan paparan jaringan). |
| Session Hint | `lrs_{b2c\|b2b}_sid` | `__Host-lrs_{b2c\|b2b}_sid` | `/` | 2.592.000 dtk (30 hari) | Nilai opaque `'1'` agar Edge Middleware tahu pengguna punya sesi yang bisa di-refresh tanpa memanggil backend untuk guest. |
| Trusted Device | `trusted_device` | `trusted_device` | `/` | 2.592.000 dtk (30 hari) | Format `${deviceId}:${rawToken}` untuk melewati 2FA di perangkat tepercaya. |

### Mobile Hybrid Auth (`x-client-type: mobile`)

Klien Native Mobile (React Native / Flutter / iOS / Android) mengirim header `X-Client-Type: mobile` (atau `clientType: "mobile"` di body JSON):

1. Backend **tidak** menulis `Set-Cookie` pada respons login/verify/refresh.
2. Backend mengembalikan `accessToken`, `refreshToken`, `expiresIn: 900`, dan `trustedDevice` (jika `trustDevice: true`) di dalam `data`.
3. Klien Mobile menyimpan token di penyimpanan aman perangkat (*SecureStore / Keychain / Keystore*) dan mengirim `Authorization: Bearer <accessToken>` pada setiap request terproteksi.
4. `JwtAuthGuard` mengekstrak token dengan prioritas: `Authorization: Bearer <token>` terlebih dahulu, lalu fallback ke cookie Access Token sesuai `X-Client-App`.
5. Saat memperbarui sesi (`POST /api/v1/auth/refresh`), klien Mobile mengirim `{ "refreshToken": "..." }` di request body.

---

## Global Tiered Rate Limiting (`ApiRateLimitGuard`)

Seluruh endpoint HTTP dilindungi secara global oleh `ApiRateLimitGuard` (terdaftar sebagai `APP_GUARD` di `src/app.module.ts`) dengan penyimpanan utama Redis (`ratelimit:api:{tier}:ip:{clientIp}`) dan fallback *bounded in-memory* jika Redis terputus.

| Tier | Default Kuota (per 60 detik) | Env Override | Cakupan Endpoint User Module |
| :--- | :--- | :--- | :--- |
| `auth_sensitive` | 25 req / 60 dtk | `API_RATE_LIMIT_AUTH_MAX` | `/auth/login*`, `/auth/register`, `/auth/forgot-password*`, `/auth/reset-password*`, `/auth/verify-otp`, `/auth/send-otp`, `/auth/resend-otp`, `/auth/refresh`, `/auth/sso-handoff` |
| `transactional_write` | 30 req / 60 dtk | `API_RATE_LIMIT_TRANSACTIONAL_MAX` | Mutasi transaksi tinggi (voucher, promo, order, checkout, payment, withdrawal, vendor register) |
| `mutation` | 90 req / 60 dtk | `API_RATE_LIMIT_MUTATION_MAX` | Semua `POST`/`PUT`/`PATCH`/`DELETE` lainnya (profile, address, wishlist, roles, users, logout, trusted-devices) |
| `public_read` | 240 req / 60 dtk | `API_RATE_LIMIT_PUBLIC_READ_MAX` | Semua `GET` lainnya (`/auth/me`, `/auth/session`, `/profile/me`, `/regions/*`, `/wishlist`, `/address`, `/admin/users`) |

> [!NOTE] Rate Limit Berlapis
> Selain `ApiRateLimitGuard` global, beberapa alur memiliki proteksi berlapis khusus domain: Registrasi (`REGISTER_RATE_LIMIT_PER_MINUTE`, default 5 req/menit/IP), Unggah Media (`MediaUploadRateLimiter`: 15 req/menit/user), Brute-Force Login (5 kali gagal → lockout 15 menit), dan OTP (cooldown 60 detik, maksimal 5 permintaan/jam, 5 kali salah verifikasi → lockout 15 menit).

---

## Daftar Rute Alias & Legacy Compatibility

Untuk menjaga kompatibilitas mundur (*backward compatibility*) selama migrasi frontend, beberapa endpoint memiliki rute alias yang diarahkan ke handler controller yang sama. Gunakan selalu **Rute Kanonis** untuk integrasi baru.

| Rute Kanonis (Disarankan) | Rute Alias / Legacy | Keterangan |
| :--- | :--- | :--- |
| `POST /api/v1/auth/step-up/request-otp` | ↔ `POST /api/v1/auth/password/otp` | Permintaan Step-Up OTP (2FA) untuk aksi kritis. |
| `POST /api/v1/auth/change-password` | ↔ `POST /api/v1/auth/password` | `/change-password` **mewajibkan** Step-Up OTP; `/password` adalah legacy non-OTP (verifikasi OTP hanya jika disertakan). |
| `POST /api/v1/auth/reset-password/verify-otp` | ↔ `POST /api/v1/auth/forgot-password/verify-otp` | Verifikasi OTP lupa kata sandi. |
| `POST /api/v1/auth/reset-password/resend-otp` | ↔ `POST /api/v1/auth/forgot-password/resend-otp` | Kirim ulang OTP lupa kata sandi. |
| `POST /api/v1/auth/login-otp/request` | ↔ `POST /api/v1/auth/request-login-otp` | Meminta OTP login tanpa kata sandi. |
| `POST /api/v1/auth/login-otp/verify` | ↔ `POST /api/v1/auth/verify-login-otp` | Verifikasi OTP login dan penerbitan sesi. |
| `POST /api/v1/auth/login-otp/resend` | ↔ `POST /api/v1/auth/resend-login-otp` | Kirim ulang OTP login. |
| `POST /api/v1/media/upload/profile-avatar` | ↔ `POST /api/v1/users/:userId/media/avatar` | Alias legacy unggah avatar (strict self-only, memeriksa `userId === req.user.sub`). |
| `PATCH /api/v1/address/:id` | ↔ `PUT /api/v1/address/:id` | Keduanya memanggil `AddressService.update()` dengan `UpdateAddressDto`. |
| `GET /api/v1/permissions` | ↔ `GET /api/v1/api/permissions` | Alias legacy prefix ganda pada `RolesController`. |
| `GET /api/v1/roles` | ↔ `GET /api/v1/api/roles` | Alias legacy prefix ganda pada `RolesController`. |
| `POST /api/v1/roles` | ↔ `POST /api/v1/api/roles` | Alias legacy prefix ganda pada `RolesController`. |
| `PUT /api/v1/roles/:id` | ↔ `PUT /api/v1/api/roles/:id` | Alias legacy prefix ganda pada `RolesController`. |
| `POST /api/v1/users/assign-role` | ↔ `POST /api/v1/api/users/assign-role` | Alias legacy prefix ganda pada `RolesController`. |

---

## Dokumen Terkait

- [Arsitektur User Module](../00-overview/architecture.md)
- [ERD & Kamus Data](../10-data-model/erd-and-data-dictionary.md)
- [Skema Redis Keys & TTL](../10-data-model/redis-keys.md)
- [Kontrol Keamanan](../40-security/security-controls.md)
- [Katalog Permission](../40-security/permission-catalog.md)
