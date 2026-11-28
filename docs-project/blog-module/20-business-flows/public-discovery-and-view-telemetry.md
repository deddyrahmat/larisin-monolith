---
title: Alur Bisnis Public Discovery & View Telemetry Blog
module: blog-module
doc_type: explanation
status: stable
owner: "@team-blog"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/blog/controller/blog.controller.ts
  - src/modules/blog/service/blog.service.ts
  - src/prisma/blog/schema.prisma
  - src/core/security/api-rate-limit.guard.ts
  - src/core/interceptors/ResponseInterceptor.ts
  - src/core/exceptions/GlobalExceptionFilter.ts
  - src/modules/blog/repository/blog-prisma.service.ts
---

# Alur Bisnis Public Discovery & View Telemetry Blog

Dokumen ini menjelaskan alur pembacaan artikel publik oleh storefront B2C, aplikasi mobile, dan *crawler* SEO (daftar berpaginasi, artikel unggulan, detail artikel, artikel terkait), strategi pengurutan deterministik, serta alur pencatatan jumlah tayangan (*view telemetry*).

---

## 1. Ringkasan, Aktor & Prasyarat

- **Tujuan Bisnis**:
  - Menyediakan akses cepat terhadap artikel berstatus `PUBLISHED` untuk mendukung akuisisi trafik organik (SEO), eksplorasi konten berdasarkan kategori/tag/kata kunci, serta rekomendasi bacaan terkait (*related articles*).
  - Mencatat metrik keterbacaan (`viewCount`) secara atomik di database dan memancarkan sinyal event `article.viewed` `[Orphan — Belum Ada Listener]` (saat ini belum ada pipeline analitik yang mengonsumsinya).
- **Aktor Terlibat**:
  - **Pengunjung Publik / Pembeli / Search Engine Crawler**: Mengakses seluruh endpoint `GET /api/v1/blog/articles*` dan `PATCH /api/v1/blog/articles/:slug/views` tanpa login.
  - **Storefront B2C (Next.js Server-First ISR) & Aplikasi Mobile**: Mengonsumsi endpoint discovery saat SSR/ISR dan memicu endpoint *view telemetry* secara asinkron di sisi klien setelah artikel dibuka.
  - **Backend Monolith (`ApiRateLimitGuard`, `BlogController`, `BlogService`)**: Menegakkan rate limit global berbasis IP, memfilter artikel `PUBLISHED`, dan mengeksekusi query ke PostgreSQL (`larisin_blogs`).
- **Prasyarat**:
  1. Hanya artikel dengan `status = ArticleStatus.PUBLISHED` yang dapat ditemukan oleh endpoint publik (`DRAFT` dan `ARCHIVED` selalu disembunyikan).
  2. Seluruh endpoint publik tidak memakai `JwtAuthGuard` maupun `PermissionsGuard`, tetapi tetap melewati global `ApiRateLimitGuard` (`APP_GUARD`).

---

## 2. Diagram Alur (Sequence Diagram)

```mermaid
sequenceDiagram
    autonumber
    actor Reader as "Pembaca / Storefront B2C"
    participant RL as "ApiRateLimitGuard (Global)"
    participant Ctrl as "BlogController"
    participant Svc as "BlogService"
    participant DB as "PostgreSQL (larisin_blogs)"
    participant Bus as "EventEmitter2 (In-Process)"

    Note over Reader,DB: "Alur A: Daftar Artikel Publik (GET /api/v1/blog/articles)"
    Reader->>RL: "GET /api/v1/blog/articles?page=1&limit=10&category=kopi&tag=tips"
    RL->>Ctrl: "Lolos tier public_read (240 req / 60s / IP)"
    Ctrl->>Svc: "findAllPublic({ page, limit, category, tag, search, isFeatured })"
    par "Eksekusi paralel Promise.all"
        Svc->>DB: "article.findMany(where PUBLISHED, orderBy: [publishedAt desc, id desc], include: category, tags, productEmbeds)"
        Svc->>DB: "article.count(where PUBLISHED)"
    end
    Svc-->>Ctrl: "{ data: articles[], meta: { total, page, limit, totalPages } }"
    Ctrl-->>Reader: "200 OK (ResponseInterceptor Envelope)"

    Note over Reader,Bus: "Alur B: Detail Artikel, Artikel Terkait & View Telemetry"
    Reader->>Ctrl: "GET /api/v1/blog/articles/:slug"
    Ctrl->>Svc: "findOnePublic(slug)"
    Svc->>DB: "article.findFirst({ where: { slug, status: PUBLISHED }, include: ... })"
    Svc-->>Reader: "200 OK (Detail artikel + tags + productEmbeds)"

    Reader->>Ctrl: "GET /api/v1/blog/articles/:slug/related?limit=3"
    Ctrl->>Svc: "findRelated(slug, limit || 3)"
    Svc->>DB: "1) article.findFirst({ slug, PUBLISHED }, include: tags)"
    Svc->>DB: "2) article.findMany({ PUBLISHED, id != current, OR: [same categoryId, overlapping tagId] })"
    Svc-->>Reader: "200 OK (Daftar artikel terkait)"

    Reader->>RL: "PATCH /api/v1/blog/articles/:slug/views"
    RL->>Ctrl: "Lolos tier mutation (90 req / 60s / IP)"
    Ctrl->>Svc: "incrementViews(slug)"
    Svc->>DB: "1) article.findFirst({ where: { slug, status: PUBLISHED } })"
    Svc->>DB: "2) article.update({ where: { id }, data: { viewCount: { increment: 1 } } })"
    Svc->>Bus: "emit('article.viewed', { articleId, slug, timestamp }) [Orphan — Belum Ada Listener]"
    Svc-->>Ctrl: "{ success: true }"
    Ctrl-->>Reader: "200 OK (data: { success: true })"
```

---

## 3. Langkah-Langkah Detail, Aturan Bisnis & Validasi

### 3.1 Daftar Artikel Publik (`GET /api/v1/blog/articles`)

1. **Parsing Query Parameter (`BlogController.findAllPublic`)**:
   - `page` & `limit`: diparsing dengan `new ParseIntPipe({ optional: true })`; fallback ke `page || 1` dan `limit || 10`.
   - `category`: string bebas yang dicocokkan terhadap `categoryId` **atau** `category.slug`.
   - `tag`: string bebas yang dicocokkan terhadap relasi `tags.some.tag` pada `id` **atau** `slug`.
   - `search`: pencarian *case-insensitive* (`mode: 'insensitive'`) pada `title`, `excerpt`, atau `content`.
   - `isFeatured`: string query dikonversi menjadi `isFeatured ? isFeatured === 'true' : undefined`.
2. **Pengurutan Deterministik (*Deterministic Tie-Breaker Ordering*)**:
   - Seluruh query daftar publik (`findAllPublic`, `findFeatured`, `findRelated`) mengurutkan hasil dengan `orderBy: [{ publishedAt: 'desc' }, { id: 'desc' }]`.
   - Indeks komposit `@@index([status, publishedAt])` pada tabel `articles` mempercepat pemindaian artikel `PUBLISHED` terbaru, sementara tie-breaker `{ id: 'desc' }` mencegah duplikasi atau loncatan item antar-halaman (*page drift*) apabila beberapa artikel memiliki stempel waktu `publishedAt` yang sama persis (misalnya hasil seeding massal).
3. **Format Envelope Paginasi (`ResponseInterceptor`)**:
   - `findAllPublic` mengembalikan `{ data, meta: { total, page, limit, totalPages: Math.ceil(total / limit) } }`.
   - `ResponseInterceptor` menggabungkan `meta` tersebut dengan metadata standar menjadi `{ total, page, limit, totalPages, timestamp, path, requestId, durationMs }`. Tidak ada field `hasNext` atau `hasPrev`.

### 3.2 Artikel Unggulan (`GET /api/v1/blog/articles/featured`)

- Memanggil helper internal `findPublished({ isFeatured: true }, limit || 3)`.
- Mengembalikan array artikel `PUBLISHED` dengan `isFeatured = true` yang diurutkan oleh `[{ publishedAt: 'desc' }, { id: 'desc' }]` (tanpa wrapper paginasi `total`/`totalPages`).

### 3.3 Detail Artikel Publik (`GET /api/v1/blog/articles/:slug`)

- Menjalankan `prisma.article.findFirst({ where: { slug, status: ArticleStatus.PUBLISHED }, include: { category: true, tags: { include: { tag: true } }, productEmbeds: true } })`.
- Jika artikel tidak ada atau berstatus `DRAFT` / `ARCHIVED`, melempar `NotFoundAppException('Artikel tidak ditemukan', ErrorCode.NOT_FOUND)` (`404 NOT_FOUND`).

### 3.4 Artikel Terkait (`GET /api/v1/blog/articles/:slug/related`)

1. Memuat artikel sumber (`findFirst` dengan `status: PUBLISHED` dan `include: { tags: true }`); bila tidak ditemukan, melempar `404 NOT_FOUND`.
2. Mencari maksimal `limit` (default `3`) artikel lain (`id: { not: article.id }`, `status: PUBLISHED`) yang memenuhi **salah satu** kriteria (*OR*):
   - Berada di kategori yang sama (`categoryId: article.categoryId`), **atau**
   - Memiliki minimal satu tag yang beririsan (`tags: { some: { tagId: { in: article.tags.map(t => t.tagId) } } }`).
3. Hasil diurutkan berdasarkan `[{ publishedAt: 'desc' }, { id: 'desc' }]` dan dipetakan lewat `mapArticleResponse()`.

### 3.5 View Telemetry (`PATCH /api/v1/blog/articles/:slug/views`)

1. Memeriksa eksistensi artikel publik lewat `prisma.article.findFirst({ where: { slug, status: ArticleStatus.PUBLISHED } })`. Jika tidak ada atau bukan `PUBLISHED`, melempar `404 NOT_FOUND`.
2. Menjalankan pembaruan atomik di PostgreSQL: `prisma.article.update({ where: { id: article.id }, data: { viewCount: { increment: 1 } } })`. Menggunakan operator atomik `{ increment: 1 }` memastikan tidak terjadi *lost update* saat ribuan pembaca mengakses artikel yang sama secara bersamaan.
3. Memancarkan event in-process `article.viewed` `[Orphan — Belum Ada Listener]` via `EventEmitter2` dengan payload `{ articleId: article.id, slug: article.slug, timestamp: new Date().toISOString() }` (belum ada pipeline analitik/consumer yang mendengarkannya hari ini).
4. Mengembalikan `{ success: true }`, yang dibungkus oleh `ResponseInterceptor` menjadi `data: { success: true }`.

---

## 4. Edge Cases, Error Handling & Rollback

| Skenario / Edge Case | Perilaku Sistem | HTTP Status & `error.code` | Dampak / Rollback |
|---|---|---|---|
| Slug tidak ada atau artikel masih `DRAFT` / `ARCHIVED` pada `:slug`, `:slug/related`, atau `:slug/views` | `BlogService` melempar `NotFoundAppException` | `404 NOT_FOUND` | Tidak ada perubahan `viewCount` |
| Query `page` atau `limit` non-numerik (misal `?page=abc`) | Ditolak oleh `ParseIntPipe` | `400 Bad Request` (`error.code: "Bad Request"`) | Tidak ada query DB dieksekusi |
| Query `page` atau `limit` bernilai `0` | Operator `page \|\| 1` / `limit \|\| 10` mengubah `0` menjadi nilai default (`1` / `10`) | `200 OK` | Berjalan dengan default pagination |
| Query `page` atau `limit` bernilai negatif (misal `?page=-1` atau `?limit=-5`) | Lolos `ParseIntPipe`, tetapi Prisma menolak `skip`/`take` negatif (`PrismaClientValidationError`) | `500 INTERNAL_SERVER_ERROR` | Tidak ada perubahan state |
| Kombinasi `category` + `search` pada `GET /api/v1/blog/articles` | **Bug P1**: digabung ke `whereClause.OR` sehingga hasil meluas ke luar kategori (lihat Implementation Note #1) | `200 OK` (data tidak akurat) | Read-only, berdampak pada UX filter storefront |
| Query `?isFeatured=1` atau `?isFeatured=TRUE` | Dikonversi menjadi `isFeatured: false` oleh `isFeatured === 'true'` | `200 OK` (hanya non-featured) | Read-only, hasil tidak sesuai ekspektasi klien |
| Burst request pada `GET` (> 240 req/menit/IP) atau `PATCH .../views` (> 90 req/menit/IP) | Ditolak oleh `ApiRateLimitGuard` disertai header `Retry-After` & `X-RateLimit-*` | `429 RATE_LIMIT_EXCEEDED` | Request diblokir sebelum menyentuh PostgreSQL |

---

## 5. Concurrency, Race Conditions & Implementation Notes

### 5.1 Concurrency & Race Conditions

- **Atomic View Counter**: Penambahan `viewCount` menggunakan SQL `SET "viewCount" = "viewCount" + 1` via Prisma `{ increment: 1 }`, sehingga aman terhadap *lost updates* di bawah konkurensi tinggi.
- **Potensi Race Singkat pada `incrementViews()`**: Karena `incrementViews()` melakukan `findFirst` terlebih dahulu baru `update` berdasarkan `id`, apabila admin menghapus artikel tepat di jeda antara kedua query, `article.update` akan gagal dengan Prisma `P2025` (HTTP `500`) alih-alih `404 NOT_FOUND`.
- **Tekanan Connection Pool**: `BlogPrismaService` dikonfigurasi dengan `DB_POOL_MAX_BLOG=2` (default `2` koneksi). Setiap hit `PATCH .../views` memakan 2 query berturut-turut dan `findAllPublic` memakan 2 query paralel (`findMany` + `count`), sehingga lonjakan trafik tanpa caching ISR atau deduplikasi Redis dapat menyebabkan antrean koneksi (`DB_POOL_CONNECTION_TIMEOUT_MS=5000`).

### 5.2 Catatan Implementasi Aktual (Implementation Notes)

#### 1. P1 Query Bug — `findAllPublic` Menggabungkan `category` dan `search` ke Array `whereClause.OR` yang Sama

> [!WARNING] Implementation Note
> Pada `BlogService.findAllPublic()` (`src/modules/blog/service/blog.service.ts:27-29`), filter `category` dan `search` ditulis sebagai berikut:
>
> ```typescript
> if (filters.category) whereClause.OR = [{ categoryId: filters.category }, { category: { slug: filters.category } }];
> if (filters.tag) whereClause.tags = { some: { tag: { OR: [{ id: filters.tag }, { slug: filters.tag }] } } };
> if (filters.search) whereClause.OR = [...(whereClause.OR || []), { title: { contains: filters.search, mode: 'insensitive' } }, { excerpt: { contains: filters.search, mode: 'insensitive' } }, { content: { contains: filters.search, mode: 'insensitive' } }];
> ```
>
> Ketika klien mengirim **`category` dan `search` secara bersamaan** (misalnya `?category=kuliner-kopi-nusantara&search=laptop`), keduanya dilebur ke dalam satu klausa `OR` (setara `status = PUBLISHED AND (category = X OR title LIKE '%Y%' OR excerpt LIKE '%Y%' OR content LIKE '%Y%')`), **bukan** `AND`. Akibatnya, API mengembalikan **semua artikel dalam kategori X** ditambah **semua artikel lain di luar kategori X** yang mengandung kata kunci pencarian! Bandingkan dengan `findAllAdmin()` (baris 74-76) yang sudah benar membungkus keduanya ke dalam `whereClause.AND = [{ OR: whereClause.OR }, { OR: searchOr }]`.

#### 2. Risiko DoS dari `page`/`limit` Tanpa Batas yang Diperparah Proyeksi Penuh `@db.Text content`

> [!WARNING] Implementation Note
> Tidak ada validasi batas bawah (`>= 1`) maupun batas atas (misalnya `<= 50`) untuk parameter `page` dan `limit` pada `findAllPublic`, `findFeatured`, dan `findRelated`. Lebih buruk lagi, seluruh endpoint daftar menggunakan `include` penuh tanpa `select`, sehingga **seluruh kolom `@db.Text content` (body HTML/MDX lengkap)** ikut ditarik dari PostgreSQL dan diserialisasi ke JSON untuk setiap item di halaman daftar! Permintaan seperti `GET /api/v1/blog/articles?limit=100000` dapat menyebabkan lonjakan pemakaian RAM dan bandwidth, sementara nilai negatif seperti `?page=-1` atau `?limit=-1` memicu crash unhandled Prisma (`HTTP 500`).

#### 3. `PATCH /api/v1/blog/articles/:slug/views` Tanpa Deduplikasi Redis

> [!WARNING] Implementation Note
> `blog-module` tidak terhubung ke `RedisService` dan tidak melakukan deduplikasi tayangan berbasis IP, sidik jari browser, maupun cookie sesi. Setiap panggilan `PATCH /api/v1/blog/articles/:slug/views` langsung menjalankan **2 query PostgreSQL** (`findFirst` + `update`) pada pool kecil `DB_POOL_MAX_BLOG=2`. Satu-satunya rem adalah `ApiRateLimitGuard` global pada tier `mutation` (default **90 permintaan / 60 detik / IP**), yang berarti satu bot atau pengguna yang melakukan *refresh* berulang masih dapat memompa hingga 90 write/menit per IP dan menggelembungkan `viewCount` secara artifisial.

#### 4. Perilaku Koersi String Query `isFeatured` (`?isFeatured=1` Menjadi `false`)

> [!WARNING] Implementation Note
> `BlogController.findAllPublic()` (`src/modules/blog/controller/blog.controller.ts:13`) mengevaluasi `isFeatured: isFeatured ? isFeatured === 'true' : undefined`. Hanya string huruf kecil persis `'true'` yang menghasilkan `true`. Jika klien mengirim `?isFeatured=1`, `?isFeatured=TRUE`, atau `?isFeatured=yes`, nilai tersebut menjadi truthy lalu gagal pada `=== 'true'` sehingga berubah menjadi **`false`** (secara diam-diam memfilter artikel non-featured alih-alih menolak input atau menerimanya sebagai `true`).

#### 5. Tidak Ada Dukungan Parameter Query `sort`

> [!WARNING] Implementation Note
> Meskipun kebutuhan storefront B2C sering mengharapkan opsi pengurutan seperti *terpopuler* (`viewCount desc`) atau *terlama* (`publishedAt asc`), `BlogController.findAllPublic()` dan `BlogService.findAllPublic()` **tidak** menerima parameter `sort`. Parameter `?sort=...` apa pun akan diabaikan secara diam-diam dan hasil selalu diurutkan berdasarkan `[{ publishedAt: 'desc' }, { id: 'desc' }]`.

---

## 6. Observability, Audit & Domain Events

- **Audit Log**: Endpoint baca publik dan view telemetry tidak menulis catatan audit log persisten.
- **Domain Events (`EventEmitter2`)**:
  - `article.viewed`: Dipancarkan setiap kali `incrementViews(slug)` sukses, dengan payload:

    ```json
    {
      "articleId": "art_001",
      "slug": "review-gadgeton-ultraphone-15-pro-content-creator",
      "timestamp": "2026-11-24T11:40:00.000Z"
    }
    ```

  - **Status Listener Saat Ini**: Belum ada modul listener (`@OnEvent('article.viewed')`) yang berlangganan event ini di dalam monolith.
- **Sinyal Monitoring**:
  - Header rate limit (`X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset`) dan `x-response-time` / `x-trace-id` disuntikkan ke setiap respons HTTP.
  - Pantau slow query `ILIKE` pada `search` (memindai kolom `@db.Text content` tanpa indeks trigram/full-text) melalui logger `BlogPrismaService` (`DB_SLOW_QUERY_THRESHOLD_MS=150ms`) serta `[SLOW REQUEST]` (`>= 1000ms`) pada `ResponseInterceptor`.

---

## 7. Referensi Silang

- Kontrak API Publik & Taksonomi: [Public Blog & Taxonomy API](../30-api-reference/public-blog-and-taxonomy.md)
- Katalog Error & Domain Events: [Error Codes & Domain Events](../30-api-reference/error-codes-and-events.md)
- Strategi Redis Keys & Rate Limiting: [Redis Keys](../10-data-model/redis-keys.md)
- Arsitektur ISR & Degradasi Storefront B2C: [B2C Blog & Storefront UX](../60-frontend-integration/b2c-blog-and-storefront-ux.md)
- Keputusan Arsitektur Zero-Redis & ISR: [ADR-0002 EventEmitter2 & Zero-Redis Isolation](../90-decisions/ADR-0002-in-process-eventemitter2-and-zero-redis-monolith-isolation.md), [ADR-0004 Server-First ISR & Graceful Degradation](../90-decisions/ADR-0004-server-first-isr-and-four-scenario-graceful-degradation.md)
- Baseline Audit Keamanan & Query: [2026 Blog Security & Query Audit Baseline](../99-history/2026-blog-security-and-query-audit-baseline.md)
