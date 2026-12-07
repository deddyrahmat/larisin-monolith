---
title: Kamus Data Cache & Struktur Key Redis
module: user-module
doc_type: reference
status: stable
owner: "@team-identity"
last_reviewed: 2026-12-07
source_of_truth:
  - src/modules/auth/session/auth-session.store.ts
  - src/modules/auth/auth.service.ts
  - src/modules/auth/session/trusted-device.service.ts
  - src/modules/auth/session/security-audit.service.ts
  - src/modules/notification/service/otp.service.ts
  - src/core/security/api-rate-limit.guard.ts
  - src/core/infrastructure/file-gateway/media-upload-rate-limiter.service.ts
---

# Kamus Data Cache & Struktur Key Redis

Dokumen ini mendokumentasikan seluruh pola key Redis aktif, tipe data, Time-To-Live (TTL), pemilik service, contoh payload JSON, kebijakan memori (*eviction*), perilaku saat Redis mengalami gangguan, serta perintah `redis-cli` untuk debugging pada **User & Auth Module** (Redis DB 0).

---

## 1. Ringkasan Ruang Nama Aktif (Active Key Namespaces)

Seluruh key disimpan pada **Redis DB 0** dengan pemisah titik dua (`:`) dan email/identifier dinormalisasi (`toLowerCase().trim()`):

### A. Sesi Autentikasi, RTR & Brute-Force (`AuthSessionStore`)

| Pola Key | Tipe Data | TTL Bawaan | Owner Service | Kegunaan |
|---|:---:|:---:|---|---|
| `auth:session:{userId}:{jti}` | `STRING` (JSON `AuthSessionMetadata`) | 30 hari | `AuthSessionStore` | Whitelist metadata sesi aktif per `jti`, termasuk `app`, `clientType`, `createdAt`, IP, dan User-Agent |
| `auth:user_sessions:{userId}` | `SET` | 30 hari | `AuthSessionStore` | Kumpulan `jti` aktif milik user (dipakai untuk `revokeAllUserSessions`) |
| `auth:user_app_sessions:{userId}:{app}` | `SET` | 30 hari | `AuthSessionStore` | Indeks JTI aktif per aplikasi untuk pencabutan sesi B2C web lintas aplikasi saat Vendor logout |
| `auth:session:rotated:{userId}:{oldJti}` | `STRING` (`newJti`) | 30 detik | `AuthSessionStore` | **Multi-Tab Concurrency Grace Window**; mencegah false-positive reuse detection saat 2 tab refresh bersamaan |
| `auth:session:prev:{userId}:{newJti}` | `STRING` (`oldJti`) | 30 detik | `AuthSessionStore` | Pemetaan sesi hasil rotasi ke pendahulunya agar revokasi membersihkan grace mapping |
| `auth:user_rotated:{userId}` | `SET` | 35 detik | `AuthSessionStore` | Indeks JTI lama yang masih berada pada grace window untuk dibersihkan saat pencabutan global |
| `auth:revoked_before:{userId}` | `STRING` (epoch seconds) | 30 hari | `AuthSessionStore` | Cutoff global untuk menolak access token legacy yang tidak memiliki `sid` |
| `auth:session:group:{userId}:{jti}` | `STRING` (`groupId`) | 30 hari | `AuthSessionStore` | Referensi JTI ke grup sesi B2C↔B2B Vendor; diwariskan saat refresh rotation |
| `auth:session_group:{userId}:{groupId}` | `SET` | 30 hari | `AuthSessionStore` | JTI seluruh sesi dan generasi rotasi yang terhubung di satu browser |
| `auth:user_groups:{userId}` | `SET` | 30 hari | `AuthSessionStore` | Indeks grup aktif agar logout global menghapus semua membership dan referensi |
| `auth:attempts:{email}` | `STRING` (Counter) | 900 detik (15m) | `AuthSessionStore` | Penghitung kegagalan login password (maks 5x) |
| `auth:lockout:{email}` | `STRING` (`"1"`) | 900 detik (15m) | `AuthSessionStore` | Kunci sementara akun setelah 5x salah password (`403 ACCOUNT_LOCKED_OUT`) |
| `preAuth:{email}` | `STRING` (JSON) | 300 detik (5m) | `AuthSessionStore` | Sesi perantara setelah verifikasi password akun privileged sebelum OTP 2FA |
| `otp:reg:{email}` | `STRING` (JSON) | 600 detik (10m) | `AuthSessionStore` | Staging buffer pendaftaran saat `ENABLE_REGISTRATION_OTP=true` |

> **Catatan Legacy**: Key `refresh:{userId}` sudah **usang (*deprecated*)** dan tidak pernah lagi ditulis oleh kode baru; hanya dibersihkan secara defensif saat `revokeAllUserSessions()` dijalankan.
>
> **Kompatibilitas Sesi Legacy**: Lua rotation script tetap membaca nilai lama `"1"` sebagai sesi aktif dan menulis metadata JSON ketika sesi tersebut dirotasi.

### B. OTP, Password Reset & SSO (`OtpService` & `AuthService`)

| Pola Key | Tipe Data | TTL Bawaan | Owner Service | Kegunaan |
|---|:---:|:---:|---|---|
| `otp:data:{identifier}:{purpose}` | `STRING` (JSON) | 300 detik (5m) | `OtpService` | Hash SHA-256 + salt kode OTP untuk **semua tujuan** `OtpPurpose` (`REGISTRATION`, `PASSWORD_RESET`, `LOGIN_2FA`, `PHONE_CHANGE`, `WITHDRAWAL`, `CRITICAL_OPERATION`) |
| `otp:cooldown:{identifier}` | `STRING` | 60 detik | `OtpService` | Jeda minimal antar-permintaan kirim ulang OTP |
| `otp:hourly:{identifier}` | `STRING` (Counter) | 3600 detik (1 jam) | `OtpService` | Batas maksimal 5 kali kirim OTP per jam per identifier |
| `otp:lockout:{identifier}` | `STRING` | 900 detik (15m) | `OtpService` | Kunci verifikasi OTP setelah 5x salah memasukkan kode (`403 OTP_LOCKED`) |
| `password_reset:user:{userId}` | `STRING` (`tokenHash`) | 600 detik (10m) | `AuthService` | Memastikan hanya 1 sesi reset password yang aktif (*One-Active-Session Policy*) |
| `password_reset:verified:{tokenHash}` | `STRING` (JSON) | 600 detik (10m) | `AuthService` | Tiket hasil verifikasi OTP untuk mengeksekusi `POST /auth/reset-password` |
| `sso:{ticket}` | `STRING` (JSON) | 60 detik | `AuthService` | Tiket handoff sekali pakai (32-byte `base64url`; payload dapat mengikat sesi sumber dan session group; dikonsumsi dengan Lua GET+DEL atomik) |

> **Penting**: Jangan mencari key bernama `otp:reset:*` atau `critical_otp:*` di Redis — keduanya **tidak ada**. Baik alur Password Recovery maupun Step-Up OTP sama-sama menyimpan OTP di `otp:data:{identifier}:{purpose}`. Untuk detail lengkap key OTP, idempotensi notifikasi, dan kanal Redis Pub/Sub milik `NotificationModule`, lihat [Kunci Redis & Pub/Sub Notification Module](../../notification-module/10-data-model/redis-keys-and-pubsub.md).

### C. Trusted Device, Security Audit & Rate Limiting

| Pola Key | Tipe Data | TTL Bawaan | Owner Service | Kegunaan |
|---|:---:|:---:|---|---|
| `device:trusted:{userId}:{deviceId}` | `STRING` (JSON) | 30 hari (Sliding) | `TrustedDeviceService` | Metadata & SHA-256 hash token perangkat tepercaya (*Remember Me 30 Hari*) |
| `device:user_devices:{userId}` | `SET` | 30 hari | `TrustedDeviceService` | Himpunan `deviceId` terdaftar milik user (dibersihkan secara lazy saat list) |
| `audit:user:{userId}` | `LIST` | 30 hari | `SecurityAuditService` | Ring buffer 50 aktivitas keamanan terbaru per user ID (`LPUSH` + `LTRIM 0 49`) |
| `audit:auth:{email}` | `LIST` | 30 hari | `SecurityAuditService` | Ring buffer 50 aktivitas autentikasi terbaru per email (fallback lookup) |
| `ratelimit:register:ip:{ip}` | `STRING` (Counter) | 60 detik | `AuthSessionStore` | Rate limit registrasi per IP (`REGISTER_RATE_LIMIT_PER_MINUTE`, default 5/min, skip localhost) |
| `ratelimit:api:{tier}:ip:{ip}` | `STRING` (Counter) | 60 detik | `ApiRateLimitGuard` | Rate limit global per tier & IP (`auth_sensitive`, `transactional_write`, `mutation`, `public_read`) |
| `ratelimit:api:{tier}:u:{userId}:{ip}` | `STRING` (Counter) | 60 detik | `ApiRateLimitGuard` | Rate limit global untuk request terautentikasi per tier, user ID, dan IP |
| `ratelimit:media-upload:{userId}` | `STRING` (Counter) | 60 detik | `MediaUploadRateLimiter` | Rate limit upload media/avatar (15 upload/menit/user) |

---

## 2. Struktur Payload JSON Terverifikasi

### A. Data Kode OTP (`otp:data:{identifier}:{purpose}`)

```json
{
  "otpHash": "c5f11e9a263a2d26d03cf398c8c5123908db618e7d23a7e91d5757978ce25852",
  "attempts": 0,
  "purpose": "REGISTRATION",
  "createdAt": 1793102400000
}
```

### A1. Metadata Sesi Auth (`auth:session:{userId}:{jti}`)

```json
{
  "app": "b2c-storefront",
  "clientType": "web",
  "createdAt": 1796630400000,
  "ipAddress": "180.252.10.15",
  "userAgent": "Mozilla/5.0 ..."
}
```

### B. Staging Registrasi (`otp:reg:{email}`)

```json
{
  "name": "Budi Santoso",
  "email": "budi.santoso@example.com",
  "passwordHash": "$2b$10$abcdefghijklmnopqrstuvwxyz1234567890"
}
```

### C. Sesi Pre-Auth 2FA (`preAuth:{email}`)

```json
{
  "userId": "cma1b2c3d4e5f6g7h8i9",
  "passwordVerified": true
}
```

### D. Tiket SSO Handoff (`sso:{ticket}`)

```json
{
  "userId": "cma1b2c3d4e5f6g7h8i9",
  "target": "seller-center",
  "sourceSessionJti": "active-b2c-refresh-jti",
  "sessionGroupId": "opaque-random-group-id"
}
```

### E. Tiket Reset Password Terverifikasi (`password_reset:verified:{tokenHash}`)

```json
{
  "userId": "cma1b2c3d4e5f6g7h8i9",
  "email": "budi.santoso@example.com",
  "verifiedAt": 1793102700000
}
```

### F. Perangkat Tepercaya (`device:trusted:{userId}:{deviceId}`)

```json
{
  "deviceId": "f47ac10b-58cc-4372-a567-0e02b2c3d479",
  "tokenHash": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  "deviceName": "Google Chrome (Windows)",
  "ipAddress": "180.252.10.15",
  "userAgent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)...",
  "trustedAt": 1793102400000,
  "lastUsedAt": 1793109600000
}
```

### G. Item Audit Keamanan (`audit:user:{userId}` & `audit:auth:{email}`)

```json
{
  "userId": "cma1b2c3d4e5f6g7h8i9",
  "email": "budi.santoso@example.com",
  "action": "LOGIN_PASSWORD_SUCCESS",
  "status": "SUCCESS",
  "ipAddress": "180.252.10.15",
  "userAgent": "Mozilla/5.0 ...",
  "details": { "clientApp": "b2c-storefront" },
  "timestamp": "2026-11-23T13:05:00.000Z"
}
```

---

## 3. Kebijakan Memori (Eviction) & Perilaku Outage

### A. Rekomendasi `maxmemory-policy`

- **WAJIB** menggunakan `noeviction` atau `volatile-ttl` pada instance Redis produksi yang menyimpan sesi Auth, lockout, dan OTP.
- **DILARANG** menggunakan `allkeys-lru` atau `allkeys-random`, karena eviction paksa terhadap `auth:session:*` akan me-logout pengguna aktif secara acak, dan eviction terhadap `auth:lockout:*` / `otp:lockout:*` akan melemahkan proteksi brute-force.

### B. Perilaku Saat Redis Tidak Tersedia (Outage Matrix)

| Operasi | Mode Fallback di Kode | Dampak ke Pengguna |
|---|---|---|
| `validateAndRotateRefreshToken` | **Fail-Closed** (return `false` → `401`) | Refresh token ditolak sampai Redis pulih |
| `ApiRateLimitGuard` & `MediaUploadRateLimiter` | **Fallback Bounded FIFO In-Memory Map** | Rate limit tetap berjalan secara per-instance di memori |
| `TrustedDeviceService.verifyDevice` | **Fail-Closed** (return `null`) | Perangkat dianggap belum tepercaya → jatuh ke tantangan 2FA |
| `AuthSessionStore.isAccessSessionValid` | **Fail-Closed** (return `false`) | Access token ditolak dengan `401` sampai Redis pulih |
| `AuthSessionStore.hasActiveSession` | **Fail-Closed** (return `false`) | Sesi dianggap tidak aktif |
| `AuthSessionStore.getLockoutTtl` / `checkRegisterRateLimit` | **Fail-Open** dengan `logger.warn/error` | Registrasi/cek lockout tetap berjalan agar login tidak mati total |
| `SecurityAuditService.recordEvent` | **Best-Effort** (tetap tulis ke stdout logger) | Audit Redis gagal sementara, tetapi tetap terekam di application log |

---

## 4. Perintah Debugging `redis-cli` untuk Developer & On-Call

Gunakan `SCAN` (bukan `KEYS *`) di environment staging/production agar tidak memblokir single-thread Redis:

```bash
# 1. Cek seluruh sesi Refresh Token aktif milik satu user
redis-cli SMEMBERS "auth:user_sessions:<userId>"

# Indeks sesi aktif per aplikasi (berguna saat investigasi Vendor Single Logout)
redis-cli SMEMBERS "auth:user_app_sessions:<userId>:b2c-storefront"

# Cutoff revokasi global untuk access token legacy
redis-cli GET "auth:revoked_before:<userId>"

# 2. Cek apakah email sedang terkena brute-force lockout & sisa waktunya (detik)
redis-cli TTL "auth:lockout:budi@example.com"
redis-cli TTL "otp:lockout:budi@example.com"

# 3. Lihat 5 riwayat audit keamanan terakhir milik user
redis-cli LRANGE "audit:user:<userId>" 0 4

# 4. Lihat daftar perangkat tepercaya milik user
redis-cli SMEMBERS "device:user_devices:<userId>"

# 5. Cari key rate limit secara aman tanpa memblokir Redis
redis-cli --scan --pattern "ratelimit:api:auth_sensitive:*" | head -n 20
```
