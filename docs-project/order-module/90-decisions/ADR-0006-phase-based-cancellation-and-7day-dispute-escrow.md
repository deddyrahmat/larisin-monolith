---
title: "ADR-0006: Pembatalan Berbasis Fase, Closed-Loop Refund Delegation & Proteksi Sengketa Escrow 7 Hari"
module: order-module
doc_type: adr
status: accepted
owner: "@team-order"
last_reviewed: 2026-11-24
source_of_truth:
  - src/prisma/order/schema.prisma
  - src/modules/order/service/parent-order.service.ts
  - src/modules/order/controller/order.controller.ts
  - src/modules/order/controller/vendor.order.controller.ts
  - src/modules/order/controller/admin.order.controller.ts
  - src/modules/payment/service/payment.service.ts
---

# ADR-0006: Pembatalan Berbasis Fase, Closed-Loop Refund Delegation & Proteksi Sengketa Escrow 7 Hari

## Context and Problem Statement

Penanganan pembatalan pesanan dan pengembalian barang/dana (*return & dispute*) merupakan titik risiko tertinggi bagi kecurangan (*buyer fraud* maupun *seller fraud*) dan kebocoran finansial di marketplace:

1. Jika pembeli boleh membatalkan secara sepihak saat paket sudah dibawa kurir (`SHIPPED`), penjual kehilangan barang fisik sekaligus dana.
2. Jika pengembalian dana dieksekusi langsung dari `OrderModule` ke Midtrans, batas *Separation of Concerns* dengan `PaymentModule` terlanggar dan rawan *double refund* maupun selisih nominal refund (terutama pada checkout multi-toko bervoucher).
3. Jika tombol komplain langsung hilang begitu pesanan berstatus `COMPLETED`, pembeli tidak memiliki jendela garansi apabila kerusakan baru ditemukan dalam beberapa hari setelah paket diterima.

---

## Decision Drivers

- **Perlindungan Seimbang Pembeli & Penjual**: Aturan tegas berbasis fase logistik mencegah kecurangan kedua belah pihak.
- **Closed-Loop Financial Integrity**: Dana refund harus kembali ke kanal pembayaran asal melalui `PaymentModule` dengan plafon ketat `buyerPaidAmount` (setelah alokasi diskon voucher proporsional).
- **Perlindungan Escrow 7 Hari**: Memberikan jendela komplain 7 hari kalender pasca-`COMPLETED` dan menahan dana dalam kategori `escrowGross` selama sengketa aktif.

---

## Considered Options

- **Opsi 1**: Membolehkan pembatalan bebas oleh pembeli sampai `DELIVERED` dan mengeksekusi API refund Midtrans langsung dari `ParentOrderService`.
- **Opsi 2**: Memblokir pembatalan total setelah `PAID` (hanya lewat Customer Service manual) dan menutup komplain begitu `COMPLETED`.
- **Opsi 3**: Menerapkan **Pembatalan Berbasis Fase** (`PENDING`, `PAID`/`PROCESSING`, `PACKED` via `cancelRequestedAt` 24 jam, hard-block `SHIPPED`), mendelegasikan **Closed-Loop Refund** ke `PaymentModule` via event `suborder.cancelled_refund_required`, dan memberlakukan **Garansi Sengketa Escrow 7 Hari** pasca-`COMPLETED` dengan arbitrase admin (`BUYER` / `SELLER`).

---

## Decision Outcome

Opsi terpilih: **Opsi 3**, karena menyelaraskan perlindungan konsumen dan penjual dengan standar Shopee/Tokopedia sekaligus menjaga kemurnian batas `OrderModule` ↔ `PaymentModule`.

Aturan baku yang berjalan di `ParentOrderService`:

1. **Pembatalan Berbasis Fase (`cancelSubOrder`)**:
   - `PENDING`: Batal instan (`Rp 0` refund); jika seluruh sub-order batal, `ParentOrder` menjadi `CANCELLED` dan `UserVoucher.isUsed` dipulihkan ke `false`.
   - `PAID` / `PROCESSING`: Batal instan + memancarkan `suborder.cancelled` dan `suborder.cancelled_refund_required` sebesar `effectiveBuyerPaidAmount`.
   - `PACKED`: Tidak langsung membatalkan; menyimpan timestamp `SubOrder.cancelRequestedAt` (bukan enum baru) dan memancarkan `suborder.cancel_requested` (SLA respons penjual 24 jam).
   - `SHIPPED` / `DELIVERED` / `COMPLETED` / `RETURNED`: **Hard block `400 Bad Request`**.
2. **Closed-Loop Refund Delegation**: `OrderModule` tidak pernah memanggil HTTP API Midtrans; pemrosesan refund didelegasikan penuh ke `PaymentModule` (`@OnEvent('suborder.cancelled_refund_required')`), dan pembacaan status refund memakai `PAYMENT_CONTRACT`.
3. **Proteksi Sengketa 7 Hari & Escrow Freeze**:
   - `requestSubOrderDispute` mengizinkan komplain pada `DELIVERED` atau `COMPLETED` dengan selisih waktu `<= 7 hari` (`SubOrder.updatedAt`), menetapkan `sellerResponseDeadline = NOW + 3 hari` (SLA 3×24 jam), membatasi `refundAmount <= buyerPaidAmount`, dan mengubah `SubOrder.status` menjadi `RETURN_REQUESTED`.
   - Alur berlanjut sesuai respon penjual (`ACCEPT_REFUND` / `ACCEPT_RETURN_GOODS` / `REJECT`) hingga konfirmasi terima retur atau mediasi admin (`winner: 'BUYER' | 'SELLER'`).

> [!WARNING] Implementation Note
> 1. **Zero `@Cron` Scheduler di `OrderModule`**: Saat ini `OrderModule` memiliki **0 `@Cron` scheduler**. Fungsi auto-approve SLA 3×24 jam `evaluateExpiredDisputes()` hanya dijalankan secara **lazy** (fire-and-forget) di dalam `ParentOrderService.getShopOrders()` (baris 2381). Artinya, apabila sebuah toko tidak membuka halaman pesanan masuknya, sengketa yang melewati deadline 3×24 jam tidak akan otomatis disetujui hingga halaman pesanan toko diakses. Selain itu, tidak ada cron auto-approve untuk `cancelRequestedAt` 24 jam pada status `PACKED`. Penjadwalan `@Cron` terjadwal di `OrderModule` merupakan item prioritas operasional berikutnya.
> 2. **Silent Fallback Refund di `PaymentModule` (Cross-Module Reality)**: Meskipun keputusan desain ini mendelegasikan *Closed-Loop Refund* ke `PaymentModule`, implementasi aktual `PaymentRefundService` saat ini menangkap kegagalan Midtrans Direct Refund dan **tetap menandai `Refund.status = 'PROCESSED'`** (hanya mencatat `directRefundSucceeded: false` di `PaymentLog.rawData`), memiliki **0 retry cron**, dan **belum memiliki tabel Buyer Refund Wallet** untuk metode VA/transfer bank. Lihat [Closed-Loop Refund & Cost Allocation](../../payment-module/20-business-flows/closed-loop-refund-and-cost-allocation.md) dan [Payment Data Privacy & Operations](../../payment-module/40-security/data-privacy-and-operations.md).

### Positive Consequences

- Nol kasus *chargeback* akibat pembatalan sepihak saat paket sudah di kurir.
- Nominal refund tidak pernah melebihi uang riil yang dibayar pembeli (`buyerPaidAmount`), mencegah eksploitasi voucher untuk mencairkan dana tunai.
- Pemisahan tanggung jawab dengan `PaymentModule` tetap bersih dan mudah diaudit.

### Negative Consequences

- Sengketa yang melewati SLA 3×24 jam belum tereksekusi tepat waktu pada detik kedaluwarsa karena evaluasi masih bersifat lazy di `getShopOrders()`.
- Tidak adanya enum `CANCEL_REQUESTED` mengharuskan seluruh query/UI memeriksa pasangan `(status === 'PACKED' && cancelRequestedAt !== null)`.
- **Revisit Trigger**: Segera tambahkan `OrderMaintenanceScheduler` berbasis `@Cron` (dengan Redis distributed lock) untuk mengeksekusi `evaluateExpiredDisputes()`, auto-cancel `PACKED` > 24 jam, dan auto-complete `DELIVERED` > 2×24 jam sebelum skala transaksi melebihi 1.000 order/hari.

---

## Pros and Cons of the Options

### Opsi 1: Pembatalan Bebas + Direct Midtrans Call di OrderModule

- **Good**, karena alur kode pembatalan lebih pendek.
- **Bad**, karena membuka celah kecurangan barang sudah dikirim namun dibatalkan, serta menciptakan ketergantungan kuat (*tight coupling*) ke kredensial Midtrans di `OrderModule`.

### Opsi 2: Blokir Batal Setelah `PAID` & Tanpa Jendela 7 Hari

- **Good**, karena beban logika state machine sangat minim.
- **Bad**, karena meningkatkan tiket CS manual secara drastis dan menurunkan kepercayaan pembeli terhadap garansi marketplace.

### Opsi 3: Phase-Based Cancel + Refund Delegation + 7-Day Dispute Escrow (Terpilih)

- **Good**, karena melindungi kedua belah pihak secara otomatis, menjaga batas modul, dan mematuhi standar industri e-commerce Indonesia 2026.
- **Bad**, karena membutuhkan penjadwal background (`@Cron`) agar SLA timeout tidak bergantung pada pemicuan lazy.
