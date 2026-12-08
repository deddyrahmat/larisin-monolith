---
title: "API Reference — Admin Orders, Reports & Settings"
module: order-module
doc_type: api-reference
status: active
owner: backend-order-team
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/order/controller/admin.order.controller.ts
  - src/modules/order/controller/admin.report.controller.ts
  - src/modules/order/controller/settings.controller.ts
  - src/modules/order/controller/order.controller.ts
  - src/modules/order/dto/report-query.dto.ts
  - src/modules/order/dto/dispute.dto.ts
  - src/modules/order/service/parent-order.service.ts
  - src/modules/order/service/settings.service.ts
---

# API Reference — Admin Orders, Reports & Settings

Dokumen ini mendokumentasikan seluruh **15 endpoint Platform Admin & Finance** yang tersebar di:

- `AdminOrderController` (`/api/v1/admin/orders`) — **3 endpoint**.
- `AdminDashboardController` (`/api/v1/admin/dashboard`) — **3 endpoint**.
- `AdminReportController` (`/api/v1/admin/reports`) — **6 endpoint** (3 tab JSON + 3 ekspor binary `StreamableFile`).
- `OrderController` alias (`/api/v1/orders/reports/ledger`) — **1 endpoint**.
- `SettingsController` (`/api/v1/admin/settings`) — **2 endpoint**.

Semua metrik GMV platform di Larisin menjadikan tabel **`sub_orders`** sebagai Single Source of Truth (SSOT) sehingga konsisten 1-to-1 antara Dashboard Admin, Rekap Vendor, dan Buku Besar (`TotalGMV = CompletedGross + EscrowGross`, mengecualikan `CANCELLED` & `RETURNED`).

## Ringkasan Endpoint

| Controller | Method | Path | Permission (`@RequirePermissions`) | Rate Limit Tier |
| --- | --- | --- | --- | --- |
| `AdminOrderController` | `GET` | `/api/v1/admin/orders` | `order:manage_all` | `public_read` (240/m) |
| `AdminOrderController` | `GET` | `/api/v1/admin/orders/:id` | `order:manage_all` | `public_read` (240/m) |
| `AdminOrderController` | `POST` | `/api/v1/admin/orders/suborder/:id/dispute/mediate` | `order:manage_all` | `transactional_write` (30/m) |
| `AdminDashboardController` | `GET` | `/api/v1/admin/dashboard/stats` | `dashboard:read` | `public_read` (240/m) |
| `AdminDashboardController` | `GET` | `/api/v1/admin/dashboard/sales-chart` | `dashboard:read` | `public_read` (240/m) |
| `AdminDashboardController` | `GET` | `/api/v1/admin/dashboard/status-distribution` | `dashboard:read` | `public_read` (240/m) |
| `AdminReportController` | `GET` | `/api/v1/admin/reports/vendors-summary` | `report:read_all` / `wallet:read_all` / `report:read` | `public_read` (240/m) |
| `AdminReportController` | `POST` | `/api/v1/admin/reports/vendors-summary/export` | `report:export_all` / `report:read_all` / `report:read` | `mutation` (90/m) |
| `AdminReportController` | `GET` | `/api/v1/admin/reports/ledger` | `report:read_all` / `wallet:read_all` / `report:read` | `public_read` (240/m) |
| `AdminReportController` | `POST` | `/api/v1/admin/reports/ledger/export` | `report:export_all` / `report:read_all` / `report:read` | `mutation` (90/m) |
| `AdminReportController` | `GET` | `/api/v1/admin/reports/top-products` | `report:read_all` / `wallet:read_all` / `report:read` | `public_read` (240/m) |
| `AdminReportController` | `POST` | `/api/v1/admin/reports/top-products/export` | `report:export_all` / `report:read_all` / `report:read` | `mutation` (90/m) |
| `OrderController` | `GET` | `/api/v1/orders/reports/ledger` | `report:read_all` / `wallet:read_all` / `report:read` | `public_read` (240/m) |
| `SettingsController` | `GET` | `/api/v1/admin/settings` | `setting:manage` | `public_read` (240/m) |
| `SettingsController` | `PUT` | `/api/v1/admin/settings` | `setting:manage` | `mutation` (90/m) |

---

## 1. `AdminOrderController` (`/api/v1/admin/orders`)

Seluruh endpoint diproteksi `JwtAuthGuard`, `PermissionsGuard`, dan `@RequirePermissions({ action: 'order:manage_all' })`.

### 1.1 `GET /api/v1/admin/orders`

Mengambil seluruh `ParentOrder` lintas pembeli & lintas toko lengkap dengan `meta.statusCounts` (9 status) dan `meta.totalGmv` (agregasi `parent_orders.totalAmount` berstatus `PAID`, `PROCESSING`, `COMPLETED`).

#### Query Parameters (`AdminOrdersQueryDto`)

| Parameter | Tipe | Default | Validasi / Nilai |
| --- | --- | --- | --- |
| `page` | `int` | `1` | `@Min(1)` |
| `limit` | `int` | `20` | `@Min(1)`, `@Max(100)` |
| `status` | `string` | - | `ALL`, `PENDING`, `PAID`, `PROCESSING`, `SHIPPED`, `DELIVERED`, `COMPLETED`, `CANCELLED` |
| `search` | `string` | - | `@MaxLength(100)` (ID order, nama/email pembeli, resi, nama produk) |
| `startDate` / `endDate` | `ISO Date` | - | `@IsDateString()` |
| `sortBy` | `string` | `createdAt` | `id`, `totalAmount`, `customerName`, `status`, `createdAt` |
| `sortOrder` | `string` | `desc` | `asc`, `desc` |

### 1.2 `GET /api/v1/admin/orders/:id`

Mengambil detail satu `ParentOrder` (atau fallback lookup jika `:id` adalah `SubOrder.id`) tanpa pembatasan kepemilikan karena dipanggil oleh admin terotorisasi.

### 1.3 `POST /api/v1/admin/orders/suborder/:id/dispute/mediate`

Putusan arbitrase/mediasi admin atas sengketa retur.

#### Request Body (`MediateSubOrderDisputeDto`)

| Field | Tipe | Wajib | Validasi / Nilai | Dampak |
| --- | --- | --- | --- | --- |
| `winner` | `string` | Ya | `'BUYER'` atau `'SELLER'` | `BUYER` → `dispute: RESOLVED_REFUNDED`, `subOrder: RETURNED`, `paymentStatus: REFUNDED`, emit `suborder.cancelled_refund_required` + `suborder.returned`. `SELLER` → `dispute: RESOLVED_REJECTED`, lalu memanggil `markSubOrderAsCompleted()` (mencairkan escrow ke penjual). |
| `notes` | `string` | Opsional | `@IsString()` | Catatan arbitrase (`adminNotes`) |

```bash
curl -X POST http://localhost:8010/api/v1/admin/orders/suborder/so_01j9sub01/dispute/mediate \
  -H "Authorization: Bearer <ADMIN_ACCESS_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{
    "winner": "BUYER",
    "notes": "Bukti video unboxing valid, barang pecah sebelum paket dibuka."
  }'
```

---

## 2. `AdminDashboardController` (`/api/v1/admin/dashboard`)

Seluruh endpoint diproteksi `JwtAuthGuard`, `PermissionsGuard`, dan `@RequirePermissions({ action: 'dashboard:read' })`.

### 2.1 `GET /api/v1/admin/dashboard/stats`

Mengambil metrik eksekutif platform berbasis `sub_orders` + jumlah user (`USER_CONTRACT.countUsers`) + jumlah toko (`VENDOR_CONTRACT.countShops`).

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": {
    "totalGMV": 152400000,
    "completedGMV": 120000000,
    "escrowGMV": 32400000,
    "cancelledGMV": 4500000,
    "platformRevenue": 2980000,
    "completedCommission": 2350000,
    "escrowCommission": 630000,
    "totalUsers": 1420,
    "totalShops": 85,
    "todayOrders": 19,
    "todayRevenue": 18500000
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T07:35:00.000Z",
    "path": "/api/v1/admin/dashboard/stats",
    "requestId": "req-ad-1",
    "durationMs": 29
  }
}
```

### 2.2 `GET /api/v1/admin/dashboard/sales-chart`

Mengembalikan tren GMV harian (`subtotal + shippingCost` dari `sub_orders` berstatus `PAID` dan bukan `CANCELLED`/`RETURNED`).

- **Query**: `period` (`string`, default `"14d"` — di-`parseInt`, misal `7d`, `14d`, `30d`).
- **Response `data`**: Array `{ date: "24 Nov", revenue: 18500000 }`.

### 2.3 `GET /api/v1/admin/dashboard/status-distribution`

Mengembalikan distribusi jumlah `sub_orders` dikelompokkan berdasarkan `status` untuk grafik donat/pie.

- **Response `data`**: Array `{ type: "Completed", value: 145 }` (huruf pertama kapital).

---

## 3. `AdminReportController` (`/api/v1/admin/reports`) & Alias Ledger

### 3.1 `GET /api/v1/admin/reports/vendors-summary`

Tab 1 — Rekapitulasi keuangan, komisi, escrow, net payout, dan ringkasan dompet per vendor.

- **Permission**: `report:read_all` ATAU `wallet:read_all` ATAU `report:read`.
- **Query (`AdminVendorsSummaryQueryDto`)**: `page` (`1`), `limit` (`10`, maks `100`), `search`, `shopId`, `vendorId`, `startDate`, `endDate`, `sortBy` (`totalGross` default | `totalOrders` | `totalCommission` | `netPayout` | `completedNetPayout` | `escrowNetPayout` | `shopName` | `createdAt`), `sortOrder` (`desc` | `asc`).
- **Response**: `{ data: VendorSummaryRow[], summary: { totalGross, totalCommission, totalPayout, totalOrders, totalVendors, completedGross, completedCommission, completedPayout, escrowGross, escrowCommission, escrowPayout, walletSummary }, meta }`.

### 3.2 `POST /api/v1/admin/reports/vendors-summary/export`

Mengekspor Tab 1 ke `.xlsx` atau `.csv` (`StreamableFile`). Permission: `report:export_all` / `report:read_all` / `report:read`. Body: `ExportReportRequestDto`.

### 3.3 `GET /api/v1/admin/reports/ledger` (Alias: `GET /api/v1/orders/reports/ledger`)

Tab 2 — Buku besar transaksi (`sub_orders` berstatus `paymentStatus = 'PAID'`). Secara default mengecualikan `CANCELLED` & `RETURNED` kecuali diminta secara eksplisit lewat filter `status`.

- **Permission**: `report:read_all` ATAU `wallet:read_all` ATAU `report:read`.
- **Query (`LedgerReportQueryDto`)**: `page` (`1`), `limit` (`10`, maks `100`), `search`, `startDate`, `endDate`, `status` (CSV), `vendorId` (juga menerima `shopId` di runtime), `type`, `sortBy` (`createdAt` default | `date` | `totalAmount` | `grossAmount` | `commission` | `netPayout` | `status`), `sortOrder` (`desc` | `asc`).
- **Response `data[]`**: Setiap entri memuat `id` (`LDG-XXXXXX`), `orderId`, `parentOrderId`, `shopId`, `shopName`, `status`, `settlementStatus` (`SETTLED` | `IN_ESCROW` | `CANCELLED`), `subtotal`, `shippingCost`, `grossAmount`, `commission`, `netPayout`, `date`, dan breakdown `items[]` dengan komisi proporsional.
- **Response `summary`**: `totalGross`, `totalCommission`, `totalPayout`, `totalSubsidy`, `totalBuyerPaid`, `totalRoundingAdjustment`, `totalOrders`, `completedGross`, `completedCommission`, `completedPayout`, `escrowGross`, `escrowCommission`, `escrowPayout`, `walletSummary` (jika difilter 1 toko), dan `dailySales[]`. Setiap row `data[]` juga menyertakan `discountAmount`, `platformSubsidy`, `buyerPaidAmount`, `gatewayGrossAmount`, `roundingAdjustment`, serta `items[].allocatedDiscount`.

### 3.4 `POST /api/v1/admin/reports/ledger/export`

Mengekspor Tab 2 (Buku Besar) ke `.xlsx` atau `.csv` (`StreamableFile`). Permission: `report:export_all` / `report:read_all` / `report:read`. Body: `ExportReportRequestDto`.

### 3.5 `GET /api/v1/admin/reports/top-products`

Tab 3 — Produk terlaris lintas seluruh toko di platform.

- **Permission**: `report:read_all` ATAU `wallet:read_all` ATAU `report:read`.
- **Query (`AdminTopProductsQueryDto`)**: Mewarisi `VendorTopProductsQueryDto` ditambah filter opsional `shopId`.
- **Response**: `{ data: AdminTopProductRow[], summary: { totalUnitsSold, totalRevenue, totalGrossRevenue, totalCommission, totalNetRevenue, uniqueProductsCount }, meta }`.

### 3.6 `POST /api/v1/admin/reports/top-products/export`

Mengekspor Tab 3 (Top Products Platform) ke `.xlsx` atau `.csv` (`StreamableFile`). Permission: `report:export_all` / `report:read_all` / `report:read`. Body: `ExportReportRequestDto`.

---

## 4. `SettingsController` (`/api/v1/admin/settings`)

Mengelola konfigurasi global platform pada tabel `platform_settings` (`id = 'global'`) yang di-cache di Redis pada key **`platform:settings:global`** dengan TTL **300 detik (5 menit)**.

- **Auth & Permission**: `JwtAuthGuard`, `PermissionsGuard`, `@RequirePermissions({ action: 'setting:manage' })` (bukan `platform:manage`).

### 4.1 `GET /api/v1/admin/settings`

Mengambil konfigurasi global dari Redis cache atau database (lazy seed otomatis jika baris `id = 'global'` belum ada).

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": {
    "platformName": "Larisin B2B Portal",
    "contactEmail": "b2b-support@larisin.com",
    "commissionRate": 2,
    "minWithdrawal": 100000,
    "maintenanceMode": false,
    "maxStaffPerShop": 20,
    "maxCustomRolesPerShop": 10,
    "staffInviteExpiryHours": 72,
    "shopAuditRetentionDays": 180
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T07:38:00.000Z",
    "path": "/api/v1/admin/settings",
    "requestId": "req-set-1",
    "durationMs": 3
  }
}
```

### 4.2 `PUT /api/v1/admin/settings`

Memperbarui konfigurasi global via Prisma `upsert` lalu langsung menghapus cache Redis `platform:settings:global`.

> [!NOTE] Validasi Service-Layer `SettingsService.updateSettings`
> `SettingsService.updateSettings()` memvalidasi `commissionRate` secara ketat (`0 <= rate <= 100`, dibulatkan `Decimal(5, 2)` `HALF_UP`) serta `minWithdrawal` sebagai integer Rupiah (`toIdrNumber(..., 'EXACT')`) dan melempar `400 BAD_REQUEST` apabila nilai tidak valid.

```bash
curl -X PUT http://localhost:8010/api/v1/admin/settings \
  -H "Authorization: Bearer <ADMIN_ACCESS_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{
    "platformName": "Larisin B2B Portal",
    "contactEmail": "b2b-support@larisin.com",
    "commissionRate": 2.5,
    "minWithdrawal": 100000,
    "maintenanceMode": false,
    "maxStaffPerShop": 20,
    "maxCustomRolesPerShop": 10,
    "staffInviteExpiryHours": 72,
    "shopAuditRetentionDays": 180
  }'
```
