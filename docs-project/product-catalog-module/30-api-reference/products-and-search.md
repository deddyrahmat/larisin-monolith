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

Dokumen ini merinci seluruh **11 endpoint** pada `ProductCatalogController` (`/api/v1/products`) dan **3 endpoint** pada `AdminProductsController` (`/api/v1/admin/products`). Semua endpoint mengembalikan respons terbungkus `ResponseInterceptor` kecuali disebutkan lain.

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
| `weight` | `number` | Tidak | `@IsOptional() @Type(() => Number) @IsInt() @Min(0)` | Berat dalam gram (`weight ?? 300`, sehingga `weight: 0` dipertahankan) |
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
| `weight`, `length`, `width`, `height` | `number` | Diperbarui langsung (termasuk `0`) |
| `isActive`, `status` | `boolean` / `string` | `isActive` didahulukan; jika `undefined` dan `status` diisi, `status.toUpperCase() === 'ACTIVE'` |
| `variantTypes` | `Array<{ name: string; options: string[] }>` | Mengganti seluruh JSON `variantTypes` |
| `images` | `string[]` | **Replace-all**: `deleteMany: {}` lalu `create` ulang seluruh `ProductImage` (divalidasi `@IsSafeStorageUrl({ each: true })`) |
| `variants` | `VariantDto[]` | **Diff/Upsert Non-Destruktif (`P1-5`)**: Dihitung via `computeVariantUpdatePlan()` sehingga `ProductVariant.id` (CUID) yang sudah ada tetap dipertahankan (aman terhadap referensi keranjang/order) |
| `shopId` | `string` | Hanya dipakai untuk verifikasi `vendorId` di controller (`resolveVerifiedMutationShopId`), tidak mengubah kolom `product.shopId` |
| `categoryId` | `string` | **Divalidasi & disimpan (`P1-5`)**: Memverifikasi keberadaan kategori di tabel `categories` (`404 CATEGORY_NOT_FOUND` jika tidak ada) lalu memperbarui kolom `categoryId` |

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
- **Resolusi `vendorId` (`P0-4`)**: Diverifikasi ketat oleh `resolveVerifiedMutationShopId(actor, createProductDto.shopId || headers['x-shop-id'], 'product:create')` terhadap klaim JWT `actor.tenantPermissions` (tanpa fallback `x-tenant-id`, `query.shopId`, maupun `actor.userId`).
- **Validasi Bisnis**:
  1. `createProductDto.shopId === vendorId` (jika tidak → `403 FORBIDDEN`).
  2. `VENDOR_CONTRACT.getShopById(vendorId)` harus ada (`404 SHOP_NOT_FOUND`) dan berstatus `ACTIVE_VERIFIED` atau `ACTIVE_BASIC` (`400 BAD_REQUEST`).
  3. `categoryId` harus ada (`404 CATEGORY_NOT_FOUND`).
  4. `finalPrice >= 1000` dan `finalStock >= 0` (`400 BAD_REQUEST`).
  5. Jika `discountPercent > 0`, mewajibkan izin eksplisit `promotion:manage` (atau `shop:manage`) pada toko terkait (`403 INSUFFICIENT_PERMISSION`).
  6. Deskripsi HTML disanitasi via `sanitizeProductDescriptionHtml()` (allowlist tokenizer) sebelum disimpan; duplikasi `slug` (Prisma `P2002`) diubah menjadi `409 CONFLICT` (`ConflictAppException`).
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

> [!NOTE] Perilaku Aktif (`P2-6` & Nullish Coalescing)
> - **Presisi `weight ?? 300`**: Nilai `weight: 0` (misal produk digital/voucher) kini dipertahankan sebagai `0` gram; default `300` gram hanya dipakai bila `weight` tidak dikirim (`null`/`undefined`).
> - **Duplicate Slug (`P2-6 FIXED`)**: Prisma error `P2002` pada `slug` kini ditangkap dan dikembalikan sebagai **HTTP `409 Conflict`** (`ErrorCode.CONFLICT`) dengan detail `{ slug }`.

---

### `GET /api/v1/products`

Mengambil daftar produk dengan paginasi, filter multi-kriteria, sorting, in-memory cache (`30s` publik, `15s` vendor), dan aturan **Vendor Sovereignty**.

- **Auth**: `OptionalJwtAuthGuard`
- **Aturan Vendor Sovereignty (`SYNC-01` & `HARDEN-BE-03`)**:
  - `ProductCatalogController.buildPublicReadUserContext()` hanya membaca klaim JWT terverifikasi (`tenant_permissions`, `shopId`, `role`) dan **tidak pernah** membaca header `X-Shop-Id` atau `X-Tenant-Id`.
  - `isAuthorizedShopCatalogReader()` (`domain/catalog-query.policy.ts`) mengecek izin katalog (`CATALOG_READ_PERMISSIONS`: `product:read`, `product:create`, `product:update`, `product:delete`, `product:manage`, `promotion:manage`, `shop:manage`, `*`) di dalam `tenant_permissions[shopId]` apabila peta `tenant_permissions` terisi; fallback legacy `userContext.shopId === filters.shopId` hanya aktif ketika `tenant_permissions` kosong/tidak ada.
  - Jika `isOwnerVendor === true`: mendukung filter `isActive` / `status` (`ACTIVE`, `INACTIVE`, `ALL`) dan menyertakan `meta.statusCounts = { all, active, inactive, promo }`.
  - Jika `isOwnerVendor === false` (termasuk guest, customer, staf tanpa izin katalog, atau **Platform Admin**): selalu dipaksa `where.isActive = true`.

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

> [!NOTE] Status Hardening Aktif (`SYNC-01`..`SYNC-06` & Wave 2 `HARDEN-BE-01`..`04`)
> 1. **Anti-Spoofing `X-Shop-Id` (`P0-3 FIXED`)**: Seluruh 5 endpoint baca katalog hanya memakai klaim JWT terverifikasi melalui `buildPublicReadUserContext()`, dan `isAuthorizedShopCatalogReader()` menegakkan least-privilege RBAC.
> 2. **Cache Key Anti-Collision & Bounded LRU (`SYNC-02` + `HARDEN-BE-03 FIXED`)**: `buildCatalogCacheKey()` menyerialisasi seluruh 13 field filter (termasuk `minRating`, `slug`, `minPrice`, `maxPrice`, `inStock`, `hasDiscount`, `productType`, dan kanonikalisasi alias `sortBy`/`sortOrder`) memakai `JSON.stringify([...])` di atas `LruTtlCache` maks 200 entri.
> 3. **Prioritas Urutan 4 Tingkat (`SYNC-04 FIXED`)**: Urutan `orderBy` ditentukan secara deterministik: `sortBy + sortOrder` → `sort` (12 nilai `SortOption`) → urutan alami `productType` → default `createdAt: 'desc'`. Koleksi `productType` tidak lagi menimpa pilihan `sort` eksplisit dari pengguna.

---

### `GET /api/v1/products/search`

Pencarian cepat (autocomplete / instant search) untuk produk aktif.

- **Auth**: Publik (tanpa guard)
- **Query Parameters**:
  - `q` (`string`, **wajib**): Dibatasi maksimal `100` karakter (`MAX_CATALOG_SEARCH_LENGTH`); jika kosong atau melebihi batas → `400 VALIDATION_ERROR`.
  - `limit` (`string`, opsional, default `'10'`): Diamankan melalui `parseSafePositiveInt(limit, 10, 50)` (nilai tidak valid / negatif / `NaN` jatuh aman ke default `10`, maksimum `50`).

```bash
curl -X GET "http://localhost:8010/api/v1/products/search?q=headphone&limit=8"
```

**Response (`200 OK`):** `data` berisi array `MappedProduct[]` (tanpa metadata paginasi), terurut deterministik (`[{ totalSold: 'desc' }, { ratingScore: 'desc' }, { createdAt: 'desc' }]`), dengan query hemat bandwidth (`images: { take: 1, orderBy: { createdAt: 'asc' } }`, `category` ringkas, dan tanpa over-fetch `variants` — `toPublicProduct()` tetap mengembalikan `variants: []`).

> [!NOTE] Implementation Note
> Guard `parseSafePositiveInt()` dan optimasi proyeksi autocomplete (`HARDEN-BE-04`) sudah aktif, sehingga parameter `?limit=abc` atau negatif tidak pernah memicu HTTP `500`. Namun, query pencarian saat ini tetap menggunakan Prisma `contains` (`ILIKE`) dan **belum memanfaatkan** kolom `search_vector` (`tsvector`) di PostgreSQL (lihat [ADR-0003](../90-decisions/ADR-0003-ilike-search-and-tsvector-schema-placeholder.md)).

---

### `GET /api/v1/products/by-slug/:slug` dan `GET /api/v1/products/slug/:slug`

Mengambil detail satu produk berdasarkan `slug`. Route `/products/slug/:slug` adalah alias identik dari `/products/by-slug/:slug`.

- **Auth**: `OptionalJwtAuthGuard`
- **Vendor Sovereignty**: Produk yang soft-deleted (`deletedAt != null`) selalu mengembalikan `404 PRODUCT_NOT_FOUND`. Produk `isActive: false` hanya dikembalikan kepada `isOwnerVendor`; selain itu mengembalikan `404 PRODUCT_NOT_FOUND` (`Product not found or has been archived`).

```bash
curl -X GET "http://localhost:8010/api/v1/products/by-slug/headphone-wireless-pro-x"
```

**Response (`200 OK`):** `data` berisi satu objek `MappedProduct` dengan `images` dan `variants` terurut deterministik secara menaik (`orderBy: { createdAt: 'asc' }`) untuk konsistensi galeri & pemetaan varian pada B2C Web maupun Mobile PDP.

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
- **Query Parameters**: `limit` (opsional, default `'8'`, maks `20` via `parseSafePositiveInt(limit, 8, 20)`).

```bash
curl -X GET "http://localhost:8010/api/v1/products/clxprod0001/related?limit=8"
```

> [!NOTE] Perilaku Aktif (`SYNC-01` & `SYNC-05 FIXED`)
> 1. Parameter `limit` diamankan oleh `parseSafePositiveInt(limit, 8, 20)` sehingga input `NaN`/negatif tidak pernah memicu HTTP `500`.
> 2. `getRelated()` memakai proyeksi ringan (`select: { categoryId, isActive, deletedAt }`) dan menolak produk sumber yang `isActive: false` atau *soft-deleted* dengan `404 PRODUCT_NOT_FOUND` (mencegah enumerasi produk draft).

---

### `PATCH /api/v1/products/:id/status`

Endpoint shortcut untuk mengubah status aktif/nonaktif produk dari daftar produk Seller Centre.

- **Auth & Permission**: `JwtAuthGuard`, `PermissionsGuard`, `@RequirePermissions({ action: 'product:update', isTenantSpecific: true })`
- **Request Body (`UpdateProductStatusDto`)**: `{ "isActive"?: boolean, "status"?: "ACTIVE" | "INACTIVE", "shopId"?: string }`

```bash
curl -X PATCH "http://localhost:8010/api/v1/products/clxprod0001/status" \
  -H "Authorization: Bearer <VENDOR_ACCESS_TOKEN>" \
  -H "X-Shop-Id: shop_cm123abc" \
  -H "Content-Type: application/json" \
  -d '{ "isActive": false }'
```

> [!NOTE] Perilaku Aktif (`P1-1 FIXED`)
> Endpoint ini kini memvalidasi payload melalui class DTO eksplisit `UpdateProductStatusDto` dan hanya meneruskan `{ isActive, status }` ke `productsService.update()`, sehingga field sensitif seperti `price`, `stock`, atau `discountPercent` selalu di-strip oleh `ValidationPipe({ whitelist: true })`.

---

### `PATCH /api/v1/products/:id`

Memperbarui data produk, kategori (`categoryId`), harga, stok, diskon, gambar (replace-all ber-`@IsSafeStorageUrl`), atau varian (diff/upsert non-destruktif yang mempertahankan `ProductVariant.id`).

- **Auth & Permission**: `JwtAuthGuard`, `PermissionsGuard`, `@RequirePermissions({ action: 'product:update', isTenantSpecific: true })`
- **Otorisasi Service**: Hanya pemilik toko sah (`product.shopId === vendorId` yang diverifikasi lewat `resolveVerifiedMutationShopId`). Moderasi oleh Platform Admin dilakukan terpisah melalui `AdminProductsController` (`PATCH /api/v1/admin/products/:id/status` & `DELETE /api/v1/admin/products/:id` — `P2-5 FIXED`). Perubahan `discountPercent` mewajibkan izin `promotion:manage`.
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

> [!NOTE] Perilaku Aktif (`P1-5 FIXED`)
> `ProductCatalogService.update()` kini memvalidasi dan menyimpan perubahan `categoryId` (`404 CATEGORY_NOT_FOUND` jika tidak ada) serta memperbarui varian secara non-destruktif via `computeVariantUpdatePlan()` agar CUID `ProductVariant.id` yang tidak dihapus tetap utuh.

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

- **Auth & Permission**: `JwtAuthGuard`, `PermissionsGuard`, `@RequirePermissions({ action: 'product:read_all', isGlobalOnly: true })`
- **Query Parameters**:
  - `page` (`string`, default `'1'`, `1..10000` via `parseSafePositiveInt`)
  - `limit` (`string`, default `'20'`, `1..100` via `parseSafePositiveInt`)
  - `search` (`string`, opsional, maks 100 karakter): Mencari `ILIKE` pada `product.name` atau `variants[].sku`.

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
  "data": [
    {
      "id": "clxprod0001",
      "name": "Headphone Wireless Pro X",
      "slug": "headphone-wireless-pro-x",
      "basePrice": 1250000,
      "finalPrice": 1000000,
      "discountPercent": 20,
      "discountPercentage": 20,
      "status": "ACTIVE",
      "isActive": true,
      "isFlashSale": true,
      "images": [],
      "variants": [],
      "category": { "id": "cat_audio_01", "name": "Audio", "slug": "audio" }
    }
  ],
  "error": null,
  "meta": {
    "total": 1,
    "page": 1,
    "limit": 20,
    "totalPages": 1,
    "timestamp": "2026-12-05T12:00:00.000Z",
    "path": "/api/v1/admin/products/discounts?page=1&limit=20&search=headphone",
    "requestId": "req-disc-01",
    "durationMs": 17
  }
}
```

> [!NOTE] Status Pembaruan (2026-12-05 — `SYNC-06`)
> Endpoint `/api/v1/admin/products/discounts` kini telah distandardisasi penuh sesuai kontrak `ResponseInterceptor` & `MappedProduct`:
> 1. **Filter Soft-Delete & Relasi Kategori**: Menyertakan `deletedAt: null` dan `include: { images: { orderBy: { createdAt: 'asc' } }, variants: true, category: true }`.
> 2. **Standardized Envelope & Presenter**: Setiap item dipetakan via `toPublicProduct(item, { isFlashSale: true })` dan dikembalikan sebagai `{ data: MappedProduct[], meta: { total, page, limit, totalPages } }` sehingga kompatibel langsung dengan `extractList()` di `remote-admin`.
> 3. **Safe Pagination & Search Guard**: `page` (`1..10000`), `limit` (`1..100`, default `20`) diamankan oleh `parseSafePositiveInt()`, dan `search` dibatasi maks 100 karakter (`400 VALIDATION_ERROR`).

### `PATCH /api/v1/admin/products/:id/status` & `DELETE /api/v1/admin/products/:id` (`P2-5`)

Endpoint moderasi kepatuhan khusus Platform Admin untuk mengaktifkan/menonaktifkan produk (`PATCH /:id/status` dengan `UpdateProductStatusDto`) atau melakukan *takedown* (*soft-delete*, `DELETE /:id` dengan opsional `AdminModerateProductDto { reason }`) tanpa melanggar *Strict Portal Segregation*.

- **Auth & Permission**: `JwtAuthGuard`, `PermissionsGuard`, `@RequirePermissions({ action: 'product:manage_all', isGlobalOnly: true })`
- **Side Effects**: Menginvalidasi `catalogCache` dan mencatat jejak moderasi di audit log toko.

## Dokumen Terkait

- [API Reference Overview](./README.md)
- [Product Lifecycle & Audit Flow](../20-business-flows/product-lifecycle-and-audit.md)
- [Catalog Discovery, Search & Sovereignty](../20-business-flows/catalog-discovery-search-and-sovereignty.md)
- [Flash Sale & Discounts Flow](../20-business-flows/flash-sale-and-discounts.md)
- [Error Codes Reference](./error-codes.md)
