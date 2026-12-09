---
title: Siklus Hidup Keranjang Belanja & Sinkronisasi Sesi (Cart & Session Lifecycle)
module: order-module
doc_type: explanation
status: stable
owner: "@team-order"
last_reviewed: 2026-12-09
source_of_truth:
  - src/modules/order/controller/cart.controller.ts
  - src/modules/order/service/cart.service.ts
  - src/modules/order/dto/cart.dto.ts
  - src/modules/order/domain/cart-availability.policy.ts
  - src/modules/order/presenter/cart.presenter.ts
  - src/prisma/order/schema.prisma
  - src/modules/product-catalog/contract/product.contract.ts
  - src/modules/vendor/contract/vendor.contract.ts
---

# Siklus Hidup Keranjang Belanja & Sinkronisasi Sesi (Cart & Session Lifecycle)

Dokumen ini menjelaskan arsitektur **Force-Login Cart** per user, validasi *zero-trust*, state availability yang dievaluasi ulang saat dibaca, hidrasi katalog/toko secara batch, serta sinkronisasi UX B2C tanpa menghapus item hanya karena produk sedang tidak tersedia.

---

## 1. Konteks, Aktor & Prakondisi

- **Tujuan Bisnis**: Menyediakan satu keranjang belanja terpusat per akun pembeli yang mendukung pembelian lintas beberapa toko sekaligus (*multi-vendor cart*), memastikan ketersediaan stok dicek sebelum item tersimpan di database, serta mencegah kebocoran data keranjang antar-pengguna di perangkat bersama.
- **Aktor Terlibat**:
  - **Customer (Pembeli Terautentikasi)**: Membaca isi keranjang, menambah produk/varian, mengubah kuantitas, menghapus item tertentu atau seluruh item unavailable.
  - **Sistem (`CartController`, `CartService`, `PRODUCT_CONTRACT`, `VENDOR_CONTRACT`)**: Menegakkan autentikasi JWT, memverifikasi katalog/toko/stok/harga, mengevaluasi availability, dan menyimpan data di PostgreSQL (`larisin_orders`).
  - **Klien Storefront B2C (Next.js / Zustand)**: Mengelola *optimistic update*, mengelompokkan item per `shopId` untuk estimasi ongkir, dan membersihkan memori lokal saat logout.
- **Prakondisi**:
  - **Force-Login Cart**: Seluruh endpoint di `CartController` diproteksi oleh `@UseGuards(JwtAuthGuard)`. Backend **tidak** menyediakan *guest cart* anonim maupun endpoint `/api/v1/cart/merge`.
  - Pengguna wajib memiliki sesi JWT valid (`Authorization: Bearer <accessToken>` atau cookie sesi) sehingga `req.user.id` terisi oleh `JwtAuthGuard`.
  - Produk target terdaftar pada `ProductCatalogModule` dengan `shopId` valid.

---

## 2. Diagram Alur (Sequence Diagram)

```mermaid
sequenceDiagram
    autonumber
    actor Buyer as Customer (Storefront)
    participant Ctrl as CartController (JwtAuthGuard)
    participant Svc as CartService
    participant Prod as PRODUCT_CONTRACT
    participant DB as OrderPrismaService (PostgreSQL)

    Note over Buyer,DB: POST — verifikasi identitas produk/varian, toko, stok, dan harga dari sumber server
    Buyer->>Ctrl: POST /api/v1/cart/items { productId, variantId?, quantity }
    Ctrl->>Svc: addItemToCart(req.user.id, dto)
    Svc->>Prod: Ambil produk aktif, varian, harga, stok
    Svc->>DB: Serializable upsert dengan unique key (cart, product, shop, variant)
    Ctrl-->>Buyer: 201 Created / canonical error envelope

    Note over Buyer,DB: GET — evaluate-on-read, tanpa cascade delete
    Buyer->>Ctrl: GET /api/v1/cart
    Ctrl->>Svc: getCartByUserId(req.user.id)
    Svc->>DB: Upsert cart unik + ambil seluruh CartItem
    Svc->>Prod: Parallel batch hydration (PRODUCT_CONTRACT + VENDOR_CONTRACT)
    Svc->>Svc: Evaluasi availability, stok efektif, harga aktif, dan snapshot fallback
    Svc-->>Ctrl: Cart + summary + status per item
    Ctrl-->>Buyer: 200 OK (active & unavailable sections)

    Note over Buyer,DB: DELETE unavailable — ownership tetap terikat ke cart user
    Buyer->>Ctrl: DELETE /api/v1/cart/items/unavailable
    Ctrl->>Svc: removeUnavailableItems(req.user.id)
    Svc->>DB: Hapus hanya baris yang availability-nya UNAVAILABLE
    Ctrl-->>Buyer: 200 OK { deletedCount, deletedItemIds, cart }
```

---

## 3. Tahapan Eksekusi & Aturan Bisnis

### 3.1 Kontrak Endpoint & Validasi DTO (`CartController` & `cart.dto.ts`)

Seluruh rute berada di bawah prefix `/api/v1/cart` dengan guard `@UseGuards(JwtAuthGuard)` pada tiap handler:

| Method & Path | HTTP Status | DTO & Aturan Validasi | Perilaku Service |
|---|---|---|---|
| `GET /api/v1/cart` | `200 OK` | Tidak ada body | Upsert `Cart` unik milik user, lalu hidrasi seluruh `items` secara paralel via `PRODUCT_CONTRACT.getProductsBatch()` + `VENDOR_CONTRACT.getShopsDetailsBatch()` dan evaluasi via `cart-availability.policy.ts`. |
| `POST /api/v1/cart/items` | `201 Created` | `CreateCartItemDto`: `productId`, `quantity` (`@IsInt`, `@Min(1)`), opsional `shopId`, `price`, `variantId`, `variantName`. | `shopId`, harga, stok, dan label varian kanonis diverifikasi server; harga klien tidak dipercaya. Upsert transaksi Serializable memakai `(cartId, productId, shopId, variantKey)` dan membatasi 100 line unik. |
| `PATCH /api/v1/cart/items/:itemId` | `200 OK` | `UpdateCartItemDto`: `quantity` (`@IsInt`, `@Min(1)`). | Anti-IDOR dengan ownership user. Qty boleh turun saat stok berkurang (Opsi A); kenaikan di atas stok terbaru ditolak. |
| `DELETE /api/v1/cart/items/unavailable` | `200 OK` | Tidak ada body | Menghapus hanya item berstatus `UNAVAILABLE`, lalu mengembalikan cart terkini. `INSUFFICIENT_STOCK` tetap dipertahankan. |
| `DELETE /api/v1/cart/items/:itemId` | `204 No Content` | Param `itemId` | Verifikasi kepemilikan `where: { id: cartItemId, cart: { userId } }`, lalu hapus baris `CartItem`. |
| `DELETE /api/v1/cart` | `204 No Content` | Tidak ada body | Cari `cart` via `cart.findUnique({ where: { userId } })` lalu `cartItem.deleteMany({ where: { cartId: cart.id } })`. Header `Cart` tetap dipertahankan. |

Harga baseline tersimpan untuk mendeteksi perubahan; harga aktif response dihitung ulang dari katalog. Checkout tetap memverifikasi ulang harga/stoknya sebagai gerbang final.

### 3.2 Batch Hydration (Anti-N+1 Query)

Saat `GET /api/v1/cart` dipanggil dan `cart.items.length > 0`:

1. `CartService` mengumpulkan seluruh `productId` menjadi array `productIds`.
2. Memanggil `this.productContract.getProductsBatch(productIds)` dalam satu panggilan *in-process* (bukan *loop* query per item).
3. Menghidrasi produk dan toko dalam batch lalu mengevaluasi tujuh state: `AVAILABLE`, `INSUFFICIENT_STOCK`, `OUT_OF_STOCK`, `PRODUCT_INACTIVE`, `PRODUCT_DELETED`, `SHOP_UNAVAILABLE`, dan `VARIANT_UNAVAILABLE`.
4. Jika produk sudah tidak ada, response menggunakan snapshot nama/gambar/toko/kategori. `GET` tidak menghapus data: item out-of-stock dapat kembali `AVAILABLE` secara otomatis setelah restock dan item nonaktif tetap bisa ditinjau/hapus pembeli.
5. Stok efektif varian adalah minimum stok produk dan stok varian. `INSUFFICIENT_STOCK` tetap di grup aktif namun tidak dapat dipilih; pembeli memakai aksi eksplisit satu klik untuk menurunkan qty ke stok tersedia (Opsi A).
6. Harga aktif mengambil katalog; `addedPrice` menjadi pembanding untuk badge perubahan harga. Produk yang tidak ditemukan tidak menghasilkan false-positive perubahan harga.

### 3.3 Multi-Vendor Grouping & Kalkulasi Berat Paket

Karena setiap `CartItem` menyimpan `shopId` (dengan indeks `@@index([shopId])`), antarmuka Storefront mengelompokkan item keranjang berdasarkan `shopId` menjadi paket pengiriman terpisah (*1 Merchant = 1 Shipment Package*). Aturan berat yang digunakan untuk menanyakan tarif ongkir ke `POST /api/v1/shipping/options`:

- Berat per item diambil dari hasil hidrasi `item.product?.weight` (dalam gram).
- Jika metadata berat tidak tersedia atau bernilai `0`, sistem menggunakan **default 300 gram per unit** (konsisten dengan kalkulasi fallback di `ParentOrderService.createParentOrder()` yang menetapkan `const weight = product?.weight || 300; totalWeight += weight * item.quantity`).
- Total berat per toko: `totalShopWeight = sum(weightPerItem * item.quantity)`.

### 3.4 Optimistic UI, Rollback & Urutan Wajib Saat Logout

Pada sisi frontend Storefront (lihat juga [Optimistic Auth & Cart Sync](../../user-module/60-frontend-integration/optimistic-auth-and-cart-sync.md)):

1. **Optimistic Update + Rollback**:
   - Saat pengguna menekan tombol `+` / `-` atau *Hapus*, Zustand langsung memperbarui state UI agar respons terasa instan (0 ms perceived latency), sambil menyimpan *snapshot* state sebelumnya.
   - Jika request `POST /api/v1/cart/items` atau `PATCH /api/v1/cart/items/:itemId` gagal (misalnya `400 BAD_REQUEST` karena stok habis atau `429 RATE_LIMITED`), klien memulihkan *snapshot* state dan menampilkan *toast* pesan galat dari `error.message`.
2. **Urutan Wajib `clearCart()` Saat Logout**:
   - Saat pengguna klik **Keluar (Logout)**, klien **wajib** mengosongkan state keranjang lokal (`useCartStore.getState().resetLocalCart()` / menghapus cache lokal) sebelum atau bersamaan dengan `POST /api/v1/auth/logout` — **jangan** memanggil `DELETE /api/v1/cart` ke backend saat logout kecuali memang diinginkan mengosongkan keranjang server, karena keranjang di PostgreSQL bersifat persisten per `userId` agar pembeli tetap menemukan itemnya ketika login kembali di perangkat lain.
   - Sebaliknya, `DELETE /api/v1/cart` di backend dipanggil secara eksplisit oleh pengguna ("Kosongkan Keranjang") atau setelah seluruh item berhasil diubah menjadi pesanan (*post-checkout cleanup*).

---

## 4. Matriks Edge Cases, Kegagalan & Rollback

| Skenario / Edge Case | Perilaku Sistem | HTTP Status & `error.code` | Dampak / Rollback |
|---|---|---|---|
| Pengunjung anonim mengakses `/api/v1/cart` | Ditolak oleh `JwtAuthGuard` sebelum masuk controller | `401 UNAUTHORIZED` | Klien mengarahkan pengguna ke modal/halaman login (*Force-Login Cart*) |
| `quantity < 1` atau `productId` kosong | Ditolak `ValidationPipe` global | `400 VALIDATION_ERROR` | Tidak ada query ke DB atau modul lain |
| Produk nonaktif/terhapus, toko nonaktif, varian wajib/hilang, atau stok habis/kurang saat `POST` / `PATCH` | `CartService` melempar canonical `BadRequestAppException` | `400 CART_PRODUCT_UNAVAILABLE`, `CART_SHOP_UNAVAILABLE`, `CART_VARIANT_REQUIRED`, `CART_VARIANT_UNAVAILABLE`, `CART_OUT_OF_STOCK`, `CART_INSUFFICIENT_STOCK` | Tidak ada mutasi `CartItem`; `details` membawa `availableStock` tanpa membocorkan CUID di `message`; frontend rollback state |
| Jumlah baris unik mencapai batas maksimal (`100`) saat `POST` item baru | `CartService` melempar `ConflictAppException` | `409 CART_LIMIT_REACHED` | Tidak ada mutasi `CartItem`; pengguna diminta menghapus item lama terlebih dahulu |
| User A mencoba `PATCH` atau `DELETE` `itemId` milik User B | Query `where: { id: cartItemId, cart: { userId } }` mengembalikan `null` (*anti-IDOR*), melempar `NotFoundAppException` | `404 NOT_FOUND` | Data User B terlindungi; keberadaan ID tidak dibocorkan (`404`, bukan `403`) |
| Produk dihapus/dinonaktifkan/habis/toko suspended setelah masuk keranjang | `GET /api/v1/cart` tetap sukses (non-destructive); item dievaluasi menjadi `UNAVAILABLE` dengan fallback snapshot | `200 OK` | Frontend memindahkan item ke section *"Produk Tidak Tersedia"* (`selected: false`), tidak masuk subtotal/badge Navbar, dan otomatis pulih bila restock |
| Rate limit mutasi terlampaui | `ApiRateLimitGuard` membatasi profil `mutation` (`90 req/menit` untuk `/cart`) | `429 TOO_MANY_REQUESTS` + header `Retry-After` | Klien menahan retry dan memulihkan state UI |

---

## 5. Concurrency & Race Conditions

1. **Cart/CartItem Concurrent Writes**: `Cart.userId @unique`, `CartItem @@unique([cartId, productId, shopId, variantKey])`, transaksi Serializable, dan retry terbatas untuk konflik unik/serialisasi mencegah cart/line ganda dan lost updates.
2. **Migrasi Data Existing**: sebelum unique constraints diterapkan, audit/deduplicate cart dan baris lama, lalu backfill snapshot secara terkontrol. Jalankan dry-run dan backup terlebih dahulu; jangan menjalankan migrasi perubahan data tanpa persetujuan operasional.
3. **TOCTOU Stok Antara Cart & Checkout**:
   - Stok yang valid saat masuk keranjang bisa habis sebelum pembeli menekan *Bayar*. `ParentOrderService.createParentOrder()` melindungi gerbang checkout secara sinkron melalui `PRODUCT_CONTRACT.reserveStockAtomic()` (P0-5) sebelum menyimpan order ke PostgreSQL, serta melakukan kompensasi `releaseStockAtomic()` bila transaksi/pembayaran dibatalkan atau kedaluwarsa.

---

## 6. Observability, Audit & Domain Events

- **Audit Log**: Operasi keranjang tidak menulis ke tabel audit khusus karena sifatnya volatil dan berfrekuensi tinggi; semua request HTTP tetap tercatat oleh `HttpLoggerInterceptor` dengan header `x-trace-id` dan `x-response-time`.
- **Domain Events**: `CartService` **tidak** memancarkan domain event `EventEmitter2`. Seluruh integrasi lintas modul bersifat sinkron via `PRODUCT_CONTRACT` (`getProductById`, `getProductsBatch`) dan `VENDOR_CONTRACT` (`getShopDetails`, `getShopsDetailsBatch`).
- **Sinyal Monitoring**:
  - Lonjakan error `400 BAD_REQUEST` pada `POST /api/v1/cart/items` menandakan ketidaksinkronan cache stok di etalase produk.
  - Latensi `GET /api/v1/cart` yang melebihi `DB_SLOW_QUERY_THRESHOLD_MS` (`150 ms`) menandakan pertumbuhan jumlah item ekstrem atau bottleneck pada `PRODUCT_CONTRACT.getProductsBatch()`.

---

## 7. Referensi Silang

- Alur berikutnya: [Multi-Store Split Checkout](./multi-store-split-checkout.md)
- Estimasi ongkir per toko: [Kalkulator Ongkir & Legacy Order](./shipping-calculator-and-legacy-orders.md)
- Integrasi frontend auth & cart sync: [Optimistic Auth & Cart Sync](../../user-module/60-frontend-integration/optimistic-auth-and-cart-sync.md)
- Skema tabel `Cart` & `CartItem`: [ERD & Data Dictionary](../10-data-model/erd-and-data-dictionary.md)
- Referensi API Order Module: [API Reference Overview](../30-api-reference/README.md)
- Kontrol keamanan & rate limit: [Security Controls](../40-security/security-controls.md)
