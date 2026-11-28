---
title: "ADR-0003: Subsidi Voucher 100% Platform, sub_orders sebagai GMV SSOT & Paritas 5-Step Waterfall"
module: order-module
doc_type: adr
status: accepted
owner: "@team-order"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/order/service/parent-order.service.ts
  - src/modules/order/controller/admin.report.controller.ts
  - src/modules/order/controller/vendor.dashboard.controller.ts
  - src/modules/vendor/contract/vendor.contract.ts
  - src/prisma/order/schema.prisma
---

# ADR-0003: Subsidi Voucher 100% Platform, `sub_orders` sebagai GMV SSOT & Paritas 5-Step Waterfall

## Context and Problem Statement

Tiga persoalan akuntansi dan kepercayaan finansial muncul pada fase pertumbuhan multi-vendor:

1. **Ketidakpercayaan Vendor atas Voucher Platform**: Saat pembeli memakai voucher platform (misalnya `SUPERDEAL2026` sebesar Rp 150.000), nilai yang dibayar pembeli di Midtrans lebih kecil daripada harga katalog + ongkir. Tanpa pemisahan matematis dan transparansi subsidi, vendor menduga platform memotong omzet mereka secara sepihak.
2. **Diskrepansi Angka GMV antara Dashboard dan Laporan**: Mengagregasi GMV dari tabel `parent_orders` menyebabkan kebocoran nilai pesanan batal parsial (jika 1 dari 2 toko di sebuah `ParentOrder` membatalkan pesanan, `ParentOrder` tetap aktif, sehingga total `parent_orders` menggelembungkan GMV).
3. **Ketidaksinkronan Audit Admin vs Dompet Vendor**: Tim Finance Admin dan Vendor membutuhkan angka yang 1-ke-1 identik antara omset pesanan selesai, potongan komisi, dana escrow berjalan, penarikan bank, dan saldo dompet aktif — tanpa `OrderModule` melanggar batas modul dengan query langsung ke database `larisin_vendors`.

---

## Decision Drivers

- **Kepercayaan Merchant & Zero Discrepancy Accounting**: Vendor tidak boleh dirugikan oleh promosi platform; persamaan akuntansi harus seimbang hingga rupiah terakhir (`MidtransSettlement + PlatformSubsidy = VendorNetPayout + PlatformCommission`).
- **Kepatuhan Audit & Perpajakan**: Laporan Admin dan Vendor wajib memiliki angka rekonsiliasi 1-ke-1 (*5-Step Financial Waterfall*).
- **Isolasi Modular Monolith**: `OrderModule` dilarang melakukan query SQL langsung ke tabel `seller_wallets` milik `VendorModule`.

---

## Considered Options

- **Opsi 1**: Membebankan biaya voucher platform secara prorata kepada vendor (memotong `netPayoutAmount` vendor) dan menghitung GMV dari `parent_orders`.
- **Opsi 2**: Mengizinkan `OrderModule` mengakses langsung `VendorPrismaService` untuk melakukan SQL JOIN antara `sub_orders` dan `seller_wallets`.
- **Opsi 3**: Menetapkan **Subsidi Voucher 100% Platform** (tidak memotong payout vendor), menetapkan tabel **`sub_orders` sebagai Single Source of Truth (SSOT) GMV**, dan menerapkan **Paritas 5-Step Financial Waterfall** dengan mengambil ringkasan dompet vendor secara terkelola melalui **`VENDOR_CONTRACT`**.

---

## Decision Outcome

Opsi terpilih: **Opsi 3**, karena menjamin akurasi akuntansi multi-vendor, kepercayaan penjual, dan integritas batas modular monolith.

Aturan matematis dan arsitektural yang berlaku:

1. **Subsidi Voucher 100% Platform**:
   - `BuyerPaidAmount = max(0, Subtotal + ShippingCost - AllocatedDiscount)` (digunakan untuk tagihan Midtrans dan plafon refund).
   - `PlatformSubsidy = AllocatedDiscount` (dicatat sebagai beban promosi platform).
   - `AdminFeeAmount = Subtotal × (commissionRate / 100)` (default `2.0%`, **hanya dikenakan pada `Subtotal` produk, bukan `ShippingCost`**).
   - `NetPayoutAmount = Subtotal + ShippingCost - AdminFeeAmount` (tidak dikurangi diskon voucher platform).
2. **`sub_orders` sebagai SSOT GMV**:
   - `TotalGMV = CompletedGross + EscrowGross` yang dihitung eksklusif dari `sub_orders`.
   - `CANCELLED` dan `RETURNED` dipisahkan total dari GMV sah dan bernilai pencairan `Rp 0`.
3. **Paritas 5-Step Waterfall via `VENDOR_CONTRACT`**:
   - `OrderModule` mengambil `balance`, `frozenBalance`, `totalEarnings`, `totalWithdrawn`, dan `withdrawableBalance` lewat `IVendorContract.getShopById` / `getShopsDetailsBatch` sehingga Tab 1–3 `/admin/reports/*` identik 1-to-1 dengan halaman Audit Keuangan Vendor.

### Positive Consequences

- Nol sengketa akuntansi antara Dashboard Utama, Laporan Analitik Admin, dan Saldo Dompet Vendor.
- Vendor termotivasi mengikuti kampanye promo platform karena margin bersih mereka utuh 100%.
- Batas database `larisin_orders` vs `larisin_vendors` tetap terjaga bersih melalui `VENDOR_CONTRACT`.

### Negative Consequences

- Platform menanggung penuh biaya subsidi promo; oleh karena itu validasi kuota, masa aktif, kategori produk, dan anti-double-spending voucher (`updateMany where isUsed: false`) menjadi sangat krusial agar anggaran promo tidak bocor.
- Pengayaan saldo dompet per vendor pada `getAdminVendorsSummary` bergantung pada pemanggilan batch `VENDOR_CONTRACT`; untuk ribuan toko perlu paginasi ketat (maks `limit=100`).
- **Revisit Trigger**: Jika Larisin memperkenalkan *Co-Funded Voucher* (patungan diskon 50% platform + 50% vendor) atau *Seller-Funded Voucher* di masa depan, tambahkan kolom `subsidyBearer` dan `vendorSubsidyAmount` pada tabel `vouchers` dan `sub_orders` melalui ADR baru.

---

## Pros and Cons of the Options

### Opsi 1: Voucher Memotong Vendor & GMV dari `parent_orders`

- **Good**, karena menekan beban biaya marketing platform dan menyederhanakan query agregat.
- **Bad**, karena menyebabkan resistensi vendor terhadap promo serta membocorkan nilai sub-order batal ke angka GMV platform.

### Opsi 2: Direct SQL JOIN ke `seller_wallets`

- **Good**, karena memungkinkan 1 query SQL tunggal untuk laporan vendor summary.
- **Bad**, karena melanggar isolasi database modular monolith (`larisin_orders` vs `larisin_vendors`) dan menggagalkan peluang ekstraksi service di masa depan.

### Opsi 3: 100% Platform Subsidy + `sub_orders` SSOT + `VENDOR_CONTRACT` Waterfall (Terpilih)

- **Good**, karena menciptakan transparansi finansial absolut, menjaga batas modul, dan menyelaraskan angka pajak & keuangan 1-ke-1.
- **Bad**, karena memerlukan disiplin pengamanan voucher dan pemanggilan batch kontrak lintas modul.
