---
title: Alur Bisnis Siklus Hidup Publikasi Artikel Blog
module: blog-module
doc_type: explanation
status: stable
owner: "@team-blog"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/blog/controller/blog.controller.ts
  - src/modules/blog/service/blog.service.ts
  - src/modules/blog/dto/create-article.dto.ts
  - src/modules/blog/dto/update-article.dto.ts
  - src/prisma/blog/schema.prisma
  - src/modules/auth/jwt-auth.guard.ts
  - src/modules/auth/session/auth-claims.service.ts
  - src/core/guards/permissions.guard.ts
  - src/core/interceptors/ResponseInterceptor.ts
  - src/core/exceptions/GlobalExceptionFilter.ts
---

# Alur Bisnis Siklus Hidup Publikasi Artikel Blog

Dokumen ini menjelaskan alur *end-to-end* pembuatan, pembaruan status (`DRAFT` → `PUBLISHED` → `ARCHIVED`), dan penghapusan permanen artikel pada `blog-module` melalui panel CMS Admin.

---

## 1. Ringkasan, Aktor & Prasyarat

- **Tujuan Bisnis**: Memungkinkan tim editorial platform Larisin menyusun konten artikel (ulasan produk, panduan belanja, kisah UMKM), menautkannya ke kategori, tag, serta produk katalog, mempublikasikannya ke storefront B2C, mengarsipkannya kembali, atau menghapusnya secara permanen.
- **Aktor Terlibat**:
  - **Platform Admin / Tim Editorial**: Pengguna terautentikasi dengan izin global RBAC blog (`blog:read_all`, `blog:create`, `blog:update`, `blog:delete`, atau super-izin domain `blog:manage`; pada seed default dimiliki oleh peran `Super Admin`).
  - **Backend Monolith (`BlogController` & `BlogService`)**: Menangani validasi DTO, otorisasi RBAC, resolusi penulis dan tag, mutasi PostgreSQL (`larisin_blogs`), serta pemancaran domain event via `EventEmitter2`.
- **Prasyarat**:
  1. Klien memiliki Access Token JWT valid (via header `Authorization: Bearer <token>` atau cookie akses aplikasi sesuai `JwtAuthGuard`) dengan izin RBAC yang sesuai.
  2. Kategori tujuan (`categoryId`) sudah tersedia pada tabel `blog_categories` di database `larisin_blogs`.
  3. Aset gambar sampul (`thumbnailUrl`) dan gambar inline umumnya sudah diunggah terlebih dahulu melalui alur terpisah di [Alur Bisnis Upload Media Blog & CDN](./blog-media-upload-and-cdn.md).

---

## 2. Diagram Alur (Sequence Diagram)

### 2.1 Mesin Status Artikel (`ArticleStatus`)

```mermaid
stateDiagram-v2
    [*] --> DRAFT: "POST /admin/blog/articles (default / status=DRAFT, publishedAt=null)"
    [*] --> PUBLISHED: "POST /admin/blog/articles (status=PUBLISHED, publishedAt=now)"
    [*] --> ARCHIVED: "POST /admin/blog/articles (status=ARCHIVED, publishedAt=null)"

    DRAFT --> PUBLISHED: "PUT /admin/blog/articles/:id (publishedAt=now, tanpa event article.published)"
    PUBLISHED --> ARCHIVED: "PUT /admin/blog/articles/:id (publishedAt direset ke null)"
    PUBLISHED --> DRAFT: "PUT /admin/blog/articles/:id (publishedAt direset ke null)"
    ARCHIVED --> PUBLISHED: "PUT /admin/blog/articles/:id (publishedAt=now)"
    ARCHIVED --> DRAFT: "PUT /admin/blog/articles/:id (publishedAt=null)"
    DRAFT --> ARCHIVED: "PUT /admin/blog/articles/:id (publishedAt=null)"

    DRAFT --> [*]: "DELETE /admin/blog/articles/:id (Hard Delete + Cascade)"
    PUBLISHED --> [*]: "DELETE /admin/blog/articles/:id (Hard Delete + Cascade)"
    ARCHIVED --> [*]: "DELETE /admin/blog/articles/:id (Hard Delete + Cascade)"
```

### 2.2 Sequence Diagram Pembuatan, Pembaruan & Penghapusan Artikel

```mermaid
sequenceDiagram
    autonumber
    actor Admin as "Platform Admin (B2B CMS)"
    participant Guard as "ApiRateLimitGuard + JwtAuthGuard + PermissionsGuard"
    participant Ctrl as "BlogController"
    participant Svc as "BlogService"
    participant DB as "PostgreSQL (larisin_blogs)"
    participant Bus as "EventEmitter2 (In-Process)"

    Note over Admin,Bus: "Alur A: Pembuatan Artikel (POST /api/v1/admin/blog/articles)"
    Admin->>Guard: "POST /api/v1/admin/blog/articles (JWT + CreateArticleDto)"
    Guard->>Ctrl: "Lolos Rate Limit (90/min), JWT & RBAC (blog:create | blog:manage)"
    Ctrl->>Ctrl: "Resolve authorId & authorName dari req.user (fallback email -> Admin Editorial)"
    Ctrl->>Svc: "create(dto, { userId, name })"
    Svc->>DB: "article.findUnique({ where: { slug } })"
    Svc->>DB: "blogCategory.findUnique({ where: { id: categoryId } })"
    loop "Untuk setiap nama tag di dto.tags (sekuensial)"
        Svc->>DB: "tag.upsert({ where: { slug: slugify(name) }, create: { name, slug } })"
    end
    Svc->>DB: "article.create (+ nested ArticleTag & ArticleProduct)"
    Svc->>Bus: "emit('article.created', payload) [Orphan — Belum Ada Listener]"
    opt "Jika status === PUBLISHED"
        Svc->>Bus: "emit('article.published', payload) [Orphan — Belum Ada Listener]"
    end
    Svc-->>Ctrl: "Mapped Article Response"
    Ctrl-->>Admin: "201 Created (ResponseInterceptor Envelope)"

    Note over Admin,Bus: "Alur B: Pembaruan Artikel (PUT /api/v1/admin/blog/articles/:id)"
    Admin->>Guard: "PUT /api/v1/admin/blog/articles/:id (JWT + UpdateArticleDto)"
    Guard->>Ctrl: "Lolos Rate Limit, JWT & RBAC (blog:update | blog:manage)"
    Ctrl->>Svc: "update(id, dto)"
    Svc->>DB: "article.findUnique({ where: { id }, include: { tags: true } })"
    opt "Jika dto.slug berubah atau dto.categoryId diisi"
        Svc->>DB: "Validasi keunikan slug baru & eksistensi categoryId"
    end
    opt "Jika dto.tags diisi"
        Svc->>DB: "resolveTagIds(dto.tags) -> upsert sekuensial"
    end
    Svc->>DB: "article.update (replace tags/productEmbeds via deleteMany+create, hitung publishedAt)"
    Svc->>Bus: "emit('article.updated', payload) [Orphan — Belum Ada Listener]"
    Svc-->>Ctrl: "Mapped Article Response"
    Ctrl-->>Admin: "200 OK (ResponseInterceptor Envelope)"

    Note over Admin,Bus: "Alur C: Penghapusan Permanen (DELETE /api/v1/admin/blog/articles/:id)"
    Admin->>Guard: "DELETE /api/v1/admin/blog/articles/:id (JWT)"
    Guard->>Ctrl: "Lolos Rate Limit, JWT & RBAC (blog:delete | blog:manage)"
    Ctrl->>Svc: "delete(id)"
    Svc->>DB: "article.findUnique({ where: { id } })"
    Svc->>DB: "article.delete({ where: { id } }) (Cascade ArticleTag & ArticleProduct)"
    Svc->>Bus: "emit('article.deleted', { articleId, slug, timestamp }) [Orphan — Belum Ada Listener]"
    Svc-->>Ctrl: "{ success: true }"
    Ctrl-->>Admin: "200 OK (data: { success: true })"
```

---

## 3. Langkah-Langkah Detail, Aturan Bisnis & Validasi

### 3.1 Autentikasi, Otorisasi & Rate Limit

Setiap endpoint admin pada `BlogController` dilindungi oleh tiga lapis pengamanan berurutan:

1. **Global Rate Limit (`ApiRateLimitGuard`)**: Terdaftar sebagai `APP_GUARD` di `AppModule`. Endpoint baca (`GET /api/v1/admin/blog/articles`, `GET /api/v1/admin/blog/articles/:id`) masuk tier `public_read` (default `240 req / 60 detik / IP`), sedangkan mutasi (`POST`, `PUT`, `DELETE`) masuk tier `mutation` (default `90 req / 60 detik / IP`).
2. **Autentikasi JWT (`JwtAuthGuard`)**: Memverifikasi Access Token dari header `Authorization: Bearer` atau cookie akses, memeriksa `typ === 'access'` dan kecocokan `aud` dengan aplikasi klien, lalu menyuntikkan `{ ...payload, id: payload.sub, userId: payload.sub }` ke `req.user`.
3. **Otorisasi RBAC (`PermissionsGuard`)**: Mengevaluasi deklarasi `@RequirePermissions(...)` dengan logika **OR** antar-persyaratan dan dukungan super-izin `blog:manage` serta bypass peran `SUPER_ADMIN`:
   - `GET /api/v1/admin/blog/articles` & `GET /api/v1/admin/blog/articles/:id`: `blog:read_all` atau `blog:manage`.
   - `POST /api/v1/admin/blog/articles`: `blog:create` atau `blog:manage`.
   - `PUT /api/v1/admin/blog/articles/:id`: `blog:update` atau `blog:manage`.
   - `DELETE /api/v1/admin/blog/articles/:id`: `blog:delete` atau `blog:manage`.

### 3.2 Validasi Input DTO (`ValidationPipe`)

`src/main.ts` menerapkan `new ValidationPipe({ whitelist: true, transform: true })` secara global, sehingga properti di luar DTO akan dibuang otomatis (*stripped*).

| Field | `CreateArticleDto` | `UpdateArticleDto` | Nilai Default / Pemetaan di `BlogService` |
|---|---|---|---|
| `title` | Wajib (`@IsString`, `@IsNotEmpty`) | Opsional (`@IsString`) | Disimpan apa adanya |
| `slug` | Wajib (`@IsString`, `@IsNotEmpty`) | Opsional (`@IsString`) | Harus unik (`articles.slug @unique`); **tidak** di-`slugify()` |
| `excerpt` | Wajib (`@IsString`, `@IsNotEmpty`) | Opsional (`@IsString`) | Disimpan pada kolom `@db.Text` |
| `content` | Wajib (`@IsString`, `@IsNotEmpty`) | Opsional (`@IsString`) | Konten MDX/HTML pada `@db.Text` tanpa sanitasi backend |
| `thumbnailUrl` | Wajib (`@IsString`, `@IsNotEmpty`) | Opsional (`@IsString`) | Disimpan apa adanya tanpa `@IsUrl()` |
| `readingTime` | Opsional (`@IsInt`) | Opsional (`@IsInt`) | Default `1` menit saat `create()` (`dto.readingTime \|\| 1`) |
| `isFeatured` | Opsional (`@IsBoolean`) | Opsional (`@IsBoolean`) | Default `false` saat `create()` |
| `status` | Opsional (`@IsEnum(ArticleStatus)`) | Opsional (`@IsEnum(ArticleStatus)`) | Default `ArticleStatus.DRAFT` saat `create()` |
| `metaTitle` | Opsional (`@IsString`) | Opsional (`@IsString`) | Nullable (`String?`) |
| `metaDesc` | Opsional (`@IsString`) | Opsional (`@IsString`) | Nullable (`String?`) — perhatikan nama kolom adalah `metaDesc`, bukan `metaDescription` |
| `categoryId` | Wajib (`@IsString`, `@IsNotEmpty`) | Opsional (`@IsString`) | Diverifikasi ada di tabel `blog_categories` |
| `tags` | Opsional (`string[]`) | Opsional (`string[]`) | Array nama tag; di-upsert via `resolveTagIds()` |
| `productEmbeds` | Opsional (`string[]`) | Opsional (`string[]`) | Array ID produk logis; disimpan ke tabel `article_products` |

### 3.3 Resolusi Identitas Penulis (`authorId` & `authorName`)

Pada `BlogController.create()` (`src/modules/blog/controller/blog.controller.ts:47-53`), sistem menyalin identitas penulis secara denormalisasi ke tabel `articles` agar pembacaan publik tidak perlu melakukan panggilan lintas-modul ke `UserModule`:

```typescript
const userId =
  req.user?.userId || req.user?.id || req.user?.sub || 'usr_admin_system';
const authorName =
  req.user?.name ||
  req.user?.username ||
  req.user?.email ||
  'Admin Editorial';
```

Identitas `authorId` dan `authorName` hanya di-set saat pembuatan (`create()`) dan tidak dapat diubah melalui `UpdateArticleDto`.

### 3.4 Resolusi Tag Otomatis (`resolveTagIds`)

Saat `dto.tags` dikirim pada `create()` atau `update()`, `BlogService.resolveTagIds()` menormalisasi setiap nama tag dengan helper `slugify()`:

```typescript
function slugify(text: string): string {
  return text
    .toLowerCase()
    .trim()
    .replace(/\s+/g, '-')
    .replace(/[^\w-]+/g, '')
    .replace(/--+/g, '-');
}
```

Untuk setiap elemen dalam `names`, `prisma.tag.upsert({ where: { slug: slugify(name) }, update: {}, create: { name, slug: slugify(name) } })` dijalankan secara berurutan. ID tag yang terkumpul dipakai untuk menyisipkan baris pada tabel pivot `article_tags`. Pada `update()`, jika `dto.tags` dikirim (termasuk array kosong `[]`), seluruh relasi lama dihapus lalu dibuat ulang melalui `{ deleteMany: {}, create: ... }`; jika `dto.tags` bernilai `undefined`, relasi tag lama dipertahankan. Pola *replace-all* yang sama berlaku untuk `dto.productEmbeds`.

### 3.5 Aturan Kalkulasi `publishedAt`

- **Pada `create()`**:
  - Jika `dto.status === ArticleStatus.PUBLISHED` → `publishedAt = new Date()`.
  - Jika `dto.status` adalah `DRAFT`, `ARCHIVED`, atau `undefined` → `publishedAt = null`.
- **Pada `update()`** (`blog.service.ts:118`):
  - Jika `dto.status` tidak dikirim (`undefined`) → `publishedAt` tidak diubah (`undefined`).
  - Jika `dto.status === ArticleStatus.PUBLISHED` dan status sebelumnya bukan `PUBLISHED` (`DRAFT` atau `ARCHIVED`) → `publishedAt = new Date()`.
  - Jika `dto.status === ArticleStatus.PUBLISHED` dan status sebelumnya sudah `PUBLISHED` → `publishedAt` tidak diubah (`undefined`).
  - Jika `dto.status` bernilai `DRAFT` atau `ARCHIVED` (`!== ArticleStatus.PUBLISHED`) → `publishedAt` di-set secara eksplisit menjadi `null`.

### 3.6 Penghapusan Permanen (*Hard-Delete Cascade*)

Pada `BlogService.delete(id)`:

1. Sistem memverifikasi eksistensi artikel melalui `prisma.article.findUnique({ where: { id } })`.
2. Sistem menjalankan `prisma.article.delete({ where: { id } })`.
3. Skema Prisma (`src/prisma/blog/schema.prisma`) mendefinisikan `onDelete: Cascade` pada relasi `ArticleTag.article` dan `ArticleProduct.article`, sehingga PostgreSQL secara otomatis menghapus semua baris tautan di `article_tags` dan `article_products` dalam satu eksekusi delete.
4. Data kategori (`blog_categories`) dan master tag (`blog_tags`) tetap utuh.
5. `delete()` mengembalikan `{ success: true }`, yang oleh `ResponseInterceptor` dibungkus dalam envelope standar dengan `data: { success: true }`.

---

## 4. Edge Cases, Error Handling & Rollback

| Skenario / Edge Case | Perilaku Sistem | HTTP Status & `error.code` | Dampak / Rollback |
|---|---|---|---|
| Payload DTO tidak lengkap / tipe data salah / enum `status` tidak valid | Ditolak oleh global `ValidationPipe` sebelum masuk `BlogService` | `400 Bad Request` (`error.code: "Bad Request"`) | Tidak ada perubahan state di database |
| Token JWT hilang, kedaluwarsa, atau `aud` tidak cocok | Ditolak oleh `JwtAuthGuard` | `401 UNAUTHORIZED` / `INVALID_TOKEN` / `SESSION_AUDIENCE_MISMATCH` | Tidak ada perubahan state |
| Admin tidak memiliki izin `blog:create` / `blog:update` / `blog:delete` / `blog:manage` | Ditolak oleh `PermissionsGuard` | `403 INSUFFICIENT_PERMISSION` | Tidak ada perubahan state |
| Slug sudah digunakan artikel lain (pada `create` atau `update` dengan slug baru) | `BlogService` melempar `ConflictAppException` | `409 CONFLICT` | Tidak ada perubahan state |
| `categoryId` tidak ditemukan di `blog_categories` | `BlogService` melempar `BadRequestAppException` | `400 BAD_REQUEST` | Tidak ada perubahan state |
| Artikel `:id` tidak ditemukan pada `PUT` / `DELETE` / `GET /admin/.../:id` | `BlogService` melempar `NotFoundAppException` | `404 NOT_FOUND` | Tidak ada perubahan state |
| Array `tags` berisi duplikat slug (misal `["Kopi", "kopi"]`) atau `productEmbeds` berisi ID duplikat | `resolveTagIds` selesai, lalu `article.create`/`update` melanggar PK `article_tags` atau unique `article_products` (`P2002`) | `500 INTERNAL_SERVER_ERROR` | Baris `article` rollback, tetapi tag baru yang terlanjur di-upsert di `blog_tags` **tetap tertinggal** (karena di luar transaksi) |
| Tag baru berupa simbol non-alfanumerik (misal `"!!!"`) lalu diikuti `"???"` | `slugify()` menghasilkan `""`; tag pertama tersimpan dengan `slug: ""`, tag kedua bertabrakan / mengembalikan ID sama (duplikat PK `P2002`) | `500 INTERNAL_SERVER_ERROR` | Polusi data tag ber-slug kosong di `blog_tags` |
| Dua tag berbeda nama tetapi menghasilkan `slug` identik vs nama identik berbeda slug | `upsert` memakai `where: { slug }`; jika `name` berbeda tapi `slug` baru, aman; jika `name` sama persis sudah ada dengan `slug` berbeda (misal dari seed), `create` melanggar `Tag.name @unique` (`P2002`) | `500 INTERNAL_SERVER_ERROR` | Operasi artikel gagal tanpa pesan domain |
| Melebihi kuota rate limit (`90 req / 60s / IP`) | Ditolak oleh `ApiRateLimitGuard` disertai header `Retry-After` | `429 RATE_LIMIT_EXCEEDED` | Tidak ada perubahan state |

---

## 5. Concurrency, Race Conditions & Implementation Notes

### 5.1 Concurrency & Race Conditions

- **Tidak Ada Transaksi Atomik Multi-Langkah (`$transaction`)**: `create()` dan `update()` mengeksekusi validasi `findUnique`, loop `resolveTagIds()`, dan mutasi `article.create`/`update` sebagai query terpisah. Jika mutasi artikel gagal setelah tag dibuat, baris tag baru di `blog_tags` tidak ikut di-rollback.
- **Last-Write-Wins pada `PUT /api/v1/admin/blog/articles/:id`**: Tidak ada mekanisme *optimistic locking* (versi/ETag atau cek `updatedAt`). Jika dua editor menyunting artikel yang sama secara bersamaan, request yang selesai terakhir akan menimpa perubahan sebelumnya, termasuk relasi `tags` dan `productEmbeds`.

### 5.2 Catatan Implementasi Aktual (Implementation Notes)

#### 1. Kebocoran PII Email Admin ke Publik via `authorName`

> [!WARNING] Implementation Note
> `AuthClaimsService.buildFromUser()` (`src/modules/auth/session/auth-claims.service.ts:172-178`) hanya menerbitkan `SessionClaims` dengan field `{ sub, email, primaryRole, global_permissions, tenant_permissions }` — **tidak** menyertakan `name` maupun `username`. Akibatnya, saat `BlogController.create()` mengevaluasi `req.user?.name || req.user?.username || req.user?.email || 'Admin Editorial'`, nilai yang selalu terpilih adalah **`req.user.email`** (alamat email internal admin). Nilai ini disimpan permanen ke kolom `articles.authorName` dan terekspos ke publik di seluruh endpoint `GET /api/v1/blog/articles*`. Rekomendasi perbaikan: tambahkan `name` ke token/klaim atau lakukan *lookup* nama tampilan editorial dari `UserModule`, atau izinkan alias nama pena editorial.

#### 2. `update()` Tidak Pernah Memancarkan `article.published` & Mereset `publishedAt` Saat Arsip

> [!WARNING] Implementation Note
> Terdapat dua celah siklus hidup pada `BlogService.update()` (`src/modules/blog/service/blog.service.ts:118-120`):
>
> 1. Ketika artikel bertransisi dari `DRAFT` → `PUBLISHED` (alur editorial yang paling umum!), `update()` hanya memancarkan `article.updated` dan **tidak pernah** memancarkan event `article.published`. Event `article.published` saat ini hanya dipancarkan jika artikel langsung dibuat berstatus `PUBLISHED` di `create()`.
> 2. Ketika artikel bertransisi dari `PUBLISHED` → `ARCHIVED` (atau `PUBLISHED` → `DRAFT`), baris `dto.status !== ArticleStatus.PUBLISHED ? null : undefined` secara paksa **menghapus `publishedAt` menjadi `null`**, sehingga jejak historis tanggal publikasi pertama hilang apabila artikel diarsipkan dan nantinya dipublikasikan ulang.

#### 3. N+1 Sequential Tag Upserts, Crash `P2002` pada Duplikat, dan Bug Empty-Slug

> [!WARNING] Implementation Note
> `BlogService.resolveTagIds()` (`src/modules/blog/service/blog.service.ts:133`) menjalankan `prisma.tag.upsert()` secara sekuensial di dalam loop `for...of` tanpa deduplikasi input dan di luar `$transaction`:
>
> - Mengirim `tags: ["Kopi", "kopi"]` atau `tags: ["Kopi Specialty", "kopi-specialty"]` menghasilkan dua `tagId` identik sehingga `tags: { create: [...] }` melanggar composite primary key `@@id([articleId, tagId])` dan memicu unhandled Prisma `P2002` (**HTTP 500**).
> - Hal serupa terjadi bila `productEmbeds` berisi ID duplikat (melanggar `@@unique([articleId, productId])` → **HTTP 500**).
> - Nama tag yang hanya berisi simbol/emoji (misal `"!!!"`) diubah oleh `slugify()` menjadi string kosong `""`, sehingga mencemari `blog_tags` atau gagal `P2002` pada tag berikutnya yang juga menghasilkan slug kosong.

#### 4. Nol Sanitasi XSS pada `content` & Nol Validasi URL pada `thumbnailUrl`

> [!WARNING] Implementation Note
> `CreateArticleDto` dan `UpdateArticleDto` tidak menjalankan sanitasi HTML/MDX (seperti `sanitize-html` atau DOMPurify) pada field `content`, serta tidak memvalidasi `thumbnailUrl` dengan `@IsUrl()` maupun `SafeStorageUrlValidator`. Akibatnya, payload `<script>`, event handler berbahaya, atau URL berskema `javascript:` / domain pihak ketiga sewenang-wenang dapat tersimpan ke PostgreSQL dan menimbulkan risiko **Stored XSS** apabila frontend B2C merender `content` secara langsung tanpa sanitasi ulang. Lihat mitigasi frontend pada [Integrasi B2C Blog & Storefront UX](../60-frontend-integration/b2c-blog-and-storefront-ux.md) dan [Kontrol Keamanan Blog](../40-security/security-controls.md).

#### 5. Tidak Ada Auto-Slug & Tidak Ada Auto-Kalkulasi `readingTime`

> [!WARNING] Implementation Note
> Meskipun tersedia helper `slugify()` di `blog.service.ts:14`, fungsi tersebut **hanya** digunakan untuk tag—bukan untuk `article.slug`. Field `slug` wajib diisi manual oleh klien pada `CreateArticleDto` dan disimpan mentah (bahkan menerima spasi atau huruf kapital karena tidak ada regex validasi slug). Demikian pula, `readingTime` tidak dihitung otomatis dari jumlah kata `content` dan selalu jatuh ke nilai default `1` menit bila klien tidak mengirimnya.

#### 6. Hard-Delete Tanpa Soft-Delete & Tanpa Pembersihan Media di File Gateway

> [!WARNING] Implementation Note
> Model `Article` tidak memiliki kolom `deletedAt`. `BlogService.delete()` menghapus baris secara permanen (`prisma.article.delete`) beserta cascade ke `article_tags` dan `article_products` tanpa kemungkinan *restore* dan tanpa memanggil `FileGatewayAdapter.deleteFile()` untuk menghapus gambar sampul maupun gambar inline artikel. File lama akan tertinggal sebagai *orphan objects* di File Gateway.

#### 7. TOCTOU Race Condition pada Validasi Keunikan `slug`

> [!WARNING] Implementation Note
> Validasi keunikan `slug` pada `create()` (baris 102) dan `update()` (baris 114) memakai pola *check-then-act* (`findUnique` diikuti `create`/`update`). Bila dua permintaan konkuren menggunakan `slug` identik, keduanya dapat lolos `findUnique`, lalu permintaan kedua gagal oleh constraint PostgreSQL `articles_slug_key` (Prisma `P2002`) yang tidak ditangkap oleh `BlogService` maupun `GlobalExceptionFilter`, sehingga mengembalikan **HTTP `500 INTERNAL_SERVER_ERROR`** alih-alih **`409 CONFLICT`**.

---

## 6. Observability, Audit & Domain Events

- **Audit Log**: Saat ini `blog-module` **tidak** menulis catatan audit persisten (*audit trail* tabel DB) untuk aksi pembuatan, penyuntingan, perubahan status, maupun penghapusan artikel.
- **Domain Events (`EventEmitter2` In-Process)**:
  - `article.created` `[Orphan — Belum Ada Listener]`: Dipancarkan pada `create()` dengan payload `{ articleId, title, slug, status, timestamp }`.
  - `article.published` `[Orphan — Belum Ada Listener]`: Dipancarkan pada `create()` **hanya** jika `article.status === ArticleStatus.PUBLISHED` (**tidak** dipancarkan di `update()`), dengan payload `{ articleId, title, slug, publishedAt, timestamp }`.
  - `article.updated` `[Orphan — Belum Ada Listener]`: Dipancarkan pada `update()` dengan payload `{ articleId, title, slug, status, timestamp }`.
  - `article.deleted` `[Orphan — Belum Ada Listener]`: Dipancarkan pada `delete()` dengan payload `{ articleId, slug, timestamp }`.
  - **Status Listener Saat Ini**: Berdasarkan penelusuran kode monolith, **belum ada** `@OnEvent('article.*')` listener aktif di modul mana pun yang mengonsumsi event-event di atas (bersifat *fire-and-forget* untuk kesiapan ekstensi notifikasi, revalidasi cache, atau search indexer di masa depan).
- **Sinyal Monitoring**:
  - `BlogPrismaService` mengaktifkan `attachQueryPerformanceLogger` (log query lambat melewati `DB_SLOW_QUERY_THRESHOLD_MS`, default `150ms`) dengan batas koneksi default `DB_POOL_MAX_BLOG=2`.
  - `ResponseInterceptor` mencatat peringatan `[SLOW REQUEST]` di stdout apabila durasi request mencapai `>= 1000ms` beserta `x-trace-id` (`requestId`).
  - Pantau lonjakan HTTP `500` pada `POST/PUT /api/v1/admin/blog/articles` sebagai indikator dini error Prisma `P2002` (duplikat tag/productEmbeds atau TOCTOU slug).

---

## 7. Referensi Silang

- Kontrak API Admin Artikel: [Admin Articles & Categories API](../30-api-reference/admin-articles-and-categories.md)
- Katalog Error & Domain Events: [Error Codes & Domain Events](../30-api-reference/error-codes-and-events.md)
- Skema Database & Indeks: [ERD & Data Dictionary](../10-data-model/erd-and-data-dictionary.md)
- Alur Taksonomi & Embed Produk: [Taksonomi & Product Embedding](./taxonomy-and-product-embedding.md)
- Alur Upload Media: [Upload Media Blog & CDN](./blog-media-upload-and-cdn.md)
- Katalog Izin RBAC: [Permission Catalog](../40-security/permission-catalog.md)
- Integrasi Editor CMS: [B2B Admin CMS Editor](../60-frontend-integration/b2b-admin-cms-editor.md)
- Keputusan Arsitektur Terkait: [ADR-0001 Denormalized Author & Product Embeds](../90-decisions/ADR-0001-denormalized-author-and-logical-product-embeds.md), [ADR-0002 EventEmitter2 & Zero-Redis Isolation](../90-decisions/ADR-0002-in-process-eventemitter2-and-zero-redis-monolith-isolation.md), [ADR-0005 Global RBAC & Hard-Delete Tradeoffs](../90-decisions/ADR-0005-global-rbac-blog-permissions-and-hard-delete-tradeoffs.md)
