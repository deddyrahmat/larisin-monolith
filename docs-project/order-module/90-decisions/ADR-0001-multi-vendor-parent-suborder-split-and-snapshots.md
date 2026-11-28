---
title: "ADR-0001: Pemecahan Multi-Vendor 1 ParentOrder + N SubOrder, Single Shipment Package & Immutable Snapshots"
module: order-module
doc_type: adr
status: accepted
owner: "@team-order"
last_reviewed: 2026-11-24
source_of_truth:
  - src/prisma/order/schema.prisma
  - src/modules/order/service/parent-order.service.ts
  - src/modules/order/service/order.service.ts
  - src/modules/order/controller/order.controller.ts
  - src/modules/order/dto/order.dto.ts
---

# ADR-0001: Pemecahan Multi-Vendor 1 ParentOrder + N SubOrder, Single Shipment Package & Immutable Snapshots

## Context and Problem Statement

Dalam marketplace multi-vendor seperti Larisin, satu transaksi checkout pembeli sering berisi beberapa produk dari lebih dari satu toko (merchant) sekaligus, atau beberapa SKU berbeda dari toko yang sama. Pada desain awal (*legacy single-vendor*), sistem hanya mengenal satu entitas `Order` dengan satu `shippingCourier` dan nilai numerik bertipe `Float`.

Model tunggal tersebut gagal menangani kebutuhan marketplace modern:

- Pembeli menginginkan **1 invoice pembayaran gabungan** (1 kali bayar di Midtrans Snap) untuk beberapa toko sekaligus.
- Setiap toko membutuhkan **siklus pemenuhan, kurir, nomor resi, komisi, pembatalan, dan pencairan dompet secara independen**.
- Beberapa barang dari toko yang sama harus dikirim dalam **1 paket fisik** dengan berat gabungan agar pembeli tidak membayar tarif minimum ongkir berulang kali.
- Harga katalog, diskon toko, alamat kirim, dan tarif komisi platform (`PlatformSettings.commissionRate`) dapat berubah sewaktu-waktu setelah transaksi terjadi; riwayat transaksi dan audit keuangan tidak boleh ikut berubah.

---

## Decision Drivers

- **Akurasi Finansial & Auditabilitas**: Menghilangkan kesalahan pembulatan floating-point dengan `Decimal(12, 2)` / `Decimal(5, 2)` dan mengunci snapshot harga/alamat/komisi saat checkout.
- **Independensi Operasional Multi-Toko**: Pembatalan atau keterlambatan 1 toko tidak boleh memblokir pemenuhan dan pencairan dana toko lain di invoice yang sama.
- **Efisiensi Biaya Pengiriman Pembeli**: Pengelompokan item per `shopId` (*Single Shipment Package per Merchant*) setara standar Tokopedia dan Shopee.
- **Kompatibilitas Mundur (*Zero Breaking Change*)**: Menjaga endpoint dan tabel legacy tidak langsung memutus konsumen lama saat transisi arsitektur.

---

## Considered Options

- **Opsi 1**: Mempertahankan tabel `Order` tunggal dengan menambahkan kolom `shopId` di `OrderItem` (flat single-order model).
- **Opsi 2**: Memaksa pembeli melakukan checkout terpisah per toko (1 pembayaran Midtrans per toko, tanpa `ParentOrder`).
- **Opsi 3**: Menerapkan arsitektur hierarkis **1 `ParentOrder` + N `SubOrder` + `SubOrderItem`** dengan *Single Shipment Package per Merchant*, `Decimal` presisi tetap, dan *immutable snapshots*, sambil mengisolasi tabel legacy (`Order`, `OrderItem`, `ShippingDetails`) untuk kompatibilitas mundur.

---

## Decision Outcome

Opsi terpilih: **Opsi 3**, karena memberikan pengalaman 1-klik pembayaran bagi pembeli sekaligus isolasi operasional dan akuntansi penuh bagi tiap vendor.

Rincian implementasi yang berlaku:

1. **`ParentOrder` (`parent_orders`)**: Menyimpan agregat pembayaran (`subtotal`, `totalShippingCost`, `totalAdminFee`, `discountAmount`, `voucherId`, `totalAmount`) dan *snapshot* permanen pelanggan serta alamat pengiriman (`shippingAddressStreet`, `shippingAddressCity`, `shippingAddressCityCode`, dsb.).
2. **`SubOrder` (`sub_orders`)**: Dibuat 1 baris per `shopId` unik dalam satu `$transaction` Prisma bersama `ParentOrder`. Menyimpan `courierName`, `trackingNumber`, `shippingEstimate`, `adminFeePercent` (snapshot dari `PlatformSettings.commissionRate`, default `2.0%`), `adminFeeAmount` (hanya dari `subtotal` produk, bukan ongkir), dan siklus status logistik mandiri.
3. **`SubOrderItem` (`sub_order_items`)**: Menyimpan *snapshot* `productName`, `productImage`, `price` (sudah diverifikasi ulang via `PRODUCT_CONTRACT.getProductsBatch` untuk mencegah *price tampering*), `quantity`, dan `subtotal`.
4. **Single Shipment Package per Merchant**: Berat paket toko dihitung sebagai akumulasi seluruh item toko tersebut (`unitWeight > 0 ? unitWeight : 300` gram, fallback `1000` gram jika total 0) dengan 1 pilihan kurir per `shopId`.

> [!WARNING] Implementation Note
> Untuk menjaga kompatibilitas mundur, tabel legacy `Order`, `OrderItem`, dan `ShippingDetails` (yang masih memakai tipe `Float`) beserta `OrderService` dan rute legacy di `OrderController` (`POST /orders/checkout`, `GET /orders`, `PATCH /orders/:orderId/status`) masih dipertahankan di kode berjalan. Selain itu, `ParentOrderService.createParentOrder` belum menegakkan header `Idempotency-Key` dan belum melakukan pengecekan stok sinkron sebelum `insert` (pengurangan stok dipicu asinkron lewat event `parent_order.created`). Jalur legacy dijadwalkan untuk *deprecation* penuh setelah seluruh klien diverifikasi memakai `/api/v1/orders/parent`.

### Positive Consequences

- Pembeli hanya membayar 1 kali di Midtrans Snap meskipun berbelanja dari banyak toko sekaligus, dengan ongkir gabungan optimal per toko.
- Setiap toko memproses, mengemas, mengirim resi, dan menerima pencairan saldo (`suborder.completed`) secara independen tanpa saling memblokir.
- Perubahan harga produk, penghapusan alamat user, atau perubahan `commissionRate` di masa depan tidak pernah merusak data faktur dan laporan pajak historis.
- Presisi finansial terjaga dengan tipe `Decimal(12, 2)` di PostgreSQL dan `decimal.js` di domain service.

### Negative Consequences

- Memerlukan logika *cascade* status dari anak ke induk (*Parent-Sub Cascade*) setiap kali `SubOrder` bertransisi ke `COMPLETED`, `CANCELLED`, atau `RETURNED`.
- Menjaga dua set model (`ParentOrder`/`SubOrder` aktif dan `Order` legacy) di `schema.prisma` menambah beban perawatan sementara dan risiko kebingungan junior developer bila tidak didokumentasikan tegas.
- **Revisit Trigger**: Ketika `Order` legacy memiliki 0 trafik produksi selama 90 hari, jalankan migrasi penghapusan tabel legacy dan tambahkan `Idempotency-Key` unik pada `parent_orders`.

---

## Pros and Cons of the Options

### Opsi 1: Flat Single `Order` dengan `shopId` di `OrderItem`

- **Good**, karena skema database lebih sederhana dan tidak memerlukan sinkronisasi status induk-anak.
- **Bad**, karena mustahil merepresentasikan beberapa resi kurir, beberapa status pengiriman paralel, pembatalan parsial satu toko, maupun sengketa per toko secara bersih.

### Opsi 2: Checkout Terpisah per Toko (Tanpa `ParentOrder`)

- **Good**, karena setiap transaksi adalah 1-ke-1 dengan 1 toko dan 1 pembayaran Midtrans.
- **Bad**, karena menghancurkan konversi B2C (pembeli harus membayar berkali-kali dan membayar biaya administrasi transfer/VA berulang), serta mempersulit penerapan voucher platform lintas toko.

### Opsi 3: 1 `ParentOrder` + N `SubOrder` + Immutable Snapshots (Terpilih)

- **Good**, karena memenuhi standar marketplace Tier-1 (Shopee/Tokopedia), memisahkan pembayaran dari pemenuhan logistik, dan menjamin integritas akuntansi historis.
- **Bad**, karena membutuhkan agregasi proporsional untuk alokasi diskon voucher per sub-order dan aturan kaskade status induk.
