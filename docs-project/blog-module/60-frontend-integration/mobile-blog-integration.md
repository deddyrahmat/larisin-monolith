---
title: "Integrasi Mobile Blog React Native (mobile-larisin-code)"
module: blog-module
doc_type: how-to
status: stable
owner: "@team-blog"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/blog/controller/blog.controller.ts
  - src/modules/blog/controller/categories.controller.ts
  - src/modules/blog/service/blog.service.ts
  - src/core/interceptors/ResponseInterceptor.ts
---

# Integrasi Mobile Blog React Native (`mobile-larisin-code`)

Panduan ini mendokumentasikan arsitektur integrasi `blog-module` pada aplikasi mobile B2C Larisin (`mobile-larisin-code` berbasis React Native / Expo Router), mencakup widget editorial di beranda, layar eksplorasi artikel, pembaca naskah ter-sanitasi, telemetri tayangan non-blocking, serta *Native Embedded Product Card* yang langsung mengarahkan pembeli ke Product Detail Page (PDP).

---

## 1. Alur Navigasi & Pemetaan Layar Mobile

Integrasi blog di aplikasi mobile dirancang sebagai jalur konversi mulus (*deep-linked content-to-commerce*) yang menjaga pengguna tetap berada di dalam ekosistem aplikasi:

```mermaid
flowchart TD
    Home["Beranda Aplikasi (HomeBlogSection.tsx)"] -->|"GET /api/v1/blog/articles/featured?limit=4"| FeaturedAPI["Monolith Blog API"]
    Home -->|"Ketuk Lihat Semua"| Explore["Hub Eksplorasi (app/blog/index.tsx)"]
    Home -->|"Ketuk Kartu Artikel"| Reader["Pembaca Artikel (app/blog/[slug].tsx)"]
    Explore -->|"GET /api/v1/blog/categories"| CatAPI["Daftar Kategori"]
    Explore -->|"GET /api/v1/blog/articles?page=&category=&search="| FeedAPI["Feed Artikel Terpublikasi"]
    Explore -->|"Ketuk Artikel"| Reader
    Reader -->|"GET /api/v1/blog/articles/:slug"| DetailAPI["Detail Artikel"]
    Reader -->|"PATCH /api/v1/blog/articles/:slug/views (Non-Blocking)"| ViewAPI["Telemetry View Count"]
    Reader -->|"GET /api/v1/blog/articles/:slug/related"| RelatedAPI["Artikel Terkait"]
    Reader -->|"useProduct(productId) per productEmbeds"| PDP["Product Detail Page (PDP)"]
```

---

## 2. Seksi Editorial di Beranda (`HomeBlogSection.tsx`)

Komponen `HomeBlogSection.tsx` menampilkan kurasi artikel unggulan di halaman beranda aplikasi untuk mendorong penemuan konten dan produk:

1. **Endpoint**: Memanggil `GET /api/v1/blog/articles/featured?limit=4`.
2. **Ekstraksi Envelope**: Baca daftar artikel dari `response.data` (envelope standar `ResponseInterceptor`).
3. **Elemen Visual Kartu**:
   - Thumbnail sampul artikel (`thumbnailUrl`) dengan fallback lokal jika jaringan lambat/offline.
   - Lencana estimasi durasi baca dari `article.readingTime` (contoh: `"5 mnt baca"`).
   - Lencana jumlah rekomendasi produk dari `article.productEmbeds.length` (misalnya `"2 Produk"` jika `productEmbeds.length > 0`) sebagai sinyal visual *shoppable article*.
   - Tombol **"Lihat Semua"** yang menavigasi pengguna ke rute `/blog`.
4. **Ketahanan Beranda**: Jika panggilan `featured` gagal atau timeout, sembunyikan seksi secara anggun (*graceful hide*) atau tampilkan cache terakhir dari React Query tanpa memblokir render katalog produk utama di beranda.

---

## 3. Hub Eksplorasi Blog (`app/blog/index.tsx`)

Layar `/blog` berfungsi sebagai pusat penjelajahan seluruh artikel editorial Larisin:

### A. Sanitasi Input Pencarian

Sebelum parameter `search` dikirim ke `GET /api/v1/blog/articles`, input pengguna disanitasi untuk menghapus karakter berbahaya (`<`, `>`, `'`, `"`, `;`, `\`) serta di-debounce (`300–400ms`) agar tidak memboroskan kuota `ApiRateLimitGuard` (`public_read` 240 req/menit/IP):

```typescript
export function sanitizeBlogSearchInput(raw: string): string {
  return raw.replace(/[<>"';\\]/g, '').trim();
}
```

### B. Pills Kategori Interaktif & Hero Featured Card

- **Pills Kategori**: Mengambil daftar kategori dari `GET /api/v1/blog/categories` (terurut alfabet `name ASC`) ditambah opsi default *"Semua"*.
- **Hero Featured Card**: Menampilkan artikel unggulan teratas (`isFeatured: true`) dengan overlay gradien, badge kategori, judul, dan estimasi `readingTime`.
- **Paginasi Infinite Scroll**: Gunakan `meta.page < meta.totalPages` untuk memuat halaman berikutnya (`page + 1`) karena monolith tidak mengirimkan properti `hasNext`.

> [!WARNING] Implementation Note
> Karena bug P1 pada `BlogService.findAllPublic` menggabungkan filter `category` dan `search` dengan operator `OR` (bukan `AND`), layar `app/blog/index.tsx` sebaiknya mereset pill kategori ke *"Semua"* ketika pengguna mengetik pencarian teks (atau sebaliknya) hingga bug backend tersebut diperbaiki. Lihat [Audit Baseline 2026-11-24](../99-history/2026-blog-security-and-query-audit-baseline.md).

---

## 4. Pembaca Naskah & Native Commerce (`app/blog/[slug].tsx`)

Layar detail artikel memadukan kenyamanan membaca mobile dengan konversi belanja langsung:

### A. Non-Blocking View Telemetry

Segera setelah detail artikel berhasil dimuat via `GET /api/v1/blog/articles/:slug`, kirim sinyal tayangan secara *fire-and-forget* tanpa menghalangi render UI:

```typescript
useEffect(() => {
  if (!article?.slug) return;
  apiClient.patch(`/api/v1/blog/articles/${encodeURIComponent(article.slug)}/views`).catch(() => {
    // Non-blocking: kegagalan jaringan atau HTTP 429 tidak boleh mengganggu pembaca
  });
}, [article?.slug]);
```

### B. Client-Side Rich-Text Sanitization

Karena backend saat ini belum melakukan sanitasi HTML server-side pada `article.content`, layar pembaca mobile **wajib** membersihkan tag berbahaya (`<script>...</script>`, `<iframe>...</iframe>`, `<style>...</style>`, serta atribut event inline `on*=`) sebelum melakukan parsing dan rendering blok paragraf, heading, kutipan, dan gambar pada React Native:

```typescript
export function stripUnsafeRichText(rawContent: string): string {
  return rawContent
    .replace(/<(script|iframe|style|object|embed)[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<(script|iframe|style|object|embed)[^>]*\/?>/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/javascript:/gi, '');
}
```

### C. Native Embedded Product Card (`EmbeddedProductCard`)

Untuk setiap `productId` dalam `article.productEmbeds`:

1. Komponen `EmbeddedProductCard` memanggil hook `useProduct(productId)` menuju `Product Catalog Module` (`GET /api/v1/products/:id`).
2. Menampilkan foto produk, rating ulasan, harga jual aktual, serta harga coret asli (*strikethrough price*) secara real-time.
3. Jika produk tertentu sudah dihapus atau nonaktif (`404`), komponen `EmbeddedProductCard` mengembalikan `null` secara diam-diam agar naskah artikel tetap rapi.
4. Tombol **"Beli Sekarang"** (Shopee Orange `#EE4D2D`) menavigasi langsung ke layar **Product Detail Page (PDP)** aplikasi mobile tanpa keluar ke browser eksternal.

### D. Artikel Terkait & Masking Nama Penulis

- **Artikel Terkait**: Memanggil `GET /api/v1/blog/articles/:slug/related?limit=3` di bagian bawah naskah untuk menjaga retensi baca.
- **Perlindungan PII `authorName`**: Sama seperti web B2C, lakukan pengecekan jika `article.authorName` mengandung `@` (kebocoran email admin P1), lalu tampilkan label ramah seperti `"Tim Editorial Larisin"`.

---

## Tautan Terkait

- Integrasi Web B2C & Graceful Degradation: [B2C Blog & Storefront UX](./b2c-blog-and-storefront-ux.md)
- Kontrak API Publik & Taxonomy: [Public Blog & Taxonomy API](../30-api-reference/public-blog-and-taxonomy.md)
- Alur Taxonomy & Product Embedding: [Taxonomy & Product Embedding](../20-business-flows/taxonomy-and-product-embedding.md)
- Keputusan Arsitektur Product Embeds: [ADR-0001](../90-decisions/ADR-0001-denormalized-author-and-logical-product-embeds.md)
