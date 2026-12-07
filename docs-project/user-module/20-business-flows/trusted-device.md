---
title: Alur Perangkat Tepercaya (Trusted Device 30 Hari)
module: user-module
doc_type: explanation
status: stable
owner: "@team-identity"
last_reviewed: 2026-12-07
source_of_truth:
  - src/modules/auth/session/trusted-device.service.ts
  - src/modules/auth/session/auth-cookie.service.ts
  - src/modules/auth/auth.controller.ts
  - src/modules/auth/auth.service.ts
  - src/modules/auth/service/password-auth.service.ts
  - src/modules/auth/service/otp-auth.service.ts
  - src/modules/auth/service/register.service.ts
---

# Alur Perangkat Tepercaya (Trusted Device 30 Hari)

Dokumen ini menjelaskan mekanisme fitur *"Ingat Perangkat Ini Selama 30 Hari"* (`trustDevice: true`) di Larisin. Fitur ini memungkinkan akun berhak istimewa (*Privileged Users*: Vendor & Admin) melewati tantangan 2FA berulang pada perangkat pribadi yang telah diverifikasi, dengan penyimpanan hash SHA-256 di Redis, perbandingan konstan `timingSafeEqual`, masa berlaku *sliding* 30 hari, serta pusat kontrol pencabutan perangkat.

---

## 1. Konteks, Aktor & Prakondisi

- **Tujuan Bisnis**: Menyeimbangkan keamanan ketat (Adaptive 2FA untuk akun Merchant/Admin) dengan kenyamanan harian agar penjual yang rutin membuka Seller Center di laptop/HP pribadinya tidak terganggu meminta OTP di setiap sesi login.
- **Aktor Terlibat**:
  - **Pengguna Web (Storefront / Seller Center)**: Menerima kredensial perangkat pada cookie `HttpOnly` bernama `trusted_device` (`${deviceId}:${rawToken}`).
  - **Pengguna Mobile (`x-client-type: mobile`)**: Menerima `{ deviceId, rawToken, deviceName }` pada respons JSON dan mengirimkannya kembali lewat header `x-device-id` & `x-device-token` (atau field body `deviceId` & `trustedDeviceToken`).
  - **Sistem (`TrustedDeviceService`, `AuthCookieService`)**: Mengelola pendaftaran, verifikasi konstan, *sliding TTL*, daftar perangkat (*lazy cleanup*), dan pencabutan.
- **Prakondisi**:
  - Untuk mendaftarkan perangkat: klien mengirim `trustDevice: true` (dan opsional `deviceName`) pada salah satu endpoint berikut:
    - `POST /api/v1/auth/register`
    - `POST /api/v1/auth/login`
    - `POST /api/v1/auth/login-otp/verify` (alias `verify-login-otp`)
    - `POST /api/v1/auth/verify-otp` (mode registrasi OTP)
  - Untuk melihat atau mencabut perangkat: pengguna wajib terautentikasi (`JwtAuthGuard`).

---

## 2. Diagram Alur (Sequence Diagram)

```mermaid
sequenceDiagram
    autonumber
    actor Client as Klien (Web / Mobile)
    participant Ctrl as AuthController
    participant Auth as PasswordAuthService / OtpAuthService
    participant Dev as TrustedDeviceService
    participant Redis as Redis DB 0
    participant Cookie as AuthCookieService

    Note over Client,Cookie: Fase 1 — Pendaftaran Perangkat Tepercaya
    Client->>Ctrl: POST /api/v1/auth/login { email, password, trustDevice: true, deviceName? }
    Ctrl->>Auth: authenticate(dto, app, meta)
    Auth->>Dev: registerDevice(userId, { deviceId?, deviceName?, ipAddress, userAgent })
    Dev->>Dev: deviceId = meta.deviceId || randomUUID(); rawToken = randomBytes(32).toString("hex")
    Dev->>Dev: tokenHash = sha256(rawToken)
    Dev->>Redis: Pipeline: SET device:trusted:{userId}:{deviceId} (30d) + SADD device:user_devices:{userId} (30d)
    Dev-->>Auth: { deviceId, rawToken, deviceName }
    alt Klien Web
        Ctrl->>Cookie: Set-Cookie trusted_device="{deviceId}:{rawToken}" (HttpOnly, SameSite=Lax, Path=/, 30d)
        Ctrl-->>Client: 200 OK (Sesi aktif + cookie perangkat)
    else Klien Mobile
        Ctrl-->>Client: 200 OK { ..., trustedDevice: { deviceId, rawToken, deviceName } }
    end

    Note over Client,Cookie: Fase 2 — Verifikasi & Bypass 2FA (Hari ke-10)
    Client->>Ctrl: POST /api/v1/auth/login (Cookie trusted_device atau Header x-device-id & x-device-token)
    Ctrl->>Auth: authenticate(dto, app, meta)
    Auth->>Dev: verifyDevice(userId, deviceId, rawToken, currentIp)
    Dev->>Redis: GET device:trusted:{userId}:{deviceId}
    Dev->>Dev: Bandingkan sha256(rawToken) vs record.tokenHash via crypto.timingSafeEqual
    alt Cocok (Valid)
        Dev->>Redis: Perpanjang Sliding TTL 30 hari & update lastUsedAt + ipAddress
        Dev-->>Auth: TrustedDeviceRecord (Bypass 2FA!)
    else Tidak Cocok / Kedaluwarsa
        Dev-->>Auth: null (Lanjut tantangan 2FA OTP)
    end
```

---

## 3. Tahapan Eksekusi & Aturan Bisnis

### 3.1 Mekanisme Pengiriman Kredensial Perangkat (Web vs Mobile)

`AuthController` mengekstrak `deviceId` dan `trustedDeviceToken` melalui `extractClientMeta()` dengan urutan prioritas berikut:

1. Header HTTP: `x-device-id` dan `x-device-token` (standar Mobile App).
2. Body request: `deviceId` dan `trustedDeviceToken` (opsional pada `LoginDto`).
3. Cookie browser: `trusted_device` yang diparsing oleh `AuthCookieService.readTrustedDevice(req)` dari format `${deviceId}:${rawToken}`.

Atribut cookie `trusted_device` (`AuthCookieService.writeTrustedDevice`):

- Nama: `trusted_device` (tidak memakai prefix `__Host-` agar dapat dibaca lintas path dengan konsisten)
- Nilai: `${deviceId}:${rawToken}`
- Atribut: `httpOnly: true`, `sameSite: 'lax'`, `secure: isProd`, `path: '/'`, `maxAge: 2592000` (30 hari).

### 3.2 Pendaftaran Perangkat (`TrustedDeviceService.registerDevice`)

1. `deviceId`: memakai `metadata.deviceId` jika dikirim klien, atau membuat UUID v4 baru via `crypto.randomUUID()`.
2. `rawToken`: 32 byte acak kriptografis (`crypto.randomBytes(32).toString('hex')` → 64 karakter hex).
3. `tokenHash`: `createHash('sha256').update(rawToken).digest('hex')`. **Token mentah tidak pernah disimpan di Redis.**
4. `deviceName`: menggunakan `metadata.deviceName` jika diisi; jika kosong, otomatis diparsing dari `User-Agent` melalui `parseDeviceName()` (contoh: `"Google Chrome (Windows)"`, `"Apple Safari (macOS)"`, `"Aplikasi Larisin (Android)"`, `"Aplikasi Larisin (iOS)"`).
5. Penyimpanan atomik via Redis pipeline (TTL `TRUSTED_DEVICE_TTL_SECONDS = 30 * 24 * 60 * 60` = 2.592.000 detik):
   - `SET device:trusted:{userId}:{deviceId} <JSON record> EX 2592000`
   - `SADD device:user_devices:{userId} {deviceId}`
   - `EXPIRE device:user_devices:{userId} 2592000`

### 3.3 Verifikasi Kriptografis & Sliding Expiration (`verifyDevice`)

1. Mengambil `device:trusted:{userId}:{deviceId}` dari Redis.
2. Menghitung `computedHash = sha256(rawToken)` dan membandingkannya dengan `record.tokenHash` memakai `crypto.timingSafeEqual(computedBuf, storedBuf)` setelah memastikan panjang buffer identik.
3. Jika cocok:
   - Memperbarui `record.lastUsedAt = Date.now()` dan `record.ipAddress = currentIp` (jika tersedia).
   - Memperpanjang **Sliding TTL 30 hari** pada kedua key (`device:trusted:{userId}:{deviceId}` dan `device:user_devices:{userId}`) via pipeline.
   - Mengembalikan objek `TrustedDeviceRecord`.

### 3.4 Daftar Perangkat & Lazy Cleanup (`GET /api/v1/auth/trusted-devices`)

1. Mengambil seluruh anggota `SMEMBERS device:user_devices:{userId}`.
2. Melakukan iterasi untuk membaca `device:trusted:{userId}:{devId}` masing-masing perangkat.
3. **Lazy Cleanup**: Apabila key individu `device:trusted:{userId}:{devId}` sudah kedaluwarsa (TTL habis → `null`), service langsung menjalankan `SREM device:user_devices:{userId} {devId}` agar set Redis tidak menumpuk *stale device ID*.
4. Menandai `isCurrentDevice: true` jika `devId` cocok dengan `x-device-id` atau `deviceId` pada cookie `trusted_device`.
5. Mengurutkan daftar berdasarkan `lastUsedAt` terbaru (*descending*) dan hanya mengembalikan informasi publik (`TrustedDevicePublicInfo` — tanpa `tokenHash`).

### 3.5 Pencabutan Perangkat (Single & All)

- **Cabut 1 Perangkat (`DELETE /api/v1/auth/trusted-devices/:deviceId`)**:
  - Menjalankan pipeline `DEL device:trusted:{userId}:{deviceId}` dan `SREM device:user_devices:{userId} {deviceId}`.
  - Jika perangkat yang dicabut adalah perangkat saat ini, cookie `trusted_device` pada response ikut dihapus.
  - Mencatat audit `TRUSTED_DEVICE_REVOKED` dengan `details: { deviceId }`.
- **Cabut Semua Perangkat (`DELETE /api/v1/auth/trusted-devices`)**:
  - Membaca semua anggota `SMEMBERS device:user_devices:{userId}`, lalu menghapus setiap `device:trusted:{userId}:{devId}` serta set `device:user_devices:{userId}` dalam 1 pipeline.
  - Cookie `trusted_device` pada response ikut dihapus.
  - Mencatat audit `TRUSTED_DEVICE_REVOKED` dengan `details: { scope: 'ALL_DEVICES' }`.
- **Global Logout (`POST /api/v1/auth/logout` dengan `{ scope: 'all' }`)**:
  - Mencabut seluruh trusted device di Redis dan menghapus cookie `trusted_device`.
- **Perubahan/reset password dan lifecycle akun**: `changePassword`, `resetPassword`, `user.status_updated` (nonaktif), dan `user.deleted` mencabut trusted device di Redis; endpoint password juga menghapus cookie browser pada response.

---

## 4. Matriks Edge Cases, Kegagalan & Rollback

| Skenario / Edge Case | Perilaku Sistem | HTTP Status & `error.code` | Dampak / Rollback |
|---|---|---|---|
| Cookie `trusted_device` rusak / tidak mengandung separator `:` | `readTrustedDevice()` mengembalikan `null` | Lanjut login normal / tantangan 2FA | Tidak melempar error 500 |
| `rawToken` tidak cocok dengan `tokenHash` | `timingSafeEqual` mengembalikan `false` → `verifyDevice()` return `null` | Akun privileged tetap diminta 2FA OTP | Tidak ada kebocoran alasan kegagalan |
| Perangkat tidak dipakai > 30 hari | Key `device:trusted:{userId}:{deviceId}` kedaluwarsa otomatis di Redis | Bypass 2FA gagal; entri dibersihkan saat `listUserDevices()` | Lazy cleanup `SREM` menjaga kebersihan set Redis |
| Pengguna login lagi dengan `trustDevice: true` dari perangkat yang sudah tepercaya | `PasswordAuthService` memverifikasi perangkat lama dan memakai ulang kredensial tanpa membuat `deviceId` baru | `200 OK` | Mencegah duplikasi perangkat di halaman Pusat Keamanan |
| Mencabut `deviceId` yang sudah tidak ada | Operasi `DEL` dan `SREM` bersifat idempoten | `200 OK` | Tidak error; audit tetap dicatat |
| Gangguan koneksi Redis saat `verifyDevice()` | Menangkap error, mencatat log warning, mengembalikan `null` (*fail-closed* untuk bypass 2FA) | Akun privileged tetap diminta verifikasi OTP | Keamanan 2FA tetap terjaga walau Redis bermasalah |

> [!WARNING] Implementation Note: Pencabutan Perangkat Tidak Menghapus Cookie Browser Perangkat Lain dan Tidak Mencabut Sesi JWT Aktif
> `DELETE /api/v1/auth/trusted-devices/:deviceId` dan `DELETE /api/v1/auth/trusted-devices` menghapus kepercayaan perangkat di Redis sehingga login berikutnya wajib 2FA lagi, namun **tidak otomatis mencabut Refresh Token aktif** perangkat tersebut. Jika perangkat hilang atau dicuri, pengguna dianjurkan sekaligus mengganti kata sandi (`POST /auth/change-password`) atau melakukan `POST /auth/logout` untuk mencabut seluruh sesi Refresh Token.

---

## 5. Concurrency & Race Conditions

1. **Verifikasi Paralel dari Perangkat yang Sama**:
   - Dua request login paralel yang memanggil `verifyDevice()` sama-sama memperbarui `lastUsedAt` dan mereset TTL ke 30 hari secara idempoten.
2. **Pendaftaran Ulang dengan `deviceId` Sama**:
   - Jika klien mobile mengirim `deviceId` lama yang sama saat `registerDevice()`, `SET device:trusted:{userId}:{deviceId}` menimpa `tokenHash` lama dengan `tokenHash` baru secara atomik, dan `SADD` bersifat idempoten.

---

## 6. Observability, Audit & Domain Events

- **Security Audit Log (`SecurityAuditService`)**:
  - `TRUSTED_DEVICE_REGISTERED` (`SUCCESS`): Dicatat saat pendaftaran perangkat baru pada login password atau login OTP (`details: { deviceId, deviceName }`).
  - `TRUSTED_DEVICE_USED` (`SUCCESS`): Dicatat saat perangkat tepercaya berhasil melewati 2FA pada login password.
  - `TRUSTED_DEVICE_REVOKED` (`SUCCESS`): Dicatat saat mencabut 1 perangkat (`details: { deviceId }`) atau semua perangkat (`details: { scope: 'ALL_DEVICES' }`).
- **Log Aplikasi**:
  - `[TRUSTED_DEVICE] Registered device=...`, `[TRUSTED_DEVICE] Revoked device=...`, `[TRUSTED_DEVICE] Revoked all devices for user=...`.
- **Domain Events**:
  - Tidak ada domain event `EventEmitter2` yang dipancarkan oleh layanan perangkat tepercaya.

---

## 7. Referensi Silang

- Kontrak API Autentikasi: [API Reference — Auth](../30-api-reference/auth.md)
- Struktur Redis Keys: [Redis Keys](../10-data-model/redis-keys.md)
- Integrasi dengan Adaptive 2FA: [Login Password & OTP](./login-password-and-otp.md)
- Kontrol Keamanan Akun: [Security Controls](../40-security/security-controls.md)
