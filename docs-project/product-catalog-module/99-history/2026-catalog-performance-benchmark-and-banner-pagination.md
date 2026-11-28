---
title: "2026: Benchmark Performa Katalog (121 → 446 req/s) & Paginasi Banner Promosi Vendor"
module: product-catalog-module
doc_type: history
status: resolved
owner: "@team-catalog"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/product-catalog/service/product-catalog.service.ts
  - src/modules/product-catalog/service/banner.service.ts
  - src/modules/product-catalog/controller/banner.controller.ts
  - src/modules/product-catalog/dto/banner.dto.ts
  - src/modules/product-catalog/repository/product-prisma.service.ts
  - src/prisma/product-catalog/schema.prisma
---

# 2026: Benchmark Performa Katalog (`121 → 446 req/s`) & Paginasi Banner Promosi Vendor

Catatan historis ini mengonsolidasikan dua inisiatif peningkatan kualitas pada 2026 yang berasal dari arsip legacy `docs/BENCHMARK_DAN_AUDIT_API_PROBLEM.md` (bagian katalog produk & banner) serta `docs/vendor-module/fix-filter-promo-vendor.md` (dukungan paginasi, filter, dan sorting `GET /api/v1/banners` untuk menu Promosi Toko Seller Center).

---

## 1. Benchmark Performa Katalog & Optimasi Hot Path

### 1.1 Akar Masalah (*Root Cause*)

Pengujian beban lokal menggunakan **Autocannon (20 concurrent connections selama 10 detik per endpoint)** mengungkap bahwa endpoint `GET /api/v1/products?limit=10` mengalami hambatan performa:

1. Query `COUNT(*)` dan listing katalog aktif melakukan *sequential scan* pada tabel `products`.
2. Prisma menjalankan 4 query relasional beruntun (`products`, `variants`, `images`, `categories`) pada setiap request tanpa perantara cache.

### 1.2 Solusi yang Dieksekusi

1. **Composite Indexes di PostgreSQL**: Ditambahkan indeks komposit pada `src/prisma/product-catalog/schema.prisma`, termasuk `[deletedAt, isActive, createdAt DESC]`, `[shopId, deletedAt, isActive]`, `[shopId, deletedAt, createdAt DESC]`, dan `[shopId, deletedAt, isActive, createdAt DESC]` (total 13 indeks pada `products` dan 4 indeks pada `banners`).
2. **In-Memory Catalog & Banner Cache**:
   - `ProductCatalogService.catalogCache` (`Map`, maks 200 kunci, TTL **30 detik** publik / **15 detik** owner vendor) dengan invalidasi otomatis saat `create()`, `update()`, dan `remove()`.
   - `BannersService.cachedActiveBanners` (TTL **60 detik**) untuk query default beranda.
3. **Konsolidasi Hitungan Tab Seller Center**: `ProductCatalogService.findAll()` untuk konteks pemilik toko menggantikan hitungan berulang dengan satu query `prisma.product.groupBy({ by: ['isActive'] })`.
4. **Optimasi Connection Pool**: Pool awal benchmark diuji pada `max: 4` dan kemudian diselaraskan di kode produksi ke `DB_POOL_MAX_PRODUCT_CATALOG=6`, `DB_POOL_MIN_PRODUCT_CATALOG=1` (`ProductPrismaService`) tanpa pernah memicu *connection pool exhaustion* pada total `> 25.000` request.

### 1.3 Hasil Perbandingan Sebelum vs Sesudah (Autocannon)

| Endpoint API | Kondisi | Throughput (RPS) | Avg Latency | p97.5 / Max Latency | Error Rate | Peningkatan |
| --- | :---: | :---: | :---: | :---: | :---: | --- |
| `GET /api/v1/products?limit=10` | Sebelum | 121 req/s | 163.7 ms | 405 ms (max) | 0% | Baseline |
| `GET /api/v1/products?limit=10` | **Sesudah** | **446 req/s** | **44.2 ms** | **101 ms (p97.5)** | **0%** | **3.7× RPS, latensi turun 73%** |
| `GET /api/v1/banners` | Baseline Teroptimasi | **470 req/s** | **41.9 ms** | 136 ms (max) | 0% | Sangat cepat (60s RAM cache) |
| `GET /api/v1/categories` | Baseline | **207 req/s** | **95.6 ms** | 234 ms (max) | 0% | Stabil & sehat |

---

## 2. Perbaikan Paginasi, Filter & Sorting `GET /api/v1/banners` (Promosi Vendor)

### 2.1 Akar Masalah Sebelumnya

Pada audit menu **Promosi Toko** (`/promotions`) di `remote-vendor`, Tab 3 (`banner_info`) sebelumnya hanya berisi teks panduan statis tanpa tabel kampanye marketplace aktif, dan endpoint publik `GET /api/v1/banners` selalu mengembalikan array mentah `Banner[]` tanpa dukungan parameter `page`, `limit`, `search`, `status`, `sortBy`, atau `sortOrder`.

### 2.2 Solusi yang Dieksekusi di `product-catalog-module`

- **DTO Baru (`BannerQueryDto`)**: Menambahkan parameter opsional `page`, `limit`, `search`, `status`, `sortBy`, dan `sortOrder` di `src/modules/product-catalog/dto/banner.dto.ts`.
- **Dual-Mode Backward-Compatible di `BannersService.getActiveBanners()`**:
  - **Tanpa query parameter** (Storefront B2C Hero Carousel): Tetap mengembalikan array `Banner[]` langsung dari `cachedActiveBanners` (60 detik) demi kompatibilitas penuh.
  - **Dengan parameter paginasi/filter/sort** (Seller Center `/promotions` Tab 3): Mengembalikan struktur standar `{ data: banners, meta: createPaginationMeta(total, page, limit) }`, mendukung pencarian `title` *case-insensitive*, *slice* in-memory untuk jalur default aktif, serta sorting ter-whitelist (`sequence`, `createdAt`, `startDate`, `endDate`, `title`, `clickCount`).

> [!WARNING] Implementation Note
> Dua catatan residu yang ditemukan pada audit lanjutan 2026-11-24:
>
> 1. Pada Tab 1 Promosi Vendor, rencana lama mencantumkan arah sort `discount_asc`, namun enum `SortOption` di `src/modules/product-catalog/dto/product.dto.ts` saat ini **hanya menyediakan `discount_desc`**.
> 2. Penambahan filter `?status=` pada `GET /api/v1/banners` meneruskan nilai `query.status` langsung ke klausa `where.status` sehingga secara tidak sengaja membuka pembacaan status `INACTIVE`/`SCHEDULED` (serta potensi Prisma 500 bila diisi string non-enum) — temuan **P1** ini dilacak pada [2026-promo-banner-ordering-rfc-and-security-audit.md](./2026-promo-banner-ordering-rfc-and-security-audit.md).

---

## Tautan Living Documentation Terkait

- Strategi In-Memory Caching & Audit Kunci: [caching-and-redis-keys.md](../10-data-model/caching-and-redis-keys.md)
- Referensi API Banner & Promo: [banners-and-promos.md](../30-api-reference/banners-and-promos.md)
- Panduan UI Promosi Toko 3-Tab Vendor: [b2b-vendor-catalog-and-promo-ui.md](../60-frontend-integration/b2b-vendor-catalog-and-promo-ui.md)
- ADR In-Memory Cache & Composite Indexes: [ADR-0002](../90-decisions/ADR-0002-in-memory-catalog-cache-and-composite-indexes.md)
