---
title: Kebijakan Kanal Penjualan, Diskon Vendor & Batas Tanggung Jawab Lintas Modul
module: vendor-module
doc_type: explanation
status: stable
owner: "@team-vendor"
last_reviewed: 2026-11-24
source_of_truth:
  - docs/vendor-module/05-vendor-discount-and-channel-policy.md
  - src/modules/vendor/contract/vendor.contract.ts
  - src/modules/vendor/contract/vendor-contract.impl.ts
  - src/modules/vendor/vendor.module.ts
  - src/modules/order/controller/vendor.order.controller.ts
  - src/modules/product-catalog/service/product-catalog.service.ts
  - src/modules/payment/controller/payment.controller.ts
  - src/modules/payment/service/payment.service.ts
---

# Kebijakan Kanal Penjualan, Diskon Vendor & Batas Tanggung Jawab Lintas Modul

Dokumen ini menjelaskan **Separation of Concerns (Pemisahan Tanggung Jawab)** dalam Clean Architecture Modular Monolith Larisin: fitur apa saja yang menjadi kewenangan `VendorModule` dan mengapa fitur operasional penjual lain seperti diskon produk, hero banner, voucher, manajemen pesanan penjual, serta integrasi Midtrans IRIS berada pada modul tetangga (`ProductCatalogModule`, `OrderModule`, `PaymentModule`, dan `UserModule`). Dokumen ini juga merangkum kebijakan pemisahan kanal penjualan (*Channel Separation Policy*) dan progresi status pesanan vendor.

---

## 1. Konteks, Aktor & Prakondisi

- **Tujuan Bisnis**: Mencegah terbentuknya *God Module* yang sulit dipelihara ketika Seller Center berkembang. Setiap domain memiliki batas database Prisma terpisah (*database-per-module*), kontrak antarmuka in-process (`*_CONTRACT`), dan kontrak event asinkron (`EventEmitter2`). Bagi junior developer yang mencari fitur "Diskon Vendor", "Pesanan Toko", atau "Webhook IRIS", dokumen ini menjadi peta navigasi resmi agar perubahan kode selalu ditempatkan di modul yang tepat.
- **Aktor Terlibat**:
  - **Vendor Owner & Staff**: Mengelola katalog/diskon di `ProductCatalogModule`, memproses pesanan di `OrderModule`, dan mengelola identitas toko/staf/dompet di `VendorModule`.
  - **Platform Admin**: Mengurasi Hero Banner (Product Picker anti-404), mengatur `PlatformSettings`, meninjau KYC, dan menyetujui penarikan dana.
  - **Pembeli (Web Storefront & Mobile App)**: Melihat harga diskon katalog, Flash Sale mobile, Featured Gadget web, dan menyelesaikan pesanan.
- **Prakondisi**:
  - Setiap interaksi sinkron lintas modul **wajib** melalui Injection Token kontrak (`VENDOR_CONTRACT`, `USER_CONTRACT`, `PLATFORM_SETTINGS_CONTRACT`), bukan dengan mengimpor `PrismaService` milik modul lain secara langsung. *(Catatan utang teknis lintas monolith: satu-satunya pengecualian legacy yang masih ada di repositori adalah `OrderModule` yang mengekspor `OrderPrismaService` secara langsung untuk diinjeksikan oleh `ChatModule` — pola ini merupakan *legacy tech-debt* tunggal dan **dilarang** ditiru oleh fitur/modul baru.)*
  - Seluruh mutasi produk dan pesanan penjual harus melewati validasi status toko aktif (`ACTIVE_BASIC` atau `ACTIVE_VERIFIED`) dan verifikasi izin RBAC tenant-specific.

### Peta Batas Tanggung Jawab Lintas Modul (Separation of Concerns)

| Domain / Fitur Seller Center | Modul Pemilik | Database Prisma | Alasan Arsitektur & Titik Integrasi dengan `VendorModule` |
|---|---|---|---|
| **Identitas Toko, KYC, Kurir, Staf, Audit Log, Dompet, Rekening Bank, Withdrawal** | **`VendorModule`** | `larisin_vendors` (`VendorPrismaService`) | Core bounded context entitas `Shop`, buku besar `SellerWallet`, dan tata kelola tenant toko. Mengekspor `VENDOR_CONTRACT`, `ShopAuditPublisher`, dan `VendorStaffService`. |
| **Produk, Kategori, Diskon Katalog, Flash Sale & Hero Banner** | **`ProductCatalogModule`** | `larisin_products` (`ProductPrismaService`) | Katalog dan kurasi promo sangat intensif baca (*read-heavy* & di-cache). Memanggil `VENDOR_CONTRACT.getShopById(vendorId)` saat `create()` produk untuk memvalidasi toko aktif (`ACTIVE_BASIC` / `ACTIVE_VERIFIED`) serta memancarkan `ShopAuditPublisher`. |
| **Pesanan Toko, Dashboard Ringkasan Order, Sengketa & Voucher** | **`OrderModule`** | `larisin_orders` (`OrderPrismaService`) | `VendorOrderController` (`/api/v1/shops/:shopId/orders`, `/summary`, `/export`) dan `VendorSubOrderController` (`/api/v1/orders/suborder/:id/status`) berinteraksi langsung dengan tabel `SubOrder`. Memancarkan `order.paid` & `suborder.completed` ke `VendorEventHandler`, menjawab `stock.check-active-orders`, dan menyediakan `PLATFORM_SETTINGS_CONTRACT`. *(Catatan: `OrderPrismaService` masih diekspor sebagai satu-satunya pengecualian legacy tech-debt lintas monolith untuk `ChatModule`, tetapi `VendorModule` tetap mengakses `OrderModule` secara bersih melalui kontrak & event.)* |
| **Gateway Pembayaran & Pencairan Midtrans IRIS** | **`PaymentModule`** | `larisin_payments` (`PaymentPrismaService`) | Seluruh kredensial API Midtrans, verifikasi HMAC signature webhook (`/api/v1/payments/webhook/iris`), dan fail-closed guard terisolasi di `PaymentModule`. Terhubung ke `WithdrawalService` melalui event `payout.initiate` ↔ `payout.queued` / `payout.completed` / `payout.failed`. |
| **Akun Pengguna, JWT, Sesi Redis & Tenant Custom Role Store** | **`UserModule` & `AuthModule`** | `larisin_users` (`UserPrismaService`) | Sumber kebenaran tunggal identitas user & tabel RBAC (`Role`/`UserRole`). `VendorModule` memanggil `USER_CONTRACT` (`isPlatformAdminOrStaff`, `assignTenantRole`, `createStaffUser`, `createTenantCustomRole`, dll.). |
| **Email Notifikasi & Step-Up OTP** | **`NotificationModule`** | Redis + SMTP/Mailtrap | `OtpService` menangani penyimpanan & rate limit OTP (`WITHDRAWAL`), sedangkan `NotificationListener` mendengarkan seluruh event `vendor.*` dan `user.staff_invited`. |

---

## 2. Diagram Alur (Architecture & Integration Flow)

```mermaid
flowchart LR
    subgraph VM["VendorModule (larisin_vendors)"]
        VS["VendorService & VendorStaffService"]
        WS["WalletService & WithdrawalService"]
        VC["VendorContractImpl (VENDOR_CONTRACT)"]
        AUD["ShopAuditPublisher"]
    end

    subgraph PC["ProductCatalogModule (larisin_products)"]
        PCS["ProductCatalogService (Diskon, Kategori, Banner)"]
    end

    subgraph OM["OrderModule (larisin_orders)"]
        VOC["VendorOrderController & ParentOrderService"]
        OEH["OrderEventHandler"]
        PSC["PLATFORM_SETTINGS_CONTRACT"]
    end

    subgraph PM["PaymentModule (larisin_payments)"]
        PAY["PaymentService & /payments/webhook/iris"]
    end

    subgraph UM["UserModule & NotificationModule"]
        USR["USER_CONTRACT & AuthClaims"]
        NOT["OtpService & NotificationListener"]
    end

    PCS -->|"getShopById() validasi toko aktif"| VC
    PCS -->|"emit vendor.activity.logged"| AUD
    VOC -->|"suborder.completed / order.paid"| WS
    VS -->|"getEffectiveShopLimits()"| PSC
    VS -->|"stock.check-active-orders (emitAsync)"| OEH
    WS -->|"payout.initiate"| PAY
    PAY -->|"payout.queued / completed / failed"| WS
    VS -->|"assignTenantRole / createStaffUser / custom roles"| USR
    WS -->|"sendOtp / verifyOtp (WITHDRAWAL)"| NOT
    VS -->|"vendor.* & user.staff_invited"| NOT
```

---

## 3. Tahapan Eksekusi & Aturan Bisnis

### 3.1 Kebijakan Pemisahan Kanal & Diskon Vendor (Channel Separation Policy)

Merujuk pada kebijakan kanal penjualan resmi Larisin (`docs/vendor-module/05-vendor-discount-and-channel-policy.md`), promosi produk yang dibuat penjual melalui `ProductCatalogModule` (`POST /api/v1/products`) dipisahkan penayangannya lintas kanal sebagai berikut:

| Tipe Promosi | Ketentuan Diskon | Kanal Penayangan | Kriteria Vendor & Produk |
|---|---|---|---|
| **Diskon Katalog Reguler** | **1% – 90%** | **Web Storefront & Mobile App** | Seluruh vendor terverifikasi (`ACTIVE_VERIFIED`); produk aktif & stok tersedia |
| **Flash Sale Eksklusif** | **>= 10%** (Promo Kilat) | **Mobile App Saja** | Produk unggulan dengan stok siap kirim & **rating toko minimal 4.5**; tampil dengan *countdown timer* dan *stock progress bar* di Mobile App |
| **Featured Gadget** | Kurasi Editorial | **Web Storefront (Landing Page)** | Official Store / Verified Vendor hasil kurasi tim editorial |

- **Hierarki Kategori Otomatis**: Saat penjual memilih `categoryId` sub-kategori spesifik (misalnya *"Apple iPhone & iOS"*), `ProductCatalogService` otomatis mengaitkannya ke kategori induk sehingga muncul konsisten di Mega Menu Web Desktop maupun chip kategori Mobile App.
- **Alur Hero Banner Anti-404 (*Zero Broken Links Guardrail*)**:
  1. **Penjual** cukup mengisi harga, stok, dan `discountPercent > 0` pada produknya (tidak perlu mengirim URL manual ke Admin).
  2. **Platform Admin** memilih produk lewat *Destination Type Selector* (Product Picker) yang menghasilkan rute terkunci `/product/:slug` atau `/shop?category=:slug` tanpa risiko salah ketik.
  3. **Storefront** menyediakan *graceful redirect* ke kategori terkait atau halaman `/promo` untuk tautan kampanye lama sehingga tidak pernah menampilkan halaman mati 404.

### 3.2 Progresi Status Pesanan Penjual (`OrderModule`)

Operasional pemenuhan pesanan penjual hidup di `OrderModule` (`src/modules/order/controller/vendor.order.controller.ts`), bukan di `VendorModule`:

1. **Membaca & Mengekspor Pesanan Toko**:
   - `GET /api/v1/shops/:shopId/orders`, `GET /api/v1/shops/:shopId/orders/summary`, dan `POST /api/v1/shops/:shopId/orders/export` (`StreamableFile`) dilindungi `@RequirePermissions({ action: 'order:read', isTenantSpecific: true })`.
2. **Progresi Status SubOrder (`PUT /api/v1/orders/suborder/:id/status`)**:
   - Dilindungi `@RequirePermissions({ action: 'order:process' }, { action: 'order:ship' })`.
   - Urutan status operasional penjual: **`PAID` → `PROCESSING` → `PACKED` → `SHIPPED`** (dengan penyertaan `trackingNumber` saat dikirim).
   - Setelah pembeli mengonfirmasi penerimaan barang, `SubOrder` berubah menjadi **`COMPLETED`**, yang memicu event `suborder.completed` menuju `VendorModule` untuk pengkreditan `SellerWallet`.

### 3.3 Kontrak Internal yang Diekspor `VendorModule` (`VENDOR_CONTRACT`)

Modul lain yang membutuhkan data toko menggunakan token `VENDOR_CONTRACT` (`IVendorContract` pada `src/modules/vendor/contract/vendor.contract.ts`):

- `getShopById(shopId)` & `getShopDetails(shopId)`: Mengembalikan profil `Shop` beserta ringkasan `wallet` (dipakai oleh `ProductCatalogService.create()` untuk memastikan `shop.status` adalah `ACTIVE_BASIC` atau `ACTIVE_VERIFIED`, serta oleh `ParentOrderService` untuk memperkaya data email/nama toko pada event).
- `getShopsDetailsBatch(shopIds)`: Pengambilan massal (*batch lookup*) `Map<shopId, Shop>` untuk mencegah masalah kueri *N+1* saat menampilkan daftar produk atau keranjang multi-toko.
- `searchShops(search?, limit?)`: Pencarian toko *case-insensitive* (maks default 100).
- `countShops()`: Menghitung jumlah toko aktif (`ACTIVE_BASIC` dan `ACTIVE_VERIFIED`) untuk statistik dashboard platform.

---

## 4. Matriks Edge Cases, Kegagalan & Rollback

| Skenario / Edge Case | Perilaku Sistem | HTTP Status & `error.code` | Dampak / Rollback |
|---|---|---|---|
| Penjual membuat produk dengan `createProductDto.shopId !== vendorId` | Ditolak `ProductCatalogService.create()` | `403 FORBIDDEN` | Produk tidak dibuat |
| Toko berstatus `SUSPENDED` atau `INACTIVE` mencoba menambah produk | Ditolak setelah cek `vendorContract.getShopById(vendorId)` | `400 BAD_REQUEST` ("Shop is not active") | Produk tidak dibuat |
| Toko tidak ditemukan saat validasi produk di `ProductCatalogService` | `vendorContract.getShopById()` mengembalikan `null` | `404 SHOP_NOT_FOUND` | Produk tidak dibuat |
| Penjual menonaktifkan produk/diskon saat ada tautan banner lama | Storefront menerapkan *zero broken links guardrail* | Redirect ke kategori / `/promo` | Tidak ada error 404 pada konsumen |
| Modul pemanggil langsung membaca `VendorContractImpl.withdrawableBalance` | Mengembalikan `balance - frozenBalance` (tanpa potongan buffer Rp 600.000) | Tidak melempar error | Angka berbeda dengan `WalletService.getWalletSummary()`; lihat catatan pada dokumen dompet |

---

## 5. Concurrency & Race Conditions

- **Circular Dependency Prevention (`forwardRef`)**: `VendorModule` dan `OrderModule` saling bergantung (Vendor membutuhkan `PLATFORM_SETTINGS_CONTRACT` dari Order; Order membutuhkan `VENDOR_CONTRACT` dari Vendor), sehingga di `VendorModule` registrasinya memakai `forwardRef(() => OrderModule)`.
- **Decoupled Event Consistency**: Komunikasi lintas modul pada transaksi kritikal (`suborder.completed`, `payout.initiate`, `payout.completed`, `payout.failed`) dilakukan secara asinkron via `EventEmitter2` setelah transaksi DB modul pengirim selesai commit, sehingga transaksi panjang tidak saling mengunci antar-database Prisma (`larisin_orders`, `larisin_vendors`, `larisin_payments`).

---

## 6. Observability, Audit & Domain Events

- **Audit Lintas Modul (`ShopAuditPublisher`)**: Karena `VendorModule` mengekspor `ShopAuditPublisher`, modul tetangga seperti `ProductCatalogModule` dan `OrderModule` dapat mencatat aktivitas staf toko (kategori `PRODUCT`, `PROMOTION`, `ORDER`) langsung ke `shop_activity_logs` milik toko yang bersangkutan.
- **Katalog Event Lintas Modul**:
  - Masuk ke `VendorModule`: `order.paid`, `suborder.completed`, `payout.queued`, `payout.completed`, `payout.failed`, `vendor.activity.logged`.
  - Keluar dari `VendorModule`: `vendor.created`, `vendor.verification_requested`, `vendor.verified`, `vendor.verification_rejected`, `vendor.approved`, `vendor.suspended`, `user.staff_invited`, `stock.check-active-orders`, `product-stock-depleted` `[Orphan — Belum Ada Listener]`, `vendor.withdrawal_requested`, `payout.initiate`, `withdrawal.completed`, `vendor.withdrawal_success`, `vendor.withdrawal_failed`, `admin.withdrawal_sla_reminder` `[Orphan — Belum Ada Listener]`.

---

## 7. Referensi Silang

- Detail alur penguncian stok lintas `OrderModule`: [Alur Profil Toko, Media Upload, Kurir & Penguncian Stok](./store-profile-media-and-couriers.md)
- Detail penyelesaian escrow dari `OrderModule`: [Alur Buku Besar Dompet Penjual & Penyelesaian Escrow](./wallet-ledger-and-escrow-settlement.md)
- Detail pencairan dana lintas `PaymentModule`: [Alur Penarikan Dana & Midtrans IRIS](./withdrawals-and-iris-payout.md)
- Arsitektur keseluruhan Modul Vendor: [Arsitektur Modul Vendor](../00-overview/architecture.md)
- Kontrak API & Internal Contracts: [Referensi API Modul Vendor](../30-api-reference/README.md)
