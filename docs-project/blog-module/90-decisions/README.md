---
title: "Indeks Architecture Decision Records (ADR) — Blog Module"
module: blog-module
doc_type: reference
status: stable
owner: "@team-blog"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/blog/blog.module.ts
  - src/modules/blog/controller/blog.controller.ts
  - src/modules/blog/controller/blog-media.controller.ts
  - src/modules/blog/service/blog.service.ts
  - src/prisma/blog/schema.prisma
---

# Indeks Architecture Decision Records (ADR) — Blog Module

Direktori ini menyimpan seluruh keputusan arsitektur permanen (*Architecture Decision Records*) untuk `blog-module` menggunakan format **MADR 4.0**. Setiap ADR mendokumentasikan konteks permasalahan, *decision drivers*, opsi yang dipertimbangkan, keputusan terpilih, konsekuensi positif maupun negatif (*trade-off*), serta pemicu peninjauan ulang (*revisit trigger*) di masa depan.

---

## Daftar Keputusan Arsitektur

| ID | Judul Keputusan | Status | Ringkasan Inti |
| --- | --- | --- | --- |
| [ADR-0001](./ADR-0001-denormalized-author-and-logical-product-embeds.md) | Denormalisasi Author & Logical Reference `productEmbeds` | `accepted` | Menyimpan `authorId`/`authorName` terdenormalisasi dan relasi logis `productId` (`article_products`) tanpa cross-database FK demi isolasi database `larisin_blogs` dan harga produk real-time. |
| [ADR-0002](./ADR-0002-in-process-eventemitter2-and-zero-redis-monolith-isolation.md) | In-Process `EventEmitter2` & Isolasi Zero-Redis di Monolith | `accepted` | Mengganti broker Kafka eksternal dengan `EventEmitter2` in-process dan menjaga modul blog bebas dependensi Redis lokal dengan pool PostgreSQL terisolasi (`DB_POOL_MAX_BLOG=2`). |
| [ADR-0003](./ADR-0003-decoupled-blog-media-and-dual-format-og-image.md) | Decoupled Blog Media Upload & Dual-Format OpenGraph Image | `accepted` | Memisahkan upload media biner ke `BlogMediaController` (File Gateway MinIO `.webp`) sambil men-transcode `og:image` ke Progressive JPEG `1200×630` via BFF `/api/og-image`. |
| [ADR-0004](./ADR-0004-server-first-isr-and-four-scenario-graceful-degradation.md) | Server-First ISR (`revalidate=60`) & 4-Scenario Graceful Degradation | `accepted` | Mengunci determinisme SSR via tie-breaker `publishedAt DESC, id DESC` + prop `initialArticles` dan menerapkan 4 skenario fallback B2C agar blog bebas blank screen dan bebas Hydration Error. |
| [ADR-0005](./ADR-0005-global-rbac-blog-permissions-and-hard-delete-tradeoffs.md) | Global RBAC `blog:*` Permissions & Trade-Off Hard Delete Artikel | `accepted` | Membatasi CMS blog pada portal admin global (`blog:*`), melindungi integritas kategori via `onDelete: Restrict`, serta menerima trade-off hard delete artikel dengan pemicu revisi soft-delete. |

---

## Panduan Menambah ADR Baru

1. Salin templat baku dari `docs-project/_templates/adr.md`.
2. Gunakan penomoran urut berikutnya (`ADR-0006-<slug-kebab-case>.md`).
3. Pastikan seluruh jalur pada `source_of_truth` menunjuk ke file nyata di repositori dan tambahkan baris baru pada tabel indeks di atas.
4. Tautkan ADR baru pada [Arsitektur Modul](../00-overview/architecture.md) atau dokumen hidup yang relevan di `../20-business-flows/` maupun `../60-frontend-integration/`.
