---
title: Alur Penarikan Dana Penjual & Pencairan Midtrans IRIS (Withdrawals & IRIS Payout)
module: vendor-module
doc_type: explanation
status: stable
owner: "@team-vendor"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/vendor/controller/withdrawal.controller.ts
  - src/modules/vendor/controller/admin.withdrawal.controller.ts
  - src/modules/vendor/service/withdrawal.service.ts
  - src/modules/vendor/service/withdrawal-cron.service.ts
  - src/modules/vendor/dto/withdrawal.dto.ts
  - src/modules/payment/service/payment.service.ts
  - src/modules/payment/controller/payment.controller.ts
  - src/modules/notification/service/notification.listener.ts
---

# Alur Penarikan Dana Penjual & Pencairan Midtrans IRIS (Withdrawals & IRIS Payout)

Dokumen ini menjelaskan mesin keamanan penarikan dana 4 lapis (*4-Layer Withdrawal Security Engine*), siklus hidup saldo beku (`frozenBalance`), rute persetujuan otomatis (*Express* <= Rp 10.000.000) vs tinjauan manual Admin (*Regular* > Rp 10.000.000), delegasi pencairan dana lintas modul ke Midtrans IRIS pada `PaymentModule` (termasuk potongan biaya transfer Rp 5.000 yang ditanggung vendor dan pengembalian 100% bruto bila gagal), serta pemantauan SLA per jam oleh `WithdrawalCronService`.

---

## 1. Konteks, Aktor & Prakondisi

- **Tujuan Bisnis**: Menyalurkan hasil penjualan dari `SellerWallet` ke rekening bank terdaftar secara aman, anti-smurfing, dan dapat diaudit, sambil menjaga likuiditas pengaman toko (buffer Rp 600.000) dan mendelegasikan integrasi gateway perbankan Midtrans IRIS sepenuhnya kepada `PaymentModule`.
- **Aktor Terlibat**:
  - **Vendor Owner / Keuangan Toko (`wallet:withdrawal:request`)**: Meminta Step-Up OTP (`POST /api/v1/wallets/withdrawals/otp/send`), mengajukan penarikan (`POST /api/v1/wallets/withdrawals`), memantau riwayat (`wallet:read`), dan membatalkan tiket `PENDING_REVIEW` (`PUT /api/v1/wallets/withdrawals/:withdrawalId/cancel`).
  - **Platform Finance Admin (`wallet:withdrawal:approve`)**: Meninjau tiket `PENDING_REVIEW`, menyetujui satuan (`PUT /api/v1/admin/withdrawals/:id/approve` atau `PUT /api/v1/wallets/withdrawals/:withdrawalId/approve`), menyetujui massal (`PUT /api/v1/admin/withdrawals/approve-all`), atau menolak (`PUT /api/v1/admin/withdrawals/:id/reject`).
  - **Sistem (`WithdrawalService`, `PaymentService`, Midtrans IRIS, `WithdrawalCronService`, `NotificationListener`)**: Menjalankan validasi 4 lapis, pembekuan saldo atomik, orkestrasi event payout, callback webhook `/api/v1/payments/webhook/iris`, dan pengingat SLA 6 jam (`admin.withdrawal_sla_reminder` `[Orphan — Belum Ada Listener]`).
- **Prakondisi**:
  - Saldo aktif (`SellerWallet.balance`) minimal **Rp 700.000** (Rp 600.000 buffer wajib + Rp 100.000 minimum tarik dana).
  - Rekening bank tujuan (`shopBankAccountId`) harus berstatus `READY` dan `isBlocked === false` (atau field legacy bank dikirim lengkap).
  - Penjual telah meminta kode 6 digit OTP tujuan `OtpPurpose.WITHDRAWAL` yang masih berlaku (5 menit).

---

## 2. Diagram Alur

### 2.1 State Machine Status Penarikan (`WithdrawalStatus`)

```mermaid
stateDiagram-v2
    [*] --> PROCESSING : "Express Path (Akumulasi Harian <= Rp 10.000.000) -> emit payout.initiate"
    [*] --> PENDING_REVIEW : "Regular Path (Akumulasi Harian > Rp 10.000.000)"

    PENDING_REVIEW --> CANCELLED : "Seller Cancel -> Refund 100% gross (CREDIT)"
    PENDING_REVIEW --> REJECTED : "Admin Reject -> Refund 100% gross (CREDIT)"
    PENDING_REVIEW --> PROCESSING : "Admin Approve / Approve-All -> emit payout.initiate"

    PROCESSING --> SUCCESS : "Event payout.completed (IRIS Webhook) -> frozenBalance -= gross, totalWithdrawn += gross"
    PROCESSING --> REJECTED : "Event payout.failed (IRIS Fail / Fail-Closed) -> Refund 100% gross (CREDIT)"
```

### 2.2 Sequence Diagram Penarikan 4 Lapis & Jembatan Event Midtrans IRIS

```mermaid
sequenceDiagram
    autonumber
    actor Seller as Vendor Owner
    participant Ctrl as WithdrawalController
    participant WSvc as WithdrawalService
    participant Otp as OtpService
    participant DB as PostgreSQL (Vendor DB)
    participant Evt as EventEmitter2
    participant Pay as PaymentService (PaymentModule)
    participant IRIS as Midtrans IRIS API / Webhook

    Seller->>Ctrl: POST /api/v1/wallets/withdrawals/otp/send { shopId }
    Ctrl->>WSvc: sendWithdrawalOtp(shopId, req.user.userId)
    WSvc->>Otp: sendOtp({ identifier: ownerEmail, purpose: WITHDRAWAL })
    Ctrl-->>Seller: 201 Created (OTP terkirim ke email, TTL 300s)

    Seller->>Ctrl: POST /api/v1/wallets/withdrawals { shopId, amount, shopBankAccountId, otpCode }
    Ctrl->>WSvc: createWithdrawal(dto)
    WSvc->>Otp: Lapis 1 — verifyOtp(ownerEmail, otpCode, WITHDRAWAL)
    WSvc->>DB: Lapis 2 — Cek tiket aktif (PENDING_REVIEW / PROCESSING) == null
    WSvc->>DB: Validasi ShopBankAccount (READY & !isBlocked), min Rp 100.000, hitung net = gross - Rp 5.000
    WSvc->>DB: BEGIN $transaction + SELECT * FROM seller_wallets WHERE shopId=$1 FOR UPDATE
    WSvc->>DB: Lapis 3 — Cek balance >= 600.000, amount <= balance - 600.000, & limit bulanan BASIC (5 Juta)
    WSvc->>DB: Lapis 4 — Agregasi harian (SUCCESS + PROCESSING + PENDING_REVIEW) vs Rp 10.000.000
    WSvc->>DB: balance -= gross, frozenBalance += gross, INSERT withdrawal + WalletTransaction(DEBIT)
    WSvc->>DB: COMMIT $transaction

    WSvc->>Evt: emit("vendor.withdrawal_requested")
    alt Express Path (Akumulasi Harian <= Rp 10.000.000)
        WSvc->>Evt: emit("payout.initiate", { amount: netAmount, grossAmount, disbursementFee: 5000, referenceNo: withdrawal.id })
        Evt->>Pay: handlePayoutInitiation(payload)
        Pay->>IRIS: createPayout(netAmount) (atau simulation / fail-closed guard)
        Pay->>Evt: emit("payout.queued", { withdrawalId, irisReferenceNo })
        Evt->>WSvc: handlePayoutQueued -> simpan referenceNumber = irisReferenceNo
        IRIS->>Pay: POST /api/v1/payments/webhook/iris (status: completed | failed)
        alt Webhook completed / done / successful
            Pay->>Evt: emit("payout.completed", { referenceNo, transactionId })
            Evt->>WSvc: handlePayoutCompleted -> status=SUCCESS, frozenBalance-=gross, totalWithdrawn+=gross
        else Webhook failed / rejected (atau error gateway)
            Pay->>Evt: emit("payout.failed", { referenceNo, reason })
            Evt->>WSvc: handlePayoutFailed -> status=REJECTED, frozenBalance-=gross, balance+=gross, CREDIT refund 100% gross
        end
    else Regular Path (Akumulasi Harian > Rp 10.000.000)
        Note right of WSvc: Status PENDING_REVIEW menunggu approval Finance Admin (SLA 1x24 Jam)
    end
    Ctrl-->>Seller: 201 Created { message, data: withdrawal }
```

---

## 3. Tahapan Eksekusi & Aturan Bisnis

### 3.1 Mesin Keamanan Penarikan 4 Lapis (4-Layer Withdrawal Security Engine)

Setiap pengajuan pada `WithdrawalService.createWithdrawal()` wajib lolos empat gerbang berurutan:

1. **Lapis 1 — OTP Gatekeeper**:
   - Memanggil `otpService.verifyOtp({ identifier: ownerEmail, otp: otpCode, purpose: OtpPurpose.WITHDRAWAL })`.
   - Sebelumnya, penjual meminta OTP via `POST /api/v1/wallets/withdrawals/otp/send`. Jika OTP salah atau kedaluwarsa, proses berhenti dengan `400 BAD_REQUEST`.
2. **Lapis 2 — Single Active Ticket**:
   - Memeriksa apakah toko masih memiliki tiket `Withdrawal` dengan status `PENDING_REVIEW` atau `PROCESSING`.
   - Jika ada, permintaan baru ditolak (`400 BAD_REQUEST`: *"Anda memiliki penarikan yang sedang diproses. Harap tunggu hingga selesai."*). Ini mencegah antrean tumpuk dan penyalahgunaan limit.
3. **Lapis 3 — Batas Minimum, Buffer Saldo Wajib & Limit Tier Bulanan**:
   - **Minimum Penarikan**: Rp 100.000 per transaksi (`minWithdrawal = 100000`).
   - **Deposito Wajib / Buffer Balance**: Saldo `SellerWallet.balance` wajib >= Rp 600.000 dan nominal penarikan tidak boleh melebihi `currentBalance - 600000`. Diperiksa **di dalam `$transaction`** setelah `SELECT * FROM "seller_wallets" WHERE "shopId" = $1 FOR UPDATE`.
   - **Limit Bulanan Tier `BASIC`**: Jika `wallet.tier === 'BASIC'` dan `monthlyWithdrawalLimit` terisi (default Rp 5.000.000), maka `monthlyWithdrawnAmount + amount <= monthlyWithdrawalLimit`. Toko bertier `VERIFIED` memiliki `monthlyWithdrawalLimit = null` (tanpa batas bulanan). *Catatan Kode Aktual*: validasi ini hanya memeriksa `wallet.tier` (tidak memeriksa `shop.verificationStatus`), rentan terhadap asimetri upgrade KYC satu arah, dan `monthlyWithdrawnAmount` belum pernah di-increment (lihat *Implementation Note* #4 & #6 di bawah).
4. **Lapis 4 — Routing & Anti-Smurfing Akumulasi Harian**:
   - Menghitung total nominal penarikan hari ini (`createdAt >= 00:00:00` hari berjalan) untuk status `SUCCESS`, `PROCESSING`, dan `PENDING_REVIEW`.
   - **Jalur Ekspres (`accumulatedToday + amount <= Rp 10.000.000`)**: Status awal langsung **`PROCESSING`** (`isAutoApprove = true`). Setelah DB commit, langsung memancarkan `payout.initiate` ke `PaymentModule`.
   - **Jalur Reguler (`accumulatedToday + amount > Rp 10.000.000`)**: Status awal **`PENDING_REVIEW`** (`isAutoApprove = false`). Masuk antrean verifikasi manual Finance Admin (SLA 1×24 jam) untuk mencegah *smurfing* (memecah penarikan besar menjadi beberapa transaksi kecil).

### 3.2 Siklus Hidup `frozenBalance` & Biaya Transfer Midtrans IRIS

- **Potongan Biaya IRIS (`MIDTRANS_IRIS_DISBURSEMENT_FEE`)**:
  - Default **Rp 5.000** (dibaca dari env `MIDTRANS_IRIS_DISBURSEMENT_FEE || '5000'`), **ditanggung sepenuhnya oleh penjual**.
  - `netAmount = grossAmount - fee`. Contoh: tarik Rp 500.000 → `grossAmount = 500.000`, `fee = 5.000`, nominal bersih yang ditransfer Midtrans IRIS ke rekening penjual = **Rp 495.000**.
- **Pembekuan Dana Saat Pengajuan**:
  - `SellerWallet.balance` berkurang sebesar `grossAmount` (`amount`).
  - `SellerWallet.frozenBalance` bertambah sebesar `grossAmount`.
  - Buku besar `WalletTransaction` mencatat `DEBIT` sebesar `grossAmount` dengan `referenceId = withdrawal.id` beserta rincian Gross, Biaya IRIS, dan Net pada kolom `description`.
- **Saat Pembatalan Penjual (`cancelWithdrawal`) atau Penolakan Admin (`rejectWithdrawal`)**:
  - Hanya berlaku untuk tiket berstatus **`PENDING_REVIEW`**.
  - Di dalam `$transaction`: status menjadi `CANCELLED` / `REJECTED`, `frozenBalance -= grossAmount`, `balance += grossAmount`, dan `WalletTransaction` mencatat `CREDIT` dengan `referenceId = cancel-withdrawal-{id}` atau `reject-withdrawal-{id}`.
- **Saat Admin Menyetujui (`approveWithdrawal` / `approveAllPendingWithdrawals`)**:
  - `approveWithdrawal()` menerima tiket dari status `PENDING_REVIEW` atau `PROCESSING`, memperbarui status menjadi `PROCESSING` + mencatat `processedBy`, `processedAt`, `referenceNumber`, `proofUrl`, lalu memancarkan `payout.initiate` **setelah transaksi DB commit** (*post-commit event emission* untuk menghindari race condition dengan handler asinkron IRIS).
  - `approveAllPendingWithdrawals()` (`PUT /api/v1/admin/withdrawals/approve-all`) melakukan iterasi seluruh tiket `PENDING_REVIEW` dan `PENDING` lalu memanggil `approveWithdrawal()` satu per satu.

### 3.3 Delegasi Midtrans IRIS ke `PaymentModule`

`VendorModule` **tidak pernah** menghubungi HTTP API Midtrans IRIS secara langsung dan **tidak memiliki** endpoint `/api/v1/webhooks/iris`. Seluruh integrasi IRIS didelegasikan ke `PaymentModule` melalui kontrak event:

1. **`payout.initiate` (`VendorModule` → `PaymentService.handlePayoutInitiation`)**:
   - **Fail-Closed Guard**: Jika konfigurasi IRIS tidak valid (`irisConfig.misconfigurationReason`), `PaymentService` langsung menolak simulasi diam-diam dan memancarkan `payout.failed` agar dana vendor otomatis dikembalikan 100%.
   - **Mode `simulation`**: Setelah delay 1.500 ms, memancarkan `payout.completed` (atau `payout.failed` bila `MIDTRANS_IRIS_SIMULATION_OUTCOME=failed`).
   - **Mode `sandbox` / `production`**: Memanggil `midtransService.createPayout(payload)` lalu memancarkan `payout.queued` membawa `irisReferenceNo`.
2. **`payout.queued` (`PaymentModule` → `WithdrawalService.handlePayoutQueued`)**:
   - Menyimpan `referenceNumber = payload.irisReferenceNo` pada tiket `Withdrawal` yang berstatus `PROCESSING` agar callback webhook IRIS kelak dapat mencocokkan tiket.
3. **Webhook IRIS (`POST /api/v1/payments/webhook/iris` di `PaymentController`)**:
   - Memverifikasi tanda tangan kriptografis melalui `verifyIrisWebhookSignature()`.
   - Status `completed` / `done` / `successful` → memancarkan `payout.completed` → `WithdrawalService.handlePayoutCompleted()` mengubah status ke `SUCCESS`, mengurangi `frozenBalance -= grossAmount`, menambah `totalWithdrawn += grossAmount`, serta memancarkan `withdrawal.completed` & `vendor.withdrawal_success`.
   - Status `failed` / `rejected` (atau kegagalan HTTP saat `createPayout`) → memancarkan `payout.failed` → `WithdrawalService.handlePayoutFailed()` mengubah status ke `REJECTED`, mengembalikan **100% `grossAmount`** dari `frozenBalance` kembali ke `balance` (tanpa potongan biaya IRIS), mencatat `WalletTransaction(CREDIT, referenceId: payout-failed-{id})`, dan memancarkan `vendor.withdrawal_failed`.

### 3.4 Pemantauan SLA Per Jam (`WithdrawalCronService`)

- Berjalan pada jadwal `@Cron(CronExpression.EVERY_HOUR)` (`src/modules/vendor/service/withdrawal-cron.service.ts`).
- Mengambil seluruh tiket `Withdrawal` berstatus `PENDING_REVIEW`, menghitung selisih jam `diffHours = Math.floor((now - createdAt) / 3_600_000)`.
- Setiap kelipatan 6 jam (`diffHours > 0 && diffHours % 6 === 0`), mencetak log peringatan dan memancarkan event `admin.withdrawal_sla_reminder` `[Orphan — Belum Ada Listener]` dengan payload `{ withdrawalId, shopName, amount, pendingHours }`.

> [!WARNING] Implementation Note
> Beberapa keterbatasan aktual pada kode berjalan yang perlu menjadi perhatian tim engineering & security:
>
> 1. **Missing `@RequirePermissions` pada `GET` & `Cancel` Withdrawal**: Pada `WithdrawalController` (`src/modules/vendor/controller/withdrawal.controller.ts` baris 81–84 dan 109–118), endpoint `GET /api/v1/wallets/withdrawals/:withdrawalId` dan `PUT /api/v1/wallets/withdrawals/:withdrawalId/cancel` **tidak** memiliki dekorator `@RequirePermissions(...)`. Khusus `GET :withdrawalId`, tidak ada pula pemeriksaan kepemilikan toko (potensi IDOR bila ID tiket diketahui pengguna lain yang login).
> 2. **Pembatasan Pemilik pada OTP & Cancel**: `sendWithdrawalOtp()` dan `cancelWithdrawal()` memeriksa `shop.userId !== requestingUserId` secara ketat, sehingga staf peran `Keuangan Toko` (meski punya izin `wallet:withdrawal:request`) tidak dapat meminta OTP penarikan atau membatalkan tiket `PENDING_REVIEW`—hanya `Vendor Owner` yang bisa.
> 3. **Orphan Event `admin.withdrawal_sla_reminder` `[Orphan — Belum Ada Listener]` & Tanpa Redis Lock pada Cron**: Event `admin.withdrawal_sla_reminder` dari `WithdrawalCronService` saat ini **belum memiliki listener `@OnEvent`** di seluruh repositori. Selain itu, `WithdrawalCronService.checkSlaWithdrawals()` **belum menggunakan Redis distributed lock**, sehingga pada deployment multi-replika, setiap instance akan menjalankan query dan memancarkan event SLA secara bersamaan.
> 4. **`monthlyWithdrawnAmount` Belum Di-increment**: Meskipun `createWithdrawal()` memvalidasi `monthlyWithdrawnAmount + amount <= monthlyWithdrawalLimit` untuk tier `BASIC`, tidak ada query di `createWithdrawal()` maupun `handlePayoutCompleted()` yang menambah nilai kolom `SellerWallet.monthlyWithdrawnAmount` atau mereset `currentMonthYear`.
> 5. **Race Condition Notifikasi Ganda (`withdrawal.completed` + `vendor.withdrawal_success`) & Email `SKIPPED` pada `vendor.withdrawal_requested`**: `handlePayoutCompleted()` memancarkan kedua event `withdrawal.completed` dan `vendor.withdrawal_success` sekaligus ke satu handler `NotificationListener` (`notification.listener.ts:506–507`); karena deduplikasi `redis.get` + `redis.set` tidak atomik (*TOCTOU race*), pemrosesan paralel memicu Prisma `P2002` unhandled rejection pada `idempotencyKey`. Selain itu, `vendor.withdrawal_requested` tidak menyertakan `userEmail` sehingga EMAIL diam-diam `SKIPPED` (dan dipetakan ke `VENDOR_WALLET_DISBURSEMENT`, bukan template `vendor-withdrawal-requested.hbs`). Lihat [Event Ingestion & Idempotent Dispatch](../../notification-module/20-business-flows/event-ingestion-and-idempotent-dispatch.md).
> 6. **Validasi Tier Hanya Cek `wallet.tier` (Rentan Asimetri KYC Satu Arah)**: `WithdrawalService.createWithdrawal()` (`src/modules/vendor/service/withdrawal.service.ts:208`) hanya memeriksa `wallet.tier === 'BASIC'` dan **tidak pernah** memeriksa `shop.verificationStatus` maupun `shop.status`. Karena `verifyShop()` dan `approveShop()` di `VendorService` hanya menaikkan `SellerWallet` satu arah (`BASIC` → `VERIFIED`) tanpa *optimistic locking* dan tidak pernah menurunkannya kembali pada `REJECT`/`ACTIVE_BASIC`/`SUSPENDED`, race condition KYC `APPROVE` + `REJECT` paralel dapat meninggalkan toko berstatus `REJECTED`/`ACTIVE_BASIC` namun tetap lolos menarik dana tanpa batas bulanan (`VERIFIED`). Lihat detail skenario race condition di [Alur Verifikasi KYC & Review Admin (Bagian 5)](./kyc-verification-and-admin-review.md#5-concurrency--race-conditions).

---

## 4. Matriks Edge Cases, Kegagalan & Rollback

| Skenario / Edge Case | Perilaku Sistem | HTTP Status & `error.code` | Dampak / Rollback |
|---|---|---|---|
| OTP salah / kedaluwarsa pada `createWithdrawal` | Ditolak pada Lapis 1 | `400 BAD_REQUEST` | Saldo & tiket tidak berubah |
| Toko masih punya tiket `PENDING_REVIEW` atau `PROCESSING` | Ditolak pada Lapis 2 | `400 BAD_REQUEST` | Saldo tidak dibekukan |
| Rekening `shopBankAccountId` masih `ACTIVE` (cooling-off) / `BLOCKED` | Ditolak sebelum transaksi | `400 BAD_REQUEST` | Tidak ada perubahan state |
| Nominal < Rp 100.000 atau `balance - amount < Rp 600.000` | Ditolak Lapis 3 | `400 BAD_REQUEST` | Transaksi di-rollback atomik |
| Konfigurasi Midtrans IRIS bermasalah di production | `PaymentService` fail-closed memancarkan `payout.failed` | Asynchronous event | `handlePayoutFailed` me-refund **100% `grossAmount`** ke `balance` + `CREDIT` ledger |
| Transfer IRIS gagal di bank tujuan (rekening tutup/salah) | Webhook IRIS memancarkan `payout.failed` | Asynchronous event | Status `REJECTED`, refund **100% `grossAmount`** + `CREDIT` ledger |
| Penjual membatalkan tiket yang sudah `PROCESSING` | Ditolak `cancelWithdrawal` (hanya `PENDING_REVIEW`) | `400 BAD_REQUEST` | Tidak bisa dibatalkan setelah masuk IRIS |
| Webhook IRIS `completed` dikirim dua kali (retry Midtrans) | `handlePayoutCompleted` hanya mencari `status === PROCESSING` | `200 OK` (di webhook) | Idempoten; `frozenBalance` & `totalWithdrawn` tidak diproses ulang |

---

## 5. Concurrency & Race Conditions

- **Pengajuan Penarikan Paralel pada Toko yang Sama**:
  - Di dalam `createWithdrawal()`, `SELECT * FROM "seller_wallets" WHERE "shopId" = ${shopId} FOR UPDATE` mengunci baris dompet selama validasi saldo, agregasi harian, pengurangan `balance`, penambahan `frozenBalance`, dan pembuatan `Withdrawal`.
  - Catatan: pemeriksaan Lapis 2 (*Single Active Ticket*) dijalankan **sebelum** masuk `$transaction`. Jika dua request datang paralel dengan OTP valid (walau `OtpService.verifyOtp` bersifat sekali pakai dan menghapus OTP secara atomik), OTP hanya akan lolos satu kali sehingga efektif memblokir duplikasi di Lapis 1.
- **Post-Commit Event Emission**: `payout.initiate` selalu dipancarkan **di luar** blok `$transaction` baik di `createWithdrawal()` maupun `approveWithdrawal()`. Hal ini menjamin saat `PaymentService` (terutama pada mode simulasi atau respons cepat) memancarkan `payout.queued`/`payout.completed`, baris `Withdrawal` berstatus `PROCESSING` sudah benar-benar ter-commit dan terlihat oleh transaksi pembaca berikutnya.

---

## 6. Observability, Audit & Domain Events

- **Event Dipancarkan oleh `WithdrawalService`**:
  - `vendor.withdrawal_requested`: didengarkan oleh `NotificationListener` (hanya `IN_APP` dengan tipe `VENDOR_WALLET_DISBURSEMENT`; **EMAIL `SKIPPED`** karena payload tidak mengirim `userEmail` — lihat [Event Ingestion & Idempotent Dispatch](../../notification-module/20-business-flows/event-ingestion-and-idempotent-dispatch.md)).
  - `payout.initiate`: didengarkan oleh `PaymentService.handlePayoutInitiation()` di `PaymentModule`.
  - `withdrawal.completed` & `vendor.withdrawal_success`: didengarkan oleh `NotificationListener` (email bukti transfer berhasil; berisiko *TOCTOU race* Prisma `P2002` karena dual-emit paralel).
  - `vendor.withdrawal_failed`: didengarkan oleh `NotificationListener` (email penolakan/kegagalan transfer & refund).
- **Event Dikonsumsi oleh `WithdrawalService`**:
  - `payout.queued`, `payout.completed`, `payout.failed` (dari `PaymentModule`).
- **Event Dipancarkan oleh `WithdrawalCronService`**:
  - `admin.withdrawal_sla_reminder` (saat ini *orphan event* tanpa listener).
- **Audit Buku Besar (`wallet_transactions`)**:
  - `DEBIT` saat pengajuan (`referenceId = withdrawal.id`), `CREDIT` saat refund gagal IRIS (`payout-failed-{id}`), `CREDIT` saat ditolak admin (`reject-withdrawal-{id}`), dan `CREDIT` saat dibatalkan penjual (`cancel-withdrawal-{id}`).

---

## 7. Referensi Silang

- Buku besar dompet, escrow & formula buffer Rp 600.000: [Alur Buku Besar Dompet Penjual & Penyelesaian Escrow](./wallet-ledger-and-escrow-settlement.md)
- Persyaratan rekening bank `READY` & cooling-off 48 jam: [Alur Rekening Bank Toko & Masa Pengamanan 48 Jam](./bank-accounts-and-cooling-off.md)
- Peningkatan limit tier `BASIC` → `VERIFIED`: [Alur Verifikasi KYC & Review Admin](./kyc-verification-and-admin-review.md)
- Batasan modul `VendorModule` vs `PaymentModule`: [Kebijakan Kanal, Diskon & Batas Lintas Modul](./channel-discount-and-cross-module-boundaries.md)
- Referensi API Penarikan Dana: [Referensi API Modul Vendor](../30-api-reference/README.md)
