---
title: Changelog Product Catalog Module, Merchandising & Banner Engine
module: product-catalog-module
doc_type: reference
status: stable
owner: "@team-catalog"
last_reviewed: 2026-12-05
source_of_truth:
  - docs-project/product-catalog-module/README.md
  - docs-project/product-catalog-module/MIGRATION-MAP.md
---

# Changelog: Product Catalog Module, Merchandising & Banner Engine

Semua perubahan penting pada spesifikasi dokumentasi dan arsitektur `product-catalog-module` dicatat pada berkas ini mengacu pada [Keep a Changelog](https://keepachangelog.com/id/1.1.0/).

---

## [2026.2-Wave3-DocsSync] - 2026-12-05

### Changed (Full Documentation-to-Code Reconciliation)

- **API Reference (`30-api-reference/products-and-search.md`)**: Menghapus seluruh blok `[!WARNING]` usang yang sudah diperbaiki (`P0-3`, `P0-4`, `P1-1`, `P1-5`, `P2-5`, `P2-6`, `SYNC-01`..`SYNC-06`, `HARDEN-BE-04`), memperbarui jumlah endpoint `AdminProductsController` menjadi **3 endpoint** (`discounts`, `PATCH /:id/status`, `DELETE /:id` dengan `isGlobalOnly: true`), menyelaraskan contoh respons `GET /admin/products/discounts` ke envelope standar `{ data: MappedProduct[], meta }`, dan memverifikasi `weight ?? 300`.
- **Business Flows & Caching (`20-business-flows/catalog-discovery-search-and-sovereignty.md`, `10-data-model/caching-and-redis-keys.md`)**: Menyelaraskan sequence diagram ke ekspansi kategori 3 level (`L1 → L2 → L3`), aturan strict `isAuthorizedShopCatalogReader()`, baris `sortBy` untuk `discount_desc`, plafon harga runtime `@IsWithinCatalogPriceCeiling()`, kunci cache delimiter-safe `JSON.stringify([...])`, serta invalidasi event `vendor.shop.updated` (`P2-7`).
- **Frontend & Mobile Integration (`60-frontend-integration/mobile-catalog-and-flash-sale.md`, `b2c-catalog-and-pdp-ux.md`)**: Menyelaraskan panduan integrasi `mobile-larisin-code` pasca produksi Wave 3/3.5 (modul `src/features/search`, `<SideDrawer />`, `http` + `AbortSignal`, `FlashList` v2 adaptive grid, `MAX_CATALOG_PAGE = 10_000`, `trackBannerClick` PATCH `/banners/:id/click`) serta menghapus peringatan 1-level kategori lama di dokumen B2C.
- **Security & Testing (`40-security/security-controls.md`, `50-guides/testing.md`)**: Menghapus klaim lama `0 berkas *.spec.ts` dan `FAIL (Open)` pada matriks QA `CAT-01`..`CAT-16`, menyelaraskan ke kondisi terverifikasi **16 / 16 PASS** & **72 / 72 automated unit tests PASS** (`product-catalog` 68 + `media-upload-rate-limiter` 4), `typecheck` 0 error, `oxlint --type-aware` 0 error, serta status `FIXED` untuk `P2-4`.

## [2026.2-Wave2.5] - 2026-12-05

### Fixed & Hardened

- **`AUDIT-01` (Isomorphic Rich-Text Sanitization)**: Memisahkan sanitasi HTML dari kebijakan query katalog dan mengganti regex denylist dengan tokenizer allowlist deterministik untuk menolak atribut non-allowlist, URI berbahaya, blok aktif, serta tag malformed pada backend.
- **`AUDIT-02` (Runtime Price Ceiling)**: Menilai plafon harga dari konfigurasi aktif pada setiap validasi DTO dan membatasi `VariantDto.priceOffset` pada rentang yang aman.
- **`AUDIT-07` (Documentation Drift)**: Memperbarui jumlah sort, detail cache LRU/TTL, plafon harga runtime, urutan filter, versi/review landing page, serta menghapus peringatan P0 historis yang sudah usang dari README katalog.
- **`POLISH-01` (HTML5 Sanitizer Edge Cases)**: Menghapus isi raw-text meski tag memakai sintaks self-closing, memperlakukan `<embed>` sebagai void element, dan membersihkan nested dangerous tag asimetris secara fixed-point.
- **Flow/API Documentation Sync**: Menyelaraskan referensi query katalog, paginasi kategori, harga varian, sanitizer HTML SSR/CSR, dan batas harga dengan implementasi aktif.

## [2026.2-Wave2] - 2026-12-05

### Fixed & Hardened (Wave 2 Re-Audit: `HARDEN-BE-01` s/d `HARDEN-BE-04`)

- **`HARDEN-BE-01` (CI Lint Green)**: Menambahkan prefix `void` pada `describe`/`it` di `media-upload-rate-limiter.service.spec.ts` sehingga `pnpm run lint` (`oxlint --type-aware`) lulus dengan `0` error.
- **`HARDEN-BE-02` (`FindProductsDto` Hardening)**: Menegakkan `@IsInt()` + `@Max(10_000)` pada `page`, `@IsInt()` pada `limit`, `@Max(1_000_000_000)` pada `minPrice`/`maxPrice`, transform anti empty-string coercion (`?maxPrice=` → `undefined`, `?page=` → `1`), *allowlist* pada `sortBy`/`sortOrder`/`status` (anti *cache eviction DoS*), serta penyelarasan transform boolean `inStock`.
- **`HARDEN-BE-03` (Cache Integrity & Strict Multi-Tenant RBAC)**: Mengganti `buildCatalogCacheKey` dari `.join('|')` ke `JSON.stringify([...])` dengan kanonikalisasi alias `sortBy`/`sortOrder`, serta membatasi fallback legacy `userContext.shopId` di `isAuthorizedShopCatalogReader` hanya bila `tenant_permissions` kosong.
- **`HARDEN-BE-04` (Autocomplete Query Performance & Determinism)**: Memangkas over-fetch `variants` & seluruh foto pada `ProductCatalogService.search()` menjadi `images: { take: 1, orderBy: { createdAt: 'asc' } }`, proyeksi `category` ringkas, dan ranking deterministik `[{ totalSold: 'desc' }, { ratingScore: 'desc' }, { createdAt: 'desc' }]`, plus `orderBy: { createdAt: 'asc' }` pada `images` di listing/related/discounts.
- **Phase 2 End-to-End Hardening (RBAC Diskon, Dynamic Price Ceiling & Zero-Dependency XSS Defense)**:
  - Penegakan izin `promotion:manage` pada `ProductCatalogService.create()` (`discountPercent > 0`) dan `update()` (perubahan `discountPercent`) untuk *Separation of Duties* peran `Operasional Gudang`.
  - Konfigurasi plafon harga dinamis `resolveMaxCatalogPrice()` melalui env `MAX_CATALOG_PRICE` (default aman `1_000_000_000`) diterapkan konsisten pada `FindProductsDto`, `CreateProductDto`, dan `UpdateProductDto`.
  - Sanitasi HTML *zero-dependency* `sanitizeProductDescriptionHtml()` pada persistensi deskripsi produk (dipasangkan dengan allowlist `DOMParser` di B2B Admin/Vendor & B2C PDP).

---

## [2026.1-LTS] - 2026-11-24

### Added

- Pembangunan struktur dokumentasi lengkap `docs-project/product-catalog-module/` (**46 file**) mengikuti kerangka *Diátaxis* dan *gold-template* 6 modul sebelumnya (`user-module/` s/d `blog-module/`).
- Konsolidasi dan pemetaan **45 kelompok/file dokumen legacy** dari `larisin-monolith/docs/` melalui [MIGRATION-MAP.md](./MIGRATION-MAP.md) (termasuk 7 dokumen inti `docs/product-catalog-module/*`, 14 berkas RFC `docs/promo-banner-ordering-2026/*`, `BENCHMARK_DAN_AUDIT_API_PROBLEM.md`, `migration-plans/plan-product.md`, dan 20+ dokumen lintas modul & arsip).
- Dokumentasi *code-verified* untuk seluruh **17 file kode sumber** di `src/modules/product-catalog/`, **5 controller classes / 31+ routes & aliases**, **5 model Prisma** & **1 enum** (`src/prisma/product-catalog/schema.prisma`), **`PRODUCT_CONTRACT`** (8 method), **4 listened events**, **6 orphan emitted events**, **in-memory `catalogCache` & `cachedActiveBanners`**, **0 direct Redis keys**, dan **0 `@Cron`**.
- Penyertaan spesifikasi *promotion-ready* **`[Planned / RFC v1.0]`** untuk blueprint `promo-banner-ordering-2026` (`PATCH /api/v1/admin/banners/:id/sequence`, `pg_advisory_xact_lock`, `<BannerSequenceCell />`, `ADR-0007` berstatus `proposed`) yang dapat langsung dipromosikan menjadi stabil hanya dengan menghapus label status saat implementasi selesai.
- Penambahan 5 panduan integrasi frontend (B2C Catalog/PDP, B2C SEO/OG/Share, B2B Vendor Catalog/Promo, B2B Admin Banner/Category, dan Mobile RN Flash Sale), 4 Production Runbooks pada [40-security/data-privacy-and-operations.md](./40-security/data-privacy-and-operations.md), 7 ADR MADR 4.0, dan 3 rekaman histori.

### Changed

- **Rekonsiliasi Penuh terhadap Kode Aktual (`src/modules/product-catalog/`, `src/prisma/product-catalog/schema.prisma`, `scripts/seed/seed-product.ts`)**:
  - Menghilangkan seluruh kontradiksi era microservice (port `3002`, gRPC `50052`, Kong, DB lama, env token lama, Multer 8 berkas + `batch-delete`, `ThrottlerModule`, serta kerusakan teks *find-and-replace*) dan menggantinya dengan realita Modular Monolith (NestJS 12 Fastify, Prisma 7, DB `larisin_products`, `PRODUCT_DATABASE_URL`, `DB_POOL_MAX_PRODUCT_CATALOG=6`, `PRODUCT_FILE_GATEWAY_TOKEN`, soft delete, `ACTIVE_VERIFIED` & `ACTIVE_BASIC`).
  - Meluruskan mitos caching & pencarian: **0 Redis key langsung** (memakai in-memory `Map` 30s/15s + single-slot banner 60s) dan pencarian memakai Prisma `contains` (`ILIKE`) sementara kolom `search_vector` hanya *placeholder* skema.
  - Memisahkan secara tegas 31+ rute aktif dari kontrak `[Planned / RFC v1.0]` `promo-banner-ordering-2026`.
- Menambahkan blok `> [!WARNING] Implementation Note` secara jujur untuk seluruh **23 temuan *security gap*, bug, & *technical debt* (P0–P3)**: 3 rute `ProductMediaController` tanpa `@UseGuards`, Vendor Banner Takeover via `promotion:manage`, bypass *Vendor Sovereignty* lewat header `X-Shop-Id`, *stock overselling race condition* & stok varian diabaikan, bypass `ValidationPipe` di `PATCH /products/:id/status`, kebocoran `GET /banners?status=INACTIVE`, `CreateBannerDto.description` Prisma 500, `ShopAuditPublisher` payload mismatch, destructive `Category → Product` cascade, `update()` abaikan `categoryId`, *cache key collision* `catalogCache`, dan 0 file `*.spec.ts`.
