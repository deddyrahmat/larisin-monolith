---
title: Siklus Hidup Keranjang Belanja & Sinkronisasi Sesi (Cart & Session Lifecycle)
module: order-module
doc_type: explanation
status: stable
owner: "@team-order"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/order/controller/cart.controller.ts
  - src/modules/order/service/cart.service.ts
  - src/modules/order/dto/cart.dto.ts
  - src/prisma/order/schema.prisma
  - src/modules/product-catalog/contract/product.contract.ts
---

# Siklus Hidup Keranjang Belanja & Sinkronisasi Sesi (Cart & Session Lifecycle)

Dokumen ini menjelaskan arsitektur keranjang belanja berbasis **Force-Login Cart** di `OrderModule`, alur CRUD `GET/POST/PATCH/DELETE /api/v1/cart`, validasi stok sinkron terhadap `ProductCatalogModule`, hidrasi produk secara *batch* (*anti-N+1*), pengelompokan multi-toko (*multi-vendor grouping* berdasarkan `shopId`) beserta kalkulasi berat paket (default 300 gram/item), pola *Optimistic UI* dengan *rollback* di klien Storefront, serta urutan wajib pembersihan keranjang lokal saat logout.

---

## 1. Konteks, Aktor & Prakondisi

- **Tujuan Bisnis**: Menyediakan satu keranjang belanja terpusat per akun pembeli yang mendukung pembelian lintas beberapa toko sekaligus (*multi-vendor cart*), memastikan ketersediaan stok dicek sebelum item tersimpan di database, serta mencegah kebocoran data keranjang antar-pengguna di perangkat bersama.
- **Aktor Terlibat**:
  - **Customer (Pembeli Terautentikasi)**: Membaca isi keranjang, menambah produk, mengubah kuantitas, menghapus satu item, atau mengosongkan seluruh keranjang.
  - **Sistem (`CartController`, `CartService`, `PRODUCT_CONTRACT`)**: Menegakkan autentikasi JWT, mengecek stok ke `ProductCatalogModule`, menghidrasi metadata produk, dan menyimpan data di PostgreSQL (`larisin_orders`).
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

    Note over Buyer,DB: Fase 1 — Tambah Item ke Keranjang (POST /api/v1/cart/items)
    Buyer->>Ctrl: POST /api/v1/cart/items { productId, shopId, quantity, price }
    Ctrl->>Svc: addItemToCart(req.user.id, dto)
    Svc->>Prod: checkStockAvailability(productId, quantity)
    alt Stok tidak cukup atau produk tidak aktif
        Prod-->>Svc: false
        Svc-->>Ctrl: throw BadRequestAppException (400 BAD_REQUEST)
        Ctrl-->>Buyer: 400 Error Envelope (UI rollback optimistic item)
    else Stok tersedia
        Prod-->>Svc: true
        Svc->>DB: cart.findFirst({ where: { userId } }) atau cart.create()
        Svc->>DB: cartItem.findFirst({ where: { cartId, productId, shopId } })
        alt Item sudah ada di keranjang
            Svc->>DB: cartItem.update({ quantity: existing.quantity + quantity })
        else Item baru
            Svc->>DB: cartItem.create({ cartId, productId, shopId, quantity, price })
        end
        DB-->>Svc: CartItem
        Svc-->>Ctrl: CartItem
        Ctrl-->>Buyer: 201 Created (ResponseInterceptor Envelope)
    end

    Note over Buyer,DB: Fase 2 — Ambil & Hidrasi Keranjang (GET /api/v1/cart)
    Buyer->>Ctrl: GET /api/v1/cart
    Ctrl->>Svc: getCartByUserId(req.user.id)
    Svc->>DB: cart.findFirst({ where: { userId }, include: { items: true } })
    alt Cart belum ada
        Svc->>DB: cart.create({ data: { userId }, include: { items: true } })
    end
    opt cart.items.length > 0
        Svc->>Prod: getProductsBatch(productIds)
        Prod-->>Svc: Map<productId, ProductSnapshot>
        Svc->>Svc: Hydrate setiap item dengan field product (atau null)
    end
    Svc-->>Ctrl: Cart dengan hydratedItems
    Ctrl-->>Buyer: 200 OK (Frontend groupBy shopId & hitung berat)
```

---

## 3. Tahapan Eksekusi & Aturan Bisnis

### 3.1 Kontrak Endpoint & Validasi DTO (`CartController` & `cart.dto.ts`)

Seluruh rute berada di bawah prefix `/api/v1/cart` dengan guard `@UseGuards(JwtAuthGuard)` pada tiap handler:

| Method & Path | HTTP Status | DTO & Aturan Validasi | Perilaku Service |
|---|---|---|---|
| `GET /api/v1/cart` | `200 OK` | Tidak ada body | Auto-create `Cart` jika belum ada, lalu hidrasi seluruh `items` memakai `PRODUCT_CONTRACT.getProductsBatch(productIds)`. |
| `POST /api/v1/cart/items` | `201 Created` | `CreateCartItemDto`: `productId` (`@IsString`, `@IsNotEmpty`), `shopId` (`@IsString`, `@IsNotEmpty`), `quantity` (`@IsNumber`, `@Min(1)`), `price` (`@IsNumber`), opsional `variantId`, `variantName`. | Cek stok sinkron via `checkStockAvailability(productId, quantity)`. Jika kombinasi `(cartId, productId, shopId)` sudah ada, lakukan penambahan (`existingItem.quantity + quantity`); jika belum, buat baris `CartItem` baru. |
| `PATCH /api/v1/cart/items/:itemId` | `200 OK` | `UpdateCartItemDto`: `quantity` (`@IsNumber`, `@Min(1)`). | Verifikasi kepemilikan (*anti-IDOR*) via `where: { id: cartItemId, cart: { userId } }`. Cek stok terhadap `quantity` baru lalu update. |
| `DELETE /api/v1/cart/items/:itemId` | `204 No Content` | Param `itemId` | Verifikasi kepemilikan `where: { id: cartItemId, cart: { userId } }`, lalu hapus baris `CartItem`. |
| `DELETE /api/v1/cart` | `204 No Content` | Tidak ada body | Panggil `getCartByUserId(userId)` lalu `cartItem.deleteMany({ where: { cartId: cart.id } })`. Header `Cart` tetap dipertahankan. |

> [!WARNING] Implementation Note
> 1. **Field Varian di DTO Belum Disimpan ke Database**: `CreateCartItemDto` menerima properti opsional `variantId` dan `variantName`, tetapi model `CartItem` di `src/prisma/order/schema.prisma` belum memiliki kolom varian, dan `CartService.addItemToCart()` hanya mendestrukturisasi `{ productId, shopId, quantity, price }`.
> 2. **Cek Stok Tambahan pada Item Eksisting**: Saat `addItemToCart()` mendeteksi item yang sudah ada (`existingItem`), pengecekan `checkStockAvailability(productId, quantity)` dilakukan terhadap `quantity` tambahan (*delta*), bukan terhadap total kumulatif `existingItem.quantity + quantity`. Pengecekan kuantitas penuh hanya terjadi saat `PATCH /api/v1/cart/items/:itemId`.
> 3. **Harga di `CartItem` Bersifat Snapshot Sementara**: Kolom `CartItem.price` (`Decimal(12, 2)`) menyimpan nilai `price` yang dikirim klien saat *add-to-cart*. Harga tersebut **bukan** sumber kebenaran saat checkout; `ParentOrderService.createParentOrder()` memverifikasi ulang harga resmi terhadap `ProductCatalogModule` saat checkout (lihat [Multi-Store Split Checkout](./multi-store-split-checkout.md)).

### 3.2 Batch Hydration (Anti-N+1 Query)

Saat `GET /api/v1/cart` dipanggil dan `cart.items.length > 0`:

1. `CartService` mengumpulkan seluruh `productId` menjadi array `productIds`.
2. Memanggil `this.productContract.getProductsBatch(productIds)` dalam satu panggilan *in-process* (bukan *loop* query per item).
3. Mengembalikan setiap item dengan properti tambahan `product: productMap.get(item.productId) || null` agar Storefront bisa menampilkan nama terbaru, gambar, stok terkini, berat produk, serta mendeteksi produk yang sudah dihapus/diarsipkan (`product === null`).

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
| `quantity < 1` atau `productId`/`shopId` kosong | Ditolak `ValidationPipe` global | `400 VALIDATION_ERROR` | Tidak ada query ke DB atau `ProductCatalogModule` |
| Stok produk tidak mencukupi / produk tidak ditemukan saat `POST` atau `PATCH` | `productContract.checkStockAvailability()` mengembalikan `false`, service melempar `BadRequestAppException` | `400 BAD_REQUEST` | Tidak ada mutasi `CartItem`; frontend melakukan *rollback* optimistic state |
| User A mencoba `PATCH` atau `DELETE` `itemId` milik User B | Query `where: { id: cartItemId, cart: { userId } }` mengembalikan `null` (*anti-IDOR*), melempar `NotFoundAppException` | `404 NOT_FOUND` | Data User B terlindungi; keberadaan ID tidak dibocorkan (`404`, bukan `403`) |
| Produk dihapus penjual setelah masuk keranjang | `getProductsBatch()` tidak memuat ID tersebut; `GET /api/v1/cart` tetap sukses dengan `item.product = null` | `200 OK` | Frontend menandai item tidak tersedia dan menonaktifkan tombol checkout untuk item tersebut |
| Rate limit mutasi terlampaui | `ApiRateLimitGuard` membatasi profil `mutation` (`90 req/menit` untuk `/cart`) | `429 TOO_MANY_REQUESTS` + header `Retry-After` | Klien menahan retry dan memulihkan state UI |

---

## 5. Concurrency & Race Conditions

1. **Duplicate `Cart` Row pada Request Paralel Pertama Kali**:
   - Skema `Cart` di `src/prisma/order/schema.prisma` hanya memiliki `@@index([userId])` (bukan `@unique` pada `userId`). Jika dua tab browser memanggil `GET /api/v1/cart` atau `POST /api/v1/cart/items` pada milidetik yang sama untuk pengguna baru, keduanya dapat melewati `findFirst()` dan mengeksekusi `cart.create()`, menghasilkan lebih dari satu baris `Cart` untuk `userId` yang sama.
2. **Duplicate `CartItem` atau Lost Update Kuantitas**:
   - `CartItem` tidak memiliki *composite unique constraint* `@@unique([cartId, productId, shopId])` dan `addItemToCart()` memakai pola `findFirst()` diikuti `update({ quantity: existingItem.quantity + quantity })` tanpa transaksi atau operasi atomik `increment`. Klik tombol *"Tambah ke Keranjang"* ganda secara bersamaan dapat menyebabkan *lost update* atau baris `CartItem` terduplikasi.
   - **Mitigasi Klien Saat Ini**: Frontend wajib menerapkan *debounce* / *in-flight lock* per `productId` pada tombol tambah dan stepper kuantitas.
3. **TOCTOU Stok Antara Cart & Checkout**:
   - Stok yang valid saat masuk keranjang bisa habis sebelum pembeli menekan *Bayar*. **Catatan realitas kode saat ini**: `ParentOrderService.createParentOrder()` saat ini **tidak** memanggil `PRODUCT_CONTRACT.checkStockAvailability()` secara sinkron saat checkout (hanya `CartService` dan legacy `OrderService` yang memanggilnya); pengurangan stok dijalankan secara asinkron pasca-checkout melalui listener event `parent_order.created` di `ProductCatalogModule`. Lihat detail risiko *overselling* di [Multi-Store Split Checkout](./multi-store-split-checkout.md) dan [Rating & Inventory Sync](../../product-catalog-module/20-business-flows/rating-and-inventory-sync.md).

---

## 6. Observability, Audit & Domain Events

- **Audit Log**: Operasi keranjang tidak menulis ke tabel audit khusus karena sifatnya volatil dan berfrekuensi tinggi; semua request HTTP tetap tercatat oleh `HttpLoggerInterceptor` dengan header `x-trace-id` dan `x-response-time`.
- **Domain Events**: `CartService` **tidak** memancarkan domain event `EventEmitter2`. Seluruh integrasi dengan `ProductCatalogModule` bersifat sinkron via `PRODUCT_CONTRACT` (`checkStockAvailability`, `getProductsBatch`).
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
