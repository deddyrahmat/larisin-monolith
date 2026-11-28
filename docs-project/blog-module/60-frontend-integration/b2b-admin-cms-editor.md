---
title: "Integrasi B2B Admin CMS Editor Portal"
module: blog-module
doc_type: how-to
status: stable
owner: "@team-blog"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/blog/controller/blog.controller.ts
  - src/modules/blog/controller/blog-media.controller.ts
  - src/modules/blog/controller/categories.controller.ts
  - src/modules/blog/service/blog.service.ts
  - src/modules/blog/service/categories.service.ts
  - src/modules/blog/dto/create-article.dto.ts
  - src/modules/blog/dto/update-article.dto.ts
  - src/prisma/blog/schema.prisma
  - scripts/seed/seed-user.ts
---

# Integrasi B2B Admin CMS Editor Portal

Panduan ini menjelaskan cara mengintegrasikan antarmuka pengelolaan konten editorial (`remote-admin` pada portal B2B Admin) terhadap seluruh endpoint administratif `blog-module`. Modul blog bersifat **platform-level editorial CMS** sehingga hanya tersedia di **`remote-admin`** dan **tidak diekspos** pada portal seller (`remote-vendor`).

---

## 1. Matriks RBAC UI Gating (`remote-admin`)

Seluruh endpoint admin blog dilindungi oleh `JwtAuthGuard` + `PermissionsGuard` menggunakan permission global (didefinisikan di `scripts/seed/seed-user.ts`). Portal `remote-admin` wajib menyembunyikan atau menonaktifkan kontrol UI sesuai `global_permissions` pada sesi admin yang login (serta mengizinkan `SUPER_ADMIN` atau pemilik wildcard domain `blog:manage`):

| Kontrol UI di `remote-admin` | Endpoint Backend | Permission Wajib (`OR`) |
| --- | --- | --- |
| Menu & Tabel Daftar Artikel + Detail Editor | `GET /api/v1/admin/blog/articles`, `GET /api/v1/admin/blog/articles/:id` | `blog:read_all` atau `blog:manage` |
| Tombol *"Buat Artikel Baru"* & Simpan Draft/Publish | `POST /api/v1/admin/blog/articles` | `blog:create` atau `blog:manage` |
| Tombol *"Edit Artikel"* & Ubah Status (`DRAFT`/`PUBLISHED`/`ARCHIVED`) | `PUT /api/v1/admin/blog/articles/:id` | `blog:update` atau `blog:manage` |
| Tombol *"Hapus Permanen"* | `DELETE /api/v1/admin/blog/articles/:id` | `blog:delete` atau `blog:manage` |
| Tambah Kategori Blog | `POST /api/v1/admin/blog/categories` | `blog:create` atau `blog:manage` |
| Ubah Kategori Blog | `PUT /api/v1/admin/blog/categories/:id` | `blog:update` atau `blog:manage` |

Detail pemetaan role dan aturan `PermissionsGuard` tersedia di [Permission Catalog](../40-security/permission-catalog.md) dan [ADR-0005](../90-decisions/ADR-0005-global-rbac-blog-permissions-and-hard-delete-tradeoffs.md).

---

## 2. Tabel Manajemen Artikel & Filter Admin

Halaman daftar artikel di `remote-admin` memanggil:

```text
GET /api/v1/admin/blog/articles?page=1&limit=10&search=&status=&category=
```

### Karakteristik Penting Endpoint Admin

- **Kombinasi Filter Aman**: Berbeda dari endpoint publik, `BlogService.findAllAdmin` membungkus filter `category` dan `search` dengan operator `AND` secara benar, sehingga pencarian teks di dalam kategori tertentu bekerja akurat.
- **Filter `status`**: Mendukung nilai enum `DRAFT`, `PUBLISHED`, atau `ARCHIVED`.
- **Urutan Default**: Diurutkan berdasarkan `createdAt DESC` (berbeda dari endpoint publik yang memakai `publishedAt DESC, id DESC`).
- **Struktur Paginasi**: Baca `response.data` untuk array artikel dan `response.meta.{total, page, limit, totalPages}` untuk kontrol paginasi (tidak ada properti `hasNext` atau `hasPrev`).

---

## 3. Editor WYSIWYG / Markdown & Decoupled Parallel Media Upload

Arsitektur 2026 memisahkan sepenuhnya pengunggahan berkas biner gambar dari payload JSON artikel. Editor konten di `remote-admin` (TipTap, CKEditor, TinyMCE, atau Quill) mengikuti alur **Decoupled Parallel Upload**:

```mermaid
sequenceDiagram
    autonumber
    actor Admin as "Editor Admin (remote-admin)"
    participant MediaAPI as "BlogMediaController"
    participant FG as "File Gateway (MinIO S3)"
    participant BlogAPI as "BlogController (JSON)"

    Admin->>MediaAPI: "POST /api/v1/blogs/:blogId/media/cover (multipart/form-data)"
    MediaAPI->>FG: "Relay ke target_folder blogs/:blogId/cover"
    FG-->>MediaAPI: "{ file_id, public_url }"
    MediaAPI-->>Admin: "201 Created (Ekstrak data.url || data.public_url)"

    opt Upload Gambar di Dalam Naskah
        Admin->>MediaAPI: "POST /api/v1/blogs/:blogId/media/inline (multipart/form-data)"
        MediaAPI->>FG: "Relay ke target_folder blogs/:blogId/inline"
        FG-->>Admin: "201 Created -> Sisipkan <img src=public_url /> ke Editor"
    end

    Admin->>BlogAPI: "POST /api/v1/admin/blog/articles (JSON: thumbnailUrl, content, slug, readingTime, ...)"
    BlogAPI-->>Admin: "201 Created (Artikel tersimpan)"
```

### Aturan Upload Media di CMS Editor

1. **Cover Artikel (`16:9`, target lebar `w=1200`)**:
   - Gunakan `POST /api/v1/blogs/:blogId/media/cover` (kirim `blogId = "temp"` atau ID draft saat artikel belum memiliki ID permanen).
   - Terapkan crop/validasi rasio `16:9` (rekomendasi `1200×675` px) di client sebelum upload agar konsisten dengan kartu artikel B2C dan transcoding OpenGraph `1200×630`.
2. **Inline Image Editor**:
   - Hubungkan handler image upload pada TipTap / CKEditor / TinyMCE / Quill ke `POST /api/v1/blogs/:blogId/media/inline`.
3. **Endpoint Fallback Generik**:
   - Jika diperlukan upload generik tanpa konteks `blogId`, tersedia fallback `POST /api/v1/admin/blog/upload` (folder `blogs/uploads`).
4. **Ekstraksi URL Wajib (`data.url || data.public_url`)**:
   - `FileUploaderService.uploadImageFromRequest` saat ini mengembalikan `{ data: uploadResult }` yang berisi `public_url` (serta `url` pada pipeline media unified). Frontend **wajib** mengekstrak `const imageUrl = res.data?.url || res.data?.public_url` dan melempar error eksplisit jika kosong—jangan pernah menyimpan `file_id` mentah ke `thumbnailUrl`.
5. **Render Native**: Tampilkan pratinjau cover dan inline image menggunakan `<img src={imageUrl} />` native tanpa Axios `responseType: 'blob'`.

> [!WARNING] Implementation Note
> **PERINGATAN KEAMANAN KRITIS (P0 — `BlogMediaController` Belum Diproteksi Guard):**
> Pada implementasi saat ini di `src/modules/blog/controller/blog-media.controller.ts`, ketiga endpoint upload (`POST /api/v1/blogs/:blogId/media/cover`, `/inline`, dan `/admin/blog/upload`) **belum memasang `@UseGuards(JwtAuthGuard, PermissionsGuard)`**, belum membatasi tipe/ukuran via `uploadWithPolicy` (masih menerima `image/svg+xml` hingga 50MB), belum memasang `MediaUploadRateLimiter`, dan belum mensanitasi parameter `:blogId` terhadap *path traversal*.
> - Frontend `remote-admin` tetap **wajib** mengirimkan header `Authorization: Bearer <accessToken>` / cookie sesi admin pada setiap request upload agar tidak rusak saat guard diaktifkan.
> - Frontend **wajib** menerapkan validasi sisi klien sementara (hanya terima `image/jpeg`, `image/png`, `image/webp`; maks `5MB`; pastikan `:blogId` hanya alfanumerik/dash/underscore).
> - Rujuk [Audit Baseline 2026-11-24](../99-history/2026-blog-security-and-query-audit-baseline.md) dan [Protecting a Blog Endpoint](../50-guides/protecting-a-blog-endpoint.md) untuk patch backend wajib.

---

## 4. Kalkulasi Wajib `slug` & `readingTime` di Sisi Client

Berdasarkan verifikasi `CreateArticleDto` dan `BlogService.create`:

1. **`slug` Wajib Eksplisit (`@IsString() @IsNotEmpty()`)**:
   - Backend **tidak** otomatis men-generate `slug` dari `title` (fungsi `slugify()` di `blog.service.ts` hanya dipakai untuk tag). Jika `slug` kosong, validasi DTO akan menolak dengan `400 VALIDATION_ERROR`.
   - Sediakan generator slug otomatis di form saat editor mengetik `title` (`title → lowercase → kebab-case ^[a-z0-9-]+$`) dengan opsi sunting manual. Tangani HTTP `409 CONFLICT` (*"Slug artikel sudah digunakan"*) dengan menyorot input slug.
2. **`readingTime` Wajib Dihitung di Client**:
   - Jika field `readingTime` tidak dikirim saat `POST`, backend mengisinya dengan nilai default statis **`1`** menit (`dto.readingTime || 1`), tidak peduli seberapa panjang isi artikel.
   - Hitung estimasi waktu baca di sisi editor secara real-time (kecepatan baca rata-rata 200 kata/menit setelah strip tag HTML):

```typescript
export function calculateReadingTimeMinutes(htmlOrMarkdown: string): number {
  const plainText = htmlOrMarkdown.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  if (!plainText) return 1;
  const wordCount = plainText.split(' ').length;
  return Math.max(1, Math.ceil(wordCount / 200));
}
```

3. **Field SEO (`metaTitle` & `metaDesc`)**:
   - Gunakan nama field **`metaDesc`** (bukan `metaDescription`) pada payload JSON `POST`/`PUT`. Karena `ValidationPipe({ whitelist: true })` aktif secara global di `src/main.ts`, properti `metaDescription` akan dibuang diam-diam oleh backend.

---

## 5. Perilaku Transisi Status & Modal Hapus Permanen

### Peringatan Reset `publishedAt` Saat `ARCHIVED` atau `DRAFT`

Pada `src/modules/blog/service/blog.service.ts` baris 118, logika transisi status bekerja sebagai berikut:

- `DRAFT` / `ARCHIVED` → `PUBLISHED`: `publishedAt` diset ke `new Date()`.
- `PUBLISHED` → `PUBLISHED`: `publishedAt` dipertahankan (`undefined` pada query update).
- `PUBLISHED` → `ARCHIVED` atau `DRAFT`: **`publishedAt` di-reset menjadi `null`**!

Artinya, jika artikel yang sudah tayang diarsipkan lalu dipublikasikan kembali di kemudian hari, tanggal publikasi aslinya akan hilang dan terganti tanggal hari ini (mengubah urutan di feed B2C). Tampilkan dialog konfirmasi peringatan sebelum admin memindahkan artikel `PUBLISHED` ke `ARCHIVED` atau `DRAFT`.

> [!WARNING] Implementation Note
> Saat ini `BlogService.update()` hanya memancarkan event `article.updated` dan **tidak memancarkan `article.published`** ketika status berubah dari `DRAFT` menjadi `PUBLISHED` (event `article.published` hanya dipancarkan pada `BlogService.create()` jika dibuat langsung sebagai `PUBLISHED`).

### Modal Konfirmasi Hapus Permanen (Crimson Rose)

`DELETE /api/v1/admin/blog/articles/:id` menjalankan **Hard Delete permanen** (`prisma.article.delete`), menghapus relasi `article_tags` serta `article_products` secara cascade, dan **tidak** memiliki fitur recycle bin/undo maupun penghapusan otomatis file gambar di MinIO.

Sesuai standar UI/UX 2026:

- Pada tabel daftar artikel, tombol aksi hapus wajib menggunakan `variant="danger-outline"` dengan warna **Crimson Rose** (`#E11D48`).
- Klik tombol tersebut wajib membuka **Conscious Confirmation Modal** yang menampilkan judul artikel, peringatan bahwa aksi bersifat permanen (*tidak dapat dibatalkan*), dan tombol solid Crimson Rose (`#BE123C`) untuk eksekusi final.

---

## 6. Manajemen Kategori, Tag & Product Embeds

### A. Pengelolaan Kategori (`CategoriesController`)

- **Daftar Kategori**: `GET /api/v1/blog/categories` (terurut `name ASC`).
- **Buat / Ubah Kategori**: `POST /api/v1/admin/blog/categories` dan `PUT /api/v1/admin/blog/categories/:id` dengan payload `{ name, slug, description? }`.
- **Tidak Ada Tombol Hapus Kategori**: Backend sengaja **tidak** menyediakan endpoint `DELETE` kategori, dan skema database menetapkan `onDelete: Restrict` pada relasi `Article → BlogCategory` agar artikel tidak pernah kehilangan kategorinya. Jangan sediakan tombol hapus kategori di UI; gunakan fitur ubah nama/deskripsi bila diperlukan.

### B. Auto-Upsert Tag (`tags: string[]`)

- Form artikel cukup mengirim array nama tag berupa string (contoh: `["Smartphone", "Tips Belanja"]`).
- `BlogService.resolveTagIds()` akan otomatis membuat tag baru (upsert berdasarkan `slugify(name)`) jika belum ada di tabel `blog_tags`.
- Pada `PUT /api/v1/admin/blog/articles/:id`, jika properti `tags` dikirimkan, backend akan melakukan **replace total** (`deleteMany` lalu `create`). Kirim seluruh daftar tag aktif saat menyimpan suntingan, atau hilangkan properti `tags` dari payload jika tidak ada perubahan.

### C. Pemilih Produk Tertanam (`productEmbeds: string[]`)

- Gunakan komponen pencari produk yang memanggil `GET /api/v1/products` untuk mendapatkan `productId` valid, lalu kirim array ID unik ke `productEmbeds` (contoh: `["prd_v1_001", "prd_v1_006"]`).
- Hindari mengirim duplikat `productId` dalam satu artikel karena tabel `article_products` memiliki constraint `@@unique([articleId, productId])` yang akan memicu error jika duplikat tidak di-deduplikasi di client.

---

## Tautan Terkait

- Kontrak API Admin Artikel & Kategori: [Admin Articles & Categories API](../30-api-reference/admin-articles-and-categories.md)
- Kontrak API Media Upload: [Blog Media Upload API](../30-api-reference/blog-media-upload.md)
- Siklus Hidup Publikasi Artikel: [Article Publishing Lifecycle](../20-business-flows/article-publishing-lifecycle.md)
- Katalog Permission RBAC: [Permission Catalog](../40-security/permission-catalog.md)
- Keputusan Arsitektur RBAC & Hard Delete: [ADR-0005](../90-decisions/ADR-0005-global-rbac-blog-permissions-and-hard-delete-tradeoffs.md)
