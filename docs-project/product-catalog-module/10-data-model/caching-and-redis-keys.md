---
title: Strategi In-Memory Caching, Indeks & Redis Keys Product Catalog
module: product-catalog-module
doc_type: reference
status: stable
owner: "@team-catalog"
last_reviewed: 2026-12-05
source_of_truth:
  - src/modules/product-catalog/service/product-catalog.service.ts
  - src/modules/product-catalog/domain/catalog-query.policy.ts
  - src/modules/product-catalog/domain/lru-ttl-cache.ts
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
| **`catalogCache`** | `ProductCatalogService` (`LruTtlCache` di `domain/lru-ttl-cache.ts`) | Maks. **200 entri** (eviksi LRU 1 entri tertua / expired tanpa `.clear()` massal) | **30 detik** (publik) / **15 detik** (owner vendor) | Dibangun via `buildCatalogCacheKey()` memakai `JSON.stringify([...])` (delimiter-safe, 13 field filter lengkap + kanonikalisasi alias `sortBy`/`sortOrder` untuk `cat:*` & `vendor:*`). Di-invalidasi saat mutasi produk (`create`/`update`/`remove`/moderasi admin) serta event `review.rating.updated`, `suborder.completed`, `parent_order.created`, `suborder.cancelled`, `category.created/updated/deleted`, dan `vendor.shop.updated`. |
| **`cachedActiveBanners`** | `BannersService` (single slot object) | 1 slot (khusus query default banner aktif + terjadwal) | **60 detik** | Hanya dipakai bila tidak ada filter `search`/`status`/`page`/`limit`. Di-clear saat banner `create()`, `update()`, `remove()`, `reorderSequence()`. |
| **PDP & Search & Categories** | `findBySlug`, `findOne`, `search`, `CategoriesService` | **Tidak di-cache** | — | Langsung menembak PostgreSQL `larisin_products` (`DB_POOL_MAX_PRODUCT_CATALOG=6`). |

> [!NOTE] Status Pembaruan (2026-12-05 — `SYNC-02`, `HARDEN-BE-03` & `P2-7`)
> 1. **Delimiter-Safe Cache Key & Anti-Stampede**: `buildCatalogCacheKey()` menyerialisasi seluruh 13 field filter menggunakan `JSON.stringify([...])` (kebal karakter `|` di kata kunci pencarian), mengkanonikalisasi alias `sortBy`/`sortOrder`, dan menggunakan eviksi LRU (`LruTtlCache`) tanpa `.clear()` massal.
> 2. **Event-Driven Cache Invalidation Aktif**: `ProductEventListener` menginjeksi `ProductCatalogService` dan memanggil `invalidateCatalogCache()` secara otomatis saat rating, penjualan, stok, kategori (`category.created/updated/deleted`), maupun profil nama toko (`vendor.shop.updated` — `P2-7`) berubah.
> 3. **Isolasi Multi-Replika**: Karena cache masih bersifat *process-local*, pada deployment >1 replika Node.js gunakan migrasi Redis pada Bagian 4 di bawah ini.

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

| `ratelimit:media-upload:product-catalog:{userId}` | `media_upload_product` | **60 detik** (`MEDIA_UPLOAD_RATE_LIMIT_WINDOW_SEC`) | **30 req / 60s** (`MEDIA_UPLOAD_RATE_LIMIT_PRODUCT_MAX`) | Seluruh 3 rute `ProductMediaController` (`/products/:productId/media/image`, `video/initiate`, `video/complete`) — diisolasi agar bulk upload katalog tidak mengganggu kuota upload umum |
| `ratelimit:media-upload:{userId}` | `media_upload_default` | **60 detik** (`MEDIA_UPLOAD_RATE_LIMIT_WINDOW_SEC`) | **15 req / 60s** (`MEDIA_UPLOAD_RATE_LIMIT_MAX`) | `POST /api/v1/admin/banners/media` (berbagi bucket default dengan endpoint avatar/KYC/media umum) |

> [!NOTE] Status Aktif (2026-12-05)
> `MediaUploadRateLimiter` (`src/core/infrastructure/file-gateway/media-upload-rate-limiter.service.ts`) telah **aktif terpasang** di `ProductMediaController` dan `BannersController.uploadMedia()` dengan Redis atomic `INCR`/`EXPIRE` + fallback in-memory terbatas 10.000 key FIFO dan dapat dikonfigurasi via `.env`.

---

## 4. Rekomendasi Migrasi ke Redis Bersama (Saat Skala Horizontal)

Apabila `larisin-monolith` dijalankan pada >1 replika di produksi, pindahkan cache in-memory ke Redis menggunakan pola:

- `catalog:list:v{gen}:{sha256(normalizedQuery)}` (TTL `30s`) dengan counter generasi `catalog:gen` untuk invalidasi instan O(1) lintas replika.
- `catalog:banners:active` (TTL `60s`) dengan `DEL` eksplisit di `BannersService` saat create/update/delete/reorder.
- `catalog:categories:tree` (TTL `300s`) dengan `DEL` eksplisit di `CategoriesService`.
