---
title: "Record Histori: Audit & Perbaikan Filter, Sorting, Pagination Order Admin/Vendor serta Voucher"
module: order-module
doc_type: history
status: resolved
owner: "@team-order"
incident_date: 2026-10-23
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/order/controller/admin.order.controller.ts
  - src/modules/order/controller/vendor.order.controller.ts
  - src/modules/order/controller/voucher.controller.ts
  - src/modules/order/service/parent-order.service.ts
  - src/modules/order/dto/report-query.dto.ts
  - src/modules/order/dto/voucher.dto.ts
supersedes:
  - docs/order-module/fix-filter-order.md
  - docs/vendor-module/fix-filter-promo-vendor.md
---

# Record Histori: Audit & Perbaikan Filter, Sorting, Pagination Order Admin/Vendor serta Voucher

## 1. Ringkasan Eksekutif & Kronologi

- **Tanggal Kejadian / Audit**: 23 Oktober 2026
- **Status**: Selesai (*Resolved*)
- **Ringkasan**: Audit kesiapan produksi (*production readiness*) pada halaman Pesanan Masuk Admin (`remote-admin`), Pesanan Masuk Vendor (`remote-vendor`), dan Tab Promosi Voucher menemukan keterbatasan kritis berupa *fake client-side pagination* 20 item yang merusak angka KPI Admin, pencarian dangkal pada pesanan Vendor, tidak terpasangnya badge `needsAction`, serta endpoint `GET /api/v1/vouchers` yang belum mendukung paginasi maupun filter server.

---

## 2. Analisis Akar Masalah (Root Cause Analysis)

1. **Admin Fake 20-Item Pagination & Misleading KPI**:
   - `remote-admin` `OrdersPage.tsx` memanggil `GET /api/v1/admin/orders` tanpa parameter `page`/`limit`. Backend memakai default `page=1, limit=20`, sehingga pesanan ke-21 dan seterusnya tidak dapat diakses.
   - Kartu KPI (*Total Pesanan*, *Lunas*, *Total GMV*) dihitung menggunakan `.filter()` / `.reduce()` atas array 20 item di memori browser — menampilkan angka keliru ketika total pesanan melebihi 20.
2. **Vendor Shallow Search & Missing Live Tab Badge**:
   - `ParentOrderService.getShopOrders` sebelumnya hanya mencari `id` dan `parentOrderId` pada blok `where.OR`. Pencarian nama pembeli, email, nomor resi kurir, maupun nama produk selalu menghasilkan array kosong.
   - Endpoint `GET /api/v1/shops/:shopId/orders/summary` sebenarnya sudah ada di backend, tetapi belum diintegrasikan untuk merender badge merah `needsAction` pada tab *"Perlu Diproses"*.
   - Kolom `<DataTable>` Admin dan Vendor belum dilengkapi `sorter: true`, `onSortChange`, dan filter rentang tanggal.
3. **Unpaginated `GET /api/v1/vouchers`**:
   - `VoucherController.getActiveVouchers` sebelumnya hanya menerima `@Query('all')` dan mengembalikan array mentah `Voucher[]` tanpa envelope paginasi (`meta.total`, `meta.totalPages`), `search`, `status`, maupun `sortBy`/`sortOrder`, membuat tabel voucher di Portal Vendor beku di halaman 1 (*dead pagination*).

---

## 3. Solusi yang Diterapkan

1. **Standardisasi Query DTO Backend (`report-query.dto.ts` & `voucher.dto.ts`)**:
   - Menerapkan `AdminOrdersQueryDto` (`page`, `limit` maks 100, `status`, `search`, `startDate`, `endDate`, `sortBy`, `sortOrder`) pada `AdminOrderController.getAllOrders`.
   - `ParentOrderService.getAllParentOrders` mengembalikan `meta.statusCounts` (`all`, `paid`, `processing`, `completed`, `cancelled`) dan `meta.totalGmv` secara paralel dari PostgreSQL, serta mendukung *deep search* lintas `id`, `customerName`, `customerEmail`, `trackingNumber`, dan `productName`.
   - Memperluas `where.OR` pada `getShopOrders` agar mencakup `trackingNumber`, `parentOrder.customerName`, `parentOrder.customerEmail`, dan `items.some.productName`.
   - Menerapkan `VoucherQueryDto` (`page`, `limit`, `search`, `status`, `sortBy`, `sortOrder`, `all`, `includeAll`) pada `GET /api/v1/vouchers` dengan pagination envelope standar.
2. **Pembaruan UI `<DataTable>` B2B**:
   - Menghubungkan `remote-admin` `OrdersPage.tsx` ke `meta.statusCounts` dan `meta.totalGmv` dengan server-side pagination, search, date range, dan sorting.
   - Mengintegrasikan `GET /api/v1/shops/:shopId/orders/summary` di `remote-vendor` untuk menampilkan live red badge `needsAction` pada tab *"Perlu Diproses"*.
   - Menghubungkan tab Voucher di `VendorPromotionsPage.tsx` ke paginasi, pencarian debounced 300 ms, dan sorting server-side.

---

## 4. Tautan Dokumen Spesifikasi yang Berlaku

- Integrasi B2B Orders & Reports: [60-frontend-integration/b2b-order-fulfillment-and-reports-ui.md](../60-frontend-integration/b2b-order-fulfillment-and-reports-ui.md)
- API Vendor Orders: [30-api-reference/vendor-orders-and-dashboard.md](../30-api-reference/vendor-orders-and-dashboard.md)
- API Admin Orders & Reports: [30-api-reference/admin-orders-reports-and-settings.md](../30-api-reference/admin-orders-reports-and-settings.md)
- API Vouchers: [30-api-reference/vouchers-and-promos.md](../30-api-reference/vouchers-and-promos.md)
