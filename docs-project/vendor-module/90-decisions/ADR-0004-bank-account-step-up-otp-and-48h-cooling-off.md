---
title: "ADR-0004: Entitas Khusus ShopBankAccount, Step-Up OTP via OtpService & Cooling-Off 48 Jam"
module: vendor-module
doc_type: adr
status: accepted
owner: "@security-team"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/vendor/service/bank-account.service.ts
  - src/modules/vendor/controller/bank-account.controller.ts
  - src/modules/vendor/controller/admin.bank-account.controller.ts
  - src/modules/vendor/dto/bank-account.dto.ts
  - src/prisma/vendor/schema.prisma
---

# ADR-0004: Entitas Khusus `ShopBankAccount`, Step-Up OTP via `OtpService` & Cooling-Off 48 Jam

---

## Context and Problem Statement

Pada skema awal, data rekening bank penjual disimpan sebagai tiga kolom datar di tabel `shops` (`shops.bankCode`, `shops.bankAccountNumber`, `shops.bankAccountName`). Desain tersebut menyimpan tiga kelemahan besar terhadap risiko *Account Takeover (ATO)* dan operasional merchant:

1. **Vektor Pengambilalihan Dana**: Jika penyerang berhasil mengakses sesi akun toko dan langsung mengganti kolom `shops.bankAccountNumber` via `PATCH /vendors/:shopId`, penyerang dapat segera menguras seluruh saldo dompet tanpa jeda waktu deteksi.
2. **Simulasi OTP Hardcoded**: Implementasi awal `BankAccountService.verifyOtp()` sempat menggunakan pemeriksaan `otp !== '123456'`, yang sama sekali tidak memberikan perlindungan autentikasi dua faktor riil.
3. **Ketiadaan Multi-Rekening & Jejak Audit**: Penjual skala menengah membutuhkan lebih dari satu rekening bank cadangan sekaligus riwayat siapa, kapan, dan dari IP mana rekening ditambahkan, dijadikan utama, dinonaktifkan, atau diblokir oleh Admin.

---

## Decision Drivers

- **Anti-Account Takeover (ATO)**: Penambahan rekening baru wajib diverifikasi via Step-Up OTP riil ke email pemilik toko dan ditahan sementara (*cooling-off*) di produksi agar pemilik asli sempat membatalkan rekening asing.
- **Auditabilitas Forensik**: Setiap mutasi status rekening bank harus tercatat permanen beserta IP address dan peran pelaku.
- **Privasi Data Bank**: Nomor rekening pada tampilan vendor tidak boleh diekspos utuh, cukup 4 digit terakhir (`***XXXX`).
- **Fleksibilitas Terkontrol**: Penjual dapat menyimpan beberapa rekening cadangan tetapi dibatasi agar tidak disalahgunakan sebagai sarana *account cycling*.

---

## Considered Options

- **Opsi 1**: Mempertahankan kolom tunggal `shops.bank*` dan hanya menambah validasi `ShopOwnershipGuard` di `PATCH /vendors/:shopId`.
- **Opsi 2**: Memisahkan entitas `ShopBankAccount` tanpa *cooling-off period* (langsung `READY` setelah OTP).
- **Opsi 3**: **Entitas Khusus `ShopBankAccount` (maksimal 3 rekening aktif)** menggantikan `shops.bank*` (*deprecated*), **Step-Up OTP riil via `OtpService` (`OtpPurpose.WITHDRAWAL`)**, **48-Hour Cooling-Off Period (`ACTIVE` → `READY`) di `NODE_ENV=production`**, dan **Tabel Audit `BankAccountChangeLog`**.

---

## Decision Outcome

Opsi terpilih: **Opsi 3 — Entitas `ShopBankAccount` + Step-Up OTP `OtpService` + 48h Cooling-Off + `BankAccountChangeLog`**.

### Detail Implementasi Berjalan

1. **Entitas `ShopBankAccount` (Maksimal 3 Rekening Aktif)**:
   - Menggantikan kolom `shops.bankCode`, `shops.bankAccountNumber`, `shops.bankAccountName` (yang kini ditandai *deprecated* untuk kompatibilitas registrasi awal).
   - `BankAccountService.addBankAccount()` membatasi maksimal **3 rekening** non-`INACTIVE` dan non-`BLOCKED` per toko, menolak duplikasi `(shopId, bankCode, bankAccountNumber)`, dan melarang penghapusan rekening yang masih terikat pada tiket `Withdrawal` aktif (`409 Conflict`).
   - Pada tampilan vendor (`GET /api/v1/vendors/:shopId/bank-accounts`), nomor rekening otomatis disamarkan menjadi `***XXXX`.
2. **Step-Up OTP via `OtpService` (`OtpPurpose.WITHDRAWAL`)**:
   - Saat rekening baru ditambahkan, status awal adalah `PENDING_VERIFICATION` dan sistem langsung memanggil `otpService.sendOtp({ identifier: userInfo.email, purpose: OtpPurpose.WITHDRAWAL })`.
   - Verifikasi melalui `POST /api/v1/vendors/:shopId/bank-accounts/:id/verify-otp` memanggil `otpService.verifyOtp()` secara *timing-safe* dengan *rate limiting* dan *lockout* Redis (menggantikan sepenuhnya kode hardcoded `'123456'`).
3. **48-Hour Cooling-Off Period & Lazy Promotion**:
   - Di lingkungan `NODE_ENV=production`, setelah OTP valid, status menjadi **`ACTIVE`** dengan `activeAt = NOW + 48 jam` (`freezePeriodHours: 48`). Rekening belum bisa dijadikan utama (`setPrimary`) ataupun dipakai menarik dana (`WithdrawalService` hanya menerima status `READY`).
   - Di lingkungan non-produksi (`NODE_ENV !== 'production'`), rekening langsung menjadi `READY` (`freezePeriodHours: 0`) agar pengujian QA/dev tidak terhambat.
   - Metode `promoteActiveToReady()` dipanggil secara *lazy* pada setiap `getBankAccounts()` untuk mempromosikan rekening `ACTIVE` yang telah melewati `activeAt` menjadi `READY`.
4. **Audit Trail `BankAccountChangeLog` & Anti-Fraud Flagging**:
   - Seluruh aksi (`ADDED`, `OTP_VERIFIED`, `SET_PRIMARY`, `DEACTIVATED`, `BLOCKED_BY_ADMIN`) direkam ke tabel `bank_account_change_logs` beserta `ipAddress` dan `metadata`.
   - `getAdminFlaggedBankAccounts()` menandai rekening yang ditambahkan dalam 48 jam terakhir untuk pemantauan anti-fraud.

### Positive Consequences

- Risiko pencurian dana via pengambilalihan akun turun drastis karena penyerang harus melewati Step-Up OTP email **dan** jendela *cooling-off* 48 jam.
- Izin mutasi rekening (`wallet:bank:manage`) eksklusif milik `Vendor Owner` (terlarang dimasukkan ke peran kustom maupun staf keuangan).
- Jejak audit lengkap memudahkan investigasi sengketa dan forensik keamanan.

### Negative Consequences

- Penjual sah di produksi yang ingin mengganti rekening bank harus menunggu 48 jam sebelum dapat menarik saldo ke rekening baru.
- Migrasi transisi masih menyisakan kolom legacy `shops.bank*` dan *legacy fields* pada `CreateWithdrawalDto` sehingga perlu kedisiplinan agar fitur baru hanya mengandalkan `ShopBankAccount`.

> [!WARNING] Implementation Note
> Terdapat dua *security & implementation gap* aktif di kode berjalan yang dicatat untuk remediasi prioritas tinggi:
> 1. **`AdminBankAccountController` (`src/modules/vendor/controller/admin.bank-account.controller.ts`) saat ini belum memiliki `@UseGuards(JwtAuthGuard, PermissionsGuard)` dan `@RequirePermissions(...)`** (sehingga `req.user?.id` jatuh ke fallback `'sys-admin'`). Endpoint `/api/v1/admin/shops/:shopId/bank-accounts`, `/api/v1/admin/shops/bank-accounts/flagged`, dan `PUT /api/v1/admin/shops/:shopId/bank-accounts/:id/block` wajib segera diproteksi guard admin.
> 2. **`BankAccountController.resendOtp()` (`POST /api/v1/vendors/:shopId/bank-accounts/:id/resend-otp`) masih berupa stub** yang hanya mengembalikan `{ message, data: { canResendAt } }` tanpa benar-benar memanggil `OtpService.sendOtp()`.

---

## Pros and Cons of the Options

### Opsi 1: Kolom Tunggal `shops.bank*` + `ShopOwnershipGuard`

- **Pro**: Tidak membutuhkan tabel atau endpoint baru.
- **Kontra**: Tidak mendukung multi-rekening, tidak ada OTP/cooling-off, dan tidak memiliki audit log mutasi rekening.

### Opsi 2: `ShopBankAccount` + OTP Tanpa Cooling-Off 48 Jam

- **Pro**: Pengalaman ganti rekening instan di produksi.
- **Kontra**: Jika email dan akun toko sama-sama tersusupi (*full ATO*), saldo toko dapat langsung dikuras dalam hitungan menit tanpa kesempatan mitigasi.

### Opsi 3: `ShopBankAccount` + `OtpService` + 48h Cooling-Off + `BankAccountChangeLog` (Terpilih)

- **Pro**: Standar keamanan fintech e-commerce (Tokopedia/Shopee); memberi jendela mitigasi 48 jam terhadap ATO; jejak forensik lengkap; tetap ergonomis di dev (`NODE_ENV !== 'production'`).
- **Kontra**: Tambahan friksi 48 jam bagi merchant produksi saat mendaftarkan rekening baru.
