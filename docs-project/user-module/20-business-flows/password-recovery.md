---
title: Alur Pemulihan Kata Sandi (Password Recovery)
module: user-module
doc_type: explanation
status: stable
owner: "@team-identity"
last_reviewed: 2026-11-23
source_of_truth:
  - src/modules/auth/auth.service.ts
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
  - Kata sandi baru wajib memenuhi kriteria kompleksitas: minimal 8 karakter, mengandung huruf besar (`A-Z`), huruf kecil (`a-z`), serta angka atau simbol (`\d` atau `\W`).

### Daftar 5 Endpoint Pemulihan Kata Sandi

| No | Method & Path | Alias | Fungsi |
|---|---|---|---|
| 1 | `POST /api/v1/auth/forgot-password` | — | Meminta 6 digit OTP reset kata sandi |
| 2 | `POST /api/v1/auth/reset-password/verify-otp` | `POST /api/v1/auth/forgot-password/verify-otp` | Menukar 6 digit OTP dengan `resetToken` sekali pakai |
| 3 | `POST /api/v1/auth/reset-password/resend-otp` | `POST /api/v1/auth/forgot-password/resend-otp` | Mengirim ulang 6 digit OTP reset kata sandi |
| 4 | `GET /api/v1/auth/reset-password/verify?token=...` | — | Validasi awal `resetToken` oleh halaman UI sebelum form ditampilkan |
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
        User->>Ctrl: GET /api/v1/auth/reset-password/verify?token={rawToken}
        Ctrl->>Auth: verifyResetToken(token)
        Auth->>Redis: GET password_reset:verified:{tokenHash}
        Ctrl-->>User: 200 OK { valid: true, email: maskedEmail }
    end

    User->>Ctrl: POST /api/v1/auth/reset-password { token, password, email? }
    Ctrl->>Auth: resetPassword(dto, ip, userAgent)
    Auth->>Redis: GET password_reset:verified:{tokenHash}
    Auth->>Auth: Validasi kompleksitas password & kecocokan opsional dto.email
    Auth->>DB: UPDATE users SET password = bcrypt(password, 10)
    Auth->>Redis: DEL password_reset:verified:{tokenHash} & DEL password_reset:user:{userId}
    Auth->>Tok: clearPreAuth(email) & revokeAllSessions(user.id)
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

> [!WARNING] Implementation Note: Sedikit Perbedaan Teks `message` pada Anti-User Enumeration
> Meskipun `forgotPassword()` (baris 457–497 `auth.service.ts`) dan `resendResetPasswordOtp()` (baris 574–594) mengembalikan HTTP `200 OK` baik saat email terdaftar maupun tidak, teks `message` saat ini **berbeda tipis**:
> - Email tidak terdaftar/nonaktif: `"Jika alamat email Anda terdaftar di platform kami, kode OTP verifikasi telah dikirimkan ke email Anda."`
> - Email terdaftar & aktif: `"Kode OTP verifikasi reset kata sandi telah dikirim ke email {email}. Berlaku selama 5 menit."`
> Selain itu, `verifyResetPasswordOtp()` mengembalikan `400 USER_NOT_FOUND` jika email tidak ada. Untuk anti-enumeration yang 100% identik, teks `message` pada kedua cabang `forgotPassword` dan `resendResetPasswordOtp` perlu diseragamkan di masa mendatang.

### 3.2 Verifikasi OTP & One-Active-Session Policy (`POST /api/v1/auth/reset-password/verify-otp`)

1. Memeriksa user aktif di PostgreSQL (`400 USER_NOT_FOUND` jika tidak ditemukan/nonaktif).
2. Memverifikasi OTP 6-digit melalui `otpService.verifyOtp({ identifier, otp, purpose: PASSWORD_RESET })`.
3. **One-Active-Session Policy**: Membaca `password_reset:user:{userId}`. Jika sebelumnya pengguna sudah pernah memverifikasi OTP dan memiliki `oldHash` aktif, key `password_reset:verified:{oldHash}` langsung dihapus agar hanya 1 tiket reset yang sah pada satu waktu.
4. Membuat `rawToken = randomBytes(32).toString('hex')` (64 karakter hex), lalu menghitung `tokenHash = sha256(rawToken + OTP_SECRET_SALT)`.
5. Menyimpan dua key di Redis dengan TTL **600 detik (10 menit)**:
   - `password_reset:verified:{tokenHash}` → `{ userId, email, verifiedAt }`
   - `password_reset:user:{userId}` → `tokenHash`
6. Mengembalikan `200 OK` dengan `data: { resetToken: rawToken, email: maskedEmail }` (format masking: `bu***o@example.com`).

### 3.3 Pra-Validasi Token (`GET /api/v1/auth/reset-password/verify?token=...`)

Dipakai oleh halaman frontend ketika pengguna masuk ke layar "Buat Kata Sandi Baru" agar UI bisa langsung menampilkan pesan kedaluwarsa sebelum pengguna mengetik kata sandi:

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

1. Validasi kompleksitas `dto.password` (min 8 karakter, huruf besar, huruf kecil, angka/simbol).
2. Lookup `password_reset:verified:{tokenHash}` di Redis. Jika tidak ada → `400 BAD_REQUEST`.
3. Jika `dto.email` disertakan dan tidak sama dengan `payload.email` → `400 BAD_REQUEST`.
4. Hash kata sandi baru dengan `bcryptjs.hash(dto.password, 10)` dan perbarui `users.password` di PostgreSQL.
5. **Pencabutan Sesi Menyeluruh**:
   - `DEL password_reset:verified:{tokenHash}`
   - `DEL password_reset:user:{userId}`
   - `sessionStore.clearPreAuth(payload.email)`
   - `tokenService.revokeAllSessions(user.id)` (mencabut seluruh refresh token di semua perangkat)
6. Mencatat audit `PASSWORD_RESET_SUCCESS` (`SUCCESS`).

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
   - Pada kode saat ini (`auth.service.ts` baris 674 & 718), pembacaan `redis.get('password_reset:verified:...')` dan penghapusannya `redis.del(...)` dilakukan terpisah sebelum/sesudah update PostgreSQL (belum menggunakan atomik `GETDEL`). Request kedua yang tiba persis di tengah eksekusi bcrypt bisa ikut memproses update password yang sama, lalu tetap membersihkan semua sesi dengan hasil akhir yang konsisten. Namun idealnya penghapusan token dipindahkan ke operasi atomik `GETDEL` di masa depan.

---

## 6. Observability, Audit & Domain Events

- **Security Audit Log (`SecurityAuditService`)**:
  - `PASSWORD_RESET_REQUESTED` (`SUCCESS`): Dicatat saat OTP reset berhasil dikirim ke akun aktif.
  - `PASSWORD_RESET_SUCCESS` (`SUCCESS`): Dicatat saat kata sandi baru tersimpan dan sesi lama dicabut.
- **Domain Events**:
  - Tidak ada event `EventEmitter2` yang dipancarkan (pengiriman email OTP dilakukan langsung dari `OtpService` → `NotificationService.createAndDispatch()`, bukan melalui event `auth.otp_requested`).
- **Sinyal Monitoring Produksi**:
  - Pantau lonjakan `400 OTP_HOURLY_LIMIT_EXCEEDED` dan `403 OTP_LOCKED` untuk mendeteksi upaya *OTP bombing*.

---

## 7. Referensi Silang

- Kontrak API Autentikasi: [API Reference — Auth](../30-api-reference/auth.md)
- Struktur Redis Keys: [Redis Keys](../10-data-model/redis-keys.md)
- Alur Ganti Password dengan Step-Up OTP (untuk pengguna sudah login): [Step-Up Authentication](./step-up-authentication.md)
- Keputusan Delegasi OTP: [ADR-0005 OTP Delivery Delegated to Notification](../90-decisions/ADR-0005-otp-delivery-delegated-to-notification.md)
