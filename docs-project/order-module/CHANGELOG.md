---
title: Changelog Order Module & Multi-Vendor Commerce Engine
module: order-module
doc_type: reference
status: stable
owner: "@team-order"
last_reviewed: 2026-12-09
source_of_truth:
  - docs-project/order-module/README.md
  - docs-project/order-module/MIGRATION-MAP.md
---

# Changelog: Order Module & Multi-Vendor Commerce Engine

Semua perubahan penting pada spesifikasi dokumentasi dan arsitektur `order-module` dicatat pada berkas ini mengacu pada [Keep a Changelog](https://keepachangelog.com/id/1.1.0/).

---

## [2026.4-Cart-Hardening] - 2026-12-09

### Added

- **Cart Availability State Machine (`ADR-0009`)**: Menambahkan evaluasi availability non-destructive pada `GET /cart`, snapshot fallback, metadata perubahan harga, dan ringkasan line aktif/unavailable.
- **Identitas Cart & Varian**: Menambahkan satu cart per user (`Cart.userId @unique`), composite unique line `(cartId, productId, shopId, variantKey)`, validasi varian dan harga/stok kanonis, transaksi Serializable/retry untuk concurrent add, serta migrasi dedup/backfill yang memiliki mode `--dry-run`, `--dedup`, dan `--backfill-snapshots` (aman terhadap kolom `variantKey`).
- **API & Error Contract**: Menambahkan `DELETE /cart/items/unavailable`, tujuh canonical `CART_*` errors, dan response cart dengan availability serta summary.
- **Storefront B2C**: Menambahkan komponen reusable (`CartShopGroup`, `CartItemRow`, `UnavailableCartSection`, `CartPriceChangeBadge`) dengan SSOT `isCartItemPurchasable()`; seleksi hanya untuk item purchasable, penyesuaian eksplisit satu klik untuk stok parsial (Opsi A), pemulihan rollback utuh, dan sinkronisasi lintas tab aman `inFlightMutations`.

### Changed

- Perbaikan kompatibilitas `Prisma.Decimal` (`Decimal2` di Prisma 7) melalui `normalizeMoneyInput()` dengan `Decimal.isDecimal()`, serta optimasi `getCartByUserId()` (1 query upsert+include) dan `removeUnavailableItems()` (menghindari double batch hydration).
- Navbar cart badge menghitung item di section aktif saja. Item unavailable tetap terlihat dan dapat pulih setelah restock; checkout dan payment tidak dirombak.

---

## [2026.3-Rounding-Hardening] - 2026-12-08

### Added

- **Zero-Decimal IDR & Pure Domain Pricing (`idr-money.policy.ts`, `order-pricing.policy.ts`, `ADR-0008`)**:
  - Menambahkan kebijakan pembulatan baku (`adminFee: CEIL`, `productDiscount: HALF_UP`, `voucherPercent: FLOOR`, `refund: locked/FLOOR`), Hamilton Largest Remainder (`subtotal tertinggi → indeks terakhir`), serta 5 hukum invarian akuntansi (`assertOrderAccountingInvariants()`).
  - Menambahkan `scripts/migrations/2026-zero-decimal-idr-audit.ts` dan unit test `idr-money.policy.spec.ts` (10.000 fuzz test), `order-pricing.policy.spec.ts`, serta `report-exporter.service.spec.ts`.
- **Ekspor & Rekonsiliasi Ledger**: Menambahkan kolom `platformSubsidy`, `buyerPaidAmount`, `gatewayGrossAmount`, dan `rounding_adjustment` (atribusi non-double-count ke `SubOrder` terakhir per `ParentOrder`) serta validasi strict integer pada `ReportExporterService` (XLSX/CSV).

### Changed

- **Migrasi Skema `Decimal(15, 0)`**: Memigrasikan seluruh kolom moneter aktif pada `CartItem`, `ParentOrder`, `SubOrder`, `SubOrderItem`, `SubOrderDispute`, `Voucher`, `PlatformSettings.minWithdrawal` ke `Decimal(15, 0)`, dan `PlatformSettings.commissionRate` ke `Decimal(5, 2)`.
- **DTO & Paritas Harga**: Menegakkan `@IsInt()` pada DTO checkout, cart, voucher, dan dispute; menyelaraskan `validateVoucherForCart()` memakai `computeDiscountedUnitPrice()`; serta menyamakan 9 status escrow pada `getVendorDashboardStats()`.

---

## [2026.2-Voucher-Hardening] - 2026-12-08

### Added

- **Skema Database & Domain Policies (`schema.prisma`, `voucher-allocation.policy.ts`)**:
  - Menambahkan enum `VoucherMinPurchaseBasis` (`ELIGIBLE_ITEMS` | `CART_TOTAL`), `Voucher.minPurchaseBasis`, `Voucher.claimQuota` (nullable = Unlimited klaim gaya Shopee), `SubOrder.discountAmount` (persisten), serta `SubOrderItem.allocatedDiscount` & `SubOrderItem.categoryId`.
  - Menambahkan pure domain policy `voucher-allocation.policy.ts` dengan algoritma *Largest Remainder Method* (Hamilton) agar alokasi diskon item-level & sub-order berjumlah tepat sama dengan `ParentOrder.discountAmount` (selisih Rp 0) dan `resolveSubOrderAllocatedDiscount()` membedakan eksplisit `0` vs legacy `null`.
  - Menambahkan 3 `ErrorCode` baru (`VOUCHER_QUOTA_BELOW_USED`, `VOUCHER_CLAIM_QUOTA_BELOW_REDEEM`, `VOUCHER_CLAIM_QUOTA_EXHAUSTED`), sehingga total menjadi 19 canonical voucher error codes.
  - Menambahkan listener `payment.expired` dan `payment.failed` pada `OrderEventHandler` → `ParentOrderService.cancelUnpaidParentOrderFromPaymentEvent()` (dikunci `SELECT ... FOR UPDATE`) untuk *auto-release* kuota voucher & stok produk pada pesanan unpaid.
- **UI Parity & Komponen Reusable B2B/B2C**:
  - Membuat komponen kanonik `BuyerVoucherCard` (B2C Storefront) dan mirror visual 1:1 `BuyerVoucherCardPreview` (B2B Admin) menggunakan SSOT `termsSummary`, Smart Urgency (`≥ 70%` / sisa `≤ 5`, tidak pernah menampilkan `0%`), serta footer keputusan beli `Berlaku 1x · Tidak dapat digabung`.

### Changed

- **First-Pay, First-Served Quota (Shopee Style)**: Memisahkan `quota` (Kuota Pakai / Redeem, pendorong `EXHAUSTED` & `maxSubsidyExposure`) dari `claimQuota` (opsional, default Unlimited). Penebusan di `markVoucherRedeemedInTx()` kini menjalankan conditional atomic SQL `WHERE "usedCount" < "quota"`.
- **Dynamic Core-Field Locking + Anti-Race**: Penguncian field inti di `updateVoucher()` kini hanya berlaku jika `claimedCount > 0 || usedCount > 0` (atau `ENDED`/`EXPIRED`) dan dilindungi `SELECT ... FOR UPDATE`, sehingga admin bisa memperbaiki typo sebelum promo diklaim.
- **Pemulihan Voucher 100% Pure-`SELLER` Cancel**: `vendorCancelSubOrder()` memulihkan voucher (`requireStillValid: true`) jika seluruh `SubOrder` dibatalkan murni oleh `SELLER` sebelum pengiriman; batal parsial atau batal pembeli setelah bayar menghanguskan voucher dan mengembalikan refund prorata `buyerPaidAmount`.
- **Pembersihan Copywriting "Gratis Ongkir" & Seed**: Mengganti voucher seed `ONGKIRFREE` → `HEMAT20K`, menambahkan `AUDIO20PCT` (`CART_TOTAL`), dan membersihkan seluruh klaim *"Gratis Ongkir"* / stacking lintas email template, B2C Storefront, B2C Blog, dan dokumentasi (Voucher Gratis Ongkir dijadwalkan di Phase 2).

---

## [2026.1-LTS] - 2026-11-24

### Added

- Pembangunan struktur dokumentasi lengkap `docs-project/order-module/` (**52 file**) mengikuti standar *Diátaxis* dan *gold-template* `docs-project/user-module/` serta `vendor-module/`.
- Konsolidasi dan pemetaan **40 dokumen legacy** dari `larisin-monolith/docs/` melalui `MIGRATION-MAP.md` (termasuk 4 RFC besar: *Multi-Store Checkout*, *Promo & Voucher Security*, *Financial Transparency & Subsidy*, serta *B2C Order History Infinite Scroll*).
- Dokumentasi *code-verified* untuk seluruh **12 controller classes / 65+ REST endpoints**, **12 tabel Prisma** (9 aktif + 3 legacy) & **8 enums**, **`ORDER_CONTRACT`** (4 methods), **`PLATFORM_SETTINGS_CONTRACT`** (2 methods), **13 emitted events**, **2 listened events**, dan **1 Redis key aktif** (`platform:settings:global`).
- Penambahan `40-security/data-privacy-and-operations.md` (matriks PII UU PDP UU No. 27/2022 untuk snapshot alamat & bukti sengketa, SLI/SLO, dan 4 Production Runbooks).
- Penambahan 4 panduan integrasi frontend B2C & B2B, 7 ADR lengkap format **MADR 4.0**, dan 6 catatan histori RCA/audit di `99-history/`.

### Changed

- **Rekonsiliasi Penuh terhadap Kode Aktual (`src/modules/order/` & `scripts/seed/seed-order.ts`)**:
  - Menghilangkan seluruh informasi usang era microservice (port `3003`, gRPC `50053`, `order.proto`, Kong, Express adapter, Kafka/`@EventPattern`, serta `@larisin/common`) dan memulihkan Seksi 1–4 alur bisnis yang sebelumnya hilang di `docs/order-module/02-business-flows.md`.
  - Meluruskan fakta enum & skema aktual: **13 nilai `SubOrderStatus`** (tanpa enum `CANCEL_REQUESTED` — permintaan batal `PACKED` dicatat lewat kolom `cancelRequestedAt`), **9 nilai `DisputeStatus`** (`PENDING_SELLER_REVIEW`), dan default `PlatformSettings.commissionRate = 2.0%`.
  - Meluruskan realita pengiriman (`InternalShippingService` mock 7 provinsi/10 kota pada jalur multi-store aktif vs `ShippingGatewayClient` RajaOngkir pada jalur legacy `OrderService`) serta ketiadaan `@Cron` scheduler (`evaluateExpiredDisputes()` berjalan *lazy* pada `getShopOrders()`).
  - Menyelaraskan izin RBAC aktual (`setting:manage`, `order:process`/`order:ship`/`order:cancel`, `order:manage_all`, `order:mark_paid`, `dashboard:read`, `report:read_all`, `report:export_all`, `promotion:manage`) dan amplop respons `ResponseInterceptor` / `GlobalExceptionFilter`.
- Menambahkan blok `> [!WARNING] Implementation Note` secara jujur untuk seluruh temuan *security backlog* & *technical debt* di kode aktual (`VoucherController` fallback `userId`, unguarded legacy `ShippingController`, inkonsistensi cek `user?.shopId` pada Dispute, endpoint tanpa DTO validation, ketiadaan `Idempotency-Key` & sync stock check di checkout, ekspor langsung `OrderPrismaService`, 3 orphan events, dan 0 file `*.spec.ts`).
