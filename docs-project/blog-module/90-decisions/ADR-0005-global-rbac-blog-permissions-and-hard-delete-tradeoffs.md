---
title: "ADR-0005: Global RBAC blog:* Permissions & Trade-Off Hard Delete Artikel"
module: blog-module
doc_type: adr
status: accepted
owner: "@team-blog"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/blog/controller/blog.controller.ts
  - src/modules/blog/controller/categories.controller.ts
  - src/modules/blog/service/blog.service.ts
  - src/core/guards/permissions.guard.ts
  - src/prisma/blog/schema.prisma
  - scripts/seed/seed-user.ts
---

# ADR-0005: Global RBAC `blog:*` Permissions & Trade-Off Hard Delete Artikel

## Context and Problem Statement

`blog-module` merupakan kanal editorial resmi platform Larisin (ulasan gawai, panduan belanja aman, kisah UMKM) yang berdampak langsung pada reputasi merek dan SEO domain utama. Di sisi lain, Larisin juga memiliki ratusan tenant penjual (`remote-vendor`) dengan skema permission multi-tenant (`tenant_permissions`).

Tim arsitektur perlu menentukan:

1. Bagaimana batas otorisasi pengelolaan blog antara staf platform (`remote-admin`) dan penjual (`remote-vendor`).
2. Bagaimana strategi penghapusan artikel (`DELETE /api/v1/admin/blog/articles/:id`) dan perlindungan integritas referensial kategori (`BlogCategory`) di PostgreSQL `larisin_blogs`.

---

## Decision Drivers

- **Integritas Brand & SEO Domain Utama**: Konten editorial di `/blog` harus dikendalikan penuh oleh tim editorial platform, bukan dipublikasikan secara bebas oleh akun penjual.
- **Granularitas Hak Akses Tim Editorial**: Mendukung pemisahan peran antara pembaca daftar artikel, penulis, editor, dan pengelola penuh blog tanpa memerlukan role `SUPER_ADMIN`.
- **Integritas Taksonomi**: Kategori yang sedang dipakai artikel tidak boleh terhapus dan meninggalkan artikel tanpa kategori (*orphaned category*).
- **Kesederhanaan Skema & Manajemen Slug**: Mengizinkan slug artikel yang dihapus untuk digunakan kembali secara langsung tanpa modifikasi constraint unique.

---

## Considered Options

- **Opsi 1**: Gunakan 5 permission global (`blog:read_all`, `blog:create`, `blog:update`, `blog:delete`, `blog:manage`) khusus portal `remote-admin`, larang penghapusan kategori (`onDelete: Restrict`, tanpa endpoint `DELETE` kategori), dan gunakan **Hard Delete** permanen pada artikel (dengan proteksi modal konfirmasi Crimson Rose di UI).
- **Opsi 2**: Izinkan multi-tenant vendor blog (`isTenantSpecific: true`) dan terapkan Soft Delete (`deletedAt`) pada artikel serta kategori.
- **Opsi 3**: Gunakan satu permission tunggal tanpa granularitas dan terapkan Hard Delete dengan `onDelete: Cascade` pada kategori.

---

## Decision Outcome

Opsi terpilih: **Opsi 1**, karena menjaga keamanan konten editorial platform, memberikan kontrol akses granular bagi tim internal, dan melindungi seluruh artikel dari penghapusan kategori tidak sengaja.

- `scripts/seed/seed-user.ts` mendefinisikan 5 permission global: `blog:read_all`, `blog:create`, `blog:update`, `blog:delete`, dan `blog:manage`.
- `BlogController` dan `CategoriesController` menerapkan `@UseGuards(JwtAuthGuard, PermissionsGuard)` dengan `@RequirePermissions(...)` tanpa `isTenantSpecific` (sehingga hanya dikonsumsi `remote-admin` dan tidak muncul di `remote-vendor`).
- Relasi `Article.category` di `src/prisma/blog/schema.prisma` menggunakan `onDelete: Restrict` dan `CategoriesController` sengaja tidak mengekspos rute `DELETE`.
- `BlogService.delete(id)` mengeksekusi `prisma.article.delete({ where: { id } })` yang turut melakukan `Cascade` pada `article_tags` dan `article_products`.

### Positive Consequences

- Pemisahan peran editorial jelas: staf junior dapat diberi `blog:read_all` + `blog:create` tanpa hak menghapus artikel (`blog:delete`), sementara lead editor cukup diberi `blog:manage`.
- Risiko hilangnya puluhan artikel akibat penghapusan satu kategori secara tidak sengaja sepenuhnya tereliminasi (`onDelete: Restrict` + tidak ada rute `DELETE` kategori).
- Hard delete menjaga ukuran tabel `articles` tetap ramping dan langsung membebaskan constraint `@unique` pada `slug` bila editor ingin membuat ulang artikel dengan slug yang sama.

### Negative Consequences

- **Tidak Ada Recycle Bin / Audit Trail DB Pasca-Hapus**: Setelah `DELETE /api/v1/admin/blog/articles/:id` dieksekusi, data naskah dan `viewCount` hilang permanen dari PostgreSQL dan tidak dapat dipulihkan (*undo*). Mitigasi UX wajib: gunakan status `ARCHIVED` untuk menonaktifkan artikel sementara, dan terapkan *Conscious Confirmation Modal* Crimson Rose (`#E11D48` / `#BE123C`) untuk hapus permanen.
- **Reset `publishedAt` saat `ARCHIVED`**: Pada `BlogService.update()`, memindahkan artikel `PUBLISHED` ke `ARCHIVED` mereset `publishedAt` menjadi `null`. Jika suatu hari dipublikasikan ulang, tanggal terbit historis hilang.
- **Orphan Media di MinIO**: Hard delete artikel tidak otomatis memanggil `FileGatewayAdapter.deleteFile()` untuk `thumbnailUrl` maupun gambar inline.
- **Fallback `tenantPermissions` di `PermissionsGuard`**: Baris 108 `src/core/guards/permissions.guard.ts` mengecek `Object.values(tenantPermissions)` sebagai fallback jika `isTenantSpecific` tidak diset; meskipun permission `blog:*` tidak pernah di-seed ke role vendor, disiplin ketat pada manajemen role wajib dijaga agar permission `blog:*` tidak pernah diberikan ke role tenant.
- **Revisit Trigger**: Tinjau ulang keputusan ini menuju **Soft Delete (`deletedAt` + partial unique index `slug WHERE deleted_at IS NULL`)** dan tabel audit log editorial apabila tim redaksi tumbuh `> 10` kontributor aktif atau apabila kebijakan kepatuhan perusahaan mewajibkan retensi riwayat suntingan/penghapusan konten.

---

## Pros and Cons of the Options

### Opsi 1: Global RBAC `blog:*` + Restrict Kategori + Hard Delete Artikel

- **Good**, karena granularitas akses rapi, kategori terlindungi dari penghapusan masal, dan skema `slug @unique` sederhana.
- **Bad**, karena penghapusan artikel tidak bisa di-undo, meninggalkan file yatim di MinIO, dan `ARCHIVED` saat ini mereset `publishedAt`.

### Opsi 2: Multi-Tenant Vendor Blog + Soft Delete Penuh

- **Good**, karena mendukung pemulihan artikel terhapus dan memungkinkan penjual menulis artikel sendiri.
- **Bad**, karena membuka risiko spam SEO/konten tidak termoderasi di domain utama Larisin serta menambah kompleksitas query (`deletedAt: null` di seluruh query + partial unique index slug).

### Opsi 3: Single Permission + Cascade Delete Kategori

- **Good**, karena konfigurasi RBAC sangat ringkas.
- **Bad**, karena melanggar *principle of least privilege* dan menghapus satu kategori dapat menghancurkan ratusan artikel sekaligus secara permanen.
