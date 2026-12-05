---
title: Penemuan Katalog, Pencarian, PDP & Vendor Sovereignty Mode
module: product-catalog-module
doc_type: explanation
status: stable
owner: "@team-catalog"
last_reviewed: 2026-12-05
source_of_truth:
  - src/modules/product-catalog/controller/product-catalog.controller.ts
  - src/modules/product-catalog/service/product-catalog.service.ts
  - src/modules/product-catalog/dto/product.dto.ts
  - src/modules/product-catalog/domain/html-sanitizer.policy.ts
  - src/modules/product-catalog/presenter/product.presenter.ts
  - src/prisma/product-catalog/schema.prisma
  - src/core/security/api-rate-limit.guard.ts
---

# Penemuan Katalog, Pencarian, PDP & Vendor Sovereignty Mode

## 1. Ringkasan, Aktor & Prasyarat

Alur ini mencakup seluruh jalur baca (*read path*) berfrekuensi tinggi pada `product-catalog-module`: listing katalog multifilter & koleksi virtual (`GET /api/v1/products`), pencarian teks cepat (`GET /api/v1/products/search`), halaman detail produk atau *Product Detail Page* / PDP (`by-slug/:slug`, `slug/:slug`, `:id`, `id/:id`), produk terkait (`:id/related`), serta **Vendor Sovereignty Mode** yang memisahkan visibilitas produk *draft*/arsip khusus pemilik toko dari katalog publik dan Panel Admin.

- **Tujuan Bisnis**: Menyajikan pengalaman penemuan produk (*discovery*) berlatensi rendah untuk Storefront Web B2C dan Aplikasi Mobile melalui *in-memory caching* (`catalogCache`), pengurutan fleksibel (12 `SortOption` & 4 koleksi virtual), serta memberikan pandangan manajemen etalase lengkap (`statusCounts`) bagi pemilik toko di Seller Center dalam satu *round-trip* API.
- **Aktor Terlibat**:
  - **Guest / Customer (B2C Web & Mobile)**: Membaca produk berstatus `isActive = true` dan `deletedAt = null`.
  - **Vendor Owner / Staff (Seller Center)**: Mengakses etalase tokonya sendiri (`shopId` cocok dengan klaim JWT / `tenant_permissions`) sehingga dapat memfilter produk `ACTIVE`, `INACTIVE`, maupun `ALL` beserta ringkasan `meta.statusCounts`.
  - **Platform Admin**: Secara prinsip *Vendor Sovereignty*, admin hanya melihat produk berstatus `ACTIVE` pada katalog publik (tidak melihat produk *draft* non-aktif milik vendor).
- **Prasyarat**:
  - Seluruh endpoint baca bersifat publik atau opsional terautentikasi (`OptionalJwtAuthGuard`).
  - Rate limit global `ApiRateLimitGuard` menerapkan tier `public_read` (default `240 req / 60 detik` per IP).
  - Database `larisin_products` memiliki indeks komposit *hot path* `@@index([deletedAt, isActive, createdAt(sort: Desc)])` dan `@@index([shopId, deletedAt, isActive, createdAt(sort: Desc)])`.

---

## 2. Diagram Alur (Sequence Diagram)

Diagram berikut memperlihatkan percabangan *Public Discovery* vs *Vendor Sovereignty Mode* pada `GET /api/v1/products`, alur pencarian `ILIKE`, dan akses PDP.

```mermaid
sequenceDiagram
    autonumber
    actor Client as "B2C / Mobile / Seller Center"
    participant Guard as "ApiRateLimitGuard & OptionalJwtAuthGuard"
    participant Ctrl as "ProductCatalogController"
    participant Svc as "ProductCatalogService"
    participant Cache as "In-Memory LRU/TTL catalogCache (max 200)"
    participant DB as "PostgreSQL (larisin_products)"

    rect rgb(235, 245, 255)
        note over Client,DB: "Alur 1: Listing Katalog & Vendor Sovereignty (GET /api/v1/products)"
        Client->>Guard: "GET /api/v1/products?shopId=...&category=...&sort=..."
        Guard->>Ctrl: "Lolos rate limit (240/60s); req.user diisi bila JWT valid"
        Ctrl->>Ctrl: "Susun userContext hanya dari klaim JWT terverifikasi"
        Ctrl->>Svc: "findAll(filters, userContext)"
        Svc->>Svc: "Evaluasi isOwnerVendor & susun cacheKey (cat:* vs vendor:*)"
        Svc->>Cache: "getCache(cacheKey)"
        alt "Cache Hit (TTL 30s public / 15s vendor)"
            Cache-->>Svc: "Cached responsePayload"
            Svc-->>Client: "200 OK (langsung dari RAM)"
        else "Cache Miss"
            opt "Ada filter category / categoryId / categorySlug"
                Svc->>DB: "resolveCategoryIds() -> category + 3-level hierarchy (L1 -> L2 -> L3)"
                DB-->>Svc: "categoryIds[]"
            end
            alt "isOwnerVendor === true (Vendor Sovereignty Mode)"
                Svc->>DB: "Promise.all([findMany, groupBy(isActive), count(promo)])"
                DB-->>Svc: "items + statusCounts { all, active, inactive, promo }"
                Svc->>Cache: "setCache(cacheKey, payload, 15s)"
            else "Public / Platform Admin"
                Svc->>Svc: "Paksa where.isActive = true"
                Svc->>DB: "Promise.all([findMany, count])"
                DB-->>Svc: "items + total"
                Svc->>Cache: "setCache(cacheKey, payload, 30s)"
            end
            Svc-->>Ctrl: "{ data: MappedProduct[], meta }"
            Ctrl-->>Client: "200 OK (ResponseInterceptor Envelope)"
        end
    end

    rect rgb(245, 250, 235)
        note over Client,DB: "Alur 2: Search (ILIKE) & PDP (by-slug / :id / :id/related)"
        Client->>Ctrl: "GET /api/v1/products/search?q=laptop&limit=10"
        Ctrl->>Svc: "search(query, min(limit, 50))"
        Svc->>DB: "product.findMany (ILIKE pada name OR description, isActive=true)"
        DB-->>Svc: "Product[]"
        Svc-->>Client: "200 OK (MappedProduct[])"

        Client->>Ctrl: "GET /api/v1/products/by-slug/:slug (atau /:id)"
        Ctrl->>Svc: "findBySlug / findOne (userContext)"
        Svc->>DB: "product.findUnique (+ images, variants, category)"
        alt "!product || deletedAt || (!isActive && !isOwnerVendor)"
            Svc-->>Client: "404 PRODUCT_NOT_FOUND"
        else "Valid"
            Svc-->>Client: "200 OK (MappedProduct)"
        end
    end
```

---

## 3. Langkah-Langkah Detail & Alur Eksekusi

### 3.1 Listing Katalog & Koleksi Virtual (`GET /api/v1/products`)

1. **Resolusi Konteks Pengguna**: `OptionalJwtAuthGuard` mengekstrak `req.user` jika token valid (atau membiarkannya `undefined` untuk tamu). Controller membentuk `userContext` dengan menggabungkan `req.user`, `shopId`, dan `role`.
2. **Evaluasi *Vendor Sovereignty Mode* (`isAuthorizedShopCatalogReader`)**:
   `isOwnerVendor` bernilai `true` hanya apabila:
   - `userContext.tenant_permissions` terisi **dan** `userContext.tenant_permissions[filters.shopId]` memuat minimal satu izin katalog (`CATALOG_READ_PERMISSIONS`: `product:read`, `product:create`, `product:update`, `product:delete`, `product:manage`, `promotion:manage`, `shop:manage`, `*`), **atau**
   - `userContext.tenant_permissions` kosong/tidak ada **dan** klaim JWT `userContext.shopId === filters.shopId` (fallback legacy; header klien `X-Shop-Id`/`X-Tenant-Id` tidak pernah dipercaya).
3. **Pemeriksaan *In-Memory Cache* (`catalogCache`)**:
   - Mode publik memakai prefix kunci `cat:...` dengan TTL **30 detik**.
   - Mode vendor pemilik memakai prefix kunci `vendor:...` dengan TTL **15 detik**.
   - Kapasitas maksimum `LruTtlCache` adalah **200 entri**; entri kedaluwarsa atau paling lama diakses dieviksikan tanpa mengosongkan seluruh cache.
4. **Penyaringan Status Aktif**:
   - Jika `isOwnerVendor === false`: `where.isActive = true` **selalu dipaksakan** bersama `deletedAt: null`.
   - Jika `isOwnerVendor === true`: mengikuti `filters.isActive` (`true`/`false`) atau `filters.status` (`ACTIVE`, `INACTIVE`, atau `ALL`/kosong untuk menampilkan keduanya).
5. **Resolusi Kategori (`resolveCategoryIds`)**:
   - Menerima `categoryId`, `category`, atau `categorySlug`.
   - Mencari kategori berdasarkan `id` atau `slug`, lalu memperluas filter secara rekursif hingga 3 tingkat sebelum membentuk `where.categoryId`.
6. **Filter Tambahan & Pencarian**: Mendukung `shopId`, `slug`, `minPrice`/`maxPrice`, `minRating` (`rating >= minRating`), `inStock` (`stock > 0`), `hasDiscount` (`discountPercent > 0` atau `<= 0`), `productType === '_deals'` (`discountPercent > 0`), serta `search` (`contains` *case-insensitive* pada `name` dan `description`).
7. **Pengurutan (Sort & Virtual Collections)**:
   - Prioritas tertinggi ke terendah: `filters.sortBy` + `filters.sortOrder` → `filters.sort` (12 nilai `SortOption`) → urutan alami `filters.productType` → default `createdAt: 'desc'`.
8. **Eksekusi Query & Agregasi**:
   - **Mode Vendor**: Menjalankan 3 query paralel (`findMany`, `groupBy({ by: ['isActive'] })`, dan `count` produk promo) dalam satu `Promise.all` agar tidak membebani *connection pool* (`DB_POOL_MAX_PRODUCT_CATALOG=6`). Menghasilkan `meta.statusCounts: { all, active, inactive, promo }`.
   - **Mode Publik**: Menjalankan 2 query paralel (`findMany` dan `count`).
9. **Presentasi Seragam**: Tiap produk dipetakan melalui `toPublicProduct(item, { isFlashSale })`.

### 3.2 Pencarian Cepat (`GET /api/v1/products/search`)

1. Memvalidasi parameter query `q` (wajib ada; jika kosong → `400 VALIDATION_ERROR` `'Parameter q diperlukan'`, maksimal `100` karakter).
2. Membatasi `limit` default `10` dan maksimum `50` melalui `parseSafePositiveInt(limit, 10, 50)`.
3. Menjalankan query Prisma `product.findMany` ringan dengan filter `isActive: true`, `deletedAt: null`, `OR: [{ name: { contains: query, mode: 'insensitive' } }, { description: { contains: query, mode: 'insensitive' } }]`, urutan deterministik `[{ totalSold: 'desc' }, { ratingScore: 'desc' }, { createdAt: 'desc' }]`, serta proyeksi hemat bandwidth (`images: { take: 1, orderBy: { createdAt: 'asc' } }`, `category` ringkas, dan tanpa over-fetch `variants` — `toPublicProduct()` tetap mengembalikan `variants: []` demi kompatibilitas kontrak).
4. **Klarifikasi Mitos FTS (`tsvector`)**: Meskipun `schema.prisma` baris 66 memiliki kolom `searchVector Unsupported("tsvector")? @map("search_vector")`, kode aktual **tidak menggunakan PostgreSQL Full-Text Search** (`to_tsvector` / `plainto_tsquery` / `@@`). Seluruh pencarian saat ini dieksekusi dengan operator SQL `ILIKE '%query%'` melalui Prisma `contains`.

### 3.3 Halaman Detail Produk (PDP) & Produk Terkait

1. **By Slug**: `GET /api/v1/products/by-slug/:slug` (kanonik) dan alias `GET /api/v1/products/slug/:slug` memanggil `findBySlug(slug, userContext)`.
2. **By ID**: `GET /api/v1/products/:id` (kanonik) dan alias legacy `GET /api/v1/products/id/:id` memanggil `findOne(id, userContext)`.
3. **Proteksi *Vendor Sovereignty* di PDP**: Jika `!product || product.deletedAt`, atau jika `!product.isActive && !isOwnerVendor`, service melempar `404 PRODUCT_NOT_FOUND` (menyembunyikan keberadaan produk arsip dari publik maupun admin).
4. **Produk Terkait (`GET /api/v1/products/:id/related`)**: Default `limit = 8` (maks `20`), mengambil produk lain dalam `categoryId` yang sama dengan `id: { not: productId }`, `isActive: true`, `deletedAt: null`.

---

## 4. Aturan Bisnis & Validasi

### 4.1 Tabel 12 `SortOption` & Dynamic `sortBy`

| Nilai `sort` (`SortOption`) | Order SQL (Prisma) | Nilai `sortBy` Alternatif |
|---|---|---|
| `latest` *(default)* | `{ createdAt: 'desc' }` | `createdAt`, `created` |
| `oldest` | `{ createdAt: 'asc' }` | `createdAt` + `sortOrder=asc` |
| `price_asc` | `{ price: 'asc' }` | `price` + `sortOrder=asc` |
| `price_desc` | `{ price: 'desc' }` | `price` + `sortOrder=desc` |
| `name_asc` | `{ name: 'asc' }` | `name` + `sortOrder=asc` |
| `name_desc` | `{ name: 'desc' }` | `name` + `sortOrder=desc` |
| `stock_asc` | `{ stock: 'asc' }` | `stock` + `sortOrder=asc` |
| `stock_desc` | `{ stock: 'desc' }` | `stock` + `sortOrder=desc` |
| `popular` | `{ totalSold: 'desc' }` | `sold`, `totalSold` |
| `rating` | `{ ratingScore: 'desc' }` | `rating`, `ratingScore` |
| `discount_desc` | `{ discountPercent: 'desc' }` | `discount`, `discountPercent` + `sortOrder=desc` |
| `discount_asc` | `{ discountPercent: 'asc' }` | `discount`, `discountPercent` + `sortOrder=asc` |

### 4.2 Koleksi Virtual (`productType`)

| `productType` | Filter Tambahan | Override `orderBy` | Efek `isFlashSale` |
|---|---|---|---|
| `_deals` | `discountPercent > 0` (jika `hasDiscount` tidak diset) | `{ discountPercent: 'desc' }` | `true` (bila `discountPercent > 0`) |
| `_featured_products` | *(tidak ada)* | `{ totalSold: 'desc' }` | `false` (kecuali `sort=discount_desc`) |
| `_trending_products` | *(tidak ada)* | `[{ ratingScore: 'desc' }, { totalSold: 'desc' }, { createdAt: 'desc' }]` | `false` (kecuali `sort=discount_desc`) |
| `_new_arrivals` | *(tidak ada)* | `{ createdAt: 'desc' }` | `false` (kecuali `sort=discount_desc`) |

### 4.3 Validasi Query (`FindProductsDto`)

- `page`: bilangan bulat (`@IsInt`) `1..10000` (default `1`; string kosong `''` aman kembali ke `1`).
- `limit`: bilangan bulat (`@IsInt`) `1..100` (default `20`; string kosong `''` aman kembali ke `20`).
- `minPrice`, `maxPrice`: angka `0..MAX_CATALOG_PRICE` (default Rp 1.000.000.000; dapat diatur melalui `MAX_CATALOG_PRICE`, dengan batas absolut Rp 100.000.000.000; `minPrice <= maxPrice`; string kosong `''` → `undefined`).
- `minRating`: angka `1..5` (string kosong `''` → `undefined`).
- `sort`: salah satu dari 12 nilai enum `SortOption` (opsional tanpa paksaan default agar koleksi `productType` tetap memakai urutan alaminya).
- `sortBy`, `sortOrder`, `status`: divalidasi terhadap *allowlist* (`ALLOWED_CATALOG_SORT_BY`, `ALLOWED_CATALOG_SORT_ORDERS`, `ALLOWED_CATALOG_STATUSES`) untuk mencegah *cache eviction DoS*.
- `isActive`, `hasDiscount`, `inStock`: transform seragam (`'true'`/`true` → `true`, `'false'`/`false` → `false`, selain itu → `undefined`).

---

## 5. Edge Cases & Error Handling

### 5.1 Matriks Penanganan Error

| Skenario / Edge Case | Perilaku Sistem | HTTP Status & `error.code` | Dampak / Rollback |
|---|---|---|---|
| `GET /products/search` tanpa query `q` | Controller melempar `BadRequestAppException` | `400 BAD_REQUEST` | Tidak ada query DB |
| Parameter `limit > 100` atau `sort` di luar enum pada `GET /products` | Ditolak `ValidationPipe` | `400 VALIDATION_ERROR` | Tidak ada query DB |
| Slug atau ID produk tidak ditemukan / sudah *soft-deleted* | `findBySlug()` / `findOne()` melempar `NotFoundAppException` | `404 PRODUCT_NOT_FOUND` | Tidak ada perubahan state |
| Produk berstatus `isActive = false` diakses publik atau bukan pemilik toko | Service menyamarkan sebagai tidak ditemukan | `404 PRODUCT_NOT_FOUND` | Mencegah enumerasi produk *draft* |
| Rate limit `public_read` terlampaui (`> 240 req/60s`) | `ApiRateLimitGuard` memblokir dengan header `Retry-After` | `429 RATE_LIMIT_EXCEEDED` | Tidak ada query DB |
| `resolveCategoryIds` gagal (mis. DB error sementara) | Ditangkap `try/catch`, fallback ke `[identifier]` | `200 OK` (atau error di query utama) | Degradasi ringan tanpa sub-kategori |

### 5.2 Concurrency & Cache Behavior

- **Multi-Instance Cache Skew**: Karena `catalogCache` disimpan di memori proses Node.js (`Map`), pada deployment multi-replika, mutasi produk pada Pod A hanya mengosongkan RAM Pod A. Pod B tetap menyajikan data lama hingga TTL berakhir (maks 30 detik untuk publik, 15 detik untuk vendor).
- **Bounded LRU Eviction**: `LruTtlCache` membuang entri kedaluwarsa atau satu entri least-recently-used ketika kapasitas 200 tercapai; cache tidak dihapus massal pada overflow. TTL lokal per proses tetap dapat menimbulkan cache skew antarreplika sampai TTL berakhir.

---

## 6. Catatan Implementasi Aktual (Implementation Notes)

> [!NOTE] Status Remediasi (2026-12-05 — Cross-Repo Filter Sync `SYNC-01`..`SYNC-06`)
> Seluruh 5 temuan di atas **telah diperbaiki dan diverifikasi dengan unit test (`node:test`)**:
>
> 1. **[FIXED — `SYNC-01` / P0 Security] Anti-Spoofing Header `X-Shop-Id` & Least Privilege RBAC**: `ProductCatalogController.buildPublicReadUserContext()` hanya membaca klaim JWT terverifikasi (`tenant_permissions`, `shopId`, `role`) dan tidak pernah membaca header `x-shop-id`/`x-tenant-id` pada 5 endpoint baca. Selain itu, `isAuthorizedShopCatalogReader()` (`domain/catalog-query.policy.ts`) mewajibkan izin katalog (`product:*`, `promotion:manage`, `shop:manage`), sehingga staf `Keuangan Toko` tanpa izin katalog tidak lagi mendapat akses draft.
> 2. **[FIXED — `SYNC-02`] Canonical Cache Key & Bounded LRU Cache (`LruTtlCache`)**: `buildCatalogCacheKey()` menyertakan seluruh 13 field filter pada mode publik maupun vendor, `effectiveSortKey` memprioritaskan `sortBy` lalu `sort`, dan `LruTtlCache` (`domain/lru-ttl-cache.ts`, maks 200 entri) hanya mengeviksi 1 entri tertua/kedaluwarsa tanpa `.clear()` massal.
> 3. **[FIXED — `SYNC-06`] Akurasi `meta.total` Vendor**: `resolveVendorTotalStrategy()` menjalankan `prisma.product.count({ where })` secara presisi untuk `hasDiscount=false` maupun filter gabungan (mis. `status=ACTIVE&hasDiscount=true`).
> 4. **[FIXED — `SYNC-03`] `resolveCategoryIds()` 3 Tingkat**: Diperluas untuk mengumpulkan kategori Level 1 + Level 2 + Level 3 secara seragam dengan `CategoriesService.getTree()`.
> 5. **[FIXED — `SYNC-01` & `SYNC-05`] `getRelated()` & Guard `limit`/`minPrice <= maxPrice`/`search`**: `getRelated()` kini memakai proyeksi ringan (`select: { categoryId, isActive, deletedAt }`) dan menolak produk draft dengan `404 PRODUCT_NOT_FOUND`. `parseSafePositiveInt()` melindungi `limit`/`page`, `minPrice > maxPrice` ditolak `400 VALIDATION_ERROR`, dan `search` dibatasi `<= 100` karakter.
> 6. **[FIXED — `SYNC-04`] Prioritas 4 Tingkat `orderBy` & `SortOption.DISCOUNT_ASC`**: `FindProductsDto.sort` tidak lagi memaksakan default `latest`; urutan kini mengikuti `sortBy` → `sort` (termasuk `discount_asc` & `discount_desc`) → fallback alami `productType` → `createdAt desc`.
> 7. **[FIXED — Wave 2 `HARDEN-BE-01` s/d `HARDEN-BE-04` & Wave 2.5 `AUDIT-02`] Hardening DTO, Cache Anti-Collision, Strict RBAC Fallback & Optimasi Autocomplete**:
>    - `FindProductsDto` menegakkan `@IsInt()` + `@Max(10_000)` pada `page`, `@IsWithinCatalogPriceCeiling()` (`MAX_CATALOG_PRICE`, default Rp 1 miliar, batas absolut Rp 100 miliar) pada `minPrice`/`maxPrice`, transform anti empty-string coercion (`?maxPrice=` → `undefined`), allowlist `sortBy`/`sortOrder`/`status`, dan konsistensi transform boolean `inStock`.
>    - `buildCatalogCacheKey()` beralih dari `.join('|')` ke `JSON.stringify([...])` dengan kanonikalisasi alias `sortBy`/`sortOrder`, dan `isAuthorizedShopCatalogReader()` membatasi fallback legacy `userContext.shopId` hanya bila `tenant_permissions` kosong.
>    - `ProductCatalogService.search()` memangkas over-fetch `variants` dan seluruh foto menjadi `images: { take: 1, orderBy: { createdAt: 'asc' } }` + ranking deterministik (`totalSold DESC, ratingScore DESC, createdAt DESC`).

---

## 7. Observability, Domain Events & Referensi Silang

### 7.1 Observability & Sinyal Monitoring

- **Audit & Domain Events**: Seluruh endpoint pada alur ini bersifat *read-only* sehingga tidak memancarkan *domain event* maupun entri `ShopAuditPublisher`.
- **Query Performance Logging**: `ProductPrismaService` memasang `attachQueryPerformanceLogger(this, { moduleName: 'ProductCatalog' })` untuk mencatat query lambat (*slow queries*) di `larisin_products`.
- **Sinyal Monitoring yang Disarankan**:
  - Rasio *cache hit* vs *cache miss*, eviction LRU, dan entri kedaluwarsa pada batas 200 entri.
  - Latensi query `ILIKE` pada `GET /api/v1/products/search` saat jumlah baris `products` tumbuh (berpotensi *sequential scan* tanpa indeks trigram `pg_trgm` atau aktivasi FTS `search_vector`).
  - Deteksi anomali header `X-Shop-Id` dari akun ber-role `CUSTOMER` pada endpoint baca.

### 7.2 Referensi Silang

- Kontrak API Produk & Pencarian: [products-and-search.md](../30-api-reference/products-and-search.md)
- Detail Cache & Kunci In-Memory: [caching-and-redis-keys.md](../10-data-model/caching-and-redis-keys.md)
- Alur Hierarki Kategori 3 Tingkat: [category-hierarchy-management.md](./category-hierarchy-management.md)
- Alur Flash Sale & Kebijakan Diskon: [flash-sale-and-discounts.md](./flash-sale-and-discounts.md)
- Kontrol Keamanan & Mitigasi P0: [security-controls.md](../40-security/security-controls.md)
- Integrasi B2C Storefront & UX: [b2c-catalog-and-pdp-ux.md](../60-frontend-integration/b2c-catalog-and-pdp-ux.md)
