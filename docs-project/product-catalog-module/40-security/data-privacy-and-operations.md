---
title: Data Privacy (UU PDP), Observability & Production Runbooks
module: product-catalog-module
doc_type: reference
status: stable
owner: "@team-catalog"
last_reviewed: 2026-11-24
source_of_truth:
  - src/prisma/product-catalog/schema.prisma
  - src/modules/product-catalog/repository/product-prisma.service.ts
  - src/modules/product-catalog/service/product-catalog.service.ts
  - src/modules/product-catalog/service/banner.service.ts
  - src/modules/product-catalog/service/category.service.ts
  - src/modules/product-catalog/service/product-event.listener.ts
  - src/modules/product-catalog/controller/product-media.controller.ts
  - src/core/database/database-pool.helper.ts
  - src/core/database/prisma-client.factory.ts
  - src/core/interceptors/ResponseInterceptor.ts
  - .env.example
---

# Data Privacy (UU PDP), Observability & Production Runbooks

Dokumen ini mencakup kepatuhan perlindungan data pribadi berdasarkan **UU No. 27 Tahun 2022 tentang Pelindungan Data Pribadi (UU PDP)** untuk database `larisin_products`, standar observability & SLI/SLO operasional, serta **4 Production Runbook** untuk penanganan insiden kritis di produksi.

## Kepatuhan UU PDP (UU No. 27/2022) & Matriks PII

Meskipun `larisin_products` secara utama menyimpan data katalog publik (produk, kategori, banner), tabel `products` menyimpan **8 kolom atribusi staf & promo** yang mengandung data pribadi internal (*Internal Staff PII*) sesuai definisi UU PDP (nama lengkap / alamat email fallback staf penjual).

### Matriks Klasifikasi Data & Atribusi Staf (`products`)

| Kolom Prisma (`products`) | Tipe Data | Klasifikasi UU PDP | Sumber Nilai (`product-catalog.service.ts`) | Eksposur Publik? | Kebijakan Retensi & Anonimisasi |
| --- | --- | --- | --- | --- | --- |
| `createdByUserId` | `String?` | Internal Identifier (PII tidak langsung) | `actor?.userId` (L165) | **Terekspos!** *(lihat catatan di bawah)* | Dipertahankan untuk audit operasional toko; anonimkan bila akun dihapus permanen |
| `createdByName` | `String?` | **PII Umum** (Nama/Email staf) | `actor?.name \|\| actor?.email` (L166) | **Terekspos!** | Wajib di-strip dari respons B2C publik; jika email dipakai sebagai fallback, risiko kebocoran email staf |
| `updatedByUserId` | `String?` | Internal Identifier | `actor?.userId` (L167, L715) | **Terekspos!** | Dipertahankan untuk audit operasional |
| `updatedByName` | `String?` | **PII Umum** (Nama/Email staf) | `actor?.name \|\| actor?.email` (L168, L716) | **Terekspos!** | Wajib di-strip dari respons B2C publik |
| `deletedByUserId` | `String?` | Internal Identifier | `actor?.userId` (L837) | Hanya jika produk soft-deleted diambil internal | Dipertahankan 1–5 tahun sesuai retensi log sengketa transaksi |
| `promoUpdatedByUserId` | `String?` | Internal Identifier | `actor?.userId` (L171, L719) | **Terekspos!** | Dipertahankan untuk audit perubahan diskon |
| `promoUpdatedByName` | `String?` | **PII Umum** (Nama/Email staf) | `actor?.name \|\| actor?.email` (L172, L720) | **Terekspos!** | Wajib di-strip dari respons B2C publik |
| `promoUpdatedAt` | `DateTime?` | Metadata Operasional | `new Date()` (L173, L721) | **Terekspos!** | Dipertahankan untuk audit promo |

> [!WARNING] Implementation Note
> Fungsi `toPublicProduct()` di `src/modules/product-catalog/presenter/product.presenter.ts` (baris 38–51) melakukan spread `return { ...p, ... }` tanpa men-strip 8 kolom atribusi staf di atas! Akibatnya, endpoint publik `GET /api/v1/products` dan `GET /api/v1/products/by-slug/:slug` saat ini ikut mengembalikan `createdByUserId`, `createdByName`, `updatedByUserId`, `updatedByName`, `promoUpdatedByUserId`, dan `promoUpdatedByName` (termasuk alamat email staf jika `actor.name` kosong). Direkomendasikan menambahkan opsi `includeStaffAttribution?: boolean` di `toPublicProduct()` yang default-nya `false` untuk jalur B2C publik dan `true` hanya untuk Seller Center (`isOwnerVendor`).

### Klasifikasi & Redaksi Secret Tier-0

| Variabel Environment | Klasifikasi | Penggunaan Aktual | Kebijakan Redaksi & Rotasi |
| --- | --- | --- | --- |
| `PRODUCT_DATABASE_URL` | **Tier-0 Secret** | Koneksi PostgreSQL `larisin_products` (`ProductPrismaService`) | Dilarang keras dicetak ke stdout/log/Sentry; gunakan kredensial least-privilege khusus DB `larisin_products`; rotasi berkala minimal 90 hari |
| `PRODUCT_FILE_GATEWAY_TOKEN` | **Tier-0 Secret** | Bearer/API token ke File Gateway `:8001` (`FileGatewayModule.register`) | Dilarang dicetak pada error `FileGatewayAdapter`; wajib unik per modul dan segera dirotasi jika terjadi penyalahgunaan `ProductMediaController` |

## Observability, Connection Pool & SLI/SLO

### Konfigurasi Pool & Slow Query Logger (`ProductPrismaService`)

Diverifikasi dari `src/modules/product-catalog/repository/product-prisma.service.ts`, `src/core/database/database-pool.helper.ts`, `src/core/database/prisma-client.factory.ts`, dan `.env.example`:

| Parameter | Nilai Default / `.env.example` | Peran Operasional |
| --- | --- | --- |
| `DB_POOL_MAX_PRODUCT_CATALOG` | `6` | Batas koneksi maksimum pool `product-catalog` (terbesar di monolith karena workload baca etalase tinggi; `groupBy` di `findAll` mencegah pool starvation) |
| `DB_POOL_MIN_PRODUCT_CATALOG` | `1` | Warm standby connection untuk menghilangkan latensi TCP/TLS cold-start ~200ms |
| `DB_POOL_IDLE_TIMEOUT_MS` | `30000` (30 detik) | Melepas koneksi idle agar tidak membebani PostgreSQL |
| `DB_POOL_CONNECTION_TIMEOUT_MS` | `5000` (5 detik) | Fail-fast bila pool penuh |
| `DB_SLOW_QUERY_THRESHOLD_MS` | `150` (fallback kode `200` ms) | Memicu warning `[SLOW QUERY - ProductCatalog]` ke stdout beserta query & params |
| Slow Request Threshold (`ResponseInterceptor`) | `1000` ms | Memicu `[SLOW REQUEST]` lengkap dengan `x-trace-id` dan header `x-response-time` |

### Baseline Performa & Target SLI/SLO

Berdasarkan benchmark Autocannon pasca-optimasi indeks komposit (13 indeks di `products`, 4 indeks di `banners`), `groupBy` count consolidation, dan in-memory cache (lihat [2026 Catalog Performance Benchmark](../99-history/2026-catalog-performance-benchmark-and-banner-pagination.md)):

| Metrik (SLI) | Baseline Terukur | Target SLO Produksi | Catatan & Kondisi Stale Cache |
| --- | --- | --- | --- |
| Throughput `GET /api/v1/products` (warm cache) | **446 req/detik** (naik dari 121 req/detik) | ≥ 350 req/detik per instance | `catalogCache` in-memory: TTL **30s** (publik) / **15s** (owner vendor), maks. 200 entri |
| Latensi p97.5 `GET /api/v1/products` | **101 ms** | ≤ 150 ms | Jika > 150 ms, periksa log `[SLOW QUERY - ProductCatalog]` |
| Latensi p95 `GET /api/v1/banners` (warm cache) | < 20 ms | ≤ 50 ms | `cachedActiveBanners` in-memory: TTL **60s** |
| Ketersediaan Katalog Baca (5xx Error Rate) | — | ≥ 99.9% (< 0.1% 5xx) | Waspadai kebocoran Prisma 500 (`P2002` slug / `CreateBannerDto.description`) |
| Staleness Data Katalog (Eventual Consistency) | Maks. **30s** (produk) / **60s** (banner) | ≤ 30s (hingga migrasi Redis) | Mutasi dari `ProductEventListener` & `CategoriesService` saat ini tidak memanggil `invalidateCatalogCache()` |

## 4 Production Runbooks

### Runbook 1: Mitigasi Darurat `ProductMediaController` Tanpa Autentikasi & Vendor Banner Takeover

**Pemicu Alert:**

- Lonjakan trafik mencurigakan (`POST /api/v1/products/*/media/*`) dari IP anonim / lonjakan storage MinIO (P0-1).
- Banner homepage berubah tanpa aktivitas admin atau terdapat request mutasi `/api/v1/admin/banners*` dari user ber-role `VENDOR_OWNER` / `VENDOR_STAFF` (P0-2).

**Langkah Mitigasi Cepat (0–15 Menit — Tanpa Deploy Kode):**

1. **Blokir di Edge WAF / Reverse Proxy (Nginx / Cloudflare)**:
   - Tolak seluruh `POST /api/v1/products/*/media/*` yang tidak memiliki cookie sesi terautentikasi atau header `Authorization: Bearer` (atau blokir sementara jika sedang diserang storage-flood).
   - Batasi akses `/api/v1/admin/banners*` dan `/api/v1/api/admin/banners*` hanya dari origin/subnet Admin Portal (`X-Client-App: admin-portal` / IP allowlist internal) sampai patch `isGlobalOnly` ter-deploy.
2. **Audit & Bersihkan Banner Terkompromi**:

   ```sql
   -- Jalankan di database larisin_products
   SELECT id, title, status, sequence, "imageUrl", "clickUrl", "updatedAt"
   FROM banners
   ORDER BY "updatedAt" DESC
   LIMIT 20;

   -- Nonaktifkan banner tidak sah segera
   UPDATE banners
   SET status = 'INACTIVE'
   WHERE id IN ('<id_banner_mencurigakan>');
   ```

3. **Invalidate Cache Banner**: Restart instance monolith (atau tunggu maksimal 60 detik) agar `cachedActiveBanners` bersih.
4. **Rotasi `PRODUCT_FILE_GATEWAY_TOKEN`**: Jika token terindikasi bocor atau disalahgunakan, generate token baru di File Gateway (`:8001`), perbarui secret manager & `.env`, lalu rolling-restart backend.
5. **Tindak Lanjut Permanen**: Deploy resep 1 dan resep 3 dari [Protecting a Catalog Endpoint](../50-guides/protecting-a-catalog-endpoint.md).

---

### Runbook 2: Memperbaiki Negative Stock / Overselling & Rekonsiliasi Stok Produk vs Varian

**Pemicu Alert:**

- Laporan pembeli/penjual mengalami overselling atau ditemukan `products.stock < 0` akibat pengurangan asinkron tanpa guard di `ProductEventListener.handleParentOrderCreated` (P0-5).
- Ketidaksinkronan antara `products.stock` (induk) dengan `SUM(product_variants.stock)`.

**Langkah Diagnosis & Pemulihan:**

1. **Identifikasi Produk dengan Stok Negatif atau Tidak Sinkron**:

   ```sql
   -- 1. Cari produk dengan stok negatif
   SELECT id, name, "shopId", stock, "isActive", "updatedAt"
   FROM products
   WHERE stock < 0 AND "deletedAt" IS NULL;

   -- 2. Cari ketidaksinkronan stok induk vs akumulasi stok varian
   SELECT
     p.id,
     p.name,
     p.stock AS parent_stock,
     COALESCE(SUM(v.stock), 0) AS variants_total_stock
   FROM products p
   INNER JOIN product_variants v ON v."productId" = p.id
   WHERE p."deletedAt" IS NULL
   GROUP BY p.id, p.name, p.stock
   HAVING p.stock <> COALESCE(SUM(v.stock), 0);
   ```

2. **Koreksi Stok Setelah Konfirmasi Gudang/Order**:
   - Cocokkan jumlah item terjual pada `larisin_orders` (`sub_order_items` yang berstatus aktif/dibayar, bukan `CANCELLED`) untuk produk terdampak.
   - Perbarui stok varian terlebih dahulu, lalu sinkronkan `products.stock` dalam satu transaksi:

   ```sql
   BEGIN;

   -- Contoh koreksi stok negatif ke 0 dan nonaktifkan sementara bila habis
   UPDATE products
   SET stock = 0
   WHERE id = '<product_id>' AND stock < 0;

   -- Contoh sinkronisasi ulang stok induk dari total varian yang sudah diverifikasi
   UPDATE products p
   SET stock = sub.total_variant_stock
   FROM (
     SELECT "productId", SUM(stock) AS total_variant_stock
     FROM product_variants
     WHERE "productId" = '<product_id>'
     GROUP BY "productId"
   ) sub
   WHERE p.id = sub."productId";

   COMMIT;
   ```

3. **Bersihkan Cache Katalog**: Lakukan edit minor via API vendor (atau tunggu maks. 30 detik TTL `catalogCache`) agar storefront menampilkan stok terbaru.
4. **Tindak Lanjut Permanen**: Implementasikan reservasi stok atomik pada `PRODUCT_CONTRACT` (lihat [Integrating Product Contract & Events](../50-guides/integrating-product-contract-and-events.md)).

---

### Runbook 3: Pemulihan Accidental Category Cascade Delete & Stale `catalogCache`

**Pemicu Alert:**

- Admin menghapus kategori melalui `DELETE /api/v1/categories/:id`, lalu puluhan/ratusan produk hilang permanen dari `larisin_products` karena constraint `onDelete: Cascade` (`schema.prisma` baris 68).

**Langkah Pemulihan:**

1. **Hentikan Mutasi Kategori Lebih Lanjut**: Bekukan akses hapus kategori di Admin Portal.
2. **Pulihkan Data via Point-in-Time Recovery (PITR) / Backup PostgreSQL**:
   - Restore snapshot `larisin_products` terbaru sebelum timestamp insiden ke database staging sementara (`larisin_products_recovery`).
   - Ekspor ulang baris yang terhapus dari tabel `categories`, `products`, `product_images`, dan `product_variants` menggunakan `pg_dump --data-only --inserts` atau `COPY` khusus `categoryId` terdampak.
3. **Impor Kembali ke Produksi dalam Transaksi Urut (Parent → Child)**:
   - Masukkan kembali baris `categories` terlebih dahulu (parent, lalu subkategori), diikuti `products`, kemudian `product_images` dan `product_variants`.
4. **Verifikasi Referensi Lintas-Modul**:
   - Pastikan seluruh `productId` yang tercatat pada `larisin_orders` dan `larisin_users` (wishlist) kembali ditemukan melalui `GET /api/v1/products/:id`.
5. **Reset `catalogCache`**: Restart monolith untuk membersihkan entri `catalogCache` yang masih menyimpan daftar produk kosong/basi pasca insiden.
6. **Tindak Lanjut Permanen**: Ubah `onDelete: Cascade` menjadi `onDelete: Restrict` (temuan **P1-4**).

---

### Runbook 4: Re-Sync Stale `shopName`, `ratingScore`, dan `totalSold`

**Pemicu Alert:**

- Vendor mengubah nama toko di `VendorModule`, tetapi kartu produk masih menampilkan `shopName` lama (temuan **P2-7**).
- Event `review.rating.updated` atau `suborder.completed` gagal diproses saat downtime sementara sehingga `rating`, `ratingScore`, `reviewCount`, atau `totalSold` tidak cocok dengan data sumber.

**Langkah Rekonsiliasi:**

1. **Sinkronisasi `shopName` dari `larisin_vendors`**:
   - Ambil pasangan `(id, name)` terbaru dari database `larisin_vendors` (`SELECT id, name FROM shops WHERE id = '<shop_id>';`), lalu jalankan di `larisin_products`:

   ```sql
   UPDATE products
   SET "shopName" = '<nama_toko_terbaru>', "updatedAt" = NOW()
   WHERE "shopId" = '<shop_id>' AND "shopName" IS DISTINCT FROM '<nama_toko_terbaru>';
   ```

2. **Rekonsiliasi `rating`, `ratingScore` (Bayesian), dan `reviewCount` dari `larisin_reviews`**:
   - Hitung ulang rata-rata rating dan jumlah ulasan terpublikasi di `larisin_reviews` untuk `productId` terkait, hitung skor Bayesian sesuai rumus `ReviewModule`, lalu perbarui kolom `rating`, `ratingScore`, dan `reviewCount` di `larisin_products.products`.
3. **Rekonsiliasi `totalSold` dari `larisin_orders`**:
   - Hitung `SUM(quantity)` dari `sub_order_items` yang `sub_orders.status = 'COMPLETED'` di `larisin_orders`, lalu perbarui `products.totalSold` di `larisin_products`:

   ```sql
   UPDATE products
   SET "totalSold" = <total_terjual_terverifikasi>, "updatedAt" = NOW()
   WHERE id = '<product_id>';
   ```

4. **Invalidate Cache**: Tunggu 30 detik (publik) / 15 detik (vendor) atau lakukan rolling restart agar perubahan langsung terlihat di storefront.

## Dokumen Terkait

- [Permission Catalog & Endpoint Protection Matrix](./permission-catalog.md)
- [Security Controls & Technical Debt Backlog](./security-controls.md)
- [Caching & In-Memory Cache Keys](../10-data-model/caching-and-redis-keys.md)
- [Rating & Inventory Sync](../20-business-flows/rating-and-inventory-sync.md)
- [2026 Catalog Performance Benchmark](../99-history/2026-catalog-performance-benchmark-and-banner-pagination.md)
