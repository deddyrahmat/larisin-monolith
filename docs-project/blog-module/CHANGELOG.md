---
title: Changelog Blog Module & Content-to-Commerce Editorial CMS
module: blog-module
doc_type: reference
status: stable
owner: "@team-blog"
last_reviewed: 2026-11-24
source_of_truth:
  - docs-project/blog-module/README.md
  - docs-project/blog-module/MIGRATION-MAP.md
---

# Changelog: Blog Module & Content-to-Commerce Editorial CMS

Semua perubahan penting pada spesifikasi dokumentasi dan arsitektur `blog-module` dicatat pada berkas ini mengacu pada [Keep a Changelog](https://keepachangelog.com/id/1.1.0/).

---

## [2026.1-LTS] - 2026-11-24

### Added

- Pembangunan struktur dokumentasi lengkap `docs-project/blog-module/` (**36 file**) mengikuti kerangka *Diátaxis* dan *gold-template* `user-module/`, `vendor-module/`, `order-module/`, `payment-module/`, serta `review-module/`.
- Konsolidasi dan pemetaan **28 kelompok/file dokumen legacy** dari `larisin-monolith/docs/` melalui [MIGRATION-MAP.md](./MIGRATION-MAP.md) (termasuk 7 dokumen inti `docs/blog-module/*`, 5 berkas migrasi `blog-service`, 9 dokumen cross-cutting & RBAC, dan 7 kelompok arsip polyrepo/microservice).
- Dokumentasi *code-verified* untuk seluruh **13 file kode sumber** di `src/modules/blog/`, **17 REST endpoints** di 4 controller, **5 model Prisma** & **1 enum** (`src/prisma/blog/schema.prisma`), **5 global RBAC permissions** (`blog:read_all`, `blog:create`, `blog:update`, `blog:delete`, `blog:manage`), **5 emitted events** (`article.*`, seluruhnya orphan), **0 `@Cron`**, **0 direct Redis keys**, dan integrasi File Gateway (`BLOG_FILE_GATEWAY_TOKEN`).
- Penambahan panduan lengkap **Admin CMS Editor (`remote-admin`)** pada [60-frontend-integration/b2b-admin-cms-editor.md](./60-frontend-integration/b2b-admin-cms-editor.md), pemisahan panduan **SEO/OG/Social Share** dan **Mobile React Native**, **4 Production Runbooks** pada [40-security/data-privacy-and-operations.md](./40-security/data-privacy-and-operations.md), 5 ADR berformat **MADR 4.0**, dan 2 catatan histori di `99-history/`.

### Changed

- **Rekonsiliasi Penuh terhadap Kode Aktual (`src/modules/blog/`, `src/prisma/blog/schema.prisma`, `scripts/seed/seed-blog.ts`)**:
  - Menghilangkan seluruh kontradiksi era microservice (port `3005`/`3006`/`3007`, Kong Gateway, Express adapter, verifikasi RS256 + gRPC `ValidateUser`, izin lama, `ThrottlerGuard`, `Helmet`, `GET /health` Terminus, dan kerusakan *find-and-replace* di panduan lama) serta menggantinya dengan realita Modular Monolith (NestJS 12 Fastify, Prisma 7 `@prisma/adapter-pg`, `PORT=8010`, JWT HS256 lokal, `ApiRateLimitGuard`, `BLOG_DATABASE_URL`, `DB_POOL_MAX_BLOG=2`, `BLOG_FILE_GATEWAY_TOKEN`).
  - Meluruskan fakta endpoint & kontrak aktual: seluruh 3 rute `BlogMediaController` (`cover`, `inline`, `admin/blog/upload`), kolom exact `metaDesc`, ketiadaan parameter `sort` di `GET /blog/articles`, paginasi `{ total, page, limit, totalPages }` (tanpa `hasNext`/`hasPrev`), dan ketiadaan auto-kalkulasi `readingTime` di backend.
- Menambahkan blok `> [!WARNING] Implementation Note` secara jujur untuk seluruh **24 temuan *security gap*, bug, & *technical debt* (P0–P3)**: 3 endpoint `BlogMediaController` tanpa `@UseGuards`, celah Stored XSS pada `content`/`thumbnailUrl`, celah SVG XSS/MIME spoofing/path traversal `:blogId`, bug query `findAllPublic` (`category` + `search` bergabung `OR` bukan `AND`), kebocoran email admin internal sebagai `authorName` publik, `@Query('status') status?: any` 500, unbounded `limit` + tarik penuh `@db.Text content`, N+1 tag upsert & crash duplikat `P2002`, `update()` tidak emit `article.published` & menghapus `publishedAt` saat `ARCHIVED`, `GET /blog/tags` membocorkan hitungan artikel `DRAFT`/`ARCHIVED`, 5 orphan `article.*` events, dan 0 file `*.spec.ts`.
