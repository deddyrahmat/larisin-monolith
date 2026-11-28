---
title: Glosarium Product Catalog Module, Merchandising & Banner Engine
module: product-catalog-module
doc_type: reference
status: stable
owner: "@team-catalog"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/product-catalog/presenter/product.presenter.ts
  - src/modules/product-catalog/service/product-catalog.service.ts
  - src/modules/product-catalog/service/banner.service.ts
  - src/modules/product-catalog/service/category.service.ts
  - src/modules/product-catalog/service/product-event.listener.ts
  - src/prisma/product-catalog/schema.prisma
---

# Glosarium Product Catalog Module, Merchandising & Banner Engine

Kamus ini menjelaskan **26 istilah kunci** pada domain katalog produk, varian dinamis, caching, manajemen banner/promo, dan integrasi frontend B2C/B2B/Mobile agar *junior developer* dapat memahami istilah bisnis dan kode dengan cepat.

---

## 1. Istilah Produk, Varian & Presentasi

| Istilah | Penjelasan Sederhana | Lokasi di Kode Sumber |
|---|---|---|
| **`MappedProduct` & `ProductPresenter`** | Fungsi murni `toPublicProduct()` yang memetakan baris mentah Prisma `Product` menjadi objek publik konsisten (termasuk `finalPrice`, `images`, `variants`, `isFlashSale`, dan fallback `PRODUCT_IMAGE_PLACEHOLDER`). | `src/modules/product-catalog/presenter/product.presenter.ts` |
| **`isProductPurchasable()`** | Fungsi murni untuk menentukan apakah produk masih layak dibeli (`isActive === true`, `deletedAt === null`, dan `stock > 0`), digunakan juga secara lintas modul oleh `WishlistService`. | `src/modules/product-catalog/presenter/product.presenter.ts` |
| **Dynamic Variant Attributes & `variantTypes`** | Desain varian fleksibel berbasis JSON: `Product.variantTypes` mendefinisikan dimensi pilihan (mis. `[{ name: "RAM", options: ["16GB", "32GB"] }]`), sedangkan `ProductVariant.attributes` menyimpan kombinasinya beserta `priceOffset`, `stock`, dan `sku`. | `src/prisma/product-catalog/schema.prisma`, `dto/product.dto.ts` |
| **Vendor Sovereignty Mode (`isOwnerVendor`)** | Mode khusus pada `GET /products`, `by-slug/:slug`, dan `:id` di mana pemilik toko dapat melihat produk draf/nonaktif miliknya sendiri sekaligus memperoleh ringkasan `meta.statusCounts` *(wajib menggunakan `tenant_permissions` terverifikasi, bukan header mentah)*. | `src/modules/product-catalog/service/product-catalog.service.ts` |
| **Soft Delete & Staff Attribution** | Penghapusan produk menandai `isActive = false`, `deletedAt = now()`, dan `deletedByUserId` tanpa membuang baris dari database, dilengkapi 8 kolom jejak staf (`createdBy*`, `updatedBy*`, `promoUpdatedBy*`) agar riwayat transaksi dan audit tetap utuh. | `src/prisma/product-catalog/schema.prisma`, `product-catalog.service.ts` |
| **`ShopAuditPublisher`** | Penerbit event audit toko (`vendor.activity.logged`) dari `VendorModule` yang dipanggil `ProductCatalogService` untuk mencatat aktivitas `PRODUCT_*` dan `PROMO_DISCOUNT_*` *(lihat catatan mismatch payload P1 di `security-controls.md`)*. | `src/modules/product-catalog/service/product-catalog.service.ts` |
| **Denormalized `shopName`** | Penyimpanan salinan nama toko di kolom `Product.shopName` saat produk dibuat (diambil via `VENDOR_CONTRACT.getShopById`) agar listing publik tidak memicu kueri N+1 ke `larisin_vendors`. | `src/prisma/product-catalog/schema.prisma`, `product-catalog.service.ts` |

---

## 2. Istilah Discovery, Pencarian, Kategori & Caching

| Istilah | Penjelasan Sederhana | Lokasi di Kode Sumber |
|---|---|---|
| **Virtual Collections (`productType`)** | Parameter filter semantik pada `GET /api/v1/products`: `_deals` (produk diskon aktif), `_featured_products`, `_trending_products` (`ratingScore DESC, totalSold DESC`), dan `_new_arrivals`. | `src/modules/product-catalog/service/product-catalog.service.ts`, `dto/product.dto.ts` |
| **11 `SortOption` Values** | Pilihan urutan katalog pada `FindProductsDto` (antara lain `newest`, `price_asc`, `price_desc`, `popular`, `rating`, `discount_desc`, dll.). Catatan: tidak ada `discount_asc`. | `src/modules/product-catalog/dto/product.dto.ts` |
| **Dual-Metric Rating Denormalization** | Penyimpanan dua skor terpisah pada `Product`: `rating` (*Arithmetic Mean* untuk tampilan UI) dan `ratingScore` (*Bayesian Score* dari `ReviewModule` untuk pengurutan internal `sort=rating` & `_trending_products`). | `src/modules/product-catalog/service/product-event.listener.ts` |
| **`ILIKE` Search & `search_vector` Placeholder** | Pencarian aktual menggunakan Prisma `contains` (`mode: 'insensitive'`) pada `name` dan `description`. Kolom `search_vector` (`tsvector`) ada di skema sebagai persiapan FTS masa depan namun belum memiliki trigger maupun kueri aktif. | `src/prisma/product-catalog/schema.prisma`, `product-catalog.service.ts` |
| **Category 3-Level Tree** | Struktur hierarki kategori induk → anak → cucu yang dikembalikan oleh `GET /api/v1/categories/tree` (dan `GET /api/v1/categories?tree=true`), sedangkan `GET /api/v1/categories` standar mengembalikan daftar datar dengan 1 tingkat `children`. | `src/modules/product-catalog/service/category.service.ts` |
| **In-Memory `catalogCache`** | Cache berbasis `Map` in-process (maks. 200 entri; TTL 30 detik publik, 15 detik owner vendor) pada `ProductCatalogService` untuk mempercepat hot path listing katalog tanpa Redis. | `src/modules/product-catalog/service/product-catalog.service.ts` |
| **In-Memory `cachedActiveBanners`** | Slot cache tunggal in-process (TTL 60 detik) pada `BannersService` untuk melayani `GET /api/v1/banners` default tanpa menembak PostgreSQL setiap request. | `src/modules/product-catalog/service/banner.service.ts` |

---

## 3. Istilah Diskon, Flash Sale & Banner

| Istilah | Penjelasan Sederhana | Lokasi di Kode Sumber |
|---|---|---|
| **Mobile-Only Flash Sale Exclusivity** | Kebijakan produk Larisin: fitur Flash Sale (`discountPercent >= 10%`) hanya ditampilkan di aplikasi Mobile React Native (`FlashSaleSection`), sedangkan Web Storefront fokus pada Hero Banner, Mega Menu Kategori, Featured/Trending, dan halaman `/promo`. | `src/modules/product-catalog/presenter/product.presenter.ts`, [ADR-0004](../90-decisions/ADR-0004-mobile-only-flash-sale-and-web-promo-exclusivity.md) |
| **Decimal Discount Pricing** | Perhitungan harga akhir (`finalPrice`) dari `price` (`Decimal`) dan `discountPercent` (`0–90%`) di `toPublicProduct()` untuk mencegah galat presisi angka pecahan. | `src/modules/product-catalog/presenter/product.presenter.ts` |
| **Active Sequence Collision Guard** | Validasi aplikasi pada `BannersService` yang menolak pembuatan/pembaruan banner berstatus `ACTIVE` jika nomor `sequence` sudah dipakai oleh banner `ACTIVE` lain. | `src/modules/product-catalog/service/banner.service.ts` |
| **`next-sequence` Helper** | Endpoint admin (`GET /api/v1/admin/banners/next-sequence`) yang mengembalikan `{ lastActiveSequence, nextSequence }` agar form tambah banner otomatis mengusulkan urutan berikutnya. | `src/modules/product-catalog/controller/banner.controller.ts` |
| **Promo Banner Ordering RFC (`[Planned / RFC v1.0]`)** | Rancangan resmi peningkatan urutan banner satu-klik `▲/▼` (`PATCH /api/v1/admin/banners/:id/sequence`) memakai `pg_advisory_xact_lock(735202601)`, pengurutan deterministik 3-level, dan auto-healing `1..N` saat hapus. Status saat ini: *Planned* (belum di kode). | [Banner Management & Ordering](../20-business-flows/banner-management-and-ordering.md), [ADR-0007](../90-decisions/ADR-0007-planned-banner-sequence-ordering-advisory-lock.md) |
| **CTR Beacon / Keepalive Tracking** | Pola pelacakan klik banner dari browser menuju `POST /api/v1/banners/:id/click` (`204 No Content`) memakai prioritas `navigator.sendBeacon` → `fetch(..., { keepalive: true })` → `PATCH` agar tidak memblokir navigasi pengguna. | `src/modules/product-catalog/controller/banner.controller.ts` |

---

## 4. Istilah Media, Frontend B2C & Integrasi

| Istilah | Penjelasan Sederhana | Lokasi / Referensi |
|---|---|---|
| **Decoupled Product & Banner Media** | Pemisahan unggah gambar/video melalui `ProductMediaController` dan `BannersController.uploadMedia` ke File Gateway (`PRODUCT_FILE_GATEWAY_TOKEN`) sebelum mengirim URL hasil unggahan lewat payload JSON produk/banner. | `src/modules/product-catalog/controller/product-media.controller.ts`, `banner.controller.ts` |
| **Smart Aspect-Aware Hero (`16:6` / `2:1`)** | Teknik rendering banner responsif di Storefront: memakai `object-cover` jika selisih rasio alami `<= 10%` terhadap kontainer (`16:6` desktop / `2:1` mobile), atau `object-contain` + *ambient soft-blur backdrop* di atas `bg-slate-200` jika `> 10%` agar teks banner tidak terpotong. | [B2C Catalog & PDP UX](../60-frontend-integration/b2c-catalog-and-pdp-ux.md) |
| **Hero Resilience Fallback** | Mekanisme anti-CLS pada Storefront: jika API banner kosong atau gagal, carousel tidak pernah merender `null`, melainkan menampilkan 3 slide jaminan & promo statis. | [B2C Catalog & PDP UX](../60-frontend-integration/b2c-catalog-and-pdp-ux.md) |
| **Dual-Format Product OG Image** | Pemisahan format gambar PDP: UI browser merender `.webp` ringan, sedangkan `<meta property="og:image">` diarahkan via BFF `/api/og-image?variant=product` (`800×800` Progressive JPEG) agar pratinjau WhatsApp/X selalu tampil. | [B2C SEO, OG & Social Sharing](../60-frontend-integration/b2c-seo-og-and-social-sharing.md) |
| **`PRODUCT_CONTRACT` (8 Methods)** | Kontrak DI sinkron yang diekspor `ProductCatalogModule` bagi `OrderModule` dan `WishlistModule`, menjaga *Separation of Concerns* tanpa mengekspor `ProductPrismaService`. | `src/modules/product-catalog/contract/product.contract.ts` |
| **Async Stock Sync (`ProductEventListener`)** | Handler `@OnEvent('parent_order.created')` dan `@OnEvent('suborder.cancelled')` yang memperbarui `Product.stock` secara asinkron *(disertai catatan P0 risiko overselling & stok varian di `rating-and-inventory-sync.md`)*. | `src/modules/product-catalog/service/product-event.listener.ts` |
