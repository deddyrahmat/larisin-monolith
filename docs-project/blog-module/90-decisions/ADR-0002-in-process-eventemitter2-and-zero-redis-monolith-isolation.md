---
title: "ADR-0002: In-Process EventEmitter2 & Isolasi Zero-Redis di Monolith"
module: blog-module
doc_type: adr
status: accepted
owner: "@team-blog"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/blog/blog.module.ts
  - src/modules/blog/service/blog.service.ts
  - src/modules/blog/repository/blog-prisma.service.ts
  - src/core/database/database-pool.helper.ts
  - src/app.module.ts
---

# ADR-0002: In-Process `EventEmitter2` & Isolasi Zero-Redis di Monolith

## Context and Problem Statement

Pada era microservice lama (`microservice-larisin/blog-service`), modul blog menggunakan broker pesan eksternal (`ClientKafka`) untuk memancarkan event siklus hidup artikel (`article.created`, `article.published`, `article.updated`, `article.deleted`, `article.viewed`). Saat dikonsolidasikan ke dalam **Larisin Modular Monolith (NestJS 12 + Fastify)**, mempertahankan koneksi Kafka khusus untuk event editorial menambah overhead operasional, kompleksitas deployment, serta titik kegagalan jaringan yang tidak sepadan.

Selain itu, modul blog memiliki volume penulisan rendah dan beban baca yang sebagian besar sudah diserap oleh Next.js ISR (`revalidate = 60`) serta Cloudflare Edge CDN. Tim perlu memutuskan apakah `blog-module` membutuhkan layer cache Redis lokal dan seberapa besar alokasi pool koneksi PostgreSQL yang tepat.

---

## Decision Drivers

- **Kesederhanaan Operasional Modular Monolith**: Mengeliminasi broker pesan eksternal untuk komunikasi event antar-modul di dalam proses Node.js yang sama.
- **Efisiensi Resource Infrastruktur**: Menghemat memori Redis dan koneksi PostgreSQL pada deployment multi-database (9 database Prisma di satu proses monolith).
- **Keterbukaan Ekstensi Event**: Tetap mempertahankan titik hook event domain agar modul analitik, notifikasi, atau audit dapat berlangganan di masa depan tanpa mengubah `BlogService`.
- **Anti-Cache-Inconsistency**: Menghindari bug cache basi (*stale cache*) antara admin CMS dan halaman publik akibat invalidasi Redis manual yang rawan terlewat.

---

## Considered Options

- **Opsi 1**: Gunakan `EventEmitter2` in-process (`@nestjs/event-emitter`) untuk 5 event domain blog, tanpa layer cache Redis lokal di `BlogModule`, serta isolasi pool PostgreSQL asimetris (`DB_POOL_MAX_BLOG=2`).
- **Opsi 2**: Pertahankan broker Kafka eksternal dan tambahkan Redis caching (`blog:article:<slug>`, `blog:featured`) di dalam `BlogService`.
- **Opsi 3**: Hapus seluruh mekanisme event dan gunakan pemanggilan service langsung antar-modul tanpa event bus.

---

## Decision Outcome

Opsi terpilih: **Opsi 1**, karena paling sesuai dengan arsitektur Modular Monolith Larisin 2026:

- `BlogService` hanya menginjeksi `BlogPrismaService` dan `EventEmitter2` untuk memancarkan 5 event (`article.created`, `article.published` *(hanya di `create()`, belum di `update()`)*, `article.updated`, `article.deleted`, `article.viewed`) — seluruhnya saat ini berstatus `[Orphan — Belum Ada Listener]`.
- `BlogModule` tidak mengimpor `RedisModule` maupun mengelola key Redis sendiri (satu-satunya penggunaan Redis yang menyentuh rute blog adalah `ApiRateLimitGuard` global pada `AppModule`, sebagaimana dicatat di [Redis Keys](../10-data-model/redis-keys.md)).
- `BlogPrismaService` mengalokasikan pool koneksi kecil terisolasi (`defaultMax: 2`, dapat di-override via `DB_POOL_MAX_BLOG`) melalui `createOptimizedPgPool`.

### Positive Consequences

- Pengurangan kompleksitas infrastruktur secara drastis: `blog-module` tidak memerlukan cluster Kafka maupun orkestrasi invalidasi Redis lokal.
- Latensi emit event menjadi sub-milidetik (in-memory) dan tidak pernah memblokir respons HTTP bila belum ada consumer aktif.
- Pool PostgreSQL `larisin_blogs` terlindungi dengan batas koneksi rendah sehingga tidak berebut kuota `max_connections` dengan modul kritikal transaksi seperti `order-module` dan `payment-module`.

### Negative Consequences

- **Tidak Ada Persistence / Replay Event**: Event `EventEmitter2` bersifat *ephemeral* di memori proses; jika monolith restart saat pemrosesan asinkron, event tidak otomatis di-replay seperti di Kafka.
- **Belum Ada Listener Aktif & Celah Event `article.published`**: Per audit 2026-11-24, belum ada `@OnEvent('article.*')` consumer yang terdaftar di monolith, dan `BlogService.update()` belum memancarkan `article.published` saat transisi `DRAFT → PUBLISHED`.
- **Beban Write Langsung ke PostgreSQL untuk `incrementViews`**: Setiap `PATCH /api/v1/blog/articles/:slug/views` menjalankan `UPDATE articles SET viewCount = viewCount + 1` langsung ke PostgreSQL dengan pool maksimal 2 koneksi.
- **Revisit Trigger**: Tinjau ulang keputusan ini (tambahkan Redis write-behind buffer untuk `viewCount` atau caching query) jika trafik blog menembus `> 500 RPS` secara berkelanjutan atau jika lonjakan `PATCH .../views` menyebabkan antrean koneksi pada pool `DB_POOL_MAX_BLOG`.

---

## Pros and Cons of the Options

### Opsi 1: `EventEmitter2` In-Process + Zero-Redis Lokal + Pool Asimetris (`max=2`)

- **Good**, karena ringan, minim ketergantungan eksternal, bebas bug invalidasi cache Redis, dan menjaga batas sumber daya monolith tetap hemat.
- **Bad**, karena tidak memiliki jaminan durability event lintas restart dan `incrementViews` langsung menulis ke PostgreSQL.

### Opsi 2: Kafka Eksternal + Redis Cache Lokal

- **Good**, karena mendukung replay event lintas layanan dan menyerap lonjakan read/write view count di Redis.
- **Bad**, karena overkill untuk volume editorial saat ini, membutuhkan perawatan broker Kafka tambahan, dan rawan inkonsistensi cache setelah update/delete di CMS.

### Opsi 3: Tanpa Event Bus Sama Sekali

- **Good**, karena kode `BlogService` paling minimalis.
- **Bad**, karena mengunci modul pada *tight coupling* jika nanti `NotificationModule`, `AnalyticsModule`, atau sistem revalidasi ISR otomatis ingin bereaksi terhadap publikasi artikel.
