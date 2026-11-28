---
title: Review Module, Verified-Purchase Eligibility & Dual Rating Engine
module: review-module
doc_type: explanation
status: stable
owner: "@team-review"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/review/review.module.ts
  - src/modules/review/contract/review.contract.ts
  - src/modules/review/contract/review-contract.impl.ts
  - src/modules/review/repository/review-prisma.service.ts
  - src/prisma/review/schema.prisma
  - scripts/seed/seed-review.ts
  - .env.example
---

# Review Module, Verified-Purchase Eligibility & Dual Rating Engine

> **Versi Dokumen**: 2026.1-LTS | **Standar Industri**: E-Commerce Enterprise 2026 (Clean Architecture, Verified Purchase & Dual-Metric Rating)
> **Subsystem**: `src/modules/review/` (12 file kode sumber, 4 controller classes, 18 REST endpoints, 3 `@Cron` schedulers)
> **Base Rute**: `/api/v1/reviews` & `/api/v1/admin/reviews` | **Port Server**: `PORT=8010` (`.env.example`, fallback `8000` di `src/main.ts`)
> **Database**: PostgreSQL Dedicated DB `larisin_reviews` (`REVIEW_DATABASE_URL`, Prisma Schema `src/prisma/review/schema.prisma`)

---

## 1. Ringkasan Eksekutif

**Review Module** adalah mesin ulasan terverifikasi (*Verified Purchase*) dan agregasi rating produk pada platform **Larisin Monolith**. Modul ini memastikan hanya pembeli dengan pesanan berstatus `COMPLETED` yang dapat memberikan ulasan dalam jendela waktu **30 hari**, mendukung kebijakan penyuntingan modern 2026 (**1x edit dalam 30 hari** termasuk penambahan/penghapusan foto & video), mengunggah media foto WebP dan video multipart 4-langkah ke **File Gateway**, serta memisahkan metrik **Arithmetic Mean** (tampilan UI yang adil dan transparan) dari **Bayesian Average (`C=10, m=4.2`)** (peringkat internal anti-manipulasi) tanpa pernah memberikan *auto-5-star rating* palsu.

Mengikuti prinsip **Clean Architecture** dan **Separation of Concerns (SoC)**, modul ini **tidak** mengelola status pesanan (`OrderModule`), **tidak** mengubah kolom katalog produk secara langsung (`ProductCatalogModule` mendengarkan event `review.rating.updated`), dan **tidak** menyimpan data profil pengguna (`UserModule` dipanggil via `USER_CONTRACT`).

---

## 2. Cakupan Sub-Domain (Bounded Context)

```mermaid
flowchart TD
    subgraph ReviewModule ["Review Module (Trust & Rating Bounded Context)"]
        ELIG["Verified-Purchase Eligibility<br/>(ReviewListener + ORDER_CONTRACT Self-Healing)"]
        CORE["Review Core & Edit Policy<br/>(30-Day Window, Max 1x Edit, Helpful Vote)"]
        MEDIA["Review Media Pipeline<br/>(Photo WebP & 4-Step Multipart Video)"]
        ENGINE["Dual Rating Engine<br/>(Arithmetic Display vs Bayesian C=10, m=4.2)"]
        THREAD["Comments & Admin Moderation<br/>(1-Level Nesting, Soft Delete, Status Control)"]
        CRON["Review Scheduler (3 Crons)<br/>(D3/D14/D25 Nudge, Video GC, Expiry Batch)"]
    end

    CLIENT["Storefront B2C / Portal B2B / Admin Panel"] -->|"HTTPS /api/v1/reviews* & /admin/reviews*"| ReviewModule
    ORDER["Order Module"] -->|"Event: suborder.completed"| ELIG
    ELIG -->|"ORDER_CONTRACT (Sync Self-Healing)"| ORDER
    CORE -->|"USER_CONTRACT.getUser"| USER["User Module"]
    ENGINE -->|"Event: review.rating.updated"| CATALOG["Product Catalog Module<br/>(ProductEventListener)"]
    CORE -->|"Event: review.created (Orphan)"| NOTIF["Notification Module"]
    CRON -->|"Event: review.reminder (Orphan)"| NOTIF
    MEDIA -->|"REVIEW_FILE_GATEWAY_TOKEN"| FG["File Gateway :8001<br/>(MinIO / WebP / Video Multipart)"]
    ReviewModule -->|"Prisma 7 (@prisma/adapter-pg)"| PG[("PostgreSQL 16<br/>DB: larisin_reviews")]
```

| Sub-Domain | Controller / Komponen Utama | Tanggung Jawab Inti |
|---|---|---|
| **Verified-Purchase Eligibility** | `ReviewController`, `ReviewListener`, `ReviewService` | Membuat hak ulasan 30 hari dari event `suborder.completed` dan melakukan *self-healing* via `ORDER_CONTRACT` jika event terlewat |
| **Review Core & Edit Policy** | `ReviewController`, `ReviewService`, `UpdateReviewDto` | Pembuatan ulasan (*review-first*), penyuntingan 1x dalam 30 hari (rating, teks, `mediaToAdd`/`mediaToRemove`), daftar ulasan berpaginasi + `meta.aggregate`, serta *helpful-only vote toggle* |
| **Review Media Pipeline** | `ReviewMediaController`, `FileUploaderService` | Unggah foto ke File Gateway (auto WebP 1920×1080), unggah video multipart 4-langkah (`initiate`, `part` proxy, `complete`, `abort`), dan penghapusan catatan media |
| **Dual Rating Engine** | `ReviewService` (`recalculateProductAggregate`) | Menghitung `averageRating` (tampilan UI), `bayesianScore` (`C=10, m=4.2`), distribusi bintang 1–5, dan memancarkan `review.rating.updated` |
| **Comments & Moderation** | `CommentController`, `CommentService`, `AdminReviewController` | Balasan komentar bertingkat maksimal 1 level, *soft-delete* komentar (`isDeleted`), serta daftar & pembaruan status moderasi admin (`PUBLISHED`, `HIDDEN`, `DELETED`) |
| **Schedulers (`@Cron`)** | `ReviewScheduler` | 3 pekerjaan terjadwal: pengingat D+3/D+14/D+25 (`00:00`, emit `review.reminder` `[Orphan — Belum Ada Listener; belum mengirim email/push]`), pembersihan sesi video kedaluwarsa (tiap jam), dan pembaruan status `EXPIRED` (`01:00`) |

---

## 3. Spesifikasi Teknis Aktual (Code-Verified)

```yaml
Subsystem: Review Module (Verified-Purchase Reviews, Media & Dual Rating Engine)
Framework: NestJS 12 (Fastify Adapter, @fastify/multipart 50MB) + TypeScript 6
Package Manager: pnpm
Test Runner: Node.js Native Test Runner (npx.cmd tsx --test / npx tsx --test)
Port HTTP: PORT=8010 (.env.example) | Fallback 8000 (src/main.ts)
Global Prefix: /api/v1
WebSocket: 0 (tidak menggunakan WebSocket Gateway; sinkronisasi FE memakai 4-Tier Reactive Sync)
Database: PostgreSQL 16 (Dedicated DB: larisin_reviews, Schema: public)
Database Env & Pool: REVIEW_DATABASE_URL (DB_POOL_MAX_REVIEW=2 di .env.example; defaultMax: 5 di kode)
ORM: Prisma Client v7 (@prisma/adapter-pg, output: @prisma/client-review)
Relational Models: 7 Tables, 5 Enums (tanpa folder migrations; memakai prisma db push)
Seeding: scripts/seed/seed-review.ts (8 ulasan terkurasi + 30 baseline ProductRatingAggregate)
In-Memory Store (Redis): 0 key langsung di ReviewModule (hanya shared ApiRateLimitGuard: mutation 90/60s, public_read 240/60s)
Scheduled Jobs (@Cron): 3 (sendReviewReminders 00:00 [Orphan — Belum Ada Listener; belum mengirim email/push], cleanupExpiredVideoSessions tiap jam, markExpiredEligibilities 01:00)
Rating & Policy Rules (Code-Verified):
  - Create & Edit Window: 30 hari (max 1x edit; editCount < 1)
  - Anti-Auto-5-Star: Tidak ada rating otomatis saat pesanan selesai; totalSold dipisah dari reviewCount
  - Dual Rating Metric: averageRating (Arithmetic Mean) & bayesianScore ((C*m + sum) / (C + n), C=10, m=4.2)
  - Comment Nesting: Maksimal 1 level (parentId == null -> reply) + soft-delete (isDeleted: true)
  - Media Storage: FileGatewayModule.register('REVIEW_FILE_GATEWAY_TOKEN') -> File Gateway :8001
Inter-Module Communication:
  - Exported Sync: REVIEW_CONTRACT (getProductRatingAggregate -> 0 caller), ReviewService
  - Consumed Sync: USER_CONTRACT (getUser), @Optional() ORDER_CONTRACT (2 methods)
  - Async Events: 3 Emitted (review.rating.updated aktif; review.created & review.reminder orphan), 1 Listened (suborder.completed)
Standard Response: ResponseInterceptor (mempertahankan meta.aggregate) & GlobalExceptionFilter
```

---

## 4. Quickstart 5 Menit untuk Junior Developer

Untuk menjalankan `review-module` beserta 8 ulasan demo dan 30 agregat produk di mesin lokal:

1. Pastikan `.env` memuat `REVIEW_DATABASE_URL`, `DB_POOL_MAX_REVIEW=2`, `FILE_GATEWAY_BASE_URL`, dan `REVIEW_FILE_GATEWAY_TOKEN`.
2. Jalankan instalasi, generate Prisma Client, sinkronisasi skema database review, seeding data awal, dan jalankan server monolith:

```bash
cd larisin-monolith
pnpm install
pnpm run prisma:generate
pnpm exec prisma db push --schema=src/prisma/review/schema.prisma
pnpm run seed -- --only=review
pnpm run start:dev
```

3. Verifikasi endpoint publik ulasan produk hasil seeding (`prd_v1_001`) beserta `meta.aggregate`:

```bash
curl -s "http://localhost:8010/api/v1/reviews?productId=prd_v1_001&page=1&limit=5" | head -c 400
```

> [!WARNING] Implementation Note
> Saat melakukan pengujian lokal terhadap endpoint admin (`GET /api/v1/admin/reviews`, `PUT /api/v1/admin/reviews/:id/status`), perhatikan temuan **P0** pada kode aktual: `AdminReviewController` saat ini memeriksa `req.user.primaryRole !== 'ADMIN'`, sehingga akun `SUPER_ADMIN` hasil seeding menerima HTTP `403 Forbidden`. Detail lengkap 22 temuan aktual (P0–P3) terdokumentasi secara transparan di [Security Controls & Backlog](./40-security/security-controls.md).

---

## 5. Jalur Membaca Sesuai Peran (Reader Pathways)

| Peran Anda | Urutan Dokumen yang Disarankan | Estimasi Waktu |
|---|---|---|
| **Junior Backend Developer (Baru Bergabung)** | [Arsitektur](./00-overview/architecture.md) → [Glosarium](./00-overview/glossary.md) → [ERD & Kamus Data](./10-data-model/erd-and-data-dictionary.md) → [Setup Lokal](./50-guides/local-setup-and-configuration.md) → [Common Pitfalls](./50-guides/common-pitfalls.md) | 40 menit |
| **Backend Engineer (Fitur Ulasan / Rating / Media)** | [Eligibility & Self-Healing](./20-business-flows/eligibility-and-self-healing.md) → [Create & Edit Review](./20-business-flows/create-and-edit-review.md) → [Media Upload Pipeline](./20-business-flows/media-upload-pipeline.md) → [Rating Engine](./20-business-flows/rating-engine-and-product-sync.md) → [Internal Contract & Events](./30-api-reference/internal-contract-and-events.md) | 45 menit |
| **Frontend Engineer (B2C Storefront & B2B/Admin Panel)** | [API Overview](./30-api-reference/README.md) → [B2C Order-Review Sync & Wizard](./60-frontend-integration/b2c-order-review-sync-and-wizard.md) → [B2C Product Reviews & Media UX](./60-frontend-integration/b2c-product-reviews-and-media-ux.md) → [B2B Vendor & Admin Review UI](./60-frontend-integration/b2b-vendor-and-admin-review-ui.md) | 35 menit |
| **Security, SRE & QA Engineer** | [Permission Catalog](./40-security/permission-catalog.md) → [Security Controls & Backlog](./40-security/security-controls.md) → [Data Privacy & Runbooks](./40-security/data-privacy-and-operations.md) → [Testing Strategy](./50-guides/testing.md) | 40 menit |
| **Tech Lead & Software Architect** | [Arsitektur](./00-overview/architecture.md) → [Indeks ADR](./90-decisions/README.md) → [Histori & RFC](./99-history/README.md) → [Peta Migrasi Legacy](./MIGRATION-MAP.md) | 30 menit |

---

## 6. Indeks Lengkap Dokumentasi (`review-module/` — 44 File)

### Root Modul (3 File)

- [README.md](./README.md) — Landing page, spesifikasi code-verified, quickstart, dan indeks penuh.
- [CHANGELOG.md](./CHANGELOG.md) — Log versi dokumentasi dan rekonsiliasi kode aktual.
- [MIGRATION-MAP.md](./MIGRATION-MAP.md) — Peta audit konsolidasi 42 dokumen legacy `docs/` ke struktur baru.

### 00-overview — Arsitektur & Glosarium (2 File)

- [architecture.md](./00-overview/architecture.md) — Mental model, diagram C4 Container & Component, pipeline HTTP, matriks kontrak/event, dan batas kegagalan.
- [glossary.md](./00-overview/glossary.md) — Kamus 24+ istilah domain ulasan, Bayesian rating, unggah multipart, dan sinkronisasi reaktif.

### 10-data-model — Database & Redis (2 File)

- [erd-and-data-dictionary.md](./10-data-model/erd-and-data-dictionary.md) — ERD Mermaid 7 tabel & 5 enum, kamus kolom, klasifikasi PII UU PDP, indeks, pool DB, dan isi seed.
- [redis-keys.md](./10-data-model/redis-keys.md) — Realita 0 key Redis langsung di `ReviewModule`, shared `ApiRateLimitGuard`, dampak N+1, dan rekomendasi cache.

### 20-business-flows — Alur Bisnis End-to-End (6 File)

- [eligibility-and-self-healing.md](./20-business-flows/eligibility-and-self-healing.md) — Event `suborder.completed`, hak ulasan 30 hari, dan *Self-Healing* via `ORDER_CONTRACT`.
- [create-and-edit-review.md](./20-business-flows/create-and-edit-review.md) — Pembuatan *review-first* dan kebijakan edit 30 hari / 1x kuota (termasuk media).
- [media-upload-pipeline.md](./20-business-flows/media-upload-pipeline.md) — Unggah foto WebP dan video multipart 4-langkah (Direct PUT & monolith `/part` proxy).
- [rating-engine-and-product-sync.md](./20-business-flows/rating-engine-and-product-sync.md) — Filosofi Anti-Auto-5★, Arithmetic vs Bayesian (`C=10, m=4.2`), dan propagasi ke katalog.
- [comments-votes-and-moderation.md](./20-business-flows/comments-votes-and-moderation.md) — Komentar 1-level, *helpful-only vote toggle*, dan moderasi admin.
- [reminders-and-cleanup-schedulers.md](./20-business-flows/reminders-and-cleanup-schedulers.md) — 3 `@Cron` job di `ReviewScheduler` (pengingat D3/D14/D25 `[Orphan — Belum Ada Listener; belum mengirim email/push]`, pembersihan video, expiry batch).

### 30-api-reference — Referensi API & Kontrak Internal (6 File)

- [README.md](./30-api-reference/README.md) — Standar amplop (`meta.aggregate`), rate limit, paginasi, dan indeks 18 REST endpoints.
- [reviews-and-eligibility.md](./30-api-reference/reviews-and-eligibility.md) — 8 endpoint buyer & publik di `ReviewController`.
- [review-media-upload.md](./30-api-reference/review-media-upload.md) — 6 endpoint foto & video multipart di `ReviewMediaController`.
- [comments-and-admin-moderation.md](./30-api-reference/comments-and-admin-moderation.md) — 2 endpoint `CommentController` & 2 endpoint `AdminReviewController`.
- [error-codes.md](./30-api-reference/error-codes.md) — Katalog kode galat standar, raw NestJS/Prisma exceptions, dan aksi pemulihan UI.
- [internal-contract-and-events.md](./30-api-reference/internal-contract-and-events.md) — Kontrak `REVIEW_CONTRACT`, konsumsi `USER_CONTRACT`/`ORDER_CONTRACT`, 3 emitted & 1 listened event, dan 3 crons.

### 40-security — Keamanan, Otorisasi & Operasional (3 File)

- [permission-catalog.md](./40-security/permission-catalog.md) — Status otorisasi aktual, audit celah zero `review:*` RBAC, bug P0 role mapping, dan taksonomi target.
- [security-controls.md](./40-security/security-controls.md) — Kontrol pertahanan berlapis dan tabel lengkap *Security & Tech Debt Backlog (P0–P3)*.
- [data-privacy-and-operations.md](./40-security/data-privacy-and-operations.md) — Matriks PII UU PDP, observability, SLI/SLO, dan 4 Production Runbooks.

### 50-guides — Panduan Praktis Developer (5 File)

- [local-setup-and-configuration.md](./50-guides/local-setup-and-configuration.md) — Konfigurasi `.env`, Prisma push, `seed-review.ts`, dan smoke test lokal.
- [protecting-a-review-endpoint.md](./50-guides/protecting-a-review-endpoint.md) — 4 resep TypeScript mengamankan endpoint buyer, admin, seller reply, dan upload media.
- [integrating-review-media-and-events.md](./50-guides/integrating-review-media-and-events.md) — Integrasi File Gateway, event `review.rating.updated`, penyambungan `NotificationListener`, dan anti-N+1.
- [testing.md](./50-guides/testing.md) — Status 0 test aktual, panduan `npx.cmd tsx --test`, 2 unit test siap jalan, dan 14-case QA Matrix.
- [common-pitfalls.md](./50-guides/common-pitfalls.md) — 12 jebakan fatal ulasan & media beserta perbandingan kode salah vs benar.

### 60-frontend-integration — Integrasi Frontend B2C & B2B (3 File)

- [b2c-order-review-sync-and-wizard.md](./60-frontend-integration/b2c-order-review-sync-and-wizard.md) — 4-Tier Zero-Polling Sync, `BroadcastChannel`, dan wizard 4-langkah `WriteReviewModal`/`EditReviewModal`.
- [b2c-product-reviews-and-media-ux.md](./60-frontend-integration/b2c-product-reviews-and-media-ux.md) — `ProductReviews.tsx`, tampilan rating kondisional, `meta.aggregate`, dan aturan rendering media universal.
- [b2b-vendor-and-admin-review-ui.md](./60-frontend-integration/b2b-vendor-and-admin-review-ui.md) — `@larisin-b2b/shared-ui` `ProductReviewsSection`, `b2bApi` envelope preserving, `VideoThumbnail`, dan prasyarat P0 backend.

### 90-decisions — Architecture Decision Records (8 File)

- [README.md](./90-decisions/README.md) — Indeks 7 ADR `review-module` (format MADR 4.0).
- [ADR-0001-verified-purchase-eligibility-and-self-healing.md](./90-decisions/ADR-0001-verified-purchase-eligibility-and-self-healing.md) — Hak ulasan berbasis pembelian terverifikasi & *self-healing*.
- [ADR-0002-arithmetic-display-vs-bayesian-ranking-engine.md](./90-decisions/ADR-0002-arithmetic-display-vs-bayesian-ranking-engine.md) — Pemisahan Arithmetic Mean (UI) vs Bayesian Average (ranking).
- [ADR-0003-anti-auto-five-star-and-no-user-self-delete.md](./90-decisions/ADR-0003-anti-auto-five-star-and-no-user-self-delete.md) — Larangan *auto-5-star rating* dan larangan hapus mandiri oleh pengguna.
- [ADR-0004-thirty-day-edit-window-and-unlocked-media-policy.md](./90-decisions/ADR-0004-thirty-day-edit-window-and-unlocked-media-policy.md) — Kebijakan edit 30 hari / 1x kuota dengan media terbuka sesuai UU PDP.
- [ADR-0005-review-first-multipart-video-and-file-gateway.md](./90-decisions/ADR-0005-review-first-multipart-video-and-file-gateway.md) — Unggah media *review-first*, multipart 4-langkah, dan proxy `/part` ke File Gateway.
- [ADR-0006-rest-and-in-process-eventemitter2-over-graphql-kafka-redis.md](./90-decisions/ADR-0006-rest-and-in-process-eventemitter2-over-graphql-kafka-redis.md) — Pilihan REST + `EventEmitter2` in-process menggantikan broker eksternal & cache Redis.
- [ADR-0007-one-level-comment-threading-and-soft-delete.md](./90-decisions/ADR-0007-one-level-comment-threading-and-soft-delete.md) — Diskusi ulasan maksimal 1 level & penghapusan lunak (*soft-delete*).

### 99-history — Histori Migrasi, RFC & Audit (6 File)

- [README.md](./99-history/README.md) — Indeks 5 rekaman historis `review-module`.
- [2026-monolith-migration-review-service.md](./99-history/2026-monolith-migration-review-service.md) — Migrasi Review Service ke Modular Monolith & insiden `order.completed` → `suborder.completed`.
- [2026-fix-flow-review-product-rfc-and-status.md](./99-history/2026-fix-flow-review-product-rfc-and-status.md) — Ringkasan RFC `fix-flow-review-product` dan matriks jujur *Implemented vs Pending*.
- [2026-four-tier-zero-polling-eligibility-sync.md](./99-history/2026-four-tier-zero-polling-eligibility-sync.md) — Evolusi sinkronisasi reaktif 4-tier dan penghapusan tombol Refresh manual.
- [2026-review-media-multipart-and-proxy-evolution.md](./99-history/2026-review-media-multipart-and-proxy-evolution.md) — Evolusi unggah media ulasan & proxy `/part` untuk mengatasi blokir CORS `ETag` MinIO.
- [2026-review-security-and-rbac-gap-audit.md](./99-history/2026-review-security-and-rbac-gap-audit.md) — Rekaman baseline audit keamanan & RBAC P0–P3 per 2026-11-24.
