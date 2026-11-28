---
title: "ADR-0004: Kebijakan Eksklusivitas Kanal Mobile-Only Flash Sale vs Web /promo"
module: product-catalog-module
doc_type: adr
status: accepted
owner: "@team-catalog"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/product-catalog/service/product-catalog.service.ts
  - src/modules/product-catalog/presenter/product.presenter.ts
  - src/modules/product-catalog/dto/product.dto.ts
---

# ADR-0004: Kebijakan Eksklusivitas Kanal *Mobile-Only Flash Sale* vs Web `/promo`

## Context and Problem Statement

Platform e-commerce Larisin beroperasi pada dua kanal konsumen utama: **Web Storefront B2C** (`apps/storefront`) dan **Aplikasi Mobile React Native** (`mobile-larisin-code`). Tim bisnis membutuhkan strategi *channel differentiation* ala e-commerce Indonesia 2026 untuk mendorong adopsi dan retensi aplikasi mobile melalui fitur **Flash Sale berbatas waktu (countdown kilat)**, sembari menjaga halaman beranda Web Storefront tetap fokus pada eksplorasi katalog (*Featured*, *Trending*, *New Arrivals*, *Category Mega Menu*) dan halaman khusus `/promo`.

Di sisi teknis, tim perlu menentukan apakah kebijakan eksklusivitas kanal ini memerlukan tabel/endpoint backend Flash Sale terpisah atau cukup dilayani oleh kontrak API katalog terpadu dengan pemisahan presentasi di tingkat klien.

---

## Decision Drivers

- **Diferensiasi Konversi Mobile vs Web**: Memberikan insentif kuat bagi pembeli untuk menginstal dan membuka aplikasi mobile melalui pengalaman Flash Sale ber-timer dan *stock progress bar*.
- **Kesederhanaan Backend & Vendor Experience**: Vendor cukup mengisi satu kolom `discountPercent` (0–100%) pada produknya tanpa perlu mengelola dua mekanisme diskon terpisah antara Web dan Mobile.
- **Konsistensi Harga Lintas Kanal**: Harga diskon aktual (`finalPrice`) tetap transparan dan konsisten saat pembeli membuka produk yang sama di Web maupun Mobile.

---

## Considered Options

- **Opsi 1**: Menerapkan **kebijakan kanal di lapisan klien** dengan **API backend katalog terpadu** (`GET /api/v1/products?productType=_deals&sort=discount_desc`), di mana Mobile menampilkan `FlashSaleSection` & layar `/flash-sale` ber-timer sementara beranda Web tidak menampilkan seksi Flash Sale (tetap menyediakan `/promo` standar).
- **Opsi 2**: Menampilkan widget Flash Sale identik beserta countdown agresif di kedua kanal (Web Homepage dan Mobile App).
- **Opsi 3**: Memblokir endpoint `productType=_deals` untuk User-Agent browser Web dan membangun tabel kampanye Flash Sale terpisah sejak fase awal.

---

## Decision Outcome

Opsi terpilih: **Opsi 1**, karena memberikan fleksibilitas bisnis penuh dengan kompleksitas backend minimal: satu sumber data (`products.discountPercent`) secara otomatis melayani halaman `/promo` Web, *Destination Type Selector* Admin, dan pengalaman *Mobile-Only Flash Sale* di React Native.

### Positive Consequences

- Beranda Web B2C tetap bersih, berkinerja tinggi, dan fokus pada navigasi kategori serta kurasi *Featured*/*Trending*, sedangkan aplikasi mobile memiliki daya tarik eksklusif (`FlashSaleSection.tsx` & `app/flash-sale/index.tsx`).
- Vendor tidak dibebani alur pendaftaran manual; produk dengan `discountPercent > 0` otomatis terindeks pada koleksi virtual `_deals` dengan flag `isFlashSale` yang dihitung di `ProductCatalogService` & `toPublicProduct()`.
- Tidak ada duplikasi endpoint maupun divergensi harga antar platform saat checkout di `OrderModule`.

### Negative Consequences

- Karena tidak ada pembatasan sisi server berdasarkan `User-Agent`, halaman `/promo` Web maupun panggilan langsung ke `GET /api/v1/products?productType=_deals` tetap dapat mengakses produk berdiskon dengan harga yang sama (eksklusivitas berada pada UX Flash Sale, bukan pembedaan harga tertutup).
- Sesi jadwal Flash Sale pada aplikasi mobile (`Sedang Berjalan`, `18:00 WIB`, `21:00 WIB`) saat ini bersifat *UI-driven* karena belum ada entitas `FlashSaleSession` atau kuota terpisah per sesi di `larisin_products`.
- **Revisit Trigger**: Apabila bisnis meluncurkan **harga subsidi platform eksklusif mobile** atau **kuota terbatas per sesi waktu yang terpisah dari stok reguler**, buat tabel `flash_sale_sessions` & `flash_sale_items` beserta validasi harga lintas kanal di `OrderModule`.

---

## Pros and Cons of the Options

### Opsi 1: Eksklusivitas UX di Klien + API Terpadu `_deals` (Terpilih)

- **Good**, karena cepat diluncurkan, *zero schema overhead*, alur vendor sangat sederhana, dan harga 100% konsisten dengan `OrderModule`.
- **Bad**, karena belum mendukung pembedaan harga khusus mobile atau kuota khusus per jam sesi di level database.

### Opsi 2: Flash Sale Identik di Web & Mobile

- **Good**, karena paritas fitur penuh antar platform.
- **Bad**, karena menghilangkan proposisi nilai utama untuk mendorong konversi unduhan dan retensi aplikasi mobile, serta membuat beranda Web terlalu padat (*visual clutter*).

### Opsi 3: Blokir `_deals` di Web + Tabel Kampanye Terpisah

- **Good**, karena menegakkan isolasi harga dan kuota sesi secara keras di level server.
- **Bad**, karena menghalangi halaman `/promo` Web, memperlambat *time-to-market*, dan menambah beban operasional kurasi manual sebelum skala kampanye membutuhkannya.

---

## Tautan Terkait

- Alur Flash Sale & Diskon: [flash-sale-and-discounts.md](../20-business-flows/flash-sale-and-discounts.md)
- Integrasi Mobile React Native: [mobile-catalog-and-flash-sale.md](../60-frontend-integration/mobile-catalog-and-flash-sale.md)
- Integrasi B2C Web Storefront: [b2c-catalog-and-pdp-ux.md](../60-frontend-integration/b2c-catalog-and-pdp-ux.md)
