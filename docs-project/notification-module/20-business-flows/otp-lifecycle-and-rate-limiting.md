---
title: Alur Bisnis Siklus Hidup OTP & Rate Limiting
module: notification-module
doc_type: explanation
status: stable
owner: "@team-notification"
last_reviewed: 2026-11-27
source_of_truth:
  - src/modules/notification/service/otp.service.ts
  - src/modules/notification/controller/otp.controller.ts
  - src/modules/notification/dto/otp.dto.ts
  - src/modules/auth/internal-auth.guard.ts
  - src/modules/auth/auth.service.ts
  - src/modules/auth/service/otp-auth.service.ts
  - src/modules/auth/service/password-auth.service.ts
  - src/modules/auth/service/register.service.ts
  - src/modules/vendor/service/bank-account.service.ts
  - src/modules/vendor/service/withdrawal.service.ts
---

# Alur Bisnis Siklus Hidup OTP & Rate Limiting

Dokumen ini menjelaskan arsitektur end-to-end mesin **One-Time Password (OTP)** pada `OtpService` dan `OtpController`, mulai dari pembangkitan kode 6-digit kriptografis, penyimpanan hash salted di Redis, pembatasan anti-abuse 3 lapis, pengiriman email kontekstual untuk 6 `OtpPurpose`, verifikasi *constant-time*, hingga temuan audit keamanan kritis pada implementasi aktual.

---

## 1. Konteks, Aktor & Prakondisi

- **Tujuan Bisnis**: Menyediakan verifikasi kepemilikan email dan otorisasi tindakan sensitif (*Step-Up Authentication*) yang terpusat, aman dari tebakan statistik (*CSPRNG*), tahan *timing attack*, dan terlindungi dari spam maupun *brute-force*.
- **Pola Pemanggilan (2 Jalur Resmi)**:
  1. **Direct NestJS Dependency Injection (`exports: [OtpService]`)** — Jalur primer di dalam monolith, digunakan oleh **6 service** lintas 2 modul:
     - `AuthModule` (4 service): `AuthService` (Step-Up & Password Reset), `OtpAuthService` (Passwordless Login & 2FA), `PasswordAuthService` (Adaptive 2FA), `RegisterService` (Registrasi akun baru).
     - `VendorModule` (2 service): `BankAccountService` (Verifikasi rekening bank baru), `WithdrawalService` (Otorisasi penarikan saldo toko).
  2. **Internal REST API (`OtpController`)**:
     - `POST /api/v1/notifications/otp/send`
     - `POST /api/v1/notifications/otp/verify`
     - `POST /api/v1/notifications/otp/resend`
     - Dilindungi oleh `InternalAuthGuard` (header `x-internal-key` atau `x-internal-service-key`) dan `ThrottlerGuard` (`5 request / 60 detik`).
- **Prakondisi**:
  - Redis DB 0 aktif dan dapat diakses oleh `RedisService`.
  - `identifier` wajib berupa alamat email valid (dinormalisasi `trim().toLowerCase()`).
  - Pengiriman OTP selalu melalui kanal `EMAIL` (`NotificationType.USER_EMAIL_VERIFICATION`).

---

## 2. Diagram Alur (Sequence Diagram)

### 2.1 Kirim & Kirim Ulang OTP (`sendOtp` / `resendOtp`)

```mermaid
sequenceDiagram
    autonumber
    participant Caller as Caller (6 Service DI / OtpController)
    participant Otp as OtpService
    participant Redis as RedisService (DB 0)
    participant Notif as NotificationService
    participant Mail as ChannelDispatcher -> EmailService

    Caller->>Otp: sendOtp({ identifier, purpose, name?, channel? })
    Otp->>Otp: identifier = dto.identifier.trim().toLowerCase()
    Otp->>Redis: GET otp:lockout:{identifier}
    alt Sedang Lockout
        Redis-->>Otp: "1" + TTL
        Otp-->>Caller: 403 Forbidden (OTP_LOCKED, remainingSeconds)
    else Tidak Lockout
        Otp->>Redis: TTL otp:cooldown:{identifier}
        alt Cooldown Aktif (ttl > 0)
            Otp-->>Caller: 400 Bad Request (OTP_COOLDOWN_ACTIVE, remainingSeconds)
        else Lolos Cooldown
            Otp->>Redis: GET otp:hourly:{identifier}
            alt hourlyCount >= 5
                Otp-->>Caller: 400 Bad Request (OTP_HOURLY_LIMIT_EXCEEDED, remainingSeconds)
            else Lolos Kuota Per Jam
                Otp->>Otp: otp = crypto.randomInt(100000, 1000000)
                Otp->>Otp: otpHash = SHA-256(otp + OTP_SECRET_SALT)
                Otp->>Redis: SETEX otp:data:{identifier}:{purpose} 300 JSON(otpHash, attempts=0)
                Otp->>Redis: SETEX otp:cooldown:{identifier} 60 "1"
                Otp->>Redis: SETEX/INCR otp:hourly:{identifier} (TTL 3600)
                Otp->>Otp: getOtpContext(purpose, otp, 5)
                Otp->>Notif: createAndDispatch(userId='unregistered', type=USER_EMAIL_VERIFICATION, EMAIL)
                Notif-->>Mail: setImmediate() kirim email template user-email-verification.hbs
                Note right of Otp: BUG P0: logger.log('[DEV/PREVIEW OTP] ... ' + otp) selalu dieksekusi!
                Otp-->>Caller: { success: true, identifier, devOtp?, message }
            end
        end
    end
```

### 2.2 Verifikasi OTP (`verifyOtp`)

```mermaid
sequenceDiagram
    autonumber
    participant Caller as Caller (Service DI / OtpController)
    participant Otp as OtpService
    participant Redis as RedisService (DB 0)

    Caller->>Otp: verifyOtp({ identifier, otp, purpose })
    Otp->>Redis: GET otp:lockout:{identifier}
    alt Sedang Lockout
        Otp-->>Caller: 403 Forbidden (OTP_LOCKED, remainingSeconds)
    else Tidak Lockout
        Otp->>Redis: GET otp:data:{identifier}:{purpose}
        alt Tidak Ditemukan / Kedaluwarsa
            Otp-->>Caller: 400 Bad Request (OTP_EXPIRED_OR_NOT_FOUND)
        else Ditemukan
            Otp->>Otp: computedHash = SHA-256(dto.otp + OTP_SECRET_SALT)
            Otp->>Otp: timingSafeEqual(computedBuffer, storedBuffer)
            alt Tidak Cocok
                Otp->>Otp: otpData.attempts += 1
                alt attempts >= 5
                    Otp->>Redis: DEL otp:data:{identifier}:{purpose}
                    Otp->>Redis: SETEX otp:lockout:{identifier} 900 "1"
                    Otp-->>Caller: 400 Bad Request (OTP_MAX_ATTEMPTS_EXCEEDED, lockoutSeconds=900)
                else attempts < 5
                    Otp->>Redis: TTL + SETEX otp:data:{identifier}:{purpose} (remainingTtl)
                    Otp-->>Caller: 400 Bad Request (OTP_INVALID_CODE, remainingAttempts)
                end
            else Cocok (Valid)
                Otp->>Redis: DEL otp:data:{identifier}:{purpose}
                Otp->>Redis: DEL otp:cooldown:{identifier}
                Otp-->>Caller: { success: true, isValid: true, identifier, message }
            end
        end
    end
```

---

## 3. Tahapan Eksekusi & Aturan Bisnis

### 3.1 Kriptografi & Penyimpanan Aman di Redis

1. **Generator CSPRNG**: `randomInt(100000, 1000000).toString()` menghasilkan 6 digit numerik (`100000` sampai `999999`) dengan entropi kriptografis OS.
2. **Salted SHA-256**: Hash dihitung dengan `createHash('sha256').update(otp + salt).digest('hex')` menggunakan env `OTP_SECRET_SALT`.
3. **Constant-Time Verification**: `verifyOtp()` mengonversi kedua hash hex menjadi `Buffer` dan membandingkannya dengan `computedBuffer.length === storedBuffer.length && timingSafeEqual(computedBuffer, storedBuffer)`.
4. **Masa Berlaku & Single-Use**: OTP berlaku tepat **300 detik (5 menit)**. Begitu verifikasi berhasil, `otp:data:{identifier}:{purpose}` dan `otp:cooldown:{identifier}` langsung dihapus agar kode tidak dapat dipakai ulang (*replay*).

### 3.2 Matriks 6 `OtpPurpose` & Konteks Email Dinamis (`getOtpContext`)

`OtpService.getOtpContext()` menyiapkan metadata berbahasa Indonesia untuk merender `templates/email/user-email-verification.hbs` serta pesan balasan ke pemanggil:

| `OtpPurpose` | Pemanggil Utama di Monolith | Judul (`title`) & Badge | Subject Default (`EmailTemplateService`) |
|---|---|---|---|
| `REGISTRATION` *(default)* | `RegisterService` | `Verifikasi Pendaftaran Akun` (`badge-info`) | `[Larisin] Kode Verifikasi (OTP) Pendaftaran Akun: {{otp}}` |
| `LOGIN_2FA` | `OtpAuthService`, `PasswordAuthService` | `Verifikasi Masuk Akun (2FA)` (`badge-warning`) | `[Larisin] Kode Verifikasi (OTP) Masuk Akun: {{otp}} ...` |
| `PASSWORD_RESET` | `AuthService` | `Verifikasi Reset Kata Sandi` (`badge-danger`) | `[Larisin] Kode Verifikasi (OTP) Reset Kata Sandi: {{otp}} ...` |
| `WITHDRAWAL` | `WithdrawalService` | `Otorisasi Penarikan Saldo Dompet` (`badge-success`) | `[Larisin] Kode Verifikasi (OTP) Penarikan Saldo Toko: {{otp}} ...` |
| `PHONE_CHANGE` | *(Belum dipanggil service lain)* | `Verifikasi Perubahan Nomor Telepon` (`badge-warning`) | `[Larisin] Kode Verifikasi (OTP) Perubahan Nomor Telepon: {{otp}} ...` |
| `CRITICAL_OPERATION` | `AuthService` (Step-Up), `BankAccountService` | `Otorisasi Keamanan Akun (Step-Up OTP)` (`badge-danger`) | **Fallback ke `REGISTRATION`!** (Belum ada `case 'CRITICAL_OPERATION'` di `getDefaultSubject()`) |

### 3.3 Proteksi Self-DoS pada `resendOtp()`

`OtpService.resendOtp()` secara sengaja langsung mendelegasikan ke `this.sendOtp(...)` **tanpa** menghapus `otp:data:{identifier}:{purpose}` terlebih dahulu. Dengan demikian, apabila permintaan kirim ulang ditolak karena lockout, cooldown 60 detik, atau kuota 5/jam, OTP valid yang sebelumnya sudah diterima pengguna tetap berlaku hingga masa 5 menit berakhir.

---

## 4. Matriks Edge Cases, Kegagalan & Rollback

| Skenario / Edge Case | HTTP Status | `error.code` | `error.details` | Perilaku Sistem |
|---|---|---|---|---|
| Akun sedang lockout saat `sendOtp` / `verifyOtp` / `resendOtp` | `403 Forbidden` | `OTP_LOCKED` | `{ remainingSeconds }` (fallback `900`) | Seluruh operasi OTP untuk `identifier` diblokir lintas semua `purpose` |
| Kirim ulang sebelum 60 detik berakhir | `400 Bad Request` | `OTP_COOLDOWN_ACTIVE` | `{ remainingSeconds }` | OTP lama tetap valid di Redis (Self-DoS dicegah) |
| Permintaan OTP ke-6 dalam 1 jam | `400 Bad Request` | `OTP_HOURLY_LIMIT_EXCEEDED` | `{ remainingSeconds }` (fallback `3600`) | Kuota 5/jam berlaku lintas semua `purpose` untuk `identifier` tersebut |
| OTP sudah > 5 menit atau belum pernah diminta | `400 Bad Request` | `OTP_EXPIRED_OR_NOT_FOUND` | — | Pengguna harus meminta OTP baru |
| Kode OTP salah (percobaan ke-1 s/d ke-4) | `400 Bad Request` | `OTP_INVALID_CODE` | `{ remainingAttempts }` (`4..1`) | Counter `attempts` bertambah; sisa TTL dipertahankan |
| Kode OTP salah pada percobaan ke-5 | `400 Bad Request` | `OTP_MAX_ATTEMPTS_EXCEEDED` | `{ remainingAttempts: 0, lockoutSeconds: 900 }` | `otp:data` dihapus; `otp:lockout` diset 900 detik |
| Request ke `/notifications/otp/*` tanpa header `x-internal-key` valid | `401 Unauthorized` | `UNAUTHORIZED` | — | Ditolak `InternalAuthGuard` sebelum menyentuh `OtpService` |
| Request ke `/notifications/otp/*` > 5x dalam 60 detik dari IP sama | `429 Too Many Requests` | `TOO_MANY_REQUESTS` | — | Ditolak `ThrottlerGuard` (level controller) |
| Klien mengirim `channel: 'WHATSAPP'` | `200 OK` | — | — | Field `channel` diabaikan; `OtpService` selalu mengirim via `NotificationChannel.EMAIL` |

> [!WARNING] Implementation Note: Temuan Audit Keamanan Kritis (P0) pada `OtpService`
> 1. **Unguarded Plaintext OTP Logging (`otp.service.ts:111`)**: Baris `this.logger.log(\`[DEV/PREVIEW OTP] Sent OTP for \${identifier} (\${purpose}): \${otp}\`)` **tidak dibungkus guard `process.env.NODE_ENV !== 'production'`**. Meskipun field return `devOtp` sudah dilindungi guard production, kode OTP 6-digit plaintext tetap bocor ke seluruh log produksi (stdout / Docker / Cloud Logging).
> 2. **Plaintext OTP Tersimpan Permanen di PostgreSQL**: `OtpService.sendOtp()` memanggil `NotificationService.createAndDispatch()` dengan `userId: 'unregistered'` dan `body` yang memuat kode OTP plaintext secara utuh di tabel `notifications`.
> 3. **Hardcoded Fallback `OTP_SECRET_SALT`**: Jika env `OTP_SECRET_SALT` tidak diset, kode diam-diam memakai string statis `'larisin-security-otp-salt-2026'` (berisiko jika kebocoran Redis terjadi di produksi). Hal serupa berlaku pada `INTERNAL_SERVICE_KEY` di `InternalAuthGuard`.
> 4. **Missing Subject Case untuk `CRITICAL_OPERATION`**: `EmailTemplateService.getDefaultSubject()` belum memiliki `case 'CRITICAL_OPERATION'`, sehingga email Step-Up OTP untuk penambahan rekening bank dan operasi kritis memakai subject default **`Pendaftaran Akun`** alih-alih **`Otorisasi Keamanan (Step-Up)`**.

---

## 5. Concurrency & Race Conditions

1. **Non-Atomic Read-Modify-Write pada `verifyOtp()` (Brute-Force Race)**:
   - Saat verifikasi gagal, `OtpService` menjalankan pola `GET` → parse JSON → `attempts + 1` → `TTL` → `SETEX`.
   - Jika penyerang mengirimkan 10 request `verifyOtp` secara serentak dalam milidetik yang sama, beberapa request dapat membaca `attempts: 0` secara bersamaan sebelum penulisan selesai, sehingga melewati batas 5 percobaan sebelum lockout aktif.
   - **Rekomendasi Remediasi**: Pindahkan counter `attempts` ke key terpisah dengan perintah atomik `INCR` atau gunakan Lua script Redis atomik untuk cek + inkremen + lockout.
2. **Non-Atomic Hourly Counter Initialization**:
   - Pada `sendOtp()`, `if (!hourlyCount) set(hourlyKey, '1', 3600); else incr(hourlyKey);` tidak atomik; dua request paralel pada percobaan pertama bisa menimpa nilai `'1'` alih-alih menjadi `'2'`. Gunakan `INCR` lalu `EXPIRE` saat hasil `=== 1`.
3. **Cooldown vs Lockout Race**:
   - `sendOtp()` menuliskan `otp:data`, `otp:cooldown`, dan `otp:hourly` dalam 3 perintah terpisah tanpa Redis transaction/pipeline.

---

## 6. Observability, Audit & Domain Events

- **Logging**:
  - `OtpService` hanya memiliki 1 baris log eksplisit pada baris 111 (`[DEV/PREVIEW OTP] ...`, yang wajib dibatasi non-production).
  - Jejak pengiriman email tercatat di `notifications` (`userId: 'unregistered'`, `type: USER_EMAIL_VERIFICATION`) dan `notification_deliveries`.
- **Audit Lintas Modul**:
  - Pencatatan audit keamanan (`OTP_REQUESTED`, `LOGIN_OTP_SUCCESS`, dll.) dilakukan oleh modul pemanggil (`AuthModule` via `SecurityAuditService` dan `VendorModule` via `ShopAuditPublisher`), bukan oleh `OtpService`.
- **Domain Events**:
  - `OtpService` **tidak memancarkan** maupun **mendengarkan** event `EventEmitter2` (listener lama `@OnEvent('auth.otp_requested')` di `NotificationListener` berstatus *dormant*).

---

## 7. Referensi Silang

- Kontrak HTTP Internal OTP: [Internal OTP API](../30-api-reference/internal-otp-api.md)
- Kontrak DI Pemanggil `OtpService`: [Internal DI & Events](../30-api-reference/internal-di-and-events.md)
- Katalog Error Codes OTP: [Error Codes](../30-api-reference/error-codes.md)
- Alur Login & 2FA Pemanggil di User Module: [Login Password & OTP](../../user-module/20-business-flows/login-password-and-otp.md)
- Alur Step-Up OTP di Vendor Module: [Bank Accounts & Cooling-Off](../../vendor-module/20-business-flows/bank-accounts-and-cooling-off.md) · [Withdrawals & IRIS Payout](../../vendor-module/20-business-flows/withdrawals-and-iris-payout.md)
- Keputusan Arsitektur Mesin OTP: [ADR-0004 Redis-Backed OTP Security Engine](../90-decisions/ADR-0004-redis-backed-otp-security-engine.md)
