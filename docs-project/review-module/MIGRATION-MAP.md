---
title: Peta Migrasi Dokumentasi Legacy Review Module
module: review-module
doc_type: reference
status: stable
owner: "@team-review"
last_reviewed: 2026-11-24
source_of_truth:
  - docs-project/review-module/README.md
  - src/modules/review/review.module.ts
---

# Peta Migrasi Dokumentasi Legacy (`docs/` → `docs-project/review-module/`)

Dokumen ini merupakan tabel audit lengkap yang memetakan **42 dokumen legacy** terkait ulasan, rating, media ulasan, komentar, moderasi, dan migrasi `review-service` yang tersebar di folder lama `larisin-monolith/docs/` menuju struktur baru yang rapi dan *code-verified* di `larisin-monolith/docs-project/review-module/`.

> [!NOTE]
> Folder legacy `larisin-monolith/docs/` **tidak dihapus atau dimodifikasi** dalam migrasi ini agar arsip historis tetap utuh. Mulai rilis **2026.1-LTS**, seluruh pemeliharaan dokumentasi aktif dilakukan **eksklusif** di `larisin-monolith/docs-project/review-module/`.

---

## 1. Legenda Status Migrasi

| Status | Arti |
|---|---|
| **Consolidated & Upgraded** | Materi valid disatukan, ditulis ulang agar 100% cocok dengan kode aktual NestJS 12 Fastify + Prisma 7, dan seluruh mitos/kerusakan lama dikoreksi total. |
| **Archived to History** | Konteks migrasi, RFC terdahulu, atau audit masa lalu dirangkum sebagai rekaman historis permanen di `99-history/`. |
| **Extracted to ADR** | Keputusan arsitektur inti diekstraksi ke format **MADR 4.0** di `90-decisions/`. |
| **Link Only (Legacy Caveat)** | Dokumen onboarding / era polyrepo yang tetap berada di arsip lama; dokumen baru hanya mencatat koreksi atas istilah microservice usang. |
| **Cross-Module Reference** | Materi utama dimiliki modul lain atau platform-wide, sedangkan irisan `review-module` diserap dan disinkronkan ke dokumen terkait. |

---

## 2. Tabel Audit 42 Dokumen Legacy

### A. Dokumen Inti `docs/review-module/` (6 File)

| # | Dokumen Legacy (`larisin-monolith/docs/...`) | Status | Target di `docs-project/review-module/` | Koreksi Penting terhadap Kode Aktual |
|---|---|---|---|---|
| 1 | `review-module/README.md` | Consolidated & Upgraded | [README.md](./README.md), [00-overview/architecture.md](./00-overview/architecture.md) | Menghapus klaim port `3007`, Redis cache aktif, dan broken links repositori lama. |
| 2 | `review-module/00-overview.md` | Consolidated & Upgraded + Extracted to ADR | [00-overview/architecture.md](./00-overview/architecture.md), [00-overview/glossary.md](./00-overview/glossary.md), [ADR-0003](./90-decisions/ADR-0003-anti-auto-five-star-and-no-user-self-delete.md), [ADR-0006](./90-decisions/ADR-0006-rest-and-in-process-eventemitter2-over-graphql-kafka-redis.md) | Mengoreksi port `3008`, jendela edit 72 jam → 30 hari, serta ketiadaan Redis cache di monolith. |
| 3 | `review-module/01-database-schema.md` | Consolidated & Upgraded | [10-data-model/erd-and-data-dictionary.md](./10-data-model/erd-and-data-dictionary.md), [10-data-model/redis-keys.md](./10-data-model/redis-keys.md) | Ditulis ulang 100% dari `src/prisma/review/schema.prisma` (meluruskan `content`, `eligibilityId`, `status`, `rating1Count..5`, `ReviewVote` tanpa `voteType`, dan `seed-review.ts`). |
| 4 | `review-module/02-business-flows.md` | Consolidated & Upgraded | Seluruh 6 file di `20-business-flows/` & [60-frontend-integration/b2c-order-review-sync-and-wizard.md](./60-frontend-integration/b2c-order-review-sync-and-wizard.md) | Memisahkan alur bisnis secara modular; meluruskan jadwal cron (`EVERY_DAY_AT_MIDNIGHT`, `EVERY_HOUR`, `EVERY_DAY_AT_1AM`) dan batas validasi aktual di backend. |
| 5 | `review-module/03-api-reference.md` | Consolidated & Upgraded | Seluruh 6 file di `30-api-reference/` | Meluruskan 18 rute aktual (`reviews/:reviewId/media/*`, `PUT /admin/reviews/:id/status`), menghapus klaim rute fiktif (`GET/PATCH comments`, `PATCH /hide|show`, `GET video/session/:id`). |
| 6 | `review-module/04-implementation-guide.md` | Consolidated & Upgraded + Archived to History | Seluruh 5 file di `50-guides/` & [40-security/security-controls.md](./40-security/security-controls.md) | Membuang seluruh kode rusak bekas find-and-replace, mengganti Express/Multer → Fastify `@fastify/multipart`, meluruskan env `REVIEW_FILE_GATEWAY_TOKEN` & status 0 unit test. |

### B. RFC & Blueprint `docs/review-module/fix-flow-review-product/` (8 File)

| # | Dokumen Legacy (`larisin-monolith/docs/...`) | Status | Target di `docs-project/review-module/` | Koreksi Penting terhadap Kode Aktual |
|---|---|---|---|---|
| 7 | `review-module/fix-flow-review-product/fix-flow-review-product.md` | Extracted to ADR + Archived to History | [99-history/2026-fix-flow-review-product-rfc-and-status.md](./99-history/2026-fix-flow-review-product-rfc-and-status.md), [ADR-0002](./90-decisions/ADR-0002-arithmetic-display-vs-bayesian-ranking-engine.md), [ADR-0004](./90-decisions/ADR-0004-thirty-day-edit-window-and-unlocked-media-policy.md) | Memperbarui status dari "belum dieksekusi" menjadi matriks jujur ~65% Implemented vs ~35% Pending. |
| 8 | `review-module/fix-flow-review-product/01-audit-temuan.md` | Archived to History | [99-history/2026-fix-flow-review-product-rfc-and-status.md](./99-history/2026-fix-flow-review-product-rfc-and-status.md), [50-guides/common-pitfalls.md](./50-guides/common-pitfalls.md) | Mencatat bahwa 4 temuan sudah diatasi sementara temuan #3 (race condition & emit di dalam transaksi) masih terbuka. |
| 9 | `review-module/fix-flow-review-product/02-kebijakan-edit-review-dan-media.md` | Consolidated & Upgraded + Extracted to ADR | [20-business-flows/create-and-edit-review.md](./20-business-flows/create-and-edit-review.md), [ADR-0004](./90-decisions/ADR-0004-thirty-day-edit-window-and-unlocked-media-policy.md) | Mendokumentasikan kebijakan 30 hari / 1x edit & media terbuka + celah cap media dan penghapusan fisik di backend. |
| 10 | `review-module/fix-flow-review-product/03-flow-create-update-review.md` | Archived to History | [99-history/2026-fix-flow-review-product-rfc-and-status.md](./99-history/2026-fix-flow-review-product-rfc-and-status.md), [ADR-0005](./90-decisions/ADR-0005-review-first-multipart-video-and-file-gateway.md) | Membedakan dengan jelas arsitektur target *upload-first* terhadap realita kode aktual *review-first* (`PATCH /reviews/:id`). |
| 11 | `review-module/fix-flow-review-product/04-rating-engine.md` | Consolidated & Upgraded + Extracted to ADR | [20-business-flows/rating-engine-and-product-sync.md](./20-business-flows/rating-engine-and-product-sync.md), [ADR-0002](./90-decisions/ADR-0002-arithmetic-display-vs-bayesian-ranking-engine.md) | Meluruskan konstanta kode aktual `C=10, m=4.2` (bukan `4.5`) dan ketiadaan queue/advisory lock. |
| 12 | `review-module/fix-flow-review-product/05-schema-dan-clean-architecture.md` | Consolidated & Upgraded | [10-data-model/erd-and-data-dictionary.md](./10-data-model/erd-and-data-dictionary.md), [50-guides/common-pitfalls.md](./50-guides/common-pitfalls.md) | Mencatat `UpdateReviewDto` telah hadir, namun `CreateReviewDto` dan `RatingAggregateWorker` belum dibuat. |
| 13 | `review-module/fix-flow-review-product/06-rencana-frontend-uiux.md` | Consolidated & Upgraded | [60-frontend-integration/b2c-product-reviews-and-media-ux.md](./60-frontend-integration/b2c-product-reviews-and-media-ux.md), [60-frontend-integration/b2b-vendor-and-admin-review-ui.md](./60-frontend-integration/b2b-vendor-and-admin-review-ui.md) | Menyerap penuh spesifikasi B2C & `@larisin-b2b/shared-ui` (`ProductReviewsSection`, `VideoThumbnail`) dan meluruskan posisi root `meta.aggregate` pada `ResponseInterceptor`. |
| 14 | `review-module/fix-flow-review-product/07-roadmap-checklist-testing.md` | Consolidated & Upgraded + Archived to History | [50-guides/testing.md](./50-guides/testing.md), [99-history/2026-fix-flow-review-product-rfc-and-status.md](./99-history/2026-fix-flow-review-product-rfc-and-status.md) | Mengubah matriks pengujian QA menjadi panduan pengujian aktif + mencatat status checklist. |

### C. Rencana Migrasi Monolith `docs/migration-plans/` (5 File)

| # | Dokumen Legacy (`larisin-monolith/docs/...`) | Status | Target di `docs-project/review-module/` | Koreksi Penting terhadap Kode Aktual |
|---|---|---|---|---|
| 15 | `migration-plans/plan-review.md` | Archived to History | [99-history/2026-monolith-migration-review-service.md](./99-history/2026-monolith-migration-review-service.md) | Mengabadikan insiden bug `order.completed` → `suborder.completed` yang telah diperbaiki. |
| 16 | `migration-plans/review-service/01-overview.md` | Archived to History + Extracted to ADR | [99-history/2026-monolith-migration-review-service.md](./99-history/2026-monolith-migration-review-service.md), [ADR-0005](./90-decisions/ADR-0005-review-first-multipart-video-and-file-gateway.md) | Mengonfirmasi peralihan ke `FileUploaderService` dan `EventEmitter2`. |
| 17 | `migration-plans/review-service/02-review-core-and-scheduler.md` | Archived to History | [99-history/2026-monolith-migration-review-service.md](./99-history/2026-monolith-migration-review-service.md), [10-data-model/redis-keys.md](./10-data-model/redis-keys.md) | Mengonfirmasi penghapusan sengaja `RedisService` saat migrasi ke monolith. |
| 18 | `migration-plans/review-service/03-comments-and-admin.md` | Archived to History | [99-history/2026-monolith-migration-review-service.md](./99-history/2026-monolith-migration-review-service.md), [99-history/2026-review-security-and-rbac-gap-audit.md](./99-history/2026-review-security-and-rbac-gap-audit.md) | Mencatat bahwa `PermissionsGuard` pada rencana migrasi belum pernah dipasang di `AdminReviewController`. |
| 19 | `migration-plans/review-service/04-module-wiring.md` | Archived to History | [99-history/2026-monolith-migration-review-service.md](./99-history/2026-monolith-migration-review-service.md), [00-overview/architecture.md](./00-overview/architecture.md) | Melengkapi wiring aktual (`UserModule`, `OrderModule`, `ScheduleModule.forRoot()`, `REVIEW_CONTRACT`). |

### D. Dokumen Platform & Infrastruktur Akar `docs/*.md` (6 File)

| # | Dokumen Legacy (`larisin-monolith/docs/...`) | Status | Target di `docs-project/review-module/` | Koreksi Penting terhadap Kode Aktual |
|---|---|---|---|---|
| 20 | `MIGRASI_MEDIA_UPLOAD_FRONTEND.md` (§4) | Cross-Module Reference | [20-business-flows/media-upload-pipeline.md](./20-business-flows/media-upload-pipeline.md), [60-frontend-integration/b2c-product-reviews-and-media-ux.md](./60-frontend-integration/b2c-product-reviews-and-media-ux.md), [99-history/2026-review-media-multipart-and-proxy-evolution.md](./99-history/2026-review-media-multipart-and-proxy-evolution.md) | Menambahkan endpoint `/part`, `/abort`, `DELETE /:mediaId` dan menyerap aturan rendering media universal. |
| 21 | `api-reference-file-gateway.md` | Cross-Module Reference | [20-business-flows/media-upload-pipeline.md](./20-business-flows/media-upload-pipeline.md), [30-api-reference/review-media-upload.md](./30-api-reference/review-media-upload.md) | Menyelaraskan kontrak upstream File Gateway dengan `FileGatewayAdapter` & catatan `deleteMedia` belum memanggil `DELETE /files/{id}`. |
| 22 | `DATABASE_POOL_DAN_OPTIMASI_PERFORMA.md` | Cross-Module Reference | [10-data-model/erd-and-data-dictionary.md](./10-data-model/erd-and-data-dictionary.md), [40-security/data-privacy-and-operations.md](./40-security/data-privacy-and-operations.md) | Mencatat perbedaan `DB_POOL_MAX_REVIEW=2` (`.env.example`) vs fallback `defaultMax: 5` di `ReviewPrismaService`. |
| 23 | `SECURITY_RATE_LIMITING_2026.md` | Cross-Module Reference | [10-data-model/redis-keys.md](./10-data-model/redis-keys.md), [40-security/security-controls.md](./40-security/security-controls.md) | Memverifikasi tier `mutation` (90/60s) & `public_read` (240/60s), serta menyorot tidak terpasangnya `MediaUploadRateLimiter` di rute review media. |
| 24 | `SEEDING_AND_MASTER_DATA_GUIDE.md` | Cross-Module Reference | [50-guides/local-setup-and-configuration.md](./50-guides/local-setup-and-configuration.md), [10-data-model/erd-and-data-dictionary.md](./10-data-model/erd-and-data-dictionary.md) | Meluruskan isi pasti `scripts/seed/seed-review.ts` (8 ulasan + 30 agregat) dan catatan `bayesianScore: 0` & `comment.userId = shopId`. |
| 25 | `PERMISSION_REFERENCE.md` | Cross-Module Reference | [40-security/permission-catalog.md](./40-security/permission-catalog.md), [99-history/2026-review-security-and-rbac-gap-audit.md](./99-history/2026-review-security-and-rbac-gap-audit.md) | Mengonfirmasi 0 izin `review:*` terdefinisi saat ini dan merancang taksonomi target. |

### E. Dokumen Integrasi Lintas Modul (9 File / Kelompok)

| # | Dokumen Legacy (`larisin-monolith/docs/...`) | Status | Target di `docs-project/review-module/` | Koreksi Penting terhadap Kode Aktual |
|---|---|---|---|---|
| 26 | `order-module/B2C_ORDER_HISTORY_INFINITE_SCROLL_2026.md` (§6–7) | Cross-Module Reference | [20-business-flows/eligibility-and-self-healing.md](./20-business-flows/eligibility-and-self-healing.md), [60-frontend-integration/b2c-order-review-sync-and-wizard.md](./60-frontend-integration/b2c-order-review-sync-and-wizard.md), [99-history/2026-four-tier-zero-polling-eligibility-sync.md](./99-history/2026-four-tier-zero-polling-eligibility-sync.md) | Terverifikasi sesuai dengan `emitAsync('suborder.completed')` dan `ORDER_CONTRACT` self-healing. |
| 27 | `order-module/02-business-flows.md` | Cross-Module Reference | [20-business-flows/eligibility-and-self-healing.md](./20-business-flows/eligibility-and-self-healing.md) | Mengganti nama layanan lama dengan `ReviewModule` in-process. |
| 28 | `product-catalog-module/00-overview.md` & `README.md` | Cross-Module Reference | [20-business-flows/rating-engine-and-product-sync.md](./20-business-flows/rating-engine-and-product-sync.md) | Memverifikasi `ProductEventListener` memperbarui `rating`, `ratingScore`, dan `reviewCount`. |
| 29 | `product-catalog-module/01-database-schema.md` & `02-business-flows.md` | Cross-Module Reference | [30-api-reference/internal-contract-and-events.md](./30-api-reference/internal-contract-and-events.md) | Meluruskan kontrak payload `review.rating.updated` (`newAverageRating`, `newBayesianScore`). |
| 30 | `product-catalog-module/03-api-reference.md` & `04-implementation-guide.md` | Cross-Module Reference | [60-frontend-integration/b2c-product-reviews-and-media-ux.md](./60-frontend-integration/b2c-product-reviews-and-media-ux.md) | Menyelaraskan tampilan kondisional `reviewCount === 0` dan pemisahan `totalSold`. |
| 31 | `notification-module/00-brief-and-overview.md` & `02-notification-catalog.md` | Cross-Module Reference | [30-api-reference/internal-contract-and-events.md](./30-api-reference/internal-contract-and-events.md), [20-business-flows/reminders-and-cleanup-schedulers.md](./20-business-flows/reminders-and-cleanup-schedulers.md) | Menyorot celah integrasi kritis: `NotificationListener` belum memiliki listener untuk `review.reminder` & `review.created`, dan payload belum memuat `productName`. |
| 32 | `notification-module/03-business-flows.md` & `05-implementation-guide.md` | Cross-Module Reference | [50-guides/integrating-review-media-and-events.md](./50-guides/integrating-review-media-and-events.md) | Menyediakan resep penyambungan `NotificationListener` di masa depan. |
| 33 | `polyrepo-guide/06-standardized-api-response.md` | Cross-Module Reference | [30-api-reference/README.md](./30-api-reference/README.md) | Mengganti rujukan interceptor lama dengan `ResponseInterceptor` aktual (termasuk `meta.aggregate`). |
| 34 | `rbac-redesign/00-INDEX.md` – `06-guard-architecture.md` | Cross-Module Reference | [40-security/permission-catalog.md](./40-security/permission-catalog.md), [99-history/2026-review-security-and-rbac-gap-audit.md](./99-history/2026-review-security-and-rbac-gap-audit.md) | Mencatat tidak masuknya domain `review` ke dalam cakupan migrasi RBAC terdahulu. |

### F. Arsip Onboarding, Polyrepo & Microservice Lama (8 Kelompok / Dokumen — Link Only)

| # | Dokumen Legacy (`larisin-monolith/docs/...`) | Status | Target Acuan Modern | Catatan Caveat |
|---|---|---|---|---|
| 35 | `onboarding/01-architecture-and-clean-code/01-microservices-paradigm.md` | Link Only (Legacy Caveat) | [00-overview/architecture.md](./00-overview/architecture.md) | Menyebut layanan terpisah port lama dan DB lama — tidak berlaku di monolith. |
| 36 | `onboarding/05-api-gateway-kong/01-kong-architecture-and-routing.md` | Link Only (Legacy Caveat) | [30-api-reference/README.md](./30-api-reference/README.md) | Routing Kong sudah digantikan global prefix Fastify `/api/v1`. |
| 37 | `polyrepo-guide/00-overview-and-architecture.md` | Link Only (Legacy Caveat) | [00-overview/architecture.md](./00-overview/architecture.md) | Arsip arsitektur polyrepo sebelum konsolidasi monolith. |
| 38 | `polyrepo-guide/01-local-dev-setup.md` | Link Only (Legacy Caveat) | [50-guides/local-setup-and-configuration.md](./50-guides/local-setup-and-configuration.md) | Digantikan panduan setup monolith (`PORT=8010`). |
| 39 | `polyrepo-guide/05-troubleshooting-and-faq.md` | Link Only (Legacy Caveat) | [50-guides/common-pitfalls.md](./50-guides/common-pitfalls.md) | Digantikan 12 common pitfalls khusus monolith. |
| 40 | `perbaikan-microservice/README.md` & `PHASE-0..5` | Link Only (Legacy Caveat) | [99-history/2026-monolith-migration-review-service.md](./99-history/2026-monolith-migration-review-service.md) | Menyebut event fiktif `review.submitted` dan konfigurasi Vault/Kong lama. |
| 41 | `perbaikan-microservice/POLYREPO-RENAME-DAN-STAGE-1.md` | Link Only (Legacy Caveat) | [99-history/2026-monolith-migration-review-service.md](./99-history/2026-monolith-migration-review-service.md) | Arsip penamaan layanan pra-monolith. |
| 42 | `new-service-guide/README.md` & `00-architecture-decision.md` | Link Only (Legacy Caveat) | [00-overview/architecture.md](./00-overview/architecture.md) | Tabel port microservice tidak berlaku di arsitektur monolith. |
