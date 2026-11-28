---
title: "ADR-0003: Decoupled Blog Media Upload & Dual-Format OpenGraph Image"
module: blog-module
doc_type: adr
status: accepted
owner: "@team-blog"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/blog/controller/blog-media.controller.ts
  - src/modules/blog/blog.module.ts
  - src/core/infrastructure/file-gateway/file-uploader.service.ts
  - src/core/infrastructure/file-gateway/file-gateway.module.ts
  - src/core/infrastructure/file-gateway/file-gateway.adapter.ts
---

# ADR-0003: Decoupled Blog Media Upload & Dual-Format OpenGraph Image

## Context and Problem Statement

Pada desain lama, upload gambar sampul blog dicampur di dalam controller artikel menggunakan `FileInterceptor` berbasis Multer/Express. Saat berpindah ke **NestJS 12 + Fastify** dengan `@fastify/multipart` dan editor teks kaya (TipTap / CKEditor / TinyMCE / Quill), mencampur payload biner dengan JSON DTO artikel menyebabkan bentrok validasi `class-validator`, memblokir proses penulisan naskah saat gambar diunggah, serta tidak mendukung gambar *inline* di tengah paragraf.

Di sisi konsumsi publik, File Gateway MinIO otomatis mengonversi gambar yang diunggah menjadi format **`.webp`** untuk performa web modern. Namun, pratinjau tautan OpenGraph (`og:image`) di WhatsApp Web/Desktop, Telegram Desktop, LinkedIn, dan Meta sering gagal tampil jika diberikan URL `.webp`, `image/avif`, atau gambar beresolusi besar `> 300 KB`.

---

## Decision Drivers

- **Parallel Background Upload untuk Editor CMS**: Penulis harus bisa mengunggah gambar sampul (`cover`) dan gambar dalam naskah (`inline`) secara paralel sambil mengetik, tanpa mengunci endpoint JSON `POST/PUT /api/v1/admin/blog/articles`.
- **Kompatibilitas Fastify Multipart & DTO JSON**: Menjaga `BlogController` murni menerima `application/json` yang tervalidasi penuh oleh `ValidationPipe`.
- **Performa LCP Web & Kompatibilitas Social Crawler 100%**: UI browser tetap memuat `.webp` ringan, sementara crawler media sosial selalu menerima `image/jpeg` `1200×630` di bawah `300 KB`.
- **Isolasi Kredensial Storage**: Setiap modul menggunakan token File Gateway tersendiri (`BLOG_FILE_GATEWAY_TOKEN` menuju `FILE_GATEWAY_BASE_URL`).

---

## Considered Options

- **Opsi 1**: Pisahkan upload biner ke `BlogMediaController` (`/blogs/:blogId/media/cover`, `/inline`, `/admin/blog/upload`) yang me-relay ke File Gateway MinIO (`.webp`), dan gunakan **Dual-Format OpenGraph Image** melalui Storefront BFF `/api/og-image` (Progressive JPEG `1200×630 < 300 KB` + SSRF allowlist + fallback `/blog/og-image.jpg`).
- **Opsi 2**: Simpan dua salinan file permanen (`.webp` dan `.jpg`) di MinIO setiap kali admin mengunggah gambar lewat File Gateway.
- **Opsi 3**: Tetap gunakan `multipart/form-data` tergabung pada `POST /api/v1/admin/blog/articles` dan sajikan `.webp` langsung sebagai `og:image`.

---

## Decision Outcome

Opsi terpilih: **Opsi 1**, karena memberikan pengalaman editor CMS modern (*decoupled parallel upload*), menghemat ruang objek storage MinIO tanpa duplikasi file, dan menjamin kartu pratinjau OpenGraph tampil konsisten di seluruh aplikasi chat/sosial media desktop maupun mobile.

- `BlogModule` mendaftarkan `FileGatewayModule.register('BLOG_FILE_GATEWAY_TOKEN')` dan menugaskan `BlogMediaController` + `FileUploaderService` untuk seluruh operasi upload biner.
- Halaman B2C merender `.webp` melalui `SafeImage` untuk LCP cepat, sedangkan metadata `og:image` & `twitter:image` melewati `resolvePublicOgImageDescriptor()` → BFF `/api/og-image?src=...&variant=article` yang di-cache di Cloudflare Edge.

### Positive Consequences

- `BlogController` 100% murni JSON sehingga `ValidationPipe({ whitelist: true, transform: true })` bekerja tanpa konflik multipart.
- Editor WYSIWYG (TipTap / CKEditor / TinyMCE / Quill) dapat mengunggah gambar inline berkali-kali secara asinkron tanpa menunggu form artikel disimpan.
- Pratinjau tautan artikel di WhatsApp, Telegram, LinkedIn, Facebook, dan X selalu dirender sebagai Progressive JPEG `1200×630` yang stabil, dengan fallback aman `/blog/og-image.jpg` dan larangan mutlak `data:image/svg+xml`.

### Negative Consequences

- **Risiko Orphan Files di MinIO**: Karena upload terjadi sebelum artikel disimpan (serta saat artikel di-update/hard-delete), gambar yang tidak jadi dipakai tetap tersimpan di MinIO sampai ada proses *garbage collection* berkala.
- **Celah Keamanan P0 pada Implementasi `BlogMediaController` Saat Ini**: Saat migrasi pemisahan controller, `BlogMediaController` dibuat tanpa `@UseGuards(JwtAuthGuard, PermissionsGuard)`, masih memakai `uploadImageFromRequest()` (bukan `uploadWithPolicy()` dengan magic-bytes & limit 5MB), tanpa `MediaUploadRateLimiter`, dan tanpa sanitasi `:blogId` terhadap *path traversal*. **Tindakan wajib**: migrasi seluruh handler `BlogMediaController` ke `uploadWithPolicy()` + guard admin + sanitasi `blogId` (lihat [Audit Baseline 2026-11-24](../99-history/2026-blog-security-and-query-audit-baseline.md) dan [Protecting a Blog Endpoint](../50-guides/protecting-a-blog-endpoint.md)).
- **Beban CPU Transcoding di BFF**: Endpoint `/api/og-image` memakai `sharp` di layer Next.js Storefront; wajib dilindungi SSRF allowlist dan `Cache-Control` panjang di Cloudflare Edge agar tidak menjadi vektor DoS.
- **Revisit Trigger**: Tinjau ulang arsitektur ini jika File Gateway MinIO di masa depan menyediakan transformasi on-the-fly berformat JPEG (`?format=jpeg&w=1200&h=630`) yang dapat menggantikan BFF `/api/og-image`, atau jika volume orphan files melebihi ambang biaya storage sehingga memerlukan cron pembersih objek.

---

## Pros and Cons of the Options

### Opsi 1: Decoupled `BlogMediaController` + BFF Dual-Format `/api/og-image`

- **Good**, karena mendukung parallel upload WYSIWYG, zero duplikasi objek di MinIO, UI cepat dengan `.webp`, dan social preview 100% kompatibel via JPEG.
- **Bad**, karena menghasilkan potensi orphan objects dan memerlukan penjagaan SSRF + edge caching pada endpoint BFF `/api/og-image`.

### Opsi 2: Simpan Ganda `.webp` + `.jpg` Saat Upload

- **Good**, karena tidak membutuhkan endpoint transcoding `/api/og-image` di frontend BFF.
- **Bad**, karena menggandakan jumlah objek & biaya penyimpanan MinIO, memerlukan perubahan kontrak File Gateway untuk semua gambar lama (termasuk URL eksternal seperti Unsplash pada seed), dan tidak fleksibel jika dimensi rasio OG berubah.

### Opsi 3: Multipart Gabungan + `.webp` untuk OpenGraph

- **Good**, karena lebih sedikit endpoint backend.
- **Bad**, karena tidak mendukung upload gambar inline pada editor WYSIWYG, rawan konflik validasi Fastify multipart, dan merusak pratinjau link di WhatsApp Desktop/LinkedIn.
