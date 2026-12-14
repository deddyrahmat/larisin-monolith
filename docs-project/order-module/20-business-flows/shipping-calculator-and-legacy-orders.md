---
title: Kalkulator Ongkos Kirim & Alur Pesanan Legacy (Shipping Calculator & Legacy Orders)
module: order-module
doc_type: explanation
status: stable
owner: "@team-order"
last_reviewed: 2026-12-08
source_of_truth:
  - src/modules/order/controller/shipping.controller.ts
  - src/modules/order/service/shipping.service.ts
  - src/modules/order/service/internal-shipping.service.ts
  - src/modules/order/service/shipping-gateway.client.ts
  - src/modules/order/service/order.service.ts
  - src/modules/order/controller/order.controller.ts
  - src/modules/order/dto/shipping.dto.ts
  - src/prisma/order/schema.prisma
---

# Kalkulator Ongkos Kirim & Alur Pesanan Legacy (Shipping Calculator & Legacy Orders)

Dokumen ini memaparkan realitas implementasi pengiriman dan alur pesanan warisan (*legacy*) di `OrderModule` secara transparan: jalur aktif **Multi-Store Split Checkout** dan `POST /api/v1/shipping/options` saat ini menggunakan kalkulator mock deterministik `InternalShippingService` (7 provinsi, 10 kota), sementara klien HTTP RajaOngkir sungguhan (`ShippingGatewayClient`) hanya terhubung ke layanan warisan *single-vendor* `OrderService` (yang masih menggunakan tipe `Float`, pajak 10%, dan tabel `Order`/`OrderItem`/`ShippingDetails`).

---

## 1. Konteks, Aktor & Prakondisi

- **Tujuan Bisnis**: Menyediakan estimasi tarif pengiriman multi-kurir (`jne`, `pos`, `tiki`) per toko secara cepat dan deterministik selama pengembangan/operasional tanpa ketergantungan *quota/latency* API eksternal RajaOngkir, sekaligus mempertahankan *backward compatibility* untuk endpoint pesanan warisan (`Order`, `OrderItem`, `ShippingDetails`).
- **Aktor Terlibat**:
  - **Customer / Storefront**: Mengambil daftar provinsi/kota (`GET /api/v1/shipping/provinces`, `GET /api/v1/shipping/provinces/:provinceId/cities`) dan meminta opsi kurir untuk seluruh toko di keranjang (`POST /api/v1/shipping/options`).
  - **Sistem (`ShippingController`, `ShippingService`, `InternalShippingService`, `VENDOR_CONTRACT`)**: Melakukan resolusi kota asal toko (`shippingGatewayCityId`) dan menghitung tarif kurir.
  - **Klien Legacy (`OrderController` & `OrderService`)**: Menggunakan endpoint warisan `POST /api/v1/orders/checkout`, `GET /api/v1/orders`, `PATCH /api/v1/orders/:orderId/status`, dan `DELETE /api/v1/orders/:orderId`.
- **Prakondisi**:
  - Endpoint pembacaan ongkir (`GET /shipping/provinces`, `GET /shipping/provinces/:provinceId/cities`, `GET /shipping/cost`, `POST /shipping/options`) bersifat publik tanpa `JwtAuthGuard`.
  - Endpoint `ShippingDetails` (`GET /shipping/:orderId`, `POST /shipping`, `PATCH /shipping/:orderId/status`) dan endpoint *legacy order* menggunakan `JwtAuthGuard`.
  - Untuk `ShippingGatewayClient` (hanya jalur legacy `OrderService`), variabel lingkungan `SHIPPING_GATEWAY_BASE_URL` (default `https://api.rajaongkir.com/starter`) dan `SHIPPING_GATEWAY_API_KEY` harus terkonfigurasi agar panggilan HTTP tidak gagal.

---

## 2. Diagram Alur (Sequence Diagram)

```mermaid
sequenceDiagram
    autonumber
    actor Client as Storefront / Klien
    participant ShipCtrl as ShippingController
    participant Vnd as VENDOR_CONTRACT
    participant ShipSvc as ShippingService
    participant IntShip as InternalShippingService (Mock Deterministik)
    participant LegSvc as OrderService (Legacy Single-Vendor)
    participant Raja as ShippingGatewayClient (RajaOngkir HTTP)
    participant DB as OrderPrismaService (PostgreSQL)

    Note over Client,IntShip: Jalur Aktif (Multi-Vendor Checkout & Shipping Options)
    Client->>ShipCtrl: POST /api/v1/shipping/options { destinationCityId, shops[] }
    loop Untuk setiap shop di dto.shops
        opt shop.originCityId kosong
            ShipCtrl->>Vnd: getShopDetails(shop.shopId) -> shippingGatewayCityId (fallback "501")
        end
        loop Untuk setiap courier dalam ["jne", "pos", "tiki"]
            ShipCtrl->>ShipSvc: getShippingCost(origin, destination, weight, courier)
            ShipSvc->>IntShip: getShippingCost({ origin, destination, weight, courier })
            IntShip-->>ShipSvc: Tarif deterministik (10000 + ceil(w/1000)*5000 + bedaKota)
        end
    end
    ShipCtrl-->>Client: 201 Created [{ shopId, totalWeight, options[] }]

    Note over Client,DB: Jalur Warisan (Legacy Single-Vendor Checkout)
    Client->>LegSvc: POST /api/v1/orders/checkout { shippingCourier }
    LegSvc->>Raja: POST {SHIPPING_GATEWAY_BASE_URL}/cost (origin="501", weight=1000)
    Raja-->>LegSvc: RajaOngkir costs[]
    LegSvc->>LegSvc: taxAmount = subtotal * 0.1; totalAmount = subtotal + shippingCost + taxAmount
    LegSvc->>DB: order.create() + Promise.all(orderItem.create()) + cartService.clearCart()
    LegSvc-->>Client: 201 Created (Legacy Order + items)
```

---

## 3. Tahapan Eksekusi & Aturan Bisnis

### 3.1 Dua Mesin Ongkir di `OrderModule` (Realitas Wiring)

Penting bagi pengembang untuk tidak tertipu oleh nama properti `shippingGatewayClient` di dalam kode:

| Layanan / Konsumen | Nama Properti di Constructor | Kelas yang Benar-Benar Diinjeksi | Sumber Data Ongkir |
|---|---|---|---|
| `ParentOrderService` (Checkout Multi-Toko Aktif) | `private readonly shippingGatewayClient` | **`InternalShippingService`** | Mock deterministik lokal (tanpa panggilan HTTP) |
| `ShippingService` (`GET/POST /api/v1/shipping/...`) | `private shippingGatewayClient` | **`InternalShippingService`** | Mock deterministik lokal (tanpa panggilan HTTP) |
| `OrderService` (`POST /api/v1/orders/checkout` Legacy) | `private readonly shippingGatewayClient` | **`ShippingGatewayClient`** | HTTP POST ke RajaOngkir (`SHIPPING_GATEWAY_BASE_URL`) |

### 3.2 Proses & Rumus Matematis Dummy Shipping (`InternalShippingService`)

Bagian ini menjelaskan seluruh logika kalkulasi ongkir deterministik di `src/modules/order/service/internal-shipping.service.ts` langkah demi langkah agar developer junior dapat menghitung manual dan memverifikasi hasilnya 100% cocok dengan kode.

#### A. Tabel Lengkap 7 Provinsi & 10 Kota Mock (`MOCK_PROVINCES` & `MOCK_CITIES`)

`InternalShippingService` menyimpan data wilayah statis *in-memory* (sama sekali **tidak** melakukan query ke tabel wilayah di `UserModule`):

**7 Provinsi (`MOCK_PROVINCES`)**:

| `province_id` | `province` |
| --- | --- |
| `1` | DKI Jakarta |
| `2` | Jawa Barat |
| `3` | Jawa Tengah |
| `4` | DI Yogyakarta |
| `5` | Jawa Timur |
| `6` | Banten |
| `7` | Bali |

**10 Kota (`MOCK_CITIES`)**:

| `city_id` | `province_id` | `type` | `city_name` | `postal_code` | Catatan |
| --- | --- | --- | --- | --- | --- |
| `153` | `1` | `Kota` | Jakarta Selatan | `12110` | — |
| `154` | `1` | `Kota` | Jakarta Pusat | `10110` | **Bentrok ID dengan `user-module`!** (lihat peringatan di bawah) |
| `114` | `2` | `Kota` | Bandung | `40111` | — |
| `78` | `2` | `Kota` | Bogor | `16110` | — |
| `399` | `3` | `Kota` | Semarang | `50111` | — |
| `501` | `4` | `Kota` | Yogyakarta | `55111` | Dipakai sebagai *fallback default* `origin`/`destination` |
| `444` | `5` | `Kota` | Surabaya | `60111` | — |
| `278` | `5` | `Kota` | Malang | `65111` | — |
| `456` | `6` | `Kota` | Tangerang | `15111` | — |
| `115` | `7` | `Kota` | Denpasar | `80111` | — |

> [!WARNING] Bentrok `city_id: '154'` antara `OrderModule` dan `UserModule`
> Pada `InternalShippingService.MOCK_CITIES` (`order-module`), `city_id: '154'` dipetakan sebagai **Jakarta Pusat**. Sebaliknya, pada master data wilayah `user-module` (`scripts/seed/fixtures/indonesia-regions.json`, disajikan lewat `GET /api/v1/regions/regencies/31`), `shippingGatewayCityId: '154'` adalah **Kota Jakarta Utara** (`code: '3172'`), sedangkan **Kota Jakarta Pusat** (`code: '3171'`) memiliki `shippingGatewayCityId: '152'`. Jangan mencampur dropdown kota `/api/v1/shipping/provinces/:id/cities` dengan `/api/v1/regions/*` tanpa memetakan perbedaan ID ini.

#### B. Rumus Matematis Eksak (`InternalShippingService.getShippingCost`)

Eksekusi `getShippingCost({ origin, destination, weight, courier })` berjalan persis mengikuti 5 langkah deterministik berikut:

1. **Validasi Input Wajib (`!origin || !destination || !weight || !courier`)**:
   - Jika salah satu parameter falsy (termasuk `weight === 0` atau `NaN`), fungsi melempar `400 BadRequestException('Origin, destination, weight, and courier are required')`.
   - **Perilaku Khusus di `POST /api/v1/shipping/options`**: Ketika `shop.weight === 0`, error `400` dari `getShippingCost()` ditelan diam-diam oleh blok `try/catch` per kurir (`shipping.controller.ts:84-86`), sehingga respons tetap `201 Created` dengan `options: []`, padahal field `totalWeight` tetap dicetak `1000` (`shop.weight || 1000`).
2. **Konversi Berat Gram → Kilogram (Pembulatan ke Atas)**:
   - `weightInKg = Math.ceil(weight / 1000) || 1`
   - Artinya: `1g–1000g` = `1 kg`, `1001g–2000g` = `2 kg`, `2001g–3000g` = `3 kg`, dst.
3. **Biaya Dasar (`baseCost`)**:
   - `baseCost = 10000 + weightInKg * 5000` (biaya tetap **Rp 10.000** + **Rp 5.000 per kg**).
4. **Surcas Antar-Kota (TANPA Lookup Tabel Kota, Zona, maupun Jarak!)**:
   - `if (origin !== destination) { baseCost += 10000; }`
   - **Penting untuk dipahami**: `getShippingCost()` **tidak pernah** memeriksa apakah `origin` atau `destination` terdaftar di `MOCK_CITIES`, tidak menghitung jarak geografis, dan tidak membedakan antar-provinsi vs antar-kota. Aturannya murni perbandingan string ketat (`===`): dua string identik (mis. `'501' === '501'`) mendapat surcas `+Rp 0`, sedangkan dua string berbeda mana pun (mis. `'501'` vs `'153'`, atau `'153'` vs `'3174'`) selalu ditambah **`+Rp 10.000`**.
5. **Offset Tarif per Layanan Kurir**:

```ts
const weightInKg = Math.ceil(weight / 1000) || 1;
let baseCost = 10000 + weightInKg * 5000;
if (origin !== destination) {
  baseCost += 10000;
}
```

| Kurir (`lowerCourier`) | Layanan (`service`) | Deskripsi | Rumus Tarif | ETD (Hari) |
| --- | --- | --- | --- | --- |
| `jne` atau `standard` | `REG` | Layanan Reguler | `baseCost` | `2-3` |
| `jne` atau `standard` | `YES` | Yakin Esok Sampai | `baseCost + 10000` | `1-1` |
| `pos` | `Pos Reguler` | Pos Reguler | `baseCost - 2000` | `3-4` |
| `tiki` | `ECO` | Economy Service | `baseCost - 3000` | `4-5` |
| `tiki` | `REG` | Regular Service | `baseCost` | `2-3` |
| Kurir lain (mis. `jnt`, `sicepat`, `anteraja`) | `REG` | Layanan Standar | `baseCost` | `2-4` |

Catatan: Endpoint `POST /api/v1/shipping/options` hanya me-loop **3 kurir hardcoded** `['jne', 'pos', 'tiki']` (menghasilkan 5 opsi layanan per toko: `JNE REG`, `JNE YES`, `Pos Reguler`, `TIKI ECO`, `TIKI REG`). Kurir lain seperti `jnt`, `sicepat`, `anteraja` hanya muncul jika dipanggil langsung melalui `GET /api/v1/shipping/cost?courier=...`.

#### C. Contoh Hitung Langkah demi Langkah (*Worked Examples*)

- **Contoh A — Antar-Kota (`origin = '501'` Yogyakarta → `destination = '153'` Jakarta Selatan, berat `1500g`, kurir `jne`)**:
  1. `weightInKg = Math.ceil(1500 / 1000) = 2 kg`
  2. `baseCost = 10000 + (2 × 5000) = Rp 20.000`
  3. Antar-kota (`'501' !== '153'`) → `baseCost = 20000 + 10000 = Rp 30.000`
  4. Hasil layanan `jne`:
     - **`JNE REG`** = `Rp 30.000` (ETD `2-3` hari)
     - **`JNE YES`** = `30000 + 10000` = **`Rp 40.000`** (ETD `1-1` hari)
- **Contoh B — Dalam Kota Sama (`origin = '153'` Jakarta Selatan → `destination = '153'` Jakarta Selatan, berat `1500g`)**:
  1. `weightInKg = Math.ceil(1500 / 1000) = 2 kg`
  2. `baseCost = 10000 + (2 × 5000) = Rp 20.000`
  3. Dalam kota sama (`'153' === '153'`) → surcas `+Rp 0`, sehingga `baseCost` tetap **`Rp 20.000`**
  4. Hasil lintas 3 kurir default:
     - **`JNE REG`** = **`Rp 20.000`** (ETD `2-3` hari) | **`JNE YES`** = `Rp 30.000` (ETD `1-1` hari)
     - **`Pos Reguler`** = `20000 - 2000` = **`Rp 18.000`** (ETD `3-4` hari)
     - **`TIKI ECO`** = `20000 - 3000` = **`Rp 17.000`** (ETD `4-5` hari) | **`TIKI REG`** = `Rp 20.000` (ETD `2-3` hari)

#### D. Agregasi Multi-Toko, Ongkir Bebas Komisi & Roadmap Voucher Gratis Ongkir (Phase 2)

Saat pembeli melakukan checkout multi-toko di `ParentOrderService`:

1. **Agregasi per Toko**: `ParentOrder.totalShippingCost = Σ shopShippingCost` (setiap toko memiliki satu paket pengiriman dan satu ongkir sendiri).
2. **100% Bebas Komisi Platform (2%)**: Biaya layanan platform (`adminFeeAmount = shopSubtotal × commissionRate / 100`) **hanya** dihitung dari subtotal produk. Ongkos kirim masuk utuh ke pencairan penjual:
   - `SubOrder.netPayout = shopSubtotal + shopShippingCost - shopAdminFee`
3. **Voucher Gratis Ongkir (Phase 2 — Ditunda)**: Pada MVP fase 1, Larisin belum mengimplementasikan tipe voucher pemotong `shippingCost` khusus (menunggu perbaikan verifikasi ongkir *fail-open* di `ParentOrderService`). Voucher seed lama `ONGKIRFREE` telah diganti menjadi voucher potongan belanja transparan **`HEMAT20K`** (`FIXED_AMOUNT` Rp 20.000, `minPurchase` Rp 150.000) yang mengurangi `ParentOrder.totalAmount` dan dibatasi oleh `qualifyingSubtotal` produk, sementara `ParentOrder.totalShippingCost` dan `SubOrder.netPayout` tidak berubah (100% disubsidi platform).

### 3.3 Endpoint `POST /api/v1/shipping/options` (Multi-Toko)

1. Menerima `GetShippingOptionsDto` (`destinationCityId` dan array `shops: [{ shopId, originCityId?, weight }]`).
2. Jika `shop.originCityId` kosong, `ShippingController` memanggil `VENDOR_CONTRACT.getShopDetails(shop.shopId)` untuk membaca `shippingGatewayCityId` (fallback `'501'` bila gagal/kosong).
3. Menanyakan tarif ke `ShippingService.getShippingCost()` untuk 3 kurir tetap: `['jne', 'pos', 'tiki']`.
4. Mengembalikan array `{ shopId, totalWeight: shop.weight || 1000, options }`. (Jika `shop.weight === 0`, loop kurir menelan `BadRequestException` secara diam-diam sehingga `options` bernilai `[]` sementara `totalWeight` tetap ditampilkan `1000`).

### 3.4 Perbandingan Arsitektur Multi-Vendor Aktif vs Legacy `OrderService`

| Aspek | Jalur Aktif (`ParentOrderService`) | Jalur Legacy (`OrderService`) |
| --- | --- | --- |
| **Model Prisma** | `ParentOrder`, `SubOrder`, `SubOrderItem` | `Order`, `OrderItem`, `ShippingDetails` |
| **Presisi Moneter** | `Decimal(12, 2)` + `decimal.js` | **`Float`** (rawan galat IEEE-754) |
| **Multi-Toko & Komisi** | Split per `shopId` + komisi dinamis (`PlatformSettings`, default 2%) | Single-order tanpa `shopId` & tanpa komisi; menerapkan **pajak 10%** (`subtotal * 0.1`) |
| **Cek Stok Sinkron** | Tidak (bergantung event `parent_order.created`) | Ya (`checkStockAvailability()` per item di loop) |
| **Auto-Clear Cart** | Tidak (dilakukan klien/terpisah) | Ya (`await this.cartService.clearCart(userId)`) |
| **Transaksi Atomik** | Ya (`prisma.$transaction`) | Tidak (`order.create()` lalu `Promise.all(orderItem.create())` terpisah) |
| **Ongkir** | `InternalShippingService` (mock lokal deterministik) | `ShippingGatewayClient` (RajaOngkir HTTP; `order.service.ts:110-115` me-hardcode `origin: '501'`, `weight: 1000`, dan mengirim `destination: addressData.city?.toString() \|\| '501'` — teks nama kota, bukan `shippingGatewayCityId`) |

> [!WARNING] Implementation Note
> Celah keamanan dan utang teknis serius pada `ShippingController` dan jalur *legacy* `OrderController`/`OrderService`:
> 1. **Unguarded Ownership & RBAC pada `ShippingController` Mutations & Read**: Endpoint `GET /api/v1/shipping/:orderId`, `POST /api/v1/shipping`, dan `PATCH /api/v1/shipping/:orderId/status` hanya memakai `@UseGuards(JwtAuthGuard)` **tanpa** `PermissionsGuard` maupun pengecekan kepemilikan `req.user.id`! Pengguna biasa mana pun yang sudah login dapat membaca, membuat, atau mengubah `ShippingDetails.status` (mis. menjadi `DELIVERED`) untuk `orderId` legacy milik orang lain.
> 2. **Legacy `PATCH /api/v1/orders/:orderId/status` Mengizinkan Pembeli Mengubah ke Status Apa Pun**: `OrderController.updateOrderStatus()` hanya memeriksa bahwa `order` milik `req.user.id` lalu langsung meng-update `Order.status` ke string apa pun dari `UpdateOrderStatusDto` (termasuk `DELIVERED`/`SHIPPED` tanpa RBAC vendor/admin maupun validasi enum).
> 3. **2 Orphan Events pada `OrderService`**: `order.created` (dipancarkan di `createOrderFromCart()`) dan `order.processing` (dipancarkan di `updatePaymentStatus()` saat `paymentStatus === 'PAID'`) **tidak memiliki listener (`@OnEvent`)** di seluruh monolith saat ini.
> 4. **Rute Parametrik `GET /api/v1/orders/:orderId` & `GET /api/v1/shipping/:orderId`**: Pastikan rute statis (seperti `/shipping/provinces`, `/shipping/cost`, `/orders/user/summary`, `/orders/reports/ledger`) selalu dideklarasikan di atas rute `:orderId`.

---

## 4. Matriks Edge Cases, Kegagalan & Rollback

| Skenario / Edge Case | Perilaku Sistem | HTTP Status & `error.code` | Dampak / Rollback |
|---|---|---|---|
| Request `GET /shipping/cost` tanpa `origin`, `destination`, `weight`, atau `courier` | `InternalShippingService` melempar `BadRequestException` | `400 BAD_REQUEST` | Tidak ada dampak state |
| `shopId` tidak ditemukan di `VENDOR_CONTRACT` saat `POST /shipping/options` | Exception ditangkap di controller; kota asal fallback ke `'501'` (Yogyakarta) | `201 Created` | Estimasi tetap dikembalikan memakai origin default `'501'` |
| `POST /orders/checkout` (legacy) dipanggil saat keranjang kosong | `OrderService` melempar `BadRequestAppException` | `400 CART_EMPTY` | Tidak ada order tercipta |
| Salah satu produk tidak aktif / stok kurang pada `POST /orders/checkout` (legacy) | Melempar `ConflictAppException` | `409 PRODUCT_NOT_FOUND` atau `409 UNPROCESSABLE_ENTITY` | Tidak ada order tercipta; keranjang tidak dikosongkan |
| `SHIPPING_GATEWAY_API_KEY` kosong / RajaOngkir gagal saat `POST /orders/checkout` (legacy) | `ShippingGatewayClient` melempar `Error` standar | `500 INTERNAL_SERVER_ERROR` | Checkout legacy gagal sebelum pembuatan `Order` |
| `DELETE /api/v1/orders/:orderId` (legacy) pada order berstatus `paymentStatus: PAID` | Ditolak `ConflictAppException` (`Cannot cancel order that has already been paid`) | `409 CONFLICT` | Order legacy tetap `PAID` |

---

## 5. Concurrency & Race Conditions

1. **Kalkulator `InternalShippingService` (Stateless)**:
   - Seluruh operasi `getProvinces()`, `getCities()`, dan `getShippingCost()` bersifat *pure/stateless* tanpa mutasi memori maupun database, sehingga 100% aman untuk akses konkuren tinggi.
2. **Legacy `createOrderFromCart()` Tidak Atomik**:
   - Pembuatan `Order`, `OrderItem`, dan `clearCart()` tidak dibungkus `prisma.$transaction`. Jika terjadi kegagalan di tengah `Promise.all(orderItem.create())`, baris `Order` parsial (*orphan header*) tetap tertinggal di database.
3. **Race Condition `createShippingDetails()`**:
   - Memakai pola `findUnique()` → `update()` atau `create()` tanpa `upsert()`. Dua request paralel untuk `orderId` yang sama dapat memicu Prisma unique constraint error (`P2002`) pada `ShippingDetails.orderId @unique`.

---

## 6. Observability, Audit & Domain Events

- **Audit Log**:
  - Jalur aktif menyimpan kurir, estimasi, dan nomor resi pada `sub_orders` (`courierName`, `shippingEstimate`, `trackingNumber`).
  - Jalur legacy menyimpan informasi pengiriman pada tabel `ShippingDetails` (`courierName`, `trackingNumber`, `estimatedDelivery`, `actualDelivery`, `status`).
- **Domain Events (`EventEmitter2`)**:
  - Jalur legacy `OrderService` memancarkan `order.created` dan `order.processing` (**keduanya orphan events** — tidak ada consumer di monolith).
  - `OrderEventHandler.handlePaymentSuccess()` tetap mendukung *fallback* ke `orderService.handlePaymentSuccess()` jika `orderId` pada event `payment.success` tidak ditemukan di tabel `parent_orders`.
- **Sinyal Monitoring**:
  - Pantau setiap panggilan masuk ke rute legacy (`/api/v1/orders/checkout`, `/api/v1/shipping/:orderId`) untuk merencanakan depresiasi (*deprecation*) dan penghapusan tabel legacy setelah klien lama selesai dimigrasikan.
  - Rate limit `ApiRateLimitGuard`: rute `/shipping` masuk profil `mutation` (90 req/menit) untuk write dan `public_read` (240 req/menit) untuk read.

---

## 7. Referensi Silang

- Penggunaan `InternalShippingService` saat verifikasi ongkir checkout: [Multi-Store Split Checkout](./multi-store-split-checkout.md)
- Berat paket 300g/item di keranjang: [Cart & Session Lifecycle](./cart-and-session-lifecycle.md)
- Skema tabel legacy `Order`, `OrderItem`, `ShippingDetails`: [ERD & Data Dictionary](../10-data-model/erd-and-data-dictionary.md)
- Kontrol keamanan & daftar endpoint berisiko: [Security Controls](../40-security/security-controls.md)
- Referensi API lengkap: [API Reference Overview](../30-api-reference/README.md)


---

## 7. Pembaruan Implementasi 2026-12-14 (Parity Jalur Legacy `OrderService`)

- `OrderService.createOrderFromCart()` kini mendukung `Idempotency-Key` (`CheckoutIdempotencyService`), anti-hoarding guard, validasi varian & harga kanonik, serta memanggil `PRODUCT_CONTRACT.reserveStockForOrder({ orderType: 'LEGACY_ORDER', ... })` dengan `variantId`/`variantName` di dalam `prisma.$transaction`.
- `OrderService.cancelOrder()` menggunakan conditional atomic update dan melepaskan reservasi stok via `releaseOrderReservation()` (plus membatalkan payment pending via `PAYMENT_CONTRACT`).
- `OrderEventHandler` (`payment.expired` / `payment.failed`) dan `OrderReservationSweeperScheduler` kini turut menangani legacy `Order`.
