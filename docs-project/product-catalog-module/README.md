---
title: Product Catalog Module, Merchandising, Variants & Banner Engine
module: product-catalog-module
doc_type: explanation
status: stable
owner: "@team-catalog"
last_reviewed: 2026-12-05
source_of_truth:
  - src/modules/product-catalog/product-catalog.module.ts
  - src/modules/product-catalog/contract/product.contract.ts
  - src/modules/product-catalog/contract/product-contract.impl.ts
  - src/modules/product-catalog/presenter/product.presenter.ts
  - src/modules/product-catalog/repository/product-prisma.service.ts
  - src/modules/product-catalog/domain/html-sanitizer.policy.ts
  - src/prisma/product-catalog/schema.prisma
  - scripts/seed/seed-product.ts
  - .env.example
---

# Product Catalog Module, Merchandising, Variants & Banner Engine

> **Versi Dokumen**: 2026.2-Wave3-DocsSync | **Standar Industri**: E-Commerce Enterprise 2026 (Clean Architecture, Multi-Vendor Merchandising & High-Throughput Read Path)
> **Subsystem**: `src/modules/product-catalog/` (5 controller classes, 33+ routes & aliases, 72 automated unit tests, 0 `@Cron`, 0 WebSocket)
> **Base Rute**: `/api/v1/products*`, `/api/v1/categories*`, `/api/v1/banners*`, `/api/v1/promos*`, `/api/v1/admin/banners*`, `/api/v1/admin/products*`
> **Port Server**: `PORT=8010` (`.env.example`, fallback `8000` di `src/main.ts`)
> **Database**: PostgreSQL Dedicated DB `larisin_products` (`PRODUCT_DATABASE_URL`, Prisma Schema `src/prisma/product-catalog/schema.prisma`)

---

## 1. Ringkasan Eksekutif

**Product Catalog Module** adalah tulang punggung *merchandising* dan penemuan produk (*discovery*) pada platform **Larisin Monolith**. Modul ini mengelola katalog produk multi-toko beserta varian dinamis berbasis JSON (`variantTypes` & `ProductVariant`), hierarki kategori 3-level, manajemen banner/promo beranda lengkap dengan pelacakan CTR, kebijakan diskon & *Mobile-Only Flash Sale Exclusivity*, presentasi seragam `MappedProduct` via `ProductPresenter`, *in-memory caching* berkecepatan tinggi (`catalogCache` & `cachedActiveBanners`), serta sinkronisasi stok, penjualan, dan rating secara asinkron melalui `ProductEventListener`.

Mengikuti prinsip **Clean Architecture** dan **Separation of Concerns (SoC)**, modul ini **hanya mengekspor `PRODUCT_CONTRACT`** (8 method) untuk kebutuhan lintas modul (`OrderModule` dan `WishlistModule`) tanpa pernah mengekspor `ProductPrismaService` atau service internalnya secara langsung.

---

## 2. Cakupan Sub-Domain (Bounded Context)

```mermaid
flowchart TD
    subgraph CatalogModule ["Product Catalog Module (Merchandising Bounded Context)"]
        PROD["Products, Variants & Soft Delete<br/>(ProductCatalogService + ProductPresenter)"]
        DISC["Discovery, Search & Sovereignty<br/>(12 Sorts, ILIKE Search, LRU/TTL catalogCache 30s/15s)"]
        CAT["3-Level Category Hierarchy<br/>(CategoriesController & CategoriesService)"]
        BAN["Banners, Promos & CTR<br/>(BannersController + cachedActiveBanners 60s)"]
        MEDIA["Decoupled Product & Banner Media<br/>(ProductMediaController + Banner Upload)"]
        SYNC["Async Inventory, ShopName & Cache Sync<br/>(ProductEventListener — 8 Events)"]
    end

    CLIENT["B2C Storefront / Mobile RN /<br/>Vendor Seller Center / Admin Panel"] -->|"HTTPS /api/v1/*"| CatalogModule
    ORDER["Order & Wishlist Modules"] -->|"PRODUCT_CONTRACT (8 Methods)"| CatalogModule
    CatalogModule -->|"VENDOR_CONTRACT & ShopAuditPublisher"| VENDOR["Vendor Module"]
    UPSTREAM["Order, Review & Vendor Modules"] -->|"Events: review.rating.updated,<br/>parent_order.created, suborder.*, vendor.shop.updated"| SYNC
    CatalogModule -.->|"Orphan Events: product.*"| EE["EventEmitter2"]
    MEDIA -->|"PRODUCT_FILE_GATEWAY_TOKEN"| FG["File Gateway :8001<br/>(MinIO / WebP / Video Multipart)"]
    CatalogModule -->|"Prisma 7 (@prisma/adapter-pg)"| PG[("PostgreSQL 16<br/>DB: larisin_products<br/>Pool: min 1 / max 6")]
```

| Sub-Domain | Controller / Komponen Utama | Tanggung Jawab Inti |
|---|---|---|
| **Products, Variants & Audit** | `ProductCatalogController`, `AdminProductsController`, `ProductCatalogService`, `ProductPresenter` | CRUD produk multi-toko, validasi status toko via `VENDOR_CONTRACT`, varian dinamis JSON (diff/upsert non-destruktif `P1-5`), moderasi produk admin (`isGlobalOnly: true`), soft delete (`deletedAt`), atribusi staf (8 kolom), dan `ShopAuditPublisher` |
| **Discovery, Search & Sovereignty** | `ProductCatalogController`, `ProductCatalogService` | Listing publik (12 `SortOption`, koleksi virtual `_deals`/`_featured_products`/`_trending_products`/`_new_arrivals`, ekspansi kategori 3 level), pencarian `ILIKE`, *Vendor Sovereignty* berbasis JWT murni (`statusCounts`), dan `LruTtlCache` (`catalogCache`) |
| **3-Level Category Hierarchy** | `CategoriesController`, `CategoriesService` | Pohon kategori hingga 3 tingkat (`/categories/tree`), daftar datar, dan CRUD kategori admin (`category:manage`, `isGlobalOnly: true`, `onDelete: Restrict`) |
| **Banners, Promos & CTR** | `BannersController`, `BannersService` | Serving banner aktif & terjadwal (cache 60s), pelacakan klik (`204`), CRUD admin + `next-sequence` + *Active Sequence Collision Guard*, serta reorder atomik `PATCH /admin/banners/:id/sequence` berbasis `pg_advisory_xact_lock(735202601)` (`P2-4 FIXED`) |
| **Decoupled Media Pipeline** | `ProductMediaController`, `BannersController`, `FileUploaderService` | Unggah foto & video multipart produk (`products/:id/media/*`) serta unggah banner desktop/mobile (`admin/banners/media`) ke File Gateway (`PRODUCT_FILE_GATEWAY_TOKEN`) dengan `MediaUploadRateLimiter` |
| **Contract & Event Sync** | `ProductContractImpl`, `ProductEventListener` | Melayani 8 method `PRODUCT_CONTRACT` (termasuk `reserveStockAtomic`/`releaseStockAtomic` `P0-5`) bagi `OrderModule`/`WishlistModule` serta menyinkronkan rating, `totalSold`, `stock`, `shopName`, & invalidasi `catalogCache` dari 8 event `EventEmitter2` |

---

## 3. Spesifikasi Teknis Aktual (Code-Verified)

```yaml
Subsystem: Product Catalog Module (Products, Variants, Categories, Banners & Discounts)
Framework: NestJS 12 (Fastify Adapter, @fastify/multipart 50MB) + TypeScript 6
Package Manager: pnpm | Linter: oxlint
Test Runner: Node.js Native Test Runner (npx.cmd tsx --test / npx tsx --test)
Port HTTP: PORT=8010 (.env.example) | Fallback 8000 (src/main.ts)
Global Prefix: /api/v1
Database: PostgreSQL 16 (Dedicated DB: larisin_products, Schema: public)
Database Env & Pool: PRODUCT_DATABASE_URL (DB_POOL_MAX_PRODUCT_CATALOG=6, DB_POOL_MIN_PRODUCT_CATALOG=1)
ORM: Prisma Client v7 (@prisma/adapter-pg, output: @prisma/client-product-catalog)
Relational Models: 5 Tables (Category, Product, ProductImage, ProductVariant, Banner), 1 Enum (BannerStatus)
Migrations: Tidak ada folder migrations/ (menggunakan prisma db push)
Seeding: scripts/seed/seed-product.ts (44 kategori, 5 hero banners, ~480 produk di 30 toko)
Caching Engine: In-Memory ONLY (bounded LruTtlCache max 200, per-entry TTL [30s public / 15s vendor] + cachedActiveBanners [60s]); 0 Redis key langsung
Rate Limiting: Shared ApiRateLimitGuard (public_read 240/60s, mutation 90/60s; /promos/:id/click terkena transactional_write 30/60s)
Scheduled Jobs (@Cron): 0 | WebSocket Gateways: 0
Search Engine Aktual: Prisma contains (ILIKE) pada name & description (search_vector hanya placeholder skema)
Inter-Module Communication:
  - Exported Sync: PRODUCT_CONTRACT (8 methods -> dipanggil OrderModule & WishlistModule) + pure helper isProductPurchasable()
  - Consumed Sync: VENDOR_CONTRACT (getShopById), ShopAuditPublisher, FileGatewayModule ('PRODUCT_FILE_GATEWAY_TOKEN')
  - Async Events: 3 Emitted Orphan (product.created/updated/deleted), 3 Internal Cache Events (category.created/updated/deleted), 5 External Listened (review.rating.updated, suborder.completed, parent_order.created, suborder.cancelled, vendor.shop.updated)
Standard Response: ResponseInterceptor & GlobalExceptionFilter
```

---

## 4. Quickstart 5 Menit untuk Junior Developer

Untuk menjalankan `product-catalog-module` beserta 44 kategori, 5 hero banner, dan ~480 produk demo di mesin lokal:

1. Pastikan `.env` memuat `PRODUCT_DATABASE_URL`, `DB_POOL_MAX_PRODUCT_CATALOG=6`, `DB_POOL_MIN_PRODUCT_CATALOG=1`, `FILE_GATEWAY_BASE_URL`, dan `PRODUCT_FILE_GATEWAY_TOKEN`.
2. Jalankan instalasi, generate Prisma Client, sinkronisasi skema database katalog, seeding data demo, dan jalankan server monolith:

```bash
cd larisin-monolith
pnpm install
pnpm run prisma:generate
pnpm exec prisma db push --schema=src/prisma/product-catalog/schema.prisma
pnpm run seed -- --only=product
pnpm run start:dev
```

3. Verifikasi endpoint publik katalog produk, pohon kategori 3-level, dan banner aktif:

```bash
curl -s "http://localhost:8010/api/v1/products?page=1&limit=3" | head -c 400
curl -s "http://localhost:8010/api/v1/categories/tree" | head -c 300
curl -s "http://localhost:8010/api/v1/banners" | head -c 300
```

> [!NOTE] Security & Operations
> Status kontrol keamanan dan keterbatasan yang masih terbuka dipelihara pada [Security Controls & Backlog](./40-security/security-controls.md). Periksa dokumen tersebut sebelum rilis; landing page ini tidak mempertahankan daftar temuan historis yang sudah berubah.

---

## 5. Jalur Membaca Sesuai Peran (Reader Pathways)

| Peran Anda | Urutan Dokumen yang Disarankan | Estimasi Waktu |
|---|---|---|
| **Junior Backend Developer (Baru Bergabung)** | [Arsitektur](./00-overview/architecture.md) → [Glosarium](./00-overview/glossary.md) → [ERD & Kamus Data](./10-data-model/erd-and-data-dictionary.md) → [Setup Lokal](./50-guides/local-setup-and-configuration.md) → [Common Pitfalls](./50-guides/common-pitfalls.md) | 45 menit |
| **Backend Engineer (Fitur Katalog / Stok / Banner)** | [Product Lifecycle](./20-business-flows/product-lifecycle-and-audit.md) → [Discovery & Sovereignty](./20-business-flows/catalog-discovery-search-and-sovereignty.md) → [Rating & Inventory Sync](./20-business-flows/rating-and-inventory-sync.md) → [Banner Management & Ordering](./20-business-flows/banner-management-and-ordering.md) → [Internal Contract & Events](./30-api-reference/internal-contract-and-events.md) | 50 menit |
| **Frontend Engineer (B2C Web & Mobile RN)** | [API Overview](./30-api-reference/README.md) → [B2C Catalog & PDP UX](./60-frontend-integration/b2c-catalog-and-pdp-ux.md) → [B2C SEO, OG & Social Sharing](./60-frontend-integration/b2c-seo-og-and-social-sharing.md) → [Mobile Catalog & Flash Sale](./60-frontend-integration/mobile-catalog-and-flash-sale.md) | 40 menit |
| **Frontend Engineer (B2B Vendor & Admin Portal)** | [B2B Vendor Catalog & Promo UI](./60-frontend-integration/b2b-vendor-catalog-and-promo-ui.md) → [B2B Admin Banner & Category UI](./60-frontend-integration/b2b-admin-banner-and-category-ui.md) → [Banners & Promos API](./30-api-reference/banners-and-promos.md) | 35 menit |
| **Security, SRE & QA Engineer** | [Permission Catalog](./40-security/permission-catalog.md) → [Security Controls & Backlog](./40-security/security-controls.md) → [Data Privacy & Runbooks](./40-security/data-privacy-and-operations.md) → [Testing Strategy](./50-guides/testing.md) | 45 menit |
| **Tech Lead & Software Architect** | [Arsitektur](./00-overview/architecture.md) → [Caching & Redis Keys](./10-data-model/caching-and-redis-keys.md) → [Indeks ADR](./90-decisions/README.md) → [Histori & Benchmark](./99-history/README.md) | 30 menit |

---

## 6. Indeks Lengkap Dokumentasi (`product-catalog-module/` — 46 File)

### Root Modul (3 File)

- [README.md](./README.md) — Landing page, spesifikasi code-verified, quickstart, dan indeks penuh.
- [CHANGELOG.md](./CHANGELOG.md) — Log versi dokumentasi dan rekonsiliasi kode aktual.
- [MIGRATION-MAP.md](./MIGRATION-MAP.md) — Peta audit konsolidasi 45 kelompok/file dokumen legacy `docs/`.

### 00-overview — Arsitektur & Glosarium (2 File)

- [architecture.md](./00-overview/architecture.md) — Mental model, diagram C4 Container & Component, pipeline HTTP, dan batas kegagalan.
- [glossary.md](./00-overview/glossary.md) — Kamus 26+ istilah merchandising, varian JSON, caching, banner, dan UX 2026.

### 10-data-model — Database, Indeks & Caching (2 File)

- [erd-and-data-dictionary.md](./10-data-model/erd-and-data-dictionary.md) — ERD Mermaid 5 tabel & 1 enum, 17 indeks aktual, PII UU PDP, pool DB, dan isi seed.
- [caching-and-redis-keys.md](./10-data-model/caching-and-redis-keys.md) — Realita 0 key Redis langsung, in-memory `catalogCache` & `cachedActiveBanners`, benchmark Autocannon, dan `ApiRateLimitGuard`.

### 20-business-flows — Alur Bisnis End-to-End (7 File)

- [product-lifecycle-and-audit.md](./20-business-flows/product-lifecycle-and-audit.md) — Create, Update, Soft Delete, atribusi staf, dan `ShopAuditPublisher`.
- [catalog-discovery-search-and-sovereignty.md](./20-business-flows/catalog-discovery-search-and-sovereignty.md) — Listing, 12 `SortOption`, `ILIKE` search, PDP, dan *Vendor Sovereignty*.
- [flash-sale-and-discounts.md](./20-business-flows/flash-sale-and-discounts.md) — *Mobile-Only Flash Sale*, logika `isFlashSale`, tier diskon, dan audit diskon admin.
- [category-hierarchy-management.md](./20-business-flows/category-hierarchy-management.md) — Pohon kategori 3-level, CRUD admin, dan bahaya `onDelete: Cascade`.
- [banner-management-and-ordering.md](./20-business-flows/banner-management-and-ordering.md) — Serving banner aktif/terjadwal, CTR, CRUD admin, dan `[Planned / RFC v1.0]` urutan `▲/▼`.
- [product-and-banner-media.md](./20-business-flows/product-and-banner-media.md) — Upload media produk & banner terpisah ke File Gateway serta peringatan P0.
- [rating-and-inventory-sync.md](./20-business-flows/rating-and-inventory-sync.md) — 4 handler `ProductEventListener`, `PRODUCT_CONTRACT` stok, dan celah *overselling*.

### 30-api-reference — Referensi API & Kontrak Internal (7 File)

- [README.md](./30-api-reference/README.md) — Amplop standar, rate limit, `MappedProduct`, dan indeks 5 controllers / 31+ routes.
- [products-and-search.md](./30-api-reference/products-and-search.md) — 11 rute `ProductCatalogController` + `GET /admin/products/discounts` & 5 DTO.
- [categories.md](./30-api-reference/categories.md) — 6 rute `CategoriesController` & struktur tree 3-level.
- [banners-and-promos.md](./30-api-reference/banners-and-promos.md) — 10 handler `BannersController` (termasuk alias) & kontrak `[Planned / RFC v1.0]`.
- [media-uploads.md](./30-api-reference/media-uploads.md) — 3 rute `ProductMediaController` + `POST /admin/banners/media` & upstream File Gateway.
- [error-codes.md](./30-api-reference/error-codes.md) — Katalog `ErrorCode`, raw Prisma/NestJS exceptions, kode planned RFC, dan aksi UI.
- [internal-contract-and-events.md](./30-api-reference/internal-contract-and-events.md) — 8 method `PRODUCT_CONTRACT`, pemanggil lintas modul, 6 orphan events, dan 4 listened events.

### 40-security — Keamanan, RBAC & Operasional (3 File)

- [permission-catalog.md](./40-security/permission-catalog.md) — Matriks 5 controller, 6 global & 5 tenant permissions, Strict Portal Segregation, dan 4 temuan P0.
- [security-controls.md](./40-security/security-controls.md) — Pertahanan berlapis & tabel lengkap *Security & Tech Debt Backlog (P0–P3 — 23 temuan)*.
- [data-privacy-and-operations.md](./40-security/data-privacy-and-operations.md) — Matriks PII UU PDP, SLI/SLO, dan 4 Production Runbooks.

### 50-guides — Panduan Praktis Developer (5 File)

- [local-setup-and-configuration.md](./50-guides/local-setup-and-configuration.md) — Konfigurasi `.env`, Prisma push, `seed-product.ts`, dan smoke test lokal.
- [protecting-a-catalog-endpoint.md](./50-guides/protecting-a-catalog-endpoint.md) — 5 resep TypeScript menutup celah P0/P1 pada media, sovereignty, banner, status DTO, dan URL.
- [integrating-product-contract-and-events.md](./50-guides/integrating-product-contract-and-events.md) — Konsumsi `PRODUCT_CONTRACT`, reservasi stok atomik, fix audit payload, dan cache invalidation.
- [testing.md](./50-guides/testing.md) — Suite 63+ unit test aktual (`node:test`), panduan `npx.cmd tsx --test` & `oxlint`, template unit test, dan 16-case QA Matrix.
- [common-pitfalls.md](./50-guides/common-pitfalls.md) — 12 jebakan fatal Katalog, Stok & Banner (*Bad vs Good*).

### 60-frontend-integration — Integrasi Frontend Web, B2B & Mobile (5 File)

- [b2c-catalog-and-pdp-ux.md](./60-frontend-integration/b2c-catalog-and-pdp-ux.md) — Hero Carousel Smart Aspect-Aware, Fallback 3-slide, Mega Menu, `/promo`, PDP varian, & `SafeImage`.
- [b2c-seo-og-and-social-sharing.md](./60-frontend-integration/b2c-seo-og-and-social-sharing.md) — PDP SEO, Dual-Format `/api/og-image?variant=product` (`800×800` JPEG), Polymorphic Share + QR PNG.
- [b2b-vendor-catalog-and-promo-ui.md](./60-frontend-integration/b2b-vendor-catalog-and-promo-ui.md) — `remote-vendor` Seller Center, editor varian JSON, Vendor Sovereignty, & `/promotions` 3-tab.
- [b2b-admin-banner-and-category-ui.md](./60-frontend-integration/b2b-admin-banner-and-category-ui.md) — `remote-admin` kategori, diskon admin, banner management, & `[Planned / RFC v1.0]` `<BannerSequenceCell />`.
- [mobile-catalog-and-flash-sale.md](./60-frontend-integration/mobile-catalog-and-flash-sale.md) — React Native *Mobile-Only Flash Sale* (`FlashSaleSection`, `/flash-sale`), PDP & banner CTR.

### 90-decisions — Architecture Decision Records (8 File)

- [README.md](./90-decisions/README.md) — Indeks 7 ADR `product-catalog-module` (6 `accepted` + 1 `proposed`).
- [ADR-0001-product-contract-and-presenter-boundary.md](./90-decisions/ADR-0001-product-contract-and-presenter-boundary.md) — Batas `PRODUCT_CONTRACT` & pemetaan murni `ProductPresenter`.
- [ADR-0002-in-memory-catalog-cache-and-composite-indexes.md](./90-decisions/ADR-0002-in-memory-catalog-cache-and-composite-indexes.md) — In-memory caching + 13 indeks komposit untuk hot path katalog.
- [ADR-0003-ilike-search-and-tsvector-schema-placeholder.md](./90-decisions/ADR-0003-ilike-search-and-tsvector-schema-placeholder.md) — Pencarian `ILIKE` aktif & `search_vector` sebagai *placeholder* FTS masa depan.
- [ADR-0004-mobile-only-flash-sale-and-web-promo-exclusivity.md](./90-decisions/ADR-0004-mobile-only-flash-sale-and-web-promo-exclusivity.md) — Eksklusivitas kanal *Mobile-Only Flash Sale* vs Web `/promo`.
- [ADR-0005-soft-delete-and-staff-attribution-denormalization.md](./90-decisions/ADR-0005-soft-delete-and-staff-attribution-denormalization.md) — Soft delete produk, atribusi 8 kolom staf, dan denormalisasi `shopName`.
- [ADR-0006-decoupled-media-upload-and-smart-aspect-hero.md](./90-decisions/ADR-0006-decoupled-media-upload-and-smart-aspect-hero.md) — Unggah media terpisah ke File Gateway & rendering Smart Aspect-Aware Hero.
- [ADR-0007-planned-banner-sequence-ordering-advisory-lock.md](./90-decisions/ADR-0007-planned-banner-sequence-ordering-advisory-lock.md) — `[Proposed]` Pengurutan banner `▲/▼` dengan `pg_advisory_xact_lock(735202601)`.

### 99-history — Histori Migrasi, Benchmark & Audit (4 File)

- [README.md](./99-history/README.md) — Indeks 3 rekaman historis `product-catalog-module`.
- [2026-monolith-migration-product-catalog.md](./99-history/2026-monolith-migration-product-catalog.md) — Migrasi Product Catalog Service ke Modular Monolith & refaktor `EventEmitter2`.
- [2026-catalog-performance-benchmark-and-banner-pagination.md](./99-history/2026-catalog-performance-benchmark-and-banner-pagination.md) — Hasil benchmark Autocannon (121 → 446 req/s) & evolusi paginasi banner vendor.
- [2026-promo-banner-ordering-rfc-and-security-audit.md](./99-history/2026-promo-banner-ordering-rfc-and-security-audit.md) — Status RFC `promo-banner-ordering-2026` & baseline audit keamanan P0–P3 per 2026-11-24.
