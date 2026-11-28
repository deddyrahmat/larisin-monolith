---
title: Kebijakan Diskon, Mobile-Only Flash Sale & Pemantauan Promo Admin
module: product-catalog-module
doc_type: explanation
status: stable
owner: "@team-catalog"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/product-catalog/controller/admin-product.controller.ts
  - src/modules/product-catalog/controller/product-catalog.controller.ts
  - src/modules/product-catalog/service/product-catalog.service.ts
  - src/modules/product-catalog/presenter/product.presenter.ts
  - src/modules/product-catalog/dto/product.dto.ts
  - src/modules/order/service/parent-order.service.ts
  - src/prisma/product-catalog/schema.prisma
---

# Kebijakan Diskon, Mobile-Only Flash Sale & Pemantauan Promo Admin

## 1. Ringkasan, Aktor & Prasyarat

Alur ini menjelaskan mekanisme penetapan harga diskon produk, **Mobile-Only Flash Sale Channel Exclusivity** (pemisahan saluran *merchandising* antara Aplikasi Mobile React Native dan Storefront Web B2C), logika dinamis bendera `isFlashSale` pada `ProductPresenter` vs `ProductCatalogService`, perhitungan harga `Decimal` anti-manipulasi saat *checkout*, serta endpoint pemantauan diskon lintas toko untuk Platform Admin (`GET /api/v1/admin/products/discounts`).

- **Tujuan Bisnis**: Mendorong retensi dan konversi aplikasi mobile melalui etalase Flash Sale eksklusif kanal mobile tanpa memerlukan skema *campaign* terpisah di fase awal, sementara Storefront Web tetap menampilkan halaman `/promo`, *Featured Products*, dan *Trending Products* serta tim Platform Admin dapat memantau seluruh produk berdiskon secara terpusat.
- **Aktor Terlibat**:
  - **Vendor Owner / Staff**: Mengatur persentase diskon produk (`discountPercent`) lewat `POST /api/v1/products` atau `PATCH /api/v1/products/:id`.
  - **Pengguna Aplikasi Mobile (React Native)**: Mengonsumsi etalase Flash Sale (`productType=_deals` / `sort=discount_desc`) yang eksklusif di kanal mobile.
  - **Pengguna Web B2C (Next.js)**: Mengakses halaman `/promo`, `_featured_products`, dan `_trending_products` tanpa seksi countdown Flash Sale khusus mobile.
  - **Platform Admin (`product:read_all`)**: Memantau daftar seluruh produk aktif yang sedang berdiskon di semua toko melalui `GET /api/v1/admin/products/discounts`.
- **Prasyarat**:
  - Produk memiliki `price >= 1000` (tipe `Decimal` di PostgreSQL) dan `discountPercent` antara `0` hingga `100` (tipe `Int`).
  - Untuk endpoint admin `/api/v1/admin/products/discounts`, aktor wajib memiliki JWT valid dan izin `product:read_all` (atau domain super-permission `product:manage` / `product:manage_all` / `SUPER_ADMIN`).

---

## 2. Diagram Alur (Sequence Diagram)

Diagram berikut memperlihatkan alur penetapan diskon oleh vendor, perbedaan konsumsi antara Mobile App vs Web B2C, validasi harga saat *checkout*, dan pemantauan oleh Platform Admin.

```mermaid
sequenceDiagram
    autonumber
    actor Vendor as "Vendor Seller Center"
    actor Mobile as "Mobile App (RN)"
    actor Web as "B2C Web Storefront"
    actor Admin as "Platform Admin"
    participant API as "ProductCatalog / AdminProducts Controller"
    participant Svc as "ProductCatalogService"
    participant Pres as "ProductPresenter (toPublicProduct)"
    participant Order as "ParentOrderService (OrderModule)"
    participant DB as "PostgreSQL (larisin_products)"

    rect rgb(235, 245, 255)
        note over Vendor,DB: "Fase 1: Penetapan Diskon Produk oleh Vendor"
        Vendor->>API: "PATCH /api/v1/products/:id { discountPercent: 25 }"
        API->>Svc: "update(id, dto, vendorId, role, actor)"
        Svc->>DB: "Update discountPercent + promoUpdatedByUserId/Name/At"
        Svc->>Svc: "invalidateCatalogCache() + ShopAuditPublisher(PROMO_DISCOUNT_UPDATED)"
        Svc->>Pres: "toPublicProduct(updated)"
        Pres-->>Vendor: "200 OK { basePrice, finalPrice, discountPercent: 25, badges: ['Sale'] }"
    end

    rect rgb(245, 250, 235)
        note over Mobile,DB: "Fase 2: Konsumsi Kanal (Mobile Flash Sale vs Web Promo)"
        Mobile->>API: "GET /api/v1/products?productType=_deals&limit=20"
        API->>Svc: "findAll({ productType: '_deals' })"
        Svc->>DB: "WHERE isActive=true AND deletedAt IS NULL AND discountPercent > 0 ORDER BY discountPercent DESC"
        Svc->>Pres: "toPublicProduct(item, { isFlashSale: true })"
        Pres-->>Mobile: "200 OK (isFlashSale: true, finalPrice terhitung)"

        Web->>API: "GET /api/v1/products?productType=_featured_products"
        API->>Svc: "findAll({ productType: '_featured_products' })"
        Svc->>Pres: "toPublicProduct(item, { isFlashSale: false })"
        Pres-->>Web: "200 OK (isFlashSale: false meski discountPercent > 0)"
    end

    rect rgb(255, 245, 235)
        note over Order,DB: "Fase 3: Verifikasi Harga Diskon Saat Checkout (Zero-Trust)"
        Order->>DB: "PRODUCT_CONTRACT.getProductsBatch(productIds)"
        DB-->>Order: "Raw Product { price: Decimal, discountPercent }"
        Order->>Order: "realPrice = Decimal(price) * (100 - discountPercent) / 100"
        Order->>Order: "Override item.price bila selisih > Rp 1 (Anti-Price-Tampering)"
    end

    rect rgb(245, 240, 255)
        note over Admin,DB: "Fase 4: Pemantauan Diskon Lintas Toko oleh Admin"
        Admin->>API: "GET /api/v1/admin/products/discounts?page=1&limit=20&search=SKU"
        API->>API: "JwtAuthGuard -> PermissionsGuard (product:read_all)"
        API->>Svc: "getDiscountedProducts(page, limit, search)"
        Svc->>DB: "findMany(discountPercent > 0, isActive: true, search name/SKU) ORDER BY discountPercent DESC"
        DB-->>Svc: "Raw Prisma items + total"
        Svc-->>Admin: "200 OK { items, total, page, limit, totalPages }"
    end
```

---

## 3. Langkah-Langkah Detail & Alur Eksekusi

### 3.1 Mobile-Only Flash Sale Channel Exclusivity vs Web `/promo`

Kebijakan saluran *merchandising* Larisin 2026 membedakan pengalaman promosi antar-klien sebagai berikut:

- **Mobile App (React Native — Eksklusif Flash Sale)**: Menampilkan modul Flash Sale dengan memanggil `GET /api/v1/products?productType=_deals` atau `GET /api/v1/products?sort=discount_desc`. Backend otomatis menyaring `discountPercent > 0`, mengurutkan dari persentase diskon tertinggi, dan melabeli setiap item dengan `isFlashSale: true`.
- **Storefront Web (B2C Next.js)**: Tidak menampilkan seksi countdown Flash Sale eksklusif mobile; sebagai gantinya, web menampilkan halaman `/promo` (berbasis `hasDiscount=true` atau koleksi banner promo), seksi *Featured Products* (`productType=_featured_products`, urut `totalSold DESC`), dan *Trending Products* (`productType=_trending_products`, urut `ratingScore DESC, totalSold DESC, createdAt DESC`).

### 3.2 Logika Dinamis `isFlashSale` (`findAll()` vs `toPublicProduct()`)

Terdapat perbedaan perilaku eksplisit antara pemanggilan `toPublicProduct()` dari `findAll()` dan dari seluruh endpoint lainnya:

1. **Pada `ProductCatalogService.findAll()` (`product-catalog.service.ts` baris 518–522)**:
   Service secara eksplisit menghitung opsi boolean:
   `isFlashSale: (filters.productType === '_deals' || filters.sort === SortOption.DISCOUNT_DESC) && ((item.discountPercent ?? 0) > 0)`.
   Artinya, pada listing reguler (misal `sort=latest` atau `productType=_featured_products`), nilai `isFlashSale` selalu **`false`** meskipun produk memiliki `discountPercent > 0`.
2. **Pada `toPublicProduct()` (`product.presenter.ts` baris 49)**:
   Menggunakan fallback `isFlashSale: options.isFlashSale ?? discountPercent > 0`.
   Karena `findBySlug()`, `findOne()`, `search()`, `getRelated()`, `create()`, `update()`, dan `ProductContractImpl.getPublicProductsBatch()` (konsumen Wishlist) memanggil `toPublicProduct(product)` **tanpa argumen `options.isFlashSale`**, seluruh produk dengan `discountPercent > 0` otomatis dikembalikan dengan **`isFlashSale: true`** pada endpoint-endpoint tersebut.

### 3.3 Kalkulasi Harga Diskon (`Presenter` vs `Checkout`)

- **Lapisan Presentasi (`ProductPresenter`)**:
  - `basePrice = Number(p.price) || 0`
  - `discountPercent = Number(p.discountPercent) || 0`
  - `finalPrice = Math.round(basePrice - (basePrice * discountPercent) / 100)`
  - Mengembalikan alias ganda `discountPercent` dan `discountPercentage` untuk kompatibilitas mundur klien Web/Mobile.
  - Menyusun array `badges` otomatis:
    - `totalSold >= 100` → `'Best Seller'`, else jika `totalSold >= 50` → `'Hot'`.
    - `discountPercent >= 20` → `'Sale'`.
- **Lapisan Transaksi (`ParentOrderService.createParentOrder`)**:
  - Menggunakan `Decimal` presisi tinggi (`new Decimal(realProd.price).times(100 - realProd.discountPercent).dividedBy(100)`).
  - Bila harga yang dikirim klien berbeda lebih dari Rp 1 (`Math.abs(Number(realPrice) - Number(item.price)) > 1`), sistem menimpa `item.price` dengan harga katalog (*Zero-Trust Anti-Price-Tampering*).

### 3.4 Pemantauan Diskon oleh Platform Admin (`GET /api/v1/admin/products/discounts`)

1. `AdminProductsController` memverifikasi JWT (`JwtAuthGuard`) dan izin `product:read_all` (`PermissionsGuard`).
2. `ProductCatalogService.getDiscountedProducts(page, limit, search)` menyusun filter `where: { discountPercent: { gt: 0 }, isActive: true }`.
3. Jika parameter `search` diisi, pencarian mencocokkan nama produk (`name`) **atau** SKU pada varian (`variants.some.sku`) secara *case-insensitive*.
4. Menjalankan `findMany` (dengan `include: { images: true, variants: true }`, urut `discountPercent: 'desc'`) dan `count` secara paralel, lalu mengembalikan `{ items, total, page, limit, totalPages }`.

---

## 4. Aturan Bisnis & Validasi

### 4.1 Kebijakan Tier Diskon Vendor

| Tier Diskon | Rentang Bisnis (Produk / UX) | Validasi Backend Aktual (`product.dto.ts`) | Kelayakan Kanal |
|---|---|---|---|
| Tanpa Diskon | `0%` | `0` | Katalog reguler (`hasDiscount=false`) |
| Diskon Reguler Vendor | `1% – 90%` | `@IsInt() @Min(0) @Max(100)` | Halaman Web `/promo` & katalog berdiskon |
| Eligibility Mobile Flash Sale | `≥ 10%` (konvensi merchandising Mobile UI) | Backend `_deals` menyaring `discountPercent > 0` | Etalase Mobile Flash Sale (`productType=_deals`) |
| Badge `"Sale"` Otomatis | `≥ 20%` | Diterapkan di `toPublicProduct()` baris 36 | Tampil di kartu produk Web & Mobile |

### 4.2 Atribusi Staf & Audit Promo

Setiap kali `discountPercent` dibuat `> 0` atau berubah saat `PATCH /api/v1/products/:id`:

1. Kolom `promoUpdatedByUserId`, `promoUpdatedByName`, dan `promoUpdatedAt` pada tabel `products` diperbarui.
2. `ShopAuditPublisher` memancarkan event kategori `PROMOTION`:
   - `PROMO_DISCOUNT_SET` (saat create dengan diskon `> 0`)
   - `PROMO_DISCOUNT_UPDATED` (saat update diskon ke nilai baru `> 0`)
   - `PROMO_DISCOUNT_REMOVED` (saat update diskon kembali ke `0`)

---

## 5. Edge Cases & Error Handling

### 5.1 Matriks Penanganan Error

| Skenario / Edge Case | Perilaku Sistem | HTTP Status & `error.code` | Dampak / Rollback |
|---|---|---|---|
| `discountPercent < 0` atau `> 100` atau bukan integer | Ditolak oleh `ValidationPipe` (`@IsInt()`, `@Min(0)`, `@Max(100)`) | `400 VALIDATION_ERROR` | Tidak ada perubahan DB |
| Pengguna tanpa izin `product:read_all` mengakses `/admin/products/discounts` | Ditolak oleh `PermissionsGuard` | `403 INSUFFICIENT_PERMISSION` | Tidak ada query DB |
| Harga klien saat checkout dimanipulasi (diskon palsu) | `ParentOrderService` menimpa `item.price` dengan harga katalog & mencatat log `[Anti-Price Tampering]` | `201 Created` (dengan harga asli server) | Melindungi margin toko |
| Pembulatan `finalPrice` presenter vs `Decimal` checkout | Presenter menggunakan `Math.round()`, checkout menggunakan `Decimal` (toleransi selisih Rp 1) | Tidak ada error | Kemungkinan selisih ≤ Rp 1 pada harga ganjil |
| Admin mengirim `?page=abc` atau `?limit=abc` ke `/admin/products/discounts` | `+page` / `+limit` menjadi `NaN`, menyebabkan error runtime Prisma | `500 INTERNAL_SERVER_ERROR` | Tidak ada mutasi DB |

### 5.2 Concurrency & Race Conditions

- **Perubahan Diskon Saat Checkout Berlangsung**: Jika vendor menghapus diskon beberapa milidetik sebelum pembeli menekan tombol bayar, `ParentOrderService` akan menggunakan diskon terbaru dari `PRODUCT_CONTRACT.getProductsBatch()` dan menimpa harga klien. Karena `catalogCache` ber-TTL 30 detik, storefront dapat menampilkan diskon lama selama ≤ 30 detik hingga cache kedaluwarsa.

---

## 6. Catatan Implementasi Aktual (Implementation Notes)

> [!WARNING] Implementation Note — Keterbatasan Endpoint Admin Diskon & Virtual Flash Sale
> Pemeriksaan kode aktual pada `AdminProductsController`, `ProductCatalogService`, `product.dto.ts`, dan `schema.prisma` mengonfirmasi 6 celah berikut:
>
> 1. **`/api/v1/admin/products/discounts` Tidak Memfilter `deletedAt: null`**: Pada `ProductCatalogService.getDiscountedProducts()` baris 868–871, klausa `where` hanya berisi `{ discountPercent: { gt: 0 }, isActive: true }` tanpa `deletedAt: null`. Bila pernah terjadi anomali data di mana produk *soft-deleted* tetap memiliki `isActive: true`, produk tersebut akan muncul di panel admin.
> 2. **Bentuk Respons Mentah (Raw Prisma) Tanpa `toPublicProduct()`**: `getDiscountedProducts()` mengembalikan `{ items, total, page, limit, totalPages }` langsung dari Prisma tanpa transformasi `toPublicProduct()`. Akibatnya, field turunan seperti `basePrice`, `finalPrice`, `imageUrl`, `badges`, dan `isFlashSale` **tidak ada**, kolom `price` diserialisasi sebagai string `Decimal`, dan nama field `items` menyimpang dari konvensi `{ data, meta }` sehingga terbungkus ulang di dalam `data.items` oleh `ResponseInterceptor`.
> 3. **Paginasi Tanpa Pembatasan (*Unclamped Pagination*)**: `AdminProductsController.getDiscountedProducts()` langsung meneruskan `+page` dan `+limit` tanpa DTO, tanpa batas minimum `1`, tanpa batas maksimum (mis. `100`), dan tanpa proteksi `NaN`. Permintaan `?limit=999999` dapat membebani memori server.
> 4. **Tidak Ada `discount_asc` pada `SortOption`**: Enum `SortOption` (`product.dto.ts` baris 212–224) hanya menyediakan `DISCOUNT_DESC = 'discount_desc'`, tanpa opsi pengurutan diskon terendah ke tertinggi (`discount_asc`).
> 5. **Tidak Ada Model Database `FlashSale` Maupun `@Cron` Scheduler**: Seluruh fitur Flash Sale adalah proyeksi virtual dinamis dari `Product.discountPercent > 0`. Tidak ada tabel sesi/kuota Flash Sale, tidak ada batas pembelian per pengguna, dan tidak ada penjadwal `@Cron` untuk mengaktifkan/menonaktifkan diskon secara otomatis.
> 6. **Ketidakkonsistenan `isFlashSale` & Batas Atas Diskon 100%**: DTO mengizinkan `discountPercent: 100` (produk Rp 0) karena `@Max(100)` alih-alih `@Max(90)`. Selain itu, sebuah produk berdiskon 5% bernilai `isFlashSale: false` di `GET /products`, tetapi mendadak bernilai `isFlashSale: true` saat dibuka di PDP (`GET /products/by-slug/:slug`), hasil `search`, maupun `Wishlist`.

---

## 7. Observability, Domain Events & Referensi Silang

### 7.1 Observability & Domain Events

- **Audit Promo**: Perubahan diskon dicatat lewat `ShopAuditPublisher` (`PROMO_DISCOUNT_SET`, `PROMO_DISCOUNT_UPDATED`, `PROMO_DISCOUNT_REMOVED`) ke `vendor.activity.logged`. *(Perhatikan isu mismatch field payload pada [product-lifecycle-and-audit.md](./product-lifecycle-and-audit.md)).*
- **Sinyal Monitoring yang Disarankan**:
  - Log `[Anti-Price Tampering]` di `ParentOrderService` untuk mendeteksi selisih harga akibat *cache skew* 30 detik atau upaya manipulasi payload klien.
  - Produk aktif dengan `discountPercent >= 90` (potensi kesalahan input harga oleh vendor).
  - Latensi query `GET /api/v1/admin/products/discounts` terutama saat filter `search` menyentuh relasi `variants.some.sku` (kolom `product_variants.sku` belum memiliki indeks).

### 7.2 Referensi Silang

- Kontrak API Produk & Admin Diskon: [products-and-search.md](../30-api-reference/products-and-search.md)
- Integrasi Aplikasi Mobile & Flash Sale: [mobile-catalog-and-flash-sale.md](../60-frontend-integration/mobile-catalog-and-flash-sale.md)
- Integrasi UI Promo Vendor: [b2b-vendor-catalog-and-promo-ui.md](../60-frontend-integration/b2b-vendor-catalog-and-promo-ui.md)
- Keputusan Batas Presenter `toPublicProduct()`: [ADR-0001-product-contract-and-presenter-boundary.md](../90-decisions/ADR-0001-product-contract-and-presenter-boundary.md)
- Alur Penemuan Katalog & Koleksi Virtual: [catalog-discovery-search-and-sovereignty.md](./catalog-discovery-search-and-sovereignty.md)
