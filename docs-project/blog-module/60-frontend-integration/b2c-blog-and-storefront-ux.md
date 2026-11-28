---
title: "Integrasi Frontend B2C Blog & Storefront UX"
module: blog-module
doc_type: how-to
status: stable
owner: "@team-blog"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/blog/controller/blog.controller.ts
  - src/modules/blog/service/blog.service.ts
  - src/core/interceptors/ResponseInterceptor.ts
  - src/core/exceptions/GlobalExceptionFilter.ts
  - src/core/security/api-rate-limit.guard.ts
  - src/main.ts
---

# Integrasi Frontend B2C Blog & Storefront UX

Panduan ini menjelaskan standar implementasi integrasi `blog-module` pada ekosistem frontend B2C Larisin (`b2c-workspace`) yang dibangun dengan **Next.js 16 + React 19 + Tailwind CSS v4**, meliputi integrasi landing page Storefront (`apps/storefront`), aplikasi dedikasi Blog (`apps/blog`), protokol ketahanan (*Graceful Degradation*), *Native Product Embedding*, serta penjagaan hidrasi gambar (*hydration guard*).

---

## 1. Arsitektur Multi-Zones & Pipeline Tailwind CSS v4

Ekosistem B2C Larisin melayani konten editorial melalui dua aplikasi Next.js yang tergabung dalam arsitektur **Next.js Multi-Zones** di balik domain storefront publik:

1. **Storefront Landing Page (`apps/storefront`, port lokal `3000`)**:
   - Menampilkan bagian sorotan artikel (`BlogHighlights.tsx`) pada halaman beranda dengan strategi **Server-First ISR (`revalidate = 60`)**.
   - Mem-proxy seluruh jalur `/blog` dan `/blog/:path*` secara transparan ke `apps/blog` melalui konfigurasi `rewrites` Next.js Multi-Zones sehingga pengunjung dan mesin pencari hanya melihat satu domain kanonis tanpa pernah terekspos ke port internal `:3001`.
2. **Dedicated Blog App (`apps/blog`, port lokal `3001`)**:
   - Menangani halaman katalog artikel (`/blog`), filter kategori/tag, pencarian, detail artikel (`/blog/[slug]`), artikel terkait, serta kartu produk tertanam (*Content-Commerce Conversion Loop*).

```mermaid
flowchart LR
    Browser["Browser Pengunjung B2C"] --> Edge["Storefront Multi-Zone Gateway (apps/storefront :3000)"]
    Edge -->|"/ (Beranda)"| ISR["Server Component page.tsx (ISR revalidate=60)"]
    Edge -->|"/blog & /blog/:path*"| BlogZone["Dedicated Blog App (apps/blog :3001)"]
    ISR -->|"GET /api/v1/blog/articles/featured"| Monolith["Larisin Monolith (NestJS 12 + Fastify)"]
    BlogZone -->|"GET /api/v1/blog/*"| Monolith
    BlogZone -->|"GET /api/v1/products/:id (Paralel)"| ProductCatalog["Product Catalog Module"]
    Monolith --> BlogDB[("PostgreSQL larisin_blogs")]
```

### Kontrak Wajib Tailwind CSS v4 di Monorepo

Karena komponen bersama seperti `SafeImage`, tombol aksi, dan dialog berbagi berada di package `@larisin/ui`, setiap berkas `apps/<app>/src/app/globals.css` (baik pada `apps/storefront` maupun `apps/blog`) **wajib** menyertakan direktif `@source` 4 level ke atas agar utility class Tailwind CSS v4 ter-compile penuh:

```css
@import "tailwindcss";
@source "../../../../packages/ui/src";
```

Tanpa direktif `@source` tersebut, kelas utilitas pada komponen `@larisin/ui` tidak akan ikut dibundel sehingga layout modal atau kartu artikel akan rusak saat production build.

---

## 2. Kontrak Envelope API & Server-First ISR

Seluruh respons sukses dari `larisin-monolith` dibungkus oleh `ResponseInterceptor`, sedangkan respons gagal dibungkus oleh `GlobalExceptionFilter`:

```typescript
export interface ApiResponse<T> {
  success: boolean;
  statusCode: number;
  message: string;
  data: T | null;
  error: {
    code: string;
    details?: unknown;
  } | null;
  meta: {
    total?: number;
    page?: number;
    limit?: number;
    totalPages?: number;
    timestamp: string;
    path: string;
    requestId: string;
    durationMs?: number;
  };
}
```

### Aturan Deterministik `BlogHighlights.tsx` (Zero CLS & Zero Hydration Error)

Pada React 19 + Next.js 16, ketidaksinkronan urutan item antara HTML hasil SSR dan render awal di browser memicu `Uncaught Error: Hydration failed`. Oleh karena itu, sistem mengunci tiga aturan arsitektural (lihat [ADR-0004](../90-decisions/ADR-0004-server-first-isr-and-four-scenario-graceful-degradation.md)):

1. **Server-First ISR (`revalidate = 60`)**: Server Component `page.tsx` di `apps/storefront` melakukan fetch data artikel dari backend menggunakan `API_URL` internal dengan `next: { revalidate: 60 }`, lalu meneruskan hasilnya sebagai prop deterministik `initialArticles` ke `BlogHighlights.tsx`.
2. **Tie-Breaker Sorting Identik dengan Backend**: `BlogService` di monolith selalu mengurutkan hasil publik dengan `orderBy: [{ publishedAt: 'desc' }, { id: 'desc' }]`. Tie-breaker `id DESC` mencegah perubahan urutan acak akibat PostgreSQL MVCC heap order ketika beberapa artikel memiliki `publishedAt` yang identik (misalnya hasil seeding).
3. **Larangan `useQuery` Redundan pada Landing Page**: `BlogHighlights.tsx` dilarang memasang `useQuery` client-side ulang untuk data yang sudah disuntikkan via `initialArticles`. Strategi ini menjamin **0ms skeleton flash**, **Zero CLS**, menghemat bandwidth, dan menghindari race condition cache browser.
4. **Isolasi Cache Publik saat `larisin:auth-reset`**: Saat pengguna logout atau sesi access token di-reset, event `larisin:auth-reset` pada React Query di client hanya boleh membersihkan cache privat pengguna (keranjang, pesanan, profil), dan **dilarang** memusnahkan cache publik seperti `featured-articles`, `blog-categories`, atau `banners`.

### Matriks Endpoint Publik yang Dikonsumsi B2C

| Fitur B2C | Endpoint Monolith | Method | Query / Path Parameter | Keterangan |
| --- | --- | --- | --- | --- |
| Feed Artikel | `/api/v1/blog/articles` | `GET` | `page`, `limit`, `category`, `tag`, `search`, `isFeatured` | Paginasi `meta.total`, `meta.page`, `meta.limit`, `meta.totalPages` (tanpa `hasNext`/`hasPrev`). |
| Artikel Unggulan | `/api/v1/blog/articles/featured` | `GET` | `limit` (default `3`) | Hanya artikel `PUBLISHED` dengan `isFeatured: true`. |
| Detail Artikel | `/api/v1/blog/articles/:slug` | `GET` | `:slug` | Mengembalikan `404 NOT_FOUND` jika draft, diarsipkan, atau tidak ada. |
| Artikel Terkait | `/api/v1/blog/articles/:slug/related` | `GET` | `:slug`, `limit` (default `3`) | Mencocokkan kesamaan `categoryId` atau irisan `tags`. |
| Kategori Blog | `/api/v1/blog/categories` | `GET` | - | Diurutkan alfabet `name ASC`. |
| Tag Populer | `/api/v1/blog/tags` | `GET` | `limit` (default `10`) | Diurutkan berdasarkan jumlah relasi artikel terbanyak. |
| Sinyal Tayangan | `/api/v1/blog/articles/:slug/views` | `PATCH` | `:slug` | Fire-and-forget non-blocking; menaikkan `viewCount`. |

Rincian skema respons setiap endpoint tersedia pada [Public Blog & Taxonomy API](../30-api-reference/public-blog-and-taxonomy.md).

> [!WARNING] Implementation Note
> Beberapa keterbatasan implementasi backend saat ini **wajib** diantisipasi oleh tim Frontend B2C hingga patch backend selesai (lihat [Audit Baseline 2026-11-24](../99-history/2026-blog-security-and-query-audit-baseline.md)):
> 1. **Tidak Ada Parameter `sort` pada `GET /api/v1/blog/articles`**: `BlogController.findAllPublic` hanya membaca `page`, `limit`, `category`, `tag`, `search`, dan `isFeatured`. Jangan mengirim atau menjanjikan UI pengurutan (misalnya *"Terpopuler"* / *"Terlama"*) yang bergantung pada parameter `sort` backend sampai fitur tersebut ditambahkan.
> 2. **Bug P1 Kombinasi `category` + `search` pada `findAllPublic`**: Di `src/modules/blog/service/blog.service.ts`, filter `category` dan `search` digabungkan ke satu array `whereClause.OR` (bukan `AND`). Jika pengguna mengetik kata kunci pencarian sambil memilih tab kategori, backend akan mengembalikan seluruh artikel di kategori tersebut **ditambah** seluruh artikel lintas kategori yang cocok dengan kata kunci. Mitigasi sementara di UI: reset pilihan kategori menjadi *"Semua"* saat pencarian teks aktif, atau tampilkan filter secara eksklusif sampai backend diperbaiki.
> 3. **Risiko P0 Stored XSS pada `article.content`**: Backend menyimpan `content` apa adanya tanpa sanitasi HTML server-side. Aplikasi B2C **wajib** men-sanitasi `article.content` dengan `DOMPurify` (atau renderer Markdown yang menonaktifkan raw HTML berbahaya) sebelum meneruskannya ke `dangerouslySetInnerHTML`.
> 4. **Kebocoran Email PII pada `authorName` (P1)**: Karena JWT `SessionClaims` tidak membawa field `name`/`username`, artikel baru yang dibuat lewat admin CMS sering menyimpan alamat email admin ke kolom `authorName`. Sebelum menampilkan byline penulis di UI publik, lakukan masking/fallback bila `authorName.includes('@')` (misalnya tampilkan `"Tim Editorial Larisin"`).

---

## 3. Protokol Ketahanan 4 Skenario (Graceful Degradation)

Untuk menjamin ketersediaan tinggi dan mencegah pengunjung melihat layar putih (*blank screen*), pesan teknis HTTP `500`, atau halaman buntu (*dead-end*), layer layanan B2C mengimplementasikan **Protokol Degradasi 4 Skenario**:

```mermaid
flowchart TD
    Start["Request getArticles(filter)"] --> Fetch["Fetch Monolith via AbortSignal.timeout(5000)"]
    Fetch -->|"Timeout > 5s / ECONNREFUSED / 5xx"| S1["Skenario 1: Fallback Lokal (FALLBACK_ARTICLES)"]
    Fetch -->|"200 OK"| Check{"Evaluasi data.length & Filter"}
    Check -->|"data.length > 0"| Live["Render Data Live dari PostgreSQL"]
    Check -->|"data.length === 0 & tanpa filter (total = 0)"| S2["Skenario 2: Tampilkan 4 Artikel Kurasi (Unseeded DB)"]
    Check -->|"data.length === 0 & ada filter search/category/tag"| S3["Skenario 3: 0 Hasil Sah (Tag Shortcuts + 2 Artikel Populer)"]
    Fetch -->|"404 NOT_FOUND pada Detail [slug]"| S4["Skenario 4: Halaman not-found.tsx Ramah Konsumen"]
```

### Matriks 4 Skenario Graceful Degradation

| Skenario | Kondisi Pemicu | Tampilan & Perilaku B2C | Pengalihan Nilai Tambah (*Conversion Recovery*) |
| --- | --- | --- | --- |
| **1. Backend Offline / Timeout** | `AbortSignal.timeout(5000)` terlampaui, jaringan putus, atau HTTP `5xx`. | Mengaktifkan `FALLBACK_ARTICLES` lokal secara otomatis tanpa memunculkan error screen. | Pengunjung tetap dapat membaca panduan belanja, memfilter kategori lokal, dan menavigasi kembali ke Storefront. |
| **2. Database Belum Terisi (*Unseeded*)** | Backend merespons `200 OK` pada feed utama tanpa filter, tetapi `meta.total === 0`. | Menyajikan 4 artikel edukasi kurasi bernilai tinggi (Laptop, Baterai, TWS ANC, Belanja Aman). | Portal blog tampil hidup, kredibel, dan siap publikasi sejak hari pertama deployment. |
| **3. Pencarian 0 Hasil Sah** | Backend merespons `200 OK` dengan `data: []` saat filter `search`, `category`, atau `tag` aktif. | Menghormati hasil kosong yang sah dengan judul santun: *"Belum Menemukan Artikel yang Kamu Cari?"*. | 1) Tombol jalan pintas tag populer (`#Laptop`, `#Baterai`, dll.)<br/>2) **2 Artikel Populer Pilihan Untukmu**<br/>3) Tautan kembali ke promo Storefront. |
| **4. Slug Rusak / Artikel Dihapus** | `GET /api/v1/blog/articles/:slug` mengembalikan HTTP `404 NOT_FOUND`. | Memicu `notFound()` Next.js ke `not-found.tsx` bebas istilah teknis *"404"* atau *"Slug not found"*. | 1) Kotak pencarian mandiri<br/>2) Banner kupon belanja **Rp 100.000**<br/>3) **4 Pilar Belanja Aman Larisin**<br/>4) **3 Kartu Rekomendasi Artikel**. |

---

## 4. Native Product Embedding (Content-Commerce Loop)

`blog-module` hanya menyimpan array string `productEmbeds` (daftar `productId` logis dari `product-catalog-module`) agar harga, diskon, dan stok **tidak pernah basi** (lihat [ADR-0001](../90-decisions/ADR-0001-denormalized-author-and-logical-product-embeds.md)).

Saat halaman `/blog/[slug]` memuat detail artikel:

1. Baca `article.productEmbeds: string[]` (contoh: `["prd_v1_001", "prd_v1_006"]`).
2. Jika array tidak kosong, jalankan fetch paralel (`Promise.allSettled`) ke `GET /api/v1/products/:id` pada `product-catalog-module`.
3. Gunakan `Promise.allSettled` (bukan `Promise.all`) agar jika satu produk sudah dihapus atau stoknya tidak tersedia (`404`), produk lain yang valid tetap dirender tanpa mematahkan halaman artikel.
4. Render kartu produk interaktif (*Embedded Product Card*) lengkap dengan harga real-time, rating, badge diskon, dan tombol CTA **"Beli Sekarang"** berwarna Shopee Orange (`#EE4D2D`) menuju Product Detail Page (PDP).

---

## 5. Komponen Gambar Tahan Hidrasi (`SafeImage` & `SafeNextImage`)

Pada lingkungan SSR/Hydration React 19, gambar yang sudah tersimpan di cache browser lokal atau MinIO sering selesai diunduh dalam `< 5ms` sebelum React selesai memasang event handler `onLoad`. Sesuai spesifikasi **W3C DOM Level 3 Event**, browser tidak akan menembakkan ulang event `load` untuk elemen `<img>` yang sudah berstatus `complete`.

### Aturan Wajib Implementasi Gambar B2C

1. **Inspeksi `node.complete` via Callback Ref**: Setiap komponen `SafeImage` dan `SafeNextImage` wajib memeriksa `node.complete` dan `node.naturalWidth` segera setelah ref terpasang:

```tsx
const checkComplete = useCallback(
  (node: HTMLImageElement | null) => {
    if (!node) return;
    if (node.complete) {
      if (node.naturalWidth > 0) {
        setIsLoading(false);
        setHasError(false);
      } else if (node.naturalWidth === 0 && node.src && !node.src.startsWith('data:')) {
        setHasError(true);
        setCurrentSrc(DEFAULT_ARTICLE_SVG);
      }
    }
  },
  [],
);
```

2. **Zero-Timeout Policy**: Dilarang memasang timer fallback destruktif (misalnya `setTimeout` 7 detik) yang menimpa gambar menjadi placeholder SVG tanpa mengecek `node.complete && node.naturalWidth > 0`. Timeout default wajib `0` (nonaktif).
3. **Zero-Network Inline SVG Fallback (`DEFAULT_ARTICLE_SVG`)**: Dilarang menggunakan URL fallback eksternal seperti `placehold.co` atau Unsplash pada handler `onError` karena berisiko memicu *infinite error loop* saat offline atau terkena rate-limit. Gunakan data URI inline SVG `DEFAULT_ARTICLE_SVG` dari `@larisin/ui`.
4. **Resolusi URL Multi-Environment (`resolveImageUrl`)**: Normalisasi path relatif `/files/...`, `/storage/...`, atau `/uploads/...` dengan base URL API, sementara URL absolut MinIO/CDN (`https://...` / `http://...`) digunakan langsung melalui elemen `<img>` native (dilarang mengambil gambar publik dengan Axios/XHR `responseType: 'blob'`).

---

## 6. Disambiguasi Warna UI/UX & Penanganan HTTP 429 CSP-Safe

### Standar Warna Shopee Orange vs Crimson Rose

| Peran Visual | Kode Warna | Rona | Aturan Penggunaan |
| --- | --- | --- | --- |
| **Primary Brand / Aksi Positif** | `#EE4D2D` (Shopee Orange) | Hangat (~10°) | Tombol *"Baca Ulasan"*, *"Beli Sekarang"*, *"Cari"*, *"Bagikan"*, indikator kategori aktif. |
| **Danger / Aksi Destruktif** | `#E11D48` / `#BE123C` (Crimson Rose) | Dingin (~350°) | Peringatan error kritis, aksi hapus/batal. Di daftar gunakan `variant="danger-outline"`; tombol solid hanya di dalam modal konfirmasi sadar. |

### Penanganan Rate Limit (`429 Too Many Requests`) di Edge & Client

Monolith menerapkan `ApiRateLimitGuard` global (tier `public_read`: `240 req/menit/IP`, tier `mutation`: `90 req/menit/IP`) dan selalu menyertakan header RFC 9110 `Retry-After` beserta `X-RateLimit-Limit`, `X-RateLimit-Remaining`, dan `X-RateLimit-Reset`.

Pada Next.js Edge Middleware dan client B2C:

- Jika menerima HTTP `429 RATE_LIMIT_EXCEEDED`, baca nilai `Retry-After` (atau `error.details.retryAfterSeconds`) dan tampilkan halaman/banner jeda yang ramah (*CSP-safe*, tanpa inline `<script>` yang melanggar Content-Security-Policy) dengan pesan bahasa Indonesia yang menenangkan, misalnya: *"Sedang ramai pengunjung. Silakan muat ulang dalam X detik."*
- Untuk panggilan non-blocking `PATCH /api/v1/blog/articles/:slug/views`, abaikan kegagalan `429` secara diam-diam (*silent catch*) agar pengalaman membaca tidak terganggu.

---

## 7. Konfigurasi Environment Client (`apps/blog`)

```bash
# URL Internal Backend (Server Component / SSR Fetch)
API_URL=http://127.0.0.1:8010

# URL Publik Backend (Browser Client Fetch)
NEXT_PUBLIC_API_URL=http://127.0.0.1:8010

# URL Storefront Kanonis (Multi-Zones Canonical & Share Gateway)
SITE_URL=https://domainanda.com
STOREFRONT_URL=https://domainanda.com
NEXT_PUBLIC_SITE_URL=https://domainanda.com
NEXT_PUBLIC_STOREFRONT_URL=https://domainanda.com

# URL Publik Storage / MinIO CDN
NEXT_PUBLIC_STORAGE_URL=https://cdn.domainanda.com

# Branding
NEXT_PUBLIC_APP_NAME="Larisin Blog"
```

*(Catatan: di `.env.example` monolith lokal, `PORT` default adalah `8010` dan fallback `src/main.ts` adalah `8000`; pastikan `API_URL` dan `NEXT_PUBLIC_API_URL` sesuai dengan port aktif monolith serta origin klien terdaftar di `CORS_ORIGINS`.)*

---

## Tautan Terkait

- SEO, OpenGraph & Social Sharing: [SEO, OpenGraph & Social Sharing](./seo-og-and-social-sharing.md)
- Kontrak API Publik: [Public Blog & Taxonomy API](../30-api-reference/public-blog-and-taxonomy.md)
- Alur Penemuan Publik & Telemetry: [Public Discovery & View Telemetry](../20-business-flows/public-discovery-and-view-telemetry.md)
- Keputusan Arsitektur ISR & Fallback: [ADR-0004](../90-decisions/ADR-0004-server-first-isr-and-four-scenario-graceful-degradation.md)
- Audit Keamanan & Query Baseline: [Audit Baseline 2026-11-24](../99-history/2026-blog-security-and-query-audit-baseline.md)
