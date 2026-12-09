---
title: Alur Pemulihan Kata Sandi (Password Recovery)
module: user-module
doc_type: explanation
status: stable
owner: "@team-identity"
last_reviewed: 2026-12-09
source_of_truth:
  - src/modules/auth/auth.service.ts
  - src/modules/auth/service/password-management.service.ts
  - src/modules/auth/utils/password-policy.util.ts
  - src/modules/auth/auth.controller.ts
  - src/modules/auth/dto/password.dto.ts
  - src/modules/notification/service/otp.service.ts
---

# Alur Pemulihan Kata Sandi (Password Recovery)

Dokumen ini menjelaskan alur pemulihan kata sandi (*Forgot Password → Verify OTP → Reset Password*) di Larisin menggunakan **OTP 6-digit via `OtpService`** (`otp:data:{email}:PASSWORD_RESET`), pertukaran **One-Time Cryptographic Reset Token** dengan kebijakan **One-Active-Session Policy**, serta pencabutan seluruh sesi aktif setelah kata sandi baru tersimpan.

---

## 1. Konteks, Aktor & Prakondisi

- **Tujuan Bisnis**: Memungkinkan pengguna yang lupa kata sandi memulihkan akses akun secara mandiri dan aman tanpa membocorkan informasi sensitif, sambil memastikan semua perangkat lama langsung keluar (*forced logout*) begitu kata sandi berhasil diganti.
- **Aktor Terlibat**:
  - **Pengguna Terkunci / Lupa Kata Sandi (Guest / Unauthenticated)**: Mengakses 5 endpoint publik pemulihan kata sandi.
  - **Sistem (`AuthService`, `OtpService`, `NotificationService`, `TokenService`)**: Mengelola pembatasan frekuensi OTP, menerbitkan reset token CSPRNG 32-byte (disimpan sebagai hash SHA-256 + salt di Redis), dan memutakhirkan hash bcrypt di PostgreSQL.
- **Prakondisi**:
  - Akun terdaftar, aktif (`isActive === true`), dan tidak dihapus (`deletedAt === null`).
  - Email pengguna tidak sedang terkena *OTP Lockout* (`otp:lockout:{email}`), *OTP Cooldown* 60 detik (`otp:cooldown:{email}`), atau batas 5 permintaan/jam (`otp:hourly:{email}`).
  - Kata sandi baru wajib memenuhi kriteria kompleksitas: 8–72 karakter, maksimal 72 byte UTF-8, mengandung huruf besar (`A-Z`), huruf kecil (`a-z`), serta angka atau simbol (`\d` atau `\W`).

### Daftar 5 Endpoint Pemulihan Kata Sandi

| No | Method & Path | Alias | Fungsi |
|---|---|---|---|
| 1 | `POST /api/v1/auth/forgot-password` | — | Meminta 6 digit OTP reset kata sandi |
| 2 | `POST /api/v1/auth/reset-password/verify-otp` | `POST /api/v1/auth/forgot-password/verify-otp` | Menukar 6 digit OTP dengan `resetToken` sekali pakai |
| 3 | `POST /api/v1/auth/reset-password/resend-otp` | `POST /api/v1/auth/forgot-password/resend-otp` | Mengirim ulang 6 digit OTP reset kata sandi |
| 4 | `POST /api/v1/auth/reset-password/verify` | — | Validasi awal `resetToken` melalui request body sebelum form ditampilkan |
| 5 | `POST /api/v1/auth/reset-password` | — | Menyimpan kata sandi baru (`{ token, password, email? }`) dan mencabut seluruh sesi |

---

## 2. Diagram Alur (Sequence Diagram)

```mermaid
sequenceDiagram
    autonumber
    actor User as Pengguna
    participant Ctrl as AuthController
    participant Auth as AuthService
    participant Otp as OtpService (Notification)
    participant Redis as Redis DB 0
    participant DB as PostgreSQL (Prisma)
    participant Tok as TokenService

    User->>Ctrl: POST /api/v1/auth/forgot-password { email, channel? }
    Ctrl->>Auth: forgotPassword(dto, ip, userAgent)
    Auth->>Redis: Cek otp:lockout, otp:cooldown (60s), otp:hourly (5/jam)
    Auth->>DB: user.findUnique({ where: { email: normalizedEmail } })
    alt User Tidak Ada / Nonaktif / Soft-Deleted
        Auth->>Redis: SET otp:cooldown:{email} "1" (TTL 60s)
        Auth-->>User: 200 OK { email, requiresOtp: true } (Pesan generik)
    else User Aktif
        Auth->>Otp: sendOtp({ identifier: email, purpose: PASSWORD_RESET, name })
        Otp->>Redis: SET otp:data:{email}:PASSWORD_RESET (TTL 300s) + cooldown + hourly
        Note right of Otp: Dispatch email langsung via NotificationService (bukan EventEmitter)
        Auth-->>User: 200 OK { email, requiresOtp: true }
    end

    opt Kirim Ulang OTP
        User->>Ctrl: POST /api/v1/auth/reset-password/resend-otp { email, channel? }
        Ctrl->>Auth: resendResetPasswordOtp(dto)
        Auth->>Otp: resendOtp({ identifier: email, purpose: PASSWORD_RESET })
        Ctrl-->>User: 200 OK { email }
    end

    User->>Ctrl: POST /api/v1/auth/reset-password/verify-otp { email, otp }
    Ctrl->>Auth: verifyResetPasswordOtp(dto)
    Auth->>Otp: verifyOtp({ identifier: email, otp, purpose: PASSWORD_RESET })
    Auth->>Redis: One-Active-Session: hapus password_reset:verified:{oldHash} jika ada
    Auth->>Auth: rawToken = randomBytes(32).toString("hex"); tokenHash = sha256(rawToken + salt)
    Auth->>Redis: SET password_reset:verified:{tokenHash} (TTL 600s) & SET password_reset:user:{userId} (TTL 600s)
    Ctrl-->>User: 200 OK { resetToken: rawToken, email: maskedEmail }

    opt Validasi Halaman Form Reset di Frontend
        User->>Ctrl: POST /api/v1/auth/reset-password/verify { token: rawToken }
        Ctrl->>Auth: verifyResetToken(dto.token)
        Auth->>Redis: GET password_reset:verified:{tokenHash}
        Ctrl-->>User: 200 OK { valid: true, email: maskedEmail }
    end

    User->>Ctrl: POST /api/v1/auth/reset-password { token, password, email? }
    Ctrl->>Auth: resetPassword(dto, ip, userAgent)
    Auth->>Redis: GET password_reset:verified:{tokenHash}
    Auth->>Auth: Validasi kompleksitas password & kecocokan opsional dto.email
    Auth->>Redis: DEL password_reset:verified:{tokenHash} (hanya deletedCount=1 berlanjut)
    Auth->>DB: UPDATE users SET password = bcrypt(password, 10)
    Auth->>Redis: DEL password_reset:user:{userId} & revokeAllSessions(user.id)
    Auth->>Auth: Revoke trusted devices & emit auth.sessions_revoked
    Ctrl-->>User: 200 OK { message: "Kata sandi berhasil diperbarui..." }
```

---

## 3. Tahapan Eksekusi & Aturan Bisnis

### 3.1 Permintaan OTP (`POST /api/v1/auth/forgot-password`)

1. Normalisasi `dto.email` via `normalizeEmail()`.
2. Pemeriksaan rate limit & lockout secara berurutan di Redis:
   - `otp:lockout:{email}` → jika aktif, lempar `403 OTP_LOCKED`.
   - `otp:cooldown:{email}` (60 detik) → jika aktif, lempar `400 OTP_COOLDOWN_ACTIVE`.
   - `otp:hourly:{email}` (maks 5x/jam) → jika `>= 5`, lempar `400 OTP_HOURLY_LIMIT_EXCEEDED`.
3. Mencari user di PostgreSQL (`user.findUnique`).
   - Jika user tidak ada, nonaktif, atau *soft-deleted*, sistem tetap memasang `otp:cooldown:{email}` selama 60 detik dan mengembalikan `200 OK` `{ email, requiresOtp: true }` tanpa mengirim email.
   - Jika user aktif, memanggil `otpService.sendOtp({ identifier: normalizedEmail, purpose: OtpPurpose.PASSWORD_RESET, name: user.name, channel: dto.channel })`. `OtpService` menyimpan hash OTP di `otp:data:{email}:PASSWORD_RESET` (TTL **300 detik / 5 menit**) dan langsung mengirim email melalui `NotificationService.createAndDispatch()`.
   - Mencatat audit `PASSWORD_RESET_REQUESTED` (`SUCCESS`).

Permintaan untuk email terdaftar maupun tidak terdaftar menggunakan pesan generik yang sama. Kedua endpoint menerapkan cooldown 60 detik dan menaikkan counter hourly secara simetris; email yang tidak dikenal tidak menerima email, tetapi respons publik tidak mengungkap status akun. Verifikasi OTP untuk email tidak dikenal juga menghasilkan `OTP_EXPIRED_OR_NOT_FOUND`, bukan `USER_NOT_FOUND`.

### 3.2 Verifikasi OTP & One-Active-Session Policy (`POST /api/v1/auth/reset-password/verify-otp`)

1. Memeriksa user aktif di PostgreSQL. Jika tidak ditemukan/nonaktif, mengembalikan `400 OTP_EXPIRED_OR_NOT_FOUND` agar keberadaan akun tidak dapat dienumerasi.
2. Memverifikasi OTP 6-digit melalui `otpService.verifyOtp({ identifier, otp, purpose: PASSWORD_RESET })`.
3. **One-Active-Session Policy**: Membaca `password_reset:user:{userId}`. Jika sebelumnya pengguna sudah pernah memverifikasi OTP dan memiliki `oldHash` aktif, key `password_reset:verified:{oldHash}` langsung dihapus agar hanya 1 tiket reset yang sah pada satu waktu.
4. Membuat `rawToken = randomBytes(32).toString('hex')` (64 karakter hex), lalu menghitung `tokenHash = sha256(rawToken + OTP_SECRET_SALT)`.
5. Menyimpan dua key di Redis dengan TTL **600 detik (10 menit)**:
   - `password_reset:verified:{tokenHash}` → `{ userId, email, verifiedAt }`
   - `password_reset:user:{userId}` → `tokenHash`
6. Mengembalikan `200 OK` dengan `data: { resetToken: rawToken, email: maskedEmail }` (format masking: `bu***o@example.com`).

### 3.3 Pra-Validasi Token (`POST /api/v1/auth/reset-password/verify`)

Dipakai oleh halaman frontend ketika pengguna masuk ke layar "Buat Kata Sandi Baru" agar UI bisa langsung menampilkan pesan kedaluwarsa sebelum pengguna mengetik kata sandi. Token dikirim di JSON body, bukan query string, untuk mencegah kebocoran ke URL, access log, atau telemetry URL:

- Menghitung `tokenHash = sha256(token.trim() + OTP_SECRET_SALT)` dan mengecek keberadaan `password_reset:verified:{tokenHash}` (tanpa menghapusnya).
- Mengembalikan `{ valid: true, email: maskedEmail }` atau melempar `400 BAD_REQUEST`.

### 3.4 Eksekusi Reset Kata Sandi (`POST /api/v1/auth/reset-password`)

Perhatikan nama field pada `ResetPasswordDto` (`src/modules/auth/dto/password.dto.ts`):

```json
{
  "token": "a1b2c3...64-char-hex-resetToken",
  "password": "NewPassword123!",
  "email": "budi.santoso@example.com"
}
```

> [!IMPORTANT] Nama Field adalah `password`, BUKAN `newPassword`
> Pada endpoint `POST /api/v1/auth/reset-password`, DTO menggunakan field **`password`** (wajib), **`token`** (wajib), dan **`email`** (opsional — jika dikirim, harus cocok dengan email pada sesi reset). Berbeda dengan `POST /api/v1/auth/change-password` yang memakai `newPassword`.

Langkah eksekusi:

1. Validasi kompleksitas `dto.password` (8–72 karakter, maksimal 72 byte UTF-8, huruf besar, huruf kecil, angka/simbol).
2. Lookup `password_reset:verified:{tokenHash}` di Redis. Jika tidak ada → `400 BAD_REQUEST`.
3. Jika `dto.email` disertakan dan tidak sama dengan `payload.email` → `400 BAD_REQUEST`.
4. Membaca reset token, memvalidasi user aktif, lalu menjalankan `DEL password_reset:verified:{tokenHash}`. Hanya request dengan `deletedCount === 1` yang boleh melanjutkan; request paralel yang kalah ditolak.
5. Hash kata sandi baru dengan `bcryptjs.hash(dto.password, 10)` dan perbarui `users.password` di PostgreSQL.
6. **Pencabutan Sesi Menyeluruh**:
   - `DEL password_reset:user:{userId}`
   - `sessionStore.clearPreAuth(payload.email)`
   - `tokenService.revokeAllSessions(user.id)` dan `trustedDeviceService.revokeAllDevices(user.id)`.
   - Memancarkan `auth.sessions_revoked` untuk memberi tahu klien B2C/B2B bahwa sesi telah dicabut.
7. Mencatat audit `PASSWORD_RESET_SUCCESS` (`SUCCESS`).

Frontend menyimpan `resetToken` secara sementara di `sessionStorage` (melalui helper `resetSessionStorage`) atau fragment `#token=` bila diperlukan. Jangan menempatkan token reset pada query string.

---

## 4. Matriks Edge Cases, Kegagalan & Rollback

| Skenario / Edge Case | Perilaku Sistem | HTTP Status & `error.code` | Dampak / Rollback |
|---|---|---|---|
| Email sedang terkena OTP lockout (5x gagal verifikasi OTP) | Diblokir di awal `forgotPassword` | `403 OTP_LOCKED` | `details.remainingSeconds` (maks 900s) |
| Permintaan ulang sebelum 60 detik | Diblokir oleh `otp:cooldown:{email}` | `400 OTP_COOLDOWN_ACTIVE` | `details.remainingSeconds` |
| Permintaan melebihi 5x dalam 1 jam | Diblokir oleh `otp:hourly:{email}` | `400 OTP_HOURLY_LIMIT_EXCEEDED` | `details.remainingSeconds` |
| OTP salah pada `verify-otp` (ke-1 s/d ke-4) | Counter percobaan bertambah | `400 OTP_INVALID_CODE` | `details.remainingAttempts` |
| OTP salah ke-5 pada `verify-otp` | Kunci OTP dihapus & lockout 15 menit aktif | `400 OTP_MAX_ATTEMPTS_EXCEEDED` | `details.lockoutSeconds: 900` |
| `resetToken` kedaluwarsa (> 10 menit) atau sudah dipakai | Key `password_reset:verified:{tokenHash}` tidak ditemukan | `400 BAD_REQUEST` | Pengguna harus ulang alur OTP |
| `resetToken` lama dipakai setelah pengguna memverifikasi OTP baru | Token lama telah dihapus oleh *One-Active-Session Policy* | `400 BAD_REQUEST` | Hanya token terbaru yang sah |
| Kata sandi baru tidak memenuhi kompleksitas | Ditolak sebelum lookup Redis | `400 BAD_REQUEST` | `resetToken` masih dapat dipakai ulang hingga valid |
| Field `email` opsional tidak cocok dengan pemilik `resetToken` | Ditolak sebelum update DB | `400 BAD_REQUEST` | Tidak ada perubahan password |

---

## 5. Concurrency & Race Conditions

1. **Verifikasi OTP Berulang di Dua Tab**:
   - Kebijakan *One-Active-Session Policy* (`password_reset:user:{userId}`) memastikan verifikasi OTP yang baru otomatis mencabut `resetToken` sebelumnya.
2. **Submit Ganda pada `POST /api/v1/auth/reset-password`**:
   - Service membaca payload lalu menggunakan `DEL` dan pemeriksaan `deletedCount` sebelum hashing serta update PostgreSQL. Hanya satu request paralel yang dapat memperoleh `deletedCount === 1`; request lainnya ditolak sebagai token sudah digunakan. Jika update database gagal setelah token dikonsumsi, pengguna perlu mengulang verifikasi OTP.

---

## 6. Observability, Audit & Domain Events

- **Security Audit Log (`SecurityAuditService`)**:
  - `PASSWORD_RESET_REQUESTED` (`SUCCESS`): Dicatat saat OTP reset berhasil dikirim ke akun aktif.
  - `PASSWORD_RESET_SUCCESS` (`SUCCESS`): Dicatat saat kata sandi baru tersimpan dan sesi lama dicabut.
- **Domain Events**:
  - Pengiriman email OTP dilakukan langsung dari `OtpService` → `NotificationService.createAndDispatch()`.
  - Setelah password berhasil direset, event `auth.sessions_revoked` dipancarkan untuk memberi tahu klien B2C/B2B bahwa sesi telah dicabut.
- **Sinyal Monitoring Produksi**:
  - Pantau lonjakan `400 OTP_HOURLY_LIMIT_EXCEEDED` dan `403 OTP_LOCKED` untuk mendeteksi upaya *OTP bombing*.

---

## 7. Referensi Silang

- Kontrak API Autentikasi: [API Reference — Auth](../30-api-reference/auth.md)
- Struktur Redis Keys: [Redis Keys](../10-data-model/redis-keys.md)
- Alur Ganti Password dengan Step-Up OTP (untuk pengguna sudah login): [Step-Up Authentication](./step-up-authentication.md)
- Keputusan Delegasi OTP: [ADR-0005 OTP Delivery Delegated to Notification](../90-decisions/ADR-0005-otp-delivery-delegated-to-notification.md)
