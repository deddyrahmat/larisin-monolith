---
title: Alur Closed-Loop Refund dan Alokasi Biaya Pembatalan
module: payment-module
doc_type: explanation
status: stable
owner: "@team-payment"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/payment/service/payment-refund.service.ts
  - src/modules/payment/utils/midtrans-metadata.util.ts
  - src/modules/payment/service/payment.service.ts
  - src/modules/payment/controller/payment.controller.ts
  - src/modules/payment/controller/admin.payment.controller.ts
  - src/modules/order/service/parent-order.service.ts
  - src/modules/notification/service/notification.listener.ts
  - src/prisma/payment/schema.prisma
---

# Alur Closed-Loop Refund dan Alokasi Biaya Pembatalan

## 1. Konteks, Aktor & Prakondisi

- **Tujuan Bisnis**: Memproses pengembalian dana (*refund*) penuh maupun sebagian (*partial refund* untuk pembatalan 1 dari N `SubOrder` pada multi-store checkout) secara **Closed-Loop** (dana kembali ke instrumen pembayaran asal untuk mematuhi prinsip anti-pencucian uang), **anti over-refund** (menggunakan *row-level lock* `FOR UPDATE` dan presisi `Decimal.js`), serta melindungi *connection pool* PostgreSQL dengan mengeksekusi panggilan HTTP eksternal Midtrans di luar transaksi database.
- **Aktor Terlibat**:
  - **Sistem (`OrderModule` → `PaymentModule`)**: Memicu *auto-refund* melalui event `suborder.cancelled_refund_required` ketika `SubOrder` yang sudah lunas dibatalkan sebelum pengiriman.
  - **Finance / Platform Admin**: Memproses refund manual melalui `POST /api/v1/admin/payments/refunds` atau `POST /api/v1/payments/refunds` (wajib permission `payment:refund`).
  - **PaymentRefundService & MidtransService**: Menjalankan orkestrasi 4 fase *Closed-Loop Refund*.
  - **Midtrans Core API**: Memproses *Direct Refund* untuk metode yang didukung (`credit_card`, `gopay`, `qris`, `shopeepay`).
- **Prakondisi**:
  - Baris `Payment` sudah berada pada status `PAID` atau `REFUNDED` (untuk *partial refund* lanjutan selama sisa kuota masih `> 0`).
  - Nominal refund harus `> Rp 0` (dan minimal `Rp 1.000` pada DTO endpoint REST `CreateRefundDto` / `CreateAdminRefundDto`).
  - **Golden Rule 2026 (ditegakkan di hulu oleh `ParentOrderService`)**: Pesanan dengan status `SHIPPED` (sudah diserahkan ke kurir) **dilarang mutlak** dibatalkan secara langsung oleh pembeli; pengembalian dana untuk barang yang sudah dikirim wajib melalui alur komplain/retur setelah paket diterima.

---

## 2. Diagram Alur (Sequence Diagram)

```mermaid
sequenceDiagram
    autonumber
    participant Trigger as OrderModule (Event) / Admin API
    participant RefSvc as PaymentRefundService
    participant DB as PostgreSQL (larisin_payments)
    participant MidSvc as MidtransService (Core API)
    participant Bus as EventEmitter2 (Notification)

    Trigger->>RefSvc: executeClosedLoopRefund(input)

    rect rgb(240, 248, 255)
        Note over RefSvc,DB: Phase 1 — Atomic Quota Reservation (Short Row Lock)
        RefSvc->>DB: BEGIN $transaction
        RefSvc->>DB: SELECT id FROM "Payment" WHERE id = $1 FOR UPDATE
        RefSvc->>DB: Cek status PAID/REFUNDED & idempotencyKey
        RefSvc->>DB: Sum Refund (PENDING, APPROVED, PROCESSED) via Decimal.js
        RefSvc->>DB: Validasi / Clamp remainingRefundable
        RefSvc->>DB: INSERT Refund (status = PENDING, transactionId = initialRefundKey)
        RefSvc->>DB: COMMIT $transaction (Lock Dilepas!)
    end

    rect rgb(255, 250, 240)
        Note over RefSvc,MidSvc: Phase 2 — External Midtrans Direct Refund (Di Luar Lock DB)
        alt Method in [credit_card, gopay, qris, shopeepay] & transactionId ada
            RefSvc->>MidSvc: refundTransaction(transactionId, Math.round(amount), initialRefundKey)
            alt Midtrans Sukses
                MidSvc-->>RefSvc: refund_key (directRefundSucceeded = true)
            else Midtrans Error / Timeout
                MidSvc-->>RefSvc: Catch & Log Warning (Fallback Ledger Internal!)
            end
        else VA / Bank Transfer (Non-Direct Refund)
            RefSvc->>RefSvc: Lewati Midtrans API (directRefundSucceeded = false)
        end
    end

    rect rgb(245, 255, 245)
        Note over RefSvc,DB: Phase 3 — Atomic Finalization & Audit Trail
        RefSvc->>DB: BEGIN $transaction
        RefSvc->>DB: UPDATE Refund SET status = PROCESSED, transactionId = finalRefundKey
        RefSvc->>DB: INSERT PaymentLog (rawData: refundId, amount, refundKey, directRefundSucceeded)
        opt isFullyRefunded === true
            RefSvc->>DB: UPDATE Payment SET status = REFUNDED
        end
        RefSvc->>DB: COMMIT $transaction
    end

    rect rgb(248, 240, 255)
        Note over RefSvc,Bus: Phase 4 — Post-Commit Domain Event
        RefSvc->>Bus: Emit payment.refund_processed
    end
```

---

## 3. Tahapan Eksekusi & Aturan Bisnis

### 3.1 Tiga Pintu Masuk ke Mesin Refund

Seluruh jalur refund bermuara ke satu metode terpusat `PaymentRefundService.executeClosedLoopRefund()`:

| Jalur Pemicu | Endpoint / Event | Otorisasi | `logStatus` di `PaymentLog` | `idempotencyKey` & `clampToRemaining` |
|---|---|---|---|---|
| **Auto-Refund Pembatalan SubOrder** | `@OnEvent('suborder.cancelled_refund_required')` | Internal event dari `OrderModule` | `auto_refund_processed` | `ref-auto-{paymentId}-{subOrderId}`, `clampToRemaining: true` |
| **Admin Finance Refund** | `POST /api/v1/admin/payments/refunds` | `JwtAuthGuard` + `payment:refund` | `refund_processed_by_admin` | Dinamis `ref-{paymentId}-{Date.now()}`, `clampToRemaining: false` |
| **Standard RBAC Refund** | `POST /api/v1/payments/refunds` | `JwtAuthGuard` + `payment:refund` | `refund_processed` | Dinamis `ref-{paymentId}-{Date.now()}`, `clampToRemaining: false` |

### 3.2 Penegakan Golden Rule `SHIPPED` & Perhitungan `buyerPaidAmount`

Sebelum `PaymentModule` menerima event `suborder.cancelled_refund_required`, `ParentOrderService.cancelSubOrder()` menegakkan aturan bisnis berikut:

1. **Status `SHIPPED` / `DELIVERED` / `COMPLETED` / `RETURNED`**: Diblokir total (`400 Bad Request`). Pembeli wajib menggunakan fitur komplain/retur setelah paket tiba.
2. **Status `PACKED`**: Pembatalan tidak instan; masuk status *cancel request* menunggu persetujuan penjual maksimal 24 jam.
3. **Status `PAID` / `PROCESSING`**: Pembatalan instan. `OrderModule` menghitung `effectiveBuyerPaidAmount = max(0, subtotal + shippingCost - allocatedDiscount)` (uang riil yang dibayar pembeli untuk `SubOrder` tersebut setelah potongan voucher proporsional), lalu memancarkan `suborder.cancelled_refund_required`.

### 3.3 Eksekusi 4 Fase 2-Phase Atomic Closed-Loop Refund

1. **Phase 1 — Atomic Quota Reservation (`FOR UPDATE`)**:
   - Memvalidasi `requestedAmount > 0` menggunakan `Decimal.js`.
   - Membuka `$transaction` singkat dan mengunci baris `Payment` lewat raw SQL: `SELECT id FROM "Payment" WHERE id = $1 FOR UPDATE`.
   - Menolak jika `Payment` tidak ada (`404 PAYMENT_NOT_FOUND`) atau status bukan `PAID`/`REFUNDED` (`409 PAYMENT_FAILED`).
   - **Idempotency Guard**: Jika `input.idempotencyKey` diisi (pada *auto-refund*), sistem memeriksa apakah sudah ada `Refund` dengan `paymentId` dan `transactionId = idempotencyKey` berstatus `PENDING | APPROVED | PROCESSED`. Jika ada, langsung kembalikan record eksisting tanpa memotong kuota lagi.
   - **Kalkulasi Sisa Kuota**: Menjumlahkan seluruh `Refund` berstatus `PENDING | APPROVED | PROCESSED` menggunakan `Decimal.js`, lalu menghitung `remainingRefundable = Decimal.max(0, paymentAmount - totalRefunded)`.
     - Pada mode manual (`clampToRemaining: false`), jika `requestedDecimal > remainingRefundable` → lempar `400 BAD_REQUEST`.
     - Pada mode otomatis (`clampToRemaining: true`), nominal otomatis di-clamp ke `Decimal.min(requestedDecimal, remainingRefundable)`; jika `<= 0` fungsi mengembalikan `null` dengan aman.
   - Membuat baris `Refund` berstatus `PENDING` untuk langsung mengunci kuota sebelum transaksi Phase 1 di-commit dan row lock dilepas.
2. **Phase 2 — External Midtrans Core API Direct Refund (Di Luar Lock DB)**:
   - Dijalankan di luar `$transaction` agar latensi HTTP ke Midtrans tidak menahan koneksi database (`DB_POOL_MAX_PAYMENT=3`).
   - Memeriksa `MidtransService.isDirectRefundSupported(payment.paymentMethod)` yang bernilai `true` hanya untuk 4 metode: `credit_card`, `gopay`, `qris`, dan `shopeepay`.
   - Jika didukung dan `payment.transactionId` tersedia, memanggil `midtransService.refundTransaction(payment.transactionId, Math.round(effectiveAmount), initialRefundKey)`.
   - Jika metode adalah Virtual Account / Bank Transfer (`bca_va`, `mandiri_va`, `bni_va`, `echannel`, `bank_transfer`), panggilan Midtrans dilewati dan diproses sebagai jalur ledger internal.
3. **Phase 3 — Atomic Finalization & Immutable Audit**:
   - Memperbarui `Refund.status` dari `PENDING` → `PROCESSED` dan memperbarui `transactionId = finalRefundKey`.
   - Menulis `PaymentLog` dengan `rawData` berisi `refundId`, `amount`, `refundKey`, `directRefundSucceeded`, serta metadata audit (`subOrderId`, `adminUser`, `reasonCategory`, dll.).
   - Jika `isFullyRefunded === true` (`totalRefunded + effectiveAmount >= paymentAmount`), memperbarui `Payment.status` menjadi `REFUNDED`.
4. **Phase 4 — Post-Commit Domain Event**:
   - Memancarkan `payment.refund_processed` berisi `{ refundId, paymentId, orderId, amount, status: 'PROCESSED', destination: payment.paymentMethod, timestamp }`.

### 3.4 Matriks Kanal Destinasi Refund & SLA (`resolveRefundDestinationMeta`)

| Metode Pembayaran Asal | Label Destinasi di API / UI | Estimasi SLA | Direct Refund Midtrans? |
|---|---|---|---|
| `gopay` | `Saldo GoPay` | Beberapa menit (maksimal 24 jam) | Ya (`POST /refund`) |
| `qris` | `Saldo E-Wallet / QRIS Asal` | Beberapa menit (maksimal 24 jam) | Ya (`POST /refund`) |
| `shopeepay` | `Saldo ShopeePay` | Beberapa menit (maksimal 24 jam) | Ya (`POST /refund`) |
| `credit_card` / `card` | `Limit Kartu Kredit / Debit Online` | 7–14 hari kerja (sesuai bank penerbit kartu) | Ya (`POST /refund`) |
| `va` / `bank_transfer` / `echannel` | `Saldo Akun Larisin (Asal: <BANK>)` | Seketika (Rp 0 biaya, bisa ditarik ke rekening bank) | Tidak (Ledger Internal — lihat *Implementation Note #1*) |
| Lainnya (default) | `Metode Pembayaran Awal` | Instan s.d. 1x24 jam kerja | Tidak |

### 3.5 Matriks Alokasi Biaya (*Cost Allocation Matrix*)

| Skenario Pembatalan / Pencairan | Nominal Kembali ke Pembeli | Penanggung Biaya Gateway / IRIS | Efek pada Voucher & Wallet Vendor |
|---|---|---|---|
| **Pembeli batal sebelum kirim (`PAID` / `PROCESSING` / `PACKED` disetujui)** | 100% `effectiveBuyerPaidAmount` (subtotal + ongkir - diskon proporsional) | Rp 0 bagi pembeli (Direct Refund Midtrans / Ledger Internal) | Voucher dikembalikan (`isUsed: false`) jika semua `SubOrder` batal; dana belum masuk `SellerWallet` |
| **Kesalahan Penjual (*Seller Fault*: stok habis / batal oleh vendor)** | 100% `effectiveBuyerPaidAmount` | Rp 0 bagi pembeli; tanpa komisi masuk ke penjual | Penjual tidak menerima escrow; berdampak pada metrik performa toko |
| **Dispute / Retur disetujui Admin** | Sesuai nominal keputusan resolusi (`CreateAdminRefundDto`) | Rp 0 bagi pembeli | Dicatat sebagai `refund_processed_by_admin` |
| **Penarikan Saldo Penjual (IRIS Payout)** | *(Bukan refund pembeli)* | Biaya transfer IRIS **Rp 5.000** (`MIDTRANS_IRIS_DISBURSEMENT_FEE`) sepenuhnya ditanggung **Vendor** (`net = gross - 5000`) | Saldo `SellerWallet` didebit penuh (`grossAmount`), vendor menerima `netAmount` |

> [!WARNING] Implementation Note
> Terdapat 5 celah implementasi aktual yang wajib diketahui tim engineering dan operasional keuangan:
>
> 1. **TIDAK ADA Tabel Buyer Refund Wallet di Prisma Schema**: Walaupun `resolveRefundDestinationMeta()` menampilkan label `"Saldo Akun Larisin (Asal: BCA)"` untuk pembayaran VA/Bank Transfer, tidak ada tabel `BuyerWallet` atau saldo pembeli di seluruh skema Prisma Larisin (yang ada hanya `SellerWallet` di `larisin_vendors`). Saat ini refund VA/Bank Transfer hanya direkam sebagai `Refund(status='PROCESSED')` di `larisin_payments` dan memerlukan proses transfer pengembalian manual oleh tim Finance hingga fitur Buyer Wallet dibangun.
> 2. **Silent Fallback Saat Midtrans Direct Refund Gagal**: Pada `PaymentRefundService` baris 207–211, jika panggilan `midtransService.refundTransaction()` melempar error (timeout, *insufficient merchant balance*, atau belum settled), error hanya dicatat via `logger.warn` dan Phase 3 **tetap menandai `Refund.status = 'PROCESSED'`**. Satu-satunya indikator kegagalan gateway adalah properti `directRefundSucceeded: false` di dalam kolom JSON `PaymentLog.rawData`.
> 3. **Missing `userId` & `customerEmail` pada Event `payment.refund_processed`**: Baris 250–258 hanya mengirim `{ refundId, paymentId, orderId, amount, status, destination, timestamp }` tanpa menyertakan `userId: payment.userId` maupun `customerEmail`. Padahal `NotificationListener.handlePaymentRefundProcessed()` membutuhkan `event.userId` (untuk `IN_APP`) dan `event.customerEmail` (untuk `EMAIL`), sehingga notifikasi refund ke pembeli tidak terkirim lengkap.
> 4. **Tidak Ada Recovery Cron Jika Phase 3 Gagal**: `PaymentModule` tidak memiliki `@Cron` scheduler. Jika server crash setelah Phase 2 (uang sudah di-refund di Midtrans) namun sebelum Phase 3 commit, record `Refund` akan tertahan selamanya di status `PENDING` (mengurangi sisa kuota refund) dan membutuhkan rekonsiliasi manual DBA/Finance.
> 5. **Missing Foreign Key `Refund.paymentId` & Tipe `Float`**: Pada `src/prisma/payment/schema.prisma`, `Refund.paymentId` hanya memiliki `@@index([paymentId])` tanpa constraint Foreign Key ke `Payment.id`, serta kolom `Refund.amount` dan `Payment.amount` masih bertipe `Float`.

---

## 4. Matriks Edge Cases, Kegagalan & Rollback

| Skenario / Edge Case | Perilaku Sistem | HTTP Status & `error.code` | Dampak / Rollback |
|---|---|---|---|
| Nominal refund `<= 0` (internal) atau `< 1000` (REST DTO) | Ditolak `ValidationPipe` atau guard `Decimal.lte(0)` | `400 VALIDATION_ERROR` / `400 BAD_REQUEST` | Tidak ada perubahan state |
| `paymentId` tidak ditemukan | Ditolak di dalam Phase 1 setelah lock check | `404 PAYMENT_NOT_FOUND` | Transaksi di-rollback |
| Transaksi masih `PENDING` / `FAILED` / `EXPIRED` | Ditolak guard status `PAID \| REFUNDED` | `409 PAYMENT_FAILED` | Transaksi di-rollback |
| Nominal refund manual melebihi sisa kuota (`remainingRefundable`) | Ditolak di Phase 1 (`clampToRemaining: false`) | `400 BAD_REQUEST` | Tidak ada baris `Refund` yang dibuat |
| Event `suborder.cancelled_refund_required` datang dengan nominal > sisa kuota | Nominal di-clamp ke `remainingRefundable`; jika sisa `0` di-skip (`return null`) | *(Async event)* | Mencegah over-refund tanpa melempar error |
| Event `suborder.cancelled_refund_required` terpicu dua kali untuk `subOrderId` sama | Ditangkap idempotency check `ref-auto-{paymentId}-{subOrderId}` | *(Async event)* | Mengembalikan `Refund` eksisting; zero double refund |
| Midtrans Direct Refund gagal (timeout / API error) | Error ditangkap, dicatat warning, lanjut ke Phase 3 dengan `directRefundSucceeded: false` | `201 Created` (REST) | **Risiko**: `Refund` bertanda `PROCESSED`; wajib audit `PaymentLog.rawData` |
| Auto-refund gagal tak terduga (mis. DB putus) | Ditangkap `try/catch` pada `handleSubOrderCancelledRefund` dan dicatat `logger.error` | *(Async event)* | Tidak ada retry queue otomatis; perlu tindak lanjut manual Admin |
| Aktor tidak punya permission `payment:refund` | Ditolak `PermissionsGuard` | `403 INSUFFICIENT_PERMISSION` | Tidak masuk ke service |

---

## 5. Concurrency & Race Conditions

- **Dua Request Refund Paralel pada Satu `Payment`**: Kedua request menjalankan `SELECT id FROM "Payment" WHERE id = $1 FOR UPDATE` di Phase 1. PostgreSQL memaksa request B menunggu sampai request A selesai commit baris `Refund(status='PENDING')`. Begitu request B masuk, agregasi `existingRefunds` sudah mencakup baris `PENDING` milik request A sehingga **total refund tidak pernah melampaui `payment.amount`** (zero over-refund race).
- **Perlindungan Connection Pool (`DB_POOL_MAX_PAYMENT=3`)**: Karena Phase 2 (HTTP call ke Midtrans Core API) berjalan setelah commit Phase 1, lock baris dan koneksi PostgreSQL hanya dipegang dalam hitungan milidetik (bukan ratusan/ribuan milidetik menunggu respons HTTP eksternal).
- **Partial Refund Multi-SubOrder Paralel**: Jika dua `SubOrder` di bawah satu `ParentOrder` dibatalkan bersamaan, keduanya diserialisasi oleh `FOR UPDATE` pada baris `Payment` induk yang sama, masing-masing memakai `idempotencyKey` unik `ref-auto-{paymentId}-{subOrderId}`, dan `Payment.status` baru berubah ke `REFUNDED` pada refund terakhir ketika total akumulasi mencapai `payment.amount`.

---

## 6. Observability, Audit & Domain Events

- **Audit Log (`PaymentLog`)**: Mencatat `status` (`refund_processed`, `refund_processed_by_admin`, atau `auto_refund_processed`), pesan berformat rupiah + alasan, dan `rawData` yang memuat `refundId`, `amount`, `refundKey`, `directRefundSucceeded`, serta `auditMeta` (`actor`/`adminUser`/`subOrderId`).
- **Domain Events**: Memancarkan `payment.refund_processed` ke `NotificationListener` (lihat *Implementation Note #3* mengenai ketiadaan `userId` & `customerEmail`).
- **Sinyal Monitoring Produksi**:
  - Pantau setiap kemunculan warning `[Refund] Midtrans direct refund warning` dan query `PaymentLog` di mana `rawData->>'directRefundSucceeded' = 'false'` untuk metode direct refund (`credit_card`, `gopay`, `qris`, `shopeepay`).
  - Pantau baris tabel `Refund` yang tertahan pada status `PENDING` lebih dari 5 menit (indikasi crash antara Phase 2 dan Phase 3).
  - Pantau log error `[AutoRefund] Gagal memproses refund otomatis`.

---

## 7. Referensi Silang

- Alur hulu pembatalan pesanan di `OrderModule`: [Cancellation & Closed-Loop Refund](../../order-module/20-business-flows/cancellation-and-closed-loop-refund.md)
- Pengajuan refund manual oleh Finance Admin: [Inquiry Gateway & Rekonsiliasi Manual Admin](./admin-inquiry-and-manual-reconciliation.md)
- Pencairan dana vendor via IRIS (alokasi biaya Rp 5.000): [Disbursement Midtrans IRIS & Maker-Checker](./iris-payout-and-maker-checker.md)
- Model data `Payment`, `Refund`, `PaymentLog`: [ERD & Data Dictionary](../10-data-model/erd-and-data-dictionary.md)
- Kontrak API & kode error: [API Reference](../30-api-reference/README.md) dan [Error Codes](../30-api-reference/error-codes.md)
