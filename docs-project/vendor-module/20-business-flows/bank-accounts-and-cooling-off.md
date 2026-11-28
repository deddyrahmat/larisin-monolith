---
title: Alur Rekening Bank Toko & Masa Pengamanan 48 Jam (Bank Accounts & Cooling-Off)
module: vendor-module
doc_type: explanation
status: stable
owner: "@team-vendor"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/vendor/controller/bank-account.controller.ts
  - src/modules/vendor/controller/admin.bank-account.controller.ts
  - src/modules/vendor/service/bank-account.service.ts
  - src/modules/vendor/dto/bank-account.dto.ts
  - src/modules/notification/service/otp.service.ts
---

# Alur Rekening Bank Toko & Masa Pengamanan 48 Jam (Bank Accounts & Cooling-Off)

Dokumen ini menjelaskan siklus hidup rekening bank pencairan toko (`ShopBankAccount`): batas maksimal 3 rekening aktif, hak akses eksklusif `wallet:bank:manage`, verifikasi Step-Up OTP via `OtpService`, masa pengamanan (*cooling-off period*) 48 jam pada lingkungan produksi untuk mencegah pembajakan pencairan (*account takeover fraud*), pencatatan log perubahan tak terubah (`BankAccountChangeLog`), penyamaran nomor rekening (`***XXXX`), serta mekanisme pemantauan dan pemblokiran oleh Admin.

---

## 1. Konteks, Aktor & Prakondisi

- **Tujuan Bisnis**: Melindungi dana toko apabila akun pemilik sempat dibobol. Meskipun penyerang berhasil mendaftarkan rekening baru, ia tetap harus melewati verifikasi Step-Up OTP ke email pemilik sah **dan** menunggu masa pengamanan 48 jam di produksi sebelum rekening dapat dijadikan rekening utama atau dipakai mencairkan saldo. Dalam jendela 48 jam tersebut, rekening muncul pada antrean *flagged* Admin untuk pemantauan anti-fraud.
- **Aktor Terlibat**:
  - **Vendor Owner (`wallet:bank:manage`)**: Satu-satunya peran toko yang diizinkan menambah, memverifikasi OTP, mengatur rekening utama (`set-primary`), dan menonaktifkan rekening bank.
  - **Keuangan Toko / Pemilik (`wallet:read`)**: Membaca daftar rekening bank yang sudah disamarkan (`***XXXX`) dan riwayat 20 log perubahan terakhir (`change-logs`).
  - **Platform Admin**: Melihat daftar rekening toko (tidak disamarkan), memantau rekening baru < 48 jam (`flagged`), dan memblokir rekening mencurigakan (`BLOCKED`).
- **Prakondisi**:
  - Pada `BankAccountController`: wajib `JwtAuthGuard` + `PermissionsGuard` dengan permission tenant-specific (`wallet:read` untuk GET, `wallet:bank:manage` untuk POST/PUT/DELETE).
  - Pemilik toko harus memiliki email valid pada `UserModule` (diambil melalui `vendorService.getUserInfo(shop.userId)`) sebagai tujuan pengiriman Step-Up OTP.

---

## 2. Diagram Alur

### 2.1 State Machine Status Rekening Bank (`BankAccountStatus`)

```mermaid
stateDiagram-v2
    [*] --> PENDING_VERIFICATION : "POST /vendors/:shopId/bank-accounts (Kirim OTP)"
    PENDING_VERIFICATION --> READY : "verify-otp di non-production (NODE_ENV !== 'production', freeze 0 jam)"
    PENDING_VERIFICATION --> ACTIVE : "verify-otp di production (NODE_ENV === 'production', activeAt = +48 jam)"
    ACTIVE --> READY : "Lazy promotion saat GET /bank-accounts setelah activeAt <= now"
    READY --> INACTIVE : "DELETE /:id (jika tidak ada withdrawal aktif)"
    ACTIVE --> INACTIVE : "DELETE /:id (jika tidak ada withdrawal aktif)"
    PENDING_VERIFICATION --> BLOCKED : "Admin PUT /:id/block"
    ACTIVE --> BLOCKED : "Admin PUT /:id/block"
    READY --> BLOCKED : "Admin PUT /:id/block"
```

### 2.2 Sequence Diagram Penambahan, Verifikasi OTP & Cooling-Off

```mermaid
sequenceDiagram
    autonumber
    actor Owner as Vendor Owner (wallet:bank:manage)
    participant Ctrl as BankAccountController
    participant Svc as BankAccountService
    participant DB as PostgreSQL (Vendor DB)
    participant Otp as OtpService (Notification)
    participant Redis as Redis Store

    Owner->>Ctrl: POST /api/v1/vendors/:shopId/bank-accounts { bankCode, bankAccountNumber, bankAccountName }
    Ctrl->>Svc: addBankAccount(shopId, dto, ipAddress)
    Svc->>DB: Cek count(status NOT IN [INACTIVE, BLOCKED]) < 3 & cek duplikasi
    Svc->>DB: $transaction -> shopBankAccount.create(PENDING_VERIFICATION, isPrimary = activeAccounts === 0) + bankAccountChangeLog.create(ADDED)
    Svc->>Otp: sendOtp({ identifier: ownerEmail, purpose: WITHDRAWAL, name })
    Otp->>Redis: SET otp:data:{email}:WITHDRAWAL (TTL 300s)
    Ctrl-->>Owner: 201 Created { data: { id, status: PENDING_VERIFICATION, message } }

    Owner->>Ctrl: POST /api/v1/vendors/:shopId/bank-accounts/:id/verify-otp { otp }
    Ctrl->>Svc: verifyOtp(shopId, accountId, otp, ipAddress)
    Svc->>Otp: verifyOtp({ identifier: ownerEmail, otp, purpose: WITHDRAWAL })
    alt NODE_ENV === "production"
        Svc->>DB: $transaction -> status = ACTIVE, verifiedAt = now, activeAt = now + 48 jam + log(OTP_VERIFIED)
        Ctrl-->>Owner: 200 OK { status: ACTIVE, freezePeriodHours: 48, activeAt }
    else NODE_ENV !== "production" (dev / staging)
        Svc->>DB: $transaction -> status = READY, verifiedAt = now, activeAt = now + log(OTP_VERIFIED)
        Ctrl-->>Owner: 200 OK { status: READY, freezePeriodHours: 0, activeAt }
    end

    Note over Owner,DB: Setelah 48 jam (di production), GET /bank-accounts memicu lazy promotion
    Owner->>Ctrl: GET /api/v1/vendors/:shopId/bank-accounts
    Ctrl->>Svc: getBankAccounts(shopId)
    Svc->>DB: promoteActiveToReady() -> UPDATE status = READY WHERE status = ACTIVE AND activeAt <= now
    Svc->>DB: findMany({ shopId, status: { not: INACTIVE } })
    Svc->>Svc: maskAccountNumber() -> "***XXXX"
    Ctrl-->>Owner: 200 OK { data: [ ...maskedAccounts ] }
```

---

## 3. Tahapan Eksekusi & Aturan Bisnis

### 3.1 Pendaftaran Rekening Bank (`POST /api/v1/vendors/:shopId/bank-accounts`)

1. **Batas Maksimal 3 Rekening Aktif**: Menghitung rekening toko yang berstatus selain `INACTIVE` dan `BLOCKED`. Jika `>= 3`, sistem menolak dengan `400 BAD_REQUEST` ("Maksimal 3 rekening bank tersimpan").
2. **Validasi Input & Duplikasi (`CreateBankAccountDto`)**:
   - `bankAccountNumber`: 6–20 digit angka murni (`/^[0-9]+$/`).
   - `bankAccountName`: 3–100 karakter.
   - Menolak jika kombinasi `(shopId, bankCode, bankAccountNumber)` sudah ada dengan status selain `INACTIVE` (`409 CONFLICT`).
3. **Pemetaan Nama Bank**: Kode bank dipetakan otomatis ke nama resmi (`BCA`, `MANDIRI`, `BNI`, `BRI`, `BSI`, `CIMB`, `PERMATA`, `DANAMON`, `JAGO`, `SEABANK`; kode lain memakai nilai `dto.bankCode` apa adanya).
4. **Penentuan Rekening Utama Pertama**: Jika `activeAccounts === 0`, rekening pertama otomatis diberi `isPrimary: true` (tetap dalam status `PENDING_VERIFICATION`).
5. **Audit & Step-Up OTP**:
   - Di dalam `$transaction`, membuat `ShopBankAccount` dan `BankAccountChangeLog` (`action: ADDED`, `performedBy: shopId`, `performedByRole: 'VENDOR'`, `ipAddress`).
   - Setelah commit, memanggil `otpService.sendOtp({ identifier: userInfo.email, purpose: OtpPurpose.WITHDRAWAL, name: userInfo.name })` (kode 6 digit, TTL 5 menit).

### 3.2 Verifikasi Step-Up OTP & Masa Pengamanan 48 Jam (`POST :id/verify-otp`)

- Memastikan rekening milik `shopId` yang benar dan berstatus `PENDING_VERIFICATION`.
- Memverifikasi 6 digit OTP melalui `otpService.verifyOtp({ identifier: ownerEmail, otp, purpose: OtpPurpose.WITHDRAWAL })`.
- **Perilaku Berbasis Lingkungan (`NODE_ENV`)**:
  - **Production (`process.env.NODE_ENV === 'production'`)**: `status` menjadi `ACTIVE`, `activeAt = now + 48 jam`, `freezePeriodHours: 48`. Selama 48 jam ini, rekening belum bisa dijadikan primary ataupun dipakai menarik dana.
  - **Development / Non-Production (`NODE_ENV !== 'production'`)**: `status` langsung menjadi `READY`, `activeAt = now`, `freezePeriodHours: 0` agar QA/developer dapat menguji penarikan dana tanpa menunggu 48 jam.
- Mencatat `BankAccountChangeLog` dengan aksi `OTP_VERIFIED`.

### 3.3 Lazy Promotion (`ACTIVE` → `READY`) & Masking Nomor Rekening

- Method `promoteActiveToReady()` menjalankan `updateMany({ where: { status: ACTIVE, activeAt: { lte: now } }, data: { status: READY } })`.
- Dipanggil otomatis secara *lazy* pada setiap pemanggilan `GET /api/v1/vendors/:shopId/bank-accounts` (dibungkus `try/catch` agar kegagalan promosi tidak memblokir pembacaan).
- Seluruh nomor rekening yang dikembalikan ke sisi vendor disamarkan oleh `maskAccountNumber()` menjadi format **`***XXXX`** (4 digit terakhir).

### 3.4 Mengatur Rekening Utama (`PUT :id/set-primary`) & Menonaktifkan (`DELETE :id`)

- **`set-primary`**:
  - Hanya mengizinkan rekening berstatus `READY`. Jika status `ACTIVE`, mengembalikan `400 BAD_REQUEST` dengan pesan waktu aktif (`Rekening dalam masa pengamanan (48 jam). Aktif pada: ...`).
  - Di dalam `$transaction`: mencabut `isPrimary: false` pada rekening utama lama, menandai rekening target `isPrimary: true`, dan mencatat `BankAccountChangeLog` (`SET_PRIMARY` dengan `metadata: { previousPrimary, newPrimary }`).
- **`deactivate`**:
  - Menolak rekening yang masih `PENDING_VERIFICATION` (`400 BAD_REQUEST`).
  - Memeriksa apakah ada `Withdrawal` dengan `shopBankAccountId === accountId` dan status dalam `['PENDING', 'PENDING_REVIEW', 'APPROVED', 'PROCESSING']`. Jika ada, menolak dengan `409 CONFLICT`.
  - Di dalam `$transaction`: mengubah `status` menjadi `INACTIVE`, mengisi `deactivatedAt = new Date()`, dan mencatat `BankAccountChangeLog` (`DEACTIVATED`).

### 3.5 Pemantauan Anti-Fraud & Pemblokiran Admin (`AdminBankAccountController`)

- `GET /api/v1/admin/shops/:shopId/bank-accounts`: Mengembalikan seluruh rekening bank toko (termasuk `INACTIVE`/`BLOCKED`) tanpa penyamaran nomor rekening.
- `GET /api/v1/admin/shops/bank-accounts/flagged`: Mengembalikan seluruh rekening yang dibuat dalam **48 jam terakhir** (`createdAt >= now - 48 jam`) beserta nama dan status toko.
- `PUT /api/v1/admin/shops/:shopId/bank-accounts/:id/block`: Di dalam `$transaction`, menetapkan `isBlocked: true`, `blockedReason: dto.reason`, `status: BLOCKED`, dan mencatat `BankAccountChangeLog` (`BLOCKED_BY_ADMIN`, `performedByRole: 'ADMIN'`).

> [!WARNING] Implementation Note
> Terdapat tiga celah/keterbatasan penting pada kode aktual yang wajib diketahui tim engineering dan keamanan:
> 1. **Kritis — `AdminBankAccountController` Tidak Memiliki Guard Autentikasi/Otorisasi**: File `src/modules/vendor/controller/admin.bank-account.controller.ts` saat ini **tidak** memasang `@UseGuards(JwtAuthGuard, PermissionsGuard)` maupun `@RequirePermissions(...)`. Selain itu, `getAdminBankAccounts()` dan `getAdminFlaggedBankAccounts()` mengembalikan nomor rekening **utuh tanpa masking**, dan `blockAccount()` memakai fallback `req.user?.id || 'sys-admin'`. Penguatan guard pada controller ini merupakan prioritas keamanan tinggi.
> 2. **Stub Endpoint `POST /api/v1/vendors/:shopId/bank-accounts/:id/resend-otp`**: Method `resendOtp()` di `BankAccountController` (baris 75–86) saat ini hanya mengembalikan JSON statis (`canResendAt: now + 60s`) **tanpa** memanggil `OtpService.sendOtp()` dan **tanpa** memvalidasi status rekening atau mencatat `BankAccountAction.OTP_SENT`.
> 3. **Tidak Ada Cron Job untuk `promoteActiveToReady()`**: Meskipun komentar kode menyebutkan `"To be called in a cron job or lazily"`, saat ini belum ada `@Cron` yang memanggil `promoteActiveToReady()`. Jika pemilik toko di lingkungan produksi langsung memanggil `POST /api/v1/wallets/withdrawals` atau `PUT /:id/set-primary` setelah 48 jam **tanpa** terlebih dahulu memuat `GET /bank-accounts`, status rekening di DB masih `ACTIVE` sehingga transaksi akan ditolak.

---

## 4. Matriks Edge Cases, Kegagalan & Rollback

| Skenario / Edge Case | Perilaku Sistem | HTTP Status & `error.code` | Dampak / Rollback |
|---|---|---|---|
| Staf `Keuangan Toko` mencoba menambah/verifikasi rekening bank | Tidak punya izin `wallet:bank:manage`; ditolak `PermissionsGuard` | `403 INSUFFICIENT_PERMISSION` | Tidak ada perubahan state |
| Toko sudah memiliki 3 rekening aktif/pending | Ditolak sebelum insert | `400 BAD_REQUEST` | Tidak ada rekening baru |
| Nomor rekening + bankCode duplikat (non-`INACTIVE`) | Ditolak pengecekan duplikasi | `409 CONFLICT` | Tidak ada rekening baru |
| `addBankAccount` sukses insert DB tetapi `otpService.sendOtp` gagal (mis. cooldown 60s) | Rekening sudah ter-commit `PENDING_VERIFICATION` karena `sendOtp` dipanggil di luar `$transaction` | `400 OTP_COOLDOWN_ACTIVE` (`BadRequestAppException`, `otp.service.ts:50`) | Record `PENDING_VERIFICATION` sudah tersimpan di DB (terhitung dalam kuota 3 rekening) |
| Kode OTP salah / kedaluwarsa saat `verify-otp` | Ditolak oleh `OtpService.verifyOtp` | `400 OTP_INVALID_CODE` / `400 OTP_EXPIRED_OR_NOT_FOUND` | Status rekening tetap `PENDING_VERIFICATION` |
| Menjadikan rekening `ACTIVE` (masih cooling-off) sebagai primary | Ditolak dengan pesan jam berakhirnya masa pengamanan | `400 BAD_REQUEST` | Rekening utama tidak berubah |
| Menonaktifkan rekening yang sedang dipakai withdrawal aktif | Ditemukan withdrawal `PENDING`/`PENDING_REVIEW`/`APPROVED`/`PROCESSING` | `409 CONFLICT` | Rekening tetap aktif hingga withdrawal selesai |
| Menonaktifkan rekening `PENDING_VERIFICATION` | Ditolak `deactivateAccount` | `400 BAD_REQUEST` | Rekening tidak bisa dihapus sampai diverifikasi (atau diblokir admin) |

---

## 5. Concurrency & Race Conditions

- **Pengubahan Rekening Utama (`setPrimary`)**: Dijalankan dalam `$transaction` (unset semua `isPrimary: true` lalu set target `isPrimary: true`), sehingga mencegah dua rekening utama aktif secara bersamaan dalam satu transaksi normal.
- **Pendaftaran Rekening Paralel pada Batas Kuota 3**: Karena pengecekan `count` dan pengecekan duplikat berada di luar `$transaction` tanpa row lock pada `Shop` dan tanpa *partial unique index* pada `(shopId, bankCode, bankAccountNumber)`, dua request `POST /bank-accounts` serentak dapat meloloskan rekening ke-4 atau nomor rekening kembar.
- **Berbagi Namespace OTP `WITHDRAWAL`**: Baik verifikasi rekening bank (`BankAccountService`) maupun penarikan dana (`WithdrawalService`) sama-sama menggunakan `OtpPurpose.WITHDRAWAL` (`otp:data:{ownerEmail}:WITHDRAWAL`). Jika pemilik meminta OTP rekening bank lalu segera meminta OTP penarikan dana dalam 60 detik, permintaan kedua akan terkena *OTP Cooldown* (`400 OTP_COOLDOWN_ACTIVE`, lihat [Kode Error Notification Module](../../notification-module/30-api-reference/error-codes.md)) atau menimpa kode OTP pertama.

---

## 6. Observability, Audit & Domain Events

- **Immutable Audit Trail (`bank_account_change_logs`)**:
  - Setiap perubahan menyimpan `shopId`, `bankAccountId`, `action` (`ADDED`, `OTP_VERIFIED`, `SET_PRIMARY`, `DEACTIVATED`, `BLOCKED_BY_ADMIN`), `performedBy`, `performedByRole` (`VENDOR` atau `ADMIN`), `ipAddress`, dan `metadata` JSON.
  - Dapat diakses oleh penjual melalui `GET /api/v1/vendors/:shopId/bank-accounts/change-logs` (20 catatan terbaru).
- **Domain Events**:
  - `BankAccountService` menyuntikkan `EventEmitter2` pada constructor, namun saat ini **belum memancarkan event domain apa pun**; pengiriman OTP ditangani langsung oleh `OtpService`.
- **Sinyal Monitoring**:
  - Pantau `GET /api/v1/admin/shops/bank-accounts/flagged` untuk mendeteksi penambahan rekening baru dalam 48 jam terakhir sebelum penarikan besar terjadi.
  - Pantau log warning `Failed lazy promotion of bank accounts:` pada `BankAccountService`.

---

## 7. Referensi Silang

- Penggunaan rekening `READY` pada pencairan dana: [Alur Penarikan Dana & Midtrans IRIS](./withdrawals-and-iris-payout.md)
- Detail Step-Up OTP lintas modul: [Alur Autentikasi Bertingkat (Step-Up OTP)](../../user-module/20-business-flows/step-up-authentication.md)
- Siklus hidup OTP & rate limiting di `NotificationModule`: [Siklus Hidup OTP & Rate Limiting](../../notification-module/20-business-flows/otp-lifecycle-and-rate-limiting.md) dan [Kode Error Notification Module](../../notification-module/30-api-reference/error-codes.md)
- Model Data `ShopBankAccount` & `BankAccountChangeLog`: [ERD & Kamus Data](../10-data-model/erd-and-data-dictionary.md)
- Referensi API Rekening Bank: [Referensi API Modul Vendor](../30-api-reference/README.md)
