---
title: "SEO, OpenGraph & Polymorphic Social Sharing"
module: blog-module
doc_type: how-to
status: stable
owner: "@team-blog"
last_reviewed: 2026-11-24
source_of_truth:
  - src/prisma/blog/schema.prisma
  - src/modules/blog/service/blog.service.ts
  - src/modules/blog/controller/blog.controller.ts
  - src/core/infrastructure/file-gateway/file-uploader.service.ts
---

# SEO, OpenGraph & Polymorphic Social Sharing

Panduan ini merinci standar optimasi mesin pencari (SEO), resolusi domain kanonis dinamis, strategi gambar **Dual-Format OpenGraph**, komponen **Polymorphic Social Share**, atribusi analitik UTM, serta pembuatan **QR Code Offline-First** untuk halaman artikel `blog-module` pada ekosistem B2C Larisin.

---

## 1. Dynamic Canonical Origin Resolver (Anti-Leak `localhost:3001`)

Karena `apps/blog` berjalan di port internal `3001` di balik Next.js Multi-Zones `apps/storefront`, seluruh metadata SEO (`canonical`, `og:url`, `robots.ts`, `sitemap.ts`, dan URL share) **dilarang** memakai `window.location.origin` mentah atau hardcode `localhost:3001`.

Seluruh Server Component (`apps/blog/src/app/blog/[slug]/page.tsx`) wajib meresolusi `publicOrigin` melalui helper terpusat `@larisin/utils` (`resolveSiteOrigin` / `resolveBlogServerSiteOrigin`) dengan urutan prioritas berikut:

1. `process.env.SITE_URL`
2. `process.env.STOREFRONT_URL`
3. `process.env.NEXT_PUBLIC_SITE_URL`
4. `process.env.NEXT_PUBLIC_STOREFRONT_URL`
5. Safety net fallback dari header reverse proxy (`headers()`): `x-forwarded-proto` + `x-forwarded-host` (hanya jika bukan loopback/port internal `:3001`).

Keuntungan pola ini: pergantian domain staging ke produksi via environment variable berlaku **instan di runtime** tanpa perlu rebuild bundle JavaScript, sekaligus mencegah URL kanonis bocor ke domain parkir atau port internal.

---

## 2. Pemetaan Metadata Artikel & OpenGraph (`generateMetadata`)

Skema `Article` di `src/prisma/blog/schema.prisma` menyediakan field SEO opsional `metaTitle` dan `metaDesc` (perhatikan nama kolom tepat: **`metaDesc`**, bukan `metaDescription`). Pemetaan pada `generateMetadata` di Next.js 16 mengikuti aturan fallback berikut:

| Properti Metadata | Sumber Field Backend | Aturan Fallback |
| --- | --- | --- |
| `<title>` / `og:title` | `article.metaTitle` | `article.metaTitle \|\| article.title` |
| `<meta name="description">` / `og:description` | `article.metaDesc` | `article.metaDesc \|\| article.excerpt` |
| `og:type` | Konstanta | Wajib `"article"` untuk halaman detail artikel |
| `article:published_time` | `article.publishedAt` | ISO-8601 timestamp saat status `PUBLISHED` *(catatan aktual backend: mengarsipkan ke `ARCHIVED`/`DRAFT` lalu menerbitkan ulang me-reset `publishedAt` menjadi `new Date()`, sehingga nilai `article:published_time` ikut berubah)* |
| `article:modified_time` | `article.updatedAt` | ISO-8601 timestamp pembaruan terakhir |
| `og:url` & `alternates.canonical` | `publicOrigin` + `/blog/${article.slug}` | Bebas parameter query dan `utm_*` |
| `og:image` & `twitter:image` | `article.thumbnailUrl` | Wajib melalui `resolvePublicOgImageDescriptor()` (JPEG `1200×630`) |

---

## 3. Strategi Dual-Format OpenGraph Image

File Gateway MinIO mengoptimalkan gambar sampul blog ke format **`.webp`** demi kecepatan LCP pada browser modern. Namun, banyak *social crawler* dan aplikasi desktop (WhatsApp Web/Desktop, Telegram Desktop, LinkedIn, Meta) gagal merender pratinjau tautan jika `og:image` berformat `.webp`, `image/avif` hasil content negotiation CDN, atau berukuran `> 300 KB`.

Untuk menyelesaikan konflik antara kecepatan UI dan kompatibilitas crawler, Larisin menerapkan **Dual-Format OpenGraph Image** (lihat [ADR-0003](../90-decisions/ADR-0003-decoupled-blog-media-and-dual-format-og-image.md)):

```mermaid
flowchart LR
    MinIO["MinIO / CDN Cover (.webp)"] --> UI["SafeImage UI Web (Langsung .webp, LCP Cepat)"]
    MinIO --> Resolver["resolvePublicOgImageDescriptor()"]
    Resolver --> BFF["Storefront BFF /api/og-image?src=...&variant=article"]
    BFF --> SSRF{"Validasi SSRF Allowlist"}
    SSRF -->|"Lolos"| Sharp["Transcode Sharp Progressive JPEG (1200x630, < 300KB)"]
    SSRF -->|"Ditolak / Gagal Fetch"| StaticFallback["Static Fallback /blog/og-image.jpg (image/jpeg)"]
    Sharp --> EdgeCache["Cloudflare Edge Cache (Cache-Control Panjang)"]
    EdgeCache --> Crawler["Crawler WhatsApp / Telegram / LinkedIn / X"]
    StaticFallback --> Crawler
```

### Aturan Ketat OpenGraph Image

1. **UI Web (`SafeImage`)**: Tetap merender `.webp` langsung dari `NEXT_PUBLIC_STORAGE_URL` untuk menjaga metrik Core Web Vitals (LCP).
2. **Meta Tag `og:image` & `twitter:image`**: Wajib menggunakan `resolvePublicOgImageDescriptor()` yang mengarah ke endpoint BFF `/api/og-image?src=<encoded_url>&variant=article`.
3. **Spesifikasi Output BFF `/api/og-image`**:
   - Format: **Progressive JPEG (`image/jpeg`)**.
   - Dimensi artikel: **`1200×630`** piksel (rasio `1.91:1`, ukuran target **`< 300 KB`**).
   - Keamanan: Wajib memvalidasi host sumber `src` terhadap **SSRF Allowlist** (hanya host MinIO/CDN resmi dan domain gambar tepercaya yang diizinkan; blokir IP privat/loopback/metadata cloud).
   - Fallback: Jika sumber gagal diunduh atau ditolak allowlist, kembalikan aset statis **`/blog/og-image.jpg`** (`image/jpeg`).
4. **Larangan Keras SVG Data URI di OpenGraph**: **Dilarang keras** menempatkan `data:image/svg+xml` (seperti `DEFAULT_ARTICLE_SVG`) atau URL `.svg` pada tag `og:image` atau `twitter:image` karena seluruh crawler media sosial akan menolaknya.

---

## 4. Arsitektur Polymorphic Social Share & Atribusi UTM

Komponen berbagi (*Share*) dirancang reusable lintas tipe konten (`article`, `product`, `promo`, `general`) dengan memisahkan domain logic di `@larisin/utils` dan UI overlay di `@larisin/ui`.

### A. Domain Layer (`@larisin/utils`)

1. **`resolveCanonicalShareUrl({ url, path, publicOrigin })`**:
   - Merakit URL kanonis secara deterministik menggunakan `publicOrigin` yang disuntikkan Server Component `[slug]/page.tsx` agar bebas React 19 Hydration Mismatch dan bebas port `:3001`.
   - Memanggil `stripUtmParams()` untuk membersihkan seluruh parameter `utm_*` lama sebelum membubuhkan atribusi baru sehingga tautan yang dibagikan berulang kali tidak menumpuk parameter ganda.
2. **`buildShareUrlWithUtm(canonicalUrl, platform, slug)`**:
   - Standar parameter atribusi analitik untuk `blog-module`:

| Parameter UTM | Nilai Standar | Contoh |
| --- | --- | --- |
| `utm_source` | Platform target | `whatsapp`, `telegram`, `facebook`, `x`, `linkedin`, `copy_link`, `qr_code` |
| `utm_medium` | Kanal berbagi | `social-share` |
| `utm_campaign` | Jenis konten | **`blog_share`** (wajib untuk artikel blog) |
| `utm_content` | Identitas artikel | `<article.slug>` |

3. **`formatShareMessage(payload, platform)`**:
   - Menyusun teks persuasi sesuai karakteristik platform (format *bold/italic* untuk WhatsApp, ringkas untuk X, kontekstual untuk Telegram) menggunakan `title`, `authorName`, `readingTime`, dan `excerpt`.

### B. Presentation Layer (`@larisin/ui`)

Komponen berbagi bersifat **polimorfik** terhadap kapabilitas perangkat:

- **Mobile Native Share (opsional / fallback cerdas)**: Dapat memanfaatkan `navigator.share` ketika didukung perangkat, atau membuka overlay terpadu agar pengguna tetap dapat mengakses QR Code dan salin tautan ber-UTM.
- **Portal Dialog / Bottom Sheet (`createPortal(..., document.body)`)**:
  - Menampilkan **Centered Dialog** pada desktop dan **Bottom Sheet** pada layar mobile.
  - Menggunakan `createPortal` langsung ke `document.body` disertai kompensasi lebar scrollbar (`paddingRight`) dan pelindung layout inline defensif (`position: fixed; inset: 0; z-index: 9999`) agar tidak terpotong oleh `overflow: hidden` atau stacking context induk.
  - Menyediakan tombol langsung untuk **WhatsApp**, **Telegram**, **Facebook**, **X**, **LinkedIn**, serta **One-Click Copy Link** lengkap dengan toast konfirmasi dan tips UX salin-tempel bagi pengguna WhatsApp Web di PC.
  - Pratinjau thumbnail di dalam modal memakai `SafeImage` (`fallbackType="article"`).

---

## 5. Offline-First QR Code Card & Ekspor PNG

Untuk mendukung berbagi lintas perangkat (misalnya dari desktop ke ponsel, atau ke WhatsApp Status / Instagram Story), dialog berbagi menyertakan **Offline-First QR Code Card**:

1. **Zero Third-Party QR API**: Menggunakan pustaka lokal `qrcode.react` agar QR Code dirender langsung di browser tanpa mengirim URL artikel ke layanan pihak ketiga dan tetap berfungsi tanpa latensi jaringan.
2. **Branded Canvas PNG Export**: Tombol **"Simpan QR (PNG)"** menggambar ulang QR Code ke elemen `<canvas>` lokal dengan bingkai branding Larisin (judul ringkas artikel, URL kanonis, dan label brand) lalu memicu unduhan PNG lokal via `canvas.toDataURL('image/png')`.
3. **UTM Khusus QR**: URL yang di-encode ke dalam QR Code tetap membawa `utm_source=qr_code&utm_medium=social-share&utm_campaign=blog_share&utm_content=<slug>` agar tim marketing dapat mengukur konversi dari pemindaian QR.

---

## 6. Catatan Implementasi SEO Lanjutan

> [!WARNING] Implementation Note
> Dua fitur SEO lanjutan yang sering direncanakan pada blog e-commerce **belum diimplementasikan secara otomatis di sisi backend maupun generator konten**:
> 1. **JSON-LD `Article` & `BreadcrumbList` Structured Data**: Backend `blog-module` tidak menyediakan endpoint atau field terpisah untuk JSON-LD. Jika tim Frontend B2C menambahkan `<script type="application/ld+json">` pada `[slug]/page.tsx`, pastikan payload di-escape aman (mengganti `<` menjadi `\u003c`) dan memakai `authorName` yang sudah dimasking dari kebocoran email PII.
> 2. **Auto-Generated Table of Contents (TOC)**: Backend menyimpan `article.content` sebagai string mentah (HTML/Markdown) tanpa mengembalikan struktur heading (`toc[]`). Jika fitur TOC dibutuhkan pada UI artikel panjang, lakukan parsing heading (`h2`, `h3`) secara deterministik di Server Component setelah proses sanitasi konten.

---

## Tautan Terkait

- Integrasi B2C & Graceful Degradation: [B2C Blog & Storefront UX](./b2c-blog-and-storefront-ux.md)
- Alur Upload Media & CDN: [Blog Media Upload & CDN](../20-business-flows/blog-media-upload-and-cdn.md)
- Keputusan Arsitektur Dual-Format OG: [ADR-0003](../90-decisions/ADR-0003-decoupled-blog-media-and-dual-format-og-image.md)
- Data Model Artikel & Kolom SEO: [ERD & Data Dictionary](../10-data-model/erd-and-data-dictionary.md)
