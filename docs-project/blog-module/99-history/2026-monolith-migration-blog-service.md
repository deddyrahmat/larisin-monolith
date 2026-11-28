---
title: "Record Histori: Migrasi Standalone blog-service ke Larisin Modular Monolith"
module: blog-module
doc_type: history
status: resolved
owner: "@team-blog"
incident_date: 2026-02-26
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/blog/blog.module.ts
  - src/modules/blog/controller/blog.controller.ts
  - src/modules/blog/controller/blog-media.controller.ts
  - src/modules/blog/controller/categories.controller.ts
  - src/modules/blog/controller/tags.controller.ts
  - src/modules/blog/service/blog.service.ts
  - src/modules/blog/repository/blog-prisma.service.ts
  - src/core/infrastructure/file-gateway/file-gateway.module.ts
supersedes:
  - docs/migration-plans/plan-blog.md
  - docs/migration-plans/blog-service/01-overview.md
  - docs/migration-plans/blog-service/02-articles.md
  - docs/migration-plans/blog-service/03-categories-and-tags.md
  - docs/migration-plans/blog-service/04-module-wiring.md
---

# Record Histori: Migrasi Standalone `blog-service` ke Larisin Modular Monolith

## 1. Ringkasan Eksekutif & Kronologi

- **Tanggal Migrasi**: `2026-02-26`
- **Status**: Selesai (*Resolved*) — seluruh kode domain `articles`, `categories`, `tags`, dan media upload telah berjalan di dalam `larisin-monolith/src/modules/blog/`.
- **Ringkasan**: Memindahkan seluruh fungsionalitas dari proyek lama `microservice-larisin/blog-service` ke dalam **Larisin Modular Monolith (NestJS 12 + Fastify + Prisma v7)** dengan tetap mempertahankan database PostgreSQL terisolasi (`larisin_blogs` melalui `BLOG_DATABASE_URL`). Dokumen ini mengonsolidasikan 5 catatan rencana migrasi lama (`docs/migration-plans/plan-blog.md` dan `docs/migration-plans/blog-service/01..04`) sekaligus mendokumentasikan akar masalah hilangnya guard pada `BlogMediaController` selama proses pemisahan controller.

### Kronologi Tahapan Migrasi

| Tahap | Ruang Lingkup | Hasil Verifikasi Kode |
| --- | --- | --- |
| **Tahap 1 — Pemisahan Media** | Mencabut endpoint upload bersarang (`@UseInterceptors(FileInterceptor('file'))` + dependensi lokal storage) dari controller artikel. | Dipindahkan ke `src/modules/blog/controller/blog-media.controller.ts` yang menggunakan `FileUploaderService` dan `FileGatewayModule.register('BLOG_FILE_GATEWAY_TOKEN')`. |
| **Tahap 2 — Migrasi Domain Articles** | Menyalin DTO (`create-article.dto.ts`, `update-article.dto.ts`), `BlogController`, dan `BlogService` serta mengganti `PrismaService` ke `BlogPrismaService`. | Berjalan penuh dengan `BlogPrismaService` (PostgreSQL adapter `@prisma/adapter-pg` + pool `DB_POOL_MAX_BLOG=2`). |
| **Tahap 3 — Migrasi Categories & Tags** | Memindahkan `CategoriesController`, `CategoriesService`, `TagsController`, `TagsService`, dan DTO kategori ke payung `BlogModule`. | Terdaftar lengkap dalam satu modul `src/modules/blog/blog.module.ts`. |
| **Tahap 4 — Pembersihan Residu Broker Pesan** | Audit pasca-migrasi menemukan sisa impor `@nestjs/microservices` (`ClientKafka` / `KAFKA_SERVICE`) pada `blog.service.ts`. | Seluruh `this.kafkaClient?.emit(...)` diganti ke `this.eventEmitter.emit(...)` berbasis `@nestjs/event-emitter` (`EventEmitter2`). |
| **Tahap 5 — Wiring Auth & Build** | Mengimpor `AuthModule` ke `BlogModule` serta mengarahkan guard admin ke `JwtAuthGuard` dan `PermissionsGuard` monolith. | `npm run build` dan `prisma generate` sukses untuk seluruh 9 skema monolith. |

---

## 2. Analisis Akar Masalah (Root Cause Analysis)

Selama eksekusi migrasi, tercatat tiga temuan teknis utama—dua telah diselesaikan tuntas, dan satu meninggalkan celah keamanan yang kemudian teridentifikasi pada audit 2026-11-24:

### A. Residu `ClientKafka` pada `BlogService` (Resolved)

Saat menyalin `articles.service.ts` dari microservice lama, pemanggilan `ClientKafka` (`KAFKA_SERVICE`) untuk event `article.created`, `article.published`, `article.updated`, `article.deleted`, dan `article.viewed` sempat terbawa utuh. Pada Modular Monolith, mempertahankan broker eksternal untuk event internal menimbulkan kegagalan koneksi saat lokal/staging dan bertentangan dengan arsitektur komunikasi in-process.

### B. Ketidakcocokan Multipart Multer dengan Fastify (Resolved)

Controller lama memakai `FileInterceptor` milik Express/Multer. Karena monolith berjalan di atas `FastifyAdapter` + `@fastify/multipart`, metode upload lama tidak kompatibel dan harus dipisahkan ke `BlogMediaController` agar `BlogController` murni menangani JSON DTO.

### C. Akar Masalah Hilangnya Guard pada `BlogMediaController` (Temuan P0 Pasca-Migrasi)

Pada tahap scaffolding awal monolith (sebelum panduan migrasi `01-overview.md` sampai `04-module-wiring.md` dijalankan), `src/modules/blog/controller/blog-media.controller.ts` sudah dibuat lebih dulu sebagai kerangka (*boilerplate*) Fastify multipart uploader untuk `cover`, `inline`, dan `admin/blog/upload`.

- Ketika tim memindahkan `BlogController` dan `CategoriesController`, seluruh dekorator `@UseGuards(JwtAuthGuard, PermissionsGuard)` serta `@RequirePermissions(...)` berhasil disalin dan disesuaikan ke guard monolith.
- Namun karena instruksi `04-module-wiring.md` menyebut *"BlogMediaController (Biarkan tetap ada)"*, tidak ada langkah pengecekan ulang dekorator autentikasi/otorisasi maupun validasi kebijakan upload pada `BlogMediaController`.
- Akibatnya, ketiga endpoint di `BlogMediaController` tetap terbuka secara publik tanpa guard, tetap memanggil metode lawas `uploadImageFromRequest()` (bukan `uploadWithPolicy()` dengan validasi magic-bytes dan batas ukuran), dan menyisipkan `:blogId` mentah ke `target_folder`.

---

## 3. Solusi yang Diterapkan & Dampak Arsitektural

1. **Penggantian Broker ke `EventEmitter2`**: `BlogService` kini menginjeksi `EventEmitter2` in-process dan memancarkan 5 event domain secara ringan tanpa ketergantungan broker eksternal (lihat [ADR-0002](../90-decisions/ADR-0002-in-process-eventemitter2-and-zero-redis-monolith-isolation.md)).
2. **Isolasi Auth Tanpa Panggilan Jaringan Antar-Layanan**: `BlogController` dan `CategoriesController` memakai `JwtAuthGuard` lokal (`JWT_SECRET`) + `PermissionsGuard` langsung dari `AuthModule`, menghilangkan kebutuhan panggilan RPC sinkron ke layanan user eksternal.
3. **Decoupled Media Pipeline**: `BlogModule` mengimpor `FileGatewayModule.register('BLOG_FILE_GATEWAY_TOKEN')` yang terhubung ke `FILE_GATEWAY_BASE_URL` (lihat [ADR-0003](../90-decisions/ADR-0003-decoupled-blog-media-and-dual-format-og-image.md)).
4. **Tindak Lanjut Temuan Pasca-Migrasi**: Celah guard pada `BlogMediaController` beserta temuan query/keamanan lainnya telah dicatat secara resmi pada [Audit Baseline 2026-11-24](./2026-blog-security-and-query-audit-baseline.md) untuk eksekusi patch prioritas P0.

---

## 4. Tautan Dokumen Spesifikasi yang Berlaku

- Arsitektur Modul: [Arsitektur Blog Module](../00-overview/architecture.md)
- Kontrak API Terkini: [Indeks API Reference](../30-api-reference/README.md) · [Blog Media Upload API](../30-api-reference/blog-media-upload.md)
- Alur Bisnis: [Article Publishing Lifecycle](../20-business-flows/article-publishing-lifecycle.md) · [Blog Media Upload & CDN](../20-business-flows/blog-media-upload-and-cdn.md)
- Keputusan Arsitektur: [Indeks ADR](../90-decisions/README.md)
- Laporan Audit Keamanan Terbuka: [Audit Baseline 2026-11-24](./2026-blog-security-and-query-audit-baseline.md)
