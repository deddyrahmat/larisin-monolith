---
title: Changelog Review Module, Verified-Purchase Eligibility & Dual Rating Engine
module: review-module
doc_type: reference
status: stable
owner: "@team-review"
last_reviewed: 2026-11-24
source_of_truth:
  - docs-project/review-module/README.md
  - docs-project/review-module/MIGRATION-MAP.md
---

# Changelog: Review Module, Verified-Purchase Eligibility & Dual Rating Engine

Semua perubahan penting pada spesifikasi dokumentasi dan arsitektur `review-module` dicatat pada berkas ini mengacu pada [Keep a Changelog](https://keepachangelog.com/id/1.1.0/).

---

## [2026.1-LTS] - 2026-11-24

### Added

- Pembangunan struktur dokumentasi lengkap `docs-project/review-module/` (**44 file**) mengikuti kerangka *Diátaxis* dan *gold-template* `user-module/`, `vendor-module/`, `order-module/`, serta `payment-module/`.
- Konsolidasi dan pemetaan **42 dokumen legacy** dari `larisin-monolith/docs/` melalui [MIGRATION-MAP.md](./MIGRATION-MAP.md) (termasuk 6 dokumen inti `docs/review-module/*`, 8 berkas RFC `fix-flow-review-product/*`, 5 berkas rencana migrasi monolith, serta 23 dokumen lintas modul & platform).
- Dokumentasi *code-verified* untuk seluruh **12 file kode sumber** di `src/modules/review/`, **18 REST endpoints** di 4 controller, **7 model Prisma** & **5 enums** (`src/prisma/review/schema.prisma`), **`REVIEW_CONTRACT`** (0 caller), konsumsi **`USER_CONTRACT`** & **`ORDER_CONTRACT`**, **3 emitted events**, **1 listened event** (`suborder.completed`), **3 `@Cron` schedulers**, dan integrasi File Gateway (`REVIEW_FILE_GATEWAY_TOKEN`).
- Penambahan [40-security/data-privacy-and-operations.md](./40-security/data-privacy-and-operations.md) mencakup matriks PII UU PDP (UU No. 27/2022), SLI/SLO, dan 4 Production Runbooks (Pemulihan Drift Rating, Audit Sesi Video & Storage, Mitigasi N+1 Pool Exhaustion, dan Pemulihan Eligibility).
- Penambahan 3 panduan integrasi frontend (B2C Order-Review Sync & Wizard, B2C Product Reviews & Media UX, B2B Vendor/Admin `ProductReviewsSection`), 7 ADR berformat **MADR 4.0**, dan 5 catatan histori/audit di `99-history/`.

### Changed

- **Rekonsiliasi Penuh terhadap Kode Aktual (`src/modules/review/`, `src/prisma/review/schema.prisma`, `scripts/seed/seed-review.ts`)**:
  - Menghilangkan seluruh kontradiksi era microservice (port `3005`/`3007`/`3008`, Kong Gateway, Express/Multer, dan sisa kerusakan *find-and-replace* di panduan implementasi lama) serta menggantinya dengan realita Modular Monolith (Fastify `@fastify/multipart` 50MB, `PORT=8010`, Prisma 7 `@prisma/adapter-pg`, `REVIEW_DATABASE_URL`, `REVIEW_FILE_GATEWAY_TOKEN`).
  - Menulis ulang kamus data 100% dari `src/prisma/review/schema.prisma` (meluruskan `Review.content`, `eligibilityId`, `helpfulVotes`, `ReviewEligibility.status` + `remindersSent`, `ReviewVote` tanpa `voteType`, `ReviewComment.userId`/`role`/`isDeleted`, `ProductRatingAggregate.rating1Count..rating5Count`, dan `VideoUploadSession.reviewId`).
  - Meluruskan realita **0 penggunaan Redis langsung** di `ReviewModule` (hanya `ApiRateLimitGuard` global), urutan unggah media **review-first** (`POST /reviews` → `POST /reviews/:reviewId/media/*`), konstanta Bayesian aktual (`C=10, m=4.2`), dan matriks status **Implemented vs Pending** atas RFC `fix-flow-review-product/`.
- Menambahkan blok `> [!WARNING] Implementation Note` secara jujur untuk seluruh **22 temuan *security gap* & *technical debt* (P0–P3)**: terkuncinya `SUPER_ADMIN` di `AdminReviewController` & absennya izin `review:*`, rusaknya mapping role `VENDOR` & `req.user.role` `undefined` di `CommentController`, celah Stored XSS `image/svg+xml` di upload foto tanpa `MediaUploadRateLimiter`, absennya `CreateReviewDto` (`Number(rating) || 5`), absennya rekalkulasi rating saat moderasi admin, kebocoran `userId`/`subOrderId` di `GET /reviews/:id`, N+1 `USER_CONTRACT.getUser()` tanpa batas `limit`, TOCTOU double-edit & vote, duplikasi balasan komentar, orphan events `review.created` & `review.reminder`, raw NestJS exceptions, dan 0 file `*.spec.ts`.
