---
title: "API Reference — Orders Checkout & Buyer"
module: order-module
doc_type: api-reference
status: active
owner: backend-order-team
last_reviewed: 2026-12-08
source_of_truth:
  - src/modules/order/controller/order.controller.ts
  - src/modules/order/dto/order.dto.ts
  - src/modules/order/dto/dispute.dto.ts
  - src/modules/order/dto/report-query.dto.ts
  - src/modules/order/service/parent-order.service.ts
  - src/modules/order/service/order.service.ts
---

# API Reference — Orders Checkout & Buyer

Dokumen ini mendokumentasikan seluruh **16 handler method (17 route)** yang ada di `OrderController` (`/api/v1/orders`), mencakup alur utama Multi-Vendor Split Checkout (`ParentOrder` + `SubOrder`), aksi pasca-pembelian oleh pembeli (konfirmasi selesai, pembatalan, komplain/retur), sinkronisasi status bayar, serta 5 endpoint legacy untuk backward compatibility.

> [!NOTE]
> Route `GET /api/v1/orders/reports/ledger` yang juga dideklarasikan di `OrderController` (`src/modules/order/controller/order.controller.ts:76-85`) adalah alias laporan keuangan admin/finance. Spesifikasi lengkapnya didokumentasikan di [admin-orders-reports-and-settings.md](./admin-orders-reports-and-settings.md).

## Ringkasan Seluruh Route `OrderController`

| No | Method | Path | Guard & Permission | Rate Limit Tier | Kategori |
| --- | --- | --- | --- | --- | --- |
| 1 | `POST` | `/api/v1/orders/parent` | `JwtAuthGuard` | `transactional_write` (30/m) | Multi-Vendor |
| 2 | `GET` | `/api/v1/orders/parent/:parentOrderId` | `JwtAuthGuard` + owner/admin check | `public_read` (240/m) | Multi-Vendor |
| 3 | `GET` | `/api/v1/orders/reports/ledger` | `JwtAuthGuard`, `PermissionsGuard` (`report:read_all` / `wallet:read_all` / `report:read`) | `public_read` (240/m) | Finance Alias |
| 4 | `GET` | `/api/v1/orders/parent/user/:userId` | `JwtAuthGuard` + owner/admin check | `public_read` (240/m) | Multi-Vendor |
| 5 | `GET` | `/api/v1/orders/user/summary` | `JwtAuthGuard` | `public_read` (240/m) | Multi-Vendor |
| 6 | `POST` | `/api/v1/orders/parent/:parentOrderId/mark-paid` | `JwtAuthGuard`, `PermissionsGuard` (`order:mark_paid`) | `transactional_write` (30/m) | Payment Hook |
| 7 | `POST` | `/api/v1/orders/suborder/:subOrderId/complete` | `JwtAuthGuard` + owner/admin check | `transactional_write` (30/m) | Buyer Action |
| 8 | `POST` | `/api/v1/orders/suborder/:subOrderId/cancel` | `JwtAuthGuard` + owner check | `transactional_write` (30/m) | Buyer Action |
| 9 | `POST` | `/api/v1/orders/suborder/:subOrderId/dispute` (alias: `.../return`) | `JwtAuthGuard` + owner check | `transactional_write` (30/m) | Buyer Dispute |
| 10 | `GET` | `/api/v1/orders/suborder/:subOrderId/dispute` | `JwtAuthGuard` + buyer/seller/admin check | `public_read` (240/m) | Dispute Read |
| 11 | `POST` | `/api/v1/orders/suborder/:subOrderId/dispute/ship-return` | `JwtAuthGuard` + owner check | `transactional_write` (30/m) | Buyer Dispute |
| 12 | `POST` | `/api/v1/orders/checkout` | `JwtAuthGuard` | `transactional_write` (30/m) | Legacy |
| 13 | `GET` | `/api/v1/orders` | `JwtAuthGuard` | `public_read` (240/m) | Legacy |
| 14 | `GET` | `/api/v1/orders/:orderId` | `JwtAuthGuard` | `public_read` (240/m) | Legacy |
| 15 | `PATCH` | `/api/v1/orders/:orderId/status` | `JwtAuthGuard` | `transactional_write` (30/m) | Legacy |
| 16 | `DELETE` | `/api/v1/orders/:orderId` | `JwtAuthGuard` (`204 No Content`) | `transactional_write` (30/m) | Legacy |

---

## Bagian 1 — Multi-Vendor Checkout & Order Retrieval

### 1.1 `POST /api/v1/orders/parent`

Membuat 1 `ParentOrder` (invoice gabungan) dan `N` `SubOrder` (1 per `shopId` unik) dalam satu transaksi atomik PostgreSQL.

Alur keamanan server-side di `ParentOrderService.createParentOrder()`:

1. `userId` selalu di-override dari `req.user.id` oleh controller (`{ ...createParentOrderDto, userId: req.user.id }`).
2. **Anti-Price-Tampering**: Mengambil harga katalog & diskon toko via `PRODUCT_CONTRACT.getProductsBatch()`. Jika selisih harga client > Rp 1, backend menimpa `item.price` dengan harga katalog otoritatif.
3. **Validasi Status Toko**: Memanggil `VENDOR_CONTRACT.getShopDetails(shopId)` untuk tiap toko. Hanya status `ACTIVE` dan `ACTIVE_VERIFIED` yang diizinkan.
4. **Verifikasi Ongkir**: Menghitung ulang ongkir via `InternalShippingService` (berat default per item = 300g jika `weight` kosong, minimal 1000g total). Jika selisih dengan `shippingCost` client > Rp 500, request ditolak dengan `400 Bad Request`.
5. **Komisi Dinamis**: Membaca `PlatformSettings.commissionRate` (default `2.0%`), dihitung dari `subtotal` produk tiap toko (tidak termasuk ongkir).
6. **Voucher Platform (100% Subsidi Platform, 1 Transaksi = 1 Voucher, First-Pay First-Served)**: Jika `voucherId` dikirim, backend memverifikasi `UserVoucher` belum dipakai, mengecek kuota pakai (`usedCount < quota`), kategori, dan `minPurchaseBasis`, memecah diskon secara prorata ke `SubOrderItem.allocatedDiscount` & `SubOrder.discountAmount` (*Largest Remainder Method*), lalu menebus secara atomik melalui `UPDATE vouchers SET "usedCount" = "usedCount" + 1 WHERE ... AND "usedCount" < "quota"` bersama `user_vouchers.isUsed = true` di dalam `$transaction`.
7. **Event Publikasi**: Setelah commit, memancarkan `parent_order.created` dan `order.new_seller` (per `SubOrder`).

> [!WARNING] Implementation Note
> 1. **Belum ada Idempotency-Key**: Double-click atau retry jaringan dapat menciptakan dua `ParentOrder` identik (kecuali jika memakai `voucherId` yang sama karena proteksi `isUsed: false`).
> 2. **Tidak ada pengecekan stok sinkron saat checkout**: Berbeda dengan `CartService` dan legacy `OrderService`, `ParentOrderService.createParentOrder()` tidak memanggil `checkStockAvailability()` secara sinkron; pengurangan stok terjadi secara asinkron ketika `ProductEventListener` menerima event `parent_order.created`.

#### Request Body (`CreateParentOrderDto`)

| Field | Tipe | Wajib | Validasi | Keterangan |
| --- | --- | --- | --- | --- |
| `customerName` | `string` | Ya | `@IsString()`, `@IsNotEmpty()` | Nama penerima / pembeli |
| `customerEmail` | `string` | Ya | `@IsString()`, `@IsNotEmpty()` | Email pembeli |
| `shippingAddressId` | `string` | Opsional | `@IsOptional()`, `@IsString()` | Referensi ID alamat |
| `shippingAddressStreet` | `string` | Opsional | `@IsOptional()`, `@IsString()` | Alamat jalan lengkap |
| `shippingAddressCity` | `string` | Opsional | `@IsOptional()`, `@IsString()` | Nama kota tujuan |
| `shippingAddressCityCode` | `string` | Opsional | `@IsOptional()`, `@IsString()` | Kode kota tujuan untuk verifikasi ongkir (fallback `"501"`) |
| `shippingAddressProvince` | `string` | Opsional | `@IsOptional()`, `@IsString()` | Provinsi |
| `shippingAddressPostalCode` | `string` | Opsional | `@IsOptional()`, `@IsString()` | Kode pos |
| `shippingAddressPhone` | `string` | Opsional | `@IsOptional()`, `@IsString()` | Nomor telepon penerima |
| `items` | `CreateParentOrderItemDto[]` | Ya | `@IsArray()`, `@ValidateNested({ each: true })` | Daftar item pesanan lintas toko |
| `items[].productId` | `string` | Ya | `@IsString()`, `@IsNotEmpty()` | ID produk |
| `items[].shopId` | `string` | Ya | `@IsString()`, `@IsNotEmpty()` | ID toko |
| `items[].quantity` | `number` | Ya | `@IsNumber()`, `@IsNotEmpty()` | Jumlah beli |
| `items[].price` | `number` | Ya | `@IsNumber()`, `@IsNotEmpty()` | Harga satuan (akan diverifikasi ke katalog) |
| `items[].productName` | `string` | Ya | `@IsString()`, `@IsNotEmpty()` | Nama produk |
| `items[].productImage` | `string` | Opsional | `@IsOptional()`, `@IsString()` | URL thumbnail produk |
| `items[].imageUrl` | `string` | Opsional | `@IsOptional()`, `@IsString()` | Alias fallback untuk `productImage` |
| `items[].weight` | `number` | Opsional | `@IsOptional()`, `@IsNumber()` | Berat satuan (gram); fallback 300g |
| `items[].variantId` | `string` | Opsional | `@IsOptional()`, `@IsString()` | Diterima DTO (tidak disimpan di kolom `sub_order_items`) |
| `items[].variantName` | `string` | Opsional | `@IsOptional()`, `@IsString()` | Diterima DTO (tidak disimpan di kolom `sub_order_items`) |
| `selectedShipping` | `ShippingSelectionDto[]` | Ya | `@IsArray()`, `@ValidateNested({ each: true })` | Pilihan kurir per `shopId` |
| `selectedShipping[].shopId` | `string` | Ya | `@IsString()`, `@IsNotEmpty()` | ID toko |
| `selectedShipping[].courierName` | `string` | Ya | `@IsIn(['jne', 'pos', 'tiki', 'jnt', 'sicepat', 'anteraja', 'standard'])` | Kode kurir |
| `selectedShipping[].shippingCost` | `number` | Ya | `@IsNumber()`, `@Min(0)` | Ongkir pilihan (diverifikasi toleransi Rp 500) |
| `selectedShipping[].estimate` | `string` | Ya | `@IsString()`, `@IsNotEmpty()` | Estimasi hari pengiriman (misal `"2-3 hari"`) |
| `voucherId` | `string` | Opsional | `@IsOptional()`, `@IsString()` | ID voucher yang sudah diklaim user |

#### Contoh cURL

```bash
curl -X POST http://localhost:8010/api/v1/orders/parent \
  -H "Authorization: Bearer <ACCESS_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{
    "customerName": "Budi Santoso",
    "customerEmail": "budi@example.com",
    "shippingAddressStreet": "Jl. Sudirman No. 10",
    "shippingAddressCity": "Jakarta Selatan",
    "shippingAddressCityCode": "153",
    "shippingAddressProvince": "DKI Jakarta",
    "shippingAddressPostalCode": "12110",
    "shippingAddressPhone": "081234567890",
    "items": [
      {
        "productId": "prod_laptop_01",
        "shopId": "shop_gadgeton_01",
        "quantity": 1,
        "price": 12000000,
        "productName": "Laptop Pro 14",
        "weight": 1500
      }
    ],
    "selectedShipping": [
      {
        "shopId": "shop_gadgeton_01",
        "courierName": "jne",
        "shippingCost": 30000,
        "estimate": "2-3 hari"
      }
    ],
    "voucherId": "voucher-50k"
  }'
```

#### Response `201 Created`

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Success",
  "data": {
    "id": "po_01j9order01",
    "userId": "usr_buyer_01",
    "customerName": "Budi Santoso",
    "customerEmail": "budi@example.com",
    "shippingAddressStreet": "Jl. Sudirman No. 10",
    "shippingAddressCity": "Jakarta Selatan",
    "shippingAddressProvince": "DKI Jakarta",
    "shippingAddressPostalCode": "12110",
    "shippingAddressPhone": "081234567890",
    "subtotal": 12000000,
    "totalShippingCost": 30000,
    "totalAdminFee": 240000,
    "discountAmount": 50000,
    "voucherId": "voucher-50k",
    "voucherCode": "GADGETON50K",
    "totalAmount": 11980000,
    "status": "PENDING",
    "paymentStatus": "UNPAID",
    "subOrders": [
      {
        "id": "so_01j9sub01",
        "parentOrderId": "po_01j9order01",
        "shopId": "shop_gadgeton_01",
        "shopName": "Gadgeton Official Store",
        "userId": "usr_buyer_01",
        "subtotal": 12000000,
        "shippingCost": 30000,
        "adminFeePercent": 2,
        "adminFeeAmount": 240000,
        "totalAmount": 12030000,
        "netPayoutAmount": 11790000,
        "discountAmount": 50000,
        "platformSubsidy": 50000,
        "buyerPaidAmount": 11980000,
        "courierName": "jne",
        "shippingEstimate": "2-3 hari",
        "status": "PENDING",
        "paymentStatus": "UNPAID",
        "isDisputable": false,
        "items": [
          {
            "id": "soi_01",
            "subOrderId": "so_01j9sub01",
            "productId": "prod_laptop_01",
            "productName": "Laptop Pro 14",
            "categoryId": "cat_electronics",
            "price": 12000000,
            "quantity": 1,
            "subtotal": 12000000,
            "allocatedDiscount": 50000
          }
        ]
      }
    ],
    "createdAt": "2026-11-24T07:20:00.000Z",
    "updatedAt": "2026-11-24T07:20:00.000Z"
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T07:20:00.000Z",
    "path": "/api/v1/orders/parent",
    "requestId": "req-po-1",
    "durationMs": 48
  }
}
```

---

### 1.2 `GET /api/v1/orders/parent/:parentOrderId`

Mengambil detail `ParentOrder` beserta seluruh `SubOrder`, item, detail toko (batch hydrated), dan informasi refund/dispute. Jika parameter `:parentOrderId` yang dikirim ternyata merupakan `SubOrder.id`, service otomatis melakukan fallback lookup ke `ParentOrder` induknya.

- **Auth**: `JwtAuthGuard`. Hanya pemilik (`req.user.id === parentOrder.userId`) atau admin (`roles` mengandung `admin`/`superadmin` atau `global_permissions` mengandung `order:read_all`/`order:manage_all`).
- **Error**: `404 Not Found` (`"Pesanan tidak ditemukan"`), `403 Forbidden` (`"Akses ditolak: Anda tidak memiliki izin untuk melihat pesanan ini"`).

### 1.3 `GET /api/v1/orders/parent/user/:userId`

Mengambil daftar riwayat `ParentOrder` milik `:userId` dengan pagination, tab status filter, pencarian, date range, dan sorting.

- **Auth**: `JwtAuthGuard`. Controller menolak dengan `403 Forbidden` jika `req.user.id !== userId` dan bukan admin.

#### Query Parameters (`UserOrdersQueryDto`)

| Parameter | Tipe | Default | Validasi / Nilai | Keterangan |
| --- | --- | --- | --- | --- |
| `page` | `int` | `1` | `@Min(1)` | Nomor halaman |
| `limit` | `int` | `10` | `@Min(1)`, `@Max(50)` | Jumlah data per halaman |
| `status` | `string` | `ALL` | `ALL`, `PENDING`, `PROCESSING` (mencakup `PAID`/`PROCESSING`/`PACKED`), `SHIPPED`, `DELIVERED`, `COMPLETED`, `CANCELLED` (mencakup `CANCELLED`/`RETURNED`) | Filter tab status |
| `search` | `string` | - | `@MaxLength(100)` | Cari berdasarkan ID parent/suborder, nomor resi, kurir, atau nama produk |
| `startDate` | `ISO Date` | - | `@IsDateString()` | Filter tanggal mulai (`YYYY-MM-DD` dinormalisasi ke `00:00:00.000Z`) |
| `endDate` | `ISO Date` | - | `@IsDateString()` | Filter tanggal akhir (`YYYY-MM-DD` dinormalisasi ke `23:59:59.999Z`) |
| `sortBy` | `string` | `createdAt` | `createdAt`, `totalAmount`, `id` | Kolom pengurutan |
| `sortOrder` | `string` | `desc` | `asc`, `desc` | Arah pengurutan |

#### Contoh Response `200 OK` (Ringkas)

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": [
    { "id": "po_01j9order01", "status": "PAID", "totalAmount": 11980000, "subOrders": [] }
  ],
  "error": null,
  "meta": {
    "total": 12,
    "page": 1,
    "limit": 10,
    "totalPages": 2,
    "hasNext": true,
    "hasPrev": false,
    "statusCounts": {
      "all": 12,
      "pending": 1,
      "processing": 3,
      "shipped": 2,
      "delivered": 1,
      "completed": 4,
      "cancelled": 1
    },
    "timestamp": "2026-11-24T07:22:00.000Z",
    "path": "/api/v1/orders/parent/user/usr_buyer_01",
    "requestId": "req-po-2",
    "durationMs": 32
  }
}
```

### 1.4 `GET /api/v1/orders/user/summary`

Mengambil badge counter ringkasan jumlah `SubOrder` milik user yang sedang login untuk navbar/tab profil storefront.

- **Auth**: `JwtAuthGuard`.
- **Response `200 OK`**:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": {
    "total": 12,
    "activeCount": 7,
    "byStatus": {
      "PENDING": 1,
      "PAID": 2,
      "PROCESSING": 1,
      "PACKED": 0,
      "SHIPPED": 2,
      "DELIVERED": 1,
      "COMPLETED": 4,
      "CANCELLED": 1,
      "RETURNED": 0
    }
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T07:22:10.000Z",
    "path": "/api/v1/orders/user/summary",
    "requestId": "req-po-3",
    "durationMs": 6
  }
}
```

### 1.5 `POST /api/v1/orders/parent/:parentOrderId/mark-paid`

Menandai `ParentOrder` beserta seluruh `SubOrder` non-batal (`notIn: ['CANCELLED', 'RETURNED']`) sebagai `PAID`.

- **Auth & Permission**: `JwtAuthGuard`, `PermissionsGuard` dengan `@RequirePermissions({ action: 'order:mark_paid' })`.
- **Efek Samping**: Memancarkan `payment.success` (tanpa field `orderId`, hanya `parentOrderId` agar diabaikan oleh `OrderEventHandler` sendiri) dan `order.paid` untuk tiap `SubOrder`.

> [!WARNING] Implementation Note
> `markParentOrderAsPaid()` (`src/modules/order/service/parent-order.service.ts:4279-4318`) **tidak idempoten**: tidak mengecek apakah status saat ini sudah `PAID`/`COMPLETED` sebelum menjalankan `prisma.parentOrder.update()` dan memancarkan ulang event `order.paid` + `payment.success`. Pemanggilan ganda dapat memicu duplikasi notifikasi dan pemrosesan ulang di listener.

---

## Bagian 2 — Buyer SubOrder Lifecycle & Dispute Actions

### 2.1 `POST /api/v1/orders/suborder/:subOrderId/complete`

Pembeli mengonfirmasi barang telah diterima (`status` → `COMPLETED`).

- **Auth**: `JwtAuthGuard` (pemilik `SubOrder`/`ParentOrder` atau admin).
- **Idempotensi**: Jika `subOrder.status === 'COMPLETED'`, langsung mengembalikan data tanpa error maupun emit ulang.
- **Validasi Status**: Ditolak (`400 Bad Request`) bila status `PENDING` atau `CANCELLED`.
- **Cascade & Settlement**: Jika seluruh saudara `SubOrder` pada `ParentOrder` yang sama sudah `COMPLETED`/`CANCELLED`, `ParentOrder.status` ikut diperbarui ke `COMPLETED`. Kemudian menjalankan `await eventEmitter.emitAsync('suborder.completed', ...)` dengan `netAmount = subtotal + shippingCost - adminFeeAmount` (pencairan escrow ke dompet penjual, aktivasi hak ulasan, dan sinyal ke `ChatListener` yang bersifat *no-op* sehingga ruang chat tetap aktif selama jendela garansi 7 hari — lihat [Room Lifecycle & Guarantee Window](../../chat-module/20-business-flows/room-lifecycle-and-guarantee-window.md)).

> [!WARNING] Implementation Note
> Pengecekan idempotensi `if (subOrder.status === 'COMPLETED')` dilakukan di luar transaksi database (`findUnique` terpisah dari `update`), sehingga dua request konkuren dalam milidetik yang sama berpotensi memicu `suborder.completed` lebih dari sekali.

### 2.2 `POST /api/v1/orders/suborder/:subOrderId/cancel`

Pembatalan `SubOrder` oleh pembeli mengikuti aturan E-Commerce 2026:

- **Status `PENDING` / `PAID` / `PROCESSING`**: **Batal instan**. Status menjadi `CANCELLED`, `cancelledBy = 'BUYER'`. Jika sudah `PAID`, `paymentStatus` menjadi `REFUNDED` dan memancarkan `suborder.cancelled_refund_required` sebesar `buyerPaidAmount = max(0, subtotal + shippingCost - allocatedDiscount)`. Jika semua `SubOrder` pada invoice batal, `ParentOrder` ikut `CANCELLED` dan `UserVoucher.isUsed` dipulihkan ke `false`.
- **Status `PACKED`**: **Batal non-instan (Approval Penjual 24 jam)**. Status `SubOrder` tetap `PACKED`, tetapi kolom timestamp `cancelRequestedAt` diisi (tidak ada enum `CANCEL_REQUESTED` di DB) dan event `suborder.cancel_requested` dipancarkan.
- **Status `SHIPPED` / `DELIVERED` / `COMPLETED` / `RETURNED` / `CANCELLED`**: Ditolak dengan `400 Bad Request`.

#### Request Body (`CancelSubOrderDto` — Semua Field Opsional)

| Field | Tipe | Wajib | Validasi | Keterangan |
| --- | --- | --- | --- | --- |
| `reasonCode` | `string` | Opsional | `@IsOptional()`, `@IsString()` | Kode alasan (default `"BUYER_UNSPECIFIED"`) |
| `reason` | `string` | Opsional | `@IsOptional()`, `@IsString()` | Deskripsi alasan (default `"Dibatalkan oleh pembeli"`) |
| `note` | `string` | Opsional | `@IsOptional()`, `@IsString()` | Catatan tambahan pembeli |

#### Contoh cURL

```bash
curl -X POST http://localhost:8010/api/v1/orders/suborder/so_01j9sub01/cancel \
  -H "Authorization: Bearer <ACCESS_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{
    "reasonCode": "CHANGE_MIND",
    "reason": "Ingin mengubah varian warna",
    "note": "Salah pilih warna saat checkout"
  }'
```

### 2.3 `POST /api/v1/orders/suborder/:subOrderId/dispute` (Alias: `.../return`)

Pembeli mengajukan komplain/retur pada pesanan berstatus `DELIVERED` atau `COMPLETED` (maksimal **7 hari kalender** sejak `updatedAt` untuk pesanan `COMPLETED`). Membuat/memperbarui `SubOrderDispute` dengan status `PENDING_SELLER_REVIEW`, `sellerResponseDeadline = now + 72 jam` (3x24 jam), dan mengubah `SubOrder.status` menjadi `RETURN_REQUESTED`.

#### Request Body (`CreateSubOrderDisputeDto`)

| Field | Tipe | Wajib | Validasi / Default | Keterangan |
| --- | --- | --- | --- | --- |
| `reasonCode` | `string` | Opsional | `@IsString()` | Misal: `DAMAGED`, `WRONG_ITEM`, `INCOMPLETE`, `NOT_AS_DESCRIBED`, `DEFECTIVE`, `OTHER` |
| `reason` | `string` | Opsional | `@IsString()` | Alias fallback untuk `reasonCode` / `reasonDescription` |
| `reasonDescription` | `string` | Opsional | `@IsString()` | Penjelasan kendala |
| `description` | `string` | Opsional | `@IsString()` | Alias fallback untuk `reasonDescription` |
| `buyerNote` | `string` | Opsional | `@IsString()` | Catatan tambahan pembeli |
| `solutionType` | `enum` | Opsional | `REFUND_ONLY` (default) atau `RETURN_AND_REFUND` | Jenis solusi yang diminta |
| `evidenceImageUrls` | `string[]` | Opsional | `@IsArray()`, `@IsString({ each: true })` | URL foto bukti (dari `DisputeMediaController`) |
| `evidenceImages` | `string[]` | Opsional | `@IsArray()`, `@IsString({ each: true })` | Alias fallback `evidenceImageUrls` |
| `evidenceVideoUrl` | `string` | Opsional | `@IsString()` | URL video unboxing |
| `requestedRefundAmount` | `number` | Opsional | `@IsNumber()`, `@Min(0)` | Nominal refund; otomatis di-cap maks `buyerPaidAmount` |
| `requestedAmount` | `number` | Opsional | `@IsNumber()`, `@Min(0)` | Alias fallback `requestedRefundAmount` |

#### Contoh cURL

```bash
curl -X POST http://localhost:8010/api/v1/orders/suborder/so_01j9sub01/dispute \
  -H "Authorization: Bearer <ACCESS_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{
    "reasonCode": "DAMAGED",
    "reasonDescription": "Layar retak saat paket dibuka",
    "solutionType": "RETURN_AND_REFUND",
    "evidenceImageUrls": ["https://cdn.larisin.local/orders/disputes/so_01j9sub01/photos/1.webp"],
    "requestedRefundAmount": 11980000
  }'
```

### 2.4 `GET /api/v1/orders/suborder/:subOrderId/dispute`

Mengambil detail sengketa/retur suatu `SubOrder`.

- **Auth**: `JwtAuthGuard`. Mengizinkan buyer, seller (`subOrder.shopId === user?.shopId`), atau admin (`order:manage_all`).
- **Response `200 OK`**: Mengembalikan `{ subOrderId, shopId, dispute, subOrder }` di dalam `data`.

> [!WARNING] Implementation Note
> Pemeriksaan akses penjual pada `getSubOrderDispute()` (`src/modules/order/service/parent-order.service.ts:4607`) menggunakan `subOrder.shopId === user?.shopId` (bukan `tenant_permissions[shopId]`), sehingga staf toko atau owner yang JWT-nya tidak mengisi field top-level `shopId` akan mendapat `403 Forbidden` kecuali memiliki permission admin.

### 2.5 `POST /api/v1/orders/suborder/:subOrderId/dispute/ship-return`

Pembeli menginput resi pengiriman balik barang setelah penjual menyetujui pengembalian barang (`dispute.status === 'SELLER_APPROVED'`). Mengubah `dispute.status` → `BUYER_SHIPPED_BACK` dan `SubOrder.status` → `RETURN_SHIPPED`.

#### Request Body (`ShipSubOrderReturnDto`)

| Field | Tipe | Wajib | Validasi |
| --- | --- | --- | --- |
| `courierName` | `string` | Ya | `@IsString()`, `@IsNotEmpty()` |
| `trackingNumber` | `string` | Ya | `@IsString()`, `@IsNotEmpty()` |

```bash
curl -X POST http://localhost:8010/api/v1/orders/suborder/so_01j9sub01/dispute/ship-return \
  -H "Authorization: Bearer <ACCESS_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{ "courierName": "jne", "trackingNumber": "JNE-RET-99887766" }'
```

---

## Bagian 3 — Legacy Order Endpoints (Backward Compatibility)

Kelima endpoint berikut beroperasi pada tabel legacy `orders` dan `order_items` (single-vendor, menggunakan `OrderService` + `ShippingGatewayClient` RajaOngkir + pajak flat 10%). Tidak direkomendasikan untuk fitur baru.

### 3.1 `POST /api/v1/orders/checkout`

Membuat legacy `Order` dari keranjang aktif user, memvalidasi stok secara sinkron, mengambil alamat default via `USER_CONTRACT.getUserDefaultAddress()`, menghitung ongkir via `ShippingGatewayClient` (RajaOngkir), menambahkan `taxAmount = subtotal * 0.1`, mengosongkan keranjang, dan memancarkan event orphan `order.created`.

- **Request Body (`CreateOrderDto`)**: `{ "shippingCourier": "jne", "shippingAddressId": "addr_01" }` (`shippingCourier` wajib, `shippingAddressId` opsional).
- **Error Khas**: `400` (`CART_EMPTY`), `404` (`USER_NOT_FOUND`), `409` (`PRODUCT_NOT_FOUND` / `UNPROCESSABLE_ENTITY` jika stok kurang).

### 3.2 `GET /api/v1/orders`

Mengambil daftar legacy `Order` milik user login.

- **Query**: `page` (default `1`), `limit` (default `10`, maksimum `50`).
- **Response**: `{ data: Order[], meta: { total, page, limit, totalPages, ... } }`.

### 3.3 `GET /api/v1/orders/:orderId`

Mengambil satu legacy `Order` milik user login. Melempar `404 Not Found` (`ORDER_NOT_FOUND`) jika tidak ditemukan atau milik user lain.

### 3.4 `PATCH /api/v1/orders/:orderId/status`

Memperbarui status legacy `Order` milik user login.

- **Request Body (`UpdateOrderStatusDto`)**: `{ "status": "DELIVERED" }` (`@IsString()`, `@IsNotEmpty()`).

> [!WARNING] Implementation Note
> **Celah Keamanan (Unrestricted Buyer Status Mutation)**: `OrderController.updateOrderStatus()` (`src/modules/order/controller/order.controller.ts:258-270`) dan `OrderService.updateOrderStatus()` (`src/modules/order/service/order.service.ts:227-239`) **tidak** memiliki guard role/permission dan **tidak** memvalidasi state machine. Pembeli pemilik order legacy dapat langsung menembak status apa pun (seperti `PAID`, `DELIVERED`, atau `COMPLETED`) secara sepihak!

### 3.5 `DELETE /api/v1/orders/:orderId`

Membatalkan legacy `Order` milik user login (`status` → `CANCELLED`).

- **Status Sukses**: `204 No Content`.
- **Error**: `409 Conflict` (`CONFLICT`) jika `order.paymentStatus === 'PAID'`.
