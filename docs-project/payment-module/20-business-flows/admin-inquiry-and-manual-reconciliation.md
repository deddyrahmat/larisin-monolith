---
title: Alur Inquiry Gateway dan Rekonsiliasi Manual Admin
module: payment-module
doc_type: explanation
status: stable
owner: "@team-payment"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/payment/service/payment-admin.service.ts
  - src/modules/payment/controller/admin.payment.controller.ts
  - src/modules/payment/dto/admin-payment-query.dto.ts
  - src/modules/payment/service/payment-reconciliation.service.ts
  - src/modules/payment/service/payment-refund.service.ts
  - src/modules/payment/utils/midtrans-metadata.util.ts
---

# Alur Inquiry Gateway dan Rekonsiliasi Manual Admin

## 1. Konteks, Aktor & Prakondisi

- **Tujuan Bisnis**: Memberikan panel operasi keuangan (*Finance Operations*) bagi Platform Admin untuk memantau seluruh transaksi pembayaran dan refund, menginvestigasi transaksi macet dengan melakukan pengecekan langsung (*Live Gateway Probe*) ke Midtrans Core API, mengeksekusi **Rekonsiliasi Manual Zero-Trust** (admin tidak dapat memaksa status `PAID` secara sepihak tanpa konfirmasi langsung dari server Midtrans), serta memproses refund manual dengan pencatatan audit lengkap.
- **Aktor Terlibat**:
  - **Platform Admin / Finance Staff (`b2b-portal`)**: Mengakses endpoint `/api/v1/admin/payments/*`.
  - **AdminPaymentController & Guards**: Menegakkan `JwtAuthGuard`, `PermissionsGuard`, serta `@RequirePermissions` (`payment:read` dan `payment:refund`).
  - **PaymentAdminService**: Menjalankan query reporting, live inquiry, validasi Zero-Trust reconcile, dan delegasi ke `PaymentReconciliationService` / `PaymentRefundService`.
  - **Midtrans Core API**: Sumber kebenaran status settlement dan `gross_amount` di bank/gateway.
- **Prakondisi**:
  - Pengguna telah login pada portal admin (`b2b-portal`) dengan JWT valid.
  - Role pengguna memiliki permission `payment:read` (untuk list & inquiry) atau `payment:refund` (untuk reconcile & manual refund).

---

## 2. Diagram Alur (Sequence Diagram)

```mermaid
sequenceDiagram
    autonumber
    actor Admin as Platform Admin (B2B Portal)
    participant Ctrl as AdminPaymentController & Guards
    participant AdmSvc as PaymentAdminService
    participant MidSvc as MidtransService (Core API)
    participant Recon as PaymentReconciliationService
    participant RefSvc as PaymentRefundService
    participant DB as PostgreSQL (larisin_payments)

    rect rgb(240, 248, 255)
        Note over Admin,DB: Tahap 1 — Investigasi & Live Gateway Inquiry (payment:read)
        Admin->>Ctrl: GET /api/v1/admin/payments/:orderId/inquire
        Ctrl->>AdmSvc: inquireGatewayStatusForAdmin(orderId)
        AdmSvc->>DB: findUnique(Payment + 20 PaymentLog terbaru)
        AdmSvc->>MidSvc: getTransactionStatus(orderId)
        MidSvc-->>AdmSvc: gatewayStatus (atau { error: true, message })
        AdmSvc->>AdmSvc: Evaluasi matchStatus (amountMatch, isSettlement, fraudChallenge, recommendedAction)
        AdmSvc-->>Ctrl: { internalPayment, gatewayStatus, matchStatus }
        Ctrl-->>Admin: 200 OK (ResponseInterceptor Envelope)
    end

    rect rgb(245, 255, 245)
        Note over Admin,DB: Tahap 2 — Zero-Trust Manual Reconcile (payment:refund)
        Admin->>Ctrl: POST /api/v1/admin/payments/:orderId/reconcile { notes }
        Ctrl->>AdmSvc: reconcilePaymentForAdmin(orderId, req.user, body.notes)
        AdmSvc->>DB: findUnique(Payment) -> Tolak 404 / 409 jika sudah PAID
        AdmSvc->>MidSvc: Live Re-Fetch getTransactionStatus(orderId)
        MidSvc-->>AdmSvc: gatewayStatus
        AdmSvc->>AdmSvc: Blokir FDS challenge, non-settlement, atau amount mismatch
        AdmSvc->>Recon: reconcilePaymentStatus(..., logStatus='reconciled_by_admin', adminUser, notes)
        Recon->>DB: Atomic updateMany -> PAID + PaymentLog.create
        Recon-->>Admin: 201 Created + Emit payment.success (sinkronkan OrderModule)
    end

    rect rgb(255, 250, 240)
        Note over Admin,DB: Tahap 3 — Admin Manual Refund (payment:refund)
        Admin->>Ctrl: POST /api/v1/admin/payments/refunds { paymentId, amount, reasonCategory, reasonDetails }
        Ctrl->>AdmSvc: processRefundForAdmin(body, req.user)
        AdmSvc->>RefSvc: executeClosedLoopRefund(logStatus='refund_processed_by_admin')
        RefSvc-->>Admin: 201 Created (Refund PROCESSED + PaymentLog)
    end
```

---

## 3. Tahapan Eksekusi & Aturan Bisnis

### 3.1 Reporting Pembayaran & Refund (`GET /api/v1/admin/payments` & `GET /api/v1/admin/payments/refunds`)

Keduanya dilindungi `@RequirePermissions({ action: 'payment:read' })` dan mendukung:

- **Pagination**: `page` (default `1`, min `1`), `limit` (default `20`, min `1`, maks `100`).
- **Search Multi-Kolom (case-insensitive)**:
  - Payments: mencari pada `orderId`, `transactionId`, `vaNumber`, dan `userId`.
  - Refunds: mencari pada `id`, `paymentId`, `reason`, dan `transactionId`.
- **Rentang Tanggal (`buildDateRangeFilter`)**: `startDate` dan `endDate` (secara otomatis menyetel jam `endDate` ke `23:59:59.999` agar tanggal akhir bersifat inklusif).
- **Whitelisted Sorting**:
  - Payments (`ADMIN_PAYMENT_SORT_FIELDS`): `createdAt`, `updatedAt`, `paidAt`, `amount`, `status`, `paymentMethod`.
  - Refunds (`ADMIN_REFUND_SORT_FIELDS`): `createdAt`, `updatedAt`, `amount`, `status`.
- **Struktur Respons**: Mengembalikan `{ data, meta, summary }`. `ResponseInterceptor` menyertakan properti top-level `summary` berdampingan dengan `data` dan `meta`.

### 3.2 Live Gateway Inquiry (`GET /api/v1/admin/payments/:orderId/inquire`)

1. Mengambil baris `Payment` beserta 20 `PaymentLog` terakhir (`orderBy: { createdAt: 'desc' }`). Jika tidak ada → `404 PAYMENT_NOT_FOUND`.
2. Memanggil `midtransService.getTransactionStatus(payment.orderId || payment.transactionId || '')` di dalam blok `try/catch`. Apabila server Midtrans sedang error atau transaksi belum tercatat di Midtrans, endpoint **tidak gagal `500`**, melainkan mengembalikan `gatewayStatus: { error: true, message }`.
3. Menghitung objek diagnostik `matchStatus`:
   - `fraudChallenge`: `true` jika `transaction_status === 'capture'` dan `fraud_status === 'challenge'`.
   - `isSettlement`: hasil `isMidtransSettlementConfirmed(transaction_status, fraud_status)` (`true` hanya untuk `settlement` atau `capture` + `accept`/kosong).
   - `amountMatch`: hasil `isGatewayAmountMatched(gross_amount, Number(payment.amount))` (`Decimal.js`, mewajibkan kesamaan eksak integer IDR).
   - `roundingDifference`: hasil `calculateGatewayRoundingAdjustment(gross_amount, payment.amount)` (`ROUND_HALF_UP(gatewayGross) - payment.amount`).
   - `canReconcile`: `isSettlement && amountMatch && payment.status !== 'PAID'`.
   - `canReconcileWithVariance`: `isSettlement && !fraudChallenge && payment.status !== 'PAID' && roundingDifference !== null && Math.abs(roundingDifference) >= 1 && Math.abs(roundingDifference) <= 2`.

Berikut matriks 5 nilai `recommendedAction` yang dikembalikan endpoint inquiry:

| Nilai `recommendedAction` | Kondisi Pemicu | Tindakan Operasional Finance |
|---|---|---|
| `SETTLE_AS_PAID` | `canReconcile === true` (`isSettlement && amountMatch && status !== 'PAID'`) | Aman mengeksekusi `POST /admin/payments/:orderId/reconcile` |
| `SETTLE_WITH_ROUNDING_ADJUSTMENT` | `canReconcileWithVariance === true` (selisih pembulatan gateway `±Rp 1–2`) | Admin meninjau selisih di `ReconcileDrawer`, lalu menyetujui rekonsiliasi sehingga `gatewayGrossAmount` & `roundingAdjustment` tercatat permanen |
| `ALREADY_PAID` | `payment.status === 'PAID'` (dan `canReconcile === false`) | Tidak perlu tindakan; pembayaran sudah lunas di sistem |
| `REVIEW_FDS_CHALLENGE` | `fraudChallenge === true` (dan belum `PAID`) | Buka Midtrans Dashboard, tinjau transaksi FDS, lalu Approve/Deny di sisi Midtrans terlebih dahulu |
| `WAIT_OR_INVESTIGATE` | Kondisi lainnya (`pending`, `expire`, `deny`, selisih `> Rp 2`, atau error jaringan Midtrans) | Tunggu pembayaran, investigasi selisih nominal, atau cek log error Midtrans |

### 3.3 Zero-Trust Manual Reconciliation (`POST /api/v1/admin/payments/:orderId/reconcile`)

Mengapa disebut **Zero-Trust**? Karena sistem **tidak pernah mempercayai hasil inquiry sebelumnya maupun klaim manual admin**. Setiap panggilan ke `/reconcile` wajib melewati 5 gerbang berurutan:

1. **Validasi Audit Notes (`ReconcilePaymentDto`)**: Properti `notes` wajib diisi string minimal `5` karakter (`@MinLength(5)`).
2. **Database State Check**: Tolak `404 PAYMENT_NOT_FOUND` jika `Payment` tidak ada, atau `409 PAYMENT_FAILED` jika `payment.status === 'PAID'`.
3. **Live Gateway Re-Fetch**: Memanggil `midtransService.getTransactionStatus()` secara langsung ke Midtrans Core API.
4. **FDS Challenge & Settlement Guard**:
   - Jika `capture` + `challenge` → tolak `400 PAYMENT_FAILED` (wajib disetujui di Midtrans Dashboard lebih dulu).
   - Jika `!isMidtransSettlementConfirmed(txStatus, fraudStatus)` → tolak `400 PAYMENT_FAILED`.
5. **Decimal Amount & Audited Rounding Variance Guard**:
   - Jika `!isGatewayAmountMatched(gatewayStatus.gross_amount, Number(payment.amount))` dan tidak memenuhi `1 <= |roundingDifference| <= 2` → tolak `400 BAD_REQUEST` dengan detail `{ grossNum, paymentAmount, roundingDifference }`.
   - Jika `1 <= |roundingDifference| <= 2`, rekonsiliasi diteruskan dengan `allowRoundingVariance: true` agar `Payment.gatewayGrossAmount` & `Payment.roundingAdjustment` tercatat di database dan audit log.
6. **Eksekusi Atomik & Audit Trail**:
   - Mendelegasikan ke `PaymentReconciliationService.reconcilePaymentStatus()` dengan opsi audit:
     - `logStatus: 'reconciled_by_admin'`
     - `logMessage: Status disinkronkan ke PAID oleh admin (<email/id>). Catatan: <notes>`
     - `logRawData: { adminUser: { id, email }, notes, gatewayStatus }`
     - `paidAtOverride: gatewayStatus.settlement_time ? new Date(gatewayStatus.settlement_time) : new Date()`
   - Karena memakai mesin rekonsiliasi yang sama dengan webhook, event `payment.status_updated` dan `payment.success` otomatis dipancarkan pasca-commit sehingga `OrderModule` menandai `ParentOrder` & `SubOrder` menjadi `PAID`.

### 3.4 Manual Refund Admin (`POST /api/v1/admin/payments/refunds`)

1. Memvalidasi `CreateAdminRefundDto`: `paymentId` (non-empty), `amount` (`>= 1000`), `reasonCategory` (non-empty), dan `reasonDetails` (minimal `5` karakter).
2. Menyusun alasan terstruktur `[${dto.reasonCategory}] ${dto.reasonDetails}` dan mendelegasikan ke `PaymentRefundService.processRefundForAdmin()` yang menjalankan alur 4 fase *Closed-Loop Refund* (`FOR UPDATE` row lock + audit `logStatus: 'refund_processed_by_admin'`).

> [!WARNING] Implementation Note
> Terdapat 4 keterbatasan implementasi aktual pada modul Admin Payment yang wajib dicatat tim engineering:
>
> 1. **Permission `payment:refund` Dipakai pada `/reconcile`**: Pada `AdminPaymentController` baris 51, endpoint `POST /api/v1/admin/payments/:orderId/reconcile` menggunakan `@RequirePermissions({ action: 'payment:refund' })` (bukan permission terpisah seperti `payment:reconcile` atau `order:mark_paid`). Akibatnya, setiap staf dengan hak refund otomatis dapat melakukan rekonsiliasi manual.
> 2. **Missing `@IsIn(...)` pada Query Filter `status`**: Di `src/modules/payment/dto/admin-payment-query.dto.ts`, array `ADMIN_PAYMENT_STATUSES` dan `ADMIN_REFUND_STATUSES` sudah dideklarasikan, namun decorator `@IsIn(...)` **tidak dipasang** pada field `status` di `AdminPaymentQueryDto` maupun `AdminRefundQueryDto`. Mengirim query seperti `?status=INVALID` akan lolos `ValidationPipe` dan menyebabkan error runtime Prisma (`500 INTERNAL_SERVER_ERROR`) alih-alih `400 VALIDATION_ERROR`.
> 3. **KPI `summary` Bersifat Global (Unfiltered)**: Pada `getAllPaymentsForAdmin()` baris 89–98 dan `getAllRefundsForAdmin()` baris 306–314, query `aggregate`, `groupBy`, dan `count` untuk objek `summary` dijalankan **tanpa parameter `where`**. Saat admin memfilter berdasarkan rentang tanggal, pencarian, atau metode pembayaran, daftar `data` dan `meta.total` berubah mengikuti filter, tetapi angka KPI `summary` (`totalGmv`, `paidCount`, `totalRefundAmount`, dll.) tetap menampilkan total global seluruh waktu.
> 4. **Raw Error Midtrans pada `/reconcile`**: Tidak seperti `/inquire` yang menangkap error jaringan Midtrans dalam `try/catch`, `reconcilePaymentForAdmin()` memanggil `getTransactionStatus()` secara langsung sehingga gangguan Midtrans atau `404` dari Core API dilempar sebagai raw error (`500`).

---

## 4. Matriks Edge Cases, Kegagalan & Rollback

| Skenario / Edge Case | Perilaku Sistem | HTTP Status & `error.code` | Dampak / Rollback |
|---|---|---|---|
| Pengguna non-admin atau tanpa `payment:read` / `payment:refund` | Ditolak `PermissionsGuard` | `403 INSUFFICIENT_PERMISSION` | Tidak masuk ke service |
| `GET /admin/payments?status=BOGUS` | Lolos DTO (tidak ada `@IsIn`), gagal saat query enum Prisma | `500 INTERNAL_SERVER_ERROR` | Tidak ada perubahan state (lihat *Implementation Note #2*) |
| `GET /admin/payments/:orderId/inquire` dengan `orderId` tidak ada | Ditolak sebelum memanggil Midtrans | `404 PAYMENT_NOT_FOUND` | Tidak ada panggilan eksternal |
| `GET /admin/payments/:orderId/inquire` saat Midtrans timeout/404 | Error ditangkap `try/catch`, mereturn `gatewayStatus: { error: true, message }` & `recommendedAction: 'WAIT_OR_INVESTIGATE'` | `200 OK` | UI tetap dapat menampilkan data internal & log |
| `POST /admin/payments/:orderId/reconcile` dengan `notes < 5` karakter | Ditolak `ValidationPipe` (`ReconcilePaymentDto`) | `400 VALIDATION_ERROR` | Tidak ada perubahan state |
| `POST /admin/payments/:orderId/reconcile` pada transaksi sudah `PAID` | Ditolak sebelum memanggil Midtrans | `409 PAYMENT_FAILED` | Tidak ada perubahan state |
| `POST /admin/payments/:orderId/reconcile` saat Midtrans `capture` + `challenge` | Diblokir FDS Challenge Guard | `400 PAYMENT_FAILED` | Status tetap tidak berubah; admin diarahkan ke Midtrans Dashboard |
| `POST /admin/payments/:orderId/reconcile` saat Midtrans `pending` / `expire` / `deny` | Diblokir Settlement Guard | `400 PAYMENT_FAILED` | Status tetap tidak berubah |
| `POST /admin/payments/:orderId/reconcile` saat `gross_amount` berbeda `>= Rp 0.01` | Diblokir Decimal Amount Guard | `400 BAD_REQUEST` | Status tetap tidak berubah |
| `POST /admin/payments/refunds` melebihi sisa kuota refund | Ditolak Phase 1 `PaymentRefundService` (`FOR UPDATE`) | `400 BAD_REQUEST` | Tidak ada baris `Refund` yang dibuat |

---

## 5. Concurrency & Race Conditions

- **Admin Klik Reconcile Bersamaan dengan Kedatangan Webhook Midtrans**: Aman. `reconcilePaymentForAdmin()` mendelegasikan penulisan ke `PaymentReconciliationService.reconcilePaymentStatus()` yang menggunakan atomic conditional `updateMany({ where: { id, status: { notIn: ['PAID', 'REFUNDED', status] } } })`. Hanya satu yang menang (`claim.count === 1`) dan memancarkan `payment.success`.
- **Dua Admin Menekan Refund Manual Bersamaan pada `paymentId` yang Sama**: Aman. `PaymentRefundService` mengunci baris `Payment` menggunakan `SELECT id FROM "Payment" WHERE id = $1 FOR UPDATE` sehingga total refund tidak pernah melebihi `payment.amount`.

---

## 6. Observability, Audit & Domain Events

- **Audit Trail Immutabel (`PaymentLog`)**:
  - Rekonsiliasi manual mencatat `status: 'reconciled_by_admin'` dengan `rawData` berisi `{ adminUser: { id, email }, notes, gatewayStatus }`.
  - Refund manual mencatat `status: 'refund_processed_by_admin'` dengan `rawData` berisi `{ refundId, amount, refundKey, directRefundSucceeded, adminUser, reasonCategory, reasonDetails }`.
- **Domain Events**:
  - `/reconcile` memicu rangkaian event identik webhook: `payment.status_updated`, `payment.success`, dan `payment.events` `[Orphan — Belum Ada Listener]`.
  - `/refunds` memicu `payment.refund_processed`.
- **Sinyal Monitoring Produksi**:
  - Pantau frekuensi `PaymentLog` berstatus `reconciled_by_admin` — lonjakan angka ini mengindikasikan webhook Midtrans gagal menjangkau server (`PAYMENT_CALLBACK_URL` putus, TLS error, atau signature mismatch).
  - Pantau peringatan `Gateway inquiry failed for order ...` untuk mendeteksi degradasi konektivitas ke Midtrans Core API.

---

## 7. Referensi Silang

- Mesin rekonsiliasi atomik di balik `/reconcile`: [Webhook Pay-In & Rekonsiliasi Aktif](./payin-webhook-and-active-reconciliation.md)
- Mesin refund 2-fase di balik `/admin/payments/refunds`: [Closed-Loop Refund & Alokasi Biaya](./closed-loop-refund-and-cost-allocation.md)
- Model data `Payment`, `Refund`, `PaymentLog`: [ERD & Data Dictionary](../10-data-model/erd-and-data-dictionary.md)
- Kontrak endpoint Admin & kode error: [API Reference](../30-api-reference/README.md) dan [Error Codes](../30-api-reference/error-codes.md)
