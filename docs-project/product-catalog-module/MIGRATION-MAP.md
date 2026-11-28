---
title: Peta Migrasi Dokumentasi Legacy Product Catalog Module
module: product-catalog-module
doc_type: reference
status: stable
owner: "@team-catalog"
last_reviewed: 2026-11-24
source_of_truth:
  - docs-project/product-catalog-module/README.md
  - src/modules/product-catalog/product-catalog.module.ts
---

# Peta Migrasi Dokumentasi Legacy (`docs/` → `docs-project/product-catalog-module/`)

Dokumen ini merupakan tabel audit lengkap yang memetakan **45 kelompok/file dokumen legacy** terkait katalog produk, varian, kategori, banner/promo, diskon, stok, dan benchmark yang tersebar di folder lama `larisin-monolith/docs/` menuju struktur baru yang rapi dan *code-verified* di `larisin-monolith/docs-project/product-catalog-module/`.

> [!NOTE]
> Folder legacy `larisin-monolith/docs/` **tidak dihapus atau dimodifikasi** dalam migrasi ini agar arsip historis tetap utuh. Mulai rilis **2026.1-LTS**, seluruh pemeliharaan dokumentasi aktif dilakukan **eksklusif** di `larisin-monolith/docs-project/product-catalog-module/`.

---

## 1. Legenda Status Migrasi

| Status | Arti |
|---|---|
| **Consolidated & Upgraded** | Materi valid disatukan, ditulis ulang agar 100% cocok dengan kode aktual NestJS 12 Fastify + Prisma 7, dan seluruh mitos/kerusakan lama dikoreksi total. |
| **Planned / RFC Integrated** | Spesifikasi RFC yang belum dieksekusi di kode diintegrasikan siap-pakai di bawah label eksplisit `[Planned / RFC v1.0]` sehingga cukup menghapus label status saat fitur selesai. |
| **Archived to History** | Konteks migrasi, benchmark masa lalu, atau ringkasan RFC dirangkum sebagai rekaman historis permanen di `99-history/`. |
| **Extracted to ADR** | Keputusan arsitektur inti diekstraksi ke format **MADR 4.0** di `90-decisions/`. |
| **Link Only (Legacy Caveat)** | Dokumen onboarding / era polyrepo yang tetap berada di arsip lama; dokumen baru mencatat koreksi atas istilah microservice usang. |
| **Cross-Module Reference** | Materi utama dimiliki modul lain atau platform-wide, sedangkan irisan `product-catalog-module` diserap ke dokumen terkait. |

---

## 2. Tabel Audit 45 Kelompok/File Dokumen Legacy

### A. Dokumen Primer `docs/product-catalog-module/` (7 File)

| # | Dokumen Legacy (`larisin-monolith/docs/...`) | Status | Target di `docs-project/product-catalog-module/` | Koreksi Penting terhadap Kode Aktual |
|---|---|---|---|---|
| 1 | `product-catalog-module/README.md` | Consolidated & Upgraded | [README.md](./README.md) | Menghapus klaim port lama, DB lama, Redis, FTS aktif, Multer 8 berkas, dan 4 broken links. |
| 2 | `product-catalog-module/00-overview.md` | Consolidated & Upgraded + Extracted to ADR | [00-overview/architecture.md](./00-overview/architecture.md), [00-overview/glossary.md](./00-overview/glossary.md), [ADR-0001](./90-decisions/ADR-0001-product-contract-and-presenter-boundary.md), [ADR-0003](./90-decisions/ADR-0003-ilike-search-and-tsvector-schema-placeholder.md) | Meluruskan izin `ACTIVE_VERIFIED` + `ACTIVE_BASIC`, `ApiRateLimitGuard`, dan menghapus korupsi teks broker/gRPC. |
| 3 | `product-catalog-module/01-database-schema.md` | Consolidated & Upgraded | [10-data-model/erd-and-data-dictionary.md](./10-data-model/erd-and-data-dictionary.md), [10-data-model/caching-and-redis-keys.md](./10-data-model/caching-and-redis-keys.md) | Menambahkan 9 kolom hilang (`ratingScore` + 8 kolom audit staf/promo), 7 indeks komposit baru, dan mengganti 4 key Redis fiktif dengan in-memory cache aktual. |
| 4 | `product-catalog-module/02-business-flows.md` | Consolidated & Upgraded | Seluruh 7 file di `20-business-flows/` & [60-frontend-integration/b2c-catalog-and-pdp-ux.md](./60-frontend-integration/b2c-catalog-and-pdp-ux.md) | Menyelesaikan kontradiksi soft vs hard delete, menghapus klaim Multer & `batch-delete`, meluruskan 4 event listener aktual, dan menyerap penuh spesifikasi Hero Smart Aspect-Aware & Social Share. |
| 5 | `product-catalog-module/03-api-reference.md` | Consolidated & Upgraded | Seluruh 7 file di `30-api-reference/` | Meluruskan rute `ProductMediaController`, menambah `/categories/tree`, meluruskan `product:read_all` & raw shape `/admin/products/discounts`, amplop `ResponseInterceptor`, serta 8 method `PRODUCT_CONTRACT`. |
| 6 | `product-catalog-module/04-implementation-guide.md` | Consolidated & Upgraded | Seluruh 5 file di `50-guides/` | Membuang seluruh korupsi *find-and-replace*, link absolut lama, dan pola Multer; menyelaraskan ke `PRODUCT_DATABASE_URL`, `PRODUCT_FILE_GATEWAY_TOKEN`, dan `presenter/product.presenter.ts`. |
| 7 | `product-catalog-module/05-flash-sale-and-discounts.md` | Consolidated & Upgraded + Extracted to ADR | [20-business-flows/flash-sale-and-discounts.md](./20-business-flows/flash-sale-and-discounts.md), [60-frontend-integration/mobile-catalog-and-flash-sale.md](./60-frontend-integration/mobile-catalog-and-flash-sale.md), [ADR-0004](./90-decisions/ADR-0004-mobile-only-flash-sale-and-web-promo-exclusivity.md) | Mempertahankan penuh kebijakan *Mobile-Only Flash Sale* & meluruskan `GET /categories` (1-level) vs `/categories/tree` (3-level). |

### B. Blueprint RFC `docs/promo-banner-ordering-2026/` (14 File — Status: Planned / RFC v1.0)

| # | Dokumen Legacy (`larisin-monolith/docs/...`) | Status | Target di `docs-project/product-catalog-module/` | Catatan Integrasi Ready-to-Promote |
|---|---|---|---|---|
| 8–13 | `promo-banner-ordering-2026/README.md`, `01-product-vision-and-features.md`, `02-user-journeys-and-business-rules.md`, `03-system-architecture-and-api-contracts.md`, `04-backend-monolith-guide.md`, `05-b2b-admin-guide.md` | Planned / RFC Integrated + Extracted to ADR | [20-business-flows/banner-management-and-ordering.md](./20-business-flows/banner-management-and-ordering.md), [30-api-reference/banners-and-promos.md](./30-api-reference/banners-and-promos.md), [30-api-reference/error-codes.md](./30-api-reference/error-codes.md), [60-frontend-integration/b2b-admin-banner-and-category-ui.md](./60-frontend-integration/b2b-admin-banner-and-category-ui.md), [ADR-0007](./90-decisions/ADR-0007-planned-banner-sequence-ordering-advisory-lock.md) | Seluruh spesifikasi kontrak, lock `pg_advisory_xact_lock`, `<BannerSequenceCell />`, dan kamus UX sudah tertuang lengkap dengan penanda `[Planned / RFC v1.0]`; saat kode dirilis cukup hapus penanda status dan ubah `ADR-0007` ke `accepted`. |
| 14–21 | `promo-banner-ordering-2026/06-implementation-roadmap-and-brief-splitting.md` & 7 file di `promo-banner-ordering-2026/briefs/*` | Archived to History | [99-history/2026-promo-banner-ordering-rfc-and-security-audit.md](./99-history/2026-promo-banner-ordering-rfc-and-security-audit.md) | Artefak eksekusi sprint 3 hari & kriteria QA; nama DB dikoreksi ke `larisin_products`. |

### C. Rencana Migrasi Monolith `docs/migration-plans/` (3 Kelompok)

| # | Dokumen Legacy (`larisin-monolith/docs/...`) | Status | Target di `docs-project/product-catalog-module/` | Koreksi Penting terhadap Kode Aktual |
|---|---|---|---|---|
| 22 | `migration-plans/plan-product.md` | Archived to History | [99-history/2026-monolith-migration-product-catalog.md](./99-history/2026-monolith-migration-product-catalog.md) | Refaktor `EventEmitter2` di `category.service.ts` selesai; mencatat bahwa guard `ProductMediaController` sempat terlewat. |
| 23 | `migration-plans/order-service/01, 04, 05` | Cross-Module Reference | [30-api-reference/internal-contract-and-events.md](./30-api-reference/internal-contract-and-events.md) | Sinkronisasi pemanggil `PRODUCT_CONTRACT` di `OrderModule`. |
| 24 | `migration-plans/plan-blog.md` | Cross-Module Reference | [30-api-reference/products-and-search.md](./30-api-reference/products-and-search.md) | Referensi hidrasi `GET /api/v1/products/:id` dari embed blog. |

### D. Dokumen Platform & Infrastruktur Akar `docs/*.md` (7 File)

| # | Dokumen Legacy (`larisin-monolith/docs/...`) | Status | Target di `docs-project/product-catalog-module/` | Koreksi Penting terhadap Kode Aktual |
|---|---|---|---|---|
| 25 | `BENCHMARK_DAN_AUDIT_API_PROBLEM.md` | Consolidated & Upgraded + Archived to History | [10-data-model/caching-and-redis-keys.md](./10-data-model/caching-and-redis-keys.md), [99-history/2026-catalog-performance-benchmark-and-banner-pagination.md](./99-history/2026-catalog-performance-benchmark-and-banner-pagination.md) | Meluruskan ukuran pool dari `4` menjadi aktual `DB_POOL_MAX_PRODUCT_CATALOG=6`. |
| 26 | `DATABASE_POOL_DAN_OPTIMASI_PERFORMA.md` | Consolidated & Upgraded | [10-data-model/erd-and-data-dictionary.md](./10-data-model/erd-and-data-dictionary.md), [40-security/data-privacy-and-operations.md](./40-security/data-privacy-and-operations.md) | Meluruskan `defaultMax: 6`, `defaultMin: 1`, `idleTimeoutMillis: 30000`. |
| 27 | `MIGRASI_MEDIA_UPLOAD_FRONTEND.md` (§3) | Consolidated & Upgraded + Extracted to ADR | [20-business-flows/product-and-banner-media.md](./20-business-flows/product-and-banner-media.md), [30-api-reference/media-uploads.md](./30-api-reference/media-uploads.md), [ADR-0006](./90-decisions/ADR-0006-decoupled-media-upload-and-smart-aspect-hero.md) | Meluruskan ketiadaan kolom `Category.iconUrl`, menambahkan rute video multipart, dan menandai P0 unguarded. |
| 28 | `api-reference-file-gateway.md` | Cross-Module Reference | [30-api-reference/media-uploads.md](./30-api-reference/media-uploads.md) | Meluruskan URL upstream `:8001` (`FILE_GATEWAY_BASE_URL`). |
| 29 | `SECURITY_RATE_LIMITING_2026.md` | Consolidated & Upgraded | [10-data-model/caching-and-redis-keys.md](./10-data-model/caching-and-redis-keys.md), [40-security/security-controls.md](./40-security/security-controls.md) | Menyoroti `/promos/:id/click` (30/m) vs `/banners/:id/click` (90/m) & absennya `MediaUploadRateLimiter`. |
| 30 | `PERMISSION_REFERENCE.md` | Consolidated & Upgraded | [40-security/permission-catalog.md](./40-security/permission-catalog.md) | Mengungkap bentrok `promotion:manage` (Vendor Banner Takeover) & dead `product:manage_all`. |
| 31 | `SEEDING_AND_MASTER_DATA_GUIDE.md` | Consolidated & Upgraded | [50-guides/local-setup-and-configuration.md](./50-guides/local-setup-and-configuration.md) | Menyelaraskan detail `seed-product.ts` (44 kategori, 5 banner, ~480 produk). |

### E. RBAC Redesign & Dokumen Lintas Modul Bernilai Tinggi (10 Kelompok)

| # | Dokumen Legacy (`larisin-monolith/docs/...`) | Status | Target di `docs-project/product-catalog-module/` | Koreksi Penting terhadap Kode Aktual |
|---|---|---|---|---|
| 32 | `rbac-redesign/00-INDEX.md` – `06-guard-architecture.md` | Cross-Module Reference | [40-security/permission-catalog.md](./40-security/permission-catalog.md) | Merangkum evolusi `product:create`/`update`/`delete` & `product:read_all`. |
| 33 | `vendor-module/05-vendor-discount-and-channel-policy.md` | Consolidated & Upgraded | [20-business-flows/flash-sale-and-discounts.md](./20-business-flows/flash-sale-and-discounts.md), [60-frontend-integration/b2b-vendor-catalog-and-promo-ui.md](./60-frontend-integration/b2b-vendor-catalog-and-promo-ui.md) | Meluruskan bahwa `ACTIVE_BASIC` juga diizinkan saat `create()` produk. |
| 34 | `vendor-module/fix-filter-promo-vendor.md` | Consolidated & Upgraded + Archived to History | [30-api-reference/banners-and-promos.md](./30-api-reference/banners-and-promos.md), [60-frontend-integration/b2b-vendor-catalog-and-promo-ui.md](./60-frontend-integration/b2b-vendor-catalog-and-promo-ui.md), [99-history/2026-catalog-performance-benchmark-and-banner-pagination.md](./99-history/2026-catalog-performance-benchmark-and-banner-pagination.md) | Terverifikasi terimplementasi di `BannersService`; meluruskan `SortOption` hanya punya `discount_desc`. |
| 35 | `vendor-module/06-vendor-staff-and-audit-flow.md` | Cross-Module Reference + Consolidated | [10-data-model/erd-and-data-dictionary.md](./10-data-model/erd-and-data-dictionary.md), [20-business-flows/product-lifecycle-and-audit.md](./20-business-flows/product-lifecycle-and-audit.md) | Memverifikasi 8 kolom atribusi staf + mencatat bug mismatch payload `ShopAuditPublisher`. |
| 36 | `vendor-module/02` & `03` | Cross-Module Reference | [30-api-reference/internal-contract-and-events.md](./30-api-reference/internal-contract-and-events.md) | Meluruskan `VENDOR_CONTRACT.getShopById()` menggantikan RPC lama. |
| 37 | `order-module/PROMO_AND_VOUCHER_SECURITY_ARCHITECTURE_2026.md` | Cross-Module Reference | [30-api-reference/internal-contract-and-events.md](./30-api-reference/internal-contract-and-events.md) | Memverifikasi `getProductsBatch` menyertakan `category.parent` untuk voucher kategori hierarkis. |
| 38 | `user-module/02` & `03` (§Wishlist) | Cross-Module Reference | [30-api-reference/internal-contract-and-events.md](./30-api-reference/internal-contract-and-events.md), [60-frontend-integration/b2c-catalog-and-pdp-ux.md](./60-frontend-integration/b2c-catalog-and-pdp-ux.md) | Memverifikasi `getPublicProductsBatch()` & `isProductPurchasable()`. |
| 39 | `review-module/fix-flow-review-product/04-rating-engine.md` | Cross-Module Reference | [20-business-flows/rating-and-inventory-sync.md](./20-business-flows/rating-and-inventory-sync.md) | Memverifikasi pemisahan `rating` (UI) vs `ratingScore` (Bayesian sort) di `ProductEventListener`. |
| 40 | `blog-module/00, 01, 02, 05` | Cross-Module Reference + Consolidated | [60-frontend-integration/b2c-seo-og-and-social-sharing.md](./60-frontend-integration/b2c-seo-og-and-social-sharing.md) | Menyerap Dual-Format `/api/og-image?variant=product` (`800×800` JPEG) & Polymorphic Share. |
| 41 | `fix-plans/fix-vendor-flow/04-b2b-seller-center-handoff.md` | Cross-Module Reference | [60-frontend-integration/b2b-vendor-catalog-and-promo-ui.md](./60-frontend-integration/b2b-vendor-catalog-and-promo-ui.md) | Menyerap langkah onboarding `FIRST_PRODUCT`. |

### F. Arsip Era Microservice, Polyrepo & Onboarding (4 Kelompok — Link Only)

| # | Dokumen Legacy (`larisin-monolith/docs/...`) | Status | Target Acuan Modern | Catatan Caveat |
|---|---|---|---|---|
| 42 | `onboarding/**` (14 file terkait product-catalog) | Link Only (Legacy Caveat) | [00-overview/architecture.md](./00-overview/architecture.md) | Contoh ajaran era microservice (Kong, gRPC, Kafka, RS256) — tidak berlaku di monolith. |
| 43 | `polyrepo-guide/*` (6 file) | Link Only (Legacy Caveat) | [30-api-reference/README.md](./30-api-reference/README.md) | Arsip repo terpisah; konsep amplop respons diserap ke `30-api-reference/README.md`. |
| 44 | `perbaikan-microservice/*` (8 file) | Link Only (Legacy Caveat) | [99-history/2026-monolith-migration-product-catalog.md](./99-history/2026-monolith-migration-product-catalog.md) | Arsip audit & kontainerisasi microservice pra-monolith. |
| 45 | `new-service-guide/*` (3 file) | Link Only (Legacy Caveat) | [00-overview/architecture.md](./00-overview/architecture.md) | Panduan scaffolding microservice lama. |
