---
title: "Integrasi Storefront B2C: Katalog, Hero Banner, Pencarian & PDP"
module: product-catalog-module
doc_type: how-to
status: stable
owner: "@team-catalog"
last_reviewed: 2026-12-05
source_of_truth:
  - src/modules/product-catalog/controller/product-catalog.controller.ts
  - src/modules/product-catalog/controller/category.controller.ts
  - src/modules/product-catalog/controller/banner.controller.ts
  - src/modules/product-catalog/service/product-catalog.service.ts
  - src/modules/product-catalog/service/banner.service.ts
  - src/modules/product-catalog/presenter/product.presenter.ts
  - src/modules/wishlist/service/wishlist.service.ts
---

# Integrasi Storefront B2C: Katalog, Hero Banner, Pencarian & PDP

Panduan ini menjelaskan pola integrasi resmi untuk aplikasi **Next.js 16 Storefront B2C** (`apps/storefront`, port `:3000`) saat mengonsumsi endpoint publik `product-catalog-module` (`GET /api/v1/banners`, `GET /api/v1/categories`, `GET /api/v1/products`, `GET /api/v1/products/search`, dan `GET /api/v1/products/by-slug/:slug`).

---

## 1. Homepage Hero Banner Carousel (ISR, Smart Aspect-Aware & Resilience)

### 1.1 Strategi Fetching & ISR (`revalidate = 60`)

Halaman beranda (`apps/storefront/src/app/page.tsx`) mengambil banner aktif langsung dari sisi server dengan **Incremental Static Regeneration (ISR)** selama 60 detik agar selaras dengan `cachedActiveBanners` TTL 60 detik di `BannersService`:

```typescript
// apps/storefront/src/app/page.tsx
export const revalidate = 60;

async function fetchHeroBanners() {
  const res = await fetch(`${process.env.API_INTERNAL_URL}/api/v1/banners`, {
    next: { revalidate: 60 },
  });
  if (!res.ok) return [];
  const envelope = await res.json();
  // Endpoint tanpa query pagination mengembalikan Banner[] di dalam envelope.data
  return Array.isArray(envelope?.data) ? envelope.data : [];
}
```

### 1.2 Smart Aspect-Aware Rendering (`resolveBannerFitMode`)

Kontainer Hero Carousel wajib memakai rasio responsif **`aspect-[2/1]`** (mobile) dan **`md:aspect-[16/6]`** (desktop) di atas permukaan netral **`bg-slate-200`** untuk mencegah *Cumulative Layout Shift (CLS)*. Karena tim marketing terkadang mengunggah gambar rasio `16:9` atau `4:3`, frontend wajib menghitung rasio natural gambar lewat helper `resolveBannerFitMode`:

```typescript
export type BannerFitMode = 'cover' | 'contain-blur';

export function resolveBannerFitMode(
  naturalWidth: number,
  naturalHeight: number,
  targetAspectRatio: number, // Desktop 16/6 (~2.667), Mobile 2/1 (2.0)
): BannerFitMode {
  if (!naturalWidth || !naturalHeight) return 'cover';
  const actualRatio = naturalWidth / naturalHeight;
  const deviation = Math.abs(actualRatio - targetAspectRatio) / targetAspectRatio;

  // Ambang toleransi 10%: jika selisih <= 10% gunakan full-fill object-cover
  // Jika > 10%, tampilkan utuh (object-contain) + ambient blur backdrop di atas bg-slate-200
  return deviation <= 0.1 ? 'cover' : 'contain-blur';
}
```

| Kondisi Rasio Gambar | Mode Render | Kelas Tailwind Utama | Tujuan UX |
| --- | --- | --- | --- |
| Selisih rasio `≤ 10%` terhadap target (`16:6` / `2:1`) | `cover` (Full-Fill) | `object-cover object-center` | Banner penuh tanpa ruang kosong |
| Selisih rasio `> 10%` (mis. `16:9` atau gambar kecil) | `contain-blur` (Auto-Fit) | Lapisan belakang `object-cover blur-xl scale-110 opacity-40` + gambar utama `object-contain` di atas `bg-slate-200` | Teks promo tidak terpotong di tepi layar |

### 1.3 Hero Resilience Fallback (3 Slide Statis — Dilarang Return `null`)

Apabila `GET /api/v1/banners` mengembalikan array kosong `[]` (misalnya belum ada promo aktif atau API sedang gangguan), komponen `HeroSection` **dilarang mengembalikan `null`** karena akan membuat halaman melonjak (*layout collapse* / CLS tinggi). Render **3 slide fallback interaktif** dengan tinggi kontainer identik (`aspect-[2/1] md:aspect-[16/6]`):

| Urutan Slide | Pesan Utama Fallback | Target CTA (Zero-404) |
| --- | --- | --- |
| Slide 1 | Jaminan Keaslian 100% & Garansi Resmi | `/shop` |
| Slide 2 | Official Store & Verified Vendors | `/shop?category=elektronik-gadget` |
| Slide 3 | Penawaran Diskon Setiap Hari | `/shop?productType=_deals` |

### 1.4 Pelacakan Klik CTR & Navigasi Zero-404

Saat pengguna mengklik slide banner, kirim sinyal klik ke endpoint kanonik `POST /api/v1/banners/:id/click` (mengembalikan `204 No Content`) menggunakan **3 lapis fallback** agar sinyal tetap terkirim meskipun browser segera berpindah rute:

```mermaid
flowchart LR
    Click["Pengguna Klik Banner"] --> Step1["1. navigator.sendBeacon (POST /api/v1/banners/:id/click)"]
    Step1 -->|"Didukung & true"| Nav["Sanitasi clickUrl & Navigasi Zero-404"]
    Step1 -->|"Gagal / Tidak Didukung"| Step2["2. fetch POST { keepalive: true }"]
    Step2 -->|"Gagal"| Step3["3. Fallback PATCH /api/v1/banners/:id/click"]
    Step2 --> Nav
    Step3 --> Nav
```

> [!TIP]
> Gunakan selalu rute kanonik `/api/v1/banners/:id/click` (tier rate limit `mutation` **90 req/60s**) — **bukan** alias `/api/v1/promos/:id/click` yang terkena tier `transactional_write` **30 req/60s** pada `ApiRateLimitGuard`.

**Aturan Navigasi Zero-404**:

1. Jika `clickUrl` dimulai dengan `https://` atau `http://` (domain eksternal valid), buka tab baru dengan `window.open(url, '_blank', 'noopener,noreferrer')`.
2. Jika `clickUrl` berupa rute internal valid (`/products/:slug`, `/product/:slug`, `/shop?...`, `/promo`), lakukan `router.push(normalizedPath)`.
3. Jika `clickUrl` mengandung slug kampanye lama atau tidak dikenal, normalizer mengarahkan ke `/promo` atau `/shop` — **tidak pernah** membiarkan klik banner berujung layar 404.

---

## 2. Kebijakan Eksklusivitas Kanal Web & Discovery Katalog

### 2.1 Web Channel Exclusivity (Tidak Ada Flash Sale di Beranda Web)

Sesuai [ADR-0004](../90-decisions/ADR-0004-mobile-only-flash-sale-and-web-promo-exclusivity.md), **beranda Web Storefront B2C tidak menampilkan seksi Flash Sale maupun timer countdown kilat** (eksklusif aplikasi mobile). Beranda Web menyajikan kurasi berikut melalui `GET /api/v1/products`:

| Seksi Halaman Web | Query Parameter Backend | Aturan Urutan Backend |
| --- | --- | --- |
| **Featured Products** | `GET /api/v1/products?productType=_featured_products&limit=10` | `totalSold DESC` |
| **Trending Products** | `GET /api/v1/products?productType=_trending_products&limit=10` | `ratingScore DESC`, `totalSold DESC`, `createdAt DESC` |
| **New Arrivals** | `GET /api/v1/products?productType=_new_arrivals&limit=10` | `createdAt DESC` |
| **Halaman Khusus `/promo`** | `GET /api/v1/products?productType=_deals&page=1&limit=20` | `discountPercent > 0`, `discountPercent DESC` |

### 2.2 Tokopedia-Style Category Mega Menu

Ambil hierarki kategori menggunakan **`GET /api/v1/categories?tree=true`** (atau alias kanonik `GET /api/v1/categories/tree`), bukan `GET /api/v1/categories` tanpa parameter (karena mode datar hanya menyertakan 1 level anak dan mencampur semua kategori induk serta anak).

- Render **Level 1** (`parentId === null`) di panel kiri Mega Menu.
- Saat hover/klik Level 1, render **Level 2** (`category.children`) dan **Level 3** (`child.children`) di panel kanan sebagai tautan `/shop?category=${slug}`.
- Backend `ProductCatalogService.resolveCategoryIds()` (`SYNC-03 FIXED`) secara otomatis memperluas kategori induk hingga **3 level hierarki (`L1 → L2 → L3`)** secara selaras dengan `CategoriesService.getTree()`, sehingga memilih kategori induk Level 1 di Mega Menu turut menarik seluruh produk pada anak Level 2 maupun cucu Level 3.

---

## 3. Pencarian Autocomplete (Debounced 300ms)

Kotak pencarian header memanggil **`GET /api/v1/products/search?q=<keyword>&limit=8`** (Web dapat menyesuaikan `limit` antara `5`–`8`, maks backend `50`) dengan pola berikut:

1. **Debounce 300ms**: Jangan memicu request pada setiap penekanan tombol.
2. **Minimal 2 Karakter Tersanitasi**: Terapkan `sanitizeSearchQuery()` sebelum mengecek ambang dua karakter dan sebelum request. Input simbol murni seperti `<>` menjadi query kosong sehingga dropdown tidak menampilkan hasil stale atau state kosong palsu.
3. **Cancel In-Flight Request**: Gunakan `AbortController` atau `signal` bawaan TanStack Query agar hasil ketikan lama tidak menimpa ketikan terbaru.
4. **Halaman Hasil Pencarian (`/shop?search=...`)**: Saat pengguna menekan Enter, arahkan ke `/shop?search=<encoded>` yang memanggil `GET /api/v1/products?search=<keyword>&page=1&limit=20`.

> [!NOTE]
> Pencarian saat ini menggunakan PostgreSQL `ILIKE` (*case-insensitive substring*) pada kolom `name` dan `description` (lihat [ADR-0003](../90-decisions/ADR-0003-ilike-search-and-tsvector-schema-placeholder.md)). Mulai Wave 2 (`HARDEN-BE-04`), endpoint `/products/search` diurutkan deterministik (`totalSold DESC, ratingScore DESC, createdAt DESC`), hanya mengambil 1 gambar utama (`images: { take: 1, orderBy: { createdAt: 'asc' } }`), tidak melakukan over-fetch `variants` (`toPublicProduct()` tetap mengembalikan `variants: []`), membatasi `q <= 100` karakter, dan mengamankan `limit <= 50` via `parseSafePositiveInt()`.

---

## 4. Product Detail Page (PDP) & Selektor Varian Dinamis

### 4.1 Fetching PDP (`/products/[slug]`)

Halaman PDP mengambil detail produk melalui **`GET /api/v1/products/by-slug/:slug`** (produk nonaktif atau *soft-deleted* otomatis mengembalikan `404 PRODUCT_NOT_FOUND` untuk pembeli publik). Untuk rekomendasi di bagian bawah halaman, panggil **`GET /api/v1/products/:id/related?limit=8`**.

Deskripsi HTML produk harus dirender melalui `sanitizeProductHtml()` di `apps/storefront/src/lib/sanitizeHtml.ts`. Tokenizer allowlist yang sama dipakai pada backend dan berjalan identik di Node.js SSR maupun browser; jangan memakai `DOMParser` atau memasukkan deskripsi mentah ke `dangerouslySetInnerHTML`.

### 4.2 Kalkulasi Harga, Diskon & Selektor Varian (`variantTypes` + `variants`)

Objek `MappedProduct` dari `ProductPresenter` (`toPublicProduct()`) sudah menyediakan `basePrice`, `finalPrice`, `discountPercent`, `imageUrl`, `badges`, `variantTypes`, dan `variants`:

```typescript
interface SelectedVariantResult {
  effectivePrice: number;
  effectiveFinalPrice: number;
  effectiveStock: number;
  selectedVariantId?: string;
}

export function resolveVariantSelection(
  product: MappedProduct,
  selectedAttributes: Record<string, string>,
): SelectedVariantResult {
  const discount = Number(product.discountPercent) || 0;
  const base = Number(product.basePrice ?? product.price) || 0;

  if (!product.variants?.length) {
    return {
      effectivePrice: base,
      effectiveFinalPrice: Math.round(base - (base * discount) / 100),
      effectiveStock: Number(product.stock) || 0,
    };
  }

  const matched = product.variants.find((variant) => {
    const attrs = (variant.attributes ?? {}) as Record<string, string>;
    return Object.entries(selectedAttributes).every(
      ([key, val]) => attrs[key] === val,
    );
  });

  const offset = matched ? Number(matched.priceOffset) || 0 : 0;
  const effectivePrice = base + offset;
  return {
    effectivePrice,
    effectiveFinalPrice: Math.round(effectivePrice - (effectivePrice * discount) / 100),
    effectiveStock: matched ? Number(matched.stock) || 0 : Number(product.stock) || 0,
    selectedVariantId: matched?.id,
  };
}
```

> [!WARNING] Implementation Note
> Perhatikan tipe kolom `price` dan `priceOffset` dari PostgreSQL/Prisma: nilai mentah `Decimal` dapat hadir sebagai `string` di JSON (misalnya `"24999000"`). Selalu konversi melalui `Number(...)` atau gunakan `basePrice` & `finalPrice` hasil `toPublicProduct()` sebelum melakukan aritmetika atau `Intl.NumberFormat('id-ID')`.

### 4.3 Tampilan Rating Kondisional & Metrik Terjual

Jangan menampilkan angka `0.0` atau bintang kosong yang menyesatkan ketika produk belum memiliki ulasan:

- Jika **`product.reviewCount === 0`** → tampilkan label netral **`"Belum ada ulasan"`**.
- Jika **`product.reviewCount > 0`** → tampilkan bintang + `product.rating.toFixed(1)` + `(${product.reviewCount} ulasan)`.
- Tampilkan metrik terjual **`product.totalSold`** (atau alias `product.sold` dari presenter) secara terpisah, misalnya `"Terjual 120+"`, agar produk baru dengan penjualan bagus tetap kredibel meski belum diulas.

---

## 5. Integrasi Wishlist Batch Hydration (`isProductPurchasable`)

Saat pembeli sudah login, halaman katalog dan PDP menampilkan status tombol *Love* (Wishlist) tanpa memicu N+1 request:

1. **Sinkronisasi Ringan ID Wishlist**: Panggil `GET /api/v1/wishlist/product-ids` sekali setelah login untuk mengisi `Set<string>` di React Query.
2. **Halaman Daftar Wishlist**: `GET /api/v1/wishlist` di backend memanggil `PRODUCT_CONTRACT.getPublicProductsBatch()` yang sengaja tetap mengembalikan produk nonaktif/*soft-deleted*, lalu menandai flag `isAvailable` memakai pure helper **`isProductPurchasable(product)`** (`Boolean(product && product.isActive && !product.deletedAt)`).
3. **UX Item Tidak Tersedia**: Jika `item.isAvailable === false`, tetap tampilkan kartu produk secara redup (*grayscale*) dengan badge **"Produk Tidak Tersedia"** dan nonaktifkan tombol *"Tambah ke Keranjang"*, sementara tombol *"Hapus dari Wishlist"* tetap aktif.

---

## 6. Pola Ketahanan UI Frontend (`SafeImage` & Cache Isolation)

### 6.1 `SafeImage` dengan Guard DOM3 `node.complete`

Pada React 19 + Next.js 16 SSR/Hydration, gambar yang sudah selesai dimuat dari cache browser sebelum JavaScript terhidrasi tidak lagi menembakkan event `onLoad` maupun `onError`. Komponen `SafeImage` wajib memasang callback ref untuk memeriksa status DOM secara sinkron:

```tsx
const handleImageRef = useCallback(
  (node: HTMLImageElement | null) => {
    if (!node) return;
    // DOM3 guard: deteksi gambar gagal muat sebelum hydration selesai
    if (node.complete && node.naturalWidth === 0) {
      setHasError(true);
    }
  },
  [],
);
```

Saat `hasError === true`, alihkan `src` ke inline SVG fallback (`DEFAULT_PRODUCT_SVG` atau `DEFAULT_BANNER_SVG`) — lihat detailnya pada [B2C SEO, OpenGraph & Social Sharing](./b2c-seo-og-and-social-sharing.md).

### 6.2 Isolasi Cache Publik pada Event `larisin:auth-reset`

Ketika pengguna melakukan *logout* atau sesi refresh token kedaluwarsa, sistem auth memancarkan custom event browser **`larisin:auth-reset`**. Handler React Query **tidak boleh** memanggil `queryClient.clear()` secara membabi buta karena akan menghapus cache katalog publik yang masih valid dan memicu banjir request ulang.

```typescript
window.addEventListener('larisin:auth-reset', () => {
  // Hapus HANYA query privat yang bergantung pada sesi user
  queryClient.removeQueries({ queryKey: ['wishlist'] });
  queryClient.removeQueries({ queryKey: ['cart'] });
  queryClient.removeQueries({ queryKey: ['user-profile'] });

  // Pertahankan cache publik agar transisi logout mulus tanpa flicker:
  // queryKey: ['categories'], ['banners'], ['products'] TETAP DIPERTAHANKAN
});
```

---

## Tautan Terkait

- Referensi API Produk & Pencarian: [products-and-search.md](../30-api-reference/products-and-search.md)
- Referensi API Kategori: [categories.md](../30-api-reference/categories.md)
- Referensi API Banner & Promo: [banners-and-promos.md](../30-api-reference/banners-and-promos.md)
- SEO, OpenGraph & Social Sharing PDP: [b2c-seo-og-and-social-sharing.md](./b2c-seo-og-and-social-sharing.md)
- Kebijakan Mobile-Only Flash Sale: [ADR-0004](../90-decisions/ADR-0004-mobile-only-flash-sale-and-web-promo-exclusivity.md)
