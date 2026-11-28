---
title: Blog Module & Content-to-Commerce Editorial CMS
module: blog-module
doc_type: explanation
status: stable
owner: "@team-blog"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/blog/blog.module.ts
  - src/modules/blog/controller/blog.controller.ts
  - src/modules/blog/controller/blog-media.controller.ts
  - src/modules/blog/repository/blog-prisma.service.ts
  - src/prisma/blog/schema.prisma
  - scripts/seed/seed-blog.ts
  - .env.example
---

# Blog Module & Content-to-Commerce Editorial CMS

> **Versi Dokumen**: 2026.1-LTS | **Standar Industri**: E-Commerce Enterprise 2026 (Clean Architecture, Content-to-Commerce & Server-First ISR)
> **Subsystem**: `src/modules/blog/` (13 file kode sumber, 4 controller classes, 17 REST endpoints, 0 `@Cron`, 0 WebSocket)
> **Base Rute**: `/api/v1/blog/*`, `/api/v1/admin/blog/*`, dan `/api/v1/blogs/:blogId/media/*`
> **Port Server**: `PORT=8010` (`.env.example`, fallback `8000` di `src/main.ts`)
> **Database**: PostgreSQL Dedicated DB `larisin_blogs` (`BLOG_DATABASE_URL`, Prisma Schema `src/prisma/blog/schema.prisma`)

---

## 1. Ringkasan Eksekutif

**Blog Module** adalah mesin manajemen konten editorial (*Content-to-Commerce CMS*) pada platform **Larisin Monolith**. Modul ini mengelola siklus hidup artikel edukasi, panduan belanja, dan inspirasi produk (`DRAFT` → `PUBLISHED` → `ARCHIVED`), taksonomi kategori & tag populer, penyematan referensi ID produk (*Native Product Embedding* melalui tabel `ArticleProduct`), penghitung kunjungan publik (`viewCount`), serta unggah media sampul (*cover*) & gambar sisipan (*inline*) melalui **File Gateway**.

Mengikuti prinsip **Clean Architecture** dan **Separation of Concerns (SoC)**, `BlogModule` dirancang **terisolasi penuh** (*read/write isolated*): modul ini **tidak** mengekspor kontrak sinkron ke modul lain, **tidak** memanggil `ProductCatalogModule` atau `UserModule` secara sinkron di backend (kartu produk dihidrasi paralel oleh frontend B2C & Mobile), dan menyimpan snapshot `authorName` secara denormalisasi di tabel `articles`.

---

## 2. Cakupan Sub-Domain (Bounded Context)

```mermaid
flowchart TD
    subgraph BlogModule ["Blog Module (Content-to-Commerce Bounded Context)"]
        PUB["Public Discovery & Telemetry<br/>(Articles, Featured, Related, View Counter)"]
        CMS["Admin Editorial CMS<br/>(Draft/Publish/Archive, Tags Upsert, Hard Delete)"]
        TAX["Taxonomy & Product Embedding<br/>(BlogCategory Restrict, Popular Tags, ArticleProduct)"]
        MEDIA["Decoupled Blog Media<br/>(Cover, Inline & Generic Upload)"]
    end

    B2C["B2C Web (apps/storefront & apps/blog)<br/>+ Mobile RN"] -->|"HTTPS /api/v1/blog/*"| PUB
    B2C -->|"Hydrate productEmbeds[]"| CATALOG["Product Catalog Module<br/>(GET /api/v1/products/:id)"]
    ADMIN["Admin CMS (remote-admin)"] -->|"HTTPS /api/v1/admin/blog/*<br/>JWT HS256 + blog:*"| CMS
    ADMIN -->|"HTTPS /api/v1/blogs/:id/media/*"| MEDIA
    CMS -->|"Auth & Global RBAC"| AUTH["AuthModule<br/>(JwtAuthGuard & PermissionsGuard)"]
    CMS -.->|"Orphan Events: article.* (0 listeners)"| EE["EventEmitter2"]
    MEDIA -->|"BLOG_FILE_GATEWAY_TOKEN"| FG["File Gateway :8001<br/>(MinIO & WebP 1920x1080)"]
    BlogModule -->|"Prisma 7 (@prisma/adapter-pg)"| PG[("PostgreSQL 16<br/>DB: larisin_blogs")]
```

| Sub-Domain | Controller / Komponen Utama | Tanggung Jawab Inti |
|---|---|---|
| **Public Discovery & Telemetry** | `BlogController`, `BlogService` | Menyajikan artikel terbit (`PUBLISHED`) berpaginasi, unggulan (*featured*), detail slug, artikel terkait, dan penghitung `viewCount` atomik |
| **Admin Editorial CMS** | `BlogController`, `BlogService`, `CreateArticleDto`, `UpdateArticleDto` | CRUD artikel editorial dengan RBAC global (`blog:*`), auto-upsert tag, serta emisi 5 event `article.*` `[Orphan — Belum Ada Listener]` (`article.published` hanya di `create()`, belum di `update()`) |
| **Taxonomy & Product Embedding** | `CategoriesController`, `TagsController`, `CategoriesService`, `TagsService` | Daftar & pengelolaan kategori (`onDelete: Restrict`), tag populer berdasarkan `_count.articles`, dan penyimpanan referensi `ArticleProduct` |
| **Decoupled Blog Media** | `BlogMediaController`, `FileUploaderService` | Unggah gambar cover (`16:9`), gambar sisipan editor, dan upload umum ke File Gateway (`BLOG_FILE_GATEWAY_TOKEN`) |

---

## 3. Spesifikasi Teknis Aktual (Code-Verified)

```yaml
Subsystem: Blog Module (Content-to-Commerce Editorial CMS)
Framework: NestJS 12 (Fastify Adapter, @fastify/multipart 50MB) + TypeScript 6
Package Manager: pnpm | Linter: oxlint
Test Runner: Node.js Native Test Runner (npx.cmd tsx --test / npx tsx --test)
Port HTTP: PORT=8010 (.env.example) | Fallback 8000 (src/main.ts)
Global Prefix: /api/v1
Database: PostgreSQL 16 (Dedicated DB: larisin_blogs, Schema: public)
Database Env & Pool: BLOG_DATABASE_URL (DB_POOL_MAX_BLOG=2, DB_SLOW_QUERY_THRESHOLD_MS=150)
ORM: Prisma Client v7 (@prisma/adapter-pg, output: @prisma/client-blog)
Relational Models: 5 Tables (BlogCategory, Tag, Article, ArticleTag, ArticleProduct), 1 Enum (ArticleStatus)
Migrations: Tidak ada folder migrations/ (menggunakan prisma db push)
Seeding: scripts/seed/seed-blog.ts (6 kategori, 18 tag, 25 artikel PUBLISHED)
In-Memory Store (Redis): 0 key langsung di BlogModule (hanya shared ApiRateLimitGuard: public_read 240/60s, mutation 90/60s)
Scheduled Jobs (@Cron): 0 | WebSocket Gateways: 0
Auth & RBAC:
  - JWT HS256 lokal (JwtAuthGuard, 0 panggilan gRPC)
  - 5 Global Permissions di seed-user.ts: blog:read_all, blog:create, blog:update, blog:delete, blog:manage
  - 0 Tenant Permissions (eksklusif Admin / Super Admin; tidak tersedia di portal Vendor)
  - P0 ALERT: 3 endpoint BlogMediaController saat ini BELUM memasang @UseGuards!
Inter-Module Communication:
  - Exported Sync: 0 (direktori src/modules/blog/contract/ kosong)
  - Consumed Sync: AuthModule & FileGatewayModule.register('BLOG_FILE_GATEWAY_TOKEN')
  - Async Events: 5 Emitted (article.viewed, article.created, article.published [hanya di create(), belum di update()], article.updated, article.deleted -> [Orphan — Belum Ada Listener]; catatan: update() ke ARCHIVED/DRAFT me-reset publishedAt = null), 0 Listened
Standard Response: ResponseInterceptor & GlobalExceptionFilter
```

---

## 4. Quickstart 5 Menit untuk Junior Developer

Untuk menjalankan `blog-module` beserta 6 kategori, 18 tag, dan 25 artikel demo di mesin lokal:

1. Pastikan `.env` memuat `BLOG_DATABASE_URL`, `DB_POOL_MAX_BLOG=2`, `FILE_GATEWAY_BASE_URL`, dan `BLOG_FILE_GATEWAY_TOKEN`.
2. Jalankan instalasi, generate Prisma Client, sinkronisasi skema database blog, seeding data demo, dan jalankan server monolith:

```bash
cd larisin-monolith
pnpm install
pnpm run prisma:generate
pnpm exec prisma db push --schema=src/prisma/blog/schema.prisma
pnpm run seed -- --only=blog
pnpm run start:dev
```

3. Verifikasi endpoint publik artikel, artikel unggulan, kategori, dan tag populer:

```bash
curl -s "http://localhost:8010/api/v1/blog/articles?page=1&limit=3" | head -c 400
curl -s "http://localhost:8010/api/v1/blog/categories" | head -c 300
curl -s "http://localhost:8010/api/v1/blog/tags?limit=5" | head -c 300
```

> [!WARNING] Implementation Note
> Sebelum men-deploy ke lingkungan publik atau produksi, perhatikan **3 temuan keamanan P0** pada kode aktual: seluruh 3 rute unggah di `BlogMediaController` belum memasang `@UseGuards(JwtAuthGuard, PermissionsGuard)`, konten HTML `articles.content` belum disanitasi di server (*Stored XSS*), dan unggah gambar masih memakai `uploadImageFromRequest()` legacy tanpa validasi *magic bytes* / anti-SVG. Seluruh 24 temuan aktual (P0–P3) tercatat rinci di [Security Controls & Backlog](./40-security/security-controls.md).

---

## 5. Jalur Membaca Sesuai Peran (Reader Pathways)

| Peran Anda | Urutan Dokumen yang Disarankan | Estimasi Waktu |
|---|---|---|
| **Junior Backend Developer (Baru Bergabung)** | [Arsitektur](./00-overview/architecture.md) → [Glosarium](./00-overview/glossary.md) → [ERD & Kamus Data](./10-data-model/erd-and-data-dictionary.md) → [Setup Lokal](./50-guides/local-setup-and-configuration.md) → [Common Pitfalls](./50-guides/common-pitfalls.md) | 35 menit |
| **Backend Engineer (Fitur CMS / API / Keamanan)** | [Article Publishing Lifecycle](./20-business-flows/article-publishing-lifecycle.md) → [Public Discovery & Telemetry](./20-business-flows/public-discovery-and-view-telemetry.md) → [Blog Media Upload](./20-business-flows/blog-media-upload-and-cdn.md) → [Protecting a Blog Endpoint](./50-guides/protecting-a-blog-endpoint.md) | 40 menit |
| **Frontend Engineer (B2C Web, SEO & Mobile)** | [API Overview](./30-api-reference/README.md) → [B2C Blog & Storefront UX](./60-frontend-integration/b2c-blog-and-storefront-ux.md) → [SEO, OG & Social Sharing](./60-frontend-integration/seo-og-and-social-sharing.md) → [Mobile Blog Integration](./60-frontend-integration/mobile-blog-integration.md) | 40 menit |
| **Frontend Engineer (Admin CMS `remote-admin`)** | [Admin Articles & Categories API](./30-api-reference/admin-articles-and-categories.md) → [Blog Media Upload API](./30-api-reference/blog-media-upload.md) → [B2B Admin CMS Editor](./60-frontend-integration/b2b-admin-cms-editor.md) | 25 menit |
| **Security, SRE & QA Engineer** | [Permission Catalog](./40-security/permission-catalog.md) → [Security Controls & Backlog](./40-security/security-controls.md) → [Data Privacy & Runbooks](./40-security/data-privacy-and-operations.md) → [Testing Strategy](./50-guides/testing.md) | 35 menit |
| **Tech Lead & Software Architect** | [Arsitektur](./00-overview/architecture.md) → [Indeks ADR](./90-decisions/README.md) → [Histori & Audit](./99-history/README.md) → [Peta Migrasi Legacy](./MIGRATION-MAP.md) | 25 menit |

---

## 6. Indeks Lengkap Dokumentasi (`blog-module/` — 36 File)

### Root Modul (3 File)

- [README.md](./README.md) — Landing page, spesifikasi code-verified, quickstart, dan indeks penuh.
- [CHANGELOG.md](./CHANGELOG.md) — Log versi dokumentasi dan rekonsiliasi kode aktual.
- [MIGRATION-MAP.md](./MIGRATION-MAP.md) — Peta audit konsolidasi 28 kelompok/file dokumen legacy `docs/`.

### 00-overview — Arsitektur & Glosarium (2 File)

- [architecture.md](./00-overview/architecture.md) — Mental model, diagram C4 Container & Component, pipeline HTTP, dan batas kegagalan.
- [glossary.md](./00-overview/glossary.md) — Kamus 24+ istilah Content-to-Commerce, SEO/OG, media CDN, dan RBAC.

### 10-data-model — Database & Redis (2 File)

- [erd-and-data-dictionary.md](./10-data-model/erd-and-data-dictionary.md) — ERD Mermaid 5 tabel & 1 enum, kamus kolom, PII UU PDP, indeks, pool DB, dan isi seed.
- [redis-keys.md](./10-data-model/redis-keys.md) — Realita 0 key Redis langsung di `BlogModule`, shared `ApiRateLimitGuard`, dan rekomendasi cache.

### 20-business-flows — Alur Bisnis End-to-End (4 File)

- [article-publishing-lifecycle.md](./20-business-flows/article-publishing-lifecycle.md) — Siklus `DRAFT` → `PUBLISHED` → `ARCHIVED`, upsert tag, hard-delete, dan event.
- [taxonomy-and-product-embedding.md](./20-business-flows/taxonomy-and-product-embedding.md) — Kategori `onDelete: Restrict`, tag populer, dan *Native Product Embedding*.
- [public-discovery-and-view-telemetry.md](./20-business-flows/public-discovery-and-view-telemetry.md) — Listing publik, featured, related, tie-breaker ordering, dan `viewCount`.
- [blog-media-upload-and-cdn.md](./20-business-flows/blog-media-upload-and-cdn.md) — Unggah cover/inline/generic via File Gateway & peringatan keamanan P0.

### 30-api-reference — Referensi API & Event Internal (5 File)

- [README.md](./30-api-reference/README.md) — Amplop standar, rate limit, paginasi, dan indeks 17 REST endpoints.
- [public-blog-and-taxonomy.md](./30-api-reference/public-blog-and-taxonomy.md) — 7 rute publik artikel, kategori, tag, dan view counter.
- [admin-articles-and-categories.md](./30-api-reference/admin-articles-and-categories.md) — 7 rute admin CMS artikel & kategori beserta 4 DTO.
- [blog-media-upload.md](./30-api-reference/blog-media-upload.md) — 3 rute unggah media `BlogMediaController` & kontrak upstream File Gateway.
- [error-codes-and-events.md](./30-api-reference/error-codes-and-events.md) — Katalog kode galat, raw exceptions, 0 kontrak, dan 5 event `article.*` orphan.

### 40-security — Keamanan, RBAC & Operasional (3 File)

- [permission-catalog.md](./40-security/permission-catalog.md) — Matriks 17 rute, 5 izin global `blog:*`, dan celah P0 media tanpa guard.
- [security-controls.md](./40-security/security-controls.md) — Pertahanan berlapis & tabel lengkap *Security & Tech Debt Backlog (P0–P3)*.
- [data-privacy-and-operations.md](./40-security/data-privacy-and-operations.md) — Matriks UU PDP (kebocoran email admin `authorName`), SLI/SLO, dan 4 Production Runbooks.

### 50-guides — Panduan Praktis Developer (4 File)

- [local-setup-and-configuration.md](./50-guides/local-setup-and-configuration.md) — Konfigurasi `.env`, Prisma push, `seed-blog.ts`, dan smoke test lokal.
- [protecting-a-blog-endpoint.md](./50-guides/protecting-a-blog-endpoint.md) — 4 resep TypeScript menutup celah P0/P1 pada media, query publik, XSS, dan DTO.
- [testing.md](./50-guides/testing.md) — Status 0 test aktual, panduan `npx.cmd tsx --test` & `oxlint`, 2 template unit test, dan 14-case QA Matrix.
- [common-pitfalls.md](./50-guides/common-pitfalls.md) — 12 jebakan fatal Blog & CMS beserta perbandingan kode salah vs benar.

### 60-frontend-integration — Integrasi Frontend Web, SEO, CMS & Mobile (4 File)

- [b2c-blog-and-storefront-ux.md](./60-frontend-integration/b2c-blog-and-storefront-ux.md) — Multi-Zones, Server-First ISR, 4-Scenario Graceful Degradation, `SafeImage`, dan Product Embedding.
- [seo-og-and-social-sharing.md](./60-frontend-integration/seo-og-and-social-sharing.md) — Canonical origin, Dual-Format `/api/og-image` JPEG, Polymorphic Share + UTM, dan Offline QR PNG.
- [b2b-admin-cms-editor.md](./60-frontend-integration/b2b-admin-cms-editor.md) — `remote-admin` CMS, upload paralel cover/inline, kalkulasi `readingTime`/slug, dan modal hapus Crimson Rose.
- [mobile-blog-integration.md](./60-frontend-integration/mobile-blog-integration.md) — React Native (`HomeBlogSection`, sanitasi pencarian/HTML, `EmbeddedProductCard`).

### 90-decisions — Architecture Decision Records (6 File)

- [README.md](./90-decisions/README.md) — Indeks 5 ADR `blog-module` (format MADR 4.0).
- [ADR-0001-denormalized-author-and-logical-product-embeds.md](./90-decisions/ADR-0001-denormalized-author-and-logical-product-embeds.md) — Denormalisasi `authorName` & referensi logis `ArticleProduct`.
- [ADR-0002-in-process-eventemitter2-and-zero-redis-monolith-isolation.md](./90-decisions/ADR-0002-in-process-eventemitter2-and-zero-redis-monolith-isolation.md) — `EventEmitter2` in-process dan isolasi monolith tanpa Redis cache.
- [ADR-0003-decoupled-blog-media-and-dual-format-og-image.md](./90-decisions/ADR-0003-decoupled-blog-media-and-dual-format-og-image.md) — Upload media terpisah via File Gateway & Dual-Format OG Image.
- [ADR-0004-server-first-isr-and-four-scenario-graceful-degradation.md](./90-decisions/ADR-0004-server-first-isr-and-four-scenario-graceful-degradation.md) — Server-First ISR deterministik & 4-skenario ketahanan B2C.
- [ADR-0005-global-rbac-blog-permissions-and-hard-delete-tradeoffs.md](./90-decisions/ADR-0005-global-rbac-blog-permissions-and-hard-delete-tradeoffs.md) — Global RBAC `blog:*` (eksklusif Admin) & kompromi *hard-delete* artikel.

### 99-history — Histori Migrasi & Audit (3 File)

- [README.md](./99-history/README.md) — Indeks 2 rekaman historis `blog-module`.
- [2026-monolith-migration-blog-service.md](./99-history/2026-monolith-migration-blog-service.md) — Migrasi Blog Service ke Modular Monolith, refaktor `EventEmitter2`, dan pemisahan `BlogMediaController`.
- [2026-blog-security-and-query-audit-baseline.md](./99-history/2026-blog-security-and-query-audit-baseline.md) — Rekaman baseline audit forensik P0–P3 per 2026-11-24.
