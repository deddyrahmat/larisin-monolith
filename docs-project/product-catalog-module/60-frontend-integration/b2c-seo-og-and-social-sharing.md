---
title: "Integrasi B2C: SEO PDP, Dual-Format OpenGraph & Social Sharing"
module: product-catalog-module
doc_type: how-to
status: stable
owner: "@team-catalog"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/product-catalog/controller/product-catalog.controller.ts
  - src/modules/product-catalog/service/product-catalog.service.ts
  - src/modules/product-catalog/presenter/product.presenter.ts
  - src/prisma/product-catalog/schema.prisma
---

# Integrasi B2C: SEO PDP, Dual-Format OpenGraph & Social Sharing

Panduan ini merinci standar **SEO Product Detail Page (PDP)**, strategi **Dual-Format OpenGraph Image** (`800×800` Progressive JPEG untuk crawler sosial vs `.webp` untuk UI web), **Polymorphic Social Sharing** dengan atribusi UTM & QR Code *offline-first*, serta **Zero-Network Inline SVG Fallbacks** pada Storefront B2C (`apps/storefront`).

---

## 1. Metadata SEO Halaman Detail Produk (`generateMetadata`)

Halaman PDP (`apps/storefront/src/app/products/[slug]/page.tsx`) menggunakan Next.js 16 Server Component untuk mengambil data produk dari `GET /api/v1/products/by-slug/:slug` dan menghasilkan metadata SSR yang ramah mesin pencari serta *social crawler*.

### 1.1 Pemetaan Field `MappedProduct` ke Metadata SSR

| Properti Metadata | Sumber Field Backend | Format / Aturan Fallback |
| --- | --- | --- |
| `<title>` & `og:title` | `product.name`, `product.finalPrice` | `${product.name} - Harga & Spesifikasi \| Larisin` |
| `<meta name="description">` & `og:description` | `product.description` | Bersihkan tag HTML/Markdown, pangkas maksimal 155 karakter; fallback `${product.name} tersedia di ${product.shopName}` |
| `og:type` | Konstanta | `website` (atau `product` sesuai profil crawler) |
| `og:url` & `alternates.canonical` | `publicOrigin` + `/products/${product.slug}` | Wajib bersih dari parameter query dan `utm_*` |
| `og:image` & `twitter:image` | `product.imageUrl` (`images[0].url`) | **Wajib** melalui endpoint BFF `/api/og-image?src=<encoded>&variant=product` (`800×800` JPEG) |
| `robots` | Status produk | `index, follow` bila produk aktif; `noindex, nofollow` (atau `notFound()`) bila `404 PRODUCT_NOT_FOUND` |

### 1.2 Resolusi Origin Kanonis Dinamis

Jangan pernah menulis hardcode `http://localhost:3000` atau memakai `window.location.origin` pada metadata SSR. Resolusi origin publik melalui helper `@larisin/utils` secara berurutan:

1. `process.env.SITE_URL`
2. `process.env.STOREFRONT_URL`
3. `process.env.NEXT_PUBLIC_SITE_URL`
4. `process.env.NEXT_PUBLIC_STOREFRONT_URL`

---

## 2. Strategi Dual-Format OpenGraph Image (`800×800` Progressive JPEG)

File Gateway mengoptimalkan gambar produk ke format **`.webp`** agar ukuran file kecil dan metrik *Largest Contentful Paint (LCP)* di browser tinggi. Namun, banyak *crawler* aplikasi perpesanan (WhatsApp Desktop/Web, Telegram Desktop, Facebook/Meta, X) gagal menampilkan kartu pratinjau jika `og:image` menggunakan `.webp`, `image/avif`, atau berukuran terlalu besar (`> 300 KB`).

```mermaid
flowchart LR
    MinIO["MinIO / File Gateway (.webp)"] --> UI["Storefront UI (SafeImage: .webp langsung, LCP cepat)"]
    MinIO --> OG["generateMetadata()"]
    OG --> BFF["Storefront BFF: /api/og-image?src=...&variant=product"]
    BFF --> Allow{"SSRF Host Allowlist"}
    Allow -->|"Host Resmi"| Sharp["Transcode Sharp -> Progressive JPEG (800x800, < 300KB)"]
    Allow -->|"Ditolak / Gagal Fetch"| Fallback["Static Asset JPEG Fallback (/og-product-default.jpg)"]
    Sharp --> CDN["Edge Cache (Cache-Control publik panjang)"]
    CDN --> Bot["Crawler WhatsApp / Telegram / Facebook / X"]
    Fallback --> Bot
```

### Aturan Wajib Dual-Format OpenGraph Produk

1. **UI Storefront (`SafeImage`)**: Tetap memuat URL `.webp` asli dari File Gateway untuk kecepatan rendering galeri dan daftar produk.
2. **Meta Tag `og:image` & `twitter:image`**: Wajib mengarah ke **`${publicOrigin}/api/og-image?src=${encodeURIComponent(imageUrl)}&variant=product`** dengan deklarasi eksplisit:
   - `width: 800`, `height: 800` (rasio kotak `1:1` sesuai standar kartu produk e-commerce).
   - `type: 'image/jpeg'` (*Progressive JPEG* hasil transkode `sharp`, target `< 300 KB`).
3. **Proteksi SSRF pada BFF `/api/og-image`**: Hanya izinkan host dari *allowlist* storage/CDN resmi Larisin; tolak seluruh alamat IP privat (`127.0.0.1`, `10.x`, `169.254.169.254`, `::1`) agar endpoint transkode tidak disalahgunakan sebagai proksi SSRF.
4. **Larangan Keras `data:image/svg+xml` pada OpenGraph**: **Dilarang keras** memasukkan `data:image/svg+xml` (seperti `DEFAULT_PRODUCT_SVG`) ataupun URL `.svg` ke dalam `og:image` atau `twitter:image`. Crawler WhatsApp, Telegram, dan Meta akan membuang gambar tersebut dan menampilkan tautan polos tanpa pratinjau. Selalu gunakan file raster JPEG statis sebagai fallback BFF.

> [!WARNING] Implementation Note
> Apabila sebuah produk di database belum memiliki gambar, `ProductPresenter` (`src/modules/product-catalog/presenter/product.presenter.ts`) mengembalikan `PRODUCT_IMAGE_PLACEHOLDER` (`https://placehold.co/300x300/f3f4f6/9ca3af?text=Gadget`). Di frontend B2C, deteksi URL placeholder eksternal tersebut (atau `images.length === 0`) agar UI memakai `DEFAULT_PRODUCT_SVG` (zero-network) dan OpenGraph memakai aset statis `/og-product-default.jpg` tanpa bergantung pada layanan pihak ketiga `placehold.co`.

---

## 3. Polymorphic Social Share & Atribusi UTM (`@larisin/utils`)

Fitur berbagi produk pada PDP mengikuti pola polimorfik standar Shopee/Tokopedia 2026: memisahkan logika URL/pesan di **`@larisin/utils`** dan lapisan antarmuka (Native Share / Dialog Desktop / Bottom Sheet Mobile) di **`@larisin/ui`**.

### 3.1 Helper Domain (`@larisin/utils`)

1. **`resolveCanonicalShareUrl({ path, publicOrigin })`**:
   - Membentuk URL kanonis deterministik (`/products/${product.slug}`) menggunakan `publicOrigin` dari Server Component agar bebas *React 19 Hydration Mismatch*.
   - Membersihkan seluruh parameter `utm_*` lama sebelum menyuntikkan atribusi baru.
2. **`buildShareUrlWithUtm(canonicalUrl, source, slug)`**:
   - Menyuntikkan parameter analitik standar berikut:

| Parameter UTM | Nilai Standar Produk | Keterangan |
| --- | --- | --- |
| `utm_source` | `whatsapp`, `telegram`, `facebook`, `x`, `copylink`, `native`, `qr_code` | Kanal distribusi tujuan |
| `utm_medium` | `social-share` | Medium pemasaran sosial |
| `utm_campaign` | `product_share` | Nama kampanye analitik khusus PDP |
| `utm_content` | `${product.slug}` | Identitas produk spesifik (contoh: `iphone-16-pro-max`) |

3. **`formatShareMessage(payload, platform)`**:
   - Merakit pesan persuasi dari `product.name`, `product.finalPrice` (format Rupiah), persentase diskon (jika `discountPercent > 0`), dan `product.shopName`.
   - Contoh format WhatsApp: `*${product.name}* — Rp ${formattedPrice} (Hemat ${discountPercent}%) di *${product.shopName}*`.

### 3.2 Kanal Berbagi & Offline-First QR Code PNG

```mermaid
flowchart TD
    Btn["Tombol Bagikan di PDP"] --> Check{"Dukungan Mobile Native Share?"}
    Check -->|"User Pilih Native"| Native["navigator.share({ title, text, urlWithUtm })"]
    Check -->|"Modal / Desktop / Bottom Sheet"| Modal["Share Dialog (createPortal ke document.body)"]
    Modal --> WA["WhatsApp Intent (api.whatsapp.com/send)"]
    Modal --> TG["Telegram Intent (t.me/share/url)"]
    Modal --> FB["Facebook Sharer (facebook.com/sharer)"]
    Modal --> X["X / Twitter Intent (twitter.com/intent/tweet)"]
    Modal --> Copy["Salin Tautan (Clipboard API + Toast 'Tersalin!')"]
    Modal --> QR["Offline QR Code (qrcode.react) -> Export Canvas PNG"]
```

- **WhatsApp**: `https://api.whatsapp.com/send?text=${encodeURIComponent(message + '\n' + urlWithUtm)}`
- **Telegram**: `https://t.me/share/url?url=${encodeURIComponent(urlWithUtm)}&text=${encodeURIComponent(message)}`
- **Facebook**: `https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(urlWithUtm)}`
- **X (Twitter)**: `https://twitter.com/intent/tweet?url=${encodeURIComponent(urlWithUtm)}&text=${encodeURIComponent(message)}`
- **Offline QR Code PNG**: Render QR Code secara lokal menggunakan `qrcode.react` (nol panggilan API pihak ketiga) dengan URL ber-UTM `utm_source=qr_code&utm_campaign=product_share`. Tombol **"Simpan QR (PNG)"** merender bingkai kartu produk + QR ke `<canvas>` lokal lalu mengunduh file `.png` via `canvas.toDataURL('image/png')`.

---

## 4. Zero-Network Inline SVG Fallbacks (Khusus UI Browser)

Untuk mencegah *broken image icon* saat koneksi lambat atau file MinIO terhapus, komponen `SafeImage` menggunakan data URI SVG lokal yang tidak memerlukan permintaan jaringan tambahan:

| Konstanta Fallback | Konteks Penggunaan | Rasio / Dimensi Default | Aturan Pemakaian |
| --- | --- | --- | --- |
| **`DEFAULT_PRODUCT_SVG`** | Kartu produk, galeri PDP, pratinjau share modal, kartu wishlist | `1:1` (`300×300`) | **Hanya di UI (`<img>` / `SafeImage`)** — dilarang di `og:image` |
| **`DEFAULT_BANNER_SVG`** | Thumbnail banner admin/vendor atau fallback visual banner rusak | `16:6` / `2:1` | **Hanya di UI (`<img>` / `SafeImage`)** — dilarang di `og:image` |

```typescript
export const DEFAULT_PRODUCT_SVG =
  'data:image/svg+xml;utf8,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 300"><rect width="300" height="300" fill="#f1f5f9"/><text x="50%" y="50%" dominant-baseline="middle" text-anchor="middle" fill="#94a3b8" font-family="sans-serif" font-size="16">Produk Larisin</text></svg>',
  );

export const DEFAULT_BANNER_SVG =
  'data:image/svg+xml;utf8,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 600"><rect width="1600" height="600" fill="#e2e8f0"/><text x="50%" y="50%" dominant-baseline="middle" text-anchor="middle" fill="#64748b" font-family="sans-serif" font-size="36">Promo Larisin</text></svg>',
  );
```

---

## Tautan Terkait

- UX Katalog, Hero Carousel & PDP Storefront: [b2c-catalog-and-pdp-ux.md](./b2c-catalog-and-pdp-ux.md)
- Alur Media Produk & Banner: [product-and-banner-media.md](../20-business-flows/product-and-banner-media.md)
- Referensi API Produk & Slug: [products-and-search.md](../30-api-reference/products-and-search.md)
- ADR Media Terpisah & Smart Aspect Hero: [ADR-0006](../90-decisions/ADR-0006-decoupled-media-upload-and-smart-aspect-hero.md)
