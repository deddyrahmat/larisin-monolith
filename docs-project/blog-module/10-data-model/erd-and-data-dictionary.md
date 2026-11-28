---
title: ERD & Kamus Data Blog Module
module: blog-module
doc_type: reference
status: stable
owner: "@team-blog"
last_reviewed: 2026-11-24
source_of_truth:
  - src/prisma/blog/schema.prisma
  - src/modules/blog/repository/blog-prisma.service.ts
  - scripts/seed/seed-blog.ts
  - .env.example
---

# ERD & Kamus Data Blog Module (`larisin_blogs`)

Dokumen ini mendefinisikan struktur lengkap database PostgreSQL khusus **`larisin_blogs`** yang dikelola oleh `BlogPrismaService` (Prisma 7 dengan adapter `@prisma/adapter-pg`, output client `@prisma/client-blog`), terverifikasi 100% terhadap `src/prisma/blog/schema.prisma`.

> [!NOTE]
> Direktori `src/prisma/blog/` saat ini **tidak memiliki folder `migrations/`** — sinkronisasi skema dilakukan memakai `prisma db push` (melalui `scripts/push-schemas.mjs`).

---

## 1. Entity Relationship Diagram (ERD)

```mermaid
erDiagram
    BlogCategory ||--o{ Article : "1:N (FK onDelete: Restrict)"
    Article ||--o{ ArticleTag : "1:N (FK onDelete: Cascade)"
    Tag ||--o{ ArticleTag : "1:N (FK onDelete: Cascade)"
    Article ||--o{ ArticleProduct : "1:N (FK onDelete: Cascade)"

    BlogCategory {
        String id PK "cuid()"
        String name UK "Unique nama kategori"
        String slug UK "Unique slug URL"
        String description "Nullable deskripsi"
        DateTime createdAt "Default: now()"
        DateTime updatedAt "Auto-updated"
    }

    Tag {
        String id PK "cuid()"
        String name UK "Unique nama tag"
        String slug UK "Unique slug URL"
        DateTime createdAt "Default: now()"
        DateTime updatedAt "Auto-updated"
    }

    Article {
        String id PK "cuid()"
        String title "Judul artikel"
        String slug UK "Unique slug (redundant @@index)"
        String excerpt "Ringkasan (@db.Text)"
        String content "Konten MDX/HTML (@db.Text)"
        String thumbnailUrl "URL cover 16:9"
        Int readingTime "Menit (Default: 1, manual)"
        Boolean isFeatured "Default: false"
        ArticleStatus status "Default: DRAFT"
        DateTime publishedAt "Nullable timestamp terbit"
        String metaTitle "Nullable SEO title"
        String metaDesc "Nullable SEO desc (EXACT name)"
        String authorId "Logical ref ke larisin_users"
        String authorName "Denormalized display name (PII Note)"
        String categoryId FK "-> blog_categories.id (Restrict)"
        Int viewCount "Default: 0"
        DateTime createdAt "Default: now()"
        DateTime updatedAt "Auto-updated"
    }

    ArticleTag {
        String articleId PK,FK "-> articles.id (Cascade)"
        String tagId PK,FK "-> blog_tags.id (Cascade, NO index)"
    }

    ArticleProduct {
        String id PK "cuid()"
        String articleId FK "-> articles.id (Cascade)"
        String productId "Logical ref ke larisin_products"
    }
```

---

## 2. Kamus Data Per Tabel (5 Model)

### 2.1 `BlogCategory` (`@@map("blog_categories")`)

| Kolom | Tipe Prisma | Constraint / Default | Klasifikasi PII (UU PDP) | Deskripsi & Penggunaan Aktual |
|---|---|---|---|---|
| `id` | `String` | `@id @default(cuid())` | Non-PII | Primary key unik kategori blog. |
| `name` | `String` | `@unique` | Non-PII | Nama tampil kategori (mis. `"Gadget & Tech"`, `"Panduan Belanja"`). |
| `slug` | `String` | `@unique` | Non-PII | Identifier URL ramah SEO (mis. `"gadget-tech"`). |
| `description` | `String?` | Nullable | Non-PII | Penjelasan singkat kategori. |
| `createdAt` / `updatedAt` | `DateTime` | `@default(now())` / `@updatedAt` | Non-PII | Jejak waktu pembuatan & pembaruan. |

### 2.2 `Tag` (`@@map("blog_tags")`)

| Kolom | Tipe Prisma | Constraint / Default | Klasifikasi PII (UU PDP) | Deskripsi & Penggunaan Aktual |
|---|---|---|---|---|
| `id` | `String` | `@id @default(cuid())` | Non-PII | Primary key unik tag. |
| `name` | `String` | `@unique` | Non-PII | Nama tag tampil (mis. `"Smartphone"`, `"UMKM"`). |
| `slug` | `String` | `@unique` | Non-PII | Hasil `slugify(name)` saat auto-upsert di `BlogService.resolveTagIds()`. |
| `createdAt` / `updatedAt` | `DateTime` | `@default(now())` / `@updatedAt` | Non-PII | Jejak waktu pembuatan & pembaruan. |

### 2.3 `Article` (`@@map("articles")`)

| Kolom | Tipe Prisma | Constraint / Default | Klasifikasi PII (UU PDP) | Deskripsi & Penggunaan Aktual |
|---|---|---|---|---|
| `id` | `String` | `@id @default(cuid())` | Non-PII | Primary key unik artikel (juga dipakai sebagai *tie-breaker* urutan publik `[publishedAt desc, id desc]`). |
| `title` | `String` | Required | Konten Publik | Judul utama artikel. |
| `slug` | `String` | `@unique`, `@@index` *(redundant)* | Konten Publik | Slug URL publik (`/blog/{slug}`). Wajib diisi manual saat pembuatan. |
| `excerpt` | `String` | `@db.Text` | Konten Publik | Cuplikan ringkas untuk kartu artikel & fallback meta description. |
| `content` | `String` | `@db.Text` | Konten Publik | Isi lengkap berformat Markdown/MDX/HTML *(belum disanitasi di server — risiko Stored XSS P0)*. |
| `thumbnailUrl` | `String` | Required | Konten Publik | URL gambar sampul rasio `16:9` (`w=1200`). |
| `readingTime` | `Int` | `@default(1)` | Non-PII | Estimasi durasi baca (menit). Backend **tidak** menghitung otomatis; wajib dihitung & dikirim oleh Admin CMS. |
| `isFeatured` | `Boolean` | `@default(false)` | Non-PII | Menandai artikel unggulan untuk `GET /api/v1/blog/articles/featured`. |
| `status` | `ArticleStatus` | `@default(DRAFT)` | Non-PII | `DRAFT`, `PUBLISHED`, atau `ARCHIVED`. |
| `publishedAt` | `DateTime?` | Nullable | Non-PII | Diisi `new Date()` saat terbit; direset ke `null` oleh `update()` jika status diubah ke `DRAFT`/`ARCHIVED`. |
| `metaTitle` | `String?` | Nullable | Konten Publik | Override `<title>` / `og:title` SEO. |
| `metaDesc` | `String?` | Nullable | Konten Publik | Override `<meta name="description">` / `og:description`. **Perhatikan nama tepat kolom: `metaDesc` (bukan `metaDescription`)**. |
| `authorId` | `String` | Required | Pseudonymous ID | Referensi logis ke `larisin_users.users.id` (tanpa FK lintas DB). |
| `authorName` | `String` | Required | **PII Bocor (P1!)** | Nama tampil penulis denormalisasi. Di kode aktual `blog.controller.ts:49-53`, karena JWT `SessionClaims` tidak membawa `name`/`username`, kolom ini otomatis terisi **email internal admin** (`req.user.email`) dan terekspos di API publik! |
| `categoryId` | `String` | FK → `blog_categories.id` (`onDelete: Restrict`), `@@index` | Non-PII | Relasi wajib ke kategori artikel. |
| `viewCount` | `Int` | `@default(0)` | Non-PII | Penghitung kunjungan kumulatif (diinkremen atomik oleh `PATCH /blog/articles/:slug/views`). |
| `createdAt` / `updatedAt` | `DateTime` | `@default(now())` / `@updatedAt` | Non-PII | Jejak waktu pembuatan & pembaruan. |

**Indexes `Article`**: `@@index([slug])` *(redundant dengan `@unique`)*, `@@index([status, publishedAt])`, `@@index([categoryId])`.

### 2.4 `ArticleTag` (`@@map("article_tags")`)

| Kolom | Tipe Prisma | Constraint / Default | Deskripsi & Penggunaan Aktual |
|---|---|---|---|
| `articleId` | `String` | Bagian `@@id`, FK → `articles.id` (`onDelete: Cascade`) | ID artikel. |
| `tagId` | `String` | Bagian `@@id`, FK → `blog_tags.id` (`onDelete: Cascade`) | ID tag *(belum memiliki secondary index `@@index([tagId])`)*. |

**Primary Key**: Composite `@@id([articleId, tagId])`.

### 2.5 `ArticleProduct` (`@@map("article_products")`)

| Kolom | Tipe Prisma | Constraint / Default | Deskripsi & Penggunaan Aktual |
|---|---|---|---|
| `id` | `String` | `@id @default(cuid())` | Primary key unik relasi embed produk. |
| `articleId` | `String` | Bagian `@@unique`, FK → `articles.id` (`onDelete: Cascade`) | ID artikel tempat produk disematkan. |
| `productId` | `String` | Bagian `@@unique` | Referensi logis ID produk dari `larisin_products` (tidak divalidasi secara sinkron di backend). |

**Constraint**: `@@unique([articleId, productId])`.

---

## 3. Kamus Enumerasi (1 Enum)

### `ArticleStatus`

| Nilai Enum | Visibilitas Publik (`GET /blog/*`) | Perilaku di `BlogService` |
|---|---|---|
| `DRAFT` | Tersembunyi (404 di `:slug`) | Default saat pembuatan; `publishedAt = null`. |
| `PUBLISHED` | Tayang publik | Mengatur `publishedAt = new Date()` saat `create()` dan memancarkan `article.published` *(namun `update()` tidak memancarkan `article.published`)*. |
| `ARCHIVED` | Tersembunyi (404 di `:slug`) | Di kode aktual, `update()` menimpa `publishedAt` kembali menjadi `null` (menghapus riwayat tanggal terbit asli). |

---

## 4. Database Pool, Seeding & Analisis Indeks

### Konfigurasi Pool (`BlogPrismaService`)

| Parameter | Env Var | Nilai `.env.example` | Fallback Kode (`blog-prisma.service.ts`) |
|---|---|---|---|
| **Database URL** | `BLOG_DATABASE_URL` | `postgresql://.../larisin_blogs?schema=public` | — |
| **Max Connections** | `DB_POOL_MAX_BLOG` | `2` | `defaultMax: 2` |
| **Min Connections** | `DB_POOL_MIN_BLOG` | — | `DB_POOL_MIN_DEFAULT` → `1` |
| **Idle / Connect Timeout** | `DB_POOL_IDLE_TIMEOUT_MS` / `DB_POOL_CONNECTION_TIMEOUT_MS` | `30000` ms / `5000` ms | `30000` ms / `5000` ms |
| **Slow Query Logger** | `DB_SLOW_QUERY_THRESHOLD_MS` | `150` ms | `200` ms (`prisma-client.factory.ts`) |

### Data Awal (`scripts/seed/seed-blog.ts`)

Script `scripts/seed/seed-blog.ts` berjalan sebagai langkah ke-7 (terakhir) di `scripts/seed/run-all.ts` menggunakan `upsert` idempoten:

- **6 Kategori** (`bcat_gadget_tech`, `bcat_panduan_belanja`, `bcat_tren_fashion`, `bcat_kuliner_kopi`, `bcat_kisah_umkm`, `bcat_smarthome_setup`).
- **18 Tag** (`btag_smartphone`, `btag_gadget`, `btag_apple`, ..., `btag_wfh`).
- **25 Artikel** (`art_001` s/d `art_025`), seluruhnya berstatus `PUBLISHED` dengan `publishedAt: new Date('2026-08-01')`, 4 artikel unggulan (`art_001`, `art_002`, `art_004`, `art_006`), thumbnail Unsplash rasio `16:9` (`w=1200`), dan masing-masing 2 `productEmbeds` (`prd_v*_*`).

> [!WARNING] Implementation Note
> 1. **Celah Indeks & Proyeksi Kueri**: `article_tags` belum memiliki `@@index([tagId])` (memperlambat filter `?tag=`, `findRelated`, dan `GET /blog/tags`), `articles` belum memiliki `@@index([status, isFeatured, publishedAt])` maupun `@@index([createdAt])` dan masih memiliki `@@index([slug])` yang redundant dengan `@unique`. Selain itu, kueri daftar (`findAllPublic`, `findAllAdmin`) saat ini ikut menarik seluruh kolom `@db.Text content`.
> 2. **Anomali Data Seeding**: `art_001` merujuk tag `'btag_review'` yang tidak ada di `DEV_BLOG_TAGS` (diabaikan diam-diam); seluruh 25 artikel memiliki timestamp `publishedAt` identik (`2026-08-01`), mengandalkan tie-breaker `id: 'desc'`; dan 23 dari 25 artikel memakai ID vendor (`usr_vendor_*`) sebagai `authorId` padahal vendor tidak memiliki izin `blog:*`.
