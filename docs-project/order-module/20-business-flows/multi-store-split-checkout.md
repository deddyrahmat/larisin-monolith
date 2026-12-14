---
title: Checkout Multi-Toko & Pemisahan Pesanan (Multi-Store Split Checkout)
module: order-module
doc_type: explanation
status: stable
owner: "@team-order"
last_reviewed: 2026-12-08
source_of_truth:
  - src/modules/order/controller/order.controller.ts
  - src/modules/order/service/parent-order.service.ts
  - src/modules/order/dto/order.dto.ts
  - src/modules/order/contract/order-contract.impl.ts
  - src/modules/payment/service/payment.service.ts
  - src/prisma/order/schema.prisma
---

# Checkout Multi-Toko & Pemisahan Pesanan (Multi-Store Split Checkout)

Dokumen ini menjelaskan arsitektur **Multi-Store Split Checkout** di `OrderModule`: bagaimana satu transaksi pembeli (`POST /api/v1/orders/parent`) dipecah secara atomik menjadi satu `ParentOrder` (tagihan gabungan) dan `N` buah `SubOrder` (1 paket pengiriman per toko), mencakup validasi toko aktif, anti-manipulasi harga & ongkir di sisi server, penerapan komisi platform dinamis, penebusan voucher atomik, pemancaran event domain, hingga serah terima (*handoff*) ke `PaymentModule` (Midtrans Snap).

---

## 1. Konteks, Aktor & Prakondisi

- **Tujuan Bisnis**: Memungkinkan pembeli membayar produk dari berbagai toko berbeda dalam **satu kali pembayaran** (single Midtrans Snap checkout), sementara setiap penjual menerima, mengemas, mengirim, dan mendapatkan penyelesaian dana (*escrow settlement*) secara independen melalui `SubOrder` masing-masing.
- **Aktor Terlibat**:
  - **Customer (Pembeli Terautentikasi)**: Mengirim payload checkout (`items`, alamat pengiriman, `selectedShipping` per toko, dan opsional `voucherId`).
  - **OrderModule (`OrderController`, `ParentOrderService`, `InternalShippingService`)**: Memverifikasi harga, status toko, ongkir, voucher, lalu membuat 1 `ParentOrder` + `N` `SubOrder` secara atomik.
  - **VendorModule (`VENDOR_CONTRACT`)**: Memvalidasi status keaktifan toko dan mengambil kota asal pengiriman (`shippingGatewayCityId`).
  - **ProductCatalogModule (`PRODUCT_CONTRACT`)**: Menyediakan harga resmi, diskon toko, dan metadata kategori produk.
  - **PaymentModule (`ORDER_CONTRACT`)**: Mengambil snapshot `totalAmount` dan kepemilikan `ParentOrder` untuk menerbitkan token Midtrans Snap.
- **Prakondisi**:
  - Pembeli telah terautentikasi (`JwtAuthGuard`). Controller menimpa `userId` DTO dengan `req.user.id` untuk mencegah spoofing identitas pembeli.
  - Setiap `shopId` pada `items` berstatus `ACTIVE` atau `ACTIVE_VERIFIED` di `VendorModule`.
  - Kurir pada `selectedShipping` termasuk dalam daftar `['jne', 'pos', 'tiki', 'jnt', 'sicepat', 'anteraja', 'standard']`.
  - Jika `voucherId` disertakan, voucher harus sudah diklaim pengguna (`UserVoucher.isUsed === false`) dan memenuhi syarat kategori serta minimum belanja.

---

## 2. Diagram Alur (Sequence Diagram)

```mermaid
sequenceDiagram
    autonumber
    actor Buyer as Customer (Storefront)
    participant Ctrl as OrderController (JwtAuthGuard)
    participant Svc as ParentOrderService
    participant Prod as PRODUCT_CONTRACT
    participant Vnd as VENDOR_CONTRACT
    participant Ship as InternalShippingService
    participant DB as OrderPrismaService (PostgreSQL)
    participant Evt as EventEmitter2
    participant Pay as PaymentModule (Midtrans Snap)

    Buyer->>Ctrl: POST /api/v1/orders/parent (CreateParentOrderDto)
    Ctrl->>Svc: createParentOrder({ ...dto, userId: req.user.id })

    Svc->>Prod: getProductsBatch(productIds)
    Prod-->>Svc: Map<productId, ProductSnapshot>
    Svc->>Svc: Anti-Price-Tampering (override jika selisih > Rp 1)
    Svc->>Svc: groupItemsByShop(items) -> Map<shopId, items[]>

    loop Untuk setiap shopId
        Svc->>Vnd: getShopDetails(shopId)
        Vnd-->>Svc: Shop (wajib ACTIVE / ACTIVE_VERIFIED)
    end

    loop Untuk setiap selectedShipping
        Svc->>Vnd: getShopDetails(selection.shopId) -> originCityId
        Svc->>Ship: getShippingCost({ origin, destination, weight, courier })
        Ship-->>Svc: ShippingCost (catatan: cek selisih > 500 dead code; fail-open)
    end

    Svc->>DB: platformSettings.findUnique({ where: { id: "global" } })
    DB-->>Svc: commissionRate (default 2.0%)
    Svc->>Svc: calculateOrderTotals (Decimal.js)

    opt voucherId disertakan
        Svc->>DB: userVoucher.findFirst({ voucherId, userId, isUsed: false })
        Svc->>Svc: validateVoucherEligibility(voucher, items, productMap, subtotal)
    end

    Svc->>DB: BEGIN prisma.$transaction
    opt userVoucherToMark ada
        Svc->>DB: userVoucher.updateMany({ where: { id, isUsed: false }, data: { isUsed: true } })
    end
    Svc->>DB: parentOrder.create({ status: PENDING, paymentStatus: UNPAID, ... })
    loop Untuk setiap shopId
        Svc->>DB: subOrder.create({ parentOrderId, shopId, adminFeePercent, items: create[] })
    end
    Svc->>DB: COMMIT prisma.$transaction

    Svc->>Evt: emit("parent_order.created", payload)
    loop Untuk setiap SubOrder
        Svc->>Evt: emit("order.new_seller", payload)
    end
    Svc-->>Ctrl: ParentOrderResponseDto
    Ctrl-->>Buyer: 201 Created (ResponseInterceptor Envelope)

    Note over Buyer,Pay: Fase Handoff Pembayaran (Midtrans Snap)
    Buyer->>Pay: POST /api/v1/payments/create { orderId: parentOrder.id }
    Pay->>DB: ORDER_CONTRACT.getOrderById(parentOrder.id)
    DB-->>Pay: { totalAmount, userId, status, paymentStatus }
    Pay-->>Buyer: Snap Token & Redirect URL
```

---

## 3. Tahapan Eksekusi & Aturan Bisnis

### 3.1 Single Shipment Package per Merchant & Anti-Price-Tampering

1. **Verifikasi Harga & Diskon Toko di Sisi Server**:
   - `ParentOrderService.createParentOrder()` memanggil `PRODUCT_CONTRACT.getProductsBatch(productIds)` sekali untuk semua produk unik di keranjang.
   - Untuk setiap item yang ditemukan di `productMap`, sistem menghitung harga resmi menggunakan **`computeDiscountedUnitPrice(realProd.price, realProd.discountPercent || 0)`** (`HALF_UP` pada nominal diskon: `base - ROUND_HALF_UP(base * discountPercent / 100)`), identik 100% dengan `@larisin/utils` di B2C.
   - Jika `Number(realPrice) !== Number(item.price)` (tanpa toleransi Rp 1), sistem mencatat log warning `[Anti-Price Tampering]` dan **menimpa** `item.price` dengan `realPrice.toNumber()`.
2. **Pengelompokan Paket per Toko (`groupItemsByShop`)**:
   - Seluruh `items` dikelompokkan berdasarkan `shopId` sehingga **1 toko = 1 `SubOrder` = 1 paket pengiriman**.
3. **Validasi Toko Aktif**:
   - Untuk setiap `shopId` unik, sistem memanggil `VENDOR_CONTRACT.getShopDetails(shopId)`.
   - Jika `shop.status !== 'ACTIVE' && shop.status !== 'ACTIVE_VERIFIED'`, transaksi ditolak dengan `400 Bad Request`.

### 3.2 Verifikasi Ongkos Kirim Server-Side (Niat Desain vs Realitas Kode)

Untuk setiap entri pada `createParentOrderDto.selectedShipping` (`parent-order.service.ts:527-595`):

- **Kota Asal vs Kota Tujuan (Namespace Mismatch)**: Kota asal diambil dari `shopData.shippingGatewayCityId || '501'` (ID RajaOngkir, mis. `'153'`), sedangkan kota tujuan dibaca dari `createParentOrderDto.shippingAddressCityCode || '501'`. Perhatikan bahwa nama field `shippingAddressCityCode` mengundang pengiriman kode Kemendagri 4-digit (mis. `'3174'` untuk Jakarta Selatan). Jika frontend mengirim `'3174'` padahal toko memakai `'153'`, perbandingan string ketat `'153' !== '3174'` di `InternalShippingService` akan memicu surcas antar-kota **`+Rp 10.000`** meskipun alamat berada di kota yang sama!
- **Berat Default dari DTO Klien**: Berat total paket per toko dihitung dari field `(item as any).weight` di payload DTO klien (default **300 gram** per unit jika kosong/`<= 0`, fallback total **1000 gram** jika `0`), **bukan** dari `Product.weight` pada `productMap` hasil `PRODUCT_CONTRACT.getProductsBatch()`.
- **Bug Fail-Open Verifikasi Ongkir (`parent-order.service.ts:564-594`)**:
  - **Niat desain**: Server memanggil `InternalShippingService.getShippingCost(...)` lalu menolak checkout dengan `400 BadRequestException` jika selisih ongkir klien vs server `> Rp 500`.
  - **Perilaku aktual di kode**: `ShippingSelectionDto.courierName` divalidasi oleh `@IsIn(['jne', 'pos', 'tiki', 'jnt', 'sicepat', 'anteraja', 'standard'])` (kode kurir), sedangkan array `realShipping.costs` mengembalikan `c.service` berisi nama layanan (`'REG'`, `'YES'`, `'Pos Reguler'`, `'ECO'`). Akibatnya, syarat pertama `c.service === selection.courierName` **selalu bernilai `false`**.
  - Dengan demikian, `matchedCost` hanya terisi jika syarat kedua `c.cost[0].value === selection.shippingCost` bernilai `true` (selisih tepat `0`). Konsekuensinya:
    1. Blok `if (matchedCost !== null && Math.abs(matchedCost - selection.shippingCost) > 500)` **tidak pernah bisa tercapai (*dead code*)**.
    2. Jika klien memanipulasi `selection.shippingCost` ke nominal selain tarif server (misalnya `0` atau `1000`), `matchedCost` tetap `null` dan eksekusi jatuh ke cabang `else` (`shippingByShop.set(selection.shopId, selection.shippingCost)`) — nominal klien **diterima begitu saja (*fail-open*)**!

### 3.3 Komisi Platform Dinamis, Alokasi Voucher Prorata & Formula Total Pembayaran

1. **Tarif Komisi Dinamis & Pembulatan `CEIL`**:
   - Mengambil `commissionRate` (`Decimal(5, 2)`) dari `PlatformSettings` (`id = 'global'`); jika belum ada atau query gagal, fallback ke **`2%`** (`new Decimal(2)`).
   - **Aturan Dasar Komisi (`computePlatformCommission`)**: `adminFee = CEIL(shopSubtotal × (adminFeePercent / 100))` (setara Excel `=ROUNDUP(Subtotal * Tarif%, 0)`). Biaya admin **hanya** dikenakan pada subtotal produk dan **tidak pernah** dikenakan pada biaya pengiriman (`shippingCost`).
2. **Subsidi Voucher 100% Ditanggung Platform & Alokasi Prorata Item-Level**:
   - Aturan **1 Transaksi = 1 Voucher** (hanya 1 `voucherId` per `ParentOrder`).
   - Jika `voucherId` valid, `VoucherService.prepareCheckoutVoucher()` mengevaluasi kelayakan (termasuk `minPurchaseBasis`: `ELIGIBLE_ITEMS` vs `CART_TOTAL`, dengan diskon `PERCENTAGE` dibulatkan `FLOOR` dan selalu di-cap terhadap `qualifyingSubtotal`) lalu menjalankan `allocateVoucherDiscountProrata()` (*Hamilton Largest Remainder Method*, tie-breaker `subtotal tertinggi → item terakhir`) untuk menghasilkan alokasi presisi per item (`SubOrderItem.allocatedDiscount`) dan per toko (`SubOrder.discountAmount`) dengan selisih **Rp 0**.
   - `calculateCheckoutPricing()` menegakkan `assertOrderAccountingInvariants()` sebelum persistensi sehingga seluruh 5 invarian akuntansi (`SUM(item) == shop`, `SUM(shop) == parent`, `totalAmount + discount == SUM(netPayout) + totalAdminFee`) terpenuhi tepat **Rp 0**.
   - *(Catatan: Voucher Gratis Ongkir khusus dijadwalkan di Phase 2 setelah perbaikan verifikasi ongkir fail-open; voucher seed `ONGKIRFREE` telah diganti menjadi voucher potongan belanja `HEMAT20K`.)*
   - Tagihan `ParentOrder`: `totalAmount = Decimal.max(0, subtotal + totalShippingCost - discountAmount)`.
   - Tagihan `SubOrder`: `totalAmount = shopSubtotal + shippingCost` (tetap penuh, tidak dipotong diskon voucher), `SubOrder.discountAmount` menyimpan porsi subsidi toko tersebut (`0` untuk toko non-eligible), dan `NetPayout = shopSubtotal + shippingCost - adminFee`.

### 3.4 Persistensi Atomik (`prisma.$transaction`) & Pemancaran Event

Di dalam satu `this.prisma.$transaction`:

1. **Penebusan Voucher Kondisional (First-Pay, First-Served & Anti-Double-Spending)**:
   - `VoucherService.markVoucherRedeemedInTx()` mengeksekusi dua update atomik dalam transaksi yang sama:
     1. `UPDATE vouchers SET "usedCount" = "usedCount" + 1 WHERE id = $1 AND "deletedAt" IS NULL AND "endedAt" IS NULL AND "isActive" = true AND "usedCount" < "quota"` (jika `0` baris terpengaruh → rollback dengan `409 VOUCHER_QUOTA_EXHAUSTED`).
     2. `UPDATE user_vouchers SET "isUsed" = true, "usedAt" = NOW() WHERE id = $1 AND "isUsed" = false` (jika `0` baris → rollback dengan `409 VOUCHER_ALREADY_USED`).
2. **Pembuatan `ParentOrder`**: Status awal `PENDING`, `paymentStatus: UNPAID`, lengkap dengan snapshot alamat penerima (perhatikan: `shippingAddressCityCode` dibaca dari DTO untuk hitung ongkir, namun tidak ikut ditulis ke kolom `ParentOrder.shippingAddressCityCode` di blok `create`).
3. **Pembuatan `N` `SubOrder` + `SubOrderItem`**: Status awal `PENDING`, `paymentStatus: UNPAID`, termasuk `SubOrder.discountAmount` persisten serta *nested create* snapshot nama produk, gambar, `categoryId`, harga terverifikasi, kuantitas, subtotal item, dan `allocatedDiscount`.

Setelah transaksi berhasil di-*commit*:

- Memancarkan event `parent_order.created` (payload mencakup `parentOrderId`, ringkasan finansial, dan array `subOrders` beserta `items[]`) — didengar oleh `ProductCatalogModule` (pengurangan stok) dan `NotificationModule`.
- Untuk setiap `SubOrder`, memancarkan `order.new_seller` — didengar oleh `NotificationModule` untuk memberi tahu penjual.

### 3.5 Handoff ke PaymentModule (Midtrans Snap)

Setelah klien menerima `201 Created` beserta `data.id` (`parentOrderId`), klien memanggil endpoint inisiasi pembayaran di `PaymentModule`. `PaymentService` **tidak** mempercayai nominal dari frontend, melainkan memanggil `ORDER_CONTRACT.getOrderById(parentOrderId)` untuk membaca `{ totalAmount, userId, status, paymentStatus }` langsung dari database `larisin_orders` dan memvalidasi bahwa `orderData.userId === dto.userId` (*anti-IDOR*) sebelum membuat transaksi Midtrans Snap.

> [!WARNING] Implementation Note
> Beberapa keterbatasan pada implementasi `ParentOrderService.createParentOrder()` saat ini yang wajib diketahui tim engineering:
> 1. **Tidak Ada Enforcement `Idempotency-Key`**: Endpoint `POST /api/v1/orders/parent` belum memeriksa header `Idempotency-Key`. Jika klien melakukan retry akibat *network timeout*, server akan membuat `ParentOrder` duplikat.
> 2. **Tidak Ada Validasi Stok Sinkron (`checkStockAvailability`) di Checkout**: Tidak seperti `CartService`, `createParentOrder()` tidak memanggil `PRODUCT_CONTRACT.checkStockAvailability()` sebelum membuat pesanan; pengurangan stok bergantung secara asinkron pada listener event `parent_order.created` di `ProductCatalogModule`.
> 3. **Fallback Harga & Bug Fail-Open Verifikasi Ongkir**:
>    - Jika `productMap.get(item.productId)` bernilai `undefined` (produk tidak ditemukan di katalog), loop anti-tampering melewati item tersebut dan tetap memakai `item.price` dari klien.
>    - Pada verifikasi ongkir (`parent-order.service.ts:564-594`), karena `selection.courierName` adalah kode kurir (`jne`/`pos`/...) sedangkan `c.service` adalah nama layanan (`REG`/`YES`/`Pos Reguler`/`ECO`), cabang `throw BadRequestException` untuk selisih `> Rp 500` menjadi **dead code**; nominal ongkir yang dimanipulasi klien jatuh ke cabang `else` (*fail-open*) dan diterima begitu saja. Selain itu, berat paket diambil dari DTO klien (default `300g`/unit, bukan `Product.weight`), dan mismatch kode kota Kemendagri vs RajaOngkir dapat memicu surcas antar-kota `+Rp 10.000`.
> 4. **Raw NestJS Exceptions**: `ParentOrderService` melempar `BadRequestException` / `NotFoundException` bawaan NestJS (bukan `BadRequestAppException` dengan `ErrorCode` khusus), sehingga `GlobalExceptionFilter` memetakannya ke kode error generik `BAD_REQUEST` / `NOT_FOUND`.
> 5. **Kolom `shippingAddressCityCode` Tidak Tersimpan**: Meskipun ada pada model `ParentOrder`, `tx.parentOrder.create()` saat ini tidak meneruskan `shippingAddressCityCode` ke database.

---

## 4. Matriks Edge Cases, Kegagalan & Rollback

| Skenario / Edge Case | Perilaku Sistem | HTTP Status & `error.code` | Dampak / Rollback |
|---|---|---|---|
| Harga item dari klien berbeda > Rp 1 dari katalog | Harga item ditimpa diam-diam (*override*) dengan harga katalog + diskon toko dan dicatat di warning log | `201 Created` | Pesanan tetap dibuat menggunakan harga resmi server |
| Salah satu toko berstatus non-aktif (mis. `SUSPENDED` / `PENDING_KYC`) | `createParentOrder()` melempar `BadRequestException` sebelum transaksi DB | `400 BAD_REQUEST` | Tidak ada `ParentOrder`, `SubOrder`, atau mutasi voucher |
| Nominal ongkir klien tidak cocok dengan tarif server (`parent-order.service.ts:564-594`) | Karena `c.service === selection.courierName` selalu `false`, blok `throw > 500` adalah *dead code*; request jatuh ke cabang `else` dan memakai `selection.shippingCost` dari klien (*fail-open*) | `201 Created` | **Celah keamanan (Security Backlog)**: ongkir termanipulasi tetap lolos sampai diperbaiki menjadi *fail-closed* |
| Voucher belum diklaim, sudah terpakai, kedaluwarsa, atau kategori tidak sesuai | Ditolak oleh `validateVoucherEligibility()` atau `updateMany({ isUsed: false }).count === 0` | `400 BAD_REQUEST` | Seluruh transaksi DB di-*rollback* otomatis oleh Prisma |
| Kegagalan saat `tx.subOrder.create()` pada toko ke-2 dari 3 toko | PostgreSQL me-rollback seluruh `prisma.$transaction` | `500 INTERNAL_SERVER_ERROR` | `ParentOrder` tidak tercipta dan `UserVoucher.isUsed` kembali `false` |
| Kegagalan memancarkan event `parent_order.created` / `order.new_seller` | Exception ditangkap di blok `try/catch` dan dicatat via `logger.warn` | `201 Created` | Pesanan tetap tersimpan di DB, tetapi notifikasi/pengurangan stok asinkron dapat terlewat |

---

## 5. Concurrency & Race Conditions

1. **Double-Spending & Race Kuota Pakai Voucher via Checkout Paralel**:
   - **Terlindungi (PostgreSQL Atomik)**: `VoucherService.markVoucherRedeemedInTx()` memanfaatkan atomic conditional SQL `WHERE "usedCount" < "quota"` pada `vouchers` dan `WHERE id = $1 AND "isUsed" = false` pada `user_vouchers` dalam `$transaction` yang sama. Jika beberapa pembeli berlomba memperebutkan kuota pakai terakhir, hanya transaksi yang lolos guard SQL yang berhasil; sisanya rollback otomatis dengan `409 VOUCHER_QUOTA_EXHAUSTED` (0 in-memory fallback).
2. **Duplicate Order Submission (Double-Click Checkout)**:
   - Karena belum ada `Idempotency-Key`, dua klik tombol *"Buat Pesanan"* yang lolos *debounce* frontend (tanpa voucher) akan menghasilkan dua `ParentOrder` terpisah.
   - `ApiRateLimitGuard` membatasi endpoint `/orders` pada profil `transactional_write` (`30 req/menit`).
3. **Overselling Stok Saat Flash Sale**:
   - Karena `createParentOrder()` tidak melakukan reservasi stok sinkron sebelum `COMMIT`, dua pembeli yang checkout item terakhir bersamaan dapat sama-sama berhasil membuat `ParentOrder` berstatus `PENDING`.

---

## 6. Observability, Audit & Domain Events

- **Audit Log**: Snapshot lengkap harga, diskon, komisi (`adminFeePercent`, `adminFeeAmount`), kurir, dan alamat pengiriman tersimpan permanen di `parent_orders`, `sub_orders`, dan `sub_order_items`.
- **Domain Events (`EventEmitter2`)**:
  - `parent_order.created`: Dipancarkan 1x per checkout; payload mencakup `parentOrderId`, `userId`, `totalAmount`, `subtotal`, `totalShippingCost`, `discountAmount`, dan `subOrders[].items[]`. Didengar oleh `ProductCatalogModule` dan `NotificationModule`.
  - `order.new_seller`: Dipancarkan 1x per `SubOrder`; payload mencakup `subOrderId`, `parentOrderId`, `shopId`, `shopName`, `items[]`, `subtotal`, `shippingCost`, `courierName`. Didengar oleh `NotificationModule`.
- **Sinyal Monitoring**:
  - Log `[Anti-Price Tampering]` berulang dari satu `userId`/IP mengindikasikan percobaan manipulasi payload checkout.
  - Log `Failed to publish Kafka events for order creation` (catatan: pesan log historis ini merujuk pada kegagalan `EventEmitter2` / `getParentOrderById` pasca-commit) perlu di-alert karena dapat menyebabkan *stock drift*.

---

## 7. Referensi Silang

- Tahap sebelumnya: [Cart & Session Lifecycle](./cart-and-session-lifecycle.md)
- Validasi voucher & promo: [Vouchers & Promo Security](./vouchers-and-promo-security.md)
- Alur setelah dibayar: [Order State Machine & Fulfillment](./order-state-machine-and-fulfillment.md)
- Kalkulasi ongkir internal: [Shipping Calculator & Legacy Orders](./shipping-calculator-and-legacy-orders.md)
- Pengaturan `commissionRate`: [Platform Settings & Cross-Module Boundaries](./platform-settings-and-cross-module-boundaries.md)
- Skema `ParentOrder`, `SubOrder`, `SubOrderItem`: [ERD & Data Dictionary](../10-data-model/erd-and-data-dictionary.md)
- Daftar kontrak & event internal: [Internal Contract & Events](../30-api-reference/internal-contract-and-events.md)


---

## 8. Pembaruan Implementasi 2026-12-14 (Hardening Soft-Reservation & Idempotency)

> [!NOTE]
> Catatan implementasi lama pada Bagian 3.5 butir 1, 2, dan 5 telah **diselesaikan (`ADR-0010`)**:
> - **Checkout Idempotency:** `OrderController.createParentOrder()` membaca header `x-idempotency-key` / `idempotency-key` via `CheckoutIdempotencyService` (Redis 24 jam + mutex 30 detik + payload fingerprint check + `409 IDEMPOTENCY_IN_PROGRESS` dengan `Retry-After: 2`).
> - **Anti-Hoarding & Soft-Reservation Atomik:** Maksimal `ORDER_MAX_ACTIVE_UNPAID_PER_USER=3` order `PENDING/UNPAID` aktif (`ORDER_UNPAID_LIMIT_EXCEEDED`), verifikasi varian & harga kanonik via `resolveCanonicalUnitPrice`, pre-generated CUID, `PRODUCT_CONTRACT.reserveStockForOrder()` (hold awal 15 menit via `paymentExpiresAt`), serta penyimpanan `SubOrderItem.variantId`, `SubOrderItem.variantName`, dan `ParentOrder.shippingAddressCityCode`.
> - **Auto-Expire Sweeper & Late-Payment Guard:** `OrderReservationSweeperScheduler` (`@Cron(EVERY_MINUTE)` + Redis lock) membersihkan order kedaluwarsa, sementara `markParentOrderAsPaid()` memakai `FOR UPDATE` + `tryReReserveAndConfirmOrder()` / `order.late_payment_refund_required`.
