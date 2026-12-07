---
title: Kontrol Keamanan Siber, Rate Limiting & Audit Logging
module: user-module
doc_type: reference
status: stable
owner: "@security-team"
last_reviewed: 2026-12-07
source_of_truth:
  - src/core/security/api-rate-limit.guard.ts
  - src/core/http/client-ip.util.ts
  - src/core/infrastructure/file-gateway/media-upload-rate-limiter.service.ts
  - src/modules/auth/service/brute-force-protection.service.ts
  - src/modules/auth/session/auth-session.store.ts
  - src/modules/auth/session/security-audit.service.ts
  - src/modules/auth/session/auth-cookie.service.ts
  - src/modules/notification/service/otp.service.ts
  - src/main.ts
  - src/core/exceptions/GlobalExceptionFilter.ts
  - src/core/exceptions/error-codes.ts
---

# Kontrol Keamanan Siber, Rate Limiting & Audit Logging

Dokumen ini merinci seluruh kontrol keamanan runtime pada User & IAM Module di Larisin Monolith: arsitektur pertahanan 3 lapis (*Defense-in-Depth*), tier rate limiting terdistribusi, anti-IP-spoofing, proteksi brute-force & OTP, kebijakan Cookie/CORS/CSRF, katalog lengkap 23 aksi audit keamanan, serta pemetaan terhadap OWASP API Security Top 10.

## 1. Strategi Pertahanan 3 Lapis (Defense-in-Depth)

Larisin melindungi ketersediaan layanan (*availability*) dan mencegah serangan L7 DDoS, *credential stuffing*, *OTP spray*, *voucher farming*, serta *flash-sale hoarding* melalui 3 lapis pertahanan berjenjang:

```mermaid
flowchart LR
    CLIENT["Client / Browser / Mobile"] --> L1["Layer 1: Cloudflare WAF & CDN"]
    L1 -->|"Set CF-Connecting-IP otoritatif"| L2["Layer 2: Next.js Edge Middleware"]
    L2 -->|"Filter bot & hard per-IP ceiling"| L3["Layer 3: ApiRateLimitGuard (APP_GUARD)"]
    L3 -->|"Redis Atomic INCR / FIFO Fallback"| API["NestJS Controllers (/api/v1/*)"]
```

| Lapisan | Lokasi / Komponen | Tanggung Jawab Utama |
| :--- | :--- | :--- |
| **Layer 1 — Edge CDN / WAF** | Cloudflare WAF | Menahan volumetric L7 DDoS, *Bot Fight Mode*, dan menimpa header `CF-Connecting-IP` secara otoritatif sebelum trafik menyentuh origin VPS. |
| **Layer 2 — Edge Middleware** | Next.js Middleware (`storefront` & `blog`) | Memblokir AI scraper parasit, memisahkan trafik prefetch/aset statis, dan memberlakukan *hard per-IP ceiling* agar rotasi cookie palsu tidak membypass batas IP. |
| **Layer 3 — Distributed API Guard** | `ApiRateLimitGuard` (`APP_GUARD` di `src/app.module.ts`) | Proteksi otoritatif seluruh endpoint `/api/v1/*` berbasis Redis atomic `INCR`/`EXPIRE` lintas replica, dilengkapi **bounded FIFO in-memory fallback** (*anti fail-open*) jika Redis sedang restart. |

> **Kebijakan Anti-Bot (DEC-04)**: Aplikasi tidak mengirim field captcha dan tidak menggunakan widget Turnstile. Kontrol bot bergantung pada Cloudflare WAF, Next.js Edge rate limit, serta backend `ApiRateLimitGuard` dan brute-force lockout; backend tetap menjadi lapisan enforcement terakhir.

## 2. Tier Rate Limiting Backend

`ApiRateLimitGuard` terdaftar secara global di `AppModule` dan otomatis mengklasifikasikan setiap request HTTP melalui `classifyApiRateLimitTier(method, url)`.

### 2.1 Empat Tier Global (`ApiRateLimitGuard`)

| Tier | Default Kuota (per `60s`) | Env Override | Cakupan Rute Otomatis |
| :--- | :--- | :--- | :--- |
| **`auth_sensitive`** | **25 req / menit** | `API_RATE_LIMIT_AUTH_MAX` | `/auth/login`, `/auth/register`, `/auth/forgot-password`, `/auth/reset-password`, `/auth/verify-otp`, `/auth/send-otp`, `/auth/resend-otp`, `/auth/refresh`, `/auth/sso-handoff`, `/auth/sso-verify`, `/auth/change-password`, `/auth/step-up/*`, `/auth/request-login-otp`, `/auth/verify-login-otp`, `/auth/resend-login-otp`, `/auth/password`, `/auth/password/otp` |
| **`transactional_write`** | **30 req / menit** | `API_RATE_LIMIT_TRANSACTIONAL_MAX` | `POST`/`PUT`/`PATCH`/`DELETE` pada `/vouchers`, `/promos`, `/orders`, `/checkout`, `/payments`, `/withdrawals`, `/vendors/register` |
| **`mutation`** | **90 req / menit** | `API_RATE_LIMIT_MUTATION_MAX` | Seluruh operasi tulis (`POST`/`PUT`/`PATCH`/`DELETE`) selain tier 1 & 2 (profil, alamat, keranjang, wishlist, ulasan, chat) |
| **`public_read`** | **240 req / menit** | `API_RATE_LIMIT_PUBLIC_READ_MAX` | Seluruh `GET`/`HEAD` (katalog, wilayah, pencarian, detail produk, daftar pesanan) |
| **`skip` (Exempt)** | Tidak dibatasi | `@SkipRateLimit()` | `OPTIONS`, `/health`, `/api/v1/health`, `/metrics`, `/api/v1/metrics` |

Parameter konfigurasi tambahan pada `ApiRateLimitGuard`:

- `API_RATE_LIMIT_WINDOW_SEC`: durasi jendela hitung dalam detik (default `60`).
- `API_RATE_LIMIT_ENABLED`: set `false` hanya sebagai *circuit breaker* darurat untuk mematikan guard global.
- **Decorator Override per Endpoint**:
  - `@RateLimitTier('auth_sensitive' | 'transactional_write' | 'mutation' | 'public_read')` untuk memaksa tier tertentu di level controller atau handler.
  - `@SkipRateLimit()` untuk mengecualikan endpoint infrastruktur tertentu.
- **Format Redis Key**: `ratelimit:api:{tier}:ip:{clientIp}` (atau `ratelimit:api:{tier}:u:{userId}:{clientIp}` bila `request.user` sudah terisi sebelum guard; karena `APP_GUARD` berjalan sebelum `JwtAuthGuard` di level route, bucket utama selalu terikat ketat pada trusted client IP dan **tidak pernah** mempercayai cookie mentah).
- **Anti-State-Wipe pada Fallback Memori**: jika Redis tidak siap (`client.status !== 'ready'`), `ApiRateLimitGuard` beralih ke `Map` in-memory berbatas `FALLBACK_MAX_KEYS = 20_000`. Saat penuh, guard membersihkan entri kedaluwarsa terlebih dahulu lalu melakukan **eviction FIFO 10% kunci tertua** — tidak pernah memanggil `.clear()` sehingga penyerang tidak dapat menghapus status ban lewat *key flooding*.

### 2.2 Rate Limiter Khusus Domain

Selain 4 tier global, User & IAM Module memiliki 2 limiter lapis tambahan:

| Limiter | Komponen & Redis Key | Batas Default | Env / Konstanta | Keterangan |
| :--- | :--- | :--- | :--- | :--- |
| **Registrasi per IP** | `AuthSessionStore.checkRegisterRateLimit()` → `ratelimit:register:ip:{ip}` | **5 req / 60 detik** | `REGISTER_RATE_LIMIT_PER_MINUTE` (default `5`) | Mencegah registrasi massal bot di `POST /api/v1/auth/register`. Mengembalikan `429 RATE_LIMIT_EXCEEDED`. IP loopback lokal (`127.0.0.1`, `::1`, `unknown`) dilewati untuk kemudahan QA lokal. |
| **Unggah Media per User** | `MediaUploadRateLimiter.enforce()` → `ratelimit:media-upload:{userId}` | **15 req / 60 detik / user** | `UPLOAD_RATE_LIMIT_MAX=15`, `UPLOAD_RATE_LIMIT_WINDOW_SEC=60` | Melindungi `POST /api/v1/media/upload/:context` (termasuk `profile-avatar`) dan alias `POST /api/v1/users/:userId/media/avatar` dari *storage flooding*. Dilengkapi bounded FIFO fallback in-memory (`10_000` kunci). |

## 3. Anti-IP-Spoofing (`resolveTrustedClientIp`)

`src/core/http/client-ip.util.ts` mencegah penyerang memalsukan alamat IP untuk melewati rate limit atau mengaburkan log audit dengan urutan prioritas yang ketat:

1. **`cf-connecting-ip`** — Sumber paling otoritatif saat aplikasi berada di belakang Cloudflare.
2. **`true-client-ip`** — **Ditolak secara default** (Cloudflare Free/Pro tidak men-strip header ini). Hanya dipercaya jika env `TRUST_TRUE_CLIENT_IP=true` (khusus Cloudflare Enterprise).
3. **`x-real-ip`** — Ditetapkan oleh reverse proxy tepercaya (Nginx / reverse proxy internal).
4. **`x-forwarded-for` (Rightmost Untrusted Hop)** — Mengambil hop dari kanan berdasarkan `TRUSTED_PROXY_HOPS` (default `1`, indeks `Math.max(0, hops.length - trustedHops)`), **bukan** indeks `0` paling kiri yang dapat diisi bebas oleh client.
5. **Socket / Fastify `request.ip`** dan fallback `request.socket.remoteAddress`, lalu `'unknown'`.

Setiap kandidat IP melewati `normalizeIpCandidate()` yang:

- Menghapus bracket IPv6/port (`[::1]:443` → `::1`, `203.0.113.10:54321` → `203.0.113.10`).
- Menormalisasi prefix IPv4-mapped IPv6 (`::ffff:203.0.113.10` → `203.0.113.10`).
- Memvalidasi ketat dengan regex IPv4/IPv6 dan menolak panjang > 64 karakter maupun karakter CRLF injection (`\r\n`).

> [!IMPORTANT] Keamanan Firewall Origin VPS
> Di produksi, port backend Fastify wajib dibatasi firewall agar hanya menerima koneksi dari rentang IP Cloudflare atau reverse proxy internal. Jika origin dapat diakses langsung dari internet, penyerang dapat mengirim header `CF-Connecting-IP` palsu.

## 4. Kontrak Respons `429 Too Many Requests` (RFC 9110)

Setiap respons yang melewati `ApiRateLimitGuard` menyertakan header kuota standar, dan setiap penolakan `429` melampirkan header `Retry-After` sesuai RFC 9110 (dijamin oleh `ApiRateLimitGuard` sekaligus fallback di `GlobalExceptionFilter`):

```http
HTTP/1.1 429 Too Many Requests
X-RateLimit-Limit: 25
X-RateLimit-Remaining: 0
X-RateLimit-Reset: 1795450260
Retry-After: 42
x-trace-id: req-7c9f2a10
Content-Type: application/json
```

```json
{
  "success": false,
  "statusCode": 429,
  "message": "Terlalu banyak permintaan. Silakan coba lagi dalam 42 detik.",
  "data": null,
  "error": {
    "code": "RATE_LIMIT_EXCEEDED",
    "details": {
      "retryAfterSeconds": 42,
      "tier": "auth_sensitive"
    }
  },
  "meta": {
    "timestamp": "2026-11-23T16:30:18.120Z",
    "path": "/api/v1/auth/login",
    "requestId": "req-7c9f2a10"
  }
}
```

## 5. Proteksi Brute-Force, OTP, Sesi & SSO

Seluruh kode error di bawah ini diverifikasi 100% dari `src/core/exceptions/error-codes.ts`.

| Skenario Ancaman | Komponen & Kunci Redis | Ambang Batas & TTL | Status HTTP & `error.code` | Mitigasi Tambahan |
| :--- | :--- | :--- | :--- | :--- |
| **Brute-Force Password Login** | `BruteForceProtectionService` + `AuthSessionStore` (`auth:attempts:{email}`, `auth:lockout:{email}`) | 5x gagal dalam 15 menit → kunci akun **15 menit** (`900s`) | Gagal ke-1 s/d ke-4: `401 UNAUTHORIZED` (`{ remainingAttempts }`); Gagal ke-5 & saat terkunci: `403 ACCOUNT_LOCKED_OUT` (`{ remainingSeconds, lockoutMinutes }`) | Constant-time `DUMMY_BCRYPT_HASH` saat email tidak ditemukan untuk mencegah *user enumeration* via timing attack. |
| **Spam Permintaan OTP** | `OtpService.sendOtp()` (`otp:cooldown:{id}`, `otp:hourly:{id}`) | Cooldown **60 detik** antar request; maks **5x / jam** (`3600s`) per email | Cooldown: `400 OTP_COOLDOWN_ACTIVE`; Limit jam: `400 OTP_HOURLY_LIMIT_EXCEEDED` | `resendOtp()` mengecek lockout, cooldown, dan limit jam sebelum menimpa `otp:data` (*anti self-DoS*). |
| **Brute-Force Verifikasi OTP** | `OtpService.verifyOtp()` (`otp:data:{id}:{purpose}`, `otp:lockout:{id}`) | OTP berlaku **5 menit** (`300s`); maks **5x salah** → kunci **15 menit** (`900s`) | Salah ke-1 s/d ke-4: `400 OTP_INVALID_CODE`; Salah ke-5: `400 OTP_MAX_ATTEMPTS_EXCEEDED`; Saat terkunci: `403 OTP_LOCKED`; Kedaluwarsa: `400 OTP_EXPIRED_OR_NOT_FOUND` | Hash SHA-256 + `OTP_SECRET_SALT`, dibandingkan dengan `crypto.timingSafeEqual()`. |
| **Pencurian Refresh Token** | `TokenService` + `AuthSessionStore` (`auth:session:{userId}:{jti}`, `auth:session:rotated:{userId}:{oldJti}`) | Refresh Token Rotation (RTR); grace period multi-tab **30 detik** | `401 INVALID_TOKEN` | Penggunaan ulang `jti` lama di luar jendela 30 detik memicu `revokeAllUserSessions(userId)` seketika. |
| **Replay Access Token / Session Resurrection** | `JwtAuthGuard`, `OptionalJwtAuthGuard`, `TokenService`, `SocketAuthService`, `AuthSessionStore` (`sid`, `auth:revoked_before:{userId}`, rotated-session index) | Access Token mengikat `sid` ke sesi refresh; marker global berlaku selama TTL Refresh Token (**30 hari**) | `401 INVALID_TOKEN` (probe opsional mengembalikan guest; WebSocket `UNAUTHORIZED`) | Rotasi grace hanya berlaku selama sesi tujuan masih aktif; revokasi sesi/global dan rotasi dieksekusi atomik di Redis. Token legacy tanpa `sid` hanya tunduk pada marker `iat` global. |
| **Replay / Open Redirect SSO** | `AuthService.ssoHandoff()` & `ssoExchange()` (`sso:{token}`) | Tiket 32-byte CSPRNG `base64url`, TTL **60 detik**, Lua GET+DEL atomik; terikat sesi sumber | Replay/invalid: `401 SSO_TOKEN_INVALID`; Admin/Staf Platform: `403 SELLER_CENTER_NOT_ELIGIBLE` | Tiket dikirim lewat URL fragment `#token=...` (tidak masuk log server/Referer) dan parameter `next` dibatasi allowlist `['/', '/onboarding', '/settings/verification']`. |
| **Privileged 2FA Bypass** | `PasswordAuthService` & `OtpAuthService` (`isPrivilegedAccount`, `ENFORCE_PRIVILEGED_2FA=true`) | Wajib password + OTP untuk Platform Admin/Staf dan seluruh Vendor Owner/Staff; akun privileged passwordless diblokir | Passwordless/preAuth bypass ditolak: `400 PRIVILEGED_2FA_REQUIRED` | Trusted Device memakai 32-byte raw token (SHA-256 + `timingSafeEqual`), sliding TTL 30 hari. |
| **Aksi Kritis Tanpa Step-Up** | `AuthService.changePassword()` | `/auth/change-password` selalu memerlukan OTP `CRITICAL_OPERATION`; `/auth/password` membatasi direct mode ke akun non-privileged dengan sesi segar atau trusted device valid | `400 STEP_UP_OTP_REQUIRED` | Kedua mode mencabut sesi dan trusted device; reset/change memancarkan `auth.sessions_revoked`. |

## 6. Kebijakan Cookie, CORS & Perlindungan CSRF

### 6.1 Matriks Cookie Sesi (`AuthCookieService`)

Seluruh cookie yang diterbitkan `src/modules/auth/session/auth-cookie.service.ts` menggunakan atribut wajib **`httpOnly: true`**, **`sameSite: 'lax'`**, dan **`secure: process.env.NODE_ENV === 'production'`**.

| Jenis Cookie | Nama (Development) | Nama (Production) | `Path` | `Max-Age` | Fungsi |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Access Token (B2C)** | `lrs_b2c_at` | `__Host-lrs_b2c_at` | `/` | `900s` (15 menit) | JWT Access Token HS256 dengan `aud: larisin:storefront` dan `sid` sesi Redis |
| **Refresh Token (B2C)** | `lrs_b2c_rt` | `__Secure-lrs_b2c_rt` | `/api/v1/auth` | `2592000s` (30 hari) | JWT Refresh Token HS256 dengan `jti` terikat Redis |
| **Session Hint (B2C)** | `lrs_b2c_sid` | `__Host-lrs_b2c_sid` | `/` | `2592000s` (30 hari) | Flag opaque `'1'` agar Edge Middleware tahu sesi dapat di-refresh |
| **Access Token (B2B)** | `lrs_b2b_at` | `__Host-lrs_b2b_at` | `/` | `900s` (15 menit) | JWT Access Token HS256 dengan `aud: larisin:portal` dan `sid` sesi Redis |
| **Refresh Token (B2B)** | `lrs_b2b_rt` | `__Secure-lrs_b2b_rt` | `/api/v1/auth` | `2592000s` (30 hari) | JWT Refresh Token HS256 khusus portal B2B |
| **Session Hint (B2B)** | `lrs_b2b_sid` | `__Host-lrs_b2b_sid` | `/` | `2592000s` (30 hari) | Flag opaque `'1'` khusus portal B2B |
| **Trusted Device** | `trusted_device` | `trusted_device` | `/` | `2592000s` (30 hari) | Format `${deviceId}:${rawToken}` untuk perangkat tepercaya 2FA |

Mengapa **`SameSite=Lax`** (bukan `Strict`)?

- `SameSite=Lax` memblokir pengiriman cookie pada request lintas situs (*cross-site*) berbahaya seperti `<form method="POST">` atau `fetch` CSRF dari domain penyerang, namun **tetap mengizinkan** cookie terbawa saat navigasi top-level `GET` (misalnya klik tautan dari email notifikasi atau redirect kembali dari halaman pembayaran Midtrans).
- Prefix `__Host-` di produksi memastikan cookie tidak bisa ditimpa oleh subdomain lain (wajib `Secure`, `Path=/`, tanpa atribut `Domain`).
- Refresh token memakai prefix `__Secure-` karena `Path` dipersempit secara khusus ke `/api/v1/auth` agar tidak ikut terkirim di setiap request katalog/media.

### 6.2 Kebijakan CORS (`src/main.ts`)

Konfigurasi CORS di `src/main.ts` menerapkan whitelist origin eksplisit (`defaultCorsOrigins` lokal + variabel env `CORS_ORIGINS`, `CORS_ORIGIN`, `FRONTEND_URL`, `STOREFRONT_URL`, `SITE_URL`, `B2B_FRONTEND_URL`, `SELLER_CENTER_URL`) dengan `credentials: true`:

- **`methods`**: `GET`, `HEAD`, `PUT`, `PATCH`, `POST`, `DELETE`, `OPTIONS`.
- **`allowedHeaders`**: `Content-Type`, `Authorization`, `X-Request-ID`, `Idempotency-Key`, `X-Idempotency-Key`, `X-Shop-Id`, `X-Tenant-Id`, `X-Client-App`, `X-Client-Type`, `X-Device-Id`.
- **`exposedHeaders`**: `Retry-After`, `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset`, `X-Trace-Id`, `X-Request-ID`.

## 7. Audit Keamanan (`SecurityAuditService`)

`src/modules/auth/session/security-audit.service.ts` mencatat peristiwa keamanan ke log aplikasi (`[SECURITY_AUDIT] ...`) sekaligus ke **Redis ring buffer** pada dua kunci:

- `audit:user:{userId}` (maksimal **50 item terbaru**, TTL **30 hari**)
- `audit:auth:{email}` (maksimal **50 item terbaru**, TTL **30 hari**)

### 7.1 Katalog Lengkap 23 `SecurityAuditAction`

| No | `SecurityAuditAction` | Kategori | Deskripsi Peristiwa |
| :---: | :--- | :--- | :--- |
| 1 | `REGISTER_INITIATED` | Registrasi | Permintaan registrasi dimulai (berhasil kirim OTP atau gagal karena email duplikat) |
| 2 | `REGISTER_VERIFIED` | Registrasi | Akun baru berhasil dibuat (seamless 1-click atau setelah verifikasi OTP registrasi) |
| 3 | `OTP_REQUESTED` | OTP / 2FA | Kode OTP diminta (login passwordless atau challenge Privileged 2FA) |
| 4 | `OTP_RESENT` | OTP / 2FA | Permintaan pengiriman ulang kode OTP |
| 5 | `OTP_VERIFY_SUCCESS` | OTP / 2FA | Kode OTP berhasil diverifikasi |
| 6 | `OTP_VERIFY_FAILED` | OTP / 2FA | Verifikasi kode OTP gagal (kode salah / kedaluwarsa) |
| 7 | `ACCOUNT_LOCKED_OUT` | Lockout | Akun dikunci sementara akibat percobaan gagal melampaui batas *(memicu `security.alert`)* |
| 8 | `LOGIN_PASSWORD_SUCCESS` | Login | Login berbasis email & kata sandi berhasil |
| 9 | `LOGIN_PASSWORD_FAILED` | Login | Percobaan login gagal (user tidak ditemukan / nonaktif / kata sandi salah) |
| 10 | `LOGIN_PASSWORD_LOCKED` | Lockout | Percobaan login ditolak karena akun dalam status terkunci *(memicu `security.alert`)* |
| 11 | `LOGIN_OTP_SUCCESS` | Login | Login berbasis OTP berhasil dan token sesi diterbitkan |
| 12 | `TRUSTED_DEVICE_USED` | Perangkat | Login melewati challenge 2FA menggunakan perangkat tepercaya valid |
| 13 | `TRUSTED_DEVICE_REGISTERED` | Perangkat | Perangkat baru didaftarkan ke daftar Trusted Devices (TTL 30 hari) |
| 14 | `TRUSTED_DEVICE_REVOKED` | Perangkat | Satu perangkat atau seluruh Trusted Devices dicabut oleh pemilik akun |
| 15 | `PASSWORD_RESET_REQUESTED` | Pemulihan | Permintaan lupa kata sandi diajukan dan OTP reset dikirim |
| 16 | `PASSWORD_RESET_SUCCESS` | Pemulihan | Kata sandi berhasil direset dan seluruh sesi aktif dicabut |
| 17 | `PASSWORD_CHANGED` | Kredensial | Kata sandi diubah dari pengaturan akun dan seluruh sesi aktif dicabut |
| 18 | `LOGOUT` | Sesi | Pengguna logout dari sesi saat ini (`current`) atau seluruh perangkat (`all`) |
| 19 | `SSO_HANDOFF_INITIATED` | SSO | Pengguna meminta handoff aman dari Storefront ke portal B2B |
| 20 | `SSO_EXCHANGE_SUCCESS` | SSO | Token handoff satu kali berhasil ditukar menjadi sesi portal B2B |
| 21 | `SSO_EXCHANGE_FAILED` | SSO | Penukaran token handoff ditolak atau gagal divalidasi |
| 22 | `OTP_LOCKED_OUT` | OTP / Lockout | Verifikasi OTP diblokir setelah batas percobaan tercapai atau lockout aktif |
| 23 | `VENDOR_CROSS_APP_LOGOUT` | Sesi lintas aplikasi | Vendor logout dari B2B dan sesi web B2C terkait dicabut |

### 7.2 Peringatan Keamanan Real-Time (`security.alert`)

Apabila `event.action === 'ACCOUNT_LOCKED_OUT'`, `event.action === 'LOGIN_PASSWORD_LOCKED'`, atau `event.status === 'BLOCKED'`, `SecurityAuditService` otomatis memancarkan event internal `security.alert` (`type: 'ACCOUNT_SECURITY_ALERT'`) melalui `EventEmitter2` ke `NotificationModule` lengkap dengan `email`, `userId`, `action`, `reason`, `ipAddress`, `userAgent`, dan `timestamp`.

> [!WARNING] Implementation Note — Keterbatasan Durabilitas Ring Buffer Audit
> Riwayat audit di `SecurityAuditService` saat ini **hanya disimpan di Redis** sebagai ring buffer (`LTRIM 0 49`, maksimal 50 event/user, TTL 30 hari) dan dicetak ke stdout logger — **belum dipersist ke tabel PostgreSQL**. Jika Redis di-flush atau mengalami kegagalan tanpa persistensi AOF/RDB, riwayat pada halaman Pusat Keamanan Akun (`GET /api/v1/auth/security-audit`) akan kosong. Untuk kebutuhan forensik jangka panjang dan kepatuhan audit, log stdout `[SECURITY_AUDIT]` wajib di-ingest ke SIEM/Log Aggregator eksternal, dan pada iterasi berikutnya disarankan menambah tabel permanen (serupa `ShopActivityLog` pada Vendor Module).

## 8. Pemetaan Kontrol OWASP API Security Top 10

| Risiko OWASP API | Mitigasi yang Berjalan di Kode | Catatan / Gap Implementasi Saat Ini |
| :--- | :--- | :--- |
| **API1: Broken Object Level Authorization (BOLA / IDOR)** | `AddressController`, `ProfileController`, `WishlistController`, dan `UserMediaController` selalu mencocokkan resource terhadap `currentUser.sub` dari JWT. `PermissionsGuard` memvalidasi `tenant_permissions[shopId]`. | Rute self-service dibatasi ke `currentUser.sub`; rute tenant memakai toko target dari `params.shopId`, `body.shopId`, `x-shop-id`, atau klaim satu toko yang tidak ambigu. Jika konteks tenant tidak dapat dipastikan, akses ditolak; izin dari toko lain tidak menjadi fallback. |
| **API2: Broken Authentication** | Bcrypt async (`cost 10`), constant-time `DUMMY_BCRYPT_HASH`, brute-force lockout 5x/15m, Refresh Token Rotation + reuse detection, audience isolation (`b2c-storefront` vs `b2b-portal`), cookie `HttpOnly; SameSite=Lax`. | Runtime masih memakai HS256. `resolveAuthSigningSecrets()` fail-fast di production jika salah satu secret tidak ada, panjangnya di bawah 32 byte, atau keduanya sama; fallback pengembangan hanya digunakan di luar production. |
| **API3: Broken Object Property Level Authorization** | Global `ValidationPipe({ whitelist: true, transform: true })` di `src/main.ts` membuang field asing; `UserEntity` & `select` Prisma mengecualikan kolom `password`. | Pastikan seluruh DTO baru wajib memakai decorator `class-validator`. |
| **API4: Unrestricted Resource Consumption** | 3-Layer Defense-in-Depth, 4 tier `ApiRateLimitGuard`, `REGISTER_RATE_LIMIT_PER_MINUTE`, `MediaUploadRateLimiter` (15/min/user), limit paginasi `Math.min(limit, 100)`, batas ukuran avatar 5 MB & 4096x4096px. | Aktif global untuk seluruh endpoint `/api/v1/*`. |
| **API5: Broken Function Level Authorization (BFLA)** | `PermissionsGuard` + Strict Portal Segregation (`isPlatformAdminOrStaff`), whitelist 17 izin custom role toko, proteksi `isSystem: true`; seluruh operasi `UserController` termasuk `POST /api/v1/users` memakai JWT guard dan permission global `user:create` atau `user:manage`. | Izin tenant hanya diperiksa pada requirement `isTenantSpecific`; requirement global tidak lagi menerima fallback dari `tenant_permissions`. Admin routes yang sensitif juga memakai `isGlobalOnly`. |
| **API6: Unrestricted Access to Sensitive Business Flows** | OTP cooldown 60s, batas 5 OTP/jam, Step-Up OTP untuk aksi sensitif, anti-enumeration di `forgotPassword()`. | `ENABLE_REGISTRATION_OTP` default `false` (seamless 1-click); aktifkan `true` di produksi jika diperlukan verifikasi email wajib. |
| **API7: Server-Side Request Forgery (SSRF)** | Validator `@IsSafeStorageUrl()` di `CreateProfileDto` & `UpdateProfileDto` membatasi origin URL avatar ke storage/CDN terpercaya dan menolak skema `javascript:`, `data:`, `file:`, serta path traversal `..`. | Mencegah injeksi URL internal/metadata cloud pada kolom gambar profil. |
| **API8: Security Misconfiguration** | Origin CORS whitelist eksplisit, cookie `__Host-`/`__Secure-` di produksi, `GlobalExceptionFilter` menyembunyikan `stack` trace di `NODE_ENV=production`, dan `OtpService` hanya mencatat OTP pada lingkungan non-production. | Konfigurasi secret JWT production divalidasi saat `AuthModule` diinisialisasi; konfigurasi tidak aman menyebabkan startup gagal. |
| **API9: Improper Inventory Management** | Prefix global tunggal `/api/v1`, dokumentasi kontrak API & error codes terpusat. | Legacy alias `POST /api/v1/users/:userId/media/avatar` tetap dilindungi guard & rate limiter yang sama dengan endpoint kanonik `POST /api/v1/media/upload/profile-avatar`. |
| **API10: Unsafe Consumption of APIs** | Mode `REGION_DATA_SOURCE=DATABASE` menghilangkan ketergantungan runtime pada API eksternal `wilayah.id`; upload media memvalidasi *magic bytes* di sisi server. | Pertahankan `REGION_DATA_SOURCE=DATABASE` di staging & produksi. |

> [!IMPORTANT] Verifikasi Pemisahan Permission
> 1. `PermissionsGuard` hanya membaca `tenant_permissions` saat `isTenantSpecific: true`; requirement global hanya mengevaluasi izin global.
> 2. Rute admin laporan, banner, voucher, dan manajemen user memakai `isGlobalOnly`, sehingga role Vendor tidak dapat memakai izin tenant yang namanya sama untuk mengakses data admin.
> 3. Rute `isTenantSpecific` fail-closed bila tidak ada `shopId` yang dapat ditentukan, kecuali klaim JWT menunjuk satu toko secara tidak ambigu.
> 4. **Kontrol yang telah ditutup dalam hardening autentikasi**:
>    - `POST /api/v1/users` mewajibkan `JwtAuthGuard`, `PermissionsGuard`, serta izin `user:create` atau `user:manage`.
>    - `AuthLifecycleListener` menangani `user.status_updated` dan `user.deleted`, mencabut seluruh sesi Redis dan trusted device, lalu memancarkan `auth.sessions_revoked`. User service menunggu listener selesai dan meneruskan kegagalan revokasi sebagai error.
>    - `JWT_SECRET`, `JWT_REFRESH_SECRET`, `OTP_SECRET_SALT`, dan `COOKIE_SECRET` wajib dikonfigurasi, tidak boleh memakai default development, dan masing-masing minimal 32 byte pada production; JWT access/refresh secret wajib berbeda. Konfigurasi invalid menghentikan startup.
>    - `OtpService` hanya mencetak OTP untuk lingkungan non-production.

## Referensi Terkait

- [Katalog Taksonomi Permission & Tata Kelola RBAC](./permission-catalog.md)
- [Privasi Data (UU PDP), Observability & Production Runbooks](./data-privacy-and-operations.md)
- [Referensi Error Codes](../30-api-reference/error-codes.md)
- [Panduan Mengamankan Endpoint](../50-guides/protecting-an-endpoint.md)
