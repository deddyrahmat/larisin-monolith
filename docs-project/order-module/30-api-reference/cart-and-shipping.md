---
title: "API Reference — Cart & Shipping"
module: order-module
doc_type: api-reference
status: active
owner: backend-order-team
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/order/controller/cart.controller.ts
  - src/modules/order/dto/cart.dto.ts
  - src/modules/order/service/cart.service.ts
  - src/modules/order/controller/shipping.controller.ts
  - src/modules/order/dto/shipping.dto.ts
  - src/modules/order/service/shipping.service.ts
  - src/modules/order/service/internal-shipping.service.ts
---

# API Reference — Cart & Shipping

Dokumen ini merinci seluruh **5 endpoint** pada `CartController` (`/api/v1/cart`) dan **7 endpoint** pada `ShippingController` (`/api/v1/shipping`). Keduanya menjadi fondasi tahap pra-checkout sebelum pembeli memanggil `POST /api/v1/orders/parent`.

## Ringkasan Endpoint

| Method | Path | Guard & Permission | Rate Limit Tier | Status Sukses |
| --- | --- | --- | --- | --- |
| `GET` | `/api/v1/cart` | `JwtAuthGuard` | `public_read` (240/m) | `200 OK` |
| `POST` | `/api/v1/cart/items` | `JwtAuthGuard` | `mutation` (90/m) | `201 Created` |
| `PATCH` | `/api/v1/cart/items/:itemId` | `JwtAuthGuard` | `mutation` (90/m) | `200 OK` |
| `DELETE` | `/api/v1/cart/items/:itemId` | `JwtAuthGuard` | `mutation` (90/m) | `204 No Content` |
| `DELETE` | `/api/v1/cart` | `JwtAuthGuard` | `mutation` (90/m) | `204 No Content` |
| `GET` | `/api/v1/shipping/provinces` | Publik | `public_read` (240/m) | `200 OK` |
| `GET` | `/api/v1/shipping/provinces/:provinceId/cities` | Publik | `public_read` (240/m) | `200 OK` |
| `GET` | `/api/v1/shipping/cost` | Publik | `public_read` (240/m) | `200 OK` |
| `POST` | `/api/v1/shipping/options` | Publik | `mutation` (90/m) | `201 Created` |
| `GET` | `/api/v1/shipping/:orderId` | `JwtAuthGuard` (Legacy) | `public_read` (240/m) | `200 OK` |
| `POST` | `/api/v1/shipping` | `JwtAuthGuard` (Legacy) | `mutation` (90/m) | `201 Created` |
| `PATCH` | `/api/v1/shipping/:orderId/status` | `JwtAuthGuard` (Legacy) | `mutation` (90/m) | `200 OK` |

---

## Bagian 1 — Cart API (`CartController`)

`CartService` menyimpan keranjang per `userId` di tabel `carts` dan `cart_items`, serta melakukan pengecekan stok sinkron melalui `PRODUCT_CONTRACT.checkStockAvailability()` saat menambah atau mengubah kuantitas item. Saat item yang sama sudah ada, pengecekan `POST` menggunakan jumlah kumulatif (kuantitas lama + tambahan baru).

### 1.1 `GET /api/v1/cart`

Mengambil keranjang milik user yang sedang login. Jika user belum memiliki keranjang, backend akan membuatnya secara otomatis (lazy create). Setiap item di-hydrate dengan detail produk terbaru melalui `PRODUCT_CONTRACT.getProductsBatch()`.

- **Auth**: `JwtAuthGuard` (`req.user.id`).
- **Response `200 OK`**:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": {
    "id": "cart_01j9abc",
    "userId": "usr_buyer_01",
    "createdAt": "2026-11-24T06:00:00.000Z",
    "updatedAt": "2026-11-24T06:10:00.000Z",
    "items": [
      {
        "id": "citem_01j9xyz",
        "cartId": "cart_01j9abc",
        "productId": "prod_laptop_01",
        "shopId": "shop_gadgeton_01",
        "quantity": 2,
        "price": 12500000,
        "createdAt": "2026-11-24T06:05:00.000Z",
        "updatedAt": "2026-11-24T06:10:00.000Z",
        "product": {
          "id": "prod_laptop_01",
          "name": "Laptop Pro 14 M3",
          "price": 12500000,
          "stock": 15,
          "isActive": true
        }
      }
    ]
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T07:15:00.000Z",
    "path": "/api/v1/cart",
    "requestId": "req-cart-1",
    "durationMs": 14
  }
}
```

### 1.2 `POST /api/v1/cart/items`

Menambahkan item ke keranjang user. Jika `(cartId, productId, shopId)` sudah ada di keranjang, kuantitas akan dijumlahkan (`existingItem.quantity + quantity`).

#### Request Body (`CreateCartItemDto`)

| Field | Tipe | Wajib | Validasi | Keterangan |
| --- | --- | --- | --- | --- |
| `productId` | `string` | Ya | `@IsString()`, `@IsNotEmpty()` | ID produk dari `ProductCatalogModule` |
| `shopId` | `string` | Ya | `@IsString()`, `@IsNotEmpty()` | ID toko pemilik produk (diperlukan untuk split order) |
| `quantity` | `number` | Ya | `@IsNumber()`, `@Min(1)` | Jumlah item yang ditambahkan |
| `price` | `number` | Ya | `@IsNumber()` | Snapshot harga dari client (akan divalidasi ulang saat checkout) |
| `variantId` | `string` | Opsional | `@IsOptional()`, `@IsString()` | Diterima oleh DTO |
| `variantName` | `string` | Opsional | `@IsOptional()`, `@IsString()` | Diterima oleh DTO |

> [!WARNING] Implementation Note
> `CreateCartItemDto` menerima `variantId` dan `variantName`, tetapi `CartService.addItemToCart()` (`src/modules/order/service/cart.service.ts:55-99`) saat ini **tidak** menyimpan `variantId`/`variantName` ke Prisma dan melakukan deduplikasi item hanya berdasarkan `(cartId, productId, shopId)`.

#### Contoh cURL

```bash
curl -X POST http://localhost:8010/api/v1/cart/items \
  -H "Authorization: Bearer <ACCESS_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{
    "productId": "prod_laptop_01",
    "shopId": "shop_gadgeton_01",
    "quantity": 1,
    "price": 12500000
  }'
```

#### Response `201 Created`

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Success",
  "data": {
    "id": "citem_01j9xyz",
    "cartId": "cart_01j9abc",
    "productId": "prod_laptop_01",
    "shopId": "shop_gadgeton_01",
    "quantity": 1,
    "price": 12500000,
    "createdAt": "2026-11-24T07:16:00.000Z",
    "updatedAt": "2026-11-24T07:16:00.000Z"
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T07:16:00.000Z",
    "path": "/api/v1/cart/items",
    "requestId": "req-cart-2",
    "durationMs": 18
  }
}
```

#### Error yang Mungkin Terjadi

- `400 Bad Request` (`BAD_REQUEST`): Jika produk baru tidak tersedia/stok kurang, pesannya `Produk tidak tersedia atau stok tidak mencukupi`. Jika penambahan item yang sudah ada melampaui stok, pesannya `Jumlah produk melebihi stok tersedia (termasuk yang sudah ada di keranjang)`. Keduanya tidak menyertakan CUID pada pesan dan membawa `details: { productId, requestedQuantity, existingQuantity }` untuk klien.
- `400 Bad Request` (`VALIDATION_ERROR`): Field wajib kosong atau `quantity < 1`.
- `401 Unauthorized`: Token JWT tidak ada atau kedaluwarsa.

### 1.3 `PATCH /api/v1/cart/items/:itemId`

Mengubah kuantitas item tertentu di keranjang milik user yang sedang login. Ownership dicek lewat query `{ id: cartItemId, cart: { userId } }`.

#### Request Body (`UpdateCartItemDto`)

| Field | Tipe | Wajib | Validasi | Keterangan |
| --- | --- | --- | --- | --- |
| `quantity` | `number` | Ya | `@IsNumber()`, `@Min(1)` | Kuantitas baru (divalidasi stoknya via `PRODUCT_CONTRACT`) |

#### Contoh cURL

```bash
curl -X PATCH http://localhost:8010/api/v1/cart/items/citem_01j9xyz \
  -H "Authorization: Bearer <ACCESS_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{ "quantity": 3 }'
```

#### Error yang Mungkin Terjadi

- `404 Not Found` (`NOT_FOUND`): `Item keranjang tidak ditemukan` (termasuk jika item milik user lain).
- `400 Bad Request` (`BAD_REQUEST`): `Stok produk tidak mencukupi`.

### 1.4 `DELETE /api/v1/cart/items/:itemId`

Menghapus satu item dari keranjang user.

- **Status Code Sukses**: `204 No Content` (tanpa response body).
- **Error**: `404 Not Found` (`NOT_FOUND`) jika `itemId` tidak ditemukan pada keranjang user.

```bash
curl -i -X DELETE http://localhost:8010/api/v1/cart/items/citem_01j9xyz \
  -H "Authorization: Bearer <ACCESS_TOKEN>"
```

### 1.5 `DELETE /api/v1/cart`

Mengosongkan seluruh `cart_items` milik user yang sedang login.

- **Status Code Sukses**: `204 No Content` (tanpa response body).

```bash
curl -i -X DELETE http://localhost:8010/api/v1/cart \
  -H "Authorization: Bearer <ACCESS_TOKEN>"
```

---

## Bagian 2 — Shipping API (`ShippingController`)

`ShippingService` saat ini menyuntikkan **`InternalShippingService`** (mock internal dengan 7 provinsi dan 10 kota; tanpa query ke tabel wilayah `UserModule`) untuk seluruh endpoint publik pengiriman di bawah ini. Adapun `ShippingGatewayClient` (integrasi HTTP ke RajaOngkir `https://api.rajaongkir.com/starter`) **hanya** digunakan oleh legacy `OrderService.createOrderFromCart()`.

> [!WARNING] Bentrok `city_id: "154"` antara `OrderModule` vs `UserModule`
> Pada `GET /api/v1/shipping/provinces/1/cities`, `city_id: "154"` berarti **Jakarta Pusat**. Sebaliknya, pada endpoint master wilayah `user-module` (`GET /api/v1/regions/regencies/31`), `shippingGatewayCityId: "154"` adalah **Kota Jakarta Utara** (`code: "3172"`), sedangkan **Kota Jakarta Pusat** (`code: "3171"`) memakai `shippingGatewayCityId: "152"`. Pastikan frontend menggunakan sumber ID kota yang konsisten saat membandingkan `origin` dan `destination`.

### 2.1 `GET /api/v1/shipping/provinces`

Mengembalikan daftar provinsi yang didukung oleh `InternalShippingService` (7 provinsi: DKI Jakarta, Jawa Barat, Jawa Tengah, DI Yogyakarta, Jawa Timur, Banten, Bali).

- **Auth**: Publik.
- **Response `200 OK`**:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": [
    { "province_id": "1", "province": "DKI Jakarta" },
    { "province_id": "2", "province": "Jawa Barat" },
    { "province_id": "3", "province": "Jawa Tengah" },
    { "province_id": "4", "province": "DI Yogyakarta" },
    { "province_id": "5", "province": "Jawa Timur" },
    { "province_id": "6", "province": "Banten" },
    { "province_id": "7", "province": "Bali" }
  ],
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T07:17:00.000Z",
    "path": "/api/v1/shipping/provinces",
    "requestId": "req-ship-1",
    "durationMs": 2
  }
}
```

### 2.2 `GET /api/v1/shipping/provinces/:provinceId/cities`

Mengembalikan daftar kota dalam satu provinsi dari `InternalShippingService` (total 10 kota mock: `153` Jakarta Selatan, `154` Jakarta Pusat, `114` Bandung, `78` Bogor, `399` Semarang, `501` Yogyakarta, `444` Surabaya, `278` Malang, `456` Tangerang, `115` Denpasar).

- **Auth**: Publik.
- **Contoh cURL**:

```bash
curl http://localhost:8010/api/v1/shipping/provinces/4/cities
```

- **Response `200 OK`**:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": [
    {
      "city_id": "501",
      "province_id": "4",
      "type": "Kota",
      "city_name": "Yogyakarta",
      "postal_code": "55111"
    }
  ],
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T07:17:10.000Z",
    "path": "/api/v1/shipping/provinces/4/cities",
    "requestId": "req-ship-2",
    "durationMs": 1
  }
}
```

### 2.3 `GET /api/v1/shipping/cost`

Menghitung tarif pengiriman untuk satu rute dan satu kurir.

#### Query Parameters

| Parameter | Tipe | Wajib | Keterangan |
| --- | --- | --- | --- |
| `origin` | `string` | Ya | ID kota asal (misal `"501"`) — **tidak** divalidasi terhadap daftar 10 kota mock; dibandingkan murni dengan string equality |
| `destination` | `string` | Ya | ID kota tujuan (misal `"153"`) — **tidak** divalidasi terhadap daftar 10 kota mock; jika `origin !== destination` langsung tambah `+Rp 10.000` |
| `weight` | `string` (di-`parseInt`) | Ya | Berat paket dalam gram (misal `"1500"`; `0` atau `NaN` melempar `400 Bad Request`) |
| `courier` | `string` | Ya | Kode kurir: `jne`, `standard`, `pos`, `tiki`, atau kode lain (fallback layanan standar) |

Formula kalkulasi aktual pada `InternalShippingService.getShippingCost()` (lihat contoh hitung lengkap di [20-business-flows/shipping-calculator-and-legacy-orders.md](../20-business-flows/shipping-calculator-and-legacy-orders.md)):

- `weightInKg = Math.ceil(weight / 1000) || 1`
- `baseCost = 10000 + weightInKg * 5000 + (origin !== destination ? 10000 : 0)` (tanpa lookup daftar 10 kota mock / zona / jarak — murni perbandingan string ketat `origin !== destination`)
- `jne` / `standard`: `REG` (`baseCost`, ETD `2-3`) & `YES` (`baseCost + 10000`, ETD `1-1`).
- `pos`: `Pos Reguler` (`baseCost - 2000`, ETD `3-4`).
- `tiki`: `ECO` (`baseCost - 3000`, ETD `4-5`) & `REG` (`baseCost`, ETD `2-3`).
- Kurir lainnya: `REG` (`baseCost`, ETD `2-4`).

#### Contoh cURL & Response `200 OK`

```bash
curl "http://localhost:8010/api/v1/shipping/cost?origin=501&destination=153&weight=1500&courier=jne"
```

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": [
    {
      "courier": "jne",
      "description": "Layanan Reguler",
      "services": [
        { "service": "REG", "cost": 30000, "etd": "2-3", "note": "" }
      ]
    },
    {
      "courier": "jne",
      "description": "Yakin Esok Sampai",
      "services": [
        { "service": "YES", "cost": 40000, "etd": "1-1", "note": "" }
      ]
    }
  ],
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T07:17:20.000Z",
    "path": "/api/v1/shipping/cost?origin=501&destination=153&weight=1500&courier=jne",
    "requestId": "req-ship-3",
    "durationMs": 2
  }
}
```

- **Error `400 Bad Request`**: Jika salah satu dari `origin`, `destination`, `weight`, atau `courier` kosong (`Origin, destination, weight, and courier are required`).

### 2.4 `POST /api/v1/shipping/options`

Mengambil seluruh opsi pengiriman multi-toko sekaligus (otomatis mengecek 3 kurir hardcoded: `['jne', 'pos', 'tiki']`) untuk halaman multi-vendor checkout. Jika `originCityId` tidak dikirim, controller memanggil `VENDOR_CONTRACT.getShopDetails(shop.shopId)` untuk membaca `shippingGatewayCityId` (fallback `"501"` / Yogyakarta).

> [!NOTE] Perilaku `shops[].weight = 0`
> Jika klien mengirim `weight: 0`, `InternalShippingService.getShippingCost()` melempar `400 BadRequestException` untuk tiap kurir, namun error tersebut ditelan diam-diam oleh blok `try/catch` di `ShippingController` (`shipping.controller.ts:84-86`). Akibatnya endpoint tetap mengembalikan `201 Created` dengan `options: []`, sementara field `totalWeight` tetap ditampilkan sebagai `1000` (`shop.weight || 1000`). Selalu kirim `weight >= 1` gram (minimal 300g per item).

#### Request Body (`GetShippingOptionsDto`)

| Field | Tipe | Wajib | Validasi | Keterangan |
| --- | --- | --- | --- | --- |
| `destinationCityId` | `string` | Ya | `@IsString()` | ID kota tujuan pengiriman |
| `shops` | `ShopShippingRequest[]` | Ya | `@IsArray()`, `@ValidateNested({ each: true })` | Daftar toko beserta total berat barang |
| `shops[].shopId` | `string` | Ya | `@IsString()` | ID toko |
| `shops[].originCityId` | `string` | Opsional | `@IsOptional()`, `@IsString()` | Override kota asal; jika kosong di-resolve via `VENDOR_CONTRACT` |
| `shops[].weight` | `number` | Ya | `@IsNumber()` | Total berat barang dari toko ini dalam gram |

#### Contoh cURL & Response `201 Created`

```bash
curl -X POST http://localhost:8010/api/v1/shipping/options \
  -H "Content-Type: application/json" \
  -d '{
    "destinationCityId": "153",
    "shops": [
      { "shopId": "shop_gadgeton_01", "weight": 1200 }
    ]
  }'
```

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Success",
  "data": [
    {
      "shopId": "shop_gadgeton_01",
      "totalWeight": 1200,
      "options": [
        {
          "courier": "jne",
          "description": "Layanan Reguler",
          "services": [{ "service": "REG", "cost": 30000, "etd": "2-3", "note": "" }]
        },
        {
          "courier": "jne",
          "description": "Yakin Esok Sampai",
          "services": [{ "service": "YES", "cost": 40000, "etd": "1-1", "note": "" }]
        },
        {
          "courier": "pos",
          "description": "Pos Reguler",
          "services": [{ "service": "Pos Reguler", "cost": 28000, "etd": "3-4", "note": "" }]
        },
        {
          "courier": "tiki",
          "description": "Economy Service",
          "services": [{ "service": "ECO", "cost": 27000, "etd": "4-5", "note": "" }]
        },
        {
          "courier": "tiki",
          "description": "Regular Service",
          "services": [{ "service": "REG", "cost": 30000, "etd": "2-3", "note": "" }]
        }
      ]
    }
  ],
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T07:18:00.000Z",
    "path": "/api/v1/shipping/options",
    "requestId": "req-ship-4",
    "durationMs": 11
  }
}
```

### 2.5 Endpoint Legacy `ShippingDetails` (Untuk Tabel `orders` Lama)

Ketiga endpoint berikut terhubung ke model Prisma legacy `Order` dan `ShippingDetails` (bukan `ParentOrder` / `SubOrder`).

> [!WARNING] Implementation Note
> **Celah Keamanan (IDOR & Missing Role Check)**: Ketiga endpoint legacy `GET /api/v1/shipping/:orderId`, `POST /api/v1/shipping`, dan `PATCH /api/v1/shipping/:orderId/status` di `src/modules/order/controller/shipping.controller.ts:98-124` **hanya** memasang `JwtAuthGuard` tanpa `PermissionsGuard` dan **tidak** memverifikasi kepemilikan `orderId` terhadap `req.user.id` maupun role admin/vendor. Siapa pun dengan JWT valid secara teknis dapat membaca, membuat, atau mengubah status `ShippingDetails` milik order legacy lain. Jangan gunakan endpoint ini untuk alur multi-vendor baru; gunakan `PUT /api/v1/orders/suborder/:id/status` pada [vendor-orders-and-dashboard.md](./vendor-orders-and-dashboard.md).

#### `GET /api/v1/shipping/:orderId`

- **Auth**: `JwtAuthGuard`.
- **Perilaku**: Mencari baris `shipping_details` berdasarkan `orderId`. Melempar `404 Not Found` (`"Shipping details not found"`) jika tidak ada.

#### `POST /api/v1/shipping`

- **Auth**: `JwtAuthGuard`.
- **Request Body (`CreateShippingDetailsDto`)**:

| Field | Tipe | Wajib | Validasi |
| --- | --- | --- | --- |
| `orderId` | `string` | Ya | `@IsString()` (harus ada di tabel legacy `orders`) |
| `courierName` | `string` | Ya | `@IsString()` |
| `trackingNumber` | `string` | Opsional | `@IsOptional()`, `@IsString()` |
| `estimatedDelivery` | `string` | Opsional | `@IsOptional()`, `@IsString()` |

- **Perilaku**: Melakukan upsert manual: jika `shippingDetails` untuk `orderId` sudah ada maka diperbarui, jika belum maka dibuat baru. Melempar `404 Not Found` (`"Order not found"`) bila `orderId` tidak ada di tabel legacy `orders`.

#### `PATCH /api/v1/shipping/:orderId/status`

- **Auth**: `JwtAuthGuard`.
- **Request Body (`UpdateShippingStatusDto`)**:

| Field | Tipe | Wajib | Validasi | Keterangan |
| --- | --- | --- | --- | --- |
| `status` | `string` | Ya | `@IsString()` | Nilai enum `ShippingStatus`: `PENDING`, `IN_TRANSIT`, `OUT_FOR_DELIVERY`, `DELIVERED`, `FAILED` (tidak divalidasi `@IsEnum` di DTO; Prisma akan melempar error jika nilai invalid) |

- **Perilaku**: Memperbarui kolom `status` pada `shipping_details`. Melempar `404 Not Found` (`"Shipping details not found"`) jika data belum ada.
