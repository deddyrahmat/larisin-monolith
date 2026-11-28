---
title: Alur Bisnis Taksonomi (Kategori & Tag) dan Product Embedding
module: blog-module
doc_type: explanation
status: stable
owner: "@team-blog"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/blog/controller/categories.controller.ts
  - src/modules/blog/service/categories.service.ts
  - src/modules/blog/controller/tags.controller.ts
  - src/modules/blog/service/tags.service.ts
  - src/modules/blog/service/blog.service.ts
  - src/modules/blog/dto/create-category.dto.ts
  - src/modules/blog/dto/update-category.dto.ts
  - src/prisma/blog/schema.prisma
  - src/modules/product-catalog/controller/product-catalog.controller.ts
---

# Alur Bisnis Taksonomi (Kategori & Tag) dan Product Embedding

Dokumen ini menjelaskan bagaimana `blog-module` mengelola struktur taksonomi konten (`BlogCategory` dan `Tag`) serta mekanisme *Native Product Embedding* (`ArticleProduct`) yang menghubungkan artikel editorial dengan katalog produk tanpa menciptakan *foreign key* lintas-database.

---

## 1. Ringkasan, Aktor & Prasyarat

- **Tujuan Bisnis**:
  - **Kategori (`BlogCategory`)**: Mengelompokkan artikel ke dalam rubrik utama terkurasi (misalnya *Review Gadget & Teknologi*, *Panduan & Tips Belanja Pintar*, *Kisah Inspirasi & Cerita UMKM*) untuk navigasi utama dan pengelompokan artikel terkait.
  - **Tag (`Tag`)**: Menyediakan klasifikasi topik granular secara *on-the-fly* (auto-upsert saat artikel disimpan) dan menampilkan daftar tag paling populer di storefront.
  - **Native Product Embedding (`ArticleProduct`)**: Mengonversi trafik pembaca blog organik menjadi transaksi e-commerce dengan menyematkan kartu produk langsung di dalam artikel.
- **Aktor Terlibat**:
  - **Pengunjung Publik / Storefront B2C**: Mengambil daftar kategori (`GET /api/v1/blog/categories`), daftar tag populer (`GET /api/v1/blog/tags`), serta melakukan hidrasi detail produk dari `productEmbeds` ke `ProductCatalogModule`.
  - **Platform Admin / Tim Editorial**: Membuat dan memperbarui kategori (`POST /api/v1/admin/blog/categories`, `PUT /api/v1/admin/blog/categories/:id`), serta menautkan tag dan `productEmbeds` saat membuat/menyunting artikel.
  - **`ProductCatalogModule`**: Menyediakan detail produk aktual (nama, harga, stok, gambar) di database terpisah `larisin_products` yang dihidrasi oleh sisi klien/storefront.
- **Prasyarat**:
  1. Mutasi kategori memerlukan JWT valid dan izin RBAC global `blog:create` / `blog:update` atau `blog:manage`.
  2. Pembacaan daftar kategori dan tag populer bersifat publik tanpa autentikasi.
  3. Untuk hidrasi *Product Embed*, ID produk (`productId`) yang disimpan di `article_products` diasumsikan merujuk pada ID produk aktif pada `ProductCatalogModule`.

---

## 2. Diagram Alur (Sequence Diagram)

```mermaid
sequenceDiagram
    autonumber
    actor Admin as "Platform Admin (CMS)"
    actor Buyer as "Pembeli / Storefront B2C"
    participant CatCtrl as "CategoriesController"
    participant TagCtrl as "TagsController"
    participant BlogSvc as "BlogService & CategoriesService & TagsService"
    participant BlogDB as "PostgreSQL (larisin_blogs)"
    participant ProdAPI as "ProductCatalogController (/api/v1/products/:id)"

    Note over Admin,BlogDB: "Alur A: Manajemen Kategori (POST & PUT Admin)"
    Admin->>CatCtrl: "POST /api/v1/admin/blog/categories (JWT + CreateCategoryDto)"
    CatCtrl->>BlogSvc: "CategoriesService.create(dto)"
    BlogSvc->>BlogDB: "blogCategory.findFirst({ OR: [{ name }, { slug }] })"
    BlogSvc->>BlogDB: "blogCategory.create({ data: dto })"
    BlogSvc-->>CatCtrl: "BlogCategory"
    CatCtrl-->>Admin: "201 Created (ResponseInterceptor Envelope)"

    Note over Admin,BlogDB: "Alur B: Auto-Upsert Tag & Simpan Logical productId saat Artikel Disimpan"
    Admin->>BlogSvc: "POST/PUT /api/v1/admin/blog/articles (tags: string[], productEmbeds: string[])"
    loop "Untuk setiap nama tag"
        BlogSvc->>BlogDB: "tag.upsert({ where: { slug: slugify(name) }, create: { name, slug } })"
    end
    BlogSvc->>BlogDB: "Simpan Article + ArticleTag + ArticleProduct (hanya string productId)"
    Note right of BlogSvc: "Tidak ada pemanggilan ke ProductCatalogModule saat write"

    Note over Buyer,ProdAPI: "Alur C: Discovery Taksonomi & Client-Side Product Hydration"
    Buyer->>CatCtrl: "GET /api/v1/blog/categories"
    CatCtrl->>BlogDB: "blogCategory.findMany({ orderBy: { name: 'asc' } })"
    CatCtrl-->>Buyer: "200 OK (Daftar kategori urut alfabetis)"

    Buyer->>TagCtrl: "GET /api/v1/blog/tags?limit=10"
    TagCtrl->>BlogDB: "tag.findMany({ take: limit, include: { _count: articles }, orderBy: _count desc })"
    TagCtrl-->>Buyer: "200 OK ([{ id, name, slug, articleCount }])"

    Buyer->>BlogSvc: "GET /api/v1/blog/articles/:slug"
    BlogSvc-->>Buyer: "200 OK (productEmbeds: ['prd_v1_001', 'prd_v1_006'])"
    loop "Hidrasi paralel di Storefront untuk tiap productId"
        Buyer->>ProdAPI: "GET /api/v1/products/:id"
        ProdAPI-->>Buyer: "Detail produk (harga, stok, thumbnail, status)"
    end
```

---

## 3. Langkah-Langkah Detail, Aturan Bisnis & Validasi

### 3.1 Manajemen Kategori (`CategoriesController` & `CategoriesService`)

1. **Daftar Kategori Publik (`GET /api/v1/blog/categories`)**:
   - Terbuka untuk publik (tier rate limit `public_read`: 240 req/menit/IP).
   - Mengembalikan seluruh baris `blog_categories` yang diurutkan secara alfabetis (`orderBy: { name: 'asc' }`) tanpa paginasi.
2. **Pembuatan Kategori (`POST /api/v1/admin/blog/categories`)**:
   - Memerlukan `JwtAuthGuard` + `PermissionsGuard` dengan izin `blog:create` atau `blog:manage`.
   - Validasi `CreateCategoryDto`: `name` (wajib, string non-kosong), `slug` (wajib, string non-kosong), `description` (opsional, string).
   - `CategoriesService.create()` mengecek konflik nama atau slug via `findFirst({ where: { OR: [{ name: dto.name }, { slug: dto.slug }] } })`. Jika ditemukan, melempar `ConflictAppException` (`409 CONFLICT`) beserta `details: { name, slug }`.
3. **Pembaruan Kategori (`PUT /api/v1/admin/blog/categories/:id`)**:
   - Memerlukan `JwtAuthGuard` + `PermissionsGuard` dengan izin `blog:update` atau `blog:manage`.
   - Memanggil `this.findOne(id)` terlebih dahulu; jika ID tidak ditemukan, melempar `NotFoundAppException` (`404 NOT_FOUND`, `details: { categoryId: id }`).
   - Jika `dto.name` atau `dto.slug` dikirim, mengecek apakah ada kategori lain (`NOT: { id }`) yang sudah memakai `name` atau `slug` tersebut; jika bentrok, melempar `ConflictAppException` (`409 CONFLICT`).
4. **Proteksi Integritas Referensial (`onDelete: Restrict`)**:
   - Pada `src/prisma/blog/schema.prisma`, relasi `Article.category` menggunakan `onDelete: Restrict`. Secara desain, kategori yang masih memiliki artikel tidak boleh dihapus agar tidak meninggalkan artikel tanpa kategori (*orphan articles*).
   - Selain itu, **tidak tersedia endpoint `DELETE`** kategori pada `CategoriesController`.

### 3.2 Auto-Upsert Tag & Tag Populer (`TagsController` & `TagsService`)

1. **Tidak Ada CRUD Admin Khusus Tag**:
   - Tag tidak dibuat lewat endpoint admin terpisah. Tag baru tercipta otomatis melalui `BlogService.resolveTagIds(names)` ketika admin mengirim array `tags` pada `POST /api/v1/admin/blog/articles` atau `PUT /api/v1/admin/blog/articles/:id`.
   - Normalisasi dilakukan memakai `slugify(name)` (`lowercase`, `trim`, spasi menjadi `-`, hapus karakter selain `\w` dan `-`, kompres `--+` menjadi `-`).
2. **Daftar Tag Populer (`GET /api/v1/blog/tags`)**:
   - Menerima query parameter opsional `limit` yang diparsing via `ParseIntPipe({ optional: true })` dengan default `10` (`limit || 10`).
   - `TagsService.findPopular(limit)` melakukan query:
     - `include: { _count: { select: { articles: true } } }`
     - `orderBy: { articles: { _count: 'desc' } }`
     - `take: limit`
   - Hasil dipetakan ke format `{ id, name, slug, articleCount }`.

### 3.3 Native Product Embedding (`ArticleProduct`)

1. **Isolasi Database Modular Monolith**:
   - Sesuai arsitektur *database-per-module*, `blog-module` terhubung ke `larisin_blogs` sedangkan `product-catalog` terhubung ke `larisin_products`.
   - Karena itu, `ArticleProduct` hanya menyimpan **referensi logis** berupa kolom `productId: String` dengan constraint `@@unique([articleId, productId])` dan `onDelete: Cascade` terhadap `Article`.
2. **Penyimpanan & Pembaruan**:
   - Saat `POST /api/v1/admin/blog/articles`, `dto.productEmbeds` (array `string[]`) disimpan melalui nested `productEmbeds: { create: (dto.productEmbeds || []).map(productId => ({ productId })) }`.
   - Saat `PUT /api/v1/admin/blog/articles/:id`, jika `dto.productEmbeds` dikirim (termasuk `[]`), seluruh baris lama dihapus lalu diganti dengan daftar baru via `{ deleteMany: {}, create: ... }`. Jika tidak dikirim (`undefined`), embed lama dipertahankan.
3. **Format Respons & Hidrasi Client-Side**:
   - `BlogService.mapArticleResponse()` meratakan relasi `article.productEmbeds` menjadi array string sederhana, misalnya `["prd_v1_001", "prd_v1_006"]`.
   - Storefront B2C (Next.js / Mobile) bertanggung jawab mengambil data produk aktual secara paralel (misalnya ke `GET /api/v1/products/:id`) serta menyaring produk yang sudah tidak aktif, stok habis, atau mengembalikan `404` secara *graceful* agar halaman artikel tetap dapat dibaca.

---

## 4. Edge Cases, Error Handling & Rollback

| Skenario / Edge Case | Perilaku Sistem | HTTP Status & `error.code` | Dampak / Rollback |
|---|---|---|---|
| Kategori baru menggunakan `name` atau `slug` yang sudah terdaftar | `CategoriesService.create()` melempar `ConflictAppException` | `409 CONFLICT` | Tidak ada perubahan state |
| Pembaruan kategori `:id` yang tidak ada | `CategoriesService.findOne()` melempar `NotFoundAppException` | `404 NOT_FOUND` | Tidak ada perubahan state |
| Pembaruan kategori memakai `name` / `slug` milik kategori lain | `CategoriesService.update()` melempar `ConflictAppException` | `409 CONFLICT` | Tidak ada perubahan state |
| Klien mengirim `DELETE /api/v1/admin/blog/categories/:id` | Route tidak terdaftar pada `CategoriesController` | `404 NOT_FOUND` | Tidak ada perubahan state |
| `GET /api/v1/blog/tags?limit=abc` (bukan angka) | Ditolak oleh `ParseIntPipe` | `400 Bad Request` (`error.code: "Bad Request"`) | Tidak ada perubahan state |
| `GET /api/v1/blog/tags?limit=-5` (angka negatif) | Lolos `ParseIntPipe`, gagal di Prisma `take: -5` | `500 INTERNAL_SERVER_ERROR` | Tidak ada perubahan state |
| `productEmbeds` berisi ID produk yang tidak ada / sudah dihapus | Tetap tersimpan di `article_products` tanpa error | `201 Created` / `200 OK` | Storefront wajib mengabaikan item `404` saat hidrasi |
| `productEmbeds` berisi ID duplikat (misal `["prd_1", "prd_1"]`) | Melanggar `@@unique([articleId, productId])` (`P2002`) | `500 INTERNAL_SERVER_ERROR` | Mutasi artikel gagal/rollback |
| Penghapusan kategori secara manual via SQL/Prisma saat masih dipakai artikel | Diblokir oleh constraint `onDelete: Restrict` (`P2003`) | Prisma `P2003` (DB level) | Integritas kategori artikel tetap terjaga |

---

## 5. Concurrency, Race Conditions & Implementation Notes

### 5.1 Concurrency & Race Conditions

- **Konflik Unik Konkuren pada Kategori**: Karena `CategoriesService.create()` dan `update()` memeriksa keunikan `name`/`slug` dengan `findFirst()` sebelum melakukan penulisan, dua permintaan bersamaan dapat sama-sama melewati pengecekan dan memicu error database `P2002` pada permintaan kedua.
- **Penggantian Penuh Relasi Embed saat `update()`**: Operasi `{ deleteMany: {}, create: ... }` pada `productEmbeds` dijalankan di dalam satu perintah `prisma.article.update` (atomik di level satu query Prisma), namun bila dua admin mengubah `productEmbeds` bersamaan berlaku *last-write-wins*.

### 5.2 Catatan Implementasi Aktual (Implementation Notes)

#### 1. Public `GET /api/v1/blog/tags` Menghitung Artikel `DRAFT` dan `ARCHIVED`

> [!WARNING] Implementation Note
> Pada `TagsService.findPopular()` (`src/modules/blog/service/tags.service.ts:9`), query penghitungan artikel memakai `include: { _count: { select: { articles: true } } }` **tanpa** filter `where: { article: { status: ArticleStatus.PUBLISHED } }`. Dampaknya ada dua:
>
> 1. **Kebocoran Informasi Draft**: Tag yang hanya terpasang pada artikel `DRAFT` atau `ARCHIVED` tetap muncul di endpoint publik dengan `articleCount > 0`, membocorkan topik kampanye/artikel yang belum dirilis.
> 2. **Pengalaman Pengguna Buruk (*Dead Tag Click*)**: Ketika pembaca mengklik tag tersebut di storefront (`GET /api/v1/blog/articles?tag=<slug>`), halaman mengembalikan daftar kosong karena `findAllPublic` hanya menampilkan `PUBLISHED`.

#### 2. `productEmbeds` Tidak Memverifikasi Eksistensi Produk di `ProductCatalogModule`

> [!WARNING] Implementation Note
> `BlogService.create()` dan `update()` menerima string bebas pada array `productEmbeds` tanpa memanggil kontrak internal maupun query ke `ProductCatalogModule`. ID produk yang salah ketik, masih berstatus draft, ditangguhkan, atau sudah dihapus akan tetap tersimpan ke tabel `article_products`. Selain itu, tidak ada deduplikasi array sebelum menulis ke `article_products`, sehingga duplikat ID memicu error Prisma `P2002` (HTTP `500`).

#### 3. `CategoriesService.findOne(id)` Tidak Terekspos & Tidak Ada Endpoint `DELETE` Kategori

> [!WARNING] Implementation Note
> Method `CategoriesService.findOne(id)` (`src/modules/blog/service/categories.service.ts:17-21`) telah ditulis lengkap dengan error handling `NotFoundAppException`, tetapi **tidak** dipetakan ke route controller mana pun (hanya dipanggil internal di baris 30 oleh `update()`). Di samping itu, `CategoriesController` tidak memiliki endpoint `DELETE /api/v1/admin/blog/categories/:id`, sehingga admin CMS tidak dapat menghapus kategori usang lewat API—penghapusan hanya dapat dilakukan lewat migrasi/DBA setelah semua artikel dipindahkan ke kategori lain (karena `onDelete: Restrict`).

#### 4. TOCTOU Race Condition pada `name`/`slug` Kategori & Tidak Ada Batas Atas `limit` Tag

> [!WARNING] Implementation Note
> `CategoriesService.create()` dan `update()` rentan terhadap kondisi balap *Time-of-Check to Time-of-Use* (TOCTOU) karena memisahkan `findFirst` dan `create`/`update` tanpa menangkap Prisma `P2002`, sehingga tabrakan paralel menghasilkan HTTP `500 INTERNAL_SERVER_ERROR` alih-alih `409 CONFLICT`. Selain itu, `CreateCategoryDto`/`UpdateCategoryDto` tidak memvalidasi format regex slug, dan `TagsController.findPopular()` tidak membatasi nilai maksimum atau minimum query `limit` (angka negatif memicu error Prisma `500`, angka ekstrem mengembalikan seluruh tabel tag).

---

## 6. Observability, Audit & Domain Events

- **Audit Log**: Tidak ada tabel audit log khusus untuk pembuatan atau pembaruan kategori maupun tag.
- **Domain Events**:
  - `CategoriesService` dan `TagsService` **tidak** memancarkan event `EventEmitter2` apa pun saat kategori dibuat/diperbarui atau tag di-query.
  - Perubahan tautan tag dan `productEmbeds` hanya tercermin secara tidak langsung melalui event `article.created` / `article.updated` yang dipancarkan oleh `BlogService` (dan saat ini belum memiliki listener aktif).
- **Sinyal Monitoring**:
  - Monitor query agregasi `_count` pada `GET /api/v1/blog/tags` lewat slow query logger `BlogPrismaService` (`DB_SLOW_QUERY_THRESHOLD_MS=150ms`) seiring pertumbuhan tabel `article_tags`.
  - Monitor rasio `404` di frontend saat melakukan hidrasi `productEmbeds` ke `GET /api/v1/products/:id` untuk mendeteksi tautan produk usang (*stale embeds*) pada artikel lama.

---

## 7. Referensi Silang

- Kontrak API Publik Kategori & Tag: [Public Blog & Taxonomy API](../30-api-reference/public-blog-and-taxonomy.md)
- Kontrak API Admin Kategori: [Admin Articles & Categories API](../30-api-reference/admin-articles-and-categories.md)
- Alur Siklus Hidup Artikel: [Siklus Hidup Publikasi Artikel](./article-publishing-lifecycle.md)
- Skema Relasi Kategori, Tag & Embed: [ERD & Data Dictionary](../10-data-model/erd-and-data-dictionary.md)
- Panduan Hidrasi Produk di Storefront: [B2C Blog & Storefront UX](../60-frontend-integration/b2c-blog-and-storefront-ux.md)
- Keputusan Arsitektur Embed Produk: [ADR-0001 Denormalized Author & Product Embeds](../90-decisions/ADR-0001-denormalized-author-and-logical-product-embeds.md)
