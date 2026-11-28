---
title: Alur Autentikasi Bertingkat (Step-Up OTP Authentication)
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
  - src/modules/vendor/controller/bank-account.controller.ts
  - src/modules/vendor/service/bank-account.service.ts
  - src/modules/vendor/controller/withdrawal.controller.ts
  - src/modules/vendor/service/withdrawal.service.ts
---

# Alur Autentikasi Bertingkat (Step-Up OTP Authentication)

Dokumen ini menjelaskan mekanisme **Step-Up Authentication** pada Larisin: verifikasi 6 digit OTP tambahan yang diwajibkan bagi pengguna yang **sudah login** sebelum mengeksekusi tindakan berisiko tinggi (seperti mengganti kata sandi akun, menambah rekening bank toko, atau menarik saldo dompet penjual).

---

## 1. Konteks, Aktor & Prakondisi

- **Tujuan Bisnis**: Melindungi akun dan dana pengguna apabila perangkat sedang tidak dijaga (*unlocked laptop*) atau Access Token terkompromi. Meskipun pengguna sudah memiliki sesi JWT valid, operasi kritis tetap menuntut bukti kepemilikan email terkini via OTP berumur pendek (5 menit).
- **Aktor Terlibat**:
  - **Pengguna Terautentikasi (Customer / Vendor Owner / Admin)**: Mengganti kata sandi akun pada Pengaturan Keamanan.
  - **Vendor Owner / Staff Berizin Keuangan**: Menambahkan rekening bank toko dan mengajukan penarikan dana dompet (*withdrawal*) pada Modul Vendor.
- **Prakondisi**:
  - Pengguna wajib memiliki Access Token valid (`JwtAuthGuard`).
  - Akun berstatus aktif (`isActive === true`, `deletedAt === null`).
  - Email pengguna tidak sedang terkena *OTP Cooldown* (60 detik), *Hourly Limit* (5x/jam), atau *OTP Lockout* (15 menit).

### Peta Operasi Kritis Lintas Modul yang Memakai Step-Up OTP

| Modul | Operasi Kritis | Endpoint Request OTP | Endpoint Eksekusi | `OtpPurpose` & Redis Key | Kebijakan Tambahan |
|---|---|---|---|---|---|
| **Auth (`user-module`)** | Ganti Kata Sandi (Wajib OTP) | `POST /api/v1/auth/step-up/request-otp` (alias `POST /api/v1/auth/password/otp`) | `POST /api/v1/auth/change-password` | `CRITICAL_OPERATION` (default) atau `PASSWORD_RESET` → `otp:data:{email}:{purpose}` | Mencabut seluruh sesi Redis (`revokeAllSessions`) |
| **Auth (`user-module`)** | Ganti Kata Sandi (Legacy) | Opsional | `POST /api/v1/auth/password` | Verifikasi OTP hanya jika `otp`/`otpCode` dikirim | Tetap mewajibkan `currentPassword` & mencabut semua sesi |
| **Vendor (`vendor-module`)** | Daftarkan Rekening Bank Toko | Otomatis dipicu saat `POST /api/v1/vendors/:shopId/bank-accounts` | `POST /api/v1/vendors/:shopId/bank-accounts/:id/verify-otp` | `OtpService` (TTL 300s) | **48 jam cooling-off / masa pengamanan** di production (`freezePeriodHours: 48`, `0` di dev) sebelum rekening dapat dipakai menarik dana |
| **Vendor (`vendor-module`)** | Penarikan Saldo Dompet Toko | `POST /api/v1/wallets/withdrawals/otp/send` | `POST /api/v1/wallets/withdrawals` | `WITHDRAWAL` → `otp:data:{email}:WITHDRAWAL` | Memerlukan permission `wallet:withdrawal:request` (tenant-specific) |

---

## 2. Diagram Alur (Sequence Diagram)

```mermaid
sequenceDiagram
    autonumber
    actor User as Pengguna (Sudah Login)
    participant UI as Frontend Modal Step-Up
    participant Ctrl as AuthController (JwtAuthGuard)
    participant Auth as AuthService
    participant Otp as OtpService (Notification)
    participant Redis as Redis DB 0
    participant DB as PostgreSQL (Prisma)
    participant Tok as TokenService

    User->>UI: Klik "Ubah Kata Sandi"
    UI->>Ctrl: POST /api/v1/auth/step-up/request-otp { purpose?, channel? }
    Ctrl->>Auth: sendChangePasswordOtp(userId, dto)
    Auth->>DB: user.findUnique({ where: { id: userId } })
    Auth->>Otp: sendOtp({ identifier: user.email, purpose: CRITICAL_OPERATION, name })
    Otp->>Redis: SET otp:data:{email}:CRITICAL_OPERATION (TTL 300s) + cooldown 60s
    Note right of Otp: Kirim email langsung via NotificationService
    Ctrl-->>UI: 200 OK { email, expiresIn: 300, devOtp? }

    Note over User,UI: Pengguna memasukkan currentPassword, newPassword, dan 6 digit otp

    User->>UI: Submit Form Ganti Password
    UI->>Ctrl: POST /api/v1/auth/change-password { currentPassword, newPassword, otp }
    Ctrl->>Auth: changePassword(userId, dto, requireStepUpOtp=true, meta)
    Auth->>DB: Cek user aktif & bcryptjs.compare(currentPassword, user.password)
    Auth->>Auth: Validasi kompleksitas newPassword
    alt otp / otpCode tidak disertakan
        Auth-->>UI: 400 STEP_UP_OTP_REQUIRED
    else otp disertakan
        Auth->>Redis: Cek otp:data:{email}:CRITICAL_OPERATION (fallback ke PASSWORD_RESET)
        Auth->>Otp: verifyOtp({ identifier: user.email, otp, purpose: targetPurpose })
        alt OTP Salah / Kedaluwarsa
            Otp-->>UI: 400 OTP_INVALID_CODE / 400 OTP_EXPIRED_OR_NOT_FOUND
        else OTP Sah
            Auth->>DB: UPDATE users SET password = bcrypt(newPassword, 10)
            Auth->>Tok: revokeAllSessions(user.id) & clearPreAuth(user.email)
            Auth->>Auth: securityAuditService.recordEvent(PASSWORD_CHANGED, SUCCESS)
            Ctrl-->>UI: 200 OK { message: "Kata sandi akun Anda berhasil diperbarui." }
        end
    end
```

---

## 3. Tahapan Eksekusi & Aturan Bisnis

### 3.1 Tahap 1: Meminta Step-Up OTP (`POST /api/v1/auth/step-up/request-otp`)

- Dilindungi `JwtAuthGuard`. Alias legacy: `POST /api/v1/auth/password/otp`.
- Menerima `RequestStepUpOtpDto` (semua field opsional):
  - `purpose`: jika bernilai `'PASSWORD_RESET'`, memakai `OtpPurpose.PASSWORD_RESET`; selain itu default ke `OtpPurpose.CRITICAL_OPERATION`.
  - `channel`: `'EMAIL' | 'WHATSAPP'` (opsional).
- Memanggil `otpService.sendOtp()`, menyimpan hash SHA-256 OTP di key **`otp:data:{email}:CRITICAL_OPERATION`** (atau `otp:data:{email}:PASSWORD_RESET`) dengan TTL **300 detik (5 menit)**.
- Mengembalikan `200 OK`:

  ```json
  {
    "success": true,
    "statusCode": 200,
    "message": "Kode OTP otorisasi keamanan telah dikirim ke email Anda. Berlaku selama 5 menit.",
    "data": {
      "email": "budi.santoso@example.com",
      "expiresIn": 300
    },
    "error": null,
    "meta": {
      "timestamp": "2026-11-23T16:25:00.000Z",
      "path": "/api/v1/auth/step-up/request-otp",
      "requestId": "req-stepup-1",
      "durationMs": 31
    }
  }
  ```

  (Di lingkungan non-production, `data.devOtp` ikut dikembalikan untuk memudahkan pengujian lokal.)

### 3.2 Tahap 2: Eksekusi Ganti Kata Sandi (`POST /api/v1/auth/change-password`)

1. **Dukungan Field Alias pada `ChangePasswordDto`**:
   - Kata sandi lama: menerima `currentPassword` atau alias `oldPassword` (salah satu wajib).
   - Kata sandi baru: `newPassword` (wajib, min 8 karakter + huruf besar + huruf kecil + angka/simbol).
   - Kode OTP: menerima `otp` atau alias `otpCode` (6 digit angka `/^[0-9]{6}$/`).
2. **Validasi Kata Sandi Lama**:
   - Membandingkan dengan `bcryptjs.compare()`. Jika tidak cocok, melempar **`400 Bad Request`** dengan kode error `UNAUTHORIZED` (`"Password saat ini tidak sesuai"`).
3. **Penegakan Step-Up OTP**:
   - Pada `POST /api/v1/auth/change-password`, controller memanggil `changePassword(userId, dto, true, meta)`. Jika `otp`/`otpCode` kosong, server langsung melempar **`400 Bad Request`** dengan kode error **`STEP_UP_OTP_REQUIRED`**.
   - Pada endpoint legacy `POST /api/v1/auth/password`, controller memanggil `changePassword(userId, dto, false, meta)`: OTP hanya diverifikasi jika klien mengirimkannya; jika tidak, cukup dengan validasi `currentPassword`.
4. **Resolusi Purpose OTP Otomatis**:
   - Sistem memeriksa apakah `otp:data:{email}:CRITICAL_OPERATION` ada di Redis. Jika ada, verifikasi dijalankan terhadap `CRITICAL_OPERATION`; jika tidak, sistem melakukan fallback ke `PASSWORD_RESET`.
5. **Pencabutan Sesi Menyeluruh**:
   - Setelah hash kata sandi baru tersimpan di PostgreSQL, sistem memanggil `tokenService.revokeAllSessions(user.id)` dan `sessionStore.clearPreAuth(user.email)` agar seluruh refresh token di semua perangkat langsung dicabut.
   - Mencatat audit `PASSWORD_CHANGED` (`SUCCESS`).

---

## 4. Matriks Edge Cases, Kegagalan & Rollback

| Skenario / Edge Case | Perilaku Sistem | HTTP Status & `error.code` | Dampak / Rollback |
|---|---|---|---|
| Memanggil `POST /auth/change-password` tanpa field `otp`/`otpCode` | Ditolak sebelum update DB; frontend dapat membuka modal Step-Up OTP | `400 STEP_UP_OTP_REQUIRED` | Password tidak berubah |
| `currentPassword` / `oldPassword` tidak diisi | Ditolak sebelum verifikasi bcrypt | `400 BAD_REQUEST` | Tidak ada perubahan |
| `currentPassword` salah | Ditolak sebelum memeriksa OTP | `400 UNAUTHORIZED` | OTP valid yang belum terpakai tidak hangus |
| `newPassword` tidak memenuhi aturan kompleksitas | Ditolak sebelum verifikasi OTP | `400 BAD_REQUEST` | OTP tetap dapat digunakan setelah password diperbaiki |
| OTP salah (< 5x) | Counter gagal pada `otp:data:{email}:{purpose}` bertambah | `400 OTP_INVALID_CODE` | `details.remainingAttempts` dikembalikan |
| OTP salah 5x | OTP dibatalkan & lockout 15 menit aktif (`otp:lockout:{email}`) | `400 OTP_MAX_ATTEMPTS_EXCEEDED` | Permintaan selanjutnya mendapat `403 OTP_LOCKED` |
| OTP kedaluwarsa (> 5 menit) atau belum pernah diminta | Lookup Redis mengembalikan `null` | `400 OTP_EXPIRED_OR_NOT_FOUND` | Klien harus memanggil `step-up/request-otp` lagi |
| User sudah nonaktif atau *soft-deleted* saat Access Token belum expired | Ditolak di awal service | `401 UNAUTHORIZED` | Tidak ada perubahan |
| Seller mencoba menarik dana ke rekening baru (< 48 jam di production) | Ditolak oleh `BankAccountService` karena masa pengamanan (*cooling-off*) | `400 BAD_REQUEST` | Rekening baru bisa dipakai setelah `activeAt` terlewati |

> [!WARNING] Implementation Note: Endpoint Legacy `POST /api/v1/auth/password` & Akses Token Aktif
> 1. Endpoint legacy `POST /api/v1/auth/password` masih aktif dengan `requireStepUpOtp = false`. Aplikasi frontend baru **wajib** memakai `POST /api/v1/auth/change-password` agar proteksi Step-Up OTP selalu ditegakkan.
> 2. Setelah `revokeAllSessions(user.id)` dijalankan saat ganti kata sandi, seluruh Refresh Token langsung tidak berlaku, namun Access Token JWT yang sudah terbit sebelumnya tetap sah secara stateless hingga sisa masa berlakunya habis (maksimal 15 menit).

---

## 5. Concurrency & Race Conditions

1. **Request OTP Ganda (Double-Click "Kirim Kode")**:
   - Cooldown 60 detik (`otp:cooldown:{email}`) di `OtpService` memastikan klik berulang mengembalikan `400 OTP_COOLDOWN_ACTIVE` tanpa menimpa hash OTP yang baru terkirim.
2. **Submit `change-password` Paralel dengan OTP yang Sama**:
   - Setelah request pertama memverifikasi OTP dan menghapus `otp:data:{email}:{purpose}`, request kedua akan mendapati key tidak ada dan ditolak dengan `400 OTP_EXPIRED_OR_NOT_FOUND`.

---

## 6. Observability, Audit & Domain Events

- **Security Audit Log (`SecurityAuditService`)**:
  - `PASSWORD_CHANGED` (`SUCCESS`): Dicatat saat `changePassword()` sukses, lengkap dengan `ipAddress` dan `userAgent`.
- **Domain Events**:
  - Tidak memancarkan event `EventEmitter2` (OTP langsung dikirim melalui `OtpService` → `NotificationService`).
- **Sinyal Monitoring Produksi**:
  - Pantau frekuensi `PASSWORD_CHANGED` per user dan korelasikan dengan perubahan IP/User-Agent untuk mendeteksi anomali pengambilalihan akun.
  - Pantau kegagalan `400 OTP_MAX_ATTEMPTS_EXCEEDED` pada tujuan `CRITICAL_OPERATION` dan `WITHDRAWAL`.

---

## 7. Referensi Silang

- Kontrak API Autentikasi: [API Reference — Auth](../30-api-reference/auth.md)
- Struktur Redis Keys: [Redis Keys](../10-data-model/redis-keys.md)
- Keputusan Arsitektur Step-Up OTP: [ADR-0006 Step-Up OTP for Critical Operations](../90-decisions/ADR-0006-step-up-otp-for-critical-operations.md)
- Pemulihan Kata Sandi (Lupa Password): [Password Recovery](./password-recovery.md)
