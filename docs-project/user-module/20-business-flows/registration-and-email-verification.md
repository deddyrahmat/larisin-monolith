---
title: Alur Bisnis Registrasi & Verifikasi Email OTP
module: user-module
doc_type: explanation
status: stable
owner: "@team-identity"
last_reviewed: 2026-12-07
source_of_truth:
  - src/modules/auth/service/register.service.ts
  - src/modules/auth/dto/register.dto.ts
  - src/modules/auth/dto/otp.dto.ts
  - src/modules/auth/session/auth-session.store.ts
  - src/modules/auth/auth.controller.ts
  - src/modules/notification/service/otp.service.ts
---

# Alur Bisnis Registrasi & Verifikasi Email OTP

Dokumen ini menjelaskan alur pendaftaran akun baru di Larisin secara menyeluruh: mulai dari proteksi anti-DoS berbasis IP, percabangan **Mode Seamless (default)** versus **Mode Verifikasi OTP**, penyimpanan sesi sementara di Redis, pendaftaran perangkat tepercaya (*Trusted Device*) saat verifikasi, hingga transaksi pembuatan akun di PostgreSQL dan pemancaran *domain events*.

---

## 1. Konteks, Aktor & Prakondisi

- **Tujuan Bisnis**: Memungkinkan pengunjung baru mendaftar sebagai `CUSTOMER` dengan gesekan sekecil mungkin (*1-Click Seamless Registration* sebagai standar default), sekaligus menyediakan opsi verifikasi kepemilikan email berbasis 6 digit OTP untuk memblokir spam bot ketika *feature flag* diaktifkan.
- **Aktor Terlibat**:
  - **Pengunjung Baru (Guest / Calon Customer)**: Mengirim formulir pendaftaran melalui B2C Storefront Web atau Aplikasi Mobile.
  - **Sistem (`RegisterService`, `OtpService`, `AuthSessionStore`, `TrustedDeviceService`)**: Memvalidasi input, menahan calon akun sementara di Redis (pada mode OTP), membuat entitas `User`, `Profile`, dan `UserRole` secara atomik, serta memancarkan *domain event*.
  - **Modul Pendengar (`NotificationModule`)**: `NotificationListener` **hanya** mendengarkan event `user.registered` untuk mengirim *Welcome Email* (`USER_WELCOME`). Event `user.created` yang ikut dipancarkan bersifat `[Orphan — Belum Ada Listener]` di codebase saat ini.
- **Prakondisi**:
  - Email belum terdaftar di tabel `users` (termasuk akun yang pernah *soft-deleted*, karena pengecekan memakai `prisma.user.findUnique({ where: { email } })` tanpa filter `deletedAt`).
  - Input mematuhi kontrak `RegisterDto`:
    - `email`: format email valid, maks 255 karakter, otomatis dinormalisasi (`normalizeEmail`: trim + lowercase).
    - `name`: string wajib, otomatis di-`trim()`, panjang 2–100 karakter.
    - `password`: 8–72 karakter dan maksimal 72 byte UTF-8, wajib mengandung huruf besar, huruf kecil, serta angka atau simbol.
    - `trustDevice`: boolean opsional untuk mempercayai perangkat selama 30 hari.
    - `deviceName`: label perangkat opsional, maksimal 100 karakter.
  - Konfigurasi environment:
    - `ENABLE_REGISTRATION_OTP`: default tidak aktif (`!== 'true'`, artinya **Mode Seamless**). Set `'true'` untuk mengaktifkan **Mode Verifikasi OTP**.
    - `REGISTER_RATE_LIMIT_PER_MINUTE`: default `5` permintaan per menit per IP (`AuthSessionStore.DEFAULT_MAX_REGISTER_PER_MINUTE`).

---

## 2. Diagram Alur (Sequence Diagram)

### 2.1 Mode Default: Seamless Registration (`ENABLE_REGISTRATION_OTP !== 'true'`)

```mermaid
sequenceDiagram
    autonumber
    actor User as Calon Customer
    participant Ctrl as AuthController
    participant Reg as RegisterService
    participant Store as AuthSessionStore (Redis)
    participant DB as PostgreSQL (Prisma)
    participant Audit as SecurityAuditService
    participant Event as EventEmitter2

    User->>Ctrl: POST /api/v1/auth/register { name, email, password }
    Ctrl->>Reg: register(registerDto, meta)
    Reg->>Store: checkRegisterRateLimit(ipAddress, maxRequests)
    alt Melebihi batas IP (default 5/menit)
        Store-->>Reg: allowed=false, remainingSeconds
        Reg-->>User: 429 RATE_LIMIT_EXCEEDED
    else Lolos Rate Limit
        Reg->>DB: user.findUnique({ where: { email: normalizedEmail } })
        alt Email sudah terdaftar
            Reg->>Audit: recordEvent(REGISTER_INITIATED, FAILED)
            Reg-->>User: 400 USER_ALREADY_EXISTS
        else Email tersedia
            Reg->>Reg: bcryptjs.hash(password, 10)
            Reg->>DB: $transaction: create User + Profile + UserRole(Customer)
            Reg->>Audit: recordEvent(REGISTER_VERIFIED, SUCCESS)
            Reg->>Event: emit("user.registered") & emit("user.created [Orphan]")
            Reg->>Reg: Build claims, issue session & optional trusted device
            Reg-->>Ctrl: { requiresOtp: false, autoLoggedIn: true, tokens, user, trustedDevice? }
            Ctrl->>User: Set 3 HttpOnly session cookies (+ trusted_device jika dipilih)
            Ctrl-->>User: 201 Created { requiresOtp: false, autoLoggedIn: true, user, trustedDevice? }
        end
    end
```

### 2.2 Mode Verifikasi OTP (`ENABLE_REGISTRATION_OTP === 'true'`)

```mermaid
sequenceDiagram
    autonumber
    actor User as Calon Customer
    participant Ctrl as AuthController
    participant Reg as RegisterService
    participant Otp as OtpService (Notification)
    participant Store as AuthSessionStore (Redis)
    participant Dev as TrustedDeviceService
    participant DB as PostgreSQL (Prisma)
    participant Event as EventEmitter2

    User->>Ctrl: POST /api/v1/auth/register { name, email, password }
    Ctrl->>Reg: register(registerDto, meta)
    Reg->>Store: checkRegisterRateLimit(ipAddress, 5/min)
    Reg->>DB: user.findUnique({ where: { email } })
    Reg->>Otp: sendOtp({ identifier: email, purpose: REGISTRATION, name })
    Note right of Otp: Cek lockout/cooldown/hourly limit dulu sebelum hash password
    Otp->>Store: SET otp:data:{email}:REGISTRATION (TTL 300s) + cooldown 60s
    Reg->>Reg: bcryptjs.hash(password, 10)
    Reg->>Store: SET otp:reg:{email} { name, email, passwordHash } (TTL 600s)
    Ctrl-->>User: 201 Created { requiresOtp: true, email, maskedEmail }

    opt Pengguna Meminta Kirim Ulang OTP
        User->>Ctrl: POST /api/v1/auth/resend-otp { email, channel? }
        Ctrl->>Reg: resendRegistrationOtp(dto)
        Reg->>Store: getPendingRegistration(email)
        Reg->>Otp: resendOtp({ identifier: email, purpose: REGISTRATION })
        Reg->>Store: refreshPendingRegistrationTtl(email) (EXPIRE 600s)
        Ctrl-->>User: 200 OK { email, maskedEmail }
    end

    User->>Ctrl: POST /api/v1/auth/verify-otp { email, otp, trustDevice?, deviceName? }
    Ctrl->>Reg: verifyRegistrationOtp(dto, meta)
    Reg->>Store: getPendingRegistration(email)
    Reg->>Otp: verifyOtp({ identifier: email, otp, purpose: REGISTRATION })
    Reg->>DB: $transaction: create User + Profile + UserRole(Customer)
    Reg->>Store: clearPendingRegistration(email) setelah transaksi sukses
    opt dto.trustDevice === true
        Reg->>Dev: registerDevice(user.id, meta)
        Note right of Ctrl: Web -> Set-Cookie trusted_device; Mobile -> JSON body
    end
    Reg->>Reg: Build claims & issue B2C session
    Reg->>Event: emit("user.registered") & emit("user.created [Orphan]")
    Ctrl->>User: Set 3 HttpOnly session cookies (+ trusted_device jika dipilih)
    Ctrl-->>User: 200 OK { autoLoggedIn: true, user, trustedDevice? }
```

---

## 3. Tahapan Eksekusi & Aturan Bisnis

### 3.1 Tahap 1: Inisiasi Registrasi (`POST /api/v1/auth/register` — HTTP `201 Created`)

1. **Proteksi Anti-DoS per IP (`checkRegisterRateLimit`)**:
   - Sistem membaca env `REGISTER_RATE_LIMIT_PER_MINUTE` (default `5`) dengan jendela waktu tetap `60 detik` pada key Redis `ratelimit:register:ip:{ip}`.
   - **Pengecualian Localhost**: Alamat IP kosong, `'unknown'`, `'127.0.0.1'`, dan `'::1'` dilewati (*bypass*) agar pengembangan lokal dan *automated testing* tidak terblokir.
   - Jika jumlah request melebihi batas, sistem melempar `429 Too Many Requests` dengan kode `RATE_LIMIT_EXCEEDED` dan `error.details.remainingSeconds`.
   - Jika Redis bermasalah, pengecekan bersifat *fail-open* (mengembalikan `allowed: true` dan mencatat log error) agar gangguan cache tidak melumpuhkan pendaftaran pengguna.
2. **Normalisasi Identitas**:
   - `email` dinormalisasi memakai `normalizeEmail()` (trim + lowercase) baik di `RegisterDto` maupun di `RegisterService`.
   - `name` di-`trim()`.
3. **Pengecekan Duplikasi Defensif**:
   - Memanggil `prisma.user.findUnique({ where: { email: normalizedEmail } })`.
   - Jika ditemukan (termasuk akun yang pernah *soft-deleted*), sistem mencatat audit `REGISTER_INITIATED` (`status: 'FAILED'`) dan menolak dengan `400 Bad Request` (`USER_ALREADY_EXISTS`).
4. **Percabangan Mode Registrasi**:
   - **Mode Seamless (Default, `ENABLE_REGISTRATION_OTP !== 'true'`)**:
     - Melakukan hashing kata sandi dengan `bcryptjs.hash(password, 10)`.
     - Menjalankan `createUserInTransaction()` untuk membuat `User` (`role: 'CUSTOMER'`), `Profile` kosong, dan `UserRole` untuk role global `Customer` (`type: 'GLOBAL'`, `tenantId: null`) dalam 1 transaksi Prisma (`$transaction`).
     - Mencatat audit `REGISTER_VERIFIED` (`SUCCESS`), memancarkan event `user.registered` dan `user.created`, membangun claims, lalu menerbitkan access/refresh token.
     - Controller menulis 3 cookie sesi `HttpOnly` untuk web (serta cookie trusted device bila dipilih), meredaksi token mentah dari JSON, dan mengembalikan `201 Created` dengan `data: { requiresOtp: false, autoLoggedIn: true, user, trustedDevice? }`. Mobile menerima token pada response body.
   - **Mode OTP (`ENABLE_REGISTRATION_OTP === 'true'`)**:
     - **Urutan Cerdas Anti-CPU-Waste**: `otpService.sendOtp()` dipanggil **lebih dulu** sebelum `bcryptjs.hash()`. Mengapa? Jika pengguna sedang terkena *cooldown* 60 detik, batas 5x/jam, atau *lockout* 15 menit, server langsung menolak tanpa membuang siklus CPU untuk komputasi bcrypt.
     - Setelah OTP terkirim (`otp:data:{email}:REGISTRATION`, TTL `300 detik`), password di-hash dan disimpan ke Redis `otp:reg:{email}` (`{ name, email, passwordHash }`, TTL `600 detik`). **Password mentah (*plaintext*) tidak pernah disimpan di Redis.**
     - Mencatat audit `REGISTER_INITIATED` (`SUCCESS`) dan mengembalikan `201 Created` dengan `data: { requiresOtp: true, email, maskedEmail }`.

### 3.2 Tahap 2: Kirim Ulang OTP (`POST /api/v1/auth/resend-otp` — HTTP `200 OK`)

1. Mendukung field `dto.email` atau alias `dto.identifier` (minimal salah satu wajib diisi).
2. Memeriksa keberadaan buffer `otp:reg:{email}`. Jika tidak ada atau kedaluwarsa, melempar `400 Bad Request` (`BAD_REQUEST`).
3. Memanggil `otpService.resendOtp({ identifier: email, purpose: REGISTRATION, channel: dto.channel })`. `OtpService` memvalidasi *lockout* (`otp:lockout:{email}`), *cooldown* 60 detik (`otp:cooldown:{email}`), dan batas 5x/jam (`otp:hourly:{email}`) **sebelum** menimpa `otp:data:{email}:REGISTRATION` (mencegah *Self-DoS* jika pengguna klik kirim ulang terlalu cepat).
4. **Sinkronisasi TTL**: Setelah OTP baru diterbitkan, `sessionStore.refreshPendingRegistrationTtl(email)` memperpanjang TTL `otp:reg:{email}` kembali ke `600 detik` agar data calon akun tidak kedaluwarsa lebih cepat daripada OTP baru.

### 3.3 Tahap 3: Verifikasi OTP & Aktivasi Akun (`POST /api/v1/auth/verify-otp` — HTTP `200 OK`)

1. Mengambil buffer pending dari `otp:reg:{email}`. Jika tidak ditemukan, melempar `400 Bad Request` (`OTP_EXPIRED_OR_NOT_FOUND`).
2. Memverifikasi 6 digit OTP melalui `otpService.verifyOtp({ identifier: email, otp, purpose: REGISTRATION })` dengan perbandingan konstan `crypto.timingSafeEqual` terhadap hash SHA-256 (`otp + OTP_SECRET_SALT`).
3. Menjalankan `createUserInTransaction(pending)`. Buffer pending baru dihapus setelah transaksi akun berhasil; jika transaksi gagal, data pending tetap tersedia sampai TTL untuk pemulihan.
4. **Registrasi Trusted Device Opsional**:
   - Jika klien mengirim `trustDevice: true`, sistem memanggil `trustedDeviceService.registerDevice(createdUser.id, { deviceId, deviceName, ipAddress, userAgent })`.
   - Pada **Klien Web** (`!isMobile`), `AuthController` menulis cookie `HttpOnly` `trusted_device` (`${deviceId}:${rawToken}`, TTL 30 hari) dan hanya mengembalikan `{ deviceId, deviceName }` di JSON (tanpa `rawToken`).
   - Pada **Klien Mobile** (`x-client-type: mobile` atau `body.clientType === 'mobile'`), `rawToken` dikembalikan di dalam JSON `data.trustedDevice` untuk disimpan di Secure Storage perangkat.
5. Mencatat audit `REGISTER_VERIFIED` (`SUCCESS`) dan memancarkan event `user.registered` (didengarkan `NotificationListener`) & `user.created` `[Orphan — Belum Ada Listener]`.
6. Membangun claims dan menerbitkan sesi untuk `b2c-storefront`. Respons web menulis 3 cookie `HttpOnly` dan meredaksi `accessToken`, `refreshToken`, serta `trustedDevice.rawToken`; klien mobile menerima pasangan token di body.

> [!NOTE] Auto-Login Sesudah Registrasi
> Mode default menerbitkan sesi pada `POST /api/v1/auth/register`; mode OTP menerbitkan sesi setelah `POST /api/v1/auth/verify-otp`. Browser web menggunakan cookie `HttpOnly`, sedangkan access/refresh token hanya dikembalikan untuk klien mobile.

### 3.4 Contoh Request & Response (Mode OTP)

```bash
# 1. Daftar akun baru
curl -X POST http://localhost:8010/api/v1/auth/register \
  -H "Content-Type: application/json" \
  -d '{
    "name": "Budi Santoso",
    "email": "budi.santoso@example.com",
    "password": "Password123!"
  }'
```

Response (`201 Created`, dibungkus oleh `ResponseInterceptor`):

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
    "timestamp": "2026-11-23T16:20:00.000Z",
    "path": "/api/v1/auth/register",
    "requestId": "req-abc123",
    "durationMs": 42
  }
}
```

---

## 4. Matriks Edge Cases, Kegagalan & Rollback

| Skenario / Edge Case | Perilaku Sistem | HTTP Status & `error.code` | Dampak / Rollback |
|---|---|---|---|
| Format email/nama/password melanggar `RegisterDto` | Ditolak oleh global `ValidationPipe` sebelum masuk `RegisterService` | `400 VALIDATION_ERROR` | Tidak ada penulisan Redis/DB |
| IP mengirim lebih dari `5` request registrasi/menit (non-localhost) | Ditolak oleh `checkRegisterRateLimit` dengan `details.remainingSeconds` | `429 RATE_LIMIT_EXCEEDED` | Counter Redis tetap berjalan hingga TTL 60s habis |
| Email sudah ada di tabel `users` (aktif maupun *soft-deleted*) | Ditolak sebelum mengirim OTP atau hashing; audit `REGISTER_INITIATED` (`FAILED`) dicatat | `400 USER_ALREADY_EXISTS` | Tidak ada perubahan DB |
| Pengguna meminta OTP terlalu cepat (< 60 detik) | Ditolak oleh `OtpService` sebelum `bcryptjs.hash` dijalankan | `400 OTP_COOLDOWN_ACTIVE` | State `otp:reg:{email}` dan `otp:data:*` lama tidak rusak |
| Batas 5 permintaan OTP/jam tercapai | Ditolak oleh `OtpService` dengan `details.remainingSeconds` | `400 OTP_HOURLY_LIMIT_EXCEEDED` | Tidak ada OTP baru dikirim |
| Salah memasukkan OTP (percobaan ke-1 sampai ke-4) | Counter `attempts` dinaikkan pada `otp:data:{email}:REGISTRATION` dengan mempertahankan sisa TTL | `400 OTP_INVALID_CODE` | `details.remainingAttempts` dikembalikan; buffer `otp:reg:{email}` tetap ada |
| Salah memasukkan OTP 5 kali | `otp:data:{email}:REGISTRATION` dihapus; `otp:lockout:{email}` diset 900 detik (15 menit) | `400 OTP_MAX_ATTEMPTS_EXCEEDED` | Percobaan berikutnya selama 15 menit menghasilkan `403 OTP_LOCKED` |
| Sesi `otp:reg:{email}` kedaluwarsa (> 10 menit) saat `verify-otp` | `getPendingRegistration()` mengembalikan `null` | `400 OTP_EXPIRED_OR_NOT_FOUND` | Pengguna harus mengulang `POST /auth/register` |
| `resend-otp` dipanggil tanpa sesi `otp:reg:{email}` aktif | Ditolak sebelum memanggil `OtpService` | `400 BAD_REQUEST` | Tidak ada pengiriman email |
| `role` global `Customer` belum ter-seed di DB saat `createUserInTransaction` | `User` dan `Profile` tetap dibuat; pembuatan `UserRole` dilewati karena `if (customerRole)` bernilai falsy | `201 Created` / `200 OK` | `AuthClaimsService` tetap fallback ke `primaryRole = 'CUSTOMER'` dari kolom `user.role`, namun pastikan seed RBAC telah dijalankan |
| Gangguan Redis saat `setPendingRegistration` | `AuthSessionStore` menangkap error dan hanya mencatat log error (tidak melempar exception) | `201 Created` lalu gagal saat `verify-otp` (`400 OTP_EXPIRED_OR_NOT_FOUND`) | Pengguna perlu mengulang registrasi setelah Redis pulih |

Pengiriman email OTP registrasi dilakukan langsung melalui `OtpService` → `NotificationService`, bukan melalui event `auth.otp_requested`. Buffer registrasi dibersihkan setelah transaksi pembuatan akun berhasil; kegagalan pembersihan dicatat dan buffer akan berakhir melalui TTL.

---

## 5. Concurrency & Race Conditions

1. **Pendaftaran Ganda Paralel dengan Email Sama (Double-Click / Concurrent Requests)**:
   - Dua request paralel bisa sama-sama lolos pengecekan `prisma.user.findUnique()` sebelum salah satunya selesai `INSERT`.
   - **Mitigasi**: Kolom `users.email` memiliki *unique constraint* di PostgreSQL. Request kedua yang mencoba commit di dalam `createUserInTransaction` akan memicu kode error Prisma `P2002`, yang ditangkap oleh `isPrismaUniqueConstraintError(err)` dan dikonversi secara bersih menjadi `400 Bad Request` (`USER_ALREADY_EXISTS`) alih-alih `500 Internal Server Error`.
2. **Verifikasi OTP Ganda Paralel**:
   - `OtpService.verifyOtp` mengonsumsi OTP menggunakan skrip Lua atomik. Hanya satu request paralel yang dapat memverifikasi OTP; request berikutnya ditolak sebagai OTP tidak valid/kedaluwarsa sebelum membuat akun.
3. **Resend OTP di Tengah Cooldown**:
   - `OtpService.resendOtp()` tidak menghapus `otp:data:*` sebelum pemeriksaan `cooldown` dan `hourly` selesai, sehingga klik ganda tombol "Kirim Ulang" tidak merusak OTP valid yang baru saja diterima pengguna.

---

## 6. Observability, Audit & Domain Events

- **Security Audit Log (`SecurityAuditService`, Ring Buffer Redis 50 item / TTL 30 hari)**:
  - `REGISTER_INITIATED` (`FAILED`): Saat email sudah terdaftar.
  - `REGISTER_INITIATED` (`SUCCESS`): Saat OTP registrasi berhasil dikirim (mode OTP).
  - `REGISTER_VERIFIED` (`SUCCESS`): Saat akun resmi dibuat di PostgreSQL (baik mode Seamless maupun setelah verifikasi OTP).
- **Domain Events (`EventEmitter2`, *fire-and-forget* dengan `try/catch`)**:
  - `user.registered` (didengarkan oleh `NotificationListener.handleUserRegistered` untuk *Welcome Email*) dan `user.created` `[Orphan — Belum Ada Listener]` (dipancarkan bersamaan sebagai hook domain kompatibilitas masa depan).
  - Payload:

    ```json
    {
      "userId": "uuid-user",
      "email": "budi.santoso@example.com",
      "name": "Budi Santoso",
      "firstName": "Budi",
      "role": "CUSTOMER",
      "timestamp": "2026-11-23T16:20:00.000Z"
    }
    ```

- **Sinyal Monitoring Produksi**:
  - Lonjakan `429 RATE_LIMIT_EXCEEDED` pada `/api/v1/auth/register` menandakan potensi *credential stuffing* atau serangan bot pendaftaran.
  - Log `[DEV/PREVIEW OTP]` dari `OtpService` (hanya untuk tracing dev; `devOtp` bernilai `undefined` saat `NODE_ENV === 'production'`).
  - Log error `Failed to emit user registration events` atau kegagalan koneksi Redis pada `AuthSessionStore`.

---

## 7. Referensi Silang

- Kontrak API Autentikasi: [API Reference — Auth](../30-api-reference/auth.md)
- Katalog Error Codes: [Error Codes](../30-api-reference/error-codes.md)
- Struktur Redis Keys & TTL: [Redis Keys](../10-data-model/redis-keys.md)
- Alur Login Berikutnya: [Login Password & OTP](./login-password-and-otp.md)
- Manajemen Perangkat Tepercaya: [Trusted Device](./trusted-device.md)
- Keputusan Delegasi OTP: [ADR-0005 OTP Delivery Delegated to Notification](../90-decisions/ADR-0005-otp-delivery-delegated-to-notification.md)
