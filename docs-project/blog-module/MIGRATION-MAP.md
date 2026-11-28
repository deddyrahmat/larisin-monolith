---
title: Peta Migrasi Dokumentasi Legacy Blog Module
module: blog-module
doc_type: reference
status: stable
owner: "@team-blog"
last_reviewed: 2026-11-24
source_of_truth:
  - docs-project/blog-module/README.md
  - src/modules/blog/blog.module.ts
---

# Peta Migrasi Dokumentasi Legacy (`docs/` → `docs-project/blog-module/`)

Dokumen ini merupakan tabel audit lengkap yang memetakan **28 kelompok/file dokumen legacy** terkait blog, artikel editorial, SEO, media upload, dan migrasi `blog-service` yang tersebar di folder lama `larisin-monolith/docs/` menuju struktur baru yang rapi dan *code-verified* di `larisin-monolith/docs-project/blog-module/`.

> [!NOTE]
> Folder legacy `larisin-monolith/docs/` **tidak dihapus atau dimodifikasi** dalam migrasi ini agar arsip historis tetap utuh. Mulai rilis **2026.1-LTS**, seluruh pemeliharaan dokumentasi aktif dilakukan **eksklusif** di `larisin-monolith/docs-project/blog-module/`.

---

## 1. Legenda Status Migrasi

| Status | Arti |
|---|---|
| **Consolidated & Upgraded** | Materi valid disatukan, ditulis ulang agar 100% sesuai kode aktual NestJS 12 Fastify + Prisma 7, dan seluruh mitos/kerusakan lama dikoreksi total. |
| **Archived to History** | Konteks migrasi atau audit baseline masa lalu dirangkum sebagai rekaman historis permanen di `99-history/`. |
| **Extracted to ADR** | Keputusan arsitektur inti diekstraksi ke format **MADR 4.0** di `90-decisions/`. |
| **Link Only (Legacy Caveat)** | Dokumen onboarding / era polyrepo yang tetap berada di arsip lama; dokumen baru mencatat koreksi atas istilah microservice usang. |
| **Cross-Module Reference** | Materi utama dimiliki modul lain atau platform-wide, sedangkan irisan `blog-module` diserap dan disinkronkan ke dokumen terkait. |

---

## 2. Tabel Audit 28 Kelompok/File Dokumen Legacy

### A. Dokumen Primer `docs/blog-module/` (7 File)

| # | Dokumen Legacy (`larisin-monolith/docs/...`) | Status | Target di `docs-project/blog-module/` | Koreksi Penting terhadap Kode Aktual |
|---|---|---|---|---|
| 1 | `blog-module/README.md` | Consolidated & Upgraded | [README.md](./README.md) | Menghapus klaim port lama, Kong, RS256, nama izin/token usang, korupsi teks broker/gRPC, dan 3 broken links. |
| 2 | `blog-module/00-overview.md` | Consolidated & Upgraded | [00-overview/architecture.md](./00-overview/architecture.md), [00-overview/glossary.md](./00-overview/glossary.md) | Menghapus korupsi teks broker/gRPC, klaim auto-calc `readingTime`, Helmet, dan 5 consumer downstream fiktif. |
| 3 | `blog-module/01-database-schema.md` | Consolidated & Upgraded + Extracted to ADR | [10-data-model/erd-and-data-dictionary.md](./10-data-model/erd-and-data-dictionary.md), [ADR-0001](./90-decisions/ADR-0001-denormalized-author-and-logical-product-embeds.md) | Skema 5 tabel 100% terverifikasi; menambahkan klasifikasi PII UU PDP, celah indeks, dan anomali `seed-blog.ts`. |
| 4 | `blog-module/02-business-flows.md` | Consolidated & Upgraded | Seluruh 4 file di `20-business-flows/` & [60-frontend-integration/mobile-blog-integration.md](./60-frontend-integration/mobile-blog-integration.md) | Memperbaiki diagram rusak, meluruskan JWT HS256 lokal, ketiadaan emit `article.published` pada `PUT`, dan 3 rute unguarded `BlogMediaController`. |
| 5 | `blog-module/03-api-reference.md` | Consolidated & Upgraded | Seluruh 5 file di `30-api-reference/` | Memperbaiki 6 TOC anchor rusak, menyelaraskan amplop `ResponseInterceptor`, menambah 2 rute media & filter admin (`search`/`status`/`category`), serta menghapus klaim `/health`. |
| 6 | `blog-module/04-implementation-guide.md` | Consolidated & Upgraded | Seluruh 4 file di `50-guides/` | Membuang seluruh korupsi *find-and-replace* dan struktur folder lama; menulis ulang untuk `src/modules/blog/`, `scripts/seed/seed-blog.ts`, `oxlint`, dan `npx.cmd tsx --test`. |
| 7 | `blog-module/05-frontend-b2c-integration.md` | Consolidated & Upgraded + Extracted to ADR | [60-frontend-integration/b2c-blog-and-storefront-ux.md](./60-frontend-integration/b2c-blog-and-storefront-ux.md), [seo-og-and-social-sharing.md](./60-frontend-integration/seo-og-and-social-sharing.md), [ADR-0003](./90-decisions/ADR-0003-decoupled-blog-media-and-dual-format-og-image.md), [ADR-0004](./90-decisions/ADR-0004-server-first-isr-and-four-scenario-graceful-degradation.md) | Mempertahankan penuh spesifikasi v2.2.0 (ISR, 4-Scenario Degradation, `/api/og-image` JPEG, Polymorphic Share, Offline QR) sambil meluruskan ketiadaan parameter `sort` di backend. |

### B. Rencana Migrasi Monolith `docs/migration-plans/` (5 File)

| # | Dokumen Legacy (`larisin-monolith/docs/...`) | Status | Target di `docs-project/blog-module/` | Koreksi Penting terhadap Kode Aktual |
|---|---|---|---|---|
| 8 | `migration-plans/blog-service/01-overview.md` | Archived to History + Extracted to ADR | [99-history/2026-monolith-migration-blog-service.md](./99-history/2026-monolith-migration-blog-service.md), [ADR-0003](./90-decisions/ADR-0003-decoupled-blog-media-and-dual-format-og-image.md) | Mendokumentasikan pemisahan `BlogMediaController` dan akar historis hilangnya guard saat migrasi. |
| 9 | `migration-plans/blog-service/02-articles.md` | Archived to History | [99-history/2026-monolith-migration-blog-service.md](./99-history/2026-monolith-migration-blog-service.md) | Migrasi selesai ke `blog.controller.ts` & `blog.service.ts`. |
| 10 | `migration-plans/blog-service/03-categories-and-tags.md` | Archived to History | [99-history/2026-monolith-migration-blog-service.md](./99-history/2026-monolith-migration-blog-service.md) | Migrasi selesai ke `categories.*` & `tags.*`. |
| 11 | `migration-plans/blog-service/04-module-wiring.md` | Archived to History | [99-history/2026-monolith-migration-blog-service.md](./99-history/2026-monolith-migration-blog-service.md), [00-overview/architecture.md](./00-overview/architecture.md) | Identik dengan `src/modules/blog/blog.module.ts` aktual. |
| 12 | `migration-plans/plan-blog.md` | Archived to History + Extracted to ADR | [99-history/2026-monolith-migration-blog-service.md](./99-history/2026-monolith-migration-blog-service.md), [ADR-0002](./90-decisions/ADR-0002-in-process-eventemitter2-and-zero-redis-monolith-isolation.md) | Refaktor broker lama → `EventEmitter2` in-process sudah selesai 100%. |

### C. Dokumen Cross-Cutting Root & RBAC (9 File)

| # | Dokumen Legacy (`larisin-monolith/docs/...`) | Status | Target di `docs-project/blog-module/` | Koreksi Penting terhadap Kode Aktual |
|---|---|---|---|---|
| 13 | `MIGRASI_MEDIA_UPLOAD_FRONTEND.md` (§5) | Consolidated & Upgraded | [30-api-reference/blog-media-upload.md](./30-api-reference/blog-media-upload.md), [60-frontend-integration/b2b-admin-cms-editor.md](./60-frontend-integration/b2b-admin-cms-editor.md), [seo-og-and-social-sharing.md](./60-frontend-integration/seo-og-and-social-sharing.md) | Menambahkan rute ke-3 (`POST /admin/blog/upload`) dan mencatat jujur bahwa ketiganya belum memakai guard/policy/rate-limiter. |
| 14 | `PERMISSION_REFERENCE.md` | Cross-Module Reference | [40-security/permission-catalog.md](./40-security/permission-catalog.md) | 100% sinkron untuk 5 izin `blog:*` pada `BlogController` & `CategoriesController`; mencatat celah `BlogMediaController`. |
| 15 | `SEEDING_AND_MASTER_DATA_GUIDE.md` | Cross-Module Reference | [50-guides/local-setup-and-configuration.md](./50-guides/local-setup-and-configuration.md), [10-data-model/erd-and-data-dictionary.md](./10-data-model/erd-and-data-dictionary.md) | Menyerap rincian `seed-blog.ts` (rasio 16:9 `w=1200`) + mencatat tag `btag_review` yang hilang di `art_001`. |
| 16 | `DATABASE_POOL_DAN_OPTIMASI_PERFORMA.md` | Cross-Module Reference | [00-overview/architecture.md](./00-overview/architecture.md), [40-security/data-privacy-and-operations.md](./40-security/data-privacy-and-operations.md) | Verifikasi `DB_POOL_MAX_BLOG=2`, `DB_SLOW_QUERY_THRESHOLD_MS=150`, dan meluruskan `DB_POOL_IDLE_TIMEOUT_MS=30000`. |
| 17 | `SECURITY_RATE_LIMITING_2026.md` | Cross-Module Reference | [10-data-model/redis-keys.md](./10-data-model/redis-keys.md), [40-security/security-controls.md](./40-security/security-controls.md) | Memperjelas `PATCH .../views` & upload blog terkena tier `mutation` (90/60s) dan `MediaUploadRateLimiter` belum terpasang. |
| 18 | `api-reference-file-gateway.md` | Cross-Module Reference | [20-business-flows/blog-media-upload-and-cdn.md](./20-business-flows/blog-media-upload-and-cdn.md), [30-api-reference/blog-media-upload.md](./30-api-reference/blog-media-upload.md) | Meluruskan URL upstream `:8001` (`FILE_GATEWAY_BASE_URL`) dan amplop `ResponseInterceptor`. |
| 19 | `rbac-redesign/04-implementation-plan.md` | Cross-Module Reference | [40-security/permission-catalog.md](./40-security/permission-catalog.md) | Konfirmasi checklist seeding 5 izin `blog:*` sudah selesai. |
| 20 | `rbac-redesign/06-guard-architecture.md` | Cross-Module Reference | [40-security/permission-catalog.md](./40-security/permission-catalog.md) | 100% sinkron dengan semantik OR & wildcard `blog:manage` di `PermissionsGuard`. |
| 21 | `polyrepo-guide/06-standardized-api-response.md` | Link Only (Legacy Caveat) | [30-api-reference/README.md](./30-api-reference/README.md) | Meluruskan bahwa `BlogService` tidak mengembalikan `hasNext`/`hasPrev` dan memakai `ResponseInterceptor` monolith. |

### D. Arsip Era Microservice, Polyrepo & Referensi Lintas Modul (7 Kelompok)

| # | Dokumen Legacy (`larisin-monolith/docs/...`) | Status | Target Acuan Modern | Catatan Caveat |
|---|---|---|---|---|
| 22 | `perbaikan-microservice/` (`README`, `PHASE-0..5`, `POLYREPO-RENAME-*`) | Link Only (Legacy Caveat) | [99-history/2026-monolith-migration-blog-service.md](./99-history/2026-monolith-migration-blog-service.md) | Arsip microservice (Kong plural route `/api/v1/blogs`, Vault, Terminus). |
| 23 | `polyrepo-guide/` (`README`, `00`, `01`, `05`) | Link Only (Legacy Caveat) | [50-guides/local-setup-and-configuration.md](./50-guides/local-setup-and-configuration.md) | Arsip setup polyrepo dan broker lama. |
| 24 | `onboarding/` (`01-microservices-paradigm.md`, `10-*/01-asymmetric-jwt-rs256.md`) | Link Only (Legacy Caveat) | [00-overview/architecture.md](./00-overview/architecture.md) | Studi kasus konseptual pra-monolith (RS256 & nama DB lama). |
| 25 | `new-service-guide/` (`README.md`, `00-architecture-decision.md`) | Link Only (Legacy Caveat) | [00-overview/architecture.md](./00-overview/architecture.md) | Tabel port microservice tidak berlaku di monolith. |
| 26 | `chat-module/06-gateway-and-integration.md` | Cross-Module Reference | [60-frontend-integration/b2c-blog-and-storefront-ux.md](./60-frontend-integration/b2c-blog-and-storefront-ux.md) | Menyerap konfigurasi Next.js Multi-Zones `/blog` → `apps/blog:3001`; mengabaikan tabel port lama. |
| 27 | `product-catalog-module/02-business-flows.md` (§10) | Cross-Module Reference | [60-frontend-integration/seo-og-and-social-sharing.md](./60-frontend-integration/seo-og-and-social-sharing.md) | Menyelaraskan `og:image` ke mekanisme Dual-Format `/api/og-image` terbaru. |
| 28 | Penyebutan singkat di `review-module/*`, `notification-module/*`, `product-catalog-module/00`, `user-module/*`, `fix-plans/chat-fix/file.md` | Cross-Module Reference / Link Only | [README.md](./README.md), [40-security/permission-catalog.md](./40-security/permission-catalog.md) | Merapikan referensi kategori permission `?category=blog` dan mengabaikan tabel port lama yang saling bertabrakan. |
