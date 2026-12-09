---
title: Alur Autentikasi Bertingkat (Step-Up OTP Authentication)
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
| **Auth (`user-module`)** | Ganti Kata Sandi High-Assurance | `POST /api/v1/auth/step-up/request-otp` (alias `POST /api/v1/auth/password/otp`) | `POST /api/v1/auth/change-password` | `CRITICAL_OPERATION` → `otp:data:{email}:CRITICAL_OPERATION` | OTP wajib; mencabut seluruh sesi dan trusted device |
| **Auth (`user-module`)** | Ganti Kata Sandi Direct Hardened | Tidak diperlukan untuk sesi segar / trusted device | `POST /api/v1/auth/password` | OTP opsional; jika dikirim, diverifikasi dengan `CRITICAL_OPERATION` | Khusus akun non-privileged; perlu sesi ≤ 15 menit atau trusted device valid |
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
        Auth->>Redis: Verifikasi otp:data:{email}:CRITICAL_OPERATION
        Auth->>Otp: verifyOtp({ identifier: user.email, otp, purpose: CRITICAL_OPERATION })
        alt OTP Salah / Kedaluwarsa
            Otp-->>UI: 400 OTP_INVALID_CODE / 400 OTP_EXPIRED_OR_NOT_FOUND
        else OTP Sah
            Auth->>DB: UPDATE users SET password = bcrypt(newPassword, 10)
            Auth->>Tok: revokeAllSessions(user.id) & revokeAllDevices(user.id)
            Auth->>Auth: clearPreAuth & emit auth.sessions_revoked
            Auth->>Auth: securityAuditService.recordEvent(PASSWORD_CHANGED, SUCCESS)
            Ctrl-->>UI: 200 OK { message: "Kata sandi akun Anda berhasil diperbarui." }
        end
    end
```

---

## 3. Tahapan Eksekusi & Aturan Bisnis

### 3.1 Tahap 1: Meminta Step-Up OTP (`POST /api/v1/auth/step-up/request-otp`)

- Dilindungi `JwtAuthGuard`. Alias legacy: `POST /api/v1/auth/password/otp`.
- Menerima `RequestStepUpOtpDto` dengan `channel: 'EMAIL' | 'WHATSAPP'` opsional. Purpose tidak dapat dipilih klien; endpoint selalu memakai `CRITICAL_OPERATION`.
- Memanggil `otpService.sendOtp()`, menyimpan hash SHA-256 OTP di key **`otp:data:{email}:CRITICAL_OPERATION`** dengan TTL **300 detik (5 menit)**.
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
   - Membandingkan dengan `bcryptjs.compare()`. Jika tidak cocok, percobaan dicatat oleh `BruteForceProtectionService`; percobaan 1–4 menghasilkan `400 BAD_REQUEST` dengan `details.remainingAttempts` (tanpa memicu refresh JWT), lalu percobaan ke-5 menghasilkan `403 ACCOUNT_LOCKED_OUT`.
3. **Penegakan Step-Up OTP**:
   - Pada `POST /api/v1/auth/change-password`, OTP selalu wajib. Jika `otp`/`otpCode` kosong, server melempar **`400 STEP_UP_OTP_REQUIRED`**.
   - Pada `POST /api/v1/auth/password`, OTP boleh tidak dikirim hanya untuk akun non-privileged dengan sesi segar (maksimum 900 detik secara default) atau trusted device valid. Akun privileged tanpa OTP dan customer tanpa bukti tersebut ditolak dengan **`400 STEP_UP_OTP_REQUIRED`**.
   - Password baru tidak boleh sama dengan password saat ini; validasi panjangnya 8–72 karakter dan maksimal 72 byte UTF-8.
4. **Resolusi Purpose OTP**: Step-Up password-change hanya menerima `OtpPurpose.CRITICAL_OPERATION`; tidak ada fallback ke `PASSWORD_RESET`.
5. **Pencabutan Sesi dan Perangkat Menyeluruh**:
   - Setelah hash kata sandi baru tersimpan di PostgreSQL, sistem memanggil `tokenService.revokeAllSessions(user.id)` dan `sessionStore.clearPreAuth(user.email)` agar seluruh refresh token di semua perangkat langsung dicabut.
   - Sistem juga menjalankan `trustedDeviceService.revokeAllDevices(user.id)`, menghapus cookie sesi B2C/B2B dan `trusted_device`, serta memancarkan `auth.sessions_revoked`.
   - Mencatat audit `PASSWORD_CHANGED` (`SUCCESS`). Mode `DIRECT_PASSWORD` juga memancarkan `security.alert` untuk pemberitahuan keamanan email/in-app.

### 3.3 Kebijakan Direct Password-Change (`POST /api/v1/auth/password`)

Endpoint ini bukan lagi bypass legacy tanpa kontrol. Ia memakai `DIRECT_HARDENED` dan menerapkan:

1. Password lama wajib benar; kegagalan memakai `BruteForceProtectionService` (5 percobaan gagal → lockout 15 menit dan audit `ACCOUNT_LOCKED_OUT`).
2. Akun privileged (`isPrivilegedAccount`: platform admin/staff maupun vendor owner/staff) ditolak tanpa OTP saat `ENFORCE_PRIVILEGED_2FA=true`.
3. Customer non-privileged perlu sesi aktif dengan umur maksimal `PASSWORD_DIRECT_MAX_SESSION_AGE_SEC` (default 900 detik), atau bukti trusted device valid.
4. Jika syarat risiko tidak terpenuhi, server mengembalikan `400 STEP_UP_OTP_REQUIRED`. Klien boleh memakai OTP `CRITICAL_OPERATION` untuk meningkatkan assurance.
5. Password baru tidak boleh sama dengan password saat ini; setelah sukses, seluruh sesi, trusted device, dan cookie dicabut, `auth.sessions_revoked` dipancarkan, serta `security.alert` dikirim.

| Varian | Keuntungan | Kekurangan | Use-case ideal |
|---|---|---|---|
| `/auth/change-password` (OTP wajib) | Assurance tinggi dan konsisten, termasuk akun privileged | Membutuhkan akses OTP dan menambah satu langkah UX | Admin, vendor, sesi berisiko, atau alur pengaturan keamanan |
| `/auth/password` (direct hardened) | Friksi rendah untuk customer dengan sesi segar/perangkat tepercaya | Tetap membutuhkan password lama; dibatasi umur sesi dan lockout | Customer non-privileged yang sedang aktif dan mengganti password rutin |

---

## 4. Matriks Edge Cases, Kegagalan & Rollback

| Skenario / Edge Case | Perilaku Sistem | HTTP Status & `error.code` | Dampak / Rollback |
|---|---|---|---|
| Memanggil `POST /auth/change-password` tanpa field `otp`/`otpCode` | Ditolak sebelum update DB; frontend dapat membuka modal Step-Up OTP | `400 STEP_UP_OTP_REQUIRED` | Password tidak berubah |
| Akun privileged memanggil `/auth/password` tanpa OTP | Ditolak oleh `isPrivilegedAccount()` saat privileged 2FA enforced | `400 STEP_UP_OTP_REQUIRED` | Password tidak berubah |
| Customer memanggil `/auth/password` dengan sesi lebih lama dari batas dan tanpa trusted device valid | Ditolak sebelum update DB | `400 STEP_UP_OTP_REQUIRED` | Password tidak berubah |
| `currentPassword` / `oldPassword` tidak diisi | Ditolak sebelum verifikasi bcrypt | `400 BAD_REQUEST` | Tidak ada perubahan |
| `currentPassword` salah | Menambah brute-force counter sebelum verifikasi OTP; percobaan 1–4 mengembalikan sisa kesempatan tanpa memicu refresh JWT | `400 BAD_REQUEST` (percobaan 1–4, `details.remainingAttempts`) atau `403 ACCOUNT_LOCKED_OUT` (percobaan ke-5) | Password dan OTP tidak berubah |
| `newPassword` sama dengan password lama atau melanggar aturan kompleksitas | Ditolak sebelum verifikasi OTP | `400 BAD_REQUEST` | OTP tetap dapat digunakan setelah password diperbaiki |
| OTP salah (< 5x) | Counter gagal pada `otp:data:{email}:CRITICAL_OPERATION` bertambah | `400 OTP_INVALID_CODE` | `details.remainingAttempts` dikembalikan |
| OTP salah 5x | OTP dibatalkan & lockout 15 menit aktif (`otp:lockout:{email}`) | `400 OTP_MAX_ATTEMPTS_EXCEEDED` | Permintaan selanjutnya mendapat `403 OTP_LOCKED` |
| OTP kedaluwarsa (> 5 menit) atau belum pernah diminta | Lookup Redis mengembalikan `null` | `400 OTP_EXPIRED_OR_NOT_FOUND` | Klien harus memanggil `step-up/request-otp` lagi |
| User sudah nonaktif atau *soft-deleted* saat Access Token belum expired | Ditolak di awal service | `401 UNAUTHORIZED` | Tidak ada perubahan |
| Seller mencoba menarik dana ke rekening baru (< 48 jam di production) | Ditolak oleh `BankAccountService` karena masa pengamanan (*cooling-off*) | `400 BAD_REQUEST` | Rekening baru bisa dipakai setelah `activeAt` terlewati |

Setelah kedua varian sukses, controller menghapus cookie sesi B2C/B2B dan `trusted_device`; guard REST dan WebSocket juga menolak access token dari sesi yang dicabut. Frontend memilih endpoint berdasarkan tingkat assurance dan kebijakan produk, bukan menganggap `/auth/password` sebagai endpoint legacy yang tanpa kontrol.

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
  - Pengiriman OTP dilakukan langsung melalui `OtpService` → `NotificationService`.
  - Kedua varian password-change memancarkan `auth.sessions_revoked`; varian `DIRECT_PASSWORD` juga memancarkan `security.alert`.
- **Sinyal Monitoring Produksi**:
  - Pantau frekuensi `PASSWORD_CHANGED` per user dan korelasikan dengan perubahan IP/User-Agent untuk mendeteksi anomali pengambilalihan akun.
  - Pantau kegagalan `400 OTP_MAX_ATTEMPTS_EXCEEDED` pada tujuan `CRITICAL_OPERATION` dan `WITHDRAWAL`.

---

## 7. Referensi Silang

- Kontrak API Autentikasi: [API Reference — Auth](../30-api-reference/auth.md)
- Struktur Redis Keys: [Redis Keys](../10-data-model/redis-keys.md)
- Keputusan Arsitektur Step-Up OTP: [ADR-0006 Step-Up OTP for Critical Operations](../90-decisions/ADR-0006-step-up-otp-for-critical-operations.md)
- Pemulihan Kata Sandi (Lupa Password): [Password Recovery](./password-recovery.md)
