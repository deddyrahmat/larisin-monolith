---
title: Pelaporan Keuangan, GMV SSOT & 5-Step Financial Waterfall (Financial Reporting & Waterfall)
module: order-module
doc_type: explanation
status: stable
owner: "@team-order"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/order/controller/admin.report.controller.ts
  - src/modules/order/controller/admin.order.controller.ts
  - src/modules/order/controller/vendor.dashboard.controller.ts
  - src/modules/order/controller/vendor.order.controller.ts
  - src/modules/order/service/parent-order.service.ts
  - src/modules/order/dto/report-query.dto.ts
  - src/core/services/report-exporter.service.ts
---

# Pelaporan Keuangan, GMV SSOT & 5-Step Financial Waterfall (Financial Reporting & Waterfall)

Dokumen ini membedah arsitektur analitik dan pelaporan keuangan di `OrderModule`: bagaimana tabel `sub_orders` dijadikan **Single Source of Truth (SSOT)** untuk GMV (`TotalGMV = CompletedGross + EscrowGross`), struktur **5-Step Financial Waterfall** untuk rekonsiliasi 1-to-1 antara Portal Admin dan Dompet Penjual (`VENDOR_CONTRACT`), mekanisme *revenue masking* bagi staf toko tanpa izin `report:read`, perhitungan komisi proporsional per produk via SQL agregasi (`$queryRaw`), serta ekspor massal XLSX/CSV berbasis `StreamableFile` (maksimal **5.000 baris** melalui `ReportExporterService`).

---

## 1. Konteks, Aktor & Prakondisi

- **Tujuan Bisnis**: Memastikan angka omset (*GMV*), komisi platform, dana tertahan (*escrow*), dan hak bersih penjual (*net payout*) selalu konsisten **1-to-1** di seluruh layar (Admin Dashboard, Laporan Keuangan Admin, Dashboard Penjual, dan Buku Besar Dompet Penjual) tanpa bias pesanan batal maupun selisih diskon voucher platform.
- **Aktor Terlibat**:
  - **Platform Admin / Finance (`dashboard:read`, `report:read_all`, `wallet:read_all`, `report:export_all`, `report:read`)**: Mengakses metrik platform (`AdminDashboardController`) serta 3 tab laporan + ekspor (`AdminReportController`: *Vendors Summary*, *Ledger*, dan *Top Products*).
  - **Vendor Owner / Staff (`order:read`, `report:read`)**: Mengakses dashboard toko, grafik penjualan, produk terlaris, dan ekspor pesanan/produk (`VendorDashboardController` & `VendorOrderController`).
  - **Sistem (`ParentOrderService`, `VENDOR_CONTRACT`, `PRODUCT_CONTRACT`, `ReportExporterService`)**: Menjalankan agregasi Prisma & `$queryRaw` PostgreSQL, menghidrasi dompet & katalog secara *batch*, lalu membentuk buffer Excel/CSV.
- **Prakondisi**:
  - Seluruh endpoint laporan dilindungi `@UseGuards(JwtAuthGuard, PermissionsGuard)` dan `@RequirePermissions(...)`.
  - `VendorDashboardController` dan `VendorOrderController` menegakkan `isTenantSpecific: true` agar staf toko hanya dapat melihat laporan `shopId` tempatnya bertugas.

---

## 2. Diagram Alur (Sequence Diagram)

```mermaid
sequenceDiagram
    autonumber
    actor Actor as Admin / Vendor (Owner atau Staff)
    participant Ctrl as AdminReport / VendorDashboard Ctrl
    participant Svc as ParentOrderService
    participant DB as OrderPrismaService (PostgreSQL)
    participant Vnd as VENDOR_CONTRACT
    participant Prod as PRODUCT_CONTRACT
    participant Exp as ReportExporterService

    Note over Actor,Vnd: Alur A — Rekonsiliasi 5-Step Waterfall (GET /api/v1/admin/reports/vendors-summary)
    Actor->>Ctrl: GET /api/v1/admin/reports/vendors-summary?startDate&endDate
    Ctrl->>Svc: getAdminVendorsSummary(query)
    Svc->>DB: $queryRaw GROUP BY shopId (Completed vs Escrow Gross/Commission/NetPayout)
    DB-->>Svc: rawRows[]
    Svc->>Vnd: getShopsDetailsBatch(allShopIds) -> termasuk wallet (balance, frozen, earnings, withdrawn)
    Vnd-->>Svc: Map<shopId, ShopWithWallet>
    Svc->>Svc: Gabungkan metrik sub_orders + agregasi walletSummary
    Svc-->>Ctrl: { data, summary, meta }
    Ctrl-->>Actor: 200 OK (ResponseInterceptor Envelope + top-level summary)

    Note over Actor,Exp: Alur B — Ekspor Massal XLSX / CSV (StreamableFile)
    Actor->>Ctrl: POST /api/v1/admin/reports/ledger/export { format: "xlsx" | "csv", selectedIds? }
    Ctrl->>Svc: exportAdminLedgerReports(dto)
    Svc->>DB: subOrder.findMany({ where, take: 5000 })
    Svc->>Vnd: getShopsDetailsBatch(shopIds)
    Svc->>Exp: buildReportBuffer({ title, subtitle, columns, data, format })
    Exp-->>Svc: { buffer, contentType, filename }
    Ctrl-->>Actor: 201 Created (StreamableFile binary — bypass JSON envelope)
```

---

## 3. Tahapan Eksekusi & Aturan Bisnis

### 3.1 `sub_orders` sebagai Single Source of Truth (SSOT) untuk GMV

Di `getPlatformDashboardStats()`, `getPlatformSalesChart()`, `getLedgerReports()`, dan `getAdminVendorsSummary()`, perhitungan GMV **selalu** bersumber dari `sub_orders` (bukan `parent_orders.totalAmount` yang bisa terpengaruh voucher atau pembatalan parsial satu toko):

- **Filter GMV Sah**: `paymentStatus = 'PAID'` dan `status NOT IN ('CANCELLED', 'RETURNED')`.
- **Komposisi 2 Bagian GMV**:
  - `CompletedGross` = `SUM(subtotal + shippingCost)` untuk `status = 'COMPLETED'` (dana sudah cair ke `SellerWallet`).
  - `EscrowGross` = `SUM(subtotal + shippingCost)` untuk **9 status aktif & sengketa**: `PAID`, `PROCESSING`, `PACKED`, `SHIPPED`, `DELIVERED`, `RETURN_REQUESTED`, `RETURN_APPROVED`, `RETURN_SHIPPED`, `DISPUTE_IN_MEDIATION`.
  - **`TotalGMV = CompletedGross + EscrowGross`** (dengan pesanan `CANCELLED` & `RETURNED` diisolasi terpisah sebagai `cancelledGMV` agar tidak menginflasi omset).
- **Pendapatan Platform (*Platform Revenue*)**: `SUM(adminFeeAmount)` dari pesanan sah, dipecah menjadi `completedCommission` dan `escrowCommission`.

### 3.2 5-Step Financial Waterfall & Paritas 1-to-1 Admin vs Vendor

Untuk menjamin konsistensi 1-to-1 antara laporan keuangan Admin (`getAdminVendorsSummary` / `getLedgerReports`) dengan saldo aktual di `VendorModule` (`SellerWallet`), sistem menerapkan **5-Step Financial Waterfall**:

| Tahap | Metrik | Rumus / Sumber Data | Keterangan Rekonsiliasi |
|---|---|---|---|
| **Langkah 1** | **Gross Completed (`completedGross`)** | `SUM(subtotal + shippingCost)` pada `sub_orders` berstatus `COMPLETED` | Bruto transaksi selesai (termasuk subsidi voucher platform 100%). |
| **Langkah 2** | **(-) Platform Admin Fee (`completedCommission`)** | `- SUM(adminFeeAmount)` pada `sub_orders` berstatus `COMPLETED` | Komisi dinamis (default 2% dari subtotal produk saja, tanpa ongkir). |
| **Langkah 3** | **(=) Net Earnings (`completedNetPayout` / `totalEarnings`)** | `completedGross - completedCommission` | Harus sama 1-to-1 dengan `SellerWallet.totalEarnings` di `VendorModule` dan `totalRevenue` pada `getVendorDashboardStats()`. |
| **Langkah 4** | **(-) Withdrawals & Frozen (`totalWithdrawn` + `frozenBalance`)** | Data `shop.wallet` via `VENDOR_CONTRACT.getShopsDetailsBatch()` / `getShopById()` | Dana yang sudah ditarik ke bank atau sedang diproses pencairan (*frozen*). |
| **Langkah 5** | **(=) Active Wallet Balance (`balance`)** | `totalEarnings - totalWithdrawn - frozenBalance` | Saldo aktif di dompet penjual (dengan buffer wajib Rp 600.000 dikelola di `VendorModule`). |

Selain itu, dana pesanan berjalan tetap terlacak paralel di kolom **Escrow (`escrowGross`, `escrowCommission`, `escrowNetPayout`)** sehingga tim Finance dapat melihat total kewajiban escrow platform secara real-time.

### 3.3 Revenue Masking untuk Staf Toko Tanpa `report:read`

Di `VendorDashboardController.getVendorDashboardStats()` (`GET /api/v1/shops/:shopId/dashboard/stats`), endpoint hanya mensyaratkan `@RequirePermissions({ action: 'order:read', isTenantSpecific: true })` agar staf gudang/operasional tetap bisa melihat jumlah pesanan masuk (`todayOrders`, `escrowOrders`, `completedOrders`, `totalOrders`, `productsCount`).

Namun controller memeriksa `@CurrentActor() actor`:

```ts
const hasReportPerm =
  actor.isOwner ||
  (actor.tenantPermissions?.[shopId]?.includes('report:read') ?? false);
```

Jika `hasReportPerm === false`, seluruh **6 metrik finansial** di-mask menjadi **`0`** sebelum dikembalikan ke klien: `todayRevenue`, `todayGrossRevenue`, `totalRevenue`, `grossRevenue`, `totalAdminFee`, dan `escrowRevenue`. Sementara seluruh endpoint grafik penjualan, laporan produk terlaris, dan ekspor produk terlaris mensyaratkan izin eksplisit `report:read`.

### 3.4 Komisi Proporsional Item pada Top Products (`$queryRaw`) & Ledger

Karena biaya admin (`SubOrder.adminFeeAmount`) dicatat di level `SubOrder` (bukan per baris `SubOrderItem`), laporan *Top Products* (`getVendorTopProducts`, `exportVendorTopProducts`, `getAdminTopProducts`) menghitung alokasi komisi per produk secara proporsional langsung di PostgreSQL melalui `$queryRaw`:

```sql
COALESCE(
  SUM(
    CASE
      WHEN so."subtotal" > 0 THEN (soi."subtotal" / so."subtotal") * so."adminFeeAmount"
      ELSE 0
    END
  ),
  0
)::numeric AS "estimatedCommission"
```

Aturan laporan *Top Products*:

- Hanya menghitung `SubOrder` dengan status sah `['PAID', 'PROCESSING', 'PACKED', 'SHIPPED', 'DELIVERED', 'COMPLETED']`.
- Mendukung rentang periode `7d`, `30d` (default), `this_month`, `all`, atau `startDate`/`endDate` kustom (normalisasi UTC `00:00:00.000` hingga `23:59:59.999` via `normalizeReportDate()`).
- Hasil dihidrasi secara *batch* via `PRODUCT_CONTRACT.getProductsBatch(productIds)` (dan `VENDOR_CONTRACT.getShopsDetailsBatch()` untuk Admin) guna menampilkan stok terkini, kategori, `netRevenue = max(0, grossRev - comm)`, dan `revenueSharePercent`.

### 3.5 Ekspor Massal XLSX / CSV (`StreamableFile`, Maks 5.000 Baris)

Seluruh endpoint ekspor menerima `ExportReportRequestDto` (`format: 'xlsx' | 'csv'`, opsional `selectedIds[]` untuk ekspor baris terpilih, filter tanggal/status/pencarian, serta `title`/`subtitle` kontekstual):

| Endpoint Ekspor | Aktor & Izin | Batas Baris | Prefix Nama File |
|---|---|---|---|
| `POST /api/v1/admin/reports/vendors-summary/export` | Admin (`report:export_all` / `report:read_all` / `report:read`) | `LIMIT 5000` | `laporan-keuangan-vendor-platform` |
| `POST /api/v1/admin/reports/ledger/export` | Admin (`report:export_all` / `report:read_all` / `report:read`) | `take: 5000` | `laporan-ledger-transaksi-platform` |
| `POST /api/v1/admin/reports/top-products/export` | Admin (`report:export_all` / `report:read_all` / `report:read`) | `LIMIT 5000` | `laporan-produk-terlaris-platform` |
| `POST /api/v1/shops/:shopId/orders/export` | Vendor (`order:read`, tenant-specific) | `take: 5000` | `laporan-transaksi-pesanan-{shopId}` |
| `POST /api/v1/shops/:shopId/reports/top-products/export` (dan alias `/dashboard/top-products/export`) | Vendor (`report:read`, tenant-specific) | `LIMIT 5000` | `laporan-penjualan-produk-{shopId}` |

Controller mengatur header `Content-Type`, `Content-Disposition: attachment; filename="..."`, `Content-Length`, dan mengembalikan `new StreamableFile(result.buffer, ...)` yang secara otomatis **melewati (*bypass*) JSON envelope `ResponseInterceptor`**.

> [!WARNING] Implementation Note
> Beberapa detail penting pada kode pelaporan aktual:
> 1. **Perbedaan Cakupan Status Escrow di Admin vs Vendor Dashboard**: `getPlatformDashboardStats()`, `getLedgerReports()`, dan `getAdminVendorsSummary()` memasukkan 4 status sengketa (`RETURN_REQUESTED`, `RETURN_APPROVED`, `RETURN_SHIPPED`, `DISPUTE_IN_MEDIATION`) ke dalam `escrowGross`/`escrowNetPayout`, sedangkan `getVendorDashboardStats()` saat ini hanya memasukkan 5 status normal (`PAID`, `PROCESSING`, `PACKED`, `SHIPPED`, `DELIVERED`) pada `escrowStatuses`.
> 2. **Ketidaksinkronan Filter `shopId` vs `vendorId` pada `getLedgerReports()`**: Pada `getLedgerReports()` baris 3225–3257, query Prisma `whereClause` memakai `targetShopId = query.shopId || vendorId` (dan mengabaikan `'ALL'`), sedangkan `sqlConditions` untuk `$queryRaw` hanya mengecek `if (vendorId)` tanpa memeriksa `query.shopId` maupun nilai `'ALL'`. Klien disarankan selalu mengirim parameter `vendorId` yang valid (atau mengosongkannya jika ingin seluruh toko).
> 3. **Kolom `estimatedCommission` pada `exportAdminTopProducts()`**: Tidak seperti `getAdminTopProducts()` dan `exportVendorTopProducts()`, ekspor Excel/CSV `exportAdminTopProducts()` saat ini hanya mengekspor `totalRevenue` (bruto) tanpa kolom `estimatedCommission` dan `netRevenue`.
> 4. **Risiko Memori & Pengurutan In-Memory di `getAdminVendorsSummary()`**: Method ini memuat seluruh agregat vendor hasil `GROUP BY shopId` ke memori Node.js untuk di-`sort()` dan di-`slice()` guna pagination; untuk skala ribuan vendor aktif, sebaiknya pindahkan `ORDER BY`, `LIMIT`, dan `OFFSET` ke SQL.

---

## 4. Matriks Edge Cases, Kegagalan & Rollback

| Skenario / Edge Case | Perilaku Sistem | HTTP Status & `error.code` | Dampak / Rollback |
|---|---|---|---|
| Staf toko tanpa `report:read` mengakses `GET /shops/:shopId/dashboard/stats` | Endpoint tetap sukses, tetapi 6 field pendapatan dimasking menjadi `0` | `200 OK` | Data operasional pesanan tetap tampil; rahasia omset terlindungi |
| Staf toko tanpa `report:read` mengakses `sales-chart` atau `top-products` | Ditolak oleh `PermissionsGuard` | `403 FORBIDDEN` | Tidak ada query agregasi dijalankan |
| Filter `categoryId` dipilih di `getVendorTopProducts`, tetapi vendor tidak punya produk di kategori tersebut | Early-return `{ data: [], summary: { ...0 }, meta }` tanpa menjalankan `$queryRaw` | `200 OK` | Mencegah error SQL `IN ()` kosong |
| Hasil ekspor melebihi 5.000 baris | Query memotong maksimal **5.000 baris** (`LIMIT 5000` / `take: 5000`) | `201 Created` (`StreamableFile`) | Mencegah *Out-Of-Memory (OOM)* saat generasi workbook ExcelJS |
| Parameter `sortBy` atau `format` tidak masuk whitelist DTO | Ditolak `ValidationPipe` sebelum menyentuh `$queryRaw` | `400 VALIDATION_ERROR` | Mencegah *SQL Injection* pada `Prisma.raw(orderExpr)` |

---

## 5. Concurrency & Race Conditions

1. **Snapshot Consistency Antar Query Paralel (`Promise.all`)**:
   - Endpoint analitik seperti `getPlatformDashboardStats()` dan `getLedgerReports()` menjalankan beberapa query agregasi (`completed`, `escrow`, `dailySales`, `count`) secara paralel via `Promise.all` tanpa `REPEATABLE READ` transaction. Jika ada `SubOrder` yang berubah dari `DELIVERED` → `COMPLETED` di antara milidetik eksekusi query tersebut, bisa terjadi selisih sesaat (*transient skew*) antar kartu yang otomatis pulih pada refresh berikutnya.
2. **Beban CPU/RAM Ekspor Massal Konkuren**:
   - Generasi file `.xlsx` hingga 5.000 baris dilakukan *in-memory* menggunakan `ReportExporterService`. `ApiRateLimitGuard` membatasi endpoint ekspor (profil `mutation`, 90 req/menit), namun lonjakan unduhan massal bersamaan oleh banyak admin/vendor tetap perlu dipantau terhadap penggunaan heap Node.js dan pool `DB_POOL_MAX_ORDER=3`.

---

## 6. Observability, Audit & Domain Events

- **Audit Log**: Seluruh permintaan pembacaan & ekspor laporan tercatat di `HttpLoggerInterceptor` lengkap dengan `x-trace-id` dan `x-response-time`.
- **Domain Events**: Operasi pelaporan bersifat *read-only* dan **tidak** memancarkan domain event.
- **Sinyal Monitoring**:
  - Pantau durasi query `$queryRaw` pada `sub_orders` dan `sub_order_items` terhadap ambang `DB_SLOW_QUERY_THRESHOLD_MS` (`150 ms`).
  - Lakukan rekonsiliasi berkala antara `summary.completedPayout` di `getAdminVendorsSummary` dengan `summary.walletSummary.totalEarnings` untuk memastikan paritas 1-to-1 antara database `larisin_orders` dan `larisin_vendors`.

---

## 7. Referensi Silang

- Akuntansi dompet penjual & 5-Step Waterfall di sisi VendorModule: [Wallet Ledger & Escrow Settlement](../../vendor-module/20-business-flows/wallet-ledger-and-escrow-settlement.md)
- Pengaturan `commissionRate` global: [Platform Settings & Cross-Module Boundaries](./platform-settings-and-cross-module-boundaries.md)
- Alur `SubOrder` menuju `COMPLETED`: [Order State Machine & Fulfillment](./order-state-machine-and-fulfillment.md)
- Katalog permission laporan (`report:read`, `report:read_all`, `report:export_all`, `dashboard:read`): [Permission Catalog](../40-security/permission-catalog.md)
- Referensi API Admin & Vendor Report: [API Reference Overview](../30-api-reference/README.md)
