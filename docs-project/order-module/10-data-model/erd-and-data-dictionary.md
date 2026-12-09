---
title: ERD & Kamus Data Relasional Order Module
module: order-module
doc_type: reference
status: stable
owner: "@team-order"
last_reviewed: 2026-12-09
source_of_truth:
  - src/prisma/order/schema.prisma
  - scripts/migrations/2026-cart-hardening-dedup-and-backfill.ts
  - src/modules/order/repository/order-prisma.service.ts
  - src/core/database/database-pool.helper.ts
  - .env.example
---

# ERD & Kamus Data Relasional Order Module

Dokumen ini merupakan spesifikasi *code-verified* untuk seluruh **12 tabel relasional** (9 tabel multi-vendor aktif + 3 tabel single-vendor legacy) dan **12 enum** pada database PostgreSQL khusus Order Module (`larisin_orders`, environment variable `ORDER_DATABASE_URL`, skema PostgreSQL `public`, output Prisma Client `@prisma/client-order`).

> **Catatan Tipe Data Prisma 7 → PostgreSQL**: Seluruh tabel multi-vendor aktif (`CartItem`, `parent_orders`, `sub_orders`, `sub_order_items`, `sub_order_disputes`, `vouchers`, `platform_settings.minWithdrawal`) menggunakan **`DECIMAL(15, 0)`** (Zero-Decimal IDR — [ADR-0008](../90-decisions/ADR-0008-zero-decimal-idr-rounding-and-remainder-allocation.md)), sedangkan **`DECIMAL(5, 2)`** dipakai untuk `adminFeePercent` dan `platform_settings.commissionRate`. Sebaliknya, tabel legacy (`Order`, `OrderItem`) masih menggunakan **`Float`** (`DOUBLE PRECISION`).

---

## 1. Entity Relationship Diagram (ERD)

```mermaid
erDiagram
    Cart ||--o{ CartItem : "1:N (Cascade)"
    parent_orders ||--o{ sub_orders : "1:N (Cascade)"
    sub_orders ||--o{ sub_order_items : "1:N (Cascade)"
    sub_orders ||--o| sub_order_disputes : "1:1 (Cascade)"
    vouchers ||--o{ user_vouchers : "1:N (Restrict)"
    vouchers ||..o{ parent_orders : "relasi logis voucherId (tanpa DB FK)"
    Order ||--o{ OrderItem : "1:N Legacy (Cascade)"
    Order ||..o| ShippingDetails : "1:1 Legacy logis (tanpa DB FK)"

    Cart {
        TEXT id PK "cuid()"
        TEXT userId UK "unique per buyer"
        TIMESTAMP createdAt
        TIMESTAMP updatedAt
    }

    CartItem {
        TEXT id PK "cuid()"
        TEXT cartId FK
        TEXT productId "ref ke DB product-catalog"
        TEXT shopId "ref ke DB vendor"
        TEXT variantId "nullable"
        TEXT variantName "nullable"
        TEXT variantKey "default empty; composite identity"
        INT quantity "default: 1"
        DECIMAL price "Decimal(15,0)"
        TEXT productNameSnapshot "nullable"
        TEXT productSlugSnapshot "nullable"
        TEXT productImageSnapshot "nullable"
        TEXT shopNameSnapshot "nullable"
        TEXT categoryIdSnapshot "nullable"
        TEXT categorySlugSnapshot "nullable"
        TEXT categoryNameSnapshot "nullable"
        TEXT cartId_productId_shopId_variantKey UK
    }

    parent_orders {
        TEXT id PK "cuid()"
        TEXT userId "indexed"
        TEXT customerName "PII-Umum"
        TEXT customerEmail "PII-Umum"
        TEXT shippingAddressStreet "nullable PII-Umum"
        DECIMAL subtotal "Decimal(15,0)"
        DECIMAL totalShippingCost "Decimal(15,0)"
        DECIMAL totalAdminFee "Decimal(15,0)"
        DECIMAL discountAmount "Decimal(15,0)"
        TEXT voucherId "nullable (tanpa FK)"
        DECIMAL totalAmount "Decimal(15,0)"
        ParentOrderStatus status "default: PENDING"
        PaymentStatus paymentStatus "default: UNPAID"
    }

    sub_orders {
        TEXT id PK "cuid()"
        TEXT parentOrderId FK
        TEXT shopId "indexed"
        TEXT userId "indexed"
        DECIMAL subtotal "Decimal(15,0)"
        DECIMAL shippingCost "Decimal(15,0)"
        DECIMAL adminFeePercent "Decimal(5,2) default: 2"
        DECIMAL adminFeeAmount "Decimal(15,0)"
        DECIMAL discountAmount "nullable Decimal(15,0) prorata shop discount"
        DECIMAL totalAmount "Decimal(15,0)"
        TEXT courierName "nullable"
        TEXT trackingNumber "nullable"
        SubOrderStatus status "default: PENDING"
        PaymentStatus paymentStatus "default: UNPAID"
        TIMESTAMP cancelRequestedAt "nullable (PACKED cancel)"
        TEXT processedByUserId "nullable"
        TEXT shippedByUserId "nullable"
    }

    sub_order_items {
        TEXT id PK "cuid()"
        TEXT subOrderId FK
        TEXT productId "indexed"
        TEXT productName "snapshot"
        TEXT productImage "nullable snapshot"
        TEXT categoryId "nullable snapshot (prorata audit)"
        DECIMAL price "Decimal(15,0)"
        INT quantity
        DECIMAL subtotal "Decimal(15,0)"
        DECIMAL allocatedDiscount "nullable Decimal(15,0) prorata item discount"
    }

    sub_order_disputes {
        TEXT id PK "cuid()"
        TEXT subOrderId UK,FK
        TEXT userId "indexed"
        TEXT shopId "indexed"
        DisputeSolutionType solutionType "REFUND_ONLY | RETURN_AND_REFUND"
        TEXT reasonCode
        DECIMAL refundAmount "Decimal(15,0)"
        TEXT_ARRAY evidenceImageUrls "PII-Umum"
        TEXT evidenceVideoUrl "nullable PII-Umum"
        DisputeStatus status "default: PENDING_SELLER_REVIEW"
        TIMESTAMP sellerResponseDeadline "nullable (3x24h)"
    }

    vouchers {
        TEXT id PK "cuid()"
        TEXT name "Judul kampanye (maks 80)"
        TEXT code UK
        TEXT description "default: '' (catatan opsional)"
        VoucherDiscountType discountType "FIXED_AMOUNT | PERCENTAGE"
        DECIMAL discountAmount "Decimal(15,0) default: 0"
        INT discountPercent "nullable (1-90)"
        DECIMAL maxDiscountAmount "nullable Decimal(15,0)"
        DECIMAL minPurchase "Decimal(15,0) default: 0"
        VoucherMinPurchaseBasis minPurchaseBasis "ELIGIBLE_ITEMS | CART_TOTAL"
        INT quota "default: 100 (Kuota Pakai/Redeem)"
        INT claimQuota "nullable (null = Unlimited klaim)"
        INT claimedCount "default: 0 (atomic)"
        INT usedCount "default: 0 (atomic)"
        INT maxUsagePerUser "default: 1"
        VoucherVisibility visibility "PUBLIC | PRIVATE"
        VoucherScopeType scopeType "ALL_PRODUCTS | CATEGORY"
        TEXT_ARRAY targetCategoryIds "default: []"
        BOOLEAN isActive "default: true"
        TIMESTAMP startsAt
        TIMESTAMP expiresAt
        TIMESTAMP endedAt "nullable (early termination)"
        TIMESTAMP deletedAt "nullable (soft-delete)"
    }

    user_vouchers {
        TEXT id PK "cuid()"
        TEXT userId "unique(userId, voucherId)"
        TEXT voucherId FK "onDelete: Restrict"
        BOOLEAN isUsed "default: false"
        TIMESTAMP usedAt "nullable"
    }

    platform_settings {
        TEXT id PK "default: global"
        TEXT platformName
        TEXT contactEmail
        DECIMAL commissionRate "Decimal(5,2) default: 2.00"
        DECIMAL minWithdrawal "Decimal(15,0) default: 100000"
        BOOLEAN maintenanceMode "default: false"
        INT maxStaffPerShop "default: 20"
        INT maxCustomRolesPerShop "default: 10"
        INT staffInviteExpiryHours "default: 72"
        INT shopAuditRetentionDays "default: 180"
    }
```

---

## 2. Daftar Lengkap 12 Prisma Enums

| Enum | Nilai Valid | Penggunaan |
|---|---|---|
| `ParentOrderStatus` | `PENDING`, `PAID`, `PROCESSING`, `COMPLETED`, `CANCELLED`, `RETURNED` | Status agregat pada `parent_orders.status` |
| `SubOrderStatus` (13 nilai) | `PENDING`, `PAID`, `PROCESSING`, `PACKED`, `SHIPPED`, `DELIVERED`, `COMPLETED`, `CANCELLED`, `RETURN_REQUESTED`, `RETURN_APPROVED`, `RETURN_SHIPPED`, `DISPUTE_IN_MEDIATION`, `RETURNED` | Status granular per toko pada `sub_orders.status` *(catatan: tidak ada `CANCEL_REQUESTED` — gunakan kolom `cancelRequestedAt`)* |
| `DisputeSolutionType` | `REFUND_ONLY`, `RETURN_AND_REFUND` | Jenis solusi klaim pada `sub_order_disputes` |
| `DisputeStatus` (9 nilai) | `PENDING_SELLER_REVIEW`, `SELLER_APPROVED`, `BUYER_SHIPPED_BACK`, `SELLER_RECEIVED`, `REJECTED_BY_SELLER`, `ADMIN_MEDIATION`, `RESOLVED_REFUNDED`, `RESOLVED_REJECTED`, `CANCELLED_BY_BUYER` | Siklus hidup sengketa pada `sub_order_disputes.status` |
| `CancelledByActor` | `BUYER`, `SELLER`, `ADMIN`, `SYSTEM` | Audit aktor pembatalan pada `sub_orders.cancelledBy` |
| `PaymentStatus` | `UNPAID`, `PENDING`, `PAID`, `FAILED`, `EXPIRED`, `REFUNDED` | Status pembayaran pada `parent_orders`, `sub_orders`, dan `Order` legacy |
| `VoucherDiscountType` | `FIXED_AMOUNT`, `PERCENTAGE` | Skema potongan voucher (`Rp` tetap vs `%` dengan plafon `maxDiscountAmount`) |
| `VoucherVisibility` | `PUBLIC`, `PRIVATE` | Visibilitas voucher (`PUBLIC` tampil di `/promo`, `PRIVATE` hanya via `claim-by-code`) |
| `VoucherScopeType` | `ALL_PRODUCTS`, `CATEGORY` | Cakupan produk target (`ALL_PRODUCTS` vs relasional `targetCategoryIds`) |
| `VoucherMinPurchaseBasis` | `ELIGIBLE_ITEMS`, `CART_TOTAL` | Basis syarat minimal belanja untuk voucher kategori (`ELIGIBLE_ITEMS` = khusus item kategori target, `CART_TOTAL` = total keranjang tetapi diskon tetap dipotong hanya dari item kategori target) |
| `OrderStatus` *(Legacy)* | `PENDING`, `PROCESSING`, `PACKED`, `SHIPPED`, `DELIVERED`, `CANCELLED`, `RETURNED` | Hanya dipakai tabel legacy `Order` |
| `ShippingStatus` *(Legacy)* | `PENDING`, `IN_TRANSIT`, `OUT_FOR_DELIVERY`, `DELIVERED`, `FAILED` | Hanya dipakai tabel legacy `ShippingDetails` |

---

## 3. Kamus Data Per Tabel (Dengan Klasifikasi PII UU PDP)

Klasifikasi mengacu pada **UU PDP (UU No. 27/2022)**: **PII-Sensitif** (data kontak/bukti visual identitas), **PII-Umum** (nama, email, alamat pengiriman), dan **Non-PII**.

### A. Tabel Keranjang (`Cart` & `CartItem`)

| Tabel | Kolom | Tipe Prisma / PG | Constraint & Default | PII | Keterangan |
|---|---|---|---|:---:|---|
| `Cart` | `id`, `userId`, `createdAt`, `updatedAt` | `TEXT`, `TIMESTAMP(3)` | `id` PK, `userId @unique` | Non-PII | Satu Cart per user; constraint mencegah duplikasi cart saat request paralel |
| `CartItem` | `id`, `cartId`, `productId`, `shopId` | `TEXT` | PK, FK → `Cart.id` (Cascade), indexed | Non-PII | `shopId` kanonis dipakai untuk grouping toko |
| `CartItem` | `variantId`, `variantName`, `variantKey` | `TEXT?`, `TEXT?`, `TEXT` | `variantKey @default("")` | Non-PII | Unique key baris membedakan varian; produk tanpa varian memakai key kosong |
| `CartItem` | `productNameSnapshot`, `productSlugSnapshot`, `productImageSnapshot`, `shopNameSnapshot`, `categoryIdSnapshot`, `categorySlugSnapshot`, `categoryNameSnapshot` | `TEXT?` | Nullable fallback metadata | Non-PII | Memungkinkan item tetap dikenali saat katalog/toko sudah tidak tersedia |
| `CartItem` | `quantity`, `price`, `createdAt`, `updatedAt` | `INT`, `DECIMAL(15,0)`, `TIMESTAMP(3)` | `quantity @default(1)`; `@@unique([cartId, productId, shopId, variantKey])` | Non-PII | `price` menyimpan baseline saat ditambahkan; harga jual aktif selalu dibaca dari katalog |

> [!NOTE] Rollout Skema & Pre-Migrasi Data Cart
> Sebelum menerapkan `Cart.userId @unique` dan `@@unique([cartId, productId, shopId, variantKey])` pada database existing, jalankan skrip idempoten `scripts/migrations/2026-cart-hardening-dedup-and-backfill.ts` secara berurutan: `--dry-run` → backup → `--dedup` → push/migrate skema → `--backfill-snapshots`.

### B. Tabel `parent_orders` (Model `ParentOrder`)

| Kolom | Tipe Prisma / PG | Constraint & Default | PII (UU PDP) | Keterangan |
|---|---|:---:|:---:|---|
| `id`, `userId` | `TEXT` | `id` PK, `userId` Indexed | Non-PII | ID transaksi gabungan & pemilik pesanan |
| `customerName`, `customerEmail` | `TEXT` | `NOT NULL` | PII-Umum | Snapshot identitas pembeli saat checkout |
| `shippingAddressId`, `shippingAddressStreet`, `shippingAddressCity`, `shippingAddressCityCode`, `shippingAddressProvince`, `shippingAddressPostalCode`, `shippingAddressPhone` | `TEXT?` | `NULL` | **PII-Umum / Sensitif** | Snapshot alamat pengiriman permanen (`shippingAddressPhone` bersifat sensitif di log) |
| `subtotal`, `totalShippingCost`, `totalAdminFee`, `discountAmount`, `totalAmount` | `DECIMAL(15,0)` | `default: 0` (kecuali `subtotal`, `totalAmount`) | Non-PII | Ringkasan finansial invoice gabungan |
| `voucherId` | `TEXT?` | `NULL` (tanpa DB FK) | Non-PII | Referensi logis ke `vouchers.id` bila memakai voucher |
| `status`, `paymentStatus` | `ParentOrderStatus`, `PaymentStatus` | `PENDING`, `UNPAID`, Indexed | Non-PII | Status agregat pesanan & pembayaran |
| `createdAt`, `updatedAt` | `TIMESTAMP(3)` | `now()`, `@updatedAt` | Non-PII | Audit timestamp UTC |

### C. Tabel `sub_orders` (Model `SubOrder`)

| Kolom | Tipe Prisma / PG | Constraint & Default | PII | Keterangan |
|---|---|:---:|:---:|---|
| `id`, `parentOrderId`, `shopId`, `userId` | `TEXT` | PK, FK → `parent_orders.id` (Cascade), Indexed | Non-PII | Kunci pemisahan per toko; **SSOT untuk GMV** |
| `subtotal`, `shippingCost`, `adminFeeAmount`, `discountAmount`, `totalAmount` | `DECIMAL(15,0)` | `adminFeeAmount @default(0)`, `discountAmount` nullable | Non-PII | Nilai finansial per toko (`totalAmount = subtotal + shippingCost`). `discountAmount` persisten dari alokasi prorata item eligible (`0` eksplisit untuk toko non-eligible; `null` hanya untuk order legacy pra-migrasi). |
| `adminFeePercent` | `DECIMAL(5,2)` | `@default(2)` | Non-PII | Snapshot tarif komisi platform saat checkout |
| `courierName`, `trackingNumber`, `shippingEstimate` | `TEXT?` | `NULL` | Non-PII | Kurir & nomor resi pengiriman (wajib saat `SHIPPED`) |
| `status`, `paymentStatus` | `SubOrderStatus`, `PaymentStatus` | `PENDING`, `UNPAID` | Non-PII | Status operasional granular per toko |
| `cancelReasonCode`, `cancelReason`, `cancelNote`, `cancelledBy`, `cancelledByUserId`, `cancelledAt`, `cancelRequestedAt` | `TEXT?`, `CancelledByActor?`, `TIMESTAMP(3)?` | `NULL` | Non-PII | Jejak audit pembatalan (`cancelRequestedAt` menandai pengajuan batal saat `PACKED`) |
| `processedByUserId`, `shippedByUserId` | `TEXT?` | `NULL` | Non-PII | Atribusi staf toko yang memproses & mengirim paket |
| `createdAt`, `updatedAt` | `TIMESTAMP(3)` | `now()`, `@updatedAt` | Non-PII | Audit timestamp UTC |

### D. Tabel `sub_order_items` (Model `SubOrderItem`)

| Kolom | Tipe Prisma / PG | Constraint & Default | PII | Keterangan |
|---|---|:---:|:---:|---|
| `id`, `subOrderId`, `productId` | `TEXT` | PK, FK → `sub_orders.id` (Cascade), Indexed | Non-PII | Item baris produk per toko |
| `productName`, `productImage`, `categoryId` | `TEXT`, `TEXT?`, `TEXT?` | `NOT NULL` / `NULL` | Non-PII | Snapshot nama, gambar, dan `categoryId` produk saat checkout (audit alokasi voucher kategori) |
| `price`, `quantity`, `subtotal`, `allocatedDiscount` | `DECIMAL(15,0)`, `INT`, `DECIMAL(15,0)`, `DECIMAL(15,0)?` | `allocatedDiscount` nullable | Non-PII | Harga terverifikasi server, subtotal baris, dan porsi diskon voucher prorata (*Largest Remainder Method*) agar partial refund & rekonsiliasi ledger selisih Rp 0 |
| `createdAt`, `updatedAt` | `TIMESTAMP(3)` | `now()`, `@updatedAt` | Non-PII | Audit timestamp UTC |

### E. Tabel `sub_order_disputes` (Model `SubOrderDispute`)

| Kolom | Tipe Prisma / PG | Constraint & Default | PII (UU PDP) | Keterangan |
|---|---|:---:|:---:|---|
| `id`, `subOrderId`, `userId`, `shopId` | `TEXT` | PK, `subOrderId @unique` FK → `sub_orders.id` (Cascade) | Non-PII | Maks 1 tiket sengketa per `SubOrder` |
| `solutionType`, `reasonCode`, `reasonDescription`, `buyerNote` | `DisputeSolutionType`, `TEXT`, `TEXT?` | `default: REFUND_ONLY` | PII-Umum | Detail keluhan pembeli |
| `refundAmount` | `DECIMAL(15,0)` | `NOT NULL` | Non-PII | Nominal refund diajukan (dibatasi ≤ `buyerPaidAmount`) |
| `evidenceImageUrls`, `evidenceVideoUrl`, `sellerCounterProofUrls` | `TEXT[]`, `TEXT?`, `TEXT[]` | `@default([])` | **PII-Sensitif** | URL bukti foto/video unboxing & bukti banding penjual di File Gateway |
| `status`, `sellerResponseDeadline`, `sellerRejectReason` | `DisputeStatus`, `TIMESTAMP(3)?`, `TEXT?` | `PENDING_SELLER_REVIEW` | Non-PII | SLA respon penjual 3×24 jam |
| `returnCourierName`, `returnTrackingNumber`, `returnShippedAt`, `returnReceivedAt` | `TEXT?`, `TIMESTAMP(3)?` | `NULL` | Non-PII | Logistik pengiriman balik (khusus `RETURN_AND_REFUND`) |
| `adminNotes`, `arbitratedBy`, `arbitratedAt`, `createdAt`, `updatedAt` | `TEXT?`, `TIMESTAMP(3)?` | — | Non-PII | Jejak putusan arbitrase Admin |

### F. Tabel Voucher & Pengaturan (`vouchers`, `user_vouchers`, `platform_settings`)

- **`vouchers`**: `id` (PK), `name` (`TEXT`, default `""`), `code` (`UNIQUE`), `description` (`TEXT`, default `""`, catatan tambahan opsional), `discountType` (`VoucherDiscountType`, default `FIXED_AMOUNT`), `discountAmount` (`DECIMAL(15,0)`, default `0`), `discountPercent` (`INT?`, 1–90), `maxDiscountAmount` (`DECIMAL(15,0)?`), `minPurchase` (`DECIMAL(15,0)`, default `0`), `minPurchaseBasis` (`VoucherMinPurchaseBasis`, default `ELIGIBLE_ITEMS`), `quota` (`INT`, default `100` — **Kuota Pakai / Redeem** pendorong `EXHAUSTED` & `maxSubsidyExposure`), `claimQuota` (`INT?`, default `null` = Unlimited klaim, atau `>= quota`), `claimedCount` (`INT`, default `0`), `usedCount` (`INT`, default `0`), `maxUsagePerUser` (`INT`, default `1`), `visibility` (`VoucherVisibility`, default `PUBLIC`), `scopeType` (`VoucherScopeType`, default `ALL_PRODUCTS`), `targetCategoryIds` (`TEXT[]`, default `[]`), `isActive` (`BOOLEAN`, default `true`), `startsAt` (`TIMESTAMP(3)`), `expiresAt` (`TIMESTAMP(3)`), `endedAt?`, `endedByUserId?`, `deletedAt?`, `deletedByUserId?`, `createdByUserId?`, `createdByName?`, `updatedByUserId?`, `updatedByName?`, `createdAt`, `updatedAt`. Indexes: `@@index([deletedAt, visibility, isActive, startsAt, expiresAt])`, `@@index([deletedAt, endedAt, expiresAt])`, `@@index([createdAt])`.
- **`user_vouchers`**: `id` (PK), `userId`, `voucherId` (FK → `vouchers.id` **`onDelete: Restrict`**), `isUsed` (`BOOLEAN`, default `false`), `usedAt` (`TIMESTAMP(3)?`), `createdAt`, `updatedAt`. Composite unique `@@unique([userId, voucherId])`, indexes `@@index([userId, isUsed])` & `@@index([voucherId, isUsed])`.
- **`platform_settings`**: Singleton `id = "global"`, `platformName`, `contactEmail`, `commissionRate` (`DECIMAL(5,2)`, default `2.00`), `minWithdrawal` (`DECIMAL(15,0)`, default `100000`), `maintenanceMode` (`BOOLEAN`, default `false`), `maxStaffPerShop` (`INT`, default `20`), `maxCustomRolesPerShop` (`INT`, default `10`), `staffInviteExpiryHours` (`INT`, default `72`), `shopAuditRetentionDays` (`INT`, default `180`), `updatedAt`.

### G. Tabel Legacy Single-Vendor (`Order`, `OrderItem`, `ShippingDetails`)

> [!WARNING] Implementation Note
> Tiga tabel berikut hanya digunakan oleh jalur legacy `OrderService` (`/api/v1/orders/checkout`, `/api/v1/orders/*`, `/api/v1/shipping/:orderId`). Tabel `Order` & `OrderItem` memakai **`Float`** (rentan presisi desimal) dan `ShippingDetails` tidak memiliki DB foreign key ke `Order`. **DILARANG** menambah fitur baru pada ketiga tabel ini.

- **`Order`**: `id`, `userId`, `customerName`, `customerEmail`, `shippingAddress*`, `shippingCost`/`subtotal`/`shippingCost_Backup`/`taxAmount`/`totalAmount` (`FLOAT`), `shippingCourier?`, `shippingEstimate?`, `status` (`OrderStatus`), `paymentStatus` (`PaymentStatus`), `createdAt`, `updatedAt`.
- **`OrderItem`**: `id`, `orderId` (FK Cascade), `productId`, `productName`, `productImage?`, `price`/`subtotal` (`FLOAT`), `quantity` (`INT`).
- **`ShippingDetails`**: `id`, `orderId` (`@unique`, tanpa FK), `courierName`, `trackingNumber?`, `estimatedDelivery?`, `actualDelivery?`, `status` (`ShippingStatus`).

---

## 4. Strategi Indexing & Connection Pool PostgreSQL

- **Env Var**: `ORDER_DATABASE_URL="postgresql://postgres:postgres@localhost:5433/larisin_orders?schema=public"`
- **Asymmetric Pool (`OrderPrismaService`)**: `DB_POOL_MAX_ORDER=3` (`defaultMax: 3`), `DB_POOL_MIN_DEFAULT=1`
- **Timeouts**: `DB_POOL_IDLE_TIMEOUT_MS=30000`, `DB_POOL_CONNECTION_TIMEOUT_MS=5000`
- **Slow Query Profiler**: `DB_SLOW_QUERY_THRESHOLD_MS=150` via `attachQueryPerformanceLogger(this, { moduleName: 'Order' })`
