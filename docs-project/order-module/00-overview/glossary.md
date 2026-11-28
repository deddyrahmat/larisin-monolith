---
title: Glosarium Istilah Domain Order & Commerce
module: order-module
doc_type: explanation
status: stable
owner: "@team-order"
last_reviewed: 2026-11-24
source_of_truth:
  - src/prisma/order/schema.prisma
  - src/modules/order/service/parent-order.service.ts
  - src/modules/order/service/cart.service.ts
  - src/modules/order/service/settings.service.ts
  - src/modules/order/service/internal-shipping.service.ts
---

# Glosarium Istilah Domain Order & Commerce

Kamus ini menjelaskan 26 istilah inti pada **Order Module** agar developer junior, frontend, QA, finance ops, dan product manager memiliki bahasa bersama (*ubiquitous language*) yang konsisten.

---

## 1. Istilah Keranjang, Checkout & Struktur Pesanan

| Istilah | Definisi Ringkas & Konteks di Larisin | Lokasi Kode Utama |
|---|---|---|
| **Force-Login Cart** | Kebijakan melarang *guest cart* di browser untuk mencegah kebocoran privasi pada perangkat bersama. Pembeli wajib login untuk memanggil `/api/v1/cart/*` dan wajib menjalankan `clearCart()` saat logout. | `src/modules/order/controller/cart.controller.ts` |
| **`ParentOrder`** | Invoice gabungan tingkat transaksi pembayaran (1 `ParentOrder` = 1 transaksi Midtrans Snap) yang menaungi 1 atau lebih `SubOrder` dari berbagai toko dalam satu kali checkout. | `src/prisma/order/schema.prisma` |
| **`SubOrder`** | Pesanan operasional per toko (`shopId`) yang dipecah secara atomik dari `ParentOrder`. Memiliki kurir, resi, status fulfillment, pembatalan, dan sengketa masing-masing. | `src/prisma/order/schema.prisma` |
| **`SubOrderItem` Snapshot** | Salinan permanen nama produk, gambar, harga satuan, kuantitas, dan subtotal pada waktu checkout agar histori invoice kebal terhadap perubahan katalog di masa depan. | `src/prisma/order/schema.prisma` |
| **Single Shipment Package per Merchant** | Aturan bahwa seluruh barang dari toko yang sama dalam satu checkout digabung menjadi 1 paket pengiriman fisik dengan 1 pilihan kurir dan berat gabungan (default 300g/item). | `src/modules/order/service/parent-order.service.ts` |
| **Legacy Single-Vendor Order** | Tiga tabel lama (`Order`, `OrderItem`, `ShippingDetails`) yang masih dipertahankan di `OrderService` untuk kompatibilitas mundur (memakai tipe `Float` dan pajak flat 10%). Jangan dipakai untuk fitur baru. | `src/modules/order/service/order.service.ts` |
| **`InternalShippingService`** | Layanan kalkulasi ongkir mock deterministik (7 provinsi, 10 kota, tanpa query tabel wilayah `UserModule`) dengan rumus `10000 + ceil(w/1000)*5000 + (origin !== destination ? 10000 : 0)` yang dipakai `ShippingService` dan multi-store checkout aktif (RajaOngkir `ShippingGatewayClient` hanya aktif di `OrderService` legacy). | `src/modules/order/service/internal-shipping.service.ts` |

---

## 2. Istilah Finansial, Voucher & Laporan

| Istilah | Definisi Ringkas & Konteks di Larisin | Lokasi Kode Utama |
|---|---|---|
| **Admin Fee / Commission Rate** | Persentase biaya layanan platform (default `2.0%` di `PlatformSettings.commissionRate`) yang disalin ke `SubOrder.adminFeePercent` dan dihitung **hanya dari `subtotal` produk** (ongkir bebas komisi). | `src/modules/order/service/parent-order.service.ts` |
| **100% Platform-Funded Voucher Subsidy** | Kebijakan bahwa diskon voucher resmi platform ditanggung 100% oleh Larisin (`platformSubsidy = allocatedDiscount`). Nilai pencairan bersih penjual (`netPayoutAmount`) tidak pernah berkurang akibat voucher platform. | `src/modules/order/service/parent-order.service.ts` |
| **Proportional Discount Allocation** | Pembagian nilai diskon voucher `ParentOrder` ke tiap `SubOrder` secara proporsional berdasarkan rasio subtotal toko (`round((subSubtotal / parentSubtotal) * parentDiscount)`), digunakan untuk menghitung refund parsial yang adil. | `src/modules/order/service/parent-order.service.ts` |
| **`buyerPaidAmount` vs `netPayoutAmount`** | `buyerPaidAmount = max(0, subtotal + shippingCost - allocatedDiscount)` adalah jumlah yang dibayar/direfund ke pembeli; `netPayoutAmount = subtotal + shippingCost - adminFeeAmount` adalah dana bersih yang masuk ke dompet penjual. | `src/modules/order/service/parent-order.service.ts` |
| **GMV SSOT (`sub_orders`)** | Aturan emas akuntansi bahwa seluruh angka GMV di dasbor Admin & Vendor WAJIB dihitung dari `sub_orders` (`CompletedGross + EscrowGross`), bukan `parent_orders`, agar pembatalan parsial tidak merusak GMV. | `src/modules/order/service/parent-order.service.ts` |
| **5-Step Financial Waterfall** | Alur rekonsiliasi 1-ke-1 antara Admin & Vendor: `GrossCompleted` → `-AdminFee` → `NetEarnings` → `-Withdrawals/Frozen` → `WalletBalance` (didukung `VENDOR_CONTRACT.getShopById`). | `src/modules/order/service/parent-order.service.ts` |
| **Category Eligibility Engine** | Logika evaluasi kelayakan voucher pada `POST /api/v1/vouchers/validate` yang memeriksa `minPurchase`, jendela waktu `startsAt`–`expiresAt`, dan kecocokan kategori barang di keranjang. | `src/modules/order/service/parent-order.service.ts` |
| **Anti-Zombie Voucher** | Mekanisme pencegahan voucher yang sudah dipakai (`isUsed: true`) muncul kembali di UI checkout melalui `GET /vouchers/my?includeUsed=true`, pruning `localStorage`, dan conditional `updateMany({ isUsed: false })` di transaksi checkout. | `src/modules/order/controller/voucher.controller.ts` |
| **Zero-Pollution Seeding** | Kebijakan bahwa `scripts/seed/seed-order.ts` hanya mengisi data master (`PlatformSettings` & 4 voucher resmi) dan sengaja membiarkan tabel `Cart`, `ParentOrder`, dan `SubOrder` kosong. | `scripts/seed/seed-order.ts` |

---

## 3. Istilah Status Pesanan, Pembatalan, Sengketa & UX

| Istilah | Definisi Ringkas & Konteks di Larisin | Lokasi Kode Utama |
|---|---|---|
| **Granular Status (`PACKED`)** | Status `SubOrderStatus.PACKED` yang disimpan eksplisit di PostgreSQL untuk membedakan pesanan yang sedang diproses vs sudah dikemas di gudang penjual (sekaligus batas pembatalan instan vs permintaan batal 24 jam). Di B2C UI digabung visual dengan `PROCESSING`. | `src/prisma/order/schema.prisma` |
| **Parent-Sub Cascade** | Sinkronisasi status otomatis dari `SubOrder` ke `ParentOrder`: saat seluruh sub-order `COMPLETED`/`CANCELLED`, `ParentOrder` naik ke `COMPLETED`; saat seluruhnya `CANCELLED`/`RETURNED`, `ParentOrder` menjadi `CANCELLED` (dan `paymentStatus = REFUNDED` bila sudah dibayar). | `src/modules/order/service/parent-order.service.ts` |
| **Cancel Request (`cancelRequestedAt`)** | Mekanisme pengajuan batal oleh pembeli pada status `PACKED` tanpa menambah enum status baru (mengisi kolom timestamp `SubOrder.cancelRequestedAt` dan memancarkan event `suborder.cancel_requested`). | `src/modules/order/service/parent-order.service.ts` |
| **Closed-Loop Refund** | Pengembalian dana melalui `PaymentModule` (dipicu event `suborder.cancelled_refund_required`) yang dirancang mengembalikan dana ke kanal asal (Midtrans Direct Refund untuk CC/E-Wallet/QRIS). **Catatan aktual**: belum ada tabel Buyer Refund Wallet untuk VA/transfer bank, dan bila Direct Refund gagal, `PaymentRefundService` tetap menandai `Refund.status = 'PROCESSED'` dengan flag `directRefundSucceeded: false` di `PaymentLog.rawData`. | `src/modules/order/service/parent-order.service.ts` |
| **7-Day Consumer Protection Window** | Jendela waktu 7 hari kalender pasca `SubOrder` berstatus `COMPLETED` di mana pembeli masih berhak mengajukan retur/komplain (`isDisputable = true`) dengan pembekuan escrow otomatis. | `src/modules/order/service/parent-order.service.ts` |
| **Dispute & Admin Mediation** | Alur sengketa `SubOrderDispute` (`REFUND_ONLY` atau `RETURN_AND_REFUND`): jika penjual menolak klaim (`REJECTED_BY_SELLER`), kasus naik ke `ADMIN_MEDIATION` agar admin memutuskan pemenang `BUYER` (`RETURNED`) atau `SELLER` (`COMPLETED`). | `src/modules/order/service/parent-order.service.ts` |
| **Lazy SLA Evaluation** | Mekanisme saat ini di mana pengecekan keterlambatan respon sengketa penjual (> 3×24 jam, `evaluateExpiredDisputes()`) dijalankan *fire-and-forget* saat `getShopOrders()` dipanggil (belum ada `@Cron` scheduler). | `src/modules/order/service/parent-order.service.ts` |
| **Two-Tier Help Deflection** | Pola UX B2C yang menempatkan tombol *"Bantuan Pesanan"* terlebih dahulu untuk mengarahkan pembeli ke Chat Penjual (Tier 1) sebelum membuka formulir sengketa/retur resmi (Tier 2). | `60-frontend-integration/b2c-order-history-and-dispute-ux.md` |
| **Hybrid Infinite Scroll & 4-Tier Zero-Polling Sync** | Pola UI `/account/orders` B2C memakai `useInfiniteQuery` (`limit=10`), tanpa polling latar belakang (`refetchInterval: false`), melainkan kombinasi Optimistic UI, `staleTime: 15s` + window focus, `BroadcastChannel`, dan WebSocket push. | `60-frontend-integration/b2c-order-history-and-dispute-ux.md` |
| **`PlatformSettings` Singleton & `EffectiveShopLimits`** | Satu baris konfigurasi global (`id = "global"`, cached di Redis `platform:settings:global` TTL 300s) yang mengontrol komisi, batas penarikan minimal, dan batas kuota staf/role/retensi audit untuk `VendorModule`. | `src/modules/order/service/settings.service.ts` |
