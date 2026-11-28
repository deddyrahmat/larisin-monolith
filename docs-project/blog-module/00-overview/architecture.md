---
title: Arsitektur Blog Module (Content-to-Commerce CMS)
module: blog-module
doc_type: explanation
status: stable
owner: "@team-blog"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/blog/blog.module.ts
  - src/modules/blog/controller/blog.controller.ts
  - src/modules/blog/controller/blog-media.controller.ts
  - src/modules/blog/controller/categories.controller.ts
  - src/modules/blog/controller/tags.controller.ts
  - src/modules/blog/service/blog.service.ts
  - src/modules/blog/service/categories.service.ts
  - src/modules/blog/service/tags.service.ts
  - src/modules/blog/repository/blog-prisma.service.ts
---

# Arsitektur Blog Module (Content-to-Commerce CMS)

Dokumen ini menjelaskan **gambaran besar (*mental model*)**, diagram arsitektur C4 Container & Component, alur permintaan HTTP, batas komunikasi lintas modul, serta batas ketahanan kegagalan (*failure-mode boundaries*) dari `BlogModule` agar mudah dipahami dan dirawat oleh *junior developer*.

---

## 1. Mental Model untuk Junior Developer

Bayangkan **Blog Module** sebagai **"Kantor Redaksi Majalah Digital"** yang terhubung longgar (*loosely coupled*) dengan etalase toko Larisin. Lima prinsip berikut mendefinisikan desainnya:

1. **Content-to-Commerce Tanpa Tight Coupling**: Artikel dapat menyematkan daftar ID produk (`ArticleProduct.productId`), tetapi `BlogModule` **tidak** memanggil `ProductCatalogModule` di backend. Halaman artikel di B2C Web dan Mobile RN mengambil data artikel dulu, lalu secara paralel menghidrasi kartu produk (harga, stok, rating real-time) dari katalog sehingga artikel tetap cepat dan tidak ikut tumbang jika katalog melambat.
2. **Denormalisasi Penulis (*Read-Heavy Optimization*)**: Tabel `articles` menyimpan `authorId` dan `authorName` sekaligus agar halaman publik tidak perlu menembak database `larisin_users` pada setiap kunjungan pembaca *(lihat Implementation Note mengenai kebocoran email admin saat pembuatan artikel)*.
3. **Upload Media Terpisah (*Decoupled Media Pipeline*)**: Unggah gambar sampul dan gambar sisipan editor dipisahkan ke `BlogMediaController` yang langsung meneruskan berkas ke **File Gateway (:8001)** (`BLOG_FILE_GATEWAY_TOKEN`) agar form simpan artikel (`POST`/`PUT /admin/blog/articles`) murni berupa JSON ringan.
4. **Isolasi Penuh Tanpa Kontrak & Tanpa Redis Cache**: `BlogModule` tidak mengekspor kontrak sinkron apa pun (direktori `src/modules/blog/contract/` kosong), tidak menyuntik `RedisService`, tidak menjalankan `@Cron`, dan tidak memiliki WebSocket Gateway. Kecepatan baca di sisi publik bertumpu pada **Server-First ISR (`revalidate = 60`)** di Next.js dan CDN.
5. **Event-Driven In-Process (Saat Ini Masih Orphan & Perlu Dilengkapi di `update()`)**: `BlogService` memancarkan 5 event `EventEmitter2` (`article.viewed`, `article.created`, `article.published`, `article.updated`, `article.deleted`), namun (a) seluruh 5 event saat ini berstatus **`[Orphan — Belum Ada Listener]`** (belum ada pipeline analitik, notifikasi, atau search indexer yang mengonsumsinya hari ini), dan (b) khusus **`article.published`**, kode aktual **hanya memancarkannya saat `create()`** (ketika artikel langsung dibuat berstatus `PUBLISHED`), **TIDAK saat `update()`** (`DRAFT → PUBLISHED` maupun `ARCHIVED → PUBLISHED`). Oleh karena itu, calon konsumen `article.published` di masa depan **wajib** melengkapi `BlogService.update()` lebih dulu — termasuk memperbaiki perilaku `update()` yang saat ini me-reset `publishedAt = null` saat artikel diubah ke `ARCHIVED`/`DRAFT`.

---

## 2. C4 Container Diagram

```mermaid
flowchart TB
    READER["Pembaca B2C (apps/storefront & apps/blog)<br/>+ Mobile RN"] -->|"HTTPS /api/v1/blog/*"| APP
    ADMIN["Tim Editorial / Super Admin<br/>(remote-admin CMS)"] -->|"HTTPS /api/v1/admin/blog/*<br/>& /api/v1/blogs/:id/media/*"| APP

    subgraph APP ["Larisin Monolith (NestJS 12 Fastify, @fastify/multipart 50MB, PORT=8010)"]
        BLOG["BlogModule<br/>(13 files, 4 controllers, 17 routes)"]
        AUTH["AuthModule<br/>(HS256 JwtAuthGuard & PermissionsGuard)"]
        EE["EventEmitter2<br/>(5 article.* events -> 0 listeners)"]
    end

    BLOG -->|"Auth & Global RBAC (blog:*)"| AUTH
    BLOG -.->|"In-Process Events"| EE
    BLOG -->|"Prisma 7 (@prisma/adapter-pg)"| PG[("PostgreSQL 16<br/>DB: larisin_blogs<br/>Max Pool: 2")]
    BLOG -->|"BLOG_FILE_GATEWAY_TOKEN"| FG["File Gateway :8001<br/>(MinIO / Auto WebP)"]
    APP -->|"Shared ApiRateLimitGuard"| REDIS[("Redis DB 0<br/>Rate Limiter Only")]
```

---

## 3. C4 Component Diagram (`src/modules/blog/`)

```mermaid
flowchart LR
    subgraph Inbound ["Inbound Controllers (17 Routes)"]
        BC["BlogController<br/>(5 Public + 5 Admin Routes)"]
        BMC["BlogMediaController<br/>(3 Upload Routes — UNGUARDED P0!)"]
        CC["CategoriesController<br/>(1 Public + 2 Admin Routes)"]
        TC["TagsController<br/>(1 Public Route)"]
    end

    subgraph Core ["Application Services"]
        BS["BlogService<br/>(Public Query, Admin CRUD, Tag Upsert, Events)"]
        CS["CategoriesService<br/>(Category List, Create, Update)"]
        TS["TagsService<br/>(Popular Tags by _count.articles)"]
    end

    subgraph Infra ["Persistence & External"]
        PRISMA["BlogPrismaService<br/>(larisin_blogs, defaultMax: 2)"]
        FUS["FileUploaderService<br/>(BLOG_FILE_GATEWAY_TOKEN)"]
        EE["EventEmitter2"]
    end

    BC --> BS
    BMC --> FUS
    CC --> CS
    TC --> TS

    BS --> PRISMA
    BS --> EE
    CS --> PRISMA
    TS --> PRISMA
```

---

## 4. Siklus Hidup Request (HTTP Pipeline)

1. **Global Prefix & Fastify Multipart**: `src/main.ts` memasang prefix `/api/v1` dan `@fastify/multipart` dengan batas ukuran unggah global **50 MB**.
2. **Global Rate Limiting (`ApiRateLimitGuard`)**: Berjalan di level `APP_GUARD` sebelum `JwtAuthGuard` sehingga berbasis IP (`ratelimit:api:{tier}:ip:{clientIp}`):
   - Rute baca (`GET /blog/*`, `GET /admin/blog/*`) masuk tier **`public_read`** (**240 req / 60 detik**).
   - Rute mutasi (`POST`/`PUT`/`PATCH`/`DELETE`, termasuk `PATCH /blog/articles/:slug/views` dan seluruh unggah `BlogMediaController`) masuk tier **`mutation`** (**90 req / 60 detik**).
3. **Authentication & Global RBAC**:
   - **7 rute publik** (`GET /blog/*` & `PATCH /blog/articles/:slug/views`) terbuka tanpa autentikasi.
   - **7 rute admin** (`BlogController` & `CategoriesController`) dilindungi `@UseGuards(JwtAuthGuard, PermissionsGuard)` + `@RequirePermissions` (`blog:read_all`, `blog:create`, `blog:update`, `blog:delete`, `blog:manage`). `JwtAuthGuard` memverifikasi JWT **HS256** secara lokal tanpa panggilan jaringan ke `UserModule`.
   - **3 rute media** (`BlogMediaController`) saat ini **tidak memiliki `@UseGuards` sama sekali** (*temuan P0*).
4. **ValidationPipe & DTO**: `ValidationPipe({ whitelist: true, transform: true })` memvalidasi body `CreateArticleDto`, `UpdateArticleDto`, `CreateCategoryDto`, dan `UpdateCategoryDto`.
5. **Standardized Response Envelope (`ResponseInterceptor` & `GlobalExceptionFilter`)**:
   - Respons sukses dibungkus menjadi `{ success: true, statusCode, message, data, error: null, meta: { timestamp, path, requestId, durationMs } }` (ditambah `meta.total`, `meta.page`, `meta.limit`, `meta.totalPages` pada listing berpaginasi).
   - Galat `AppException` dibungkus menjadi `{ success: false, statusCode, message, data: null, error: { code, details }, meta }`.

---

## 5. Matriks Komunikasi Lintas Modul

| Arah | Mekanisme | Simbol / Target | Status Aktual |
|---|---|---|---|
| **Exported Sync** | In-Process Contract | — (`src/modules/blog/contract/` kosong) | **0 kontrak diekspor**; tidak ada modul lain yang mengimpor `BlogModule` |
| **Consumed Sync** | NestJS Module Import | `AuthModule`, `FileGatewayModule.register('BLOG_FILE_GATEWAY_TOKEN')` | **Aktif** |
| **Emitted Async** | `EventEmitter2` | `article.viewed`, `article.created`, `article.published` (hanya di `create()`), `article.updated`, `article.deleted` | **5 Event Orphan (0 listeners di seluruh `src/`)** |
| **Listened Async** | `@OnEvent` | — | **0 listeners** |
| **Scheduled Jobs** | `@Cron` | — | **0 crons** |
| **External HTTP** | `FileGatewayAdapter` | `POST {FILE_GATEWAY_BASE_URL}/files/upload` (`:8001`) | **Aktif** (folder `blogs/{blogId}/cover`, `blogs/{blogId}/inline`, `blogs/uploads`) |

---

## 6. Batas Kegagalan & Resiliensi (*Failure-Mode Boundaries*)

| Skenario Gangguan | Perilaku Aktual Sistem | Mitigasi Operasional & Frontend |
|---|---|---|
| **Backend Blog Lambat / Down (> 5 detik)** | Permintaan SSR/CSR gagal atau timeout. | Frontend B2C menerapkan **4-Scenario Graceful Degradation** (`AbortSignal.timeout(5000)` → `FALLBACK_ARTICLES`, zero blank screen). |
| **File Gateway (:8001) Down saat Upload Cover/Inline** | `BlogMediaController` melempar raw `BadRequestException` / `InternalServerErrorException`. | Karena alur upload terpisah, draf teks di editor Admin CMS tetap aman; editor cukup mengulang upload gambar. |
| **Produk di `productEmbeds[]` Sudah Dihapus di Katalog** | `ArticleProduct` tetap menyimpan `productId` lama tanpa validasi sinkron. | Frontend B2C & Mobile RN secara diam-diam melewati kartu produk yang mengembalikan 404 agar halaman artikel tetap terbaca normal. |
| **Lonjakan Query `GET /blog/articles?limit=999999`** | Tanpa batas atas `limit` dan karena query daftar ikut menarik `@db.Text content`, respons bisa membengkak dan memenuhi pool `DB_POOL_MAX_BLOG=2`. | Batasi via WAF/Edge sementara dan terapkan perbaikan pada [Protecting a Blog Endpoint](../50-guides/protecting-a-blog-endpoint.md). |
| **Penyalahgunaan Upload Tanpa Login di `BlogMediaController`** | Penyerang dapat memenuhi penyimpanan File Gateway (hingga 50 MB per request). | Terapkan blokir darurat WAF di Edge untuk `/api/v1/blogs/*/media/*` & `/api/v1/admin/blog/upload` serta ikuti [Runbook Mitigasi Upload Abuse](../40-security/data-privacy-and-operations.md). |
