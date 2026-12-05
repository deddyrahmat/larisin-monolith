---
title: "Integrasi Mobile React Native: Katalog, Pencarian & Filter (Shopee 2026), PDP & Mobile-Only Flash Sale"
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
  - src/modules/product-catalog/domain/catalog-query.policy.ts
  - src/modules/product-catalog/presenter/product.presenter.ts
---

# Integrasi Mobile React Native: Katalog, Pencarian & Filter (Shopee 2026), PDP & Mobile-Only Flash Sale

Panduan ini menjelaskan integrasi aktual aplikasi mobile **`mobile-larisin-code`** (Expo SDK 58 / React Native 0.88 / Expo Router + TanStack Query + `FlashList` v2) dengan `product-catalog-module`, mencakup **Mobile-Only Flash Sale**, **Pencarian & Multi-Filter Shopee Mobile 2026 (`src/features/search`)**, **PDP**, serta **Hero Banner & Pelacakan CTR**.

---

## 1. Kebijakan Kanal Eksklusif (*Mobile-Only Flash Sale*)

Sesuai [ADR-0004](../90-decisions/ADR-0004-mobile-only-flash-sale-and-web-promo-exclusivity.md) dan kebijakan kanal e-commerce Larisin 2026:

- **Flash Sale Berbatas Waktu (Countdown Kilat)** hanya aktif dan ditampilkan di aplikasi mobile **`mobile-larisin-code`** (komponen beranda `FlashSaleSection.tsx` dan layar khusus `app/flash-sale/index.tsx`).
- **Web Storefront B2C** tidak menampilkan seksi Flash Sale di halaman utama (hanya menawarkan halaman `/promo` tanpa timer urgensi).
- **Sumber Data Backend Terpadu**: Kedua kanal tetap memakai API katalog yang sama (`GET /api/v1/products?productType=_deals&sort=discount_desc`) tanpa perlu endpoint atau skema database terpisah.

| Atribut Promosi | Kriteria Backend (`MappedProduct`) | Presentasi di Mobile App |
| --- | --- | --- |
| Daftar Kandidat Deals | `productType=_deals` (`discountPercent > 0`, `isActive: true`, `deletedAt: null`) terurut `discountPercent DESC` | Dirender pada `FlashSaleSection` & `app/flash-sale/index.tsx` |
| Flag `isFlashSale` | Otomatis `true` dari `ProductCatalogService` saat `productType=_deals` atau `sort=discount_desc` dan `discountPercent > 0` | Memicu tampilan badge Flash Sale |
| Badge Diskon Agresif | `discountPercent ≥ 10` (tier Flash Sale Eksklusif) | Badge merah `-XX%`, harga coret (*strikethrough*) `basePrice`, dan harga akhir `finalPrice` |

---

## 2. Implementasi Komponen Flash Sale Mobile

### 2.1 Seksi Beranda (`FlashSaleSection.tsx`)

1. **Query Data (`src/features/catalog/api/catalog.api.ts`)**:

```typescript
// Menggunakan helper http terpusat (@/core/http) dengan unwrap envelope otomatis & Zod safeParse
export async function getProductsFeed(
  params: GetProductsParams,
  signal?: AbortSignal,
): Promise<Paginated<ProductDto>> {
  const result = await http.getPaginated<unknown>('/products', { params, signal });
  // Validasi setiap item melalui productDtoSchema.safeParse(item)
  return { items: parsedItems, meta: result.meta };
}

// Contoh query Flash Sale beranda:
// getProductsFeed({ productType: '_deals', sort: 'discount_desc', page: 1, limit: 10 }, signal)
```

2. **Elemen Visual Wajib & Konfigurasi Mode**:
   - **Live Countdown Timer**: Menghitung mundur blok sesi 3 jam berjalan (`JJ : MM : DD`) berbasis jam server tersinkronisasi (`getSyncedServerNowMs()`), dikontrol oleh `EXPO_PUBLIC_FLASH_SALE_MODE` (`disabled` | `dummy` | `live`). Bila tidak aktif/kosong, slot otomatis digantikan strip *"Penawaran Spesial Hari Ini"* tanpa ruang kosong.
   - **Horizontal Product Reel**: Kartu produk (`ProductCard`) menampilkan `imageUrl` (`expo-image` dengan `recyclingKey={item.id}` + fallback error berbasis URL), badge diskon **`-${discountPercent}%`** (sorot utama untuk `discountPercent ≥ 10`), harga coret `basePrice`, harga akhir `finalPrice`, dan **Stock Progress Meter** (indikator kuota seperti `"Segera Habis"` saat `stock <= 5`).
   - **CTA *"Lihat Semua"***: Mengarahkan langsung ke `/flash-sale`.

### 2.2 Layar Khusus Flash Sale (`src/app/flash-sale/index.tsx` → `FlashSaleScreen`)

- **Navigasi Tab Sesi**:
  1. *Sedang Berjalan* (dengan hitung mundur aktif).
  2. *18:00 WIB Akan Datang*.
  3. *21:00 WIB Besok*.
- **Filter Kategori Cepat**: Chip horizontal dari `GET /api/v1/categories/tree` yang menambahkan parameter kategori ke query `GET /api/v1/products?productType=_deals&sort=discount_desc&categorySlug=<slug>`.
- **Adaptive Grid Shopee (`ListContainer` / `FlashList` v2)**: Menggunakan grid adaptif (`2` kolom HP / `3` Foldable / `4` Tablet via `useResponsiveLayout()`) dengan *infinite scroll* dibatasi `meta.page < meta.totalPages && meta.page < MAX_CATALOG_PAGE` (`10_000`) agar selaras dengan `@Max(10_000)` pada `FindProductsDto`.

> [!WARNING] Implementation Note
> Backend `product-catalog-module` saat ini **belum memiliki tabel sesi jadwal Flash Sale terpisah** (`flash_sale_sessions` / kuota kampanye per sesi waktu). Sesi waktu (`Sedang Berjalan`, `18:00 WIB`, `21:00 WIB`) dikelola di lapisan UI mobile, sedangkan harga promo dan stok bersumber langsung dari kolom `products.discountPercent` dan `products.stock`.

---

## 3. Pencarian, Multi-Filter Shopee 2026 & PDP Varian

### 3.1 Eksplorasi Kategori, Pencarian & Multi-Filter (`src/features/search`)

Modul `src/features/search` di `mobile-larisin-code` mengonsumsi 3 endpoint backend dengan sinkronisasi penuh terhadap kontrak `FindProductsDto`, `CategoriesController`, dan `ProductCatalogService`:

| Endpoint Backend | Penggunaan di Mobile (`search.api.ts`) | Kontrak Guard & Optimasi Terverifikasi |
| --- | --- | --- |
| **`GET /api/v1/products`** | `getFilteredProducts(params, signal)` via `http.getPaginated` | Meneruskan `search` (≤ 100 char), `categorySlug` (expand 3 level di backend), `shopId`, `minPrice`/`maxPrice` (`0..1_000_000_000`), `minRating` (`3..5`), `inStock`, `hasDiscount`, `productType`, `sort` (`latest`, `popular`, `rating`, `price_asc`, `price_desc`, `discount_desc`, `discount_asc`), `page` (guard `MAX_CATALOG_PAGE = 10_000`), `limit: 20`. |
| **`GET /api/v1/products/search`** | `getSearchSuggestions(q, 8, signal)` | Debounce **300ms**, minimal **2 karakter tersanitasi**, `limit=8` (maks backend `50`), tanpa over-fetch `variants` (`HARDEN-BE-04`), ranking deterministik (`totalSold DESC, ratingScore DESC, createdAt DESC`). |
| **`GET /api/v1/categories/tree`** | `getCategoryTree(signal)` (`staleTime: 5 menit`) | Merender pohon kategori **3 level** (`L1 → L2 → L3`) pada `FilterCategorySection` / `FilterCategorySubTree` (mencocokkan `slug` maupun `id`) dan seksi *Jelajahi Kategori* pada Mode Discovery. |

**Pola Arsitektur & Ketahanan Klien Mobile (`mobile-larisin-code`):**
- **URL Route sebagai Single Source of Truth**: Rute `/search?...` menormalkan parameter kanonis (`search`, `category`, `sort`, `minPrice`, `maxPrice`, `minRating`, `inStock`, `hasDiscount`, `productType`, `shopId`) serta membersihkan alias lama (`q`, `categorySlug`, `categoryId`) dan nilai harga di luar batas `Rp 1.000.000.000`.
- **Separation of Overlays**: Multi-attribute filter memakai **Right-Side Slide Drawer (`<SideDrawer />`)** dengan draft terisolasi hingga tombol **Pakai** ditekan; `<BottomSheet />` tetap didedikasikan khusus untuk *single-task quick picker* (Varian, Kurir, Voucher).
- **`AbortSignal` & `CanceledError` Preservation**: Interceptor `src/core/http/client.ts` meneruskan `ERR_CANCELED` sebagai pembatalan (bukan `ApiError` jaringan) sehingga ketikan cepat atau pergantian filter tidak pernah memicu error *"Koneksi Internet Terputus"*.
- **Zero-CLS Transition & Pagination Guard**: Menggunakan `placeholderData: keepPreviousData` (grid meredup `opacity: 0.65` + pill melayang *"Memperbarui hasil..."*), menahan `fetchNextPage()` selama `isPlaceholderData === true`, auto *scroll-to-top* saat `filterSignature` berubah, serta pemulihan satu ketukan *"Atur Ulang Filter"* saat backend mengembalikan HTTP `400`.
- **Focus-Aware Android Back Navigation**: `useSearchBackHandler` (`useFocusEffect`) membatalkan mode edit query tanpa keluar dari hasil pencarian dan tidak pernah membajak tombol Back pada PDP atau ketika `SideDrawer` terbuka.

### 3.2 PDP Mobile & Bottom Sheet Seleksi Varian

- Ambil detail produk melalui **`GET /api/v1/products/by-slug/:slug`** (atau `GET /api/v1/products/:id` bila navigasi berasal dari ID produk di keranjang/pesanan).
- Ambil rekomendasi produk terkait via **`GET /api/v1/products/:id/related?limit=6`**.
- **Seleksi Varian (`variantTypes` & `variants`)**:
  - Render *Bottom Sheet* pemilih kombinasi atribut (mis. `Warna` + `Kapasitas`).
  - Hitung harga efektif menggunakan `Number(product.basePrice) + Number(matchedVariant.priceOffset)` dan terapkan `discountPercent` sebelum memformat Rupiah.
  - Nonaktifkan opsi varian yang `stock === 0` dan tampilkan label `"Stok Habis"`.
- **Rating Kondisional**: Jika `reviewCount === 0`, tampilkan `"Belum ada ulasan"`; pisahkan tampilan `totalSold` (`"Terjual X"`).

---

## 4. Hero Banner Mobile (`2:1`) & Pelacakan CTR

1. **Fetching Banner**: Panggil `GET /api/v1/banners` (cache backend 60 detik).
2. **Pemilihan Aset Gambar**: Prioritaskan **`banner.mobileImageUrl`** (rasio `2:1`, ideal `800×400`), dan fallback ke `banner.imageUrl` bila `mobileImageUrl` bernilai `null`.
3. **Pelacakan Klik CTR (*Fire-and-Forget* — `src/features/catalog/api/catalog.api.ts`)**:

```typescript
export async function trackBannerClick(bannerId: string): Promise<void> {
  try {
    // Endpoint kanonik /banners/:id/click mendukung POST & PATCH (tier mutation 90 req/60s);
    // hindari alias /promos/:id/click (tier transactional_write 30 req/60s)
    await http.patch<void>(`/banners/${encodeURIComponent(bannerId)}/click`);
  } catch {
    // Silent ignore — jangan pernah memblokir navigasi pengguna ke halaman tujuan
  }
}
```

4. **Deep-Link Mapping dari `clickUrl`**:

| Pola `banner.clickUrl` | Tujuan Navigasi Expo Router |
| --- | --- |
| `/products/:slug` atau `/product/:slug` | `/product/[id]` (atau lookup slug pada PDP) |
| `/shop?category=:slug` | `/search?category=:slug` |
| `/shop?productType=_deals` atau `/promo` | `/flash-sale` (atau `/search?productType=_deals`) |
| URL Eksternal (`https://...`) | Buka dengan `Linking.openURL(url)` setelah validasi skema `https:` |

---

## Tautan Terkait

- Alur Flash Sale & Diskon: [flash-sale-and-discounts.md](../20-business-flows/flash-sale-and-discounts.md)
- Referensi API Produk & Deals: [products-and-search.md](../30-api-reference/products-and-search.md)
- Referensi API Banner & CTR: [banners-and-promos.md](../30-api-reference/banners-and-promos.md)
- ADR Eksklusivitas Kanal Mobile-Only Flash Sale: [ADR-0004](../90-decisions/ADR-0004-mobile-only-flash-sale-and-web-promo-exclusivity.md)
