---
title: Sinkronisasi Rating, Total Terjual & Inventori Stok Lintas Modul
module: product-catalog-module
doc_type: explanation
status: stable
owner: "@team-catalog"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/product-catalog/service/product-event.listener.ts
  - src/modules/product-catalog/contract/product.contract.ts
  - src/modules/product-catalog/contract/product-contract.impl.ts
  - src/modules/product-catalog/service/product-catalog.service.ts
  - src/modules/order/service/parent-order.service.ts
  - src/modules/order/service/cart.service.ts
  - src/modules/order/service/order.service.ts
  - src/modules/review/service/review.service.ts
  - src/prisma/product-catalog/schema.prisma
---

# Sinkronisasi Rating, Total Terjual & Inventori Stok Lintas Modul

## 1. Ringkasan, Aktor & Prasyarat

Alur ini menjelaskan mekanisme sinkronisasi data turunan dan inventori pada `product-catalog-module` yang dipicu oleh modul lain di dalam Larisin Monolith (`OrderModule` dan `ReviewModule`): keempat *event listener* asinkron pada `ProductEventListener` (`review.rating.updated`, `suborder.completed`, `parent_order.created`, dan `suborder.cancelled`) serta metode pengecekan stok dan pembacaan sinkron melalui `PRODUCT_CONTRACT` (`ProductContractImpl`).

- **Tujuan Bisnis**: Menjaga agar atribut katalog penting — stok produk (`stock`), jumlah terjual (`totalSold`), rata-rata ulasan (`rating`), skor peringkat Bayesian (`ratingScore`), dan total ulasan (`reviewCount`) — tetap terdenormalisasi di database `larisin_products` sehingga listing katalog dan pengurutan (`popular`, `rating`, `_trending_products`) berjalan cepat tanpa join lintas database.
- **Aktor / Sistem Terlibat**:
  - **`OrderModule` (`CartService`, `OrderService`, `ParentOrderService`)**: Memanggil `PRODUCT_CONTRACT` secara sinkron dengan pemisahan peran aktual — `checkStockAvailability` **hanya** dipanggil oleh `CartService` dan legacy `OrderService` (**bukan** `ParentOrderService`, yang hanya memanggil `getProductsBatch` untuk verifikasi harga/voucher dan *anti-price-tampering*) — serta memancarkan event `parent_order.created`, `suborder.completed`, dan `suborder.cancelled`.
  - **`ReviewModule` (`ReviewService`)**: Menghitung ulang agregat rating & skor Bayesian (`C = 10`, `m = 4.2`) lalu memancarkan `review.rating.updated`.
  - **`WishlistModule` (`WishlistService`)**: Memanggil `PRODUCT_CONTRACT.getPublicProductsBatch()` untuk hidrasi daftar wishlist.
  - **`ProductCatalogModule` (`ProductEventListener` & `ProductContractImpl`)**: Memperbarui kolom pada tabel `products` dan melayani kontrak internal.
- **Prasyarat**:
  - `EventEmitterModule` aktif secara global di `AppModule` untuk transportasi event *in-process* (`EventEmitter2`).
  - `ProductCatalogModule` mengekspor token `PRODUCT_CONTRACT` yang diinjeksi oleh `OrderModule` dan `WishlistModule`.

---

## 2. Diagram Alur (Sequence Diagram)

Diagram berikut menggambarkan alur pengecekan stok sinkron (Keranjang) dan keempat jalur sinkronisasi asinkron melalui `EventEmitter2`.

```mermaid
sequenceDiagram
    autonumber
    participant Cart as "CartService / OrderService (OrderModule)"
    participant ParentOrder as "ParentOrderService (OrderModule)"
    participant Review as "ReviewService (ReviewModule)"
    participant Contract as "ProductContractImpl (PRODUCT_CONTRACT)"
    participant Listener as "ProductEventListener"
    participant DB as "PostgreSQL (larisin_products)"

    rect rgb(235, 245, 255)
        note over Cart,DB: "Alur 1: Pengecekan Stok Sinkron (Cart & Legacy Order)"
        Cart->>Contract: "checkStockAvailability(productId, quantity)"
        Contract->>DB: "product.findUnique({ where: { id: productId } })"
        DB-->>Contract: "Product | null"
        Contract-->>Cart: "boolean (product.stock >= quantity)"
    end

    rect rgb(255, 240, 240)
        note over ParentOrder,DB: "Alur 2: Pembuatan Pesanan & Pengurangan Stok Asinkron"
        ParentOrder->>Contract: "getProductsBatch(productIds) [Anti-Price-Tampering, TANPA checkStock]"
        Contract-->>ParentOrder: "Map<productId, Product>"
        ParentOrder->>ParentOrder: "Commit ParentOrder + SubOrders ke DB Order"
        ParentOrder--)Listener: "emit('parent_order.created', { parentOrderId, subOrders })"
        loop "Setiap subOrder -> setiap item (sekuensial tanpa transaksi)"
            Listener->>DB: "product.update({ stock: { decrement: item.quantity } })"
        end
    end

    rect rgb(245, 250, 235)
        note over ParentOrder,DB: "Alur 3: Pembatalan & Penyelesaian Pesanan"
        ParentOrder--)Listener: "emit('suborder.cancelled', { subOrderId, items })"
        loop "Setiap item"
            Listener->>DB: "product.update({ stock: { increment: item.quantity } })"
        end

        ParentOrder--)Listener: "emitAsync('suborder.completed', { subOrderId, items })"
        loop "Setiap item"
            Listener->>DB: "product.update({ totalSold: { increment: item.quantity } })"
        end
    end

    rect rgb(245, 240, 255)
        note over Review,DB: "Alur 4: Pembaruan Rating & Skor Bayesian"
        Review->>Review: "Hitung arithmeticAverage & bayesianScore (C=10, m=4.2)"
        Review--)Listener: "emit('review.rating.updated', { productId, newAverageRating, newBayesianScore, totalReviews })"
        Listener->>DB: "product.update({ rating, ratingScore, reviewCount })"
    end
```

---

## 3. Langkah-Langkah Detail & Alur Eksekusi

### 3.1 Kontrak Sinkron `PRODUCT_CONTRACT` (`ProductContractImpl`)

1. **`checkStockAvailability(productId, quantity)`**:
   - Dipanggil oleh `CartService` (saat tambah item & ubah kuantitas keranjang) dan legacy `OrderService`.
   - Menjalankan `prisma.product.findUnique({ where: { id: productId } })` dan mengembalikan `product ? product.stock >= quantity : false`.
2. **`getProductsBatch(productIds)`**:
   - Dipanggil oleh `ParentOrderService.createParentOrder()` untuk memverifikasi harga asli dan `discountPercent` katalog (*Anti-Price-Tampering*).
3. **`getPublicProductsBatch(productIds)`**:
   - Dipanggil oleh `WishlistService` untuk hidrasi batch dalam format `MappedProduct` via `toPublicProduct()` (termasuk produk non-aktif/soft-deleted agar UI wishlist dapat menampilkan status "tidak tersedia").
4. **`updateProductStock(productId, quantityDelta, reason)`**:
   - Menjalankan `prisma.product.update({ where: { id: productId }, data: { stock: { increment: quantityDelta } } })`. *(Parameter `reason` tidak dicatat dan method ini saat ini belum dipanggil oleh modul eksternal.)*
5. **Helper Vendor**: `countProductsByVendor(vendorId)`, `getProductIdsByVendorAndCategory(shopId, categoryId?)`, dan `getVendorCategories(shopId)`.

### 3.2 Empat Handler pada `ProductEventListener`

1. **`@OnEvent('review.rating.updated')` → `handleReviewRatingUpdated()`**:
   - Dipancarkan oleh `ReviewService` setiap kali ulasan baru/diubah/dihapus.
   - Rumus skor Bayesian di `ReviewService`: `bayesianScore = (C * m + totalReviews * arithmeticAverage) / (C + totalReviews)` dengan `C = 10` dan `m = 4.2`.
   - Memperbarui kolom `rating`, `ratingScore`, dan `reviewCount` pada `products`. Kolom `ratingScore` memiliki indeks `@@index([ratingScore(sort: Desc)])` untuk pengurutan `sort=rating` dan `_trending_products`.
2. **`@OnEvent('suborder.completed')` → `handleSuborderCompleted()`**:
   - Dipancarkan oleh `ParentOrderService` via `eventEmitter.emitAsync('suborder.completed', ...)` saat pesanan dikonfirmasi selesai.
   - Melakukan iterasi sekuensial atas `payload.items` dan mengeksekusi `totalSold: { increment: item.quantity }` pada setiap `item.productId`.
3. **`@OnEvent('parent_order.created')` → `handleParentOrderCreated()`**:
   - Dipancarkan oleh `ParentOrderService` via `eventEmitter.emit('parent_order.created', ...)` **setelah** transaksi pembuatan `ParentOrder` & `SubOrder` selesai di database order.
   - Melakukan iterasi bersarang atas `payload.subOrders` dan `sub.items`, lalu mengeksekusi `stock: { decrement: item.quantity }` pada masing-masing produk.
4. **`@OnEvent('suborder.cancelled')` → `handleSuborderCancelled()`**:
   - Dipancarkan oleh `ParentOrderService` saat sub-pesanan dibatalkan (pembeli/penjual/timeout).
   - Melakukan iterasi atas `payload.items` (bila ada) dan mengembalikan stok melalui `stock: { increment: item.quantity }`.

---

## 4. Aturan Bisnis & Validasi

### 4.1 Kontrak Payload 4 Event yang Didengarkan

| Nama Event | Pengirim (`Module`) | Field Payload yang Dibaca `ProductEventListener` | Mutasi pada Tabel `products` |
|---|---|---|---|
| `review.rating.updated` | `ReviewService` | `productId`, `newAverageRating`, `newBayesianScore`, `totalReviews` | `rating`, `ratingScore`, `reviewCount` |
| `suborder.completed` | `ParentOrderService` | `subOrderId`, `items[].{ productId, variantId?, quantity }` | `totalSold += quantity` |
| `parent_order.created` | `ParentOrderService` | `parentOrderId`, `subOrders[].items[].{ productId, quantity }` | `stock -= quantity` |
| `suborder.cancelled` | `ParentOrderService` | `subOrderId`, `items[].{ productId, quantity }` | `stock += quantity` |

### 4.2 Indeks Pendukung Pengurutan Hasil Sinkronisasi

- `@@index([totalSold(sort: Desc)])` — mempercepat `sort=popular` dan `productType=_featured_products`.
- `@@index([ratingScore(sort: Desc)])` — mempercepat `sort=rating` dan `productType=_trending_products`.
- `@@index([stock])` — mempercepat filter `inStock=true` (`stock > 0`).

---

## 5. Edge Cases & Error Handling

### 5.1 Matriks Penanganan Error

| Skenario / Edge Case | Perilaku Sistem | Dampak / Rollback |
|---|---|---|
| `productId` tidak ditemukan pada salah satu event (`P2025`) | Ditangkap blok `try/catch` per handler dan dicatat ke `this.logger.error(...)` | Item berikutnya dalam loop **ikut berhenti** (partial failure!) |
| Pesanan dibuat saat stok tersisa `1`, namun 2 pembeli checkout bersamaan | Keduanya lolos di `ParentOrderService`; kedua event menjalankan `decrement` | **`Product.stock` menjadi negatif (`-1`) — overselling!** |
| Pembeli menambah produk non-aktif/soft-deleted ke keranjang dengan `stock > 0` | `checkStockAvailability()` tetap mengembalikan `true` | Keranjang dapat menampung produk arsip bila caller tidak cek `isActive` |
| Event `suborder.cancelled` atau `suborder.completed` terpicu dua kali | Tidak ada pengecekan idempotensi `subOrderId` | Stok bertambah ganda atau `totalSold` terhitung ganda |
| Toko mengubah nama toko di `VendorModule` | Tidak ada listener di `ProductCatalogModule` | Kolom denormalisasi `Product.shopName` tetap menyimpan nama toko lama |

### 5.2 Concurrency & Race Conditions

- **Overselling Race Condition (Check-Then-Act Terpisah & Asinkron)**: Tidak ada reservasi stok sinkron sebelum `ParentOrder` dibuat, tidak ada *pessimistic lock* (`SELECT ... FOR UPDATE`), dan tidak ada kondisi atomik `UPDATE products SET stock = stock - $qty WHERE id = $id AND stock >= $qty`. Pada kondisi trafik tinggi (*Flash Sale*), *overselling* hampir pasti terjadi.
- **Partial Loop Failure**: Karena loop `for (const item of ...)` memanggil `prisma.product.update()` satu per satu di luar `prisma.$transaction()`, kegagalan pada item ke-2 dari 5 item menyebabkan item ke-1 sudah termutasi sedangkan item ke-2 s.d. ke-5 gagal seluruhnya.

---

## 6. Catatan Implementasi Aktual (Implementation Notes)

> [!WARNING] Implementation Note — Risiko P0 Overselling & Kesenjangan Sinkronisasi
> Audit kode pada `ProductEventListener`, `ProductContractImpl`, `ParentOrderService`, dan `schema.prisma` menemukan 6 isu kritis pada sinkronisasi inventori & rating:
>
> 1. **[P0 Critical Integrity — Stock Overselling & Stok Negatif]**:
>    - `ParentOrderService.createParentOrder()` (`src/modules/order/service/parent-order.service.ts` baris 468–775) memanggil `getProductsBatch()` untuk validasi harga, tetapi **tidak pernah memanggil `checkStockAvailability()`** sebelum menyimpan `ParentOrder` & `SubOrder`!
>    - Pengurangan stok baru berjalan secara **asinkron** lewat `parent_order.created` dengan perintah tanpa syarat `stock: { decrement: item.quantity }` — tanpa `WHERE stock >= quantity`, tanpa distributed lock, dan tanpa constraint PostgreSQL `CHECK (stock >= 0)` pada `schema.prisma`. Akibatnya stok produk dapat turun menjadi **negatif** dan toko mengalami *overselling*.
> 2. **[P1 Bug — `ProductVariant.stock` Diabaikan Sepenuhnya]**: Seluruh handler di `ProductEventListener` (`parent_order.created`, `suborder.cancelled`, `suborder.completed`) maupun `ProductContractImpl.checkStockAvailability()` hanya membaca dan mengubah kolom `Product.stock` / `Product.totalSold`. Stok tingkat varian (`ProductVariant.stock`) **tidak pernah dikurangi, dikembalikan, maupun diperiksa** meskipun payload `suborder.completed` sudah membawa `variantId?: string`.
> 3. **[P1 Stale Data — Tidak Ada Invalidasi `catalogCache` pada Event]**: `ProductEventListener` hanya menginjeksi `ProductPrismaService` (tidak menginjeksi `ProductCatalogService`) dan **tidak pernah memanggil `invalidateCatalogCache()`** setelah `stock`, `totalSold`, `rating`, `ratingScore`, atau `reviewCount` berubah. Pengunjung katalog dapat melihat stok/rating basi hingga 30 detik (publik) atau 15 detik (vendor).
> 4. **[P1 Bug — `checkStockAvailability` & `countProductsByVendor` Mengabaikan `isActive` dan `deletedAt`]**:
>    - `ProductContractImpl.checkStockAvailability()` (baris 44–52) hanya mengecek `product ? product.stock >= quantity : false` tanpa memastikan `product.isActive === true && product.deletedAt === null`.
>    - `ProductContractImpl.countProductsByVendor()` (baris 69–73) dan `ProductCatalogService.countProductsByVendor()` (baris 65–69) hanya memfilter `{ shopId: vendorId }` tanpa `deletedAt: null`, sehingga produk yang sudah dihapus lunak tetap dihitung.
> 5. **[P2 Reliability — Loop Sekuensial Non-Atomik & Tanpa Idempotensi]**: Mutasi banyak item pada `handleParentOrderCreated`, `handleSuborderCompleted`, dan `handleSuborderCancelled` tidak dibungkus `$transaction` dan tidak memiliki tabel/kunci idempotensi event, sehingga rawan *partial update* dan *double-processing*.
> 6. **[P2 Missing Listeners & Events]**: Modul ini **belum memiliki listener** untuk `vendor.shop_name_updated` (sehingga `Product.shopName` yang terdenormalisasi menjadi basi secara permanen saat toko berganti nama) maupun `user.deleted` / suspensi toko. Selain itu, **belum ada event `product-stock-depleted`** yang dipancarkan ketika stok menyentuh `≤ 0` untuk memicu notifikasi *low-stock* ke vendor.

---

## 7. Observability, Domain Events & Referensi Silang

### 7.1 Observability & Sinyal Monitoring

- **Log Terstruktur `ProductEventListener`**:
  - Sukses masuk: `Handling review.rating.updated for Product ...`, `Handling suborder.completed for SubOrder ...`, `Handling parent_order.created for ParentOrder ...`, `Handling suborder.cancelled for SubOrder ...`.
  - Error: `Failed to update product rating`, `Failed to update product totalSold`, `Failed to decrement product stock`, `Failed to restore product stock`.
- **Sinyal Monitoring yang Disarankan**:
  - Query audit berkala di `larisin_products`: `SELECT id, name, stock FROM products WHERE stock < 0;` untuk mendeteksi insiden *overselling* secara cepat.
  - Alert segera pada setiap baris log `Failed to decrement product stock` atau `Failed to restore product stock` (indikasi *drift* antara order dan stok katalog).
  - Pemantauan deviasi antara `Product.stock` dan `SUM(ProductVariant.stock)` pada produk multi-varian.

### 7.2 Referensi Silang

- Spesifikasi Kontrak Internal & Event Catalog: [internal-contract-and-events.md](../30-api-reference/internal-contract-and-events.md)
- Panduan Integrasi `PRODUCT_CONTRACT` & Events: [integrating-product-contract-and-events.md](../50-guides/integrating-product-contract-and-events.md)
- Kamus Data & Indeks Tabel `products` / `product_variants`: [erd-and-data-dictionary.md](../10-data-model/erd-and-data-dictionary.md)
- Arsitektur Modul & Komunikasi Lintas Modul: [architecture.md](../00-overview/architecture.md)
- ADR Batas Kontrak & Presenter: [ADR-0001-product-contract-and-presenter-boundary.md](../90-decisions/ADR-0001-product-contract-and-presenter-boundary.md)
- Jebakan Umum & Remediasi Stok: [common-pitfalls.md](../50-guides/common-pitfalls.md)


---

## 8. Pembaruan Implementasi 2026-12-14 (`StockReservation` Ledger & `reservedStock`)

> [!NOTE]
> Catatan implementasi lama pada Bagian 6 (terkait pengurangan stok asinkron dan pengabaian `ProductVariant.stock`) telah **diselesaikan**:
> - `Product` dan `ProductVariant` kini memiliki kolom `reservedStock Int @default(0)` dengan invarian `physicalStock = stock + reservedStock` (`stock` = *available-to-sell*) serta SQL constraint `CHECK (stock >= 0 AND "reservedStock" >= 0)`.
> - Checkout sinkron (`ParentOrderService.createParentOrder()` dan legacy `OrderService.createOrderFromCart()`) memanggil `PRODUCT_CONTRACT.reserveStockForOrder()` yang menulis ledger idempoten `StockReservation` & `StockReservationItem` (menyimpan `subOrderId` & `variantId`).
> - `ProductEventListener.handleParentOrderCreated()` melewati dekremen bila `payload.stockReserved === true`, dan `handleSuborderCancelled()` melewati restock ganda bila `payload.stockReleased === true`.
> - `ProductPresenter.toPublicProduct()` hanya mengekspos `reservedStock` & `physicalStock` untuk konteks owner/vendor (`includeInventoryBreakdown: true`), dan menyembunyikannya dari katalog publik.
