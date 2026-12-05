---
title: Products & Search API Reference
module: product-catalog-module
doc_type: reference
status: stable
owner: "@team-catalog"
last_reviewed: 2026-12-05
source_of_truth:
  - src/modules/product-catalog/controller/product-catalog.controller.ts
  - src/modules/product-catalog/controller/admin-product.controller.ts
  - src/modules/product-catalog/dto/product.dto.ts
  - src/modules/product-catalog/domain/html-sanitizer.policy.ts
  - src/modules/product-catalog/service/product-catalog.service.ts
  - src/modules/product-catalog/presenter/product.presenter.ts
---

# Products & Search API Reference

Dokumen ini merinci seluruh **11 endpoint** pada `ProductCatalogController` (`/api/v1/products`) dan **1 endpoint** pada `AdminProductsController` (`/api/v1/admin/products`). Semua endpoint mengembalikan respons terbungkus `ResponseInterceptor` kecuali disebutkan lain.

## Skema DTO dan Enum

### `VariantDto`

Digunakan sebagai elemen array `variants` pada `CreateProductDto` dan `UpdateProductDto`.

| Field | Tipe | Wajib | Validasi (`class-validator`) | Keterangan |
| --- | --- | --- | --- | --- |
| `name` | `string` | Tidak | `@IsOptional() @IsString()` | Label gabungan varian, mis. `"Hitam, 16GB / 512GB"` |
| `color` | `string` | Tidak | `@IsOptional() @IsString()` | Kompatibilitas warna pakaian |
| `size` | `string` | Tidak | `@IsOptional() @IsString()` | Kompatibilitas ukuran pakaian |
| `attributes` | `Record<string, any>` | Tidak | `@IsOptional()` | Atribut dinamis JSON, mis. `{ "RAM": "16GB", "Storage": "512GB" }` |
| `priceOffset` | `number` | Tidak | `@IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @IsWithinCatalogPriceCeiling({ allowNegative: true })` | Selisih harga dasar dengan batas `-MAX_CATALOG_PRICE..MAX_CATALOG_PRICE` (default plafon Rp 1 miliar; dibaca saat validasi) |
| `stock` | `number` | Ya | `@Type(() => Number) @IsInt() @Min(0)` | Stok per varian (integer ≥ 0) |
| `sku` | `string` | Tidak | `@IsOptional() @IsString()` | Kode SKU opsional |

### `CreateProductDto`

| Field | Tipe | Wajib | Validasi | Keterangan |
| --- | --- | --- | --- | --- |
| `name` | `string` | Ya | `@IsString() @MaxLength(255)` | Nama produk |
| `slug` | `string` | Ya | `@IsString() @MaxLength(255) @Matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)` | Slug URL unik (lowercase + hyphen) |
| `description` | `string` | Ya | `@IsString() @MaxLength(5000)` | Deskripsi produk |
| `price` | `number` | Kondisional | `@IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(1000) @IsWithinCatalogPriceCeiling()` | Wajib ≥ 1000 jika tidak diturunkan dari `variants`; plafon dinamis mengikuti `MAX_CATALOG_PRICE` |
| `stock` | `number` | Kondisional | `@IsOptional() @Type(() => Number) @IsInt() @Min(0)` | Jika kosong dan `variants` ada, dijumlahkan otomatis dari total `variants[].stock` |
| `discountPercent` | `number` | Tidak | `@IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(100)` | Persentase diskon (default `0`) |
| `categoryId` | `string` | Ya | `@IsString()` | ID kategori (harus ada di tabel `categories`) |
| `shopId` | `string` | Ya | `@IsString()` | ID toko pemilik; harus sama dengan resolved `vendorId` |
| `weight` | `number` | Tidak | `@IsOptional() @Type(() => Number) @IsInt() @Min(0)` | Berat dalam gram (`weight \|\| 300`) |
| `length` | `number` | Tidak | `@IsOptional() @Type(() => Number) @IsInt() @Min(0)` | Panjang dalam cm |
| `width` | `number` | Tidak | `@IsOptional() @Type(() => Number) @IsInt() @Min(0)` | Lebar dalam cm |
| `height` | `number` | Tidak | `@IsOptional() @Type(() => Number) @IsInt() @Min(0)` | Tinggi dalam cm |
| `variantTypes` | `Array<{ name: string; options: string[] }>` | Tidak | `@IsOptional()` + JSON string parser `@Transform` | Menerima array JSON atau string JSON ter-serialize |
| `variants` | `VariantDto[]` | Tidak | `@IsOptional() @IsArray() @ValidateNested({ each: true })` + JSON string parser | Daftar varian produk |
| `isActive` | `boolean` | Tidak | `@IsOptional() @IsBoolean()` + `@Transform` (`'true'`/`'false'`) | Prioritas lebih tinggi dari `status` |
| `status` | `string` | Tidak | `@IsOptional() @IsString()` | Alternatif string: `'ACTIVE'` → `isActive: true`, lainnya `false` (default `true` jika keduanya kosong) |
| `images` | `string[]` | Tidak | `@IsOptional() @IsArray() @IsString({ each: true })` + single-string wrap | Daftar URL gambar dari File Gateway |

### `UpdateProductDto`

Seluruh field bersifat `@IsOptional()`. Memiliki aturan validasi identik dengan `CreateProductDto`, kecuali `slug` tidak memiliki `@MaxLength(255)`.

| Field | Tipe | Catatan Perilaku di `ProductCatalogService.update()` |
| --- | --- | --- |
| `name`, `slug`, `description`, `price`, `stock`, `discountPercent` | Primitif | Diperbarui jika terdefinisi. Perubahan `discountPercent` mencatat kolom `promoUpdatedByUserId`, `promoUpdatedByName`, `promoUpdatedAt` |
| `weight`, `length`, `width`, `height` | `number` | Diperbarui langsung (termasuk `0` karena dikirim langsung ke Prisma tanpa `\|\| 300`) |
| `isActive`, `status` | `boolean` / `string` | `isActive` didahulukan; jika `undefined` dan `status` diisi, `status.toUpperCase() === 'ACTIVE'` |
| `variantTypes` | `Array<{ name: string; options: string[] }>` | Mengganti seluruh JSON `variantTypes` |
| `images` | `string[]` | **Replace-all**: `deleteMany: {}` lalu `create` ulang seluruh `ProductImage` |
| `variants` | `VariantDto[]` | **Replace-all**: `deleteMany: {}` lalu `create` ulang seluruh `ProductVariant` |
| `shopId` | `string` | Hanya dipakai untuk resolusi `vendorId` di controller, tidak mengubah kolom `product.shopId` |
| `categoryId` | `string` | **Divalidasi di DTO tetapi DIABAIKAN oleh service** (lihat Implementation Note di bawah) |

### `SortOption` Enum (12 Nilai)

| Nilai Enum | Order Prisma (`orderBy`) | Keterangan |
| --- | --- | --- |
| `latest` | `{ createdAt: 'desc' }` | Produk terbaru (default global bila `sort`, `sortBy`, dan `productType` kosong) |
| `oldest` | `{ createdAt: 'asc' }` | Produk paling lama |
| `price_asc` | `{ price: 'asc' }` | Harga termurah |
| `price_desc` | `{ price: 'desc' }` | Harga termahal |
| `name_asc` | `{ name: 'asc' }` | Nama A → Z |
| `name_desc` | `{ name: 'desc' }` | Nama Z → A |
| `stock_asc` | `{ stock: 'asc' }` | Stok terendah |
| `stock_desc` | `{ stock: 'desc' }` | Stok tertinggi |
| `popular` | `{ totalSold: 'desc' }` | Terlaris berdasarkan `totalSold` |
| `rating` | `{ ratingScore: 'desc' }` | Rating terbaik berdasarkan Bayesian `ratingScore` |
| `discount_desc` | `{ discountPercent: 'desc' }` | Diskon terbesar (mengaktifkan `isFlashSale: true` bila `discountPercent > 0`) |
| `discount_asc` | `{ discountPercent: 'asc' }` | Diskon terendah (digunakan di Seller Centre, Admin, & Storefront) |

### `FindProductsDto` (Query Parameters `GET /api/v1/products`)

| Query Param | Tipe | Default | Validasi | Keterangan |
| --- | --- | --- | --- | --- |
| `page` | `int` | `1` | `@IsInt() @Min(1) @Max(10000)` | Nomor halaman (string kosong aman → `1`; float/overflow → `400`) |
| `limit` | `int` | `20` | `@IsInt() @Min(1) @Max(100)` | Jumlah item per halaman (string kosong aman → `20`) |
| `categoryId` | `string` | — | `@IsOptional() @IsString() @MaxLength(100)` | ID atau slug kategori (prioritas 1); otomatis expand 3 level (`L1 → L2 → L3`) |
| `category` | `string` | — | `@IsOptional() @IsString() @MaxLength(100)` | Alias kategori (prioritas 2) |
| `categorySlug` | `string` | — | `@IsOptional() @IsString() @MaxLength(100)` | Alias slug kategori (prioritas 3) |
| `shopId` | `string` | — | `@IsOptional() @IsString() @MaxLength(100)` | Filter etalase toko tertentu |
| `search` | `string` | — | `@IsOptional() @IsString() @MaxLength(100)` | Pencarian `ILIKE` (`contains`, `insensitive`) pada `name` dan `description` |
| `slug` | `string` | — | `@IsOptional() @IsString() @MaxLength(255)` | Filter kecocokan persis `slug` |
| `productType` | `string` | — | `@IsOptional() @IsIn(['_deals', '_featured_products', '_trending_products', '_new_arrivals'])` | Koleksi virtual; tidak menimpa `sort` eksplisit |
| `isActive` | `boolean` | — | `@IsBoolean()` (`'true'`/`'false'`, lainnya → `undefined`) | Hanya berlaku bagi **owner vendor**; publik & admin selalu dipaksa `isActive: true` |
| `status` | `string` | — | `@IsOptional() @IsIn(['ALL', 'ACTIVE', 'INACTIVE'])` | Normalisasi uppercase; hanya berlaku bagi **owner vendor** |
| `minPrice` | `number` | — | `@IsNumber() @Min(0) @IsWithinCatalogPriceCeiling()` | Harga minimal (`price >= minPrice`; string kosong → `undefined`; plafon mengikuti konfigurasi runtime) |
| `maxPrice` | `number` | — | `@IsNumber() @Min(0) @IsWithinCatalogPriceCeiling()` | Harga maksimal (`price <= maxPrice`; string kosong → `undefined`; plafon mengikuti konfigurasi runtime) |
| `sort` | `SortOption` | — | `@IsEnum(SortOption)` | Salah satu dari 12 nilai `SortOption` (termasuk `discount_asc`) |
| `sortBy` | `string` | — | `@IsOptional() @IsIn(ALLOWED_CATALOG_SORT_BY)` | Kolom sort fleksibel (`price`, `stock`, `name`, `createdAt`/`created`, `sold`/`totalSold`, `rating`/`ratingScore`, `discount`/`discountPercent`). Mengesampingkan `sort` bila diisi |
| `sortOrder` | `string` | `'asc'` | `@IsOptional() @IsIn(['asc', 'desc', 'ascend', 'descend'])` | Normalisasi lowercase; `'desc'`/`'descend'` → descending; lainnya ascending |
| `minRating` | `number` | — | `@IsNumber() @Min(1) @Max(5)` | Filter `rating >= minRating` (string kosong → `undefined`) |
| `hasDiscount` | `boolean` | — | `@IsBoolean()` (`'true'`/`'false'`, lainnya → `undefined`) | `true` → `discountPercent > 0`; `false` → `discountPercent <= 0` |
| `inStock` | `boolean` | — | `@IsBoolean()` (`'true'`/`'false'`, lainnya → `undefined`) | `true` → `stock > 0` |

---

## Endpoint `ProductCatalogController`

### `POST /api/v1/products`

Membuat produk baru beserta gambar dan varian untuk toko milik vendor.

- **Auth & Permission**: `JwtAuthGuard`, `PermissionsGuard`, `@RequirePermissions({ action: 'product:create', isTenantSpecific: true })`
- **Resolusi `vendorId`**: `actor.shopId || createProductDto.shopId || headers['x-shop-id'] || headers['x-tenant-id'] || query.shopId || actor.userId`
- **Validasi Bisnis**:
  1. `createProductDto.shopId === vendorId` (jika tidak → `403 FORBIDDEN`).
  2. `VENDOR_CONTRACT.getShopById(vendorId)` harus ada (`404 SHOP_NOT_FOUND`) dan berstatus `ACTIVE_VERIFIED` atau `ACTIVE_BASIC` (`400 BAD_REQUEST`).
  3. `categoryId` harus ada (`404 CATEGORY_NOT_FOUND`).
  4. `finalPrice >= 1000` dan `finalStock >= 0` (`400 BAD_REQUEST`).
- **Side Effects**: Memancarkan `product.created` `[Orphan — Belum Ada Listener]`, membersihkan `catalogCache`, dan mengirim event `ShopAuditPublisher` (`PRODUCT_CREATED`, serta `PROMO_DISCOUNT_SET` bila `discountPercent > 0`).

```bash
curl -X POST "http://localhost:8010/api/v1/products" \
  -H "Authorization: Bearer <VENDOR_ACCESS_TOKEN>" \
  -H "X-Shop-Id: shop_cm123abc" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "Headphone Wireless Pro X",
    "slug": "headphone-wireless-pro-x",
    "description": "Active Noise Cancelling dengan baterai 40 jam.",
    "price": 1250000,
    "stock": 25,
    "discountPercent": 15,
    "categoryId": "cat_audio_01",
    "shopId": "shop_cm123abc",
    "weight": 450,
    "images": ["https://cdn.larisin.local/products/prod_1/hero.webp"],
    "variantTypes": [{ "name": "Warna", "options": ["Hitam", "Silver"] }],
    "variants": [
      { "name": "Hitam", "color": "Hitam", "priceOffset": 0, "stock": 15, "sku": "HWPX-BLK" },
      { "name": "Silver", "color": "Silver", "priceOffset": 50000, "stock": 10, "sku": "HWPX-SLV" }
    ]
  }'
```

**Response (`201 Created`):**

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Success",
  "data": {
    "id": "clxprod0001",
    "name": "Headphone Wireless Pro X",
    "slug": "headphone-wireless-pro-x",
    "price": "1250000",
    "basePrice": 1250000,
    "finalPrice": 1062500,
    "discountPercent": 15,
    "discountPercentage": 15,
    "stock": 25,
    "totalSold": 0,
    "sold": 0,
    "status": "ACTIVE",
    "isActive": true,
    "shopId": "shop_cm123abc",
    "shopName": "Audio Nusantara Official",
    "imageUrl": "https://cdn.larisin.local/products/prod_1/hero.webp",
    "badges": [],
    "isFlashSale": true,
    "variants": [
      {
        "id": "clxvar0001",
        "name": "Hitam",
        "color": "Hitam",
        "priceOffset": "0",
        "stock": 15,
        "sku": "HWPX-BLK"
      }
    ]
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T12:00:00.000Z",
    "path": "/api/v1/products",
    "requestId": "req-create-01",
    "durationMs": 42
  }
}
```

> [!WARNING] Implementation Note
> - **Bug `weight || 300`**: Pada `src/modules/product-catalog/service/product-catalog.service.ts` baris 154, nilai `weight: 0` (misal produk digital/voucher yang lolos validasi `@Min(0)`) secara diam-diam diubah menjadi **`300` gram** karena operator logical OR (`||`) memperlakukan `0` sebagai falsy.
> - **Duplicate Slug**: Jika `slug` sudah dipakai produk lain, Prisma melempar error `P2002` yang tidak ditangkap service sehingga menghasilkan **HTTP `500 Internal Server Error`** alih-alih `409 Conflict`.

---

### `GET /api/v1/products`

Mengambil daftar produk dengan paginasi, filter multi-kriteria, sorting, in-memory cache (`30s` publik, `15s` vendor), dan aturan **Vendor Sovereignty**.

- **Auth**: `OptionalJwtAuthGuard`
- **Aturan Vendor Sovereignty**:
  - `isOwnerVendor` bernilai `true` hanya apabila `(userContext.shopId === filters.shopId)` **atau** `(filters.shopId in userContext.tenant_permissions)`.
  - Jika `isOwnerVendor === true`: mendukung filter `isActive` / `status` (`ACTIVE`, `INACTIVE`, `ALL`) dan menyertakan `meta.statusCounts = { all, active, inactive, promo }`.
  - Jika `isOwnerVendor === false` (termasuk guest, customer, atau **Platform Admin**): selalu dipaksa `where.isActive = true`.

```bash
curl -X GET "http://localhost:8010/api/v1/products?categorySlug=elektronik&minPrice=500000&sort=popular&page=1&limit=12"
```

**Response (`200 OK` — Storefront Publik):**

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": [
    {
      "id": "clxprod0001",
      "name": "Headphone Wireless Pro X",
      "slug": "headphone-wireless-pro-x",
      "basePrice": 1250000,
      "finalPrice": 1062500,
      "discountPercent": 15,
      "discountPercentage": 15,
      "stock": 25,
      "sold": 120,
      "status": "ACTIVE",
      "shopName": "Audio Nusantara Official",
      "imageUrl": "https://cdn.larisin.local/products/prod_1/hero.webp",
      "badges": ["Best Seller"],
      "isFlashSale": false
    }
  ],
  "error": null,
  "meta": {
    "total": 1,
    "page": 1,
    "limit": 12,
    "totalPages": 1,
    "timestamp": "2026-11-24T12:00:00.000Z",
    "path": "/api/v1/products?categorySlug=elektronik&minPrice=500000&sort=popular&page=1&limit=12",
    "requestId": "req-list-01",
    "durationMs": 9
  }
}
```

> [!WARNING] Implementation Note
> 1. **Spoofing `X-Shop-Id` / `X-Tenant-Id` pada Read Endpoint**: Pada `ProductCatalogController` (`findAll`, `findBySlug`, `findBySlugAlt`, `findById`, `findByIdLegacy`), `shopId` di-resolve sebagai `req.user?.shopId || (req.user && (req.headers?.['x-shop-id'] || req.headers?.['x-tenant-id']))`. Akibatnya, **pengguna terautentikasi mana pun** (bahkan akun Customer tanpa `req.user.shopId`) yang mengirim header `X-Shop-Id: <targetShopId>` bersama `?shopId=<targetShopId>` akan memicu `userShopId === filters.shopId` → `isOwnerVendor = true`, sehingga dapat membaca produk `INACTIVE` (draft/arsip) milik toko lain dan `meta.statusCounts` toko tersebut! Lihat mitigasi di [Security Controls](../40-security/security-controls.md).
> 2. **Cache Key Collision pada `catalogCache`**: Pada `product-catalog.service.ts` baris 290–292:
>    - Cache key publik (`cat:...`) **tidak menyertakan `minRating` dan `slug`**. Request `?minRating=5` dapat mengembalikan hasil cache dari request tanpa `minRating`.
>    - Cache key vendor (`vendor:...`) **tidak menyertakan `hasDiscount`, `productType`, `minPrice`, `maxPrice`, `inStock`, `minRating`, maupun `slug`**.
>    - Selain itu, `effectiveSortKey` memakai `filters.sort || ...`; karena `FindProductsDto.sort` memiliki default `SortOption.LATEST`, saat client mengirim `?sortBy=price&sortOrder=asc` (tanpa menghapus `sort`), `effectiveSortKey` tetap bernilai `'latest'`, menyebabkan tabrakan cache dengan sort default!
> 3. **Preset `productType` Mengesampingkan `sort` / `sortBy`**: Nilai `_deals`, `_new_arrivals`, `_featured_products`, dan `_trending_products` menimpa `orderBy` secara mutlak (baris 425–430).

---

### `GET /api/v1/products/search`

Pencarian cepat (autocomplete / instant search) untuk produk aktif.

- **Auth**: Publik (tanpa guard)
- **Query Parameters**:
  - `q` (`string`, **wajib**): Jika kosong → `400 BAD_REQUEST` (`Parameter q diperlukan`).
  - `limit` (`string`, opsional, default `'10'`): Dibatasi maksimal `50` via `Math.min(+limit, 50)`.

```bash
curl -X GET "http://localhost:8010/api/v1/products/search?q=headphone&limit=5"
```

**Response (`200 OK`):** `data` berisi array `MappedProduct[]` (tanpa metadata paginasi).

> [!WARNING] Implementation Note
> Parameter `limit` dikonversi langsung dengan `Math.min(+limit, 50)` tanpa validasi `Number.isFinite` atau batas bawah (`> 0`). Jika client mengirim `?limit=abc`, `+limit` menghasilkan `NaN` yang diteruskan ke Prisma `take: NaN` dan memicu **HTTP `500 Internal Server Error`**. Jika mengirim `?limit=-5`, Prisma juga melempar validation error (`500`). Selain itu, query saat ini menggunakan Prisma `contains` (`ILIKE`) dan **belum memanfaatkan** kolom `search_vector` (`tsvector`) di PostgreSQL.

---

### `GET /api/v1/products/by-slug/:slug` dan `GET /api/v1/products/slug/:slug`

Mengambil detail satu produk berdasarkan `slug`. Route `/products/slug/:slug` adalah alias identik dari `/products/by-slug/:slug`.

- **Auth**: `OptionalJwtAuthGuard`
- **Vendor Sovereignty**: Produk yang soft-deleted (`deletedAt != null`) selalu mengembalikan `404 PRODUCT_NOT_FOUND`. Produk `isActive: false` hanya dikembalikan kepada `isOwnerVendor`; selain itu mengembalikan `404 PRODUCT_NOT_FOUND` (`Product not found or has been archived`).

```bash
curl -X GET "http://localhost:8010/api/v1/products/by-slug/headphone-wireless-pro-x"
```

**Response (`200 OK`):** `data` berisi satu objek `MappedProduct`.

---

### `GET /api/v1/products/:id` dan `GET /api/v1/products/id/:id`

Mengambil detail satu produk berdasarkan `id` (CUID). Route `/products/id/:id` adalah legacy alias identik.

- **Auth**: `OptionalJwtAuthGuard`
- **Vendor Sovereignty**: Perilaku identik dengan `findBySlug`.

```bash
curl -X GET "http://localhost:8010/api/v1/products/clxprod0001"
```

> [!WARNING] Implementation Note
> `GET /api/v1/products/:id` melakukan lookup murni via `prisma.product.findUnique({ where: { id } })` dan **TIDAK memiliki slug fallback**. Jika storefront mengirim slug ke `/products/:id` alih-alih `/products/by-slug/:slug`, server langsung mengembalikan `404 PRODUCT_NOT_FOUND`.

---

### `GET /api/v1/products/:id/related`

Mengambil daftar produk aktif lain dalam kategori yang sama (`categoryId = product.categoryId`, `id != productId`, `isActive: true`, `deletedAt: null`).

- **Auth**: Publik (tanpa guard)
- **Query Parameters**: `limit` (opsional, default `'8'`, maks `20` via `Math.min(+limit, 20)`).

```bash
curl -X GET "http://localhost:8010/api/v1/products/clxprod0001/related?limit=8"
```

> [!WARNING] Implementation Note
> 1. Sama seperti `/products/search`, `Math.min(+limit, 20)` rentan terhadap `limit=abc` (`NaN`) atau nilai negatif → **HTTP `500`**.
> 2. `getRelated()` memanggil `this.findOne(productId, { internal: true })`, sehingga masih akan mengembalikan produk terkait meskipun produk sumber berstatus `isActive: false` (selama belum soft-deleted).

---

### `PATCH /api/v1/products/:id/status`

Endpoint shortcut untuk mengubah status aktif/nonaktif produk dari daftar produk Seller Centre.

- **Auth & Permission**: `JwtAuthGuard`, `PermissionsGuard`, `@RequirePermissions({ action: 'product:update', isTenantSpecific: true })`
- **Request Body**: `{ "isActive"?: boolean, "status"?: "ACTIVE" | "INACTIVE", "shopId"?: string }`

```bash
curl -X PATCH "http://localhost:8010/api/v1/products/clxprod0001/status" \
  -H "Authorization: Bearer <VENDOR_ACCESS_TOKEN>" \
  -H "X-Shop-Id: shop_cm123abc" \
  -H "Content-Type: application/json" \
  -d '{ "isActive": false }'
```

> [!WARNING] Implementation Note
> **ValidationPipe Bypass pada `PATCH /:id/status`**: Controller mendeklarasikan `@Body() body: { isActive?: boolean; status?: string; shopId?: string }` sebagai inline TypeScript type literal (bukan class DTO dengan decorator `class-validator`), lalu melakukan cast `body as UpdateProductDto` dan meneruskannya ke `productsService.update()`. Karena TypeScript menghapus interface/type literal saat runtime, `ValidationPipe({ whitelist: true })` **tidak memvalidasi maupun men-strip field tambahan**. Klien dapat menyisipkan field `price`, `stock`, `discountPercent`, dll. pada endpoint ini tanpa terkena validasi DTO (`@Min(1000)`, `@Max(100)`).

---

### `PATCH /api/v1/products/:id`

Memperbarui data produk, harga, stok, diskon, gambar (replace-all), atau varian (replace-all).

- **Auth & Permission**: `JwtAuthGuard`, `PermissionsGuard`, `@RequirePermissions({ action: 'product:update', isTenantSpecific: true })`
- **Otorisasi Service**: Hanya pemilik toko (`product.shopId === vendorId`) atau role platform admin (`['SUPER_ADMIN', 'ADMIN', 'Super Admin']` — catatan: pada level controller, `PermissionsGuard` memblokir Platform Admin/Staff pada route `isTenantSpecific: true`).
- **Side Effects**: Memancarkan `product.updated` `[Orphan — Belum Ada Listener]`, mengosongkan `catalogCache`, serta memancarkan `ShopAuditPublisher` (`PRODUCT_UPDATED` jika ada diff pada `name`/`price`/`stock`/`isActive`/`description`, dan `PROMO_DISCOUNT_UPDATED` / `PROMO_DISCOUNT_REMOVED` jika `discountPercent` berubah).

```bash
curl -X PATCH "http://localhost:8010/api/v1/products/clxprod0001" \
  -H "Authorization: Bearer <VENDOR_ACCESS_TOKEN>" \
  -H "X-Shop-Id: shop_cm123abc" \
  -H "Content-Type: application/json" \
  -d '{
    "price": 1190000,
    "discountPercent": 20,
    "stock": 30
  }'
```

> [!WARNING] Implementation Note
> **`update()` Mengabaikan `categoryId`**: Meskipun `UpdateProductDto` menerima field `categoryId?: string` (`src/modules/product-catalog/dto/product.dto.ts` baris 154), `ProductCatalogService.update()` (`product-catalog.service.ts` baris 698–748) **tidak menyertakan `categoryId`** di dalam objek `data` Prisma `product.update()`. Mengubah kategori produk lewat `PATCH /api/v1/products/:id` akan sukses `200 OK` tetapi kolom `categoryId` di database **tidak pernah berubah**.

---

### `DELETE /api/v1/products/:id`

Melakukan **soft delete** produk (`isActive: false`, `deletedAt: new Date()`, `deletedByUserId: actor?.userId`).

- **Auth & Permission**: `JwtAuthGuard`, `PermissionsGuard`, `@RequirePermissions({ action: 'product:delete', isTenantSpecific: true })`
- **Side Effects**: Memancarkan `product.deleted` `[Orphan — Belum Ada Listener]`, mengosongkan `catalogCache`, dan memancarkan `ShopAuditPublisher` (`PRODUCT_DELETED`).

```bash
curl -X DELETE "http://localhost:8010/api/v1/products/clxprod0001" \
  -H "Authorization: Bearer <VENDOR_ACCESS_TOKEN>" \
  -H "X-Shop-Id: shop_cm123abc"
```

**Response (`200 OK`):**

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": {
    "message": "Product deleted successfully"
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T12:00:00.000Z",
    "path": "/api/v1/products/clxprod0001",
    "requestId": "req-del-01",
    "durationMs": 19
  }
}
```

---

## Endpoint `AdminProductsController`

### `GET /api/v1/admin/products/discounts`

Mengambil daftar seluruh produk aktif yang sedang memiliki diskon (`discountPercent > 0`), diurutkan dari diskon terbesar, untuk dasbor pemantauan promo Admin Platform.

- **Auth & Permission**: `JwtAuthGuard`, `PermissionsGuard`, `@RequirePermissions({ action: 'product:read_all' })`
- **Query Parameters**:
  - `page` (`string`, default `'1'`)
  - `limit` (`string`, default `'20'`)
  - `search` (`string`, opsional): Mencari `ILIKE` pada `product.name` atau `variants[].sku`.

```bash
curl -X GET "http://localhost:8010/api/v1/admin/products/discounts?page=1&limit=20&search=headphone" \
  -H "Authorization: Bearer <ADMIN_ACCESS_TOKEN>"
```

**Response (`200 OK`):**

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": {
    "items": [
      {
        "id": "clxprod0001",
        "name": "Headphone Wireless Pro X",
        "price": "1250000",
        "discountPercent": 20,
        "isActive": true,
        "deletedAt": null,
        "images": [],
        "variants": []
      }
    ],
    "total": 1,
    "page": 1,
    "limit": 20,
    "totalPages": 1
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T12:00:00.000Z",
    "path": "/api/v1/admin/products/discounts?page=1&limit=20&search=headphone",
    "requestId": "req-disc-01",
    "durationMs": 17
  }
}
```

> [!NOTE] Status Pembaruan (2026-12-05 — `SYNC-06`)
> Endpoint `/api/v1/admin/products/discounts` kini telah distandardisasi penuh sesuai kontrak `ResponseInterceptor` & `MappedProduct`:
> 1. **Filter Soft-Delete & Relasi Kategori**: Menyertakan `deletedAt: null` dan `include: { images: true, variants: true, category: true }`.
> 2. **Standardized Envelope & Presenter**: Setiap item dipetakan via `toPublicProduct(item, { isFlashSale: true })` dan dikembalikan sebagai `{ data: MappedProduct[], meta: { total, page, limit, totalPages } }` sehingga kompatibel langsung dengan `extractList()` di `remote-admin`.
> 3. **Safe Pagination & Search Guard**: `page` (`1..10000`), `limit` (`1..100`, default `20`) diamankan oleh `parseSafePositiveInt()`, dan `search` dibatasi maks 100 karakter (`400 VALIDATION_ERROR`).

## Dokumen Terkait

- [API Reference Overview](./README.md)
- [Product Lifecycle & Audit Flow](../20-business-flows/product-lifecycle-and-audit.md)
- [Catalog Discovery, Search & Sovereignty](../20-business-flows/catalog-discovery-search-and-sovereignty.md)
- [Flash Sale & Discounts Flow](../20-business-flows/flash-sale-and-discounts.md)
- [Error Codes Reference](./error-codes.md)
