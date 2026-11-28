---
title: "ADR-0003: Mesin Penarikan Dana 4 Lapis & Pendelegasian Eksekusi Midtrans IRIS ke PaymentModule"
module: vendor-module
doc_type: adr
status: accepted
owner: "@team-vendor"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/vendor/service/withdrawal.service.ts
  - src/modules/vendor/controller/withdrawal.controller.ts
  - src/modules/vendor/controller/admin.withdrawal.controller.ts
  - src/modules/vendor/service/withdrawal-cron.service.ts
  - src/modules/payment/controller/payment.controller.ts
  - src/modules/payment/service/payment.service.ts
---

# ADR-0003: Mesin Penarikan Dana 4 Lapis & Pendelegasian Eksekusi Midtrans IRIS ke `PaymentModule`

---

## Context and Problem Statement

Proses penarikan dana (*payout / disbursement*) adalah titik keluarnya uang riil dari rekening escrow platform ke rekening bank penjual. Terdapat dua masalah arsitektural utama yang harus dipecahkan secara simultan:

1. **Keamanan & Anti-Fraud Penarikan Dana**: Penarikan bernominal kecil membutuhkan pencairan cepat agar arus kas UMKM lancar, tetapi penarikan besar atau teknik pemecahan transaksi (*smurfing*, mis. menarik `Rp 9.000.000` berkali-kali dalam satu hari untuk menghindari review) harus ditahan untuk verifikasi manual tim Finance. Selain itu, biaya transfer antarbank Midtrans IRIS perlu ditanggung secara transparan tanpa merugikan platform.
2. **Batas Modul & Ketahanan Transaksi (*Separation of Concerns*)**: Jika `VendorModule` memanggil API HTTP Midtrans IRIS dan menangani webhook callback secara langsung (seperti pola lama `/api/v1/webhooks/iris`), kredensial payment gateway tersebar ke modul vendor, dan pemanggilan HTTP eksternal di dalam transaksi database akan menahan *row lock* PostgreSQL terlalu lama.

---

## Decision Drivers

- **Defense-in-depth anti-fraud**: Melindungi dana penjual dari pembajakan sesi, penarikan ganda, pelanggaran batas tier, dan *smurfing* harian.
- **Zero external HTTP inside DB transactions**: Transaksi Prisma `FOR UPDATE` harus selesai cepat sebelum komunikasi jaringan ke Midtrans IRIS berjalan.
- **Single Payment Gateway Boundary**: Seluruh kredensial Midtrans (Snap & IRIS), signature verification webhook, dan mode simulasi harus terpusat di `PaymentModule`.
- **Akuntansi biaya transfer yang adil**: Biaya disbursement IRIS ditanggung vendor saat sukses, namun jika transfer gagal, vendor harus menerima pengembalian 100% nominal gross.

---

## Considered Options

- **Opsi 1**: `VendorModule` memanggil Midtrans IRIS API secara sinkron di dalam `WithdrawalService.createWithdrawal()` dan menampung endpoint webhook `/api/v1/webhooks/iris` di `VendorModule`.
- **Opsi 2**: Semua penarikan dana selalu `PENDING_REVIEW` (manual review 100%) tanpa jalur ekspres.
- **Opsi 3**: **4-Layer Withdrawal Security Engine** di `VendorModule` + **Pendelegasian penuh eksekusi & webhook Midtrans IRIS ke `PaymentModule`** melalui event `EventEmitter2` pasca-commit (`payout.initiate` → `payout.queued` / `payout.completed` / `payout.failed`) + potongan biaya IRIS `Rp 5.000` ditanggung vendor.

---

## Decision Outcome

Opsi terpilih: **Opsi 3 — 4-Layer Withdrawal Engine + Delegasi Midtrans IRIS ke `PaymentModule` via `EventEmitter2`**.

### Detail Implementasi Berjalan

1. **4 Lapis Validasi Keamanan (`WithdrawalService.createWithdrawal`)**:
   - **Lapis 1 — Step-Up OTP Gatekeeper**: Memverifikasi 6 digit `otpCode` ke email pemilik toko melalui `OtpService.verifyOtp({ purpose: OtpPurpose.WITHDRAWAL })`.
   - **Lapis 2 — Single Active Ticket**: Menolak pengajuan jika toko masih memiliki tiket `Withdrawal` berstatus `PENDING_REVIEW` atau `PROCESSING`. Juga memvalidasi rekening tujuan berstatus `READY` dan `!isBlocked`.
   - **Lapis 3 — Minimal, Buffer & Limit Tier (di dalam `FOR UPDATE`)**: Minimal penarikan **`Rp 100.000`**, wajib menyisakan **Buffer Balance `Rp 600.000`**, dan untuk dompet tier `BASIC`, akumulasi bulanan tidak boleh melampaui `monthlyWithdrawalLimit` (`Rp 5.000.000`).
   - **Lapis 4 — Daily Anti-Smurfing Routing**: Menghitung agregasi `SUM(amount)` seluruh tiket hari ini (`SUCCESS`, `PROCESSING`, `PENDING_REVIEW`) ditambah pengajuan baru:
     - `<= Rp 10.000.000` → **Jalur Ekspres** (`status = PROCESSING`), langsung memancarkan `payout.initiate` pasca-commit.
     - `> Rp 10.000.000` → **Jalur Reguler** (`status = PENDING_REVIEW`), menunggu persetujuan tim Finance (`PUT /api/v1/admin/withdrawals/:id/approve`) dengan SLA 1×24 jam.
2. **Kalkulasi Biaya Transfer Midtrans IRIS (`MIDTRANS_IRIS_DISBURSEMENT_FEE`)**:
   - Default biaya **`Rp 5.000`** ditanggung vendor (`netAmount = grossAmount - fee`).
   - Saldo yang dipindahkan dari `balance` ke `frozenBalance` dan dicatat di `WalletTransaction` (`DEBIT`) adalah `grossAmount`, sedangkan nominal yang ditransfer via IRIS adalah `netAmount`.
   - Jika IRIS gagal (`payout.failed`), `Withdrawal` berubah menjadi `REJECTED` dan **100% `grossAmount`** dikembalikan dari `frozenBalance` ke `balance` beserta baris ledger `CREDIT` (`referenceId: payout-failed-${withdrawal.id}`).
3. **Delegasi Asinkron ke `PaymentModule`**:
   - Event `payout.initiate` dipancarkan **tepat setelah** `prisma.$transaction` selesai (*post-commit emission*) agar handler asinkron tidak membaca data yang belum di-commit.
   - `PaymentService` mengeksekusi Midtrans IRIS (mendukung mode `simulation`, `sandbox`, `production`) dan menerima callback webhook resmi di `POST /api/v1/payments/webhook/iris` (beserta health probe `GET /api/v1/payments/webhook/iris`), lalu memancarkan `payout.queued`, `payout.completed`, atau `payout.failed` kembali ke `WithdrawalService`.

### Positive Consequences

- Pemisahan tanggung jawab (*SoC*) bersih: `VendorModule` tidak memiliki dependensi HTTP maupun kredensial Midtrans IRIS.
- Kunci baris PostgreSQL (`FOR UPDATE`) hanya ditahan beberapa milidetik, bukan selama latensi jaringan bank/IRIS.
- UMKM menikmati pencairan otomatis untuk penarikan harian hingga Rp 10 juta, sementara transaksi besar dan pola *smurfing* terjaring otomatis oleh tim Finance.
- Pengujian lokal dapat berjalan deterministik menggunakan `MIDTRANS_IRIS_MODE=simulation` tanpa menyentuh API eksternal.

### Negative Consequences

- Karena `EventEmitter2` berjalan *in-process* tanpa *outbox table* persisten, crash proses server tepat di antara `COMMIT` database dan eksekusi handler `payout.initiate` dapat membuat tiket tertahan di `PROCESSING` sehingga memerlukan rekonsiliasi operasional.
- Penjual menanggung biaya transfer Rp 5.000 per penarikan (perlu dijelaskan transparan di UI sebelum submit).

> [!WARNING] Implementation Note
> Beberapa catatan implementasi aktual di kode berjalan perlu diperhatikan oleh maintainer:
>
> 1. `WithdrawalCronService` (`@Cron(CronExpression.EVERY_HOUR)`) memancarkan event `admin.withdrawal_sla_reminder` `[Orphan — Belum Ada Listener]` tiap kelipatan 6 jam untuk tiket `PENDING_REVIEW`, namun saat ini belum ada listener aktif pada `NotificationModule`.
> 2. Pada `WithdrawalController`, endpoint `GET /api/v1/wallets/withdrawals/:withdrawalId` dan `PUT /api/v1/wallets/withdrawals/:withdrawalId/cancel` belum memasang `@RequirePermissions` (meski `cancelWithdrawal` tetap memeriksa kepemilikan `shop.userId === userId`).
> 3. Pada `WithdrawalService.handlePayoutCompleted()` (`src/modules/vendor/service/withdrawal.service.ts` L625–631) maupun `createWithdrawal()`, `SellerWallet.monthlyWithdrawnAmount` belum di-increment dan `currentMonthYear` belum di-reset, sehingga limit bulanan tier `BASIC` (`Rp 5.000.000`) saat ini belum terakumulasi lintas penarikan.
> 4. **Asimetri Race Condition KYC `APPROVE`/`REJECT` pada Tier Dompet**: Pada Lapis 3 (`withdrawal.service.ts:208`), `WithdrawalService` hanya memeriksa `wallet.tier === 'BASIC'` dan **tidak pernah** memeriksa `shop.verificationStatus` maupun `shop.status`. Karena `verifyShop()` dan `approveShop()` belum memiliki *optimistic locking* dan hanya menaikkan `SellerWallet` satu arah (`BASIC` → `VERIFIED`) tanpa downgrade saat `REJECT`/`ACTIVE_BASIC`/`SUSPENDED`, race condition KYC paralel dapat meninggalkan toko `REJECTED`/`ACTIVE_BASIC` dengan dompet `VERIFIED` tanpa batas bulanan. Lihat [Alur Verifikasi KYC (Bagian 5)](../20-business-flows/kyc-verification-and-admin-review.md#5-concurrency--race-conditions) dan [Security Backlog](../40-security/security-controls.md).

---

## Pros and Cons of the Options

### Opsi 1: Panggilan IRIS Langsung & Webhook di `VendorModule`

- **Pro**: Alur kode linear dalam satu file service.
- **Kontra**: Melanggar batas modul; menahan koneksi DB saat API IRIS lambat; menduplikasi konfigurasi keamanan webhook Midtrans di dua modul.

### Opsi 2: 100% Manual Finance Review

- **Pro**: Kontrol manusia pada setiap transaksi keluar.
- **Kontra**: Menciptakan bottleneck operasional tim Finance dan pengalaman buruk bagi penjual UMKM yang menarik nominal kecil.

### Opsi 3: 4-Layer Engine + Delegasi Event-Driven ke `PaymentModule` (Terpilih)

- **Pro**: Aman dari *smurfing* & *double-spend*, bebas *DB lock starvation*, terisolasi bersih pada `PaymentModule`, dan mendukung simulasi lokal.
- **Kontra**: Memerlukan *runbook* rekonsiliasi jika terjadi crash pasca-commit pada event *in-process*.
