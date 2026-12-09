---
title: "ADR-0009: State Machine Ketersediaan Keranjang & Siklus Hidup Non-Destruktif"
module: order-module
doc_type: adr
status: accepted
owner: "@team-order"
date: 2026-12-08
source_of_truth:
  - src/prisma/order/schema.prisma
  - src/modules/order/domain/cart-availability.policy.ts
  - src/modules/order/presenter/cart.presenter.ts
  - src/modules/order/service/cart.service.ts
  - src/modules/order/controller/cart.controller.ts
  - scripts/migrations/2026-cart-hardening-dedup-and-backfill.ts
---

# ADR-0009: State Machine Ketersediaan Keranjang & Siklus Hidup Non-Destruktif

## Context and Problem Statement

Baris item pada keranjang belanja (`CartItem`) harus tetap informatif dan dapat diandalkan ketika stok katalog, status aktif/hapus produk, status toko, harga jual, atau varian berubah setelah pembeli memasukkannya ke keranjang. Menghapus baris secara otomatis (*cascade delete*) saat pembacaan menghilangkan niat beli (*purchase intent*) dan mencegah pemulihan otomatis (*auto-recovery*) ketika penjual melakukan *restock*. Mempercayai harga atau label varian yang dikirim klien juga membuat data keranjang rentan manipulasi. Selain itu, permintaan konkuren berisiko menciptakan duplikasi baris `Cart` maupun `CartItem` apabila identitas baris tidak ditegakkan secara atomik di level database.

## Decision Drivers

- Mempertahankan niat belanja pembeli sekaligus menampilkan status kelayakan beli (*sellability*) dan harga terkini secara transparan.
- Menjadikan `ProductCatalogModule` (`PRODUCT_CONTRACT`) dan `VendorModule` (`VENDOR_CONTRACT`) sebagai *Single Source of Truth* untuk harga, stok, varian, dan status toko.
- Memastikan item yang sementara tidak tersedia dapat pulih otomatis saat *restock* atau dihapus secara eksplisit oleh pemilik keranjang.
- Mencegah duplikasi keranjang maupun baris varian di bawah permintaan paralel/konkuren.
- Menjaga konsistensi seleksi item, total harga, badge Navbar, dan tautan produk serupa di Storefront B2C.

## Considered Options

1. Menghapus baris yang tidak tersedia saat `GET /api/v1/cart` atau melakukan *cascade delete* saat produk berubah.
2. Menyimpan baris tetap utuh dan mengevaluasi status ketersediaan secara real-time saat keranjang dibaca (*non-destructive evaluate-on-read*).
3. Melakukan *silent auto-clamp* kuantitas ke stok tersedia saat pembacaan atau mutasi.
4. Mempertahankan item stok parsial di grup toko aktif dan membiarkan pembeli menyesuaikan kuantitas secara eksplisit (Opsi A).

## Decision Outcome

**Keputusan Diterima:** Menggunakan pendekatan **Non-Destructive Evaluate-on-Read** dan alur penyesuaian eksplisit satu klik (**Opsi A**).

1. **Presedensi 7 State Ketersediaan (`cart-availability.policy.ts`):** Evaluasi dilakukan berurutan: `PRODUCT_DELETED` → `PRODUCT_INACTIVE` → `SHOP_UNAVAILABLE` → `VARIANT_UNAVAILABLE` → `OUT_OF_STOCK` → `INSUFFICIENT_STOCK` → `AVAILABLE`. Stok efektif untuk produk bervarian adalah `min(product.stock, variant.stock)`. Hanya `AVAILABLE` yang berstatus `isPurchasable = true` dan boleh dicentang untuk checkout. `INSUFFICIENT_STOCK` tetap berada di section `ACTIVE` dengan checkbox terkunci hingga pembeli menekan tombol **"Sesuaikan ke N"** (`PATCH /api/v1/cart/items/:itemId`). Item di section `UNAVAILABLE` tetap tersimpan dan dapat dihapus sekaligus via `DELETE /api/v1/cart/items/unavailable`.
2. **Harga Zero-Trust, Indikator Perubahan Harga & Snapshot Fallback:** Backend mengabaikan harga dari klien, menghitung `unitPrice` kanonis IDR dari katalog, menyimpan harga saat ditambahkan ke keranjang (`addedPrice`) sebagai *baseline* perbandingan badge perubahan harga, serta merekam 7 kolom `*Snapshot` untuk menjaga nama, gambar, toko, dan `categorySlug` apabila produk di-*hard delete*.
3. **Identitas Unik Keranjang & Varian:** `Cart.userId` bersifat `@unique`, produk bervarian mewajibkan `variantId` valid, dan `CartItem` menggunakan kunci komposit unik `@@unique([cartId, productId, shopId, variantKey])` dengan `variantKey = ""` untuk produk tanpa varian.
4. **Konsistensi UX Storefront B2C:** Badge keranjang di Navbar hanya menghitung jumlah item di section `ACTIVE` (`AVAILABLE` + `INSUFFICIENT_STOCK`); seleksi dan subtotal checkout hanya menghitung item `isPurchasable`; tautan *"Cari Produk Serupa"* memprioritaskan `categorySlug` (atau fallback pencarian nama produk yang disanitasi dengan filter `inStock=true`).

### Positive Consequences

- Pemulihan otomatis saat *restock* berjalan mulus tanpa perbaikan data atau input ulang dari pembeli.
- Validasi server-side terhadap harga, stok, varian, dan status toko menutup celah spoofing serta ketidaksinkronan cache lokal.
- Varian berbeda tersimpan sebagai baris independen yang aman dari duplikasi konkuren melalui transaksi `Serializable` dan constraint unik PostgreSQL.
- Pembeli mendapatkan kejelasan penuh pada kasus stok parsial tanpa perubahan kuantitas diam-diam.

### Negative Consequences

- Pembacaan keranjang (`GET /api/v1/cart`) memerlukan hidrasi batch paralel ke `PRODUCT_CONTRACT` dan `VENDOR_CONTRACT` serta evaluasi status.
- Rollout pada database existing membutuhkan eksekusi skrip pra-migrasi dedup dan *backfill snapshot* (`scripts/migrations/2026-cart-hardening-dedup-and-backfill.ts`) sebelum constraint unik diterapkan.
- Pembeli mungkin perlu melakukan satu klik penyesuaian kuantitas sebelum checkout ketika stok berkurang.

## Pros and Cons of the Options

### Penghapusan Destruktif Saat Pembacaan
- **Pro:** Ukuran tabel `CartItem` lebih kecil.
- **Kontra:** Menghilangkan niat beli secara diam-diam, menggagalkan *auto-recovery* saat restock, dan membingungkan pembeli mengapa produk hilang.

### Non-Destructive Evaluate-on-Read (Dipilih)
- **Pro:** Mendukung pemulihan otomatis, transparansi alasan, dan pemisahan UI yang rapi.
- **Kontra:** Membutuhkan kolom snapshot fallback dan hidrasi batch live.

### Silent Auto-Clamp
- **Pro:** Kuantitas langsung berada dalam batas stok tersedia.
- **Kontra:** Mengubah jumlah belanja tanpa persetujuan pembeli sehingga dapat mengagetkan saat total bayar berubah.

### Penyesuaian Eksplisit Satu Klik — Opsi A (Dipilih)
- **Pro:** Menjaga niat kuantitas pembeli tetap terlihat dan membuat perubahan kuantitas disadari penuh.
- **Kontra:** Membutuhkan satu tindakan klik tambahan sebelum checkout.

## Implementation Notes

Skrip migrasi `scripts/migrations/2026-cart-hardening-dedup-and-backfill.ts` menyediakan mode `--dry-run`, `--dedup`, dan `--backfill-snapshots`. Jangan menjalankan mode mutasi pada produksi sebelum backup database dilakukan dan rollout skema disetujui. Checkout (`ParentOrderService`) tetap menjadi gerbang validasi stok atomik final (`reserveStockAtomic()`).
