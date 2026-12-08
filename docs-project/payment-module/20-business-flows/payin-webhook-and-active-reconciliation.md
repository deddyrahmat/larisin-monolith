---
title: Alur Webhook Pay-In Midtrans dan Rekonsiliasi Aktif
module: payment-module
doc_type: explanation
status: stable
owner: "@team-payment"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/payment/service/payment-reconciliation.service.ts
  - src/modules/payment/utils/midtrans-metadata.util.ts
  - src/modules/payment/service/midtrans.service.ts
  - src/modules/payment/service/payment.service.ts
  - src/modules/payment/controller/payment.controller.ts
  - src/modules/order/service/order-event.handler.ts
---

# Alur Webhook Pay-In Midtrans dan Rekonsiliasi Aktif

## 1. Konteks, Aktor & Prakondisi

- **Tujuan Bisnis**: Menjamin setiap pembayaran masuk (*Pay-In*) yang telah diselesaikan pembeli di kanal bank/e-wallet/kartu tercatat secara akurat, aman dari pemalsuan payload (*webhook spoofing*) dan manipulasi nominal (*gross_amount tampering*), bebas pemrosesan ganda (*idempotent*), serta mampu tersinkronisasi melalui dua jalur yang saling melengkapi:
  1. **Jalur Push (Webhook Midtrans)**: `POST /api/v1/payments/webhook` yang dipanggil otomatis oleh server Midtrans.
  2. **Jalur Pull (Buyer Active Reconciliation)**: `GET /api/v1/payments/:orderId/status` yang dipanggil browser saat pembeli kembali dari halaman pembayaran (*redirect*) atau berada di layar tunggu, sebagai jaring pengaman apabila webhook tertunda.
- **Aktor Terlibat**:
  - **Midtrans Gateway Server**: Mengirim notifikasi HTTP `POST` webhook dan probe `GET` reachability.
  - **Customer / Platform Admin**: Memicu pengecekan status aktif via `GET /api/v1/payments/:orderId/status`.
  - **PaymentReconciliationService**: Mesin rekonsiliasi atomik tunggal yang juga dipakai ulang oleh Admin Manual Reconciliation.
  - **Modul Pendengar (`OrderEventHandler`, `PaymentGateway`, `NotificationListener`)**: Bereaksi secara asinkron terhadap event domain pasca-commit.
- **Prakondisi**:
  - Baris `Payment` sudah ada di `larisin_payments` (kecuali untuk probe sintetis `payment_notif_test_*`).
  - `MIDTRANS_SERVER_KEY` di environment harus persis sama dengan akun Midtrans pengirim webhook.
  - Route `GET` dan `POST /api/v1/payments/webhook` bersifat publik (tanpa `JwtAuthGuard`) dan diberi dekorator `@SkipRateLimit()` agar retry gelombang webhook dari Midtrans tidak pernah terkena `429 Too Many Requests`.

---

## 2. Diagram Alur (Sequence Diagram)

```mermaid
sequenceDiagram
    autonumber
    participant Midtrans as Midtrans Server
    actor Buyer as Customer / Admin
    participant Ctrl as PaymentController
    participant Recon as PaymentReconciliationService
    participant MidSvc as MidtransService
    participant DB as PostgreSQL (larisin_payments)
    participant Bus as EventEmitter2 (Order / WS / Notif)

    rect rgb(240, 248, 255)
        Note over Midtrans,Bus: Jalur A — Push Webhook (POST /api/v1/payments/webhook, @SkipRateLimit)
        Midtrans->>Ctrl: POST /api/v1/payments/webhook (JSON notification)
        Ctrl->>Recon: handleWebhookCallback(payload)
        Recon->>MidSvc: isValidWebhookSignature(order_id, status_code, gross_amount, signature_key)
        alt order_id diawali payment_notif_test_
            Recon-->>Ctrl: 200 OK (acknowledged=true, testNotification=true)
        else Signature Tidak Valid
            Recon-->>Ctrl: 400 INVALID_TOKEN (tanpa query DB)
        else Signature Valid
            Recon->>DB: findUnique(Payment where orderId)
            Recon->>Recon: isGatewayAmountMatched(gross_amount, payment.amount)
            alt Nominal Tidak Cocok (>= Rp 0.01)
                Recon->>DB: PaymentLog.create(status=amount_mismatch_alert)
                Recon-->>Ctrl: 400 BAD_REQUEST
            else Nominal Cocok
                Recon->>Recon: reconcilePaymentStatus(payment, txStatus, txId, rawData)
            end
        end
    end

    rect rgb(245, 255, 245)
        Note over Buyer,Bus: Jalur B — Buyer Active Reconciliation (GET /api/v1/payments/:orderId/status)
        Buyer->>Ctrl: GET /api/v1/payments/:orderId/status (JWT)
        Ctrl->>DB: getPaymentByOrderId (Anti-IDOR / Admin Read)
        alt Status Belum PAID / REFUNDED
            Ctrl->>MidSvc: getTransactionStatus(orderId)
            MidSvc-->>Ctrl: Core API Status Payload
            Ctrl->>Recon: reconcilePaymentStatus(payment, txStatus, txId, status)
        end
    end

    rect rgb(255, 250, 240)
        Note over Recon,Bus: Mesin Rekonsiliasi Atomik (Dipakai Jalur A, B, dan Admin)
        Recon->>Recon: resolveMidtransPaymentStatus(txStatus, fraudStatus)
        Recon->>DB: $transaction: updateMany(status notIn PAID, REFUNDED, target)
        alt claim.count === 1 (Transisi Sah)
            Recon->>DB: PaymentLog.create(lossless rawData)
            Recon->>Bus: Emit payment.status_updated
            Recon->>Bus: Emit payment.success / payment.failed / payment.expired
            Recon->>Bus: Emit payment.events (orphan)
        else claim.count === 0 (Duplikat / No-Op)
            Recon->>Recon: Skip event emission (Idempotent)
        end
    end
```

---

## 3. Tahapan Eksekusi & Aturan Bisnis

### 3.1 Public Reachability Probe & Test Notification

1. **Reachability Check (`GET /api/v1/payments/webhook`)**: Endpoint publik dengan `@SkipRateLimit()` yang mengembalikan `200 OK` berisi `{ status: 'ok', provider: 'midtrans' }` untuk pengecekan konektivitas URL notifikasi Midtrans.
2. **Synthetic Test Notification (`payment_notif_test_*`)**: Saat admin menekan tombol *"Test Notification"* di Midtrans Dashboard, Midtrans mengirim payload dengan `order_id` berawalan `payment_notif_test_`. `PaymentReconciliationService` tetap mengevaluasi signature (mencatat warning jika tidak cocok), lalu langsung mengembalikan `200 OK` `{ acknowledged: true, testNotification: true, signatureVerified, orderId }` tanpa menyentuh PostgreSQL.

### 3.2 Security Guard 1 — Verifikasi Signature SHA-512 Constant-Time

Sebelum melakukan query apa pun ke PostgreSQL (mencegah *DB exhaustion* dari trafik palsu), `MidtransService.isValidWebhookSignature()` memverifikasi tanda tangan kriptografi dengan rumus resmi Midtrans:

```text
expectedSignature = SHA512(order_id + status_code + gross_amount + MIDTRANS_SERVER_KEY)
```

- Seluruh parameter wajib non-kosong; jika salah satu kosong fungsi langsung mengembalikan `false`.
- Perbandingan menggunakan `Buffer.from(..., 'utf8')`, pemeriksaan panjang buffer (`expectedBuf.length !== actualBuf.length`), lalu `crypto.timingSafeEqual(expectedBuf, actualBuf)` untuk menangkal *timing side-channel attack*.
- Jika tidak valid → log `[Security Alert]` dan lempar `400 INVALID_TOKEN` (`Invalid signature`).

### 3.3 Security Guard 2 — Integritas Nominal `gross_amount` (`Decimal.js`)

Setelah baris `Payment` ditemukan (`404 PAYMENT_NOT_FOUND` jika tidak ada), sistem menjalankan `isGatewayAmountMatched(grossAmount, payment.amount)`:

- Mengonversi nilai gateway dan `payment.amount` ke `Decimal` (`decimal.js`).
- Menolak nilai `NaN`, non-positif (`<= 0`), atau ketidakcocokan nominal (`!gwDecimal.eq(expectedDecimal)` — mewajibkan kesamaan eksak integer IDR, kecuali jalur rekonsiliasi admin teraudit dengan `allowRoundingVariance: true` dan `1 <= |roundingAdjustment| <= 2`).
- Saat settlement berhasil (`PAID`), `reconcilePaymentStatus()` mencatat permanen `Payment.gatewayGrossAmount` (`Decimal(15,0)`) dan `Payment.roundingAdjustment` (`ROUND_HALF_UP(gatewayGross) - expectedAmount`) ke database dan `PaymentLog.rawData`.
- Jika tidak cocok:
  1. Menulis catatan forensik ke `PaymentLog` dengan `status: 'amount_mismatch_alert'` dan `rawData: callbackData`.
  2. Melempar `400 BAD_REQUEST` (`Nominal pembayaran gateway tidak sesuai dengan tagihan sistem`).
- Validasi ini juga dipasang kembali sebagai *defense-in-depth* di dalam `reconcilePaymentStatus()` khusus untuk transisi menuju `PAID` (melindungi jalur Active Reconciliation dan Admin).

### 3.4 Matriks Mapping Status Midtrans & FDS (`resolveMidtransPaymentStatus`)

| `transaction_status` Midtrans | `fraud_status` (FDS) | Status Internal `PaymentStatus` | Keterangan Bisnis |
|---|---|---|---|
| `settlement` | *(abaikan / kosong)* | `PAID` | Dana terkonfirmasi masuk (VA, E-Wallet, QRIS, dll.) |
| `capture` | `accept` atau kosong | `PAID` | Transaksi kartu kredit lolos Fraud Detection System |
| `capture` | `challenge` | `PENDING` | Ditahan oleh FDS! Log warning `[FDS Challenge]`; wajib review manual di Midtrans Dashboard |
| `capture` | `deny` | `FAILED` | Ditolak FDS (`reason: 'Payment DENIED by FDS'`) |
| `deny` atau `cancel` | *(apa saja)* | `FAILED` | Pembayaran ditolak bank atau dibatalkan |
| `expire` | *(apa saja)* | `EXPIRED` | Melewati batas waktu pembayaran (default 24 jam) |
| `refund` atau `partial_refund` | *(apa saja)* | `REFUNDED` | Terpetakan di util, namun lihat *Implementation Note #1* di bawah |
| `pending` atau nilai lain | *(apa saja)* | `PENDING` | Menunggu penyelesaian pembayaran oleh pembeli |

### 3.5 Ekstraksi Metadata Kanal & Transisi Atomik

1. **Ekstraksi Metadata (`extractMidtransPaymentMetadata`)**: Memperkaya kolom `paymentMethod` (`payment_type`), `bankCode`, `vaNumber` (mendukung `va_numbers[0]`, Mandiri `biller_code`/`bill_key`, dan `permata_va_number`), `cardType`, serta `maskedCard`.
2. **Penentuan `paidAt`**: Saat status menjadi `PAID`, prioritas waktu lunas adalah `auditOptions.paidAtOverride` → `payment.paidAt` → `rawData.settlement_time` → `new Date()`.
3. **Atomic Conditional Claim (`$transaction`)**:
   - Menjalankan `tx.payment.updateMany({ where: { id: payment.id, status: { notIn: ['PAID', 'REFUNDED', status] } }, data: ... })`.
   - Jika `claim.count === 0`, berarti transisi tidak sah atau sudah lebih dulu diselesaikan oleh request paralel; transaksi mengembalikan state terbaru dengan `transitioned: false` dan **tidak memancarkan event apa pun**.
   - Jika `claim.count === 1`, menulis `PaymentLog` berisi `rawData` penuh (*lossless audit trail*) di dalam transaksi DB yang sama.
4. **Post-Commit Domain Events**: Hanya dijalankan setelah `$transaction` commit ke PostgreSQL agar `OrderModule`, `PaymentGateway`, dan `NotificationListener` selalu membaca state yang sudah persisten.

### 3.6 Jalur Buyer Active Reconciliation (`GET /api/v1/payments/:orderId/status`)

1. Memanggil `getPaymentByOrderId(orderId, request.user.id, canReadAllPayments(request.user))` untuk validasi kepemilikan (atau akses baca admin).
2. **Short-Circuit**: Jika `payment.status === 'PAID'` atau `'REFUNDED'`, langsung kembalikan record dari PostgreSQL tanpa memanggil Midtrans Core API.
3. Jika masih `PENDING` / `UNPAID` / `FAILED` / `EXPIRED`, memanggil `midtransService.getTransactionStatus(payment.orderId || payment.transactionId || '')`.
4. Jika Midtrans mengembalikan `transaction_status`, hasil langsung disalurkan ke `reconcilePaymentStatus()` sehingga efek samping (update DB, `PaymentLog`, update `OrderModule`, broadcast WebSocket) identik dengan jalur webhook.

> [!WARNING] Implementation Note
> Perilaku aktual kode memiliki 5 catatan penting yang perlu diwaspadai:
>
> 1. **Webhook `refund` / `partial_refund` dari Midtrans Diblokir Menjadi No-Op**: Meskipun `resolveMidtransPaymentStatus()` memetakan `refund` / `partial_refund` ke `REFUNDED`, guard awal pada `reconcilePaymentStatus()` baris 171–177 (`(payment.status === 'PAID' || payment.status === 'REFUNDED') && status !== payment.status`) dan kondisi atomik `status: { notIn: ['PAID', 'REFUNDED', status] }` mencegah seluruh transisi keluar dari status `PAID`. Konsekuensinya, refund yang dieksekusi langsung melalui Midtrans Dashboard tidak akan mengubah `Payment.status` di Larisin via webhook; transisi `PAID` → `REFUNDED` saat ini hanya terjadi melalui [Closed-Loop Refund Service](./closed-loop-refund-and-cost-allocation.md).
> 2. **Orphan Event `payment.events`**: Baris 302 `PaymentReconciliationService` memancarkan event `payment.events`, namun tidak ada satu pun listener `@OnEvent('payment.events')` di seluruh codebase (sisa peninggalan topik Kafka lama).
> 3. **Double Broadcast `payment.success` ke WebSocket**: Setelah `PaymentReconciliationService` memancarkan `payment.success`, `OrderEventHandler` memanggil `ParentOrderService.markParentOrderAsPaid()` yang kembali memancarkan `payment.success` kedua (dengan `parentOrderId` tanpa `orderId`). `PaymentGateway` menangkap keduanya sehingga klien WebSocket menerima broadcast `PAID` ganda (detail di [Realtime WebSocket Push](./realtime-websocket-payment-push.md)).
> 4. **Unseeded Permission `payment:manage`**: `PaymentController.canReadAllPayments()` memeriksa `payment:read` atau `payment:manage`, namun permission `payment:manage` tidak ada di seed RBAC standar (yang di-seed hanya `payment:read` dan `payment:refund`).
> 5. **Raw Error pada Active Reconciliation untuk Transaksi Belum Dipilih**: Jika pembeli belum memilih metode pembayaran di pop-up Snap lalu memanggil `GET /payments/:orderId/status`, Midtrans Core API dapat mengembalikan `404 Transaction doesn't exist` yang dilempar langsung oleh `midtrans-client` sebagai `500 INTERNAL_SERVER_ERROR`.

---

## 4. Matriks Edge Cases, Kegagalan & Rollback

| Skenario / Edge Case | Perilaku Sistem | HTTP Status & `error.code` | Dampak / Rollback |
|---|---|---|---|
| Webhook tanpa `order_id` | Ditolak sebelum verifikasi signature | `400 BAD_REQUEST` | Tidak ada perubahan state |
| Webhook `payment_notif_test_*` dari Midtrans Dashboard | Verifikasi signature dicatat di log, langsung ack `200 OK` | `200 OK` | Tidak menyentuh DB maupun event |
| Webhook dengan `signature_key` salah / dimodifikasi | Ditolak `timingSafeEqual` sebelum menyentuh DB | `400 INVALID_TOKEN` | Log `[Security Alert]`; tidak ada mutasi DB |
| `order_id` valid secara signature tetapi tidak ada di `larisin_payments` | Ditolak setelah query `findUnique` | `404 PAYMENT_NOT_FOUND` | Midtrans akan melakukan retry berkala |
| `gross_amount` webhook berbeda `>= Rp 0.01` dari `payment.amount` | Ditolak `isGatewayAmountMatched`, dicatat ke `PaymentLog` | `400 BAD_REQUEST` | Status `Payment` tetap tidak berubah; `PaymentLog` mencatat `amount_mismatch_alert` |
| Kartu kredit `capture` + `fraud_status: 'challenge'` | Dipetakan ke `PENDING`; jika sudah `PENDING` menjadi no-op | `200 OK` | Log `[FDS Challenge]`; order belum menjadi `PAID` |
| Webhook duplikat / retry untuk `Payment` yang sudah `PAID` | Ditangkap early-return atau `claim.count === 0` | `200 OK` | Idempotent; tidak ada double `PaymentLog` maupun double event |
| Webhook `expire` datang terlambat setelah transaksi sudah `PAID` | Diblokir oleh guard `notIn: ['PAID', 'REFUNDED']` | `200 OK` | Status `PAID` tidak pernah ter-downgrade |
| Buyer memanggil `/status` untuk `orderId` milik orang lain | Ditolak `getPaymentByOrderId` | `403 FORBIDDEN` | Tidak memanggil Midtrans Core API |
| Kegagalan pemrosesan di `OrderEventHandler` saat mendengar `payment.success` | `Payment` sudah commit `PAID`; `OrderEventHandler` mencatat log error | `200 OK` (webhook sudah selesai) | Perlu sinkronisasi manual / investigasi log `OrderEventHandler` |

---

## 5. Concurrency & Race Conditions

- **Webhook Retry Paralel vs Buyer Active Reconciliation vs Admin Reconcile**: Ketiga jalur masuk ke mesin yang sama (`reconcilePaymentStatus()`). Penguncian bersyarat pada level baris PostgreSQL lewat `tx.payment.updateMany({ where: { id: payment.id, status: { notIn: ['PAID', 'REFUNDED', status] } } })` menjamin **tepat satu** transaksi yang berhasil memperoleh `claim.count === 1`.
- **Anti Double-Event**: Karena `EventEmitter2.emit(...)` dipanggil di luar `$transaction` dan hanya ketika `transitioned === true`, dua request `settlement` yang tiba pada milidetik yang sama tidak akan pernah memicu dua kali `OrderEventHandler.handlePaymentSuccess()` maupun dua kali pencatatan `PaymentLog`.
- **Urutan Out-of-Order Webhook**: Jika webhook `settlement` tiba lebih cepat daripada webhook `pending` (umum terjadi di jaringan asinkron), webhook `pending` yang menyusul otomatis diabaikan karena `Payment.status` sudah berada dalam daftar `notIn: ['PAID', 'REFUNDED']`.

---

## 6. Observability, Audit & Domain Events

### 6.1 Audit Log (`PaymentLog`)

Setiap transisi status yang berhasil (`claim.count === 1`) menulis 1 baris `PaymentLog` secara atomik bersama update `Payment`:

- `status`: `auditOptions.logStatus || transactionStatus || status` (atau `'amount_mismatch_alert'` untuk pelanggaran nominal).
- `message`: Contoh `"Status transitioned to PAID (settlement)"` atau `"Status transitioned to FAILED (capture, fraud=deny)"`.
- `rawData`: Payload JSON mentah penuh dari Midtrans (webhook atau Core API status).

### 6.2 Domain Events (`EventEmitter2`)

| Event Name | Trigger | Listener Aktual di Monolith | Catatan |
|---|---|---|---|
| `payment.status_updated` | Setiap transisi sah | `PaymentGateway` | Push status ke room `order:{orderId}` dan `user:{userId}` |
| `payment.success` | Transisi ke `PAID` | `OrderEventHandler`, `PaymentGateway`, `NotificationListener` | Memicu `markParentOrderAsPaid()`, notifikasi, dan WS push |
| `payment.failed` | Transisi ke `FAILED` | `NotificationListener` | Mengirim Email + In-App notifikasi gagal bayar |
| `payment.expired` | Transisi ke `EXPIRED` | `NotificationListener` | Mengirim Email + In-App batas waktu habis |
| `payment.events` | Setiap transisi sah | *(Tidak ada — orphan)* | Kandidat pembersihan tech debt |

### 6.3 Sinyal Monitoring Produksi

- Alert kritikal pada log `[Security Alert] Invalid Midtrans webhook signature` (indikasi serangan spoofing atau salah `MIDTRANS_SERVER_KEY`).
- Alert kritikal pada log `[Security Alert] Midtrans webhook gross_amount mismatch` dan query `PaymentLog` dengan `status = 'amount_mismatch_alert'`.
- Alert operasional pada `[FDS Challenge]` agar tim Fraud/Finance segera meninjau transaksi kartu kredit di Midtrans Dashboard.

---

## 7. Referensi Silang

- Tahap sebelum webhook: [Checkout Midtrans Snap & Idempotent Charge](./snap-checkout-and-idempotent-charge.md)
- Penanganan manual jika webhook macet: [Inquiry Gateway & Rekonsiliasi Manual Admin](./admin-inquiry-and-manual-reconciliation.md)
- Pengembalian dana pasca `PAID`: [Closed-Loop Refund & Alokasi Biaya](./closed-loop-refund-and-cost-allocation.md)
- Distribusi status ke layar klien: [Push Status Pembayaran Realtime via WebSocket](./realtime-websocket-payment-push.md)
- Transisi status pesanan: [Order State Machine & Fulfillment](../../order-module/20-business-flows/order-state-machine-and-fulfillment.md)
- Model data: [ERD & Data Dictionary](../10-data-model/erd-and-data-dictionary.md)
