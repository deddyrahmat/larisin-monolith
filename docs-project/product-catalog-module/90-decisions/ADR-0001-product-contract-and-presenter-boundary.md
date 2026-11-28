---
title: "ADR-0001: Batas Kontrak PRODUCT_CONTRACT dan Pemetaan Murni ProductPresenter"
module: product-catalog-module
doc_type: adr
status: accepted
owner: "@team-catalog"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/product-catalog/product-catalog.module.ts
  - src/modules/product-catalog/contract/product.contract.ts
  - src/modules/product-catalog/contract/product-contract.impl.ts
  - src/modules/product-catalog/presenter/product.presenter.ts
  - src/modules/wishlist/service/wishlist.service.ts
  - src/modules/order/service/parent-order.service.ts
---

# ADR-0001: Batas Kontrak `PRODUCT_CONTRACT` dan Pemetaan Murni `ProductPresenter`

## Context and Problem Statement

Pasca konsolidasi ke **Larisin Modular Monolith**, beberapa modul lain (`OrderModule` untuk keranjang, validasi checkout, voucher kategori, serta dashboard vendor; dan `WishlistModule` untuk hidrasi daftar simpanan) membutuhkan data katalog produk dari database terpisah `larisin_products`.

Tanpa batas antarmuka yang ketat, modul eksternal berisiko menginjeksi `ProductPrismaService` secara langsung (menghancurkan batas *Bounded Context* dan *database-per-module*), atau menduplikasi logika perhitungan `finalPrice`, `imageUrl`, `badges`, dan kelayakan beli (`isActive && !deletedAt`) di setiap modul — yang akan menyebabkan inkonsistensi harga diskon antara halaman Katalog, PDP, dan Wishlist.

---

## Decision Drivers

- **Enkapsulasi Modular Monolith**: Menjaga agar `ProductPrismaService` dan `ProductCatalogService` tetap privat di dalam `ProductCatalogModule`.
- **Single Source of Truth untuk `MappedProduct`**: Memastikan bentuk JSON produk publik (`basePrice`, `finalPrice`, `discountPercent`, `imageUrl`, `badges`, `sold`, `isFlashSale`) 100% seragam antara API katalog dan hidrasi lintas modul (seperti `WishlistService.list()`).
- **Performa In-Process Tanpa Overhead Jaringan**: Menghilangkan serialisasi dan hop jaringan era microservice sekaligus menghindari query N+1 lewat *batch hydration*.
- **Kemudahan Unit Testing**: Fungsi pemetaan dan pengecekan ketersediaan produk harus bebas I/O dan bebas dependency NestJS.

---

## Considered Options

- **Opsi 1**: Mengekspor `ProductPrismaService` dan `ProductCatalogService` secara langsung agar modul lain bebas menjalankan query Prisma ke `larisin_products`.
- **Opsi 2**: Mengekspor **hanya** DI token `PRODUCT_CONTRACT` (`IProductContract` dengan 8 method terkurasi, termasuk `getProductsBatch` dan `getPublicProductsBatch`) disertai pure presenter module `src/modules/product-catalog/presenter/product.presenter.ts` (`toPublicProduct()` dan `isProductPurchasable()`).
- **Opsi 3**: Tetap berkomunikasi via HTTP loopback (`localhost:8010/api/v1/products`) antar modul di dalam proses monolith yang sama.

---

## Decision Outcome

Opsi terpilih: **Opsi 2**, karena menegakkan batas *Bounded Context* paling ketat, menjaga performa in-process sub-milidetik, dan menjamin konsistensi presentasi produk lintas modul melalui pure function tanpa I/O.

### Positive Consequences

- `ProductCatalogModule` hanya memiliki `exports: [PRODUCT_CONTRACT]`, sehingga perubahan skema internal `larisin_products` dapat dikendalikan dari satu titik (`ProductContractImpl`).
- `WishlistService.list()` melakukan 1 batch query (`getPublicProductsBatch`) yang langsung menghasilkan bentuk `MappedProduct` identik dengan `GET /api/v1/products`, dan `WishlistService.add()` serta `WishlistPresenter` menggunakan `isProductPurchasable()` secara konsisten.
- `ProductPresenter` bersifat *pure function* (0 I/O, 0 DI NestJS), sangat cepat dan deterministik untuk unit testing.

### Negative Consequences

- `IProductContract` saat ini menggunakan tipe return longgar `Promise<any | null>` dan `Promise<Map<string, any>>`, sehingga perubahan kolom Prisma tidak langsung memicu error kompilasi TypeScript pada modul pemanggil.
- Beberapa method di `ProductContractImpl` memerlukan pengerasan lanjutan: `updateProductStock()` saat ini tidak dipakai (*dead method*), `checkStockAvailability()` belum mengecek `isActive`/`deletedAt` dan belum dipanggil oleh `ParentOrderService`, serta `countProductsByVendor()` belum memfilter `deletedAt: null`.
- **Revisit Trigger**: Ketika `IProductContract` diperketat dengan DTO/type interface eksplisit atau ketika modul dipisahkan kembali menjadi layanan terpisah di masa depan, kontrak ini langsung siap diganti implementasinya tanpa mengubah pemanggil.

---

## Pros and Cons of the Options

### Opsi 1: Ekspor `ProductPrismaService` Secara Langsung

- **Good**, karena implementasi awal sangat cepat tanpa perlu mendefinisikan interface kontrak.
- **Bad**, karena menghancurkan batas modul, memicu query lintas tabel yang sulit diaudit, serta menyebabkan duplikasi logika diskon dan filter `deletedAt` di berbagai modul.

### Opsi 2: Ekspor `PRODUCT_CONTRACT` + Pure `ProductPresenter` (Terpilih)

- **Good**, karena menjaga *Clean Architecture*, mendukung *batch hydration* anti-N+1 (`getProductsBatch` & `getPublicProductsBatch`), dan memusatkan pemetaan `MappedProduct` serta `isProductPurchasable()`.
- **Bad**, karena membutuhkan disiplin tim untuk menambahkan method baru di `IProductContract` dan menjaga tipe kontrak tetap ketat.

### Opsi 3: HTTP Loopback Internal Antar Modul

- **Good**, karena kontrak otomatis berupa JSON HTTP.
- **Bad**, karena menambah latensi serialisasi/jaringan, membebani rate limiter, membuang kuota thread/socket, dan melemahkan manfaat utama arsitektur Modular Monolith.

---

## Tautan Terkait

- Referensi Kontrak Internal & Events: [internal-contract-and-events.md](../30-api-reference/internal-contract-and-events.md)
- Panduan Integrasi `PRODUCT_CONTRACT`: [integrating-product-contract-and-events.md](../50-guides/integrating-product-contract-and-events.md)
