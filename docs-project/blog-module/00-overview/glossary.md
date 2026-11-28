---
title: Glosarium Blog Module, Content-to-Commerce & SEO
module: blog-module
doc_type: reference
status: stable
owner: "@team-blog"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/blog/service/blog.service.ts
  - src/modules/blog/controller/blog.controller.ts
  - src/modules/blog/controller/blog-media.controller.ts
  - src/prisma/blog/schema.prisma
---

# Glosarium Blog Module, Content-to-Commerce & SEO

Kamus ini menjelaskan **25 istilah kunci** pada domain editorial CMS, SEO, media CDN, dan integrasi B2C/B2B `blog-module` dengan bahasa sederhana agar *junior developer* dapat langsung memahami konteks bisnis maupun teknisnya.

---

## 1. Istilah Domain Editorial & Content-to-Commerce

| Istilah | Penjelasan Sederhana | Lokasi di Kode Sumber |
|---|---|---|
| **Content-to-Commerce** | Strategi pemasaran di mana artikel edukasi/panduan belanja terhubung langsung dengan kartu produk yang dapat dibeli, mengubah pembaca organik dari mesin pencari menjadi pembeli. | `src/prisma/blog/schema.prisma` (`Article`, `ArticleProduct`) |
| **Native Product Embedding** | Fitur menyematkan referensi `productId` dari katalog ke dalam tabel `article_products`; frontend B2C & Mobile kemudian mengambil harga, stok, dan rating real-time dari `ProductCatalogModule`. | `src/prisma/blog/schema.prisma` (`ArticleProduct`), `src/modules/blog/service/blog.service.ts` |
| **ArticleStatus Lifecycle** | Siklus status publikasi artikel: `DRAFT` (belum tampil ke publik), `PUBLISHED` (tayang publik dengan `publishedAt`), dan `ARCHIVED` (disembunyikan dari publik). *(Catatan aktual: `BlogService.update()` me-reset `publishedAt = null` saat transisi ke `ARCHIVED`/`DRAFT` dan **tidak** memancarkan `article.published` saat transisi `DRAFT`/`ARCHIVED → PUBLISHED`.)* | `src/prisma/blog/schema.prisma` (`enum ArticleStatus`), `src/modules/blog/service/blog.service.ts` |
| **Deterministic Tie-Breaker Ordering** | Pengurutan publik menggunakan `[publishedAt: 'desc', id: 'desc']` agar urutan artikel tetap stabil dan identik antara Server-Side Rendering (SSR) dan *client hydration* meski beberapa artikel memiliki timestamp `publishedAt` sama persis (seperti hasil seeding). | `src/modules/blog/service/blog.service.ts` (`findAllPublic`, `findFeatured`) |
| **Denormalized Author Snapshot** | Penyimpanan langsung `authorName` bersama `authorId` pada tabel `articles` agar pembacaan publik tidak membutuhkan kueri lintas database ke `larisin_users`. | `src/prisma/blog/schema.prisma` (`Article.authorName`), `blog.controller.ts` |
| **Manual Slug & Reading Time** | Di kode aktual, `slug` wajib diisi secara eksplisit oleh Admin CMS (tidak dibuat otomatis dari judul) dan `readingTime` (dalam menit) bernilai default `1` jika tidak dihitung & dikirim oleh frontend. | `src/modules/blog/dto/create-article.dto.ts`, `blog.service.ts` |
| **Tag Auto-Upsert (`resolveTagIds`)** | Mekanisme membuat atau menemukan tag secara otomatis dari array nama string (`tags: string[]`) melalui `slugify` saat menyimpan artikel, tanpa memerlukan halaman CRUD tag terpisah. | `src/modules/blog/service/blog.service.ts` (`resolveTagIds`) |
| **Category `onDelete: Restrict`** | Aturan integritas relasi di PostgreSQL yang melarang penghapusan `BlogCategory` apabila masih ada artikel yang merujuk kategori tersebut, mencegah artikel yatim (*orphan articles*). | `src/prisma/blog/schema.prisma` (`Article.category`) |
| **Hard Delete Cascade** | `DELETE /api/v1/admin/blog/articles/:id` menghapus baris `Article` secara permanen (tanpa `deletedAt`) dan secara otomatis menghapus relasi `ArticleTag` & `ArticleProduct` lewat `onDelete: Cascade`. | `src/modules/blog/service/blog.service.ts` (`delete`) |
| **Orphan Domain Events** | 5 event `EventEmitter2` (`article.viewed`, `article.created`, `article.published` *(hanya di `create()`, belum di `update()`)*, `article.updated`, `article.deleted`) yang sudah dipancarkan oleh `BlogService` namun seluruhnya berstatus `[Orphan — Belum Ada Listener]` (0 `@OnEvent` listener aktif di modul lain). | `src/modules/blog/service/blog.service.ts` |

---

## 2. Istilah Media, Keamanan & RBAC

| Istilah | Penjelasan Sederhana | Lokasi di Kode Sumber |
|---|---|---|
| **Decoupled Media Upload** | Pemisahan unggah berkas gambar (`POST /blogs/:blogId/media/cover`, `/inline`, `POST /admin/blog/upload`) dari payload JSON pembuatan artikel agar unggahan gambar besar berjalan paralel di latar belakang. | `src/modules/blog/controller/blog-media.controller.ts` |
| **File Gateway WebP Pipeline** | Layanan penyimpanan media eksternal (`FILE_GATEWAY_BASE_URL`, `:8001`) yang menerima token `BLOG_FILE_GATEWAY_TOKEN` dan mengoptimasi gambar menjadi WebP (maks. 1920×1080, kualitas 80). | `src/modules/blog/blog.module.ts`, `src/core/infrastructure/file-gateway/file-gateway.adapter.ts` |
| **HS256 Local JWT Verification** | Mekanisme `JwtAuthGuard` di monolith yang memverifikasi token Bearer / cookie secara lokal memakai `JWT_SECRET` + cek `typ`/`aud` tanpa memanggil layanan eksternal. | `src/modules/auth/jwt-auth.guard.ts` |
| **Global RBAC OR Semantics** | Pola `@RequirePermissions({ action: 'blog:create' }, { action: 'blog:manage' })` pada `PermissionsGuard` di mana memiliki **salah satu** izin (atau peran `SUPER_ADMIN`) sudah cukup untuk mengizinkan akses. | `src/core/guards/permissions.guard.ts`, `blog.controller.ts` |
| **Stored XSS (Rich-Text Risk)** | Risiko keamanan di mana skrip berbahaya yang tersimpan di dalam kolom HTML/MDX `articles.content` atau `javascript:` pada `thumbnailUrl` tereksekusi di browser pembaca bila tidak disanitasi. | `src/modules/blog/service/blog.service.ts` (lihat [Security Controls](../40-security/security-controls.md)) |

---

## 3. Istilah Frontend B2C, SEO & Ketahanan (*Resilience*)

| Istilah | Penjelasan Sederhana | Referensi Integrasi |
|---|---|---|
| **Next.js Multi-Zones (`/blog`)** | Konfigurasi rewrite pada `apps/storefront` (:3000) yang meneruskan rute `/blog` dan `/blog/:path*` secara mulus ke aplikasi terpisah `apps/blog` (:3001) di bawah satu domain utama. | [B2C Blog & Storefront UX](../60-frontend-integration/b2c-blog-and-storefront-ux.md) |
| **Server-First ISR (`revalidate = 60`)** | Strategi Next.js App Router mengambil artikel unggulan langsung di Server Component dengan regenerasi inkremental tiap 60 detik dan menyuntikkannya sebagai `initialArticles` tanpa `useQuery` redundan (0 ms skeleton, zero CLS). | [B2C Blog & Storefront UX](../60-frontend-integration/b2c-blog-and-storefront-ux.md) |
| **4-Scenario Graceful Degradation** | Protokol ketahanan B2C dengan batas waktu 5.000 ms (`AbortSignal`) yang menangani 4 keadaan secara anggun: backend offline (`FALLBACK_ARTICLES`), DB kosong (4 artikel kurasi), pencarian 0 hasil sah, dan halaman `not-found.tsx` bebas jargon teknis. | [B2C Blog & Storefront UX](../60-frontend-integration/b2c-blog-and-storefront-ux.md) |
| **Dual-Format OpenGraph Image** | Pemisahan format gambar: UI browser merender `.webp` ringan dari CDN, sedangkan `<meta property="og:image">` diarahkan lewat BFF `/api/og-image` ke **Progressive JPEG `1200×630` (< 300 KB)** agar pratinjau WhatsApp, X, dan Telegram selalu muncul sempurna. | [SEO, OG & Social Sharing](../60-frontend-integration/seo-og-and-social-sharing.md) |
| **Canonical Dynamic Origin** | Resolusi asal URL produksi berurutan (`SITE_URL` → `STOREFRONT_URL` → `NEXT_PUBLIC_SITE_URL` → `x-forwarded-host`) agar tag canonical, `og:url`, `robots.ts`, dan `sitemap.ts` tidak pernah membocorkan `localhost:3001`. | [SEO, OG & Social Sharing](../60-frontend-integration/seo-og-and-social-sharing.md) |
| **Polymorphic Social Share** | Komponen berbagi adaptif yang memanggil `navigator.share` native pada perangkat seluler atau membuka Dialog/Bottom Sheet via `createPortal` dengan penandaan parameter UTM standar (`utm_campaign=blog_share`). | [SEO, OG & Social Sharing](../60-frontend-integration/seo-og-and-social-sharing.md) |
| **Offline-First QR Code Card** | Kartu kode QR yang dirender 100% lokal di browser (`qrcode.react`) lengkap dengan tombol ekspor PNG ber-branding Larisin via `<canvas>` untuk dibagikan ke WA Status / IG Story tanpa panggilan server tambahan. | [SEO, OG & Social Sharing](../60-frontend-integration/seo-og-and-social-sharing.md) |
| **`SafeImage` DOM3 Hydration Guard** | Pola komponen gambar yang memeriksa `node.complete && node.naturalWidth` pada callback ref untuk mencegah *race condition* hidrasi React dan melarang timer fallback destruktif (`timeout = 0`). | [B2C Blog & Storefront UX](../60-frontend-integration/b2c-blog-and-storefront-ux.md) |
| **Shopee Orange vs Crimson Rose** | Konvensi sistem desain UI: warna utama merek memakai Shopee Orange (`#EE4D2D`), sedangkan aksi destruktif seperti hapus artikel permanen memakai Crimson Rose (`#E11D48` / `#BE123C`) dengan tombol solid hanya di dalam modal konfirmasi sadar. | [B2B Admin CMS Editor](../60-frontend-integration/b2b-admin-cms-editor.md) |
| **EmbeddedProductCard (Mobile RN)** | Kartu produk interaktif di aplikasi React Native (`mobile-larisin-code`) yang merender setiap item `productEmbeds[]` dengan harga jual, harga coret, rating, dan tombol *"Beli Sekarang"* menuju PDP. | [Mobile Blog Integration](../60-frontend-integration/mobile-blog-integration.md) |
