---
title: "ADR-0005: Soft Delete Produk, Atribusi 8 Kolom Staf, dan Denormalisasi shopName"
module: product-catalog-module
doc_type: adr
status: accepted
owner: "@team-catalog"
last_reviewed: 2026-11-24
source_of_truth:
  - src/prisma/product-catalog/schema.prisma
  - src/modules/product-catalog/service/product-catalog.service.ts
  - src/modules/product-catalog/presenter/product.presenter.ts
  - src/core/audit/shop-audit.publisher.ts
---

# ADR-0005: Soft Delete Produk, Atribusi 8 Kolom Staf, dan Denormalisasi `shopName`

## Context and Problem Statement

Pada marketplace multi-vendor dengan multi-staf per toko (*Vendor Owner*, *Admin Toko*, *Operasional Gudang*), tiga kebutuhan operasional utama muncul pada entitas `Product`:

1. **Integritas Riwayat Pesanan & Wishlist**: Jika vendor menghapus produk yang pernah dibeli konsumen atau tersimpan di Wishlist, penghapusan permanen (*hard delete*) akan merusak referensi historis serta membuat item Wishlist menghilang tanpa penjelasan.
2. **Akuntabilitas Perubahan Katalog & Diskon**: Ketika seorang staf toko mengubah harga atau menyetel diskon ekstrem (misalnya 90%), pemilik toko memerlukan jejak siapa yang membuat, terakhir mengubah, menghapus, dan secara spesifik terakhir mengubah promo diskon produk.
3. **Performa Listing Tanpa N+1 Lintas Database**: Setiap kartu produk di halaman listing membutuhkan `shopName`, sedangkan data toko berada di database terpisah milik `VendorModule`.

---

## Decision Drivers

- **Auditability & Akuntabilitas Multi-Staf**: Menyediakan informasi aktor pembuat/pengubah produk dan promo langsung pada record produk tanpa harus selalu melakukan *join* ke log audit eksternal.
- **Zero Referential Breakage**: Menjaga agar pesanan lama dan daftar Wishlist (`getPublicProductsBatch()` + `isProductPurchasable()`) tetap dapat menampilkan nama/gambar produk meski telah dihapus vendor.
- **Latensi Baca Rendah**: Menghindari pemanggilan `VENDOR_CONTRACT` berulang kali pada setiap query listing katalog (`GET /api/v1/products`).

---

## Considered Options

- **Opsi 1**: *Hard delete* pada `products`, tanpa kolom atribusi staf di tabel `products`, dan mengambil `shopName` secara runtime melalui `VENDOR_CONTRACT` pada tiap listing.
- **Opsi 2**: **Soft Delete** (`deletedAt: DateTime?` + `isActive: false` + `deletedByUserId`), **8 kolom atribusi staf** terdenormalisasi di tabel `products` (`createdByUserId`, `createdByName`, `updatedByUserId`, `updatedByName`, `deletedByUserId`, `promoUpdatedByUserId`, `promoUpdatedByName`, `promoUpdatedAt`), serta **denormalisasi `shopName`** yang disalin saat `create()` — dilengkapi penerbitan event `ShopAuditPublisher`.
- **Opsi 3**: Memisahkan seluruh atribusi dan *soft-archive* ke tabel terpisah `product_archives` & `product_revisions`.

---

## Decision Outcome

Opsi terpilih: **Opsi 2**, karena menyeimbangkan kecepatan baca hot path (nol hop lintas modul untuk `shopName`, nol join ekstra untuk nama staf) dengan keamanan data historis yang dibutuhkan `OrderModule` dan `WishlistModule`.

### Positive Consequences

- `ProductCatalogService.remove()` mengatur `isActive: false`, `deletedAt: new Date()`, dan `deletedByUserId: actor?.userId`, sehingga `WishlistService.list()` tetap bisa menampilkan status `"Produk Tidak Tersedia"` melalui `isProductPurchasable()`.
- Setiap perubahan `discountPercent` langsung terekam terpisah pada `promoUpdatedByUserId`, `promoUpdatedByName`, dan `promoUpdatedAt` (tidak tertimpa oleh edit deskripsi/stok biasa).
- Listing katalog tidak pernah memanggil `VENDOR_CONTRACT` (0 overhead lintas modul saat baca).

### Negative Consequences

- **Risiko Stale `shopName`**: Karena `ProductEventListener` saat ini **belum** mendengarkan event `vendor.shop_name_updated`, perubahan nama toko di `VendorModule` tidak otomatis menyinkronkan kolom `products.shopName` untuk produk lama.
- **Konflik `UNIQUE(slug)` pada Produk Soft-Deleted**: Karena kolom `slug` memiliki constraint `@unique` global di PostgreSQL (bukan *partial unique index* `WHERE "deletedAt" IS NULL`), vendor tidak dapat menggunakan ulang slug produk yang sudah di-soft-delete.
- **Inkonsistensi Entity Lain & Bug Audit**: `Category` dan `Banner` masih menggunakan *hard delete* (bahkan `Category` memiliki `onDelete: Cascade` ke `Product`), `getDiscountedProducts()` serta `countProductsByVendor()` lupa memfilter `deletedAt: null`, dan payload `ShopAuditPublisher` di `ProductCatalogService` (`targetName`/`summary`/`diff`) tidak cocok dengan consumer `ShopActivityAuditListener` (`targetType`/`targetLabel`/`changes`).
- **PII Staf di Respons Publik**: Karena `toPublicProduct()` melakukan spread `...p`, kolom `createdByName`, `updatedByName`, dan `promoUpdatedByName` (yang bisa berisi fallback `actor.email`) berpotensi ikut terekspos pada respons API publik bila tidak di-whitelist.
- **Revisit Trigger**: Segera tambahkan listener `vendor.shop_name_updated`, sanitasi field audit staf dari respons publik di `ProductPresenter`, perbaiki mismatch payload `ShopAuditPublisher`, dan ganti `@unique` `slug` menjadi *partial unique index* bila vendor sering membuat ulang produk dengan slug identik.

---

## Pros and Cons of the Options

### Opsi 1: Hard Delete + Runtime `shopName` Lookup

- **Good**, karena tabel `products` lebih ramping dan `shopName` selalu segar 100%.
- **Bad**, karena menghancurkan referensi Wishlist/riwayat pesanan, mewajibkan panggilan lintas modul di setiap listing, dan menghilangkan konteks staf pembuat promo.

### Opsi 2: Soft Delete + 8 Kolom Atribusi + Denormalisasi `shopName` (Terpilih)

- **Good**, karena sangat cepat saat dibaca, menjaga integritas Wishlist & riwayat transaksi, serta memudahkan penelusuran staf toko pada Seller Center.
- **Bad**, karena membutuhkan disiplin filter `deletedAt: null` di semua query baru, butuh penyaringan field PII sebelum dikirim ke publik, dan butuh event sinkronisasi saat nama toko berubah.

### Opsi 3: Tabel Arsip & Revisi Terpisah

- **Good**, karena mendukung *time-travel diff* lengkap dan menjaga tabel utama sangat kecil.
- **Bad**, karena menambah kompleksitas transaksi pemindahan baris lintas tabel dan tidak diperlukan saat `shop_activity_logs` di `VendorModule` sudah disiapkan sebagai log audit terpusat.

---

## Tautan Terkait

- Alur Siklus Hidup Produk & Audit Staf: [product-lifecycle-and-audit.md](../20-business-flows/product-lifecycle-and-audit.md)
- ERD, Kamus Data & Matriks PII: [erd-and-data-dictionary.md](../10-data-model/erd-and-data-dictionary.md)
- Data Privacy (UU PDP) & Runbooks: [data-privacy-and-operations.md](../40-security/data-privacy-and-operations.md)
