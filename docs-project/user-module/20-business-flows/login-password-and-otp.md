---
title: Alur Bisnis Login Kata Sandi & Login OTP (Dual-Login)
module: user-module
doc_type: explanation
status: stable
owner: "@team-identity"
last_reviewed: 2026-12-07
source_of_truth:
  - src/modules/auth/service/password-auth.service.ts
  - src/modules/auth/service/otp-auth.service.ts
  - src/modules/auth/service/brute-force-protection.service.ts
  - src/modules/auth/auth.controller.ts
  - src/modules/auth/dto/login.dto.ts
  - src/modules/auth/dto/otp.dto.ts
  - src/modules/auth/session/auth-claims.service.ts
  - src/modules/auth/session/security-audit.service.ts
---

# Alur Bisnis Login Kata Sandi & Login OTP (Dual-Login)

Dokumen ini menjelaskan mekanisme autentikasi **Dual-Login** pada Larisin: masuk menggunakan **Email + Kata Sandi** (*Password Authentication*) atau **OTP Tanpa Kata Sandi** (*Passwordless OTP Login*). Alur ini mencakup mitigasi *timing attack*, proteksi *brute-force lockout*, **Adaptive 2FA** dengan bypass perangkat tepercaya (*Trusted Device*), optimasi *Single-Query Login*, serta perbedaan format respons untuk **Web (3-Cookie Model)** dan **Mobile**.

---

## 1. Konteks, Aktor & Prakondisi

- **Tujuan Bisnis**: Memberikan fleksibilitas masuk bagi pelanggan B2C (kata sandi atau OTP sekali pakai), sambil menegakkan keamanan dua faktor (2FA) bagi akun berhak istimewa (*Privileged Accounts*: Merchant Owner, Staff Toko, Admin Platform) agar pengambilalihan akun dapat dicegah.
- **Aktor Terlibat**:
  - **Customer**: Dapat login memakai kata sandi atau OTP tanpa kata sandi.
  - **Akun Privileged (`isPrivilegedAccount()`)**: mencakup Admin/Staf Platform (termasuk `CS`, `STAFF_PROMO`, dan pemilik global permission) serta seluruh akun Vendor Owner/Staff, termasuk role tenant preset/custom. Jika `ENFORCE_PRIVILEGED_2FA=true`, **dilarang** memakai login OTP tanpa kata sandi (`400 PRIVILEGED_2FA_REQUIRED`) dan wajib melewati verifikasi 2FA saat login kata sandi, kecuali perangkatnya telah terdaftar sebagai *Trusted Device*.
  - **Klien Web (`b2c-storefront`, `b2b-portal`)**: Menerima token dalam 3 cookie `HttpOnly` (`Set-Cookie`) tanpa eksposur token di body JSON.
  - **Klien Mobile (`x-client-type: mobile`)**: Menerima `accessToken`, `refreshToken`, `expiresIn: 900`, dan `trustedDevice` di dalam body JSON.
- **Prakondisi**:
  - Akun berstatus aktif (`isActive === true`) dan tidak dihapus (`deletedAt === null`).
  - Header `x-client-app` opsional: `'b2b-portal'` untuk Seller Center / Admin Portal (`aud: 'larisin:portal'`), atau default `'b2c-storefront'` (`aud: 'larisin:storefront'`).
  - Env `ENFORCE_PRIVILEGED_2FA`: jika `'true'`, mengaktifkan Adaptive 2FA dan memblokir passwordless login untuk akun privileged.

---

## 2. Diagram Alur (Sequence Diagram)

### 2.1 Login Kata Sandi + Adaptive 2FA (`POST /api/v1/auth/login`)

```mermaid
sequenceDiagram
    autonumber
    actor Client as Klien (Web / Mobile)
    participant Ctrl as AuthController
    participant Pwd as PasswordAuthService
    participant BF as BruteForceProtectionService
    participant Claims as AuthClaimsService (DB)
    participant Dev as TrustedDeviceService
    participant Otp as OtpService / AuthSessionStore
    participant Tok as TokenService
    participant Cookie as AuthCookieService

    Client->>Ctrl: POST /api/v1/auth/login { email, password, trustDevice?, deviceName? }
    Ctrl->>Pwd: authenticate(loginDto, app, meta)
    Pwd->>BF: assertNotLocked(normalizedEmail)
    alt Sedang Lockout (auth:lockout:{email} aktif)
        BF-->>Client: 403 ACCOUNT_LOCKED_OUT { remainingSeconds, lockoutMinutes }
    else Tidak Terkunci
        Pwd->>Claims: loadUserWithClaimsByEmail(normalizedEmail) (1 Query DB)
        alt User Tidak Ditemukan / Nonaktif
            Pwd->>Pwd: bcryptjs.compare(password, DUMMY_BCRYPT_HASH)
            Pwd->>BF: handleFailedAttempt(normalizedEmail)
            BF-->>Client: 401 UNAUTHORIZED (atau 403 ACCOUNT_LOCKED_OUT pada gagal ke-5)
        else User Ditemukan
            Pwd->>Pwd: bcryptjs.compare(password, user.password)
            alt Password Salah
                Pwd->>BF: handleFailedAttempt(normalizedEmail)
                BF-->>Client: 401 UNAUTHORIZED { remainingAttempts } / 403 ACCOUNT_LOCKED_OUT
            else Password Benar
                alt isPrivilegedUser && ENFORCE_PRIVILEGED_2FA === "true"
                    Pwd->>Dev: verifyDevice(user.id, deviceId, deviceToken, ip)
                    alt Perangkat Tepercaya Valid
                        Note right of Pwd: Bypass 2FA & catat audit TRUSTED_DEVICE_USED
                    else Perangkat Belum Tepercaya
                        par Simpan Pre-Auth & Kirim OTP
                            Pwd->>Otp: setPreAuth(email, { userId, passwordVerified: true }, 300s)
                        and
                            Pwd->>Otp: sendOtp({ identifier: email, purpose: LOGIN_2FA })
                        end
                        Ctrl-->>Client: 200 OK { requiresOtp: true, email }
                    end
                end
                par Post-Auth State Writes
                    Pwd->>BF: handleSuccess(normalizedEmail)
                and
                    Pwd->>Dev: registerDevice / reuse jika trustDevice=true
                and
                    Pwd->>Tok: issueTokens(claims, app)
                end
                alt Klien Web
                    Ctrl->>Cookie: write(res, app, tokens) + writeTrustedDevice (jika ada)
                    Ctrl-->>Client: 200 OK { user, requiresOtp: false, trustedDevice? }
                else Klien Mobile (x-client-type: mobile)
                    Ctrl-->>Client: 200 OK { user, accessToken, refreshToken, expiresIn: 900, trustedDevice? }
                end
            end
        end
    end
```

### 2.2 Login OTP Tanpa Kata Sandi & Penyelesaian 2FA

```mermaid
sequenceDiagram
    autonumber
    actor Client as Klien (Web / Mobile)
    participant Ctrl as AuthController
    participant OtpAuth as OtpAuthService
    participant Claims as AuthClaimsService (DB)
    participant Otp as OtpService
    participant Tok as TokenService

    Client->>Ctrl: POST /api/v1/auth/login-otp/request { email, channel? }
    Ctrl->>OtpAuth: requestLoginOtp(dto, meta)
    OtpAuth->>OtpAuth: bruteForce.assertNotLocked(email)
    OtpAuth->>Claims: loadUserWithClaimsByEmail(normalizedEmail)
    alt Email Tidak Terdaftar / Nonaktif
        OtpAuth-->>Client: 400 USER_NOT_FOUND
    else isPrivilegedUser && ENFORCE_PRIVILEGED_2FA === "true"
        OtpAuth-->>Client: 400 PRIVILEGED_2FA_REQUIRED
    else Customer / 2FA Tidak Diwajibkan
        OtpAuth->>Otp: sendOtp({ identifier: email, purpose: LOGIN_2FA })
        Ctrl-->>Client: 200 OK { email, maskedEmail, requiresOtp: true }
    end

    Note over Client,Ctrl: Langkah verifikasi ini dipakai baik oleh Passwordless Login maupun tahap ke-2 Privileged 2FA

    Client->>Ctrl: POST /api/v1/auth/login-otp/verify { email, otp, trustDevice?, deviceName? }
    Ctrl->>OtpAuth: verifyLoginOtp(dto, app, meta)
    OtpAuth->>OtpAuth: assertNotLocked & load user claims
    opt Privileged account with 2FA enforced
        OtpAuth->>OtpAuth: Require preAuth.passwordVerified && preAuth.userId === user.id
        OtpAuth-->>Client: 400 PRIVILEGED_2FA_REQUIRED jika preAuth tidak valid
    end
    OtpAuth->>Otp: verifyOtp({ identifier: email, otp, purpose: LOGIN_2FA })
    OtpAuth->>OtpAuth: clearPreAuth(email) setelah OTP valid
    par Opsional Trusted Device & Terbitkan Token
        OtpAuth->>OtpAuth: trustedDeviceService.registerDevice (jika trustDevice=true)
    and
        OtpAuth->>Tok: issueTokens(claims, app)
    end
    Ctrl-->>Client: 200 OK (Web: 3-Cookie + user JSON | Mobile: JSON tokens)
```

---

## 3. Tahapan Eksekusi & Aturan Bisnis

### 3.1 Optimasi Single-Query Login (`loadUserWithClaimsByEmail`)

Untuk menjaga latensi login tetap rendah pada trafik e-commerce tinggi, `AuthClaimsService.loadUserWithClaimsByEmail()` mengambil `User`, `profile.profileImage`, dan seluruh relasi `roles → role → permissions → permission` hanya dalam **1 query Prisma** (`USER_WITH_AUTH_RELATIONS_INCLUDE`), lalu merakit objek `SessionClaims` secara in-memory via `buildFromUser()`.

### 3.2 Mitigasi Timing Attack & Brute-Force Protection

1. **Constant-Time Password Verification**: Jika email tidak ditemukan atau akun tidak aktif, `PasswordAuthService` tetap menjalankan `bcryptjs.compare(password, DUMMY_BCRYPT_HASH)` sebelum melempar error. Tujuannya agar penyerang tidak dapat membedakan apakah email terdaftar atau tidak hanya dengan mengukur waktu respons server.
2. **Brute-Force Lockout (5x Gagal → Kunci 15 Menit)**:
   - Setiap kegagalan login kata sandi memanggil `BruteForceProtectionService.handleFailedAttempt(normalizedEmail)` yang menaikkan counter Redis `auth:attempts:{email}` (TTL 15 menit = `900 detik`).
   - Percobaan gagal ke-1 sampai ke-4 melempar `401 Unauthorized` (`UNAUTHORIZED`) dengan `error.details.remainingAttempts`.
   - Pada percobaan gagal ke-5 (`attempts >= 5`), Redis menulis `auth:lockout:{email} = "1"` dengan TTL `900 detik`, menghapus counter `auth:attempts:{email}`, dan melempar `403 Forbidden` (`ACCOUNT_LOCKED_OUT`) beserta `{ remainingSeconds: 900, lockoutMinutes: 15 }`.
   - Login sukses otomatis menghapus kedua key melalui `bruteForce.handleSuccess(normalizedEmail)`.

### 3.3 Adaptive 2FA & Trusted Device Bypass

- Predikat privileged bersumber dari `isPrivilegedAccount(primaryRole, global_permissions, tenant_permissions)` di `portal-policy.ts`; jangan menggantinya dengan daftar role hardcoded.
- Saat `ENFORCE_PRIVILEGED_2FA === 'true'`:
  - **Login Kata Sandi**: Sistem membaca `deviceId` dan `trustedDeviceToken` dengan urutan prioritas:
    1. Body DTO (`loginDto.deviceId`, `loginDto.trustedDeviceToken`), atau
    2. `meta` yang diekstrak `AuthController` dari header `x-device-id` / `x-device-token` (Mobile) atau cookie `trusted_device` (`${deviceId}:${rawToken}`, Web).
    - Jika `TrustedDeviceService.verifyDevice()` valid, tantangan OTP dilewati (**bypass 2FA**), audit `TRUSTED_DEVICE_USED` dicatat, dan sesi langsung diterbitkan.
    - Jika tidak valid/tidak ada, sistem menyimpan `preAuth:{email}` (TTL 300s) + mengirim OTP `LOGIN_2FA` secara paralel, lalu mengembalikan `200 OK` `{ requiresOtp: true, email }`.
  - **Login OTP Tanpa Kata Sandi (`POST /api/v1/auth/login-otp/request`)**: Langsung ditolak dengan **`400 Bad Request`** dan kode error **`PRIVILEGED_2FA_REQUIRED`**.
  - **Kirim Ulang dan Verifikasi**: `resendLoginOtp` dan `verifyLoginOtp` kembali memeriksa lockout, user aktif, status privileged, serta `preAuth.passwordVerified === true` dan `preAuth.userId === user.id` sebelum privileged account dapat menggunakan OTP.

### 3.4 Perilaku Web (3-Cookie) vs Mobile (`x-client-type: mobile`)

`AuthController` menentukan mode klien melalui fungsi `isMobileClient(request, body)`:

```ts
request.headers['x-client-type'] === 'mobile' ||
bodyRecord?.clientType === 'mobile' ||
Boolean(bodyRecord?.refreshToken)
```

| Aspek | Klien Web (B2C Storefront / B2B Portal) | Klien Mobile (`x-client-type: mobile`) |
|---|---|---|
| Pengiriman Access & Refresh Token | Ditulis ke 3 cookie `HttpOnly` via `AuthCookieService.write()` (`lrs_*_at`, `lrs_*_rt`, `lrs_*_sid`) | Dikembalikan dalam JSON `data.accessToken`, `data.refreshToken`, `data.expiresIn: 900` |
| Eksposur Token di JSON Body | `accessToken`, `refreshToken`, dan `trustedDevice.rawToken` selalu diredaksi; cookie trusted-device bersifat `HttpOnly` | Token sesi dan `trustedDevice.rawToken` ada di JSON body untuk disimpan di Keychain / Keystore |
| Cookie `trusted_device` | Ditulis sebagai cookie `HttpOnly` (`${deviceId}:${rawToken}`, 30 hari) jika `trustDevice: true` | Tidak menulis cookie; `data.trustedDevice` mengembalikan `{ deviceId, rawToken, deviceName }` |

### 3.5 Alias Endpoint Login OTP

Untuk menjaga kompatibilitas antarmuka klien lama dan baru, `AuthController` menyediakan dua path untuk setiap aksi login OTP:

- Request OTP: `POST /api/v1/auth/login-otp/request` atau `POST /api/v1/auth/request-login-otp`
- Verifikasi OTP: `POST /api/v1/auth/login-otp/verify` atau `POST /api/v1/auth/verify-login-otp`
- Kirim Ulang OTP: `POST /api/v1/auth/login-otp/resend` atau `POST /api/v1/auth/resend-login-otp`

---

## 4. Matriks Edge Cases, Kegagalan & Rollback

| Skenario / Edge Case | Perilaku Sistem | HTTP Status & `error.code` | Dampak / Rollback |
|---|---|---|---|
| Akun sedang terkunci oleh brute-force | `assertNotLocked()` memblokir sebelum query DB | `403 ACCOUNT_LOCKED_OUT` | `details: { remainingSeconds, lockoutMinutes }` |
| Email tidak ditemukan atau password salah (gagal ke-1 s/d ke-4) | Menjalankan dummy bcrypt jika user null; menaikkan counter gagal | `401 UNAUTHORIZED` | `details: { remainingAttempts }`; audit `LOGIN_PASSWORD_FAILED` dicatat |
| Gagal login kata sandi ke-5 kali | Mengaktifkan kunci `auth:lockout:{email}` selama 900 detik | `403 ACCOUNT_LOCKED_OUT` | Counter `auth:attempts:{email}` dihapus |
| Akun nonaktif (`isActive=false`) atau *soft-deleted* pada password login | `loadUserWithClaimsByEmail()` mengembalikan `null`; diperlakukan sama seperti kredensial salah | `401 UNAUTHORIZED` | Mencegah enumerasi status akun |
| Email belum terdaftar saat `login-otp/request` | Ditolak secara eksplisit oleh `OtpAuthService` | `400 USER_NOT_FOUND` | Tidak ada OTP dikirim |
| Akun privileged meminta, mengirim ulang, atau memverifikasi OTP tanpa alur password `preAuth` valid saat enforcement aktif | Ditolak sebelum OTP/token diterbitkan | `400 PRIVILEGED_2FA_REQUIRED` | Pengguna harus login lewat password dan menyelesaikan 2FA |
| OTP salah (< 5x) saat `login-otp/verify` | Counter percobaan OTP bertambah di `otp:data:{email}:LOGIN_2FA` | `400 OTP_INVALID_CODE` | `details: { remainingAttempts }` |
| OTP salah 5x saat `login-otp/verify` | Kunci `otp:lockout:{email}` diset 15 menit; audit `OTP_LOCKED_OUT` (`BLOCKED`) memicu `security.alert` | `400 OTP_MAX_ATTEMPTS_EXCEEDED` | Request OTP berikutnya menghasilkan `403 OTP_LOCKED` |
| User dinonaktifkan antara tahap kirim OTP dan `login-otp/verify` | `loadUserWithClaimsByEmail()` mengembalikan `null` setelah OTP valid | `401 UNAUTHORIZED` | Token tidak diterbitkan; `preAuth:{email}` telah dibersihkan |
| Klien mengirim `trustDevice: true` padahal perangkat sudah tepercaya | `PasswordAuthService` memverifikasi perangkat lama dan memakai ulang kredensial tanpa membuat entri duplikat | `200 OK` | Sliding TTL 30 hari diperpanjang di Redis |

Lockout password dicatat sebagai `ACCOUNT_LOCKED_OUT` (`BLOCKED`) oleh `BruteForceProtectionService`; kegagalan OTP mencapai batas dicatat sebagai `OTP_LOCKED_OUT` (`BLOCKED`) oleh `OtpAuthService`. `SecurityAuditService` memancarkan `security.alert` untuk kedua peristiwa tersebut. Pemeriksaan `preAuth` diterapkan pada request ulang dan verifikasi OTP akun privileged, bukan hanya pada request awal.

---

## 5. Concurrency & Race Conditions

1. **Login Ganda Paralel dengan Password Salah**:
   - Counter `auth:attempts:{email}` menggunakan perintah atomik Redis `INCR`. Permintaan paralel tetap terhitung akurat dan segera mengunci akun begitu mencapai `>= 5`.
2. **Parallel Post-Auth State Writes**:
   - Setelah kredensial terverifikasi, `PasswordAuthService` menjalankan `bruteForce.handleSuccess`, pendaftaran `trustedDevice` (opsional), dan `tokenService.issueTokens` secara paralel via `Promise.all()`. `TokenService.issueTokens` memastikan `storeRefreshToken` di Redis sudah selesai (`await`) sebelum token dikembalikan, sehingga request `/auth/refresh` yang langsung menyusul tidak mengalami *race condition*.
3. **Fire-and-Forget Audit Logging**:
   - Seluruh pemanggilan `securityAuditService.recordEvent()` pada alur login dijalankan non-blocking (`void ...catch(...)`) agar latensi login tidak bertambah oleh penulisan audit log di Redis.

---

## 6. Observability, Audit & Domain Events

- **Security Audit Log (`SecurityAuditAction` di `audit:user:{userId}` & `audit:auth:{email}`, maks 50 entri, TTL 30 hari)**:
  - `LOGIN_PASSWORD_FAILED` (`FAILED`): Email tidak ditemukan/nonaktif atau password salah.
  - `LOGIN_PASSWORD_SUCCESS` (`SUCCESS`): Login kata sandi berhasil menerbitkan sesi.
  - `OTP_REQUESTED` (`SUCCESS`): Permintaan OTP dengan `details.flow = 'PRIVILEGED_2FA'` (dari password login) atau `details.flow = 'PASSWORDLESS_LOGIN'` (dari login OTP).
  - `LOGIN_OTP_SUCCESS` (`SUCCESS`): Verifikasi OTP login berhasil menerbitkan sesi.
  - `TRUSTED_DEVICE_USED` (`SUCCESS`): Perangkat tepercaya berhasil melewati 2FA.
  - `TRUSTED_DEVICE_REGISTERED` (`SUCCESS`): Perangkat baru didaftarkan karena `trustDevice: true`.
- **Domain Events**:
  - Alur login tidak memancarkan domain event bisnis. (Lihat *Implementation Note* di atas mengenai status event `security.alert`).
- **Sinyal Monitoring Produksi**:
  - Rasio `LOGIN_PASSWORD_FAILED` terhadap `LOGIN_PASSWORD_SUCCESS` dan frekuensi respons `403 ACCOUNT_LOCKED_OUT` untuk mendeteksi serangan *credential stuffing*.
  - Latensi query `loadUserWithClaimsByEmail` di PostgreSQL.

---

## 7. Referensi Silang

- Kontrak API Autentikasi: [API Reference — Auth](../30-api-reference/auth.md)
- Pengelolaan Token & Sesi Setelah Login: [Session, Token Refresh & Logout](./session-token-refresh-logout.md)
- Detail Perangkat Tepercaya: [Trusted Device](./trusted-device.md)
- Katalog Error Codes: [Error Codes](../30-api-reference/error-codes.md)
- Integrasi Frontend B2C: [B2C Login Experience](../60-frontend-integration/b2c-login-experience.md)
