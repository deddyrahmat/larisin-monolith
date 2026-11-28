---
title: "Histori 2026-10: Perbaikan Truncation 20 Baris Wallet Ledger, Riwayat Penarikan & 3-Tab Promosi Vendor"
module: vendor-module
doc_type: history
status: archived
owner: "@team-vendor"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/vendor/controller/wallet.controller.ts
  - src/modules/vendor/service/wallet.service.ts
  - src/modules/vendor/dto/wallet.dto.ts
  - src/modules/vendor/controller/withdrawal.controller.ts
  - src/modules/vendor/service/withdrawal.service.ts
  - src/modules/vendor/dto/withdrawal.dto.ts
---

# Histori 2026-10: Perbaikan Truncation 20 Baris Wallet Ledger, Riwayat Penarikan & 3-Tab Promosi Vendor

> **Tanggal Inisiatif**: Oktober 2026 | **Status**: Resolved  
> **Sumber Arsip Legacy**: `docs/vendor-module/fix-filter-wallet-vendor.md`, `docs/vendor-module/fix-filter-promo-vendor.md`  
> **Living Documentation Terkait**: [Wallet, Withdrawal, Staff & Promo UI](../60-frontend-integration/wallet-withdrawal-staff-and-promo-ui.md), [API Wallet & Ledger](../30-api-reference/wallet-and-ledger.md), [API Withdrawals & Admin](../30-api-reference/withdrawals-and-admin.md)

---

## 1. Temuan Audit Sisi Dompet & Penarikan (`WalletPage` & `WithdrawalPage`)

Audit antara `b2b-workspace/apps/remote-vendor` dan `larisin-monolith` menemukan **4 kelemahan utama**:

1. **Truncated Ledger 20 Baris**: `WalletPage.tsx` memanggil `walletService.getWalletTransactions(shopId)` tanpa parameter `page`/`limit`, sementara backend default `limit = 20`. Service frontend juga membuang objek `meta` paginasi sehingga transaksi ke-21 dan seterusnya **tidak pernah dapat diakses** maupun diekspor oleh penjual.
2. **Raw Ant Design `<Table>` & Absennya Filter Server-Side**: Baik `WalletPage.tsx` maupun `WithdrawalPage.tsx` memakai raw `<Table>` alih-alih komponen terpadu `<DataTable<T>>`. Tidak ada pencarian kata kunci, filter rentang tanggal, maupun pengurutan dinamis.
3. **API `GET /api/v1/wallets/withdrawals/shop/:shopId` Non-Standar**: Sebelumnya hanya menerima `@Query('status')` dan mengembalikan array mentah `Withdrawal[]` tanpa `skip`/`take` dan tanpa envelope `meta`.
4. **Kurangnya Transparansi Order**: Kolom `referenceId` pada transaksi kredit (`CREDIT`) hanya dirender sebagai teks statis, bukan tautan menuju detail pesanan terkait.

### Solusi yang Diimplementasikan

- **DTO Baru**:
  - `VendorWalletTransactionQueryDto` (`src/modules/vendor/dto/wallet.dto.ts`): mendukung `page`, `limit` (maks `100`), `search` (`id`, `description`, `referenceId`), `type` (`ALL`, `CREDIT`, `DEBIT`), `startDate`, `endDate` (otomatis di-set ke `23:59:59.999`), `sortBy` (`createdAt`, `amount`, `transactionType`), dan `sortOrder`.
  - `VendorWithdrawalQueryDto` (`src/modules/vendor/dto/withdrawal.dto.ts`): mendukung `page`, `limit` (maks `100`), `search` (`id`, `bankAccountNumber`, `bankAccountName`, `referenceNumber`, `adminNotes`), `status`, `startDate`, `endDate`, `sortBy` (`createdAt`, `amount`, `status`), dan `sortOrder`.
- **Service & Controller**: `WalletService.getTransactionHistory()` dan `WithdrawalService.getShopWithdrawals()` diperbarui mengembalikan `{ data, meta: createPaginationMeta(total, page, limit) }`.
- **Frontend `remote-vendor`**: Migrasi penuh ke `<DataTable>`, mempertahankan `meta` paginasi di `wallet.service.ts`, menambahkan toolbar filter tipe + `RangePicker` + Reset Filter, serta merender `referenceId` kredit penjualan sebagai tautan klik langsung ke `/orders/:subOrderId`.

---

## 2. Temuan Audit Sisi Promosi Toko 3-Tab (`VendorPromotionsPage`)

Audit pada menu Promosi Toko (`/promotions`) di `remote-vendor` bersama endpoint pendukung di `OrderModule` (`GET /api/v1/vouchers`) dan `ProductCatalogModule` (`GET /api/v1/banners`) menemukan **4 masalah**:

1. **Tab Voucher (`vouchers`) — Dead Pagination & Sorting**: `<DataTable>` tidak mengirim `page`, `onPageChange`, `onSearch`, `filterComponent`, maupun `sorter: true`, sehingga tabel membeku di halaman 1. Di backend, `GET /api/v1/vouchers` sebelumnya mengembalikan array mentah `Voucher[]`.
2. **Tab Banner (`banner_info`) — Teks Statis Tanpa Visibilitas Kampanye**: Hanya berisi panduan teks statis; vendor tidak bisa melihat daftar kampanye banner marketplace aktif/terjadwal. Di backend, `GET /api/v1/banners` sebelumnya tidak terpaginasi.
3. **Tab Diskon Produk (`discounts`) — Sorter Mismatch**: Handler `onSortChange` melakukan *hardcode* `setSort('discount_desc')` sehingga pengurutan dua arah (`discount_asc` ↔ `discount_desc`) tidak berfungsi.

### Solusi yang Diimplementasikan

- **Backend Lintas Modul**:
  - `OrderModule` (`VoucherController` / `VoucherQueryDto`): menambahkan paginasi, `search`, `type`, `status`, `sortBy`, `sortOrder`, dan `createPaginationMeta` pada `GET /api/v1/vouchers`.
  - `ProductCatalogModule` (`BannerController` / `BannerService`): menambahkan paginasi, `search`, `status`, `sortBy`, `sortOrder`, dan `createPaginationMeta` pada `GET /api/v1/banners`.
- **Frontend `VendorPromotionsPage.tsx`**:
  - Tab 1 (*Diskon Produk*): mendukung pengurutan dua arah (`asc`/`desc`) untuk diskon, harga, stok, dan nama.
  - Tab 2 (*Voucher Subsidi Platform*): state independen untuk paginasi server-side, filter `PERCENTAGE`/`FIXED_AMOUNT`, debounced search `300ms`, dan sort kolom.
  - Tab 3 (*Banner & Kampanye Marketplace*): diubah dari teks statis menjadi `<DataTable>` interaktif lengkap dengan pratinjau thumbnail, periode tayang, target tautan, urutan tampil, dan filter `ACTIVE`/`SCHEDULED`.
