---
title: Strategi In-Memory Caching, Indeks & Redis Keys Product Catalog
module: product-catalog-module
doc_type: reference
status: stable
owner: "@team-catalog"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/product-catalog/service/product-catalog.service.ts
  - src/modules/product-catalog/service/banner.service.ts
  - src/modules/product-catalog/service/product-event.listener.ts
  - src/core/security/api-rate-limit.guard.ts
---

# Strategi In-Memory Caching, Indeks & Redis Keys Product Catalog

Dokumen ini meluruskan mitos caching Redis di dokumentasi lama dan memaparkan arsitektur caching aktual (`In-Memory Map` + 13 indeks komposit PostgreSQL) beserta key Redis milik middleware rate-limiting global.

> [!IMPORTANT]
> **Realita Kode Aktual: 0 Key Redis Langsung di `ProductCatalogModule`**
> Dokumentasi era microservice lama mengklaim 4 key Redis (`products:list:*`, `products:slug:*`, `products:search:*`, `shop:name:*`). Pada implementasi **Larisin Monolith** saat ini, `RedisService` **tidak di-inject sama sekali** di `ProductCatalogModule`. Seluruh akselerasi baca di level aplikasi menggunakan **cache in-memory lokal proses Node.js** (`catalogCache` & `cachedActiveBanners`).

---

## 1. Inventaris In-Memory Cache Aktif (Code-Verified)

| Cache Store | Lokasi | Kapasitas & Eviction | TTL Aktual | Konstruksi Key & Invalidasi |
|---|---|---|---|---|
| **`catalogCache`** | `ProductCatalogService` (`Map<string, { data, expiresAt }>`) | Maks. **200 entri** (saat penuh memanggil `.clear()` menghapus seluruh cache sekaligus) | **30 detik** (publik) / **15 detik** (owner vendor) | **Public**: `cat:${page}:${limit}:${effectiveSortKey}:${productType}:${category}:${search}:${shopId}:${inStock}:${minPrice}:${maxPrice}:${hasDiscount}`<br/>**Vendor**: `vendor:${shopId}:${page}:${limit}:${effectiveSortKey}:${status}:${isActive}:${category}:${search}`<br/>Di-clear saat `create()`, `update()`, `remove()`. |
| **`cachedActiveBanners`** | `BannersService` (single slot object) | 1 slot (khusus query default banner aktif + terjadwal) | **60 detik** | Hanya dipakai bila tidak ada filter `search`/`status`/`page`/`limit`. Di-clear saat banner `create()`, `update()`, `remove()`. |
| **PDP & Search & Categories** | `findBySlug`, `findOne`, `search`, `CategoriesService` | **Tidak di-cache** | — | Langsung menembak PostgreSQL `larisin_products` (`DB_POOL_MAX_PRODUCT_CATALOG=6`). |

> [!WARNING] Implementation Note
> 1. **Bug Cache Key Collision (P2)**:
>    - Key publik `catalogCache` **tidak menyertakan `minRating` dan `slug`**! Akibatnya, `GET /products?minRating=4` dapat mengembalikan hasil cache milik `GET /products` tanpa filter rating selama 30 detik.
>    - Key owner vendor **tidak menyertakan `minPrice`, `maxPrice`, `inStock`, `minRating`, `hasDiscount`, `slug`, dan `productType`**!
> 2. **Cache Staleness dari Event & Kategori**: Baik `ProductEventListener` (saat `stock`, `totalSold`, atau `rating` berubah) maupun `CategoriesService` (saat kategori diubah/dihapus) **tidak memanggil `invalidateCatalogCache()`**, sehingga halaman daftar produk dapat menampilkan data basi hingga 30 detik.
> 3. **Isolasi Multi-Replika**: Karena cache bersifat *process-local*, pada deployment >1 replika Node.js invalidasi di Replika A tidak menghapus cache di Replika B hingga TTL habis.

---

## 2. Dampak Benchmark Performa (Autocannon Verified)

Kombinasi 13 indeks komposit (`[deletedAt, isActive, createdAt DESC]`, `[shopId, deletedAt, isActive, createdAt DESC]`) dan `catalogCache` 30 detik menghasilkan lonjakan performa signifikan pada pengujian beban Autocannon (20 koneksi konkuren, 10 detik):

| Endpoint | Throughput Sebelum | Throughput Sesudah | Latency Rata-Rata | p97.5 | Error Rate |
|---|---:|---:|---:|---:|---:|
| `GET /api/v1/products?limit=10` | 121 req/s | **446 req/s** (+268%) | 163.7 ms → **44.2 ms** (-73%) | **101 ms** | 0% |
| `GET /api/v1/banners` (60s cache) | — | **470 req/s** | **41.9 ms** | — | 0% |
| `GET /api/v1/categories` | — | **207 req/s** | **95.6 ms** | — | 0% |

---

## 3. Inventaris Key Redis Shared (`ApiRateLimitGuard`)

Satu-satunya pengguna Redis pada rute `product-catalog-module` adalah guard global **`ApiRateLimitGuard`** (`src/core/security/api-rate-limit.guard.ts`, fallback in-memory FIFO 20.000 key bila Redis mati):

| Key Pattern | Tier | TTL | Batas Default | Rute yang Dicakup |
|---|---|---|---|---|
| `ratelimit:api:public_read:ip:{ip}` | `public_read` | **60 detik** | **240 req / 60s** | Seluruh `GET` pada `/products*`, `/categories*`, `/banners*`, `/promos*`, `/admin/products*`, `/admin/banners*` |
| `ratelimit:api:mutation:ip:{ip}` | `mutation` | **60 detik** | **90 req / 60s** | Seluruh `POST`/`PUT`/`PATCH`/`DELETE` pada `/products*`, `/categories*`, `/banners*`, `/admin/banners*` |
| `ratelimit:api:transactional_write:ip:{ip}` | `transactional_write` | **60 detik** | **30 req / 60s** | **Quirk Aktual**: `POST`/`PATCH /api/v1/promos/:id/click` cocok dengan `path.includes('/promos')` sehingga terkena batas ketat 30/menit (sedangkan `/banners/:id/click` tetap 90/menit)! |

> [!NOTE]
> `MediaUploadRateLimiter` (`ratelimit:media-upload:{userId}`, 15 req/menit) **belum dipasang** di `ProductMediaController` maupun `BannersController.uploadMedia`.

---

## 4. Rekomendasi Migrasi ke Redis Bersama (Saat Skala Horizontal)

Apabila `larisin-monolith` dijalankan pada >1 replika di produksi, pindahkan cache in-memory ke Redis menggunakan pola:

- `catalog:list:v{gen}:{sha256(normalizedQuery)}` (TTL `30s`) dengan counter generasi `catalog:gen` untuk invalidasi instan O(1) lintas replika.
- `catalog:banners:active` (TTL `60s`) dengan `DEL` eksplisit di `BannersService` saat create/update/delete/reorder.
- `catalog:categories:tree` (TTL `300s`) dengan `DEL` eksplisit di `CategoriesService`.
