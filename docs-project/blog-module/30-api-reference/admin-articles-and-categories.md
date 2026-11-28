---
title: API Admin Artikel & Kategori
module: blog-module
doc_type: reference
status: stable
owner: "@team-blog"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/blog/controller/blog.controller.ts
  - src/modules/blog/controller/categories.controller.ts
  - src/modules/blog/dto/create-article.dto.ts
  - src/modules/blog/dto/update-article.dto.ts
  - src/modules/blog/dto/create-category.dto.ts
  - src/modules/blog/dto/update-category.dto.ts
  - src/modules/blog/service/blog.service.ts
  - src/modules/blog/service/categories.service.ts
  - src/modules/auth/jwt-auth.guard.ts
  - src/core/guards/permissions.guard.ts
  - src/core/guards/require-permissions.decorator.ts
  - src/prisma/blog/schema.prisma
---

# API Admin Artikel & Kategori (`/api/v1/admin/blog/*`)

Dokumen ini mendokumentasikan seluruh **7 endpoint manajemen CMS Admin** yang digunakan oleh **B2B Admin Portal** untuk mengelola siklus hidup artikel (`DRAFT`, `PUBLISHED`, `ARCHIVED`) serta kategori blog.

Lihat juga: [Alur Publikasi Artikel](../20-business-flows/article-publishing-lifecycle.md), [Katalog Permission RBAC](../40-security/permission-catalog.md), dan [Integrasi B2B Admin CMS Editor](../60-frontend-integration/b2b-admin-cms-editor.md).

---

## Model Autentikasi & Otorisasi RBAC

Seluruh 7 endpoint di halaman ini diproteksi oleh rantai guard **`@UseGuards(JwtAuthGuard, PermissionsGuard)`** dan dekorator **`@RequirePermissions(...)`**:

1. **`JwtAuthGuard`** (`src/modules/auth/jwt-auth.guard.ts`):
   Mengekstrak Access Token dari header `Authorization: Bearer <access_token>` (prioritas pertama) atau HttpOnly Cookie sesi sesuai header `x-client-app` (default `b2c-storefront`; untuk portal admin kirim `x-client-app: b2b-portal`). Guard memverifikasi tanda tangan HS256 (`JWT_SECRET`), `typ === 'access'`, serta kecocokan *audience* (`aud`).
2. **`PermissionsGuard`** (`src/core/guards/permissions.guard.ts`):
   Mengevaluasi daftar `@RequirePermissions(...)` menggunakan logika **OR** (`requirements.some(...)`). Pengguna diizinkan masuk apabila memenuhi salah satu kondisi berikut:
   - Memiliki role `SUPER_ADMIN` (`isSuperAdminRole()`), atau
   - Memiliki salah satu izin spesifik yang diminta di `global_permissions` (misal `blog:create`), atau
   - Memiliki *domain super-permission* `blog:manage` atau `blog:manage_all`.
   - Seluruh izin blog bersifat **global** (`isTenantSpecific` tidak disetel / `false`).

### Header Wajib & Opsional Admin CMS

| Header | Tipe | Wajib | Keterangan |
|---|---|:---:|---|
| `Authorization` | `string` | Kondisional | `Bearer <access_token>` (wajib jika tidak memakai HttpOnly cookie sesi) |
| `x-client-app` | `string` | Disarankan | `b2b-portal` (untuk kecocokan *audience* token portal admin) |
| `Content-Type` | `string` | Ya (`POST`/`PUT`) | `application/json` |

---

## 1. `GET /api/v1/admin/blog/articles`

Mengambil daftar seluruh artikel dari semua status (`DRAFT`, `PUBLISHED`, `ARCHIVED`) secara terpaginasi, diurutkan tetap berdasarkan `createdAt DESC`.

- **Autentikasi**: Wajib (`JwtAuthGuard`)
- **Guards**: `JwtAuthGuard`, `PermissionsGuard`
- **Required Permissions**: `blog:read_all` **atau** `blog:manage`
- **Rate Limit Tier**: `public_read` (`240 req / 60 detik` per IP)
- **Idempotency & Side Effects**: Read-only, idempoten.

### Query Parameters

| Parameter | Tipe | Wajib | Default | Keterangan |
|---|---|:---:|---|---|
| `page` | `integer` (`ParseIntPipe`) | Opsional | `1` | Nomor halaman (*1-indexed*) |
| `limit` | `integer` (`ParseIntPipe`) | Opsional | `10` | Jumlah artikel per halaman |
| `search` | `string` | Opsional | — | Pencarian *case-insensitive* pada `title`, `excerpt`, atau `slug` (tidak mencari `content`) |
| `status` | `ArticleStatus` | Opsional | — | Filter status: `DRAFT`, `PUBLISHED`, atau `ARCHIVED` (case-sensitive huruf kapital) |
| `category` | `string` | Opsional | — | Filter berdasarkan `categoryId` atau `category.slug` |

> [!NOTE]
> Berbeda dengan `findAllPublic()`, method `BlogService.findAllAdmin()` (baris 74–76) **sudah** menggabungkan filter `category` dan `search` secara benar menggunakan `whereClause.AND = [{ OR: categoryOr }, { OR: searchOr }]`.

### Contoh Permintaan (`cURL`)

```bash
curl -X GET "http://localhost:8010/api/v1/admin/blog/articles?page=1&limit=10&status=DRAFT&category=review-gadget-teknologi&search=flagship" \
  -H "Authorization: Bearer <ADMIN_ACCESS_TOKEN>" \
  -H "x-client-app: b2b-portal"
```

### Response Sukses (`200 OK`)

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": [
    {
      "id": "cm3draft0001",
      "title": "Draf Review Laptop Ultrabook 2026",
      "slug": "draf-review-laptop-ultrabook-2026",
      "excerpt": "Ringkasan awal pengujian baterai dan performa prosesor terbaru.",
      "content": "## Pendahuluan\nKonten draf...",
      "thumbnailUrl": "http://127.0.0.1:8001/uploads/cover-ultrabook.webp",
      "readingTime": 4,
      "isFeatured": false,
      "status": "DRAFT",
      "publishedAt": null,
      "metaTitle": "Review Laptop Ultrabook 2026",
      "metaDesc": "Perbandingan ultrabook ringan terbaik 2026.",
      "authorId": "usr_admin_001",
      "authorName": "Pratama Super Admin",
      "category": {
        "id": "bcat_gadget_tech",
        "name": "Review Gadget & Teknologi",
        "slug": "review-gadget-teknologi",
        "description": "Ulasan mendalam, benchmark performa, dan komparasi smartphone, laptop, dan audio flagship.",
        "createdAt": "2026-11-01T00:00:00.000Z",
        "updatedAt": "2026-11-01T00:00:00.000Z"
      },
      "tags": [
        { "id": "btag_gadget", "name": "Gadget", "slug": "gadget" }
      ],
      "productEmbeds": ["prd_v1_001"],
      "viewCount": 0,
      "createdAt": "2026-11-24T09:00:00.000Z",
      "updatedAt": "2026-11-24T09:00:00.000Z"
    }
  ],
  "error": null,
  "meta": {
    "total": 1,
    "page": 1,
    "limit": 10,
    "totalPages": 1,
    "timestamp": "2026-11-24T10:40:00.000Z",
    "path": "/api/v1/admin/blog/articles?page=1&limit=10&status=DRAFT",
    "requestId": "req-adm-list-01",
    "durationMs": 16
  }
}
```

> [!WARNING] Implementation Note
> **Crash HTTP 500 pada Query `status` Tidak Valid**: Di `BlogController.findAllAdmin()` (baris 26), parameter dideklarasikan sebagai `@Query('status') status?: any` **tanpa** `new ParseEnumPipe(ArticleStatus, { optional: true })`. Jika klien mengirim `?status=published` (huruf kecil) atau `?status=UNKNOWN`, nilai tersebut dikirim langsung ke `prisma.article.findMany({ where: { status } })` dan memicu `PrismaClientValidationError` → HTTP **500 `INTERNAL_SERVER_ERROR`**. Selain itu, `page` dan `limit` tidak memiliki batas atas maupun validasi positif, serta seluruh isi `@db.Text content` tetap dikembalikan dalam daftar.

---

## 2. `GET /api/v1/admin/blog/articles/:id`

Mengambil detail lengkap satu artikel berdasarkan `id` (CUID) dari status apa pun (`DRAFT`, `PUBLISHED`, atau `ARCHIVED`) untuk mengisi form editor CMS.

- **Autentikasi**: Wajib (`JwtAuthGuard`)
- **Guards**: `JwtAuthGuard`, `PermissionsGuard`
- **Required Permissions**: `blog:read_all` **atau** `blog:manage`
- **Rate Limit Tier**: `public_read` (`240 req / 60 detik` per IP)
- **Idempotency & Side Effects**: Read-only, idempoten.

### Path Parameters

| Parameter | Tipe | Wajib | Keterangan |
|---|---|:---:|---|
| `id` | `string` | Ya | ID unik artikel (`Article.id`) |

### Contoh Permintaan (`cURL`)

```bash
curl -X GET "http://localhost:8010/api/v1/admin/blog/articles/art_001" \
  -H "Authorization: Bearer <ADMIN_ACCESS_TOKEN>" \
  -H "x-client-app: b2b-portal"
```

### Response Sukses (`200 OK`)

Mengembalikan *envelope* standar dengan objek `ArticleResponse` pada properti `data` (struktur identik dengan detail publik, namun mendukung semua nilai `status`).

### Response Kesalahan

| HTTP Status | `error.code` | Skenario Pemicu |
|---|---|---|
| `401 Unauthorized` | `UNAUTHORIZED` / `INVALID_TOKEN` / `SESSION_AUDIENCE_MISMATCH` | Token hilang, kedaluwarsa, atau audience salah |
| `403 Forbidden` | `INSUFFICIENT_PERMISSION` | Tidak memiliki `blog:read_all` maupun `blog:manage` |
| `404 Not Found` | `NOT_FOUND` | Artikel dengan `id` tersebut tidak ditemukan |

---

## 3. `POST /api/v1/admin/blog/articles`

Membuat artikel baru beserta relasi `tags` (auto-upsert berdasarkan `slugify(name)`) dan `productEmbeds`. Apabila `status` bernilai `"PUBLISHED"`, kolom `publishedAt` otomatis diisi timestamp saat ini (`new Date()`) dan event `article.published` `[Orphan — Belum Ada Listener]` ikut dipancarkan.

- **Autentikasi**: Wajib (`JwtAuthGuard`)
- **Guards**: `JwtAuthGuard`, `PermissionsGuard`
- **Required Permissions**: `blog:create` **atau** `blog:manage`
- **Rate Limit Tier**: `mutation` (`90 req / 60 detik` per IP)
- **Idempotency & Side Effects**: Non-idempoten (slug harus unik). Menulis ke tabel `articles`, `blog_tags` (upsert), `article_tags`, dan `article_products`. Memancarkan `article.created` `[Orphan — Belum Ada Listener]` serta `article.published` `[Orphan — Belum Ada Listener]` (jika `status === 'PUBLISHED'`).

### Request Body Schema — `CreateArticleDto`

Sumber: `src/modules/blog/dto/create-article.dto.ts`.

| Field | Tipe | Wajib | Dekorator Aktual (`class-validator`) | Default Service / Keterangan |
|---|---|:---:|---|---|
| `title` | `string` | Ya | `@IsString()`, `@IsNotEmpty()` | Judul artikel |
| `slug` | `string` | Ya | `@IsString()`, `@IsNotEmpty()` | Slug unik artikel (dicek duplikatnya; 409 jika sudah ada) |
| `excerpt` | `string` | Ya | `@IsString()`, `@IsNotEmpty()` | Ringkasan singkat artikel |
| `content` | `string` | Ya | `@IsString()`, `@IsNotEmpty()` | Konten lengkap Markdown / HTML |
| `thumbnailUrl` | `string` | Ya | `@IsString()`, `@IsNotEmpty()` | URL gambar sampul artikel |
| `readingTime` | `integer` | Opsional | `@IsInt()`, `@IsOptional()` | Default `1` (menit) via `dto.readingTime \|\| 1` |
| `isFeatured` | `boolean` | Opsional | `@IsBoolean()`, `@IsOptional()` | Default `false` |
| `status` | `ArticleStatus` | Opsional | `@IsEnum(ArticleStatus)`, `@IsOptional()` | `DRAFT` \| `PUBLISHED` \| `ARCHIVED`. Default `DRAFT` |
| `metaTitle` | `string` | Opsional | `@IsString()`, `@IsOptional()` | Judul SEO opsional (`nullable`) |
| `metaDesc` | `string` | Opsional | `@IsString()`, `@IsOptional()` | Deskripsi SEO opsional (**perhatikan nama kolom: `metaDesc`, bukan `metaDescription`**) |
| `categoryId` | `string` | Ya | `@IsString()`, `@IsNotEmpty()` | Harus merujuk ke `BlogCategory.id` yang valid (400 jika tidak ada) |
| `tags` | `string[]` | Opsional | `@IsArray()`, `@IsString({ each: true })`, `@IsOptional()` | Daftar **nama tag** (di-upsert berdasarkan `slugify(name)`), default `[]` |
| `productEmbeds` | `string[]` | Opsional | `@IsArray()`, `@IsString({ each: true })`, `@IsOptional()` | Daftar `productId` logis dari katalog produk, default `[]` |

### Contoh Permintaan (`cURL`)

```bash
curl -X POST "http://localhost:8010/api/v1/admin/blog/articles" \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer <ADMIN_ACCESS_TOKEN>" \
  -H "x-client-app: b2b-portal" \
  -d '{
    "title": "Panduan Memilih Kopi Arabika Gayo 2026",
    "slug": "panduan-memilih-kopi-arabika-gayo-2026",
    "excerpt": "Tips memilih biji kopi single origin sesuai metode seduh favorit Anda.",
    "content": "## Mengenal Kopi Gayo\nKopi Gayo memiliki aroma rempah dan tingkat keasaman seimbang.",
    "thumbnailUrl": "http://127.0.0.1:8001/uploads/kopi-gayo-cover.webp",
    "readingTime": 5,
    "isFeatured": true,
    "status": "PUBLISHED",
    "metaTitle": "Panduan Kopi Arabika Gayo 2026 - Larisin Blog",
    "metaDesc": "Cara memilih biji kopi Arabika Gayo Natural vs Washed untuk V60.",
    "categoryId": "bcat_kuliner_kopi",
    "tags": ["Kopi Specialty", "Tips Belanja"],
    "productEmbeds": ["prd_v9_001", "prd_v9_002"]
  }'
```

### Response Sukses (`201 Created`)

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Success",
  "data": {
    "id": "cm3art0026",
    "title": "Panduan Memilih Kopi Arabika Gayo 2026",
    "slug": "panduan-memilih-kopi-arabika-gayo-2026",
    "excerpt": "Tips memilih biji kopi single origin sesuai metode seduh favorit Anda.",
    "content": "## Mengenal Kopi Gayo\nKopi Gayo memiliki aroma rempah dan tingkat keasaman seimbang.",
    "thumbnailUrl": "http://127.0.0.1:8001/uploads/kopi-gayo-cover.webp",
    "readingTime": 5,
    "isFeatured": true,
    "status": "PUBLISHED",
    "publishedAt": "2026-11-24T10:45:00.000Z",
    "metaTitle": "Panduan Kopi Arabika Gayo 2026 - Larisin Blog",
    "metaDesc": "Cara memilih biji kopi Arabika Gayo Natural vs Washed untuk V60.",
    "authorId": "usr_admin_001",
    "authorName": "admin@larisin.com",
    "category": {
      "id": "bcat_kuliner_kopi",
      "name": "Eksplorasi Kuliner & Kopi Nusantara",
      "slug": "kuliner-kopi-nusantara",
      "description": "Kisah dibalik cita rasa rempah Indonesia, teknik seduh manual kopi specialty, dan resep masakan.",
      "createdAt": "2026-11-01T00:00:00.000Z",
      "updatedAt": "2026-11-01T00:00:00.000Z"
    },
    "tags": [
      { "id": "btag_kopi", "name": "Kopi Specialty", "slug": "kopi-specialty" },
      { "id": "btag_tips", "name": "Tips Belanja", "slug": "tips-belanja" }
    ],
    "productEmbeds": ["prd_v9_001", "prd_v9_002"],
    "viewCount": 0,
    "createdAt": "2026-11-24T10:45:00.000Z",
    "updatedAt": "2026-11-24T10:45:00.000Z"
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T10:45:00.000Z",
    "path": "/api/v1/admin/blog/articles",
    "requestId": "req-adm-create-01",
    "durationMs": 32
  }
}
```

### Response Kesalahan

| HTTP Status | `error.code` | Skenario Pemicu |
|---|---|---|
| `400 Bad Request` | `"Bad Request"` | Validasi DTO `CreateArticleDto` gagal (`ValidationPipe`) |
| `400 Bad Request` | `BAD_REQUEST` | `categoryId` tidak ditemukan di tabel `blog_categories` |
| `401 Unauthorized` | `UNAUTHORIZED` / `INVALID_TOKEN` / `SESSION_AUDIENCE_MISMATCH` | Autentikasi JWT gagal |
| `403 Forbidden` | `INSUFFICIENT_PERMISSION` | Tidak memiliki `blog:create` atau `blog:manage` |
| `409 Conflict` | `CONFLICT` | `slug` artikel sudah digunakan |
| `500 Internal Server Error` | `INTERNAL_SERVER_ERROR` | Duplikasi tag (setelah `slugify`) atau duplikasi `productEmbeds` memicu Prisma `P2002` |

> [!WARNING] Implementation Note
>
> 1. **Kebocoran PII Email Admin pada `authorName`**: Pada `BlogController.create()` (baris 49–53), `authorName` ditentukan melalui fallback `req.user?.name || req.user?.username || req.user?.email || 'Admin Editorial'`. Jika klaim JWT Access Token tidak menyertakan `name`/`username`, alamat email pribadi/korporat admin (`req.user.email`) akan tersimpan permanen di kolom `articles.authorName` dan **terekspose secara publik** pada seluruh endpoint `GET /api/v1/blog/articles*`!
> 2. **Validasi DTO yang Belum Ada pada `CreateArticleDto`**:
>    - Tidak ada `@MaxLength` pada `title`, `slug`, `excerpt`, `content`, `thumbnailUrl`, `metaTitle`, maupun `metaDesc`.
>    - Tidak ada `@IsUrl()` pada `thumbnailUrl` (string sembarang atau skema `javascript:` lolos validasi).
>    - Tidak ada `@Matches(/^[a-z0-9-]+$/)` pada `slug` (huruf kapital, spasi, atau slash lolos).
>    - Tidak ada `@Min(1)` pada `readingTime` (bilangan negatif seperti `-5` tersimpan langsung; nilai `0` jatuh ke `1`).
>    - Tidak ada deduplikasi pada `tags` dan `productEmbeds`: mengirim `tags: ["Gadget", "gadget"]` atau `productEmbeds: ["prd_1", "prd_1"]` menyebabkan bentrokan *composite primary key* / *unique constraint* Prisma (`P2002`) → HTTP **500**.

---

## 4. `PUT /api/v1/admin/blog/articles/:id`

Memperbarui data artikel secara parsial berdasarkan `id`. Field yang tidak dikirim (`undefined`) tetap mempertahankan nilai lama, kecuali `tags` dan `productEmbeds` yang bersifat *full replacement* ketika array dikirim.

- **Autentikasi**: Wajib (`JwtAuthGuard`)
- **Guards**: `JwtAuthGuard`, `PermissionsGuard`
- **Required Permissions**: `blog:update` **atau** `blog:manage`
- **Rate Limit Tier**: `mutation` (`90 req / 60 detik` per IP)
- **Idempotency & Side Effects**: Relatif idempoten untuk payload identik. Memperbarui record `articles` (dan menimpa `article_tags`/`article_products` jika field tersebut dikirim) serta memancarkan event `article.updated` `[Orphan — Belum Ada Listener]` *(tidak memancarkan `article.published` saat `DRAFT → PUBLISHED`; mengubah status ke `ARCHIVED`/`DRAFT` me-reset `publishedAt` menjadi `null` — lihat Implementation Note di bawah)*.

### Path Parameters

| Parameter | Tipe | Wajib | Keterangan |
|---|---|:---:|---|
| `id` | `string` | Ya | ID unik artikel |

### Request Body Schema — `UpdateArticleDto`

Sumber: `src/modules/blog/dto/update-article.dto.ts`.

| Field | Tipe | Wajib | Dekorator Aktual (`class-validator`) | Keterangan |
|---|---|:---:|---|---|
| `title` | `string` | Opsional | `@IsString()`, `@IsOptional()` | Judul baru |
| `slug` | `string` | Opsional | `@IsString()`, `@IsOptional()` | Slug baru (dicek unik jika berubah; 409 jika bentrok) |
| `excerpt` | `string` | Opsional | `@IsString()`, `@IsOptional()` | Ringkasan baru |
| `content` | `string` | Opsional | `@IsString()`, `@IsOptional()` | Konten Markdown/HTML baru |
| `thumbnailUrl` | `string` | Opsional | `@IsString()`, `@IsOptional()` | URL sampul baru |
| `readingTime` | `integer` | Opsional | `@IsInt()`, `@IsOptional()` | Estimasi waktu baca baru (menit) |
| `isFeatured` | `boolean` | Opsional | `@IsBoolean()`, `@IsOptional()` | Status unggulan baru |
| `status` | `ArticleStatus` | Opsional | `@IsEnum(ArticleStatus)`, `@IsOptional()` | `DRAFT` \| `PUBLISHED` \| `ARCHIVED` |
| `metaTitle` | `string` | Opsional | `@IsString()`, `@IsOptional()` | Judul SEO baru |
| `metaDesc` | `string` | Opsional | `@IsString()`, `@IsOptional()` | Deskripsi SEO baru (bukan `metaDescription`) |
| `categoryId` | `string` | Opsional | `@IsString()`, `@IsOptional()` | ID kategori baru (divalidasi keberadaannya; 400 jika tidak ada) |
| `tags` | `string[]` | Opsional | `@IsArray()`, `@IsString({ each: true })`, `@IsOptional()` | Jika dikirim (termasuk `[]`), menghapus seluruh relasi tag lama (`deleteMany: {}`) lalu membuat ulang |
| `productEmbeds` | `string[]` | Opsional | `@IsArray()`, `@IsString({ each: true })`, `@IsOptional()` | Jika dikirim (termasuk `[]`), menghapus seluruh embed produk lama (`deleteMany: {}`) lalu membuat ulang |

### Contoh Permintaan (`cURL`)

```bash
curl -X PUT "http://localhost:8010/api/v1/admin/blog/articles/cm3art0026" \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer <ADMIN_ACCESS_TOKEN>" \
  -H "x-client-app: b2b-portal" \
  -d '{
    "title": "Panduan Memilih Kopi Arabika Gayo 2026 (Edisi Revisi)",
    "status": "PUBLISHED",
    "metaDesc": "Panduan terbaru memilih biji kopi Arabika Gayo untuk V60 dan AeroPress.",
    "tags": ["Kopi Specialty", "V60", "Tips Belanja"]
  }'
```

### Response Sukses (`200 OK`)

Mengembalikan *envelope* standar dengan objek `ArticleResponse` terbaru pada properti `data`.

### Response Kesalahan

| HTTP Status | `error.code` | Skenario Pemicu |
|---|---|---|
| `400 Bad Request` | `"Bad Request"` | Validasi DTO `UpdateArticleDto` gagal |
| `400 Bad Request` | `BAD_REQUEST` | `categoryId` baru tidak valid / tidak ditemukan |
| `401 Unauthorized` | `UNAUTHORIZED` / `INVALID_TOKEN` / `SESSION_AUDIENCE_MISMATCH` | Autentikasi JWT gagal |
| `403 Forbidden` | `INSUFFICIENT_PERMISSION` | Tidak memiliki `blog:update` atau `blog:manage` |
| `404 Not Found` | `NOT_FOUND` | Artikel dengan `id` tersebut tidak ditemukan |
| `409 Conflict` | `CONFLICT` | `slug` baru sudah digunakan artikel lain |

> [!WARNING] Implementation Note
>
> 1. **Reset `publishedAt` Menjadi `null` Saat Diarsipkan (`ARCHIVED`)**: Pada `BlogService.update()` (baris 118), ekspresi ternary `dto.status !== ArticleStatus.PUBLISHED ? null : undefined` otomatis **menghapus `publishedAt` menjadi `null`** setiap kali status diubah dari `PUBLISHED` ke `ARCHIVED` (atau `DRAFT`). Jika artikel diterbitkan ulang nanti, tanggal publikasi asli hilang dan diganti timestamp baru (`new Date()`), sehingga dapat mengganggu urutan arsip dan metadata `datePublished` SEO.
> 2. **Event `article.published` Tidak Dipancarkan Saat Update**: `BlogService.update()` hanya memanggil `eventEmitter.emit('article.updated', ...)`. Transisi normal CMS (`POST` sebagai `DRAFT` lalu `PUT` menjadi `PUBLISHED`) **tidak pernah memancarkan event `article.published`**!
> 3. **Tidak Ada `@IsNotEmpty()` pada `UpdateArticleDto`**: Seluruh field string opsional hanya menggunakan `@IsString() @IsOptional()`. Mengirim `{ "title": "", "slug": "" }` lolos validasi DTO dan menimpa data artikel menjadi string kosong. Sama seperti `CreateArticleDto`, tidak ada `@MaxLength`, `@IsUrl`, `@Min(1)`, maupun deduplikasi `tags`/`productEmbeds`.

---

## 5. `DELETE /api/v1/admin/blog/articles/:id`

Menghapus artikel secara permanen (*hard delete*) dari database PostgreSQL `larisin_blogs`, termasuk menghapus relasi `article_tags` dan `article_products` melalui `ON DELETE CASCADE`, lalu memancarkan event `article.deleted` `[Orphan — Belum Ada Listener]`.

- **Autentikasi**: Wajib (`JwtAuthGuard`)
- **Guards**: `JwtAuthGuard`, `PermissionsGuard`
- **Required Permissions**: `blog:delete` **atau** `blog:manage`
- **Rate Limit Tier**: `mutation` (`90 req / 60 detik` per IP)
- **Idempotency & Side Effects**: Non-idempoten (panggilan kedua mengembalikan `404`). Menghapus baris secara permanen di PostgreSQL (`prisma.article.delete`), **tidak** menghapus file gambar terkait di File Gateway (berpotensi meninggalkan *orphaned media*), dan memancarkan `article.deleted` `[Orphan — Belum Ada Listener]`.

### Path Parameters

| Parameter | Tipe | Wajib | Keterangan |
|---|---|:---:|---|
| `id` | `string` | Ya | ID unik artikel yang akan dihapus |

### Contoh Permintaan (`cURL`)

```bash
curl -X DELETE "http://localhost:8010/api/v1/admin/blog/articles/cm3art0026" \
  -H "Authorization: Bearer <ADMIN_ACCESS_TOKEN>" \
  -H "x-client-app: b2b-portal"
```

### Response Sukses (`200 OK`)

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": {
    "success": true
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T10:50:00.000Z",
    "path": "/api/v1/admin/blog/articles/cm3art0026",
    "requestId": "req-adm-del-01",
    "durationMs": 12
  }
}
```

### Response Kesalahan

| HTTP Status | `error.code` | Skenario Pemicu |
|---|---|---|
| `401 Unauthorized` | `UNAUTHORIZED` / `INVALID_TOKEN` / `SESSION_AUDIENCE_MISMATCH` | Autentikasi JWT gagal |
| `403 Forbidden` | `INSUFFICIENT_PERMISSION` | Tidak memiliki `blog:delete` atau `blog:manage` |
| `404 Not Found` | `NOT_FOUND` | Artikel tidak ditemukan |

> [!NOTE]
> Karena `DELETE` bersifat *hard delete* permanen, tim editorial disarankan menggunakan `PUT /api/v1/admin/blog/articles/:id` dengan `{ "status": "ARCHIVED" }` apabila ingin menarik artikel dari storefront tanpa kehilangan jejak data. Lihat [ADR-0005](../90-decisions/ADR-0005-global-rbac-blog-permissions-and-hard-delete-tradeoffs.md).

---

## 6. `POST /api/v1/admin/blog/categories`

Membuat kategori blog baru dengan pengecekan keunikan `name` dan `slug`.

- **Autentikasi**: Wajib (`JwtAuthGuard`)
- **Guards**: `JwtAuthGuard`, `PermissionsGuard`
- **Required Permissions**: `blog:create` **atau** `blog:manage`
- **Rate Limit Tier**: `mutation` (`90 req / 60 detik` per IP)
- **Idempotency & Side Effects**: Non-idempoten (`name` dan `slug` unik). Tidak memancarkan event domain.

### Request Body Schema — `CreateCategoryDto`

Sumber: `src/modules/blog/dto/create-category.dto.ts`.

| Field | Tipe | Wajib | Dekorator Aktual (`class-validator`) | Keterangan |
|---|---|:---:|---|---|
| `name` | `string` | Ya | `@IsString()`, `@IsNotEmpty()` | Nama kategori (harus unik) |
| `slug` | `string` | Ya | `@IsString()`, `@IsNotEmpty()` | Slug URL kategori (harus unik) |
| `description` | `string` | Opsional | `@IsString()`, `@IsOptional()` | Deskripsi kategori (`nullable`) |

### Contoh Permintaan (`cURL`)

```bash
curl -X POST "http://localhost:8010/api/v1/admin/blog/categories" \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer <ADMIN_ACCESS_TOKEN>" \
  -H "x-client-app: b2b-portal" \
  -d '{
    "name": "Otomotif & Touring",
    "slug": "otomotif-touring",
    "description": "Ulasan perlengkapan berkendara, helm SNI, dan tips perawatan kendaraan."
  }'
```

### Response Sukses (`201 Created`)

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Success",
  "data": {
    "id": "cm3cat0007",
    "name": "Otomotif & Touring",
    "slug": "otomotif-touring",
    "description": "Ulasan perlengkapan berkendara, helm SNI, dan tips perawatan kendaraan.",
    "createdAt": "2026-11-24T10:55:00.000Z",
    "updatedAt": "2026-11-24T10:55:00.000Z"
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T10:55:00.000Z",
    "path": "/api/v1/admin/blog/categories",
    "requestId": "req-adm-cat-create-01",
    "durationMs": 14
  }
}
```

### Response Kesalahan (`409 Conflict`)

```json
{
  "success": false,
  "statusCode": 409,
  "message": "Nama atau Slug kategori sudah digunakan",
  "data": null,
  "error": {
    "code": "CONFLICT",
    "details": {
      "name": "Otomotif & Touring",
      "slug": "otomotif-touring"
    }
  },
  "meta": {
    "timestamp": "2026-11-24T10:55:10.000Z",
    "path": "/api/v1/admin/blog/categories",
    "requestId": "req-adm-cat-create-409"
  }
}
```

---

## 7. `PUT /api/v1/admin/blog/categories/:id`

Memperbarui data kategori blog berdasarkan `id` dengan validasi bentrokan `name` atau `slug` terhadap kategori lain.

- **Autentikasi**: Wajib (`JwtAuthGuard`)
- **Guards**: `JwtAuthGuard`, `PermissionsGuard`
- **Required Permissions**: `blog:update` **atau** `blog:manage`
- **Rate Limit Tier**: `mutation` (`90 req / 60 detik` per IP)
- **Idempotency & Side Effects**: Idempoten untuk payload identik. Tidak memancarkan event domain.

### Path Parameters

| Parameter | Tipe | Wajib | Keterangan |
|---|---|:---:|---|
| `id` | `string` | Ya | ID unik kategori (`BlogCategory.id`) |

### Request Body Schema — `UpdateCategoryDto`

Sumber: `src/modules/blog/dto/update-category.dto.ts`.

| Field | Tipe | Wajib | Dekorator Aktual (`class-validator`) | Keterangan |
|---|---|:---:|---|---|
| `name` | `string` | Opsional | `@IsString()`, `@IsOptional()` | Nama kategori baru (unik) |
| `slug` | `string` | Opsional | `@IsString()`, `@IsOptional()` | Slug kategori baru (unik) |
| `description` | `string` | Opsional | `@IsString()`, `@IsOptional()` | Deskripsi baru |

### Contoh Permintaan (`cURL`)

```bash
curl -X PUT "http://localhost:8010/api/v1/admin/blog/categories/cm3cat0007" \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer <ADMIN_ACCESS_TOKEN>" \
  -H "x-client-app: b2b-portal" \
  -d '{
    "name": "Otomotif, Helm & Touring",
    "description": "Panduan keselamatan berkendara, helm SNI/DOT, dan aksesori motor."
  }'
```

### Response Sukses (`200 OK`)

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": {
    "id": "cm3cat0007",
    "name": "Otomotif, Helm & Touring",
    "slug": "otomotif-touring",
    "description": "Panduan keselamatan berkendara, helm SNI/DOT, dan aksesori motor.",
    "createdAt": "2026-11-24T10:55:00.000Z",
    "updatedAt": "2026-11-24T11:00:00.000Z"
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T11:00:00.000Z",
    "path": "/api/v1/admin/blog/categories/cm3cat0007",
    "requestId": "req-adm-cat-upd-01",
    "durationMs": 13
  }
}
```

### Response Kesalahan

| HTTP Status | `error.code` | Skenario Pemicu |
|---|---|---|
| `400 Bad Request` | `"Bad Request"` | Validasi DTO `UpdateCategoryDto` gagal |
| `401 Unauthorized` | `UNAUTHORIZED` / `INVALID_TOKEN` / `SESSION_AUDIENCE_MISMATCH` | Autentikasi JWT gagal |
| `403 Forbidden` | `INSUFFICIENT_PERMISSION` | Tidak memiliki `blog:update` atau `blog:manage` |
| `404 Not Found` | `NOT_FOUND` | Kategori tidak ditemukan (`details: { categoryId }`) |
| `409 Conflict` | `CONFLICT` | `name` atau `slug` sudah dipakai kategori lain (`details: { name, slug, categoryId }`) |

> [!WARNING] Implementation Note
>
> 1. **Tidak Ada Endpoint `GET /admin/blog/categories/:id` dan `DELETE /admin/blog/categories/:id`**: Meskipun `CategoriesService.findOne(id)` tersedia di lapisan service (`categories.service.ts` baris 17–21), `CategoriesController` hanya mengekspos `GET /blog/categories`, `POST /admin/blog/categories`, dan `PUT /admin/blog/categories/:id`. Untuk memuat data form edit kategori, frontend admin harus mengambil dari daftar `GET /api/v1/blog/categories`. Penghapusan kategori tidak tersedia melalui REST API (di skema Prisma, relasi `Article.category` juga dikunci dengan `onDelete: Restrict`).
> 2. **Validasi DTO Minimal**: `CreateCategoryDto` tidak memvalidasi `@MaxLength` maupun format regex `slug`, sedangkan `UpdateCategoryDto` tidak menyertakan `@IsNotEmpty()` pada `name` dan `slug`.

---

## Navigasi Terkait

- [Kembali ke Indeks Referensi API](./README.md)
- [API Publik Blog & Taksonomi](./public-blog-and-taxonomy.md)
- [API Unggah Media Blog](./blog-media-upload.md)
- [Katalog Kode Error & Internal Events](./error-codes-and-events.md)
- [Integrasi B2B Admin CMS Editor](../60-frontend-integration/b2b-admin-cms-editor.md)
