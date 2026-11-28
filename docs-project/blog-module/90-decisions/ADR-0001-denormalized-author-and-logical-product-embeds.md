---
title: "ADR-0001: Denormalisasi Author & Logical Reference productEmbeds"
module: blog-module
doc_type: adr
status: accepted
owner: "@team-blog"
last_reviewed: 2026-11-24
source_of_truth:
  - src/prisma/blog/schema.prisma
  - src/modules/blog/controller/blog.controller.ts
  - src/modules/blog/service/blog.service.ts
  - src/modules/auth/session/auth-claims.service.ts
---

# ADR-0001: Denormalisasi Author & Logical Reference `productEmbeds`

## Context and Problem Statement

Dalam arsitektur Modular Monolith Larisin, setiap modul domain memiliki database PostgreSQL terisolasi (`database-per-module`). `blog-module` menggunakan database `larisin_blogs`, sedangkan data pengguna berada di `larisin_users` dan katalog produk berada di `larisin_products`.

Setiap artikel blog perlu menampilkan nama penulis (*author*) serta menyematkan tautan produk rekomendasi (*Native Product Embedding*) untuk mendukung *Content-Commerce Conversion Loop*. Karena tidak dimungkinkan membuat *foreign key* lintas database secara langsung, tim harus menentukan bagaimana `blog-module` mereferensikan identitas penulis dan data produk tanpa merusak isolasi modul atau mengorbankan latensi pembacaan (*read-heavy*).

---

## Decision Drivers

- **Isolasi Database-per-Module**: `blog-module` tidak boleh melakukan query SQL langsung ke `larisin_users` atau `larisin_products`, dan tetap independen secara skema Prisma.
- **Latensi Rendah untuk Beban Read-Heavy**: Halaman blog publik (B2C Web & Mobile) didominasi operasi baca; setiap `GET /api/v1/blog/articles` tidak boleh memicu N+1 query lintas modul.
- **Kesegaran Harga & Stok Produk**: Kartu produk di dalam artikel harus selalu menampilkan harga, diskon, dan stok aktual real-time dari `Product Catalog Module`.
- **Kesederhanaan Eksekusi di Monolith**: Menghindari sinkronisasi replikasi tabel katalog produk penuh ke database blog.

---

## Considered Options

- **Opsi 1**: Denormalisasi `authorId` + `authorName` di tabel `articles`, dan simpan hanya `productId` logis di tabel `article_products` (resolusi detail produk dilakukan paralel di sisi frontend B2C/Mobile).
- **Opsi 2**: Lakukan pemanggilan kontrak internal sinkron (`UserContract` & `ProductContract`) setiap kali endpoint `GET /api/v1/blog/articles` dipanggil.
- **Opsi 3**: Replikasi penuh metadata penulis dan snapshot produk (nama, harga, stok, gambar) ke database `larisin_blogs` menggunakan event sinkronisasi asinkron.

---

## Decision Outcome

Opsi terpilih: **Opsi 1**, karena memberikan keseimbangan terbaik antara isolasi database, latensi baca optimal pada `larisin_blogs`, dan keakuratan harga/stok real-time tanpa menambah kompleksitas replikasi data katalog.

- Pada `src/prisma/blog/schema.prisma`, model `Article` menyimpan `authorId` dan `authorName` sebagai kolom string biasa, sedangkan model `ArticleProduct` hanya menyimpan pasangan unik `(articleId, productId)` dengan `onDelete: Cascade`.
- Detail harga, rating, dan stok untuk setiap `productId` dalam `article.productEmbeds[]` di-fetch secara paralel oleh klien B2C/Mobile ke `GET /api/v1/products/:id`.

### Positive Consequences

- Query daftar dan detail artikel di `BlogService` berjalan dalam satu koneksi database lokal (`larisin_blogs`) tanpa ketergantungan runtime pada `UserModule` maupun `ProductCatalogModule`.
- Perubahan harga flash sale, diskon, atau status stok habis pada katalog produk langsung tercermin secara real-time di seluruh artikel lama tanpa perlu menyunting ulang artikel.
- Jika `ProductCatalogModule` mengalami gangguan sementara, naskah artikel tetap dapat dibaca normal dengan degradasi elegan pada kartu produk tertanam.

### Negative Consequences

- **Risiko Stale `authorName`**: Jika admin mengganti nama profil di `larisin_users`, artikel lama tetap menyimpan `authorName` saat artikel dibuat.
- **Bug Aktual Kebocoran Email PII (P1)**: Karena `BlogController.create()` membaca `req.user.name || req.user.username || req.user.email` sementara `SessionClaims` JWT di `src/modules/auth/session/auth-claims.service.ts` tidak membawa field `name`/`username`, kolom `authorName` pada artikel baru jatuh ke `req.user.email`. **Mitigasi wajib**: tambahkan `displayName` ke `SessionClaims` atau lookup `UserContract` sekali saat `POST /api/v1/admin/blog/articles`, serta lakukan masking email di frontend B2C/Mobile (lihat [Audit Baseline 2026-11-24](../99-history/2026-blog-security-and-query-audit-baseline.md)).
- **Tidak Ada Validasi Keberadaan `productId` Saat Simpan**: `BlogService.create()` dan `update()` belum memverifikasi apakah `productId` valid di `ProductCatalogModule`; admin dapat menyimpan ID produk yang salah ketik jika tidak memilih lewat komponen picker UI.
- **Revisit Trigger**: Tinjau ulang keputusan ini jika diperlukan tampilan *avatar/bio* penulis dinamis pada setiap artikel, atau jika B2C membutuhkan agregasi BFF server-side tunggal untuk memangkas jumlah round-trip HTTP kartu produk di jaringan seluler lambat.

---

## Pros and Cons of the Options

### Opsi 1: Denormalisasi `authorName` + Logical `productId`

- **Good**, karena zero cross-module DB coupling, latensi baca sangat rendah, dan harga/stok produk selalu real-time.
- **Bad**, karena `authorName` bisa stale (atau salah terisi jika sumber JWT tidak memuat nama) dan frontend harus melakukan fetch tambahan untuk detail produk.

### Opsi 2: Sinkronisasi Lookup Internal Setiap Read

- **Good**, karena nama penulis dan data produk selalu mutakhir pada setiap respons API blog.
- **Bad**, karena menggandakan jumlah query lintas database/pool pada trafik baca tinggi dan menciptakan kegagalan berantai (*cascading failure*) bila katalog produk lambat.

### Opsi 3: Replikasi Penuh Snapshot Produk via Event

- **Good**, karena satu endpoint artikel langsung mengembalikan seluruh detail produk tanpa call tambahan dari klien.
- **Bad**, karena memerlukan listener sinkronisasi untuk setiap perubahan harga, stok, dan status produk, rentan terhadap eventual consistency (harga basi saat flash sale), dan membesarkan footprint tabel `larisin_blogs`.
