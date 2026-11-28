---
title: "Integrasi Mobile React Native: Katalog, PDP & Mobile-Only Flash Sale"
module: product-catalog-module
doc_type: how-to
status: stable
owner: "@team-catalog"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/product-catalog/controller/product-catalog.controller.ts
  - src/modules/product-catalog/controller/category.controller.ts
  - src/modules/product-catalog/controller/banner.controller.ts
  - src/modules/product-catalog/service/product-catalog.service.ts
  - src/modules/product-catalog/presenter/product.presenter.ts
---

# Integrasi Mobile React Native: Katalog, PDP & Mobile-Only Flash Sale

Panduan ini menjelaskan integrasi aplikasi mobile **`mobile-larisin-code`** (React Native / Expo Router) dengan `product-catalog-module`, dengan penekanan pada kebijakan **Mobile-Only Flash Sale Channel Exclusivity**, eksplorasi kategori mobile, seleksi varian PDP, serta pelacakan klik CTR Hero Banner.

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

1. **Query Data**:

```typescript
// Ambil produk diskon terbesar untuk reel horizontal beranda
const { data } = useQuery({
  queryKey: ['products', 'flash-sale-home'],
  staleTime: 60_000, // 60 detik agar selaras dengan freshness kuota & cache backend
  queryFn: async () => {
    const res = await mobileApi.get('/api/v1/products', {
      params: { productType: '_deals', sort: 'discount_desc', page: 1, limit: 10 },
    });
    return res.data?.data ?? [];
  },
});
```

2. **Elemen Visual Wajib**:
   - **Live Countdown Timer**: Menghitung mundur blok sesi 3 jam berjalan (`JJ : MM : DD`).
   - **Horizontal Product Reel**: Kartu produk menampilkan `imageUrl` (fallback lokal jika gagal muat), badge diskon **`-${discountPercent}%`** (sorot utama untuk `discountPercent ≥ 10`), harga coret `basePrice`, harga akhir `finalPrice`, dan **Stock Progress Meter** (indikator kuota seperti `"Segera Habis"` saat `stock <= 5`).
   - **CTA *"Lihat Semua"***: Mengarahkan langsung ke `/flash-sale`.

### 2.2 Layar Khusus Flash Sale (`app/flash-sale/index.tsx`)

- **Navigasi Tab Sesi**:
  1. *Sedang Berjalan* (dengan hitung mundur aktif).
  2. *18:00 WIB Akan Datang*.
  3. *21:00 WIB Besok*.
- **Filter Kategori Cepat**: Chip horizontal dari `GET /api/v1/categories/tree` yang menambahkan parameter `categoryId` ke query `GET /api/v1/products?productType=_deals&sort=discount_desc&categoryId=<id>`.
- **Grid 2 Kolom Adaptif**: Menggunakan `FlatList` (`numColumns={2}`) dengan *infinite scroll* (`meta.page < meta.totalPages`) dan CTA **"Beli Sekarang"**.

> [!WARNING] Implementation Note
> Backend `product-catalog-module` saat ini **belum memiliki tabel sesi jadwal Flash Sale terpisah** (`flash_sale_sessions` / kuota kampanye per sesi waktu). Sesi waktu (`Sedang Berjalan`, `18:00 WIB`, `21:00 WIB`) dikelola di lapisan UI mobile, sedangkan harga promo dan stok bersumber langsung dari kolom `products.discountPercent` dan `products.stock`.

---

## 3. Kategori Mobile, Pencarian & PDP Varian

### 3.1 Eksplorasi Kategori & Pencarian

- **Kategori Induk & Sub-Kategori**: Panggil **`GET /api/v1/categories/tree`** (`staleTime: 5 * 60_000`) untuk merender chip kategori utama di beranda dan akordion 2–3 level pada tab Kategori.
- **Autocomplete Pencarian**: Gunakan debounce **300ms** ke `GET /api/v1/products/search?q=<keyword>&limit=10` (minimal 2 karakter).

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
3. **Pelacakan Klik CTR (*Fire-and-Forget*)**:

```typescript
export function trackMobileBannerClick(bannerId: string): void {
  // Gunakan endpoint kanonik /banners/:id/click (90 req/60s), jangan /promos/:id/click (30 req/60s)
  mobileApi.post(`/api/v1/banners/${bannerId}/click`).catch(() => {
    // Silent ignore — jangan pernah memblokir navigasi pengguna ke halaman tujuan
  });
}
```

4. **Deep-Link Mapping dari `clickUrl`**:

| Pola `banner.clickUrl` | Tujuan Navigasi Expo Router |
| --- | --- |
| `/products/:slug` atau `/product/:slug` | `/product/[slug]` |
| `/shop?category=:slug` | `/category/[slug]` atau tab Katalog dengan filter kategori |
| `/shop?productType=_deals` atau `/promo` | `/flash-sale` |
| URL Eksternal (`https://...`) | Buka dengan `Linking.openURL(url)` setelah validasi skema `https:` |

---

## Tautan Terkait

- Alur Flash Sale & Diskon: [flash-sale-and-discounts.md](../20-business-flows/flash-sale-and-discounts.md)
- Referensi API Produk & Deals: [products-and-search.md](../30-api-reference/products-and-search.md)
- Referensi API Banner & CTR: [banners-and-promos.md](../30-api-reference/banners-and-promos.md)
- ADR Eksklusivitas Kanal Mobile-Only Flash Sale: [ADR-0004](../90-decisions/ADR-0004-mobile-only-flash-sale-and-web-promo-exclusivity.md)
