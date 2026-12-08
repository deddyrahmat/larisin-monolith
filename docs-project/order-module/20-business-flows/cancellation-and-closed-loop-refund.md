---
title: Pembatalan Pesanan & Pengembalian Dana Tertutup (Cancellation & Closed-Loop Refund)
module: order-module
doc_type: explanation
status: stable
owner: "@team-order"
last_reviewed: 2026-12-08
source_of_truth:
  - src/modules/order/service/parent-order.service.ts
  - src/modules/order/service/order-event.handler.ts
  - src/modules/order/service/voucher.service.ts
  - src/modules/order/domain/voucher-allocation.policy.ts
  - src/modules/order/controller/order.controller.ts
  - src/modules/order/controller/vendor.order.controller.ts
  - src/modules/order/dto/order.dto.ts
  - src/modules/payment/service/payment.service.ts
  - src/prisma/order/schema.prisma
---

# Pembatalan Pesanan & Pengembalian Dana Tertutup (Cancellation & Closed-Loop Refund)

Dokumen ini membedah aturan pembatalan pesanan berbasis fase (*phase-based cancellation*) di `OrderModule`, termasuk perbedaan krusial antara pembatalan instan (`PENDING`, `PAID`, `PROCESSING`), mekanisme permintaan batal pada status `PACKED` (menggunakan kolom timestamp `cancelRequestedAt`, **bukan** enum baru), larangan keras pembatalan setelah `SHIPPED`, kalkulasi refund proporsional terhadap diskon voucher platform (`buyerPaidAmount`), pemulihan `UserVoucher`, *cascade* ke `ParentOrder`, serta delegasi **Closed-Loop Refund** ke `PaymentModule`.

---

## 1. Konteks, Aktor & Prakondisi

- **Tujuan Bisnis**: Melindungi pembeli dan penjual secara adil pada setiap tahap pemenuhan (standar Shopee/Tokopedia 2026): pembeli bebas membatalkan seketika sebelum barang dikemas, penjual tetap terlindungi saat barang sudah dikemas/dikirim, dan pengembalian dana dirancang kembali melalui kanal pembayaran asal (*Closed-Loop Refund*) sebesar uang riil yang dibayarkan pembeli agar tidak terjadi eksploitasi penguangan voucher (catatan implementasi aktual fallback `PaymentModule` dirinci pada Bagian 3.4 & 4).
- **Aktor Terlibat**:
  - **Customer (Pembeli)**: Mengajukan pembatalan via `POST /api/v1/orders/suborder/:subOrderId/cancel` (`CancelSubOrderDto` dengan field opsional `reasonCode`, `reason`, `note`).
  - **Vendor Owner / Staff (`order:cancel`)**: Membatalkan pesanan toko (atau menyetujui permintaan batal pembeli saat `PACKED`) via `POST /api/v1/orders/suborder/:id/vendor-cancel`.
  - **PaymentModule (`PaymentService` / `PaymentRefundService`)**: Mendengar event `suborder.cancelled_refund_required` untuk mengeksekusi refund tertutup ke Midtrans Direct Refund (atau menandai `PROCESSED` dengan catatan `PaymentLog` untuk rekonsiliasi manual VA/transfer bank — belum ada tabel Buyer Refund Wallet).
  - **ProductCatalogModule / NotificationModule / ChatModule**: Mendengar `suborder.cancelled` untuk mengembalikan stok produk, mengirim notifikasi, dan menutup chat transaksi.
- **Prakondisi**:
  - Pembeli wajib terautentikasi (`JwtAuthGuard`) dan merupakan pemilik `SubOrder` (`subOrder.userId === userId`).
  - Penjual wajib memiliki permission `order:cancel` pada `subOrder.shopId` (atau Admin global).

---

## 2. Diagram Alur (Sequence Diagram)

```mermaid
sequenceDiagram
    autonumber
    actor Buyer as Customer
    actor Vendor as Vendor (order:cancel)
    participant Svc as ParentOrderService
    participant DB as OrderPrismaService (PostgreSQL)
    participant Evt as EventEmitter2
    participant Pay as PaymentModule (Midtrans Refund)
    participant Prod as ProductCatalogModule

    Note over Buyer,DB: Skenario A — Pembeli Batal pada Status PENDING / PAID / PROCESSING (Instan)
    Buyer->>Svc: POST /api/v1/orders/suborder/:id/cancel { reasonCode, reason, note }
    Svc->>Svc: Hitung effectiveBuyerPaidAmount (dikurangi alokasi voucher proporsional)
    Svc->>DB: BEGIN prisma.$transaction
    Svc->>DB: subOrder.update({ status: CANCELLED, paymentStatus: isPaid ? REFUNDED : unchanged, cancelledBy: BUYER })
    opt Tidak ada SubOrder aktif lain di ParentOrder
        Svc->>DB: parentOrder.update({ status: CANCELLED, paymentStatus: isPaid ? REFUNDED : unchanged })
        opt parentOrder.voucherId ada
            Svc->>DB: userVoucher.updateMany({ where: { voucherId, userId, isUsed: true }, data: { isUsed: false } })
        end
    end
    Svc->>DB: COMMIT prisma.$transaction
    Svc->>Evt: emit("suborder.cancelled", { subOrderId, items[], buyerPaidAmount, ... })
    Evt-->>Prod: Kembalikan stok produk
    opt isPaid && effectiveBuyerPaidAmount > 0
        Svc->>Evt: emit("suborder.cancelled_refund_required", { subOrderId, parentOrderId, amount: effectiveBuyerPaidAmount })
        Evt-->>Pay: Eksekusi Midtrans Direct Refund (silent fallback PROCESSED jika gagal)
    end

    Note over Buyer,Vendor: Skenario B — Pembeli Batal pada Status PACKED (Menunggu Persetujuan Seller 24 Jam)
    Buyer->>Svc: POST /api/v1/orders/suborder/:id/cancel
    Svc->>DB: subOrder.update({ cancelRequestedAt: now(), cancelReasonCode, cancelReason, cancelNote })
    Note right of DB: SubOrder.status TETAP "PACKED" (bukan enum CANCEL_REQUESTED)
    Svc->>Evt: emit("suborder.cancel_requested", { subOrderId, shopId, reason, buyerPaidAmount })
    alt Vendor Menyetujui Pembatalan
        Vendor->>Svc: POST /api/v1/orders/suborder/:id/vendor-cancel { reason }
        Svc->>DB: Transaksi CANCELLED + REFUNDED + cascade ParentOrder
        Svc->>Evt: emit("suborder.cancelled") & emit("suborder.cancelled_refund_required")
    else Vendor Menolak dengan Mengirim Barang
        Vendor->>Svc: PUT /api/v1/orders/suborder/:id/status { status: "SHIPPED", trackingNumber }
        Note right of Vendor: Pesanan lanjut ke SHIPPED; permintaan batal tidak berlaku lagi
    end
```

---

## 3. Tahapan Eksekusi & Aturan Bisnis

### 3.1 Matriks Aturan Pembatalan Berbasis Fase (`SubOrderStatus`)

| Status `SubOrder` | Aksi Pembeli (`POST /cancel`) | Aksi Vendor (`POST /vendor-cancel`) | Dampak Refund & Voucher |
|---|---|---|---|
| `PENDING` | **Batal Instan** (`status = CANCELLED`, `cancelledBy = BUYER`) | Ditolak (`400`: vendor hanya boleh batal saat `PAID`, `PROCESSING`, `PACKED`) | Tidak ada refund (belum bayar). Jika seluruh `SubOrder` batal, `UserVoucher.isUsed` dipulihkan ke `false`. |
| `PAID` | **Batal Instan** (`status = CANCELLED`, `paymentStatus = REFUNDED`) | **Batal Instan** (`cancelledBy = SELLER`) | Memancarkan `suborder.cancelled_refund_required` sebesar `effectiveBuyerPaidAmount`. |
| `PROCESSING` | **Batal Instan** (`status = CANCELLED`, `paymentStatus = REFUNDED`) | **Batal Instan** (`cancelledBy = SELLER`) | Memancarkan `suborder.cancelled_refund_required` sebesar `effectiveBuyerPaidAmount`. |
| `PACKED` | **Permintaan Batal (Non-Instan)**: Set `cancelRequestedAt = new Date()`, status DB **tetap `PACKED`**, emit `suborder.cancel_requested` (SLA 24 jam). Jika sudah pernah diminta, kembalikan respons idempoten `cancelRequested: true`. | Menyetujui via `vendor-cancel` (menjadi `CANCELLED` + refund), **atau** menolak secara implisit dengan memproses pengiriman (`PUT /status` ke `SHIPPED` + resi). | Refund baru dipicu setelah vendor mengeksekusi `vendor-cancel`. |
| `SHIPPED` | **Hard Block (`400 Bad Request`)**: *"Pesanan yang sudah dalam proses pengiriman tidak dapat dibatalkan..."* | **Hard Block (`400 Bad Request`)** | Tidak boleh batal; pembeli harus menunggu barang tiba lalu mengajukan komplain/retur. |
| `DELIVERED`, `COMPLETED`, `RETURNED` | **Hard Block (`400 Bad Request`)** | **Hard Block (`400 Bad Request`)** | Gunakan alur [Disputes & Returns](./disputes-returns-and-evidence-media.md). |
| `CANCELLED` | **Hard Block (`400 Bad Request`)**: *"Pesanan sudah dibatalkan sebelumnya."* | **Hard Block (`400 Bad Request`)** | Tidak ada mutasi ulang. |

> [!IMPORTANT]
> **Tidak Ada Enum `CANCEL_REQUESTED` di Database**: Pada `src/prisma/order/schema.prisma`, `SubOrderStatus` tidak memiliki nilai `CANCEL_REQUESTED`. Status permintaan batal pada fase `PACKED` direpresentasikan melalui kolom **`SubOrder.cancelRequestedAt`** (`DateTime?`). Pada `SubOrderResponseDto.cancellationInfo`, backend mengekspos flag turunan `isCancelPendingSellerApproval` (`status === 'PACKED' && !!cancelRequestedAt`) agar UI Storefront dan Seller Center menampilkan badge *"Menunggu Persetujuan Pembatalan"*.

### 3.2 Rumus Alokasi Diskon Voucher Persisten (Item-Level Prorata) & Anti-Voucher-Cashout

Agar pembeli tidak bisa "mencairkan" voucher subsidi platform menjadi uang tunai dan agar toko non-eligible pada transaksi multi-kategori tidak ikut terpotong diskonnya, sistem membaca alokasi persisten `SubOrder.discountAmount` (yang sudah dipecah per `SubOrderItem.allocatedDiscount` saat `createParentOrder()` memakai *Largest Remainder Method*) melalui helper tunggal `resolveSubOrderAllocatedDiscount()`:

```ts
// Memprioritaskan nilai persisten SubOrder.discountAmount (termasuk eksplisit Rp 0 untuk toko non-eligible).
// Fallback rasio parentSubtotal HANYA dipakai untuk order legacy pra-migrasi (SubOrder.discountAmount === null).
const allocatedDiscount = resolveSubOrderAllocatedDiscount({
  persistedSubOrderDiscount: subOrder.discountAmount,
  subOrderSubtotal: subtotalDec.toNumber(),
  parentSubtotal: Number(subOrder.parentOrder.subtotal || 0),
  parentDiscount: Number(subOrder.parentOrder.discountAmount || 0),
});

// Uang riil yang dikembalikan ke pembeli (tidak pernah negatif)
const effectiveBuyerPaidAmount = Math.max(
  0,
  subtotalDec.plus(shippingDec).minus(allocatedDiscount).toNumber(),
);
```

Contoh konkret (Mixed-Category Multi-Toko):

- Pembeli checkout 2 toko dalam 1 `ParentOrder`: Toko A (Elektronik, subtotal Rp 100.000, ongkir Rp 15.000) dan Toko B (Fashion, subtotal Rp 100.000, ongkir Rp 15.000) memakai voucher kategori Elektronik Rp 20.000 (`CART_TOTAL`).
- Saat checkout, `allocateVoucherDiscountProrata()` menulis `SubOrder A.discountAmount = Rp 20.000` dan `SubOrder B.discountAmount = Rp 0`.
- Jika Toko B (Fashion) dibatalkan setelah `PAID`: `allocatedDiscount = Rp 0` → refund utuh **Rp 115.000** (`100.000 + 15.000`).
- Jika Toko A (Elektronik) dibatalkan setelah `PAID`: `allocatedDiscount = Rp 20.000` → refund adil **Rp 95.000** (`100.000 + 15.000 - 20.000`), subsidi platform tidak bocor.

### 3.3 Cascade `ParentOrder`, Pemulihan `UserVoucher` (Gaya Shopee) & Auto-Release Pembayaran Gagal/Expired

Di dalam `prisma.$transaction`:

1. Setelah `SubOrder` diubah menjadi `CANCELLED`, sistem mencari `SubOrder` lain pada `parentOrderId` yang sama dengan `status: { notIn: ['CANCELLED', 'RETURNED'] }`.
2. Jika jumlahnya `0` (seluruh toko pada invoice tersebut sudah batal/retur):
   - `ParentOrder.status` ikut di-update menjadi `CANCELLED`.
   - `ParentOrder.paymentStatus` di-update menjadi `REFUNDED` (jika `isPaid`), atau mempertahankan status sebelumnya (mis. `UNPAID`).
   - **Aturan Pemulihan Voucher (`VoucherService.restoreVoucherOnCancelInTx`)**:
     - **Batal Sebelum Bayar (`!isPaid`)**: Mengembalikan `UserVoucher.isUsed = false`, `usedAt = null`, dan `Voucher.usedCount - 1`.
     - **100% Dibatalkan Penjual Sebelum Kirim (`vendorCancelSubOrder`)**: Jika seluruh `SubOrder` pada `ParentOrder` memiliki `cancelledBy === 'SELLER'` (100% kesalahan penjual, tidak ada cancel pembeli), voucher dipulihkan dengan syarat `requireStillValid: true` (voucher belum expired/ended/deleted).
     - **Batal Pembeli Setelah Bayar / Parsial**: Voucher **hangus** (tidak dipulihkan).
3. **Auto-Release Kuota Voucher & Stok pada `payment.expired` / `payment.failed`**:
   - `OrderEventHandler` mendengarkan event `payment.expired` dan `payment.failed` lalu memanggil `ParentOrderService.cancelUnpaidParentOrderFromPaymentEvent()` (dengan `SELECT ... FOR UPDATE` pada `parent_orders`).
   - Jika `ParentOrder` masih `PENDING` / belum `PAID`, seluruh `SubOrder` non-final diubah menjadi `CANCELLED` (`cancelledBy: 'SYSTEM'`), `ParentOrder.paymentStatus` diset ke `EXPIRED`/`FAILED`, kuota voucher + `UserVoucher` langsung dipulihkan (`restoreVoucherOnCancelInTx`), dan event `suborder.cancelled` dipancarkan untuk melepaskan reservasi stok produk.

### 3.4 Delegasi Closed-Loop Refund ke `PaymentModule`

`OrderModule` tidak pernah memanggil API Midtrans secara langsung. Saat `isPaid && effectiveBuyerPaidAmount > 0`, `ParentOrderService` memancarkan event `suborder.cancelled_refund_required` dengan payload `{ subOrderId, parentOrderId, shopId, userId, amount: effectiveBuyerPaidAmount, reason, reasonCode, note, timestamp }`. `PaymentService` / `PaymentRefundService` (`src/modules/payment/service/payment-refund.service.ts`) mendengar event ini untuk mengeksekusi refund ke kanal pembayaran asal (*Closed-Loop Refund*). Detail ringkasan refund (`paymentMethod`, `bankCode`, `destinationLabel`, `estimatedSla`, `refundStatus`, `transactionId`) dihidrasi kembali saat membaca order melalui `PAYMENT_CONTRACT.getPaymentsRefundSummaryByOrderIds()`.

> [!WARNING] Implementation Note
> Beberapa detail dan celah pada implementasi kode saat ini:
> 1. **Silent Fallback Status Refund di `PaymentModule` (Penting untuk Operasional & Rekonsiliasi!)**:
>    - Apabila panggilan Midtrans Direct Refund gagal (error jaringan/API atau metode pembayaran VA/bank transfer tidak mendukung Direct Refund), `PaymentRefundService` menangkap error tersebut dan **tetap menandai `Refund.status = 'PROCESSED'`** di database `larisin_payments`. Sinyal kegagalan `directRefundSucceeded: false` **hanya** ditulis ke kolom JSON `PaymentLog.rawData`.
>    - Akibatnya, `PAYMENT_CONTRACT.getPaymentsRefundSummaryByOrderIds()` tetap melaporkan `refundStatus: 'PROCESSED'` ke `OrderModule` dan UI pembeli — **bukan** `FAILED` atau `PENDING`. Selain itu, saat ini terdapat **0 retry cron** di `PaymentModule` dan **belum ada tabel Buyer Refund Wallet** untuk VA/transfer bank (memerlukan rekonsiliasi manual dari `PaymentLog`). Lihat detail lengkapnya di [Closed-Loop Refund & Cost Allocation](../../payment-module/20-business-flows/closed-loop-refund-and-cost-allocation.md) dan [Payment Data Privacy & Operations](../../payment-module/40-security/data-privacy-and-operations.md).
> 2. **Tidak Ada `@Cron` Auto-Approve 24 Jam untuk Permintaan Batal `PACKED`**: Pesan respons ke pembeli menyebut *"Penjual memiliki waktu 24 jam untuk merespons"*, namun saat ini belum ada *scheduled job* (`@Cron`) yang otomatis menyetujui pembatalan jika `cancelRequestedAt` melewati 24 jam tanpa respons penjual.
> 3. **Kebijakan Pemulihan Voucher pada `cancelSubOrder()` vs `vendorCancelSubOrder()` (Telah Diseragamkan — Wave 2026-12-08)**:
>    - `cancelSubOrder()` (oleh pembeli) **hanya** memulihkan voucher jika `!isPaid` dan seluruh `SubOrder` batal; batal pembeli setelah `PAID` menghanguskan voucher.
>    - `vendorCancelSubOrder()` (oleh penjual) memulihkan voucher dengan `requireStillValid: true` hanya bila **100% `SubOrder`** pada `ParentOrder` dibatalkan murni oleh `SELLER`.
>    - `cancelUnpaidParentOrderFromPaymentEvent()` (otomatis via `payment.expired` / `payment.failed`) selalu memulihkan voucher dan stok produk untuk `ParentOrder` yang belum dibayar.
> 4. **Tidak Ada DTO Validation pada `POST /orders/suborder/:id/vendor-cancel`**: `VendorSubOrderController.vendorCancelSubOrder()` hanya mengekstrak `@Body('reason') reason: string` (tanpa class DTO untuk `reasonCode`/`note`).
> 5. **Kolom `cancelledByUserId` Belum Diisi**: Baik `cancelSubOrder()` maupun `vendorCancelSubOrder()` mengisi `cancelledBy` (`BUYER`/`SELLER`) dan `cancelledAt`, tetapi belum menyimpan ID aktor ke `SubOrder.cancelledByUserId`.

---

## 4. Matriks Edge Cases, Kegagalan & Rollback

| Skenario / Edge Case | Perilaku Sistem | HTTP Status & `error.code` | Dampak / Rollback |
|---|---|---|---|
| Pembeli mencoba membatalkan pesanan milik user lain | Pengecekan `subOrder.userId !== userId` melempar `BadRequestException('Akses ditolak')` | `400 BAD_REQUEST` | Tidak ada perubahan state |
| Pembeli mencoba membatalkan pesanan `SHIPPED`, `DELIVERED`, `COMPLETED`, atau `RETURNED` | Ditolak keras oleh *Golden Rule* di awal `cancelSubOrder()` | `400 BAD_REQUEST` | Pesanan tetap berjalan; diarahkan ke menu komplain/retur |
| Pembeli mengajukan batal `PACKED` dua kali | Karena `subOrder.cancelRequestedAt` sudah terisi, langsung mengembalikan `{ ...subOrder, cancelRequested: true }` tanpa emit ulang | `200 OK` / `201 Created` | Idempoten; tidak ada duplikasi notifikasi ke penjual |
| Vendor memanggil `vendor-cancel` pada pesanan `PENDING` atau `SHIPPED` | Ditolak oleh whitelist `['PAID', 'PROCESSING', 'PACKED']` | `400 BAD_REQUEST` | Tidak ada perubahan state |
| Pesanan `PAID` bernilai Rp 0 setelah voucher (`effectiveBuyerPaidAmount === 0`) | `SubOrder` tetap diubah menjadi `CANCELLED`, tetapi event `suborder.cancelled_refund_required` **tidak** dipancarkan | `200 OK` / `201 Created` | Mencegah request refund Rp 0 ke Midtrans |
| `PaymentRefundService` gagal memproses Direct Refund di Midtrans (atau metode VA/bank transfer) | `SubOrder` sudah berstatus `CANCELLED` + `paymentStatus: REFUNDED`; di `PaymentModule`, error Midtrans ditangkap dan **`Refund.status` tetap ditulis `'PROCESSED'`** sementara flag `directRefundSucceeded: false` hanya dicatat di `PaymentLog.rawData` (0 retry cron; belum ada tabel Buyer Refund Wallet) | `201 Created` | `PAYMENT_CONTRACT` tetap melaporkan `refundInfo.refundStatus = 'PROCESSED'`; tim Finance Ops **wajib** mengaudit `PaymentLog.rawData` untuk proses refund manual (lihat [Payment Operations Runbook](../../payment-module/40-security/data-privacy-and-operations.md)) |

---

## 5. Concurrency & Race Conditions

1. **Double Cancel Request pada Status `PAID`/`PROCESSING`**:
   - Karena pengecekan `if (subOrder.status === 'CANCELLED')` dilakukan **sebelum** `prisma.$transaction` dan `tx.subOrder.update()` hanya memfilter `where: { id: subOrderId }` (tanpa `status: { not: 'CANCELLED' }`), dua request batal yang masuk pada milidetik yang sama bisa sama-sama lolos dan memancarkan event `suborder.cancelled` serta `suborder.cancelled_refund_required` dua kali. `PaymentModule` wajib menangani idempotensi refund berdasarkan `subOrderId`.
2. **Pembeli Klik Batal Bersamaan dengan Vendor Klik Kirim (`SHIPPED`)**:
   - Jika `cancelSubOrder()` membaca `PROCESSING` sementara `updateSubOrderStatus()` mengubahnya ke `SHIPPED` beberapa milidetik sebelum `cancelSubOrder()` menulis `CANCELLED`, pesanan yang sudah dikirim bisa tertimpa menjadi `CANCELLED`. Disarankan menambahkan *optimistic concurrency guard* pada `where` clause (mis. `status: { in: ['PENDING', 'PAID', 'PROCESSING'] }`).

---

## 6. Observability, Audit & Domain Events

- **Audit Log**: Kolom `cancelReasonCode`, `cancelReason`, `cancelNote`, `cancelledBy` (`BUYER` | `SELLER` | `ADMIN` | `SYSTEM`), `cancelledAt`, dan `cancelRequestedAt` tersimpan permanen di tabel `sub_orders`.
- **Domain Events (`EventEmitter2`)**:
  - `suborder.cancel_requested` (saat `PACKED`) → didengar oleh `NotificationListener`.
  - `suborder.cancelled` (saat resmi `CANCELLED`, membawa `items[]` & `buyerPaidAmount`) → didengar oleh `ProductEventListener` (restorasi stok), `NotificationListener`, `ChatListener`, dan `PaymentGateway` (WebSocket).
  - `suborder.cancelled_refund_required` (saat `isPaid && effectiveBuyerPaidAmount > 0`) → didengar oleh `PaymentService` untuk Closed-Loop Refund.
- **Sinyal Monitoring**:
  - Pantau jumlah `SubOrder` dengan `status = 'PACKED'` dan `cancelRequestedAt < NOW() - INTERVAL '24 hours'` karena belum ada cron auto-approve.
  - Rekonsiliasi berkala antara `SubOrder` berstatus `CANCELLED` + `paymentStatus = REFUNDED` terhadap status refund aktual di `PaymentModule`.

---

## 7. Referensi Silang

- Mesin status pesanan & pemenuhan: [Order State Machine & Fulfillment](./order-state-machine-and-fulfillment.md)
- Komplain, retur & refund pasca-terima: [Disputes, Returns & Evidence Media](./disputes-returns-and-evidence-media.md)
- Aturan voucher & subsidi platform: [Vouchers & Promo Security](./vouchers-and-promo-security.md)
- Skema kolom audit pembatalan: [ERD & Data Dictionary](../10-data-model/erd-and-data-dictionary.md)
- Daftar event lintas modul: [Internal Contract & Events](../30-api-reference/internal-contract-and-events.md)
