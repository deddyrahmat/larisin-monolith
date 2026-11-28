---
title: "ADR-0002: In-Memory Catalog & Banner Cache dengan 13 Indeks Komposit PostgreSQL"
module: product-catalog-module
doc_type: adr
status: accepted
owner: "@team-catalog"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/product-catalog/service/product-catalog.service.ts
  - src/modules/product-catalog/service/banner.service.ts
  - src/modules/product-catalog/repository/product-prisma.service.ts
  - src/prisma/product-catalog/schema.prisma
---

# ADR-0002: In-Memory Catalog & Banner Cache dengan 13 Indeks Komposit PostgreSQL

## Context and Problem Statement

Pada pengujian beban awal (*load test* Autocannon 20 koneksi konkuren selama 10 detik), endpoint hot path `GET /api/v1/products?limit=10` hanya mencapai **121 req/s** dengan rata-rata latensi **163.7 ms** (max **405 ms**). Penyebab utamanya adalah:

1. Query `COUNT(*)` dan listing katalog melakukan *sequential scan* karena indeks belum selaras dengan predikat `deletedAt IS NULL AND isActive = true ORDER BY createdAt DESC`.
2. Setiap permintaan listing mengeksekusi query relasional beruntun (`products`, `images`, `variants`, `category`) tanpa lapisan cache, sementara kuota pool database modul dibatasi ketat (`DB_POOL_MAX_PRODUCT_CATALOG=6`, `DB_POOL_MIN_PRODUCT_CATALOG=1`) demi efisiensi infrastruktur cloud.
3. Beranda Storefront memukul `GET /api/v1/banners` pada frekuensi tinggi untuk merender Hero Carousel.

---

## Decision Drivers

- **Throughput & Latensi Hot Path**: Menurunkan latensi rata-rata katalog publik di bawah 50 ms tanpa *connection pool exhaustion* pada `pool max = 6`.
- **Kesederhanaan Operasional Monolith Single-Instance**: Menghindari latensi round-trip jaringan dan risiko kegagalan serialisasi Redis untuk data katalog berumur sangat pendek (15–60 detik).
- **Optimasi Seller Centre**: Menggantikan beberapa query `COUNT(*)` terpisah dengan satu `groupBy(['isActive'])` yang didukung indeks komposit toko.

---

## Considered Options

- **Opsi 1**: Tanpa cache aplikasi — hanya mengandalkan penambahan indeks PostgreSQL.
- **Opsi 2**: **In-Memory Cache** di level service (`ProductCatalogService.catalogCache` `Map` maks 200 kunci [TTL **30 detik** publik / **15 detik** owner vendor] + `BannersService.cachedActiveBanners` single-slot [TTL **60 detik**]) dipadukan dengan **13 indeks pada `products`** dan **4 indeks pada `banners`** di PostgreSQL.
- **Opsi 3**: Distributed Redis Cache (`ioredis`) dengan pola `SCAN` + `DEL` untuk seluruh query katalog dan banner.

---

## Decision Outcome

Opsi terpilih: **Opsi 2**, karena pada deployment Modular Monolith saat ini kombinasi indeks komposit + RAM cache in-process menaikkan throughput `GET /api/v1/products?limit=10` sebesar **3.7× (121 → 446 req/s)** dan memangkas latensi rata-rata **73% (163.7 ms → 44.2 ms)** dengan **0% error** dan tanpa ketergantungan Redis langsung di `ProductCatalogModule`.

### Positive Consequences

- Hot path `GET /api/v1/products` mencapai **446 req/s** (avg **44.2 ms**, p97.5 **101 ms**) dan `GET /api/v1/banners` mencapai **470 req/s** (avg **41.9 ms**).
- 13 indeks komposit pada `products` (termasuk `[deletedAt, isActive, createdAt DESC]`, `[shopId, deletedAt, isActive]`, dan `[shopId, deletedAt, isActive, createdAt DESC]`) serta `groupBy(['isActive'])` mencegah kehabisan koneksi pada `DB_POOL_MAX_PRODUCT_CATALOG=6`.
- Invalidasi saat mutasi (`create`, `update`, `remove`) berlangsung `O(1)` di memori tanpa perintah `SCAN` Redis yang mahal.

### Negative Consequences

- **Tidak Berbagi Antar-Replika**: Pada deployment horizontal (`> 1` instance Node.js), invalidasi di Replika A tidak langsung mengosongkan RAM Replika B hingga TTL (15–60 detik) habis.
- **Eviction Kasar & Bug Kunci Aktual**: Saat `catalogCache.size > 200`, seluruh `Map` dikosongkan sekaligus (`.clear()`). Selain itu, audit kode menemukan celah kunci cache: key publik tidak menyertakan `minRating` & `slug`, key vendor tidak menyertakan `minPrice`, `maxPrice`, `inStock`, `minRating`, `hasDiscount`, `slug`, `productType`, dan `ProductEventListener` serta `CategoriesService` belum memanggil `invalidateCatalogCache()`.
- **Revisit Trigger**: Segera migrasikan ke **Redis dengan generation counter** (`catalog:list:v{gen}:{hash}`) ketika deployment produksi beralih ke `> 1` replika aktif atau ketika akurasi stok *real-time* Flash Sale menuntut *zero cache skew*.

---

## Pros and Cons of the Options

### Opsi 1: Hanya Indeks PostgreSQL Tanpa Cache

- **Good**, karena data selalu 100% konsisten real-time tanpa risiko *cache staleness*.
- **Bad**, karena trafik beranda dan listing publik yang identik tetap memukul pool DB `max=6` berulang kali dan mempercepat saturasi CPU PostgreSQL.

### Opsi 2: In-Memory Cache + Indeks Komposit PostgreSQL (Terpilih)

- **Good**, karena latensi baca cache sub-milidetik, zero network hop, zero ketergantungan Redis pada read path katalog, dan terbukti melonjakkan RPS 3.7× pada benchmark Autocannon.
- **Bad**, karena *process-local* (tidak cocok untuk banyak replika tanpa penyesuaian) dan rentan *staleness* bila mutasi asinkron lupa memanggil `invalidateCatalogCache()`.

### Opsi 3: Distributed Redis Cache Penuh

- **Good**, karena konsisten lintas banyak replika server dan mendukung TTL granular per kunci.
- **Bad**, karena menambah kompleksitas serialisasi JSON, overhead jaringan Redis pada tiap request, dan potensi penumpukan kunci jika invalidasi wildcard tidak dirancang dengan *generation key*.

---

## Tautan Terkait

- Strategi Cache & Audit Kunci Aktual: [caching-and-redis-keys.md](../10-data-model/caching-and-redis-keys.md)
- ERD & 17 Indeks Aktual: [erd-and-data-dictionary.md](../10-data-model/erd-and-data-dictionary.md)
- Laporan Historis Benchmark Autocannon: [2026-catalog-performance-benchmark-and-banner-pagination.md](../99-history/2026-catalog-performance-benchmark-and-banner-pagination.md)
