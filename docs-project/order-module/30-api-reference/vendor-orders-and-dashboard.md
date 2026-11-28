---
title: "API Reference — Vendor Orders & Dashboard"
module: order-module
doc_type: api-reference
status: active
owner: backend-order-team
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/order/controller/vendor.order.controller.ts
  - src/modules/order/controller/vendor.dashboard.controller.ts
  - src/modules/order/dto/report-query.dto.ts
  - src/modules/order/dto/dispute.dto.ts
  - src/modules/order/service/parent-order.service.ts
  - src/core/guards/permissions.guard.ts
---

# API Reference — Vendor Orders & Dashboard

Dokumen ini mencakup seluruh **15 endpoint Seller Center** yang tersebar pada tiga controller:

- `VendorOrderController` (`/api/v1/shops`) — **3 endpoint** manajemen pesanan toko.
- `VendorSubOrderController` (`/api/v1/orders/suborder`) — **5 endpoint** aksi per `SubOrder` dan penanganan komplain penjual.
- `VendorDashboardController` (`/api/v1/shops`) — **7 endpoint** statistik ringkasan, grafik penjualan, produk terlaris, kategori, dan ekspor laporan.

> [!IMPORTANT]
> `PermissionsGuard` menerapkan **Strict Portal Segregation**: akun Platform Admin/Staff **diblokir** mengakses endpoint bertanda `isTenantSpecific: true` (`/api/v1/shops/:shopId/*`) dan harus menggunakan endpoint Admin di [admin-orders-reports-and-settings.md](./admin-orders-reports-and-settings.md).

## Ringkasan Seluruh Endpoint Vendor

| Controller | Method | Path | Permission (`@RequirePermissions`) | Rate Limit Tier |
| --- | --- | --- | --- | --- |
| `VendorOrderController` | `GET` | `/api/v1/shops/:shopId/orders` | `order:read` (`isTenantSpecific: true`) | `public_read` (240/m) |
| `VendorOrderController` | `GET` | `/api/v1/shops/:shopId/orders/summary` | `order:read` (`isTenantSpecific: true`) | `public_read` (240/m) |
| `VendorOrderController` | `POST` | `/api/v1/shops/:shopId/orders/export` | `order:read` (`isTenantSpecific: true`) | `transactional_write` (30/m) |
| `VendorSubOrderController` | `GET` | `/api/v1/orders/suborder/:id` | `order:read` (`isTenantSpecific: false`) | `public_read` (240/m) |
| `VendorSubOrderController` | `PUT` | `/api/v1/orders/suborder/:id/status` | `order:process` ATAU `order:ship` (`isTenantSpecific: false`) | `transactional_write` (30/m) |
| `VendorSubOrderController` | `POST` | `/api/v1/orders/suborder/:id/vendor-cancel` | `order:cancel` (`isTenantSpecific: false`) | `transactional_write` (30/m) |
| `VendorSubOrderController` | `POST` | `/api/v1/orders/suborder/:id/dispute/respond` | `order:process` (`isTenantSpecific: false`) | `transactional_write` (30/m) |
| `VendorSubOrderController` | `POST` | `/api/v1/orders/suborder/:id/dispute/confirm-receipt` | `order:process` (`isTenantSpecific: false`) | `transactional_write` (30/m) |
| `VendorDashboardController` | `GET` | `/api/v1/shops/:shopId/dashboard/stats` | `order:read` (`isTenantSpecific: true`) + revenue masking | `public_read` (240/m) |
| `VendorDashboardController` | `GET` | `/api/v1/shops/:shopId/dashboard/sales-chart` | `report:read` (`isTenantSpecific: true`) | `public_read` (240/m) |
| `VendorDashboardController` | `GET` | `/api/v1/shops/:shopId/reports/top-products` | `report:read` (`isTenantSpecific: true`) | `public_read` (240/m) |
| `VendorDashboardController` | `GET` | `/api/v1/shops/:shopId/dashboard/top-products` | `report:read` (`isTenantSpecific: true`) — Alias | `public_read` (240/m) |
| `VendorDashboardController` | `GET` | `/api/v1/shops/:shopId/reports/categories` | `report:read` (`isTenantSpecific: true`) | `public_read` (240/m) |
| `VendorDashboardController` | `POST` | `/api/v1/shops/:shopId/reports/top-products/export` | `report:read` (`isTenantSpecific: true`) | `mutation` (90/m) |
| `VendorDashboardController` | `POST` | `/api/v1/shops/:shopId/dashboard/top-products/export` | `report:read` (`isTenantSpecific: true`) — Alias | `mutation` (90/m) |

---

## Bagian 1 — `VendorOrderController` (`/api/v1/shops`)

### 1.1 `GET /api/v1/shops/:shopId/orders`

Mengambil daftar `SubOrder` milik `:shopId` beserta ringkasan finansial `summary` (net revenue, gross revenue, escrow, admin fee, dan cancelled count) pada root response envelope.

> [!NOTE]
> Setiap pemanggilan `getShopOrders()` secara fire-and-forget memicu `this.evaluateExpiredDisputes().catch(() => {})` (Lazy Heartbeat) untuk menyetujui otomatis komplain yang sudah melewati SLA respons penjual 3x24 jam, karena `OrderModule` tidak memiliki `@Cron` scheduler.

#### Query Parameters (`ShopOrdersQueryDto`)

| Parameter | Tipe | Default | Validasi / Nilai | Keterangan |
| --- | --- | --- | --- | --- |
| `page` | `int` | `1` | `@Min(1)` | Nomor halaman |
| `limit` | `int` | `10` | `@Min(1)`, `@Max(100)` | Item per halaman |
| `status` | `string` (CSV) | - | Nilai valid: `PENDING`, `PAID`, `PROCESSING`, `PACKED`, `SHIPPED`, `DELIVERED`, `COMPLETED`, `CANCELLED`, `RETURNED` | Dapat dipisah koma, misal `PAID,PROCESSING` |
| `search` | `string` | - | `@MaxLength(100)` | Cari ID suborder/parentOrder, resi, nama/email pembeli, atau nama produk |
| `startDate` | `ISO Date` | - | `@IsDateString()` | Filter tanggal mulai |
| `endDate` | `ISO Date` | - | `@IsDateString()` | Filter tanggal akhir |
| `sortBy` | `string` | `createdAt` | `id`, `createdAt`, `totalAmount`, `status` | Kolom pengurutan |
| `sortOrder` | `string` | `desc` | `asc`, `desc` | Arah pengurutan |

#### Contoh Response `200 OK` (Ringkas)

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": [
    {
      "id": "so_01j9sub01",
      "parentOrderId": "po_01j9order01",
      "shopId": "shop_gadgeton_01",
      "status": "PAID",
      "subtotal": 12000000,
      "shippingCost": 30000,
      "adminFeePercent": 2,
      "adminFeeAmount": 240000,
      "totalAmount": 12030000,
      "netPayoutAmount": 11790000
    }
  ],
  "summary": {
    "totalRevenue": 45120000,
    "netRevenue": 45120000,
    "grossRevenue": 46000000,
    "subtotalAmount": 45000000,
    "shippingAmount": 1000000,
    "totalAdminFee": 880000,
    "completedOrdersCount": 12,
    "escrowRevenue": 11790000,
    "escrowGrossRevenue": 12030000,
    "escrowAdminFee": 240000,
    "escrowOrdersCount": 2,
    "cancelledOrdersCount": 1,
    "cancelledGrossAmount": 500000,
    "totalOrders": 12,
    "allActiveOrdersCount": 14,
    "avgOrderValue": 3760000,
    "avgGrossOrderValue": 3833333.33
  },
  "error": null,
  "meta": {
    "total": 15,
    "page": 1,
    "limit": 10,
    "totalPages": 2,
    "hasNext": true,
    "hasPrev": false,
    "timestamp": "2026-11-24T07:30:00.000Z",
    "path": "/api/v1/shops/shop_gadgeton_01/orders",
    "requestId": "req-vo-1",
    "durationMs": 27
  }
}
```

### 1.2 `GET /api/v1/shops/:shopId/orders/summary`

Mengembalikan jumlah pesanan per status dan `needsAction` (jumlah pesanan berstatus `PAID` yang menunggu diproses penjual) untuk badge sidebar Seller Center.

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": {
    "needsAction": 3,
    "byStatus": {
      "PENDING": 1,
      "PAID": 3,
      "PROCESSING": 2,
      "PACKED": 1,
      "SHIPPED": 4,
      "DELIVERED": 1,
      "COMPLETED": 20,
      "CANCELLED": 2,
      "RETURNED": 0
    }
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T07:30:10.000Z",
    "path": "/api/v1/shops/shop_gadgeton_01/orders/summary",
    "requestId": "req-vo-2",
    "durationMs": 5
  }
}
```

### 1.3 `POST /api/v1/shops/:shopId/orders/export`

Mengekspor daftar pesanan toko ke file `.xlsx` atau `.csv` (`StreamableFile`, bypass JSON envelope).

#### Request Body (`ExportReportRequestDto`)

| Field | Tipe | Default | Validasi | Keterangan |
| --- | --- | --- | --- | --- |
| `format` | `'xlsx' \| 'csv'` | `'xlsx'` | `@IsIn(['xlsx', 'csv'])` | Format output binary |
| `selectedIds` | `string[]` | - | `@IsArray()`, `@IsString({ each: true })` | Jika diisi, hanya mengekspor ID terpilih |
| `period` | `string` | - | `7d`, `30d`, `this_month`, `custom`, `all` | Preset rentang waktu |
| `startDate` / `endDate` | `ISO Date` | - | `@IsDateString()` | Rentang tanggal kustom |
| `status` | `string[]` | - | CSV atau array string | Filter status pesanan |
| `search` | `string` | - | `@MaxLength(100)` | Filter kata kunci |
| `sortBy` / `sortOrder` | `string` | `desc` | `asc` \| `desc` | Pengurutan baris ekspor |
| `title` / `subtitle` | `string` | - | `@MaxLength(120)` / `255` | Header dokumen XLSX |

```bash
curl -X POST http://localhost:8010/api/v1/shops/shop_gadgeton_01/orders/export \
  -H "Authorization: Bearer <VENDOR_ACCESS_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{ "format": "xlsx", "status": ["PAID", "COMPLETED"] }' \
  --output laporan-pesanan-toko.xlsx
```

---

## Bagian 2 — `VendorSubOrderController` (`/api/v1/orders/suborder`)

Karena URL tidak mengandung `:shopId`, seluruh 5 route memakai `isTenantSpecific: false` pada `@RequirePermissions`, lalu otorisasi kepemilikan `SubOrder` terhadap toko dilakukan di layer `ParentOrderService`.

### 2.1 `GET /api/v1/orders/suborder/:id`

Mengambil detail lengkap satu `SubOrder` beserta item, `parentOrderSummary`, `cancellationInfo`, `refundInfo` (di-enrich melalui `PAYMENT_CONTRACT.getPaymentsRefundSummaryByOrderIds()`), dan `dispute`.

- **Permission**: `order:read`. Service memverifikasi salah satu dari: global admin (`order:read_all`/`order:manage_all`), tenant permission `order:read` untuk `subOrder.shopId` (dengan fallback `USER_CONTRACT.validateUserPermissions`), atau buyer pemilik `SubOrder`.

### 2.2 `PUT /api/v1/orders/suborder/:id/status`

Memperbarui status pemenuhan pesanan oleh vendor (`PROCESSING`, `PACKED`, atau `SHIPPED`) beserta nomor resi pengiriman.

- **Permission**: `order:process` (untuk `PROCESSING` dan `PACKED`) atau `order:ship` (untuk `SHIPPED`).
- **Aturan Bisnis**:
  - Ditolak (`400 Bad Request`) bila `status` adalah `DELIVERED` atau `COMPLETED` (hanya pembeli/sistem yang berhak menyelesaikan pesanan), atau nilai di luar `['PROCESSING', 'PACKED', 'SHIPPED']`.
  - Jika `status === 'SHIPPED'`, `trackingNumber` wajib diisi (atau sudah pernah tersimpan di DB); setelah update, event `suborder.shipped` dipancarkan.

> [!WARNING] Implementation Note
> Handler `updateSubOrderStatus` (`vendor.order.controller.ts:86-98`) menggunakan parameter mentah `@Body('status') status: string` dan `@Body('trackingNumber') trackingNumber?: string` **tanpa DTO class-validator**, sehingga validasi hanya bergantung pada pengecekan manual di `ParentOrderService`.

```bash
curl -X PUT http://localhost:8010/api/v1/orders/suborder/so_01j9sub01/status \
  -H "Authorization: Bearer <VENDOR_ACCESS_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{ "status": "SHIPPED", "trackingNumber": "JNE-2026-001122" }'
```

### 2.3 `POST /api/v1/orders/suborder/:id/vendor-cancel`

Pembatalan pesanan oleh penjual (diizinkan hanya pada status `PAID`, `PROCESSING`, atau `PACKED`). Mengubah status ke `CANCELLED`, `cancelledBy = 'SELLER'`, memancarkan `suborder.cancelled` (pemulihan stok) dan `suborder.cancelled_refund_required` sebesar `buyerPaidAmount` jika sudah lunas.

- **Permission**: `order:cancel` (dicek di service terhadap `subOrder.shopId`).

> [!WARNING] Implementation Note
> Handler `vendorCancelSubOrder` (`vendor.order.controller.ts:102-112`) membaca `@Body('reason') reason: string` secara mentah tanpa DTO. Field `reasonCode` dan `note` yang sebenarnya didukung oleh `ParentOrderService.vendorCancelSubOrder()` tidak diteruskan dari controller.

```bash
curl -X POST http://localhost:8010/api/v1/orders/suborder/so_01j9sub01/vendor-cancel \
  -H "Authorization: Bearer <VENDOR_ACCESS_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{ "reason": "Stok fisik rusak saat pengecekan gudang" }'
```

### 2.4 `POST /api/v1/orders/suborder/:id/dispute/respond`

Penjual merespons komplain pembeli saat `dispute.status === 'PENDING_SELLER_REVIEW'`.

- **Permission**: `order:process`.
- **Request Body (`RespondSubOrderDisputeDto`)**:

| Field | Tipe | Wajib | Validasi / Nilai | Dampak Transisi Status |
| --- | --- | --- | --- | --- |
| `action` | `string` | Ya | `ACCEPT`, `ACCEPT_REFUND`, `ACCEPT_RETURN_GOODS`, `REJECT` | `ACCEPT`/`ACCEPT_REFUND` → `RETURNED` + `RESOLVED_REFUNDED` + refund event; `ACCEPT_RETURN_GOODS` → `RETURN_APPROVED` + `SELLER_APPROVED`; `REJECT` → `DISPUTE_IN_MEDIATION` + `ADMIN_MEDIATION` |
| `rejectReason` | `string` | Opsional | `@IsString()` | Alasan penolakan / catatan penjual |
| `returnAddress` | `string` | Opsional | `@IsString()` | Diterima DTO (tidak disimpan di kolom `SubOrderDispute`) |
| `counterProofUrls` | `string[]` | Opsional | `@IsArray()`, `@IsString({ each: true })` | URL foto/video bukti sanggahan (packing) |

### 2.5 `POST /api/v1/orders/suborder/:id/dispute/confirm-receipt`

Penjual mengonfirmasi barang retur dari pembeli telah diterima kembali (`dispute.status === 'BUYER_SHIPPED_BACK'`). Mengubah `dispute.status` → `RESOLVED_REFUNDED`, `SubOrder.status` → `RETURNED`, `paymentStatus` → `REFUNDED`, dan memancarkan `suborder.cancelled_refund_required` + `suborder.returned`.

- **Permission**: `order:process`.

> [!WARNING] Implementation Note
> Kedua method sengketa penjual (`respondSubOrderDispute` baris 4641 dan `confirmSubOrderReturnReceived` baris 4779 pada `parent-order.service.ts`) memeriksa kepemilikan toko dengan `subOrder.shopId === user?.shopId`, **bukan** `user.tenant_permissions?.[subOrder.shopId]`. Staf toko (RBAC multi-staf) yang memiliki permission `order:process` di `tenant_permissions[shopId]` tetapi tidak memiliki field top-level `user.shopId` akan ditolak dengan `403 Forbidden`.

---

## Bagian 3 — `VendorDashboardController` (`/api/v1/shops`)

### 3.1 `GET /api/v1/shops/:shopId/dashboard/stats`

Mengambil metrik KPI ringkasan toko (sinkron 100% dengan saldo dompet vendor).

- **Permission**: `order:read` (`isTenantSpecific: true`).
- **Aturan Revenue Masking**: Controller (`vendor.dashboard.controller.ts:36-50`) memeriksa `actor.isOwner || actor.tenantPermissions?.[shopId]?.includes('report:read')`. Jika staf **tidak** memiliki izin `report:read`, keenam field finansial berikut **dimasking menjadi `0`**:
  - `todayRevenue`
  - `todayGrossRevenue`
  - `totalRevenue`
  - `grossRevenue`
  - `totalAdminFee`
  - `escrowRevenue`

  Sementara metrik operasional (`todayOrders`, `escrowOrders`, `completedOrders`, `totalOrders`, `productsCount`) tetap ditampilkan utuh.

#### Response `200 OK` (Owner / Staf dengan `report:read`)

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": {
    "todayRevenue": 11790000,
    "todayGrossRevenue": 12030000,
    "todayOrders": 1,
    "totalRevenue": 45120000,
    "grossRevenue": 46000000,
    "totalAdminFee": 880000,
    "escrowRevenue": 11790000,
    "escrowOrders": 2,
    "completedOrders": 12,
    "totalOrders": 14,
    "productsCount": 38
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T07:32:00.000Z",
    "path": "/api/v1/shops/shop_gadgeton_01/dashboard/stats",
    "requestId": "req-vd-1",
    "durationMs": 19
  }
}
```

### 3.2 `GET /api/v1/shops/:shopId/dashboard/sales-chart`

Mengembalikan data deret waktu penjualan harian toko (net payout dan gross total).

- **Permission**: `report:read` (`isTenantSpecific: true`).
- **Query (`SalesChartQueryDto`)**: `period` (`7d` default | `14d` | `30d`), `startDate` (`ISO Date`), `endDate` (`ISO Date`).
- **Response `data`**: Array objek `{ day: "24 Nov", total: 11790000, grossTotal: 12030000 }`.

### 3.3 `GET /api/v1/shops/:shopId/reports/top-products` (Alias: `.../dashboard/top-products`)

Mengembalikan daftar produk terlaris toko dengan ranking, estimasi komisi, net revenue, dan persentase kontribusi omzet (`revenueSharePercent`), dilengkapi `summary` di root envelope.

- **Permission**: `report:read` (`isTenantSpecific: true`).
- **Query (`VendorTopProductsQueryDto`)**: `page` (`1`), `limit` (`10`, maks `100`), `period` (`7d` | `30d` | `this_month` | `custom` | `all`), `startDate`, `endDate`, `categoryId`, `search`, `sortBy` (`totalSold` default | `totalRevenue` | `totalOrders`), `sortOrder` (`desc` default | `asc`).

### 3.4 `GET /api/v1/shops/:shopId/reports/categories`

Mengambil daftar kategori produk milik toko (didelegasikan ke `PRODUCT_CONTRACT.getVendorCategories(shopId)`) untuk dropdown filter laporan.

- **Permission**: `report:read` (`isTenantSpecific: true`).

### 3.5 `POST /api/v1/shops/:shopId/reports/top-products/export` (Alias: `.../dashboard/top-products/export`)

Mengekspor laporan produk terlaris toko ke file binary `.xlsx` atau `.csv` (`StreamableFile`, bypass JSON envelope). Menggunakan `ExportReportRequestDto`.

- **Permission**: `report:read` (`isTenantSpecific: true`).
