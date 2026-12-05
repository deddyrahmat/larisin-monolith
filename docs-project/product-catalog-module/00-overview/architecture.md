---
title: Arsitektur Product Catalog Module (Merchandising, Variants & Banners)
module: product-catalog-module
doc_type: explanation
status: stable
owner: "@team-catalog"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/product-catalog/product-catalog.module.ts
  - src/modules/product-catalog/controller/product-catalog.controller.ts
  - src/modules/product-catalog/controller/product-media.controller.ts
  - src/modules/product-catalog/controller/category.controller.ts
  - src/modules/product-catalog/controller/banner.controller.ts
  - src/modules/product-catalog/controller/admin-product.controller.ts
  - src/modules/product-catalog/service/product-catalog.service.ts
  - src/modules/product-catalog/service/category.service.ts
  - src/modules/product-catalog/service/banner.service.ts
  - src/modules/product-catalog/service/product-event.listener.ts
  - src/modules/product-catalog/presenter/product.presenter.ts
  - src/modules/product-catalog/contract/product-contract.impl.ts
---

# Arsitektur Product Catalog Module (Merchandising, Variants & Banners)

Dokumen ini menjelaskan **gambaran besar (*mental model*)**, diagram arsitektur C4 Container & Component, alur permintaan HTTP, kontrak komunikasi lintas modul, serta batas ketahanan kegagalan (*failure-mode boundaries*) dari `ProductCatalogModule` agar mudah dipahami oleh *junior developer* maupun *senior engineer*.

---

## 1. Mental Model untuk Junior Developer

Bayangkan **Product Catalog Module** sebagai **"Etalase Digital & Gudang Katalog Pusat"** pada marketplace Larisin. Lima pilar berikut mendefinisikan cara kerjanya:

1. **Single Source of Truth Merchandising (`PRODUCT_CONTRACT`)**: Modul lain seperti `OrderModule` (keranjang, checkout, laporan) dan `WishlistModule` tidak pernah mengakses tabel `larisin_products` secara langsung. Mereka wajib memanggil 8 method resmi di **`PRODUCT_CONTRACT`** (`ProductContractImpl`) untuk mengambil harga, kategori induk, stok, dan representasi publik produk.
2. **Presentasi Seragam via `ProductPresenter`**: Seluruh respons publik produk diformat melalui fungsi murni `toPublicProduct()` di `src/modules/product-catalog/presenter/product.presenter.ts` menjadi struktur `MappedProduct` (menghitung `finalPrice` dari `discountPercent`, menyediakan fallback `PRODUCT_IMAGE_PLACEHOLDER`, serta menentukan `isFlashSale`).
3. **In-Memory Caching + 13 Indeks Komposit (Tanpa Redis Langsung)**: Untuk menangani lalu lintas baca tinggi pada etalase publik, `ProductCatalogService` memakai `catalogCache` in-memory (*TTL 30 detik publik / 15 detik owner vendor, maks. 200 entri*) dan `BannersService` memakai `cachedActiveBanners` (*TTL 60 detik*) yang bersama 13 indeks komposit mengangkat throughput dari 121 ke **446 req/detik**.
4. **Sinkronisasi Event Asinkron (`ProductEventListener`)**: Katalog tidak melakukan kueri lintas-DB ke database review atau order saat melayani pembacaan. Sebaliknya, `ProductEventListener` mendengarkan 4 event `EventEmitter2` (`review.rating.updated`, `suborder.completed`, `parent_order.created`, `suborder.cancelled`) untuk memperbarui `rating`, `ratingScore`, `reviewCount`, `totalSold`, dan `stock` secara terdenormalisasi.
5. **Upload Media Terpisah & Eksklusivitas Kanal Promo**: Pembuatan/pembaruan produk menerima JSON murni (`images: string[]`) sementara berkas foto/video diunggah terpisah melalui `ProductMediaController` dan `BannersController.uploadMedia` ke File Gateway (`:8001`). Di sisi kanal, Flash Sale bersifat **Mobile-Only**, sedangkan Web Storefront menonjolkan Hero Banner, Mega Menu Kategori, Featured/Trending, dan halaman `/promo`.

---

## 2. C4 Container Diagram

```mermaid
flowchart TB
    BUYER["Pembeli (B2C Storefront & Mobile RN)"] -->|"HTTPS /api/v1/products*, /categories*, /banners*"| APP
    SELLER["Penjual (remote-vendor Seller Center)"] -->|"HTTPS /api/v1/products* (JWT + Tenant RBAC)"| APP
    ADMIN["Admin Platform (remote-admin)"] -->|"HTTPS /api/v1/categories*, /admin/banners*, /admin/products*"| APP

    subgraph APP ["Larisin Monolith (NestJS 12 Fastify, @fastify/multipart 50MB, PORT=8010)"]
        CAT["ProductCatalogModule<br/>(17 files, 5 controllers, 31+ routes)"]
        ORD["OrderModule & WishlistModule<br/>(Consumers of PRODUCT_CONTRACT)"]
        VEND["VendorModule<br/>(VENDOR_CONTRACT & ShopAuditPublisher)"]
        REV["ReviewModule<br/>(review.rating.updated)"]
        AUTH["AuthModule<br/>(JwtAuthGuard, OptionalJwtAuthGuard, PermissionsGuard)"]
    end

    ORD -->|"Sync: PRODUCT_CONTRACT (8 Methods)"| CAT
    CAT -->|"Sync: VENDOR_CONTRACT.getShopById<br/>Async: vendor.activity.logged"| VEND
    REV -->|"Event: review.rating.updated"| CAT
    ORD -->|"Events: parent_order.created, suborder.completed/cancelled"| CAT
    CAT -->|"Auth & RBAC"| AUTH
    CAT -->|"Prisma 7 (@prisma/adapter-pg)"| PG[("PostgreSQL 16<br/>DB: larisin_products<br/>Pool: min 1 / max 6")]
    CAT -->|"PRODUCT_FILE_GATEWAY_TOKEN"| FG["File Gateway :8001<br/>(MinIO / WebP / Video Multipart)"]
    APP -->|"Shared ApiRateLimitGuard"| REDIS[("Redis DB 0<br/>Rate Limiter Only")]
```

---

## 3. C4 Component Diagram (`src/modules/product-catalog/`)

```mermaid
flowchart LR
    subgraph Inbound ["Inbound Controllers & Contract"]
        PCC["ProductCatalogController<br/>(11 routes: Products & Search)"]
        PMC["ProductMediaController<br/>(3 routes — UNGUARDED P0!)"]
        CC["CategoriesController<br/>(6 routes: CRUD & /tree)"]
        BC["BannersController<br/>(10 handlers + legacy aliases)"]
        APC["AdminProductsController<br/>(1 route: /admin/products/discounts)"]
        PCI["ProductContractImpl<br/>(PRODUCT_CONTRACT — 8 methods)"]
    end

    subgraph Core ["Services, Presenter & Listener"]
        PCS["ProductCatalogService<br/>(CRUD, Discovery, catalogCache)"]
        CS["CategoriesService<br/>(3-Level Tree & CRUD)"]
        BS["BannersService<br/>(Active/Scheduled, CTR, 60s Cache)"]
        PRES["product.presenter.ts<br/>(toPublicProduct, isProductPurchasable)"]
        PEL["ProductEventListener<br/>(4 @OnEvent Handlers)"]
    end

    subgraph Infra ["Persistence & External"]
        PRISMA["ProductPrismaService<br/>(larisin_products)"]
        FUS["FileUploaderService<br/>(PRODUCT_FILE_GATEWAY_TOKEN)"]
        VC["VENDOR_CONTRACT & ShopAuditPublisher"]
        EE["EventEmitter2"]
    end

    PCC --> PCS
    APC --> PCS
    PMC --> FUS
    CC --> CS
    BC --> BS
    BC --> FUS
    PCI --> PRISMA
    PCI --> PRES

    PCS --> PRISMA
    PCS --> PRES
    PCS --> VC
    PCS --> EE
    CS --> PRISMA
    CS --> EE
    BS --> PRISMA
    PEL --> PRISMA
```

---

## 4. Siklus Hidup Request (HTTP Pipeline)

1. **Fastify Adapter & Multipart 50 MB**: `src/main.ts` mengaktifkan global prefix `/api/v1`, `trustProxy: true`, dan `@fastify/multipart` hingga 50 MB.
2. **Global Rate Limiting (`ApiRateLimitGuard`)**:
   - Seluruh `GET` katalog, kategori, banner, dan admin diskon masuk tier **`public_read`** (**240 req / 60 detik**).
   - Seluruh `POST`/`PUT`/`PATCH`/`DELETE` masuk tier **`mutation`** (**90 req / 60 detik**), **kecuali** `POST`/`PATCH /api/v1/promos/:id/click` yang secara tidak sengaja cocok dengan aturan `path.includes('/promos')` sehingga terkena tier **`transactional_write`** (**30 req / 60 detik**).
   - **`MediaUploadRateLimiter` Aktif (Redis + Bounded Fallback)**: Terpasang di `ProductMediaController` (key `ratelimit:media-upload:product-catalog:{userId}`, default **30 req/60s** via `MEDIA_UPLOAD_RATE_LIMIT_PRODUCT_MAX`) dan `BannersController.uploadMedia()` (key `ratelimit:media-upload:{userId}`, default **15 req/60s** via `MEDIA_UPLOAD_RATE_LIMIT_MAX`).
3. **Authentication & Authorization**:
   - Rute baca produk utama (`GET /products`, `by-slug/:slug`, `:id`) memakai `OptionalJwtAuthGuard` untuk mendeteksi mode *Vendor Sovereignty* (`isOwnerVendor` berbasis klaim JWT murni tanpa spoofing header).
   - Mutasi produk (`POST`, `PATCH`, `DELETE /products*`) memakai `JwtAuthGuard` + `PermissionsGuard` dengan izin tenant (`product:create`, `product:update`, `product:delete`, `isTenantSpecific: true`).
   - Mutasi kategori (`category:manage`), diskon & moderasi admin (`product:read_all`/`product:manage_all`), dan banner admin (`promotion:read`, `promotion:manage`) memakai `JwtAuthGuard` + `PermissionsGuard` dengan **`isGlobalOnly: true`** (memblokir tegas akun Vendor/Tenant).
   - Seluruh 3 rute `ProductMediaController` diproteksi `JwtAuthGuard`, `PermissionsGuard` (`product:update` / `product:create`, `isTenantSpecific: true`), sanitasi `SAFE_PRODUCT_ID_REGEX`, cek kepemilikan DB, `MediaUploadRateLimiter`, serta `uploadWithPolicy()`.
4. **ValidationPipe & Standardized Envelopes**:
   - `ValidationPipe({ whitelist: true, transform: true })` memvalidasi seluruh DTO kelas (kecuali `PATCH /products/:id/status` dan 2 rute video multipart yang memakai tipe body inline).
   - `ResponseInterceptor` membungkus respons sukses menjadi `{ success, statusCode, message, data, error: null, meta }`, sedangkan `GlobalExceptionFilter` memformat `AppException` *(catatan: error Prisma mentah `P2002`/`P2003`/`P2025` belum dipetakan dan mengembalikan HTTP 500)*.

---

## 5. Matriks Komunikasi Lintas Modul

| Arah | Mekanisme | Simbol / Nama | Pemanggil / Tujuan | Status Aktual |
|---|---|---|---|---|
| **Exported Sync** | `PRODUCT_CONTRACT` | 8 method (`getProductById`, `getProductsBatch`, `getPublicProductsBatch`, `checkStockAvailability`, `updateProductStock`, `countProductsByVendor`, `getProductIdsByVendorAndCategory`, `getVendorCategories`) | `OrderModule` (`CartService`, `OrderService`, `ParentOrderService`) & `WishlistModule` | **7 aktif**, 1 *dead code* (`updateProductStock`) |
| **Exported Pure** | Direct Helper Import | `isProductPurchasable()` (`presenter/product.presenter.ts`) | `WishlistModule` (`WishlistService`) | **Aktif** |
| **Consumed Sync** | `VENDOR_CONTRACT` | `getShopById(vendorId)` | `ProductCatalogService.create()` | **Aktif** (di-import via `forwardRef(() => VendorModule)`) |
| **Consumed Async** | `ShopAuditPublisher` | `vendor.activity.logged` (`PRODUCT_*`, `PROMO_DISCOUNT_*`) | `VendorModule` (`ShopActivityAuditListener`) | **Aktif namun payload mismatch (P1)** |
| **Emitted Async** | `EventEmitter2` | `product.created/updated/deleted`, `category.created/updated/deleted` | — | **6 Orphan Events (0 listeners)** |
| **Listened Async** | `@OnEvent` (`ProductEventListener`) | `review.rating.updated`, `suborder.completed`, `parent_order.created`, `suborder.cancelled` | Dari `ReviewModule` & `OrderModule` | **Aktif** (4 listener) |
| **Scheduled Jobs** | `@Cron` | — | — | **0 crons** |

---

## 6. Batas Kegagalan & Resiliensi (*Failure-Mode Boundaries*)

| Skenario Gangguan | Perilaku Aktual Sistem | Mitigasi Operasional |
|---|---|---|
| **Lonjakan Checkout Paralel pada Produk Stok Tipis** | `ParentOrderService` tidak memanggil `checkStockAvailability()`, dan `ProductEventListener` mengurangi `product.stock` secara asinkron tanpa `WHERE stock >= qty` → stok bisa negatif (*overselling*). | Jalankan [Runbook Pemulihan Stok Negatif](../40-security/data-privacy-and-operations.md) & terapkan reservasi stok sinkron atomik pada [Integrating Product Contract](../50-guides/integrating-product-contract-and-events.md). |
| **Stok/Rating Berubah via Event Saat Cache Panas** | `ProductEventListener` tidak memanggil `invalidateCatalogCache()`, sehingga halaman daftar produk bisa menampilkan stok/rating lama hingga 30 detik (15 detik untuk vendor). | Diterima sementara dalam jendela TTL 30s; PDP tunggal (`by-slug/:slug`, `:id`) tidak di-cache sehingga selalu segar. |
| **Hero Banner API Gagal / Kosong di Storefront** | `GET /api/v1/banners` mengembalikan `[]` atau gagal saat SSR. | Storefront menampilkan **3 slide *Hero Resilience Fallback*** statis (zero CLS, tidak pernah merender `null`). |
| **Penghapusan Kategori Secara Tidak Sengaja** | Relasi `Category → Product` memakai `onDelete: Cascade` → seluruh produk, gambar, dan varian dalam kategori terhapus permanen! | Wajib konfirmasi berlapis di Admin Panel dan ikuti [Runbook Pemulihan Cascade Delete](../40-security/data-privacy-and-operations.md). |
| **Multi-Replika Monolith Berjalan Bersamaan** | `catalogCache` dan `cachedActiveBanners` bersifat *process-local* sehingga invalidasi di Replika A tidak membersihkan memori Replika B hingga TTL habis (15–60 detik). | Rencanakan migrasi ke Redis bersama saat skala horizontal diaktifkan (lihat [Caching & Redis Keys](../10-data-model/caching-and-redis-keys.md)). |
