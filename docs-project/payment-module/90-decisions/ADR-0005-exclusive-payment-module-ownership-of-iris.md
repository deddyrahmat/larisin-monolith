---
title: "ADR-0005: Kepemilikan Eksklusif Midtrans IRIS & Webhook di PaymentModule"
module: payment-module
doc_type: adr
status: accepted
owner: "@team-payment"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/payment/controller/payment.controller.ts
  - src/modules/payment/service/payment.service.ts
  - src/modules/payment/service/midtrans.service.ts
  - src/modules/vendor/service/withdrawal.service.ts
---

# ADR-0005: Kepemilikan Eksklusif Midtrans IRIS & Webhook di `PaymentModule`

## Context and Problem Statement

Proses pencairan saldo toko (*Seller Withdrawal*) berawal dan berakhir di domain **Vendor Module** (`SellerWallet`, `Withdrawal`, `WalletTransaction`), sedangkan komunikasi teknis perbankan keluar (HTTP API Midtrans IRIS, manajemen kunci Creator/Approver/Merchant Key, sanitasi format payload IRIS, serta verifikasi tanda tangan SHA-512 webhook asinkron) merupakan tanggung jawab infrastruktur **Payment Gateway**.

Jika `VendorModule` mengimpor langsung SDK `midtrans-client` dan membuka endpoint webhook IRIS sendiri, terjadi dua masalah arsitektural:

1. **Duplikasi Integrasi Gateway & Penyebaran Rahasia (*Secret Sprawl*)**: Kredensial Midtrans (`MIDTRANS_IRIS_*`), konfigurasi mode *fail-closed*, dan verifikasi kriptografis tersebar di dua modul berbeda.
2. **Kebocoran Tanggung Jawab Domain**: `VendorModule` menjadi terikat erat pada kontrak API vendor pihak ketiga (Midtrans IRIS), menyulitkan penggantian atau penambahan penyedia disbursement baru (misalnya Xendit/Flip/Oy!) di masa depan.

---

## Decision Drivers

- **Separation of Concerns (SoC)**: Seluruh komunikasi HTTP pihak ketiga Midtrans (baik Pay-In Snap/Core maupun Payout IRIS) dan seluruh webhook publiknya wajib tersentralisasi di `PaymentModule`.
- **Single Source of Truth untuk Endpoint Webhook**: Hanya satu rute webhook IRIS resmi yang didaftarkan di Midtrans IRIS Dashboard (`POST /api/v1/payments/webhook/iris` beserta *health probe* `GET /api/v1/payments/webhook/iris`).
- **Loose Coupling Antar-Modul**: `VendorModule` tetap fokus pada integritas *double-entry ledger* (`balance`, `frozenBalance`, `WalletTransaction`) dan berkomunikasi dengan `PaymentModule` hanya melalui kontrak event terstandarisasi.
- **Auditabilitas & Ketahanan Gagal**: Pembaruan status pencairan (`PROCESSING` → `SUCCESS` / `REJECTED` + pengembalian saldo otomatis) harus terjadi secara deterministik berdasarkan hasil akhir dari bank.

---

## Considered Options

- **Opsi 1 — `VendorModule` Memanggil SDK Midtrans IRIS & Menangani Webhook Secara Langsung**: Menaruh `MidtransIrisClient` dan controller webhook di `src/modules/vendor/`.
- **Opsi 2 — Panggilan Sinkron `VendorModule` → `PaymentService.createPayout` via DI Contract**: `VendorModule` menyuntikkan kontrak sinkron `PAYMENT_CONTRACT` saat admin menyetujui withdrawal.
- **Opsi 3 — Kepemilikan Eksklusif IRIS di `PaymentModule` dengan Orkestrasi Event `EventEmitter2`**: `PaymentModule` menjadi satu-satunya pemilik SDK IRIS dan endpoint `/api/v1/payments/webhook/iris`, sedangkan `VendorModule` dan `PaymentModule` bertukar 4 event terstruktur (`payout.initiate`, `payout.queued`, `payout.completed`, `payout.failed`).

---

## Decision Outcome

Opsi terpilih: **Opsi 3 — Kepemilikan Eksklusif IRIS di `PaymentModule` dengan Orkestrasi Event `EventEmitter2`**.

### Peta Alur Event Antar-Modul

```mermaid
sequenceDiagram
    autonumber
    participant VM as "VendorModule (WithdrawalService)"
    participant Bus as "EventEmitter2"
    participant PM as "PaymentModule (PaymentService & MidtransService)"
    participant IRIS as "Midtrans IRIS API"

    VM->>VM: Approve withdrawal -> status PROCESSING (commit DB)
    VM->>Bus: Emit payout.initiate (withdrawalId, referenceNo, grossAmount, fee, netAmount, bank...)
    Bus->>PM: @OnEvent('payout.initiate') handlePayoutInitiation()
    alt Mode Fail-Closed / API Error
        PM->>Bus: Emit payout.failed (referenceNo, status: FAILED, reason)
        Bus->>VM: @OnEvent('payout.failed') -> REJECTED + refund frozenBalance ke balance
    else Mode Sandbox / Production
        PM->>IRIS: irisCreatorClient.createPayouts(...)
        IRIS-->>PM: { payouts: [{ reference_no, status: queued }] }
        PM->>Bus: Emit payout.queued (withdrawalId, referenceNo, irisReferenceNo, status, autoApproved, mode)
        Bus->>VM: @OnEvent('payout.queued') -> simpan referenceNumber = irisReferenceNo
        Note over IRIS,PM: Callback Asinkron Pasca-Approval & Kliring Bank
        IRIS->>PM: POST /api/v1/payments/webhook/iris (Header: iris-signature)
        PM->>PM: verifyIrisWebhookSignature (Raw-Body SHA-512 timingSafeEqual)
        alt status in [completed, done, successful]
            PM->>Bus: Emit payout.completed (referenceNo, status: COMPLETED, transactionId)
            Bus->>VM: @OnEvent('payout.completed') -> SUCCESS + kurangi frozenBalance
        else status in [failed, rejected]
            PM->>Bus: Emit payout.failed (referenceNo, status: FAILED, reason)
            Bus->>VM: @OnEvent('payout.failed') -> REJECTED + kembalikan frozenBalance ke balance
        end
    end
```

Rute webhook publik pada `PaymentController`:

- `GET /api/v1/payments/webhook/iris` (`@SkipRateLimit()`): *reachability probe* Midtrans IRIS Dashboard → `{ status: 'ok', provider: 'midtrans-iris' }`.
- `POST /api/v1/payments/webhook/iris` (`@SkipRateLimit()`): penerima notifikasi status transfer IRIS dengan verifikasi raw-body SHA-512.

### Positive Consequences

- Zero dependency `midtrans-client` di `VendorModule`; jika kelak platform menambah penyedia payout lain, `VendorModule` tidak perlu diubah sama sekali selama kontrak 4 event `payout.*` dipertahankan.
- Respons endpoint approval admin di `VendorModule` tetap cepat dan bebas dari risiko *timeout* jaringan IRIS karena `payout.initiate` dipancarkan **setelah** transaksi DB `Withdrawal` di-commit.
- Korelasi antara `withdrawal.id` internal dan `irisReferenceNo` eksternal tersimpan bersih melalui event `payout.queued`, sehingga webhook IRIS (yang hanya membawa `reference_no` milik IRIS) dapat menemukan baris `Withdrawal` secara akurat via `OR: [{ id: referenceNo }, { referenceNumber: referenceNo }]`.

### Negative Consequences

- Karena `EventEmitter2` bersifat *in-memory* tanpa *durable outbox*, apabila proses Node.js mati tepat setelah transaksi DB `approveWithdrawal` commit namun sebelum panggilan HTTP `createPayouts` selesai (atau sebelum `payout.queued` tersimpan), withdrawal dapat tertinggal dalam status `PROCESSING` hingga direkonsiliasi manual.
- Pelacakan alur debugging mengharuskan engineer memeriksa log lintas dua modul (`WithdrawalService` dan `PaymentService`/`MidtransService`) menggunakan `withdrawalId` / `referenceNo` sebagai kunci korelasi.
- **Revisit Trigger**: Jika volume payout harian menuntut jaminan *at-least-once delivery* lintas restart server, perkenalkan tabel *Transactional Outbox* atau antrean *durable* (BullMQ/Redis Streams) untuk event `payout.initiate`.

---

## Pros and Cons of the Options

### Opsi 1: `VendorModule` Memanggil SDK Midtrans IRIS & Menangani Webhook Secara Langsung

- **Good**, karena seluruh kode withdrawal dan IRIS berada di satu folder modul.
- **Bad**, karena menduplikasi integrasi Midtrans, menyebarkan konfigurasi keamanan webhook ke banyak modul, dan melanggar *Separation of Concerns*.

### Opsi 2: Panggilan Sinkron `VendorModule` → `PaymentService.createPayout` via DI Contract

- **Good**, karena error HTTP IRIS langsung diketahui secara sinkron oleh pemanggil `approveWithdrawal`.
- **Bad**, karena memperpanjang latensi request HTTP approval admin, memicu ketergantungan modul langsung (`VendorModule` ↔ `PaymentModule`), dan tetap membutuhkan jalur event asinkron untuk webhook callback bank.

### Opsi 3: Kepemilikan Eksklusif IRIS di `PaymentModule` dengan Orkestrasi Event `EventEmitter2`

- **Good**, karena isolasi gateway 100% bersih, respons API approval instan pasca-commit, dan kontrak integrasi lintas modul sangat tipis (hanya 4 event `payout.*`).
- **Bad**, karena membutuhkan disiplin observabilitas log korelasi dan tidak memiliki retri otomatis lintas crash tanpa *outbox*.
