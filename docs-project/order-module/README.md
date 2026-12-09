---
title: Order Module & Multi-Vendor Commerce Engine
module: order-module
doc_type: explanation
status: stable
owner: "@team-order"
last_reviewed: 2026-12-09
source_of_truth:
  - src/modules/order/order.module.ts
  - src/modules/order/contract/order.contract.ts
  - src/modules/order/contract/platform-settings.contract.ts
  - src/modules/order/repository/order-prisma.service.ts
  - src/modules/order/domain/cart-availability.policy.ts
  - src/modules/order/presenter/cart.presenter.ts
  - src/prisma/order/schema.prisma
  - scripts/seed/seed-order.ts
---

# Order Module & Multi-Vendor Commerce Engine

> **Versi Dokumen**: 2026.4-Cart-Hardening | **Standar Industri**: E-Commerce Enterprise 2026 (Clean Architecture & Multi-Store Split Checkout)
> **Subsystem**: `src/modules/order/` (12 controller classes, 72 handler methods / 107 route paths)
> **Base Rute**: `/api/v1/` | **Port Server**: `PORT=8010` (`.env.example`, fallback `8000` di `src/main.ts`)
> **Database**: PostgreSQL Dedicated DB `larisin_orders` (`ORDER_DATABASE_URL`, Prisma Schema `src/prisma/order/schema.prisma`)

---

## 1. Ringkasan Eksekutif

**Order Module** adalah mesin orkestrasi transaksi inti pada platform **Larisin Monolith**. Modul ini mengelola seluruh perjalanan belanja pelanggan dari keranjang belanja multi-toko (*Force-Login Cart*), pemecahan checkout menjadi **1 `ParentOrder` (invoice gabungan) + N `SubOrder` (pesanan per toko)**, kalkulasi ongkir, validasi dan penebusan voucher bersubsidi 100% platform, siklus hidup status pesanan granular (`PENDING` → `PAID` → `PROCESSING` → `PACKED` → `SHIPPED` → `DELIVERED` → `COMPLETED`), pembatalan berbasis fase & orkestrasi *Closed-Loop Refund*, penyelesaian sengketa/retur 7 hari pasca-selesai beserta bukti foto/video, pengaturan global platform (`PlatformSettings`), hingga dasbor & laporan finansial 5-Step Waterfall untuk Penjual dan Admin.

Mengikuti prinsip **Clean Architecture** dan **Separation of Concerns (SoC)**, modul ini **tidak** mengeksekusi transaksi gateway Midtrans Snap/IRIS (`PaymentModule`), **tidak** mengelola saldo dompet toko (`VendorModule`), dan **tidak** mengelola katalog produk/stok (`ProductCatalogModule`). Komunikasi lintas modul dijembatani oleh `ORDER_CONTRACT`, `PLATFORM_SETTINGS_CONTRACT`, dan `EventEmitter2` (dengan 1 pengecualian *legacy tech debt*: `OrderModule` masih mengekspor `OrderPrismaService` secara langsung untuk query `sub_orders` di `ChatModule`).

---

## 2. Cakupan Sub-Domain (Bounded Context)

```mermaid
flowchart TD
    subgraph OrderModule ["Order Module (Commerce Engine Bounded Context)"]
        CART["Cart Sub-Domain<br/>(Force-Login Multi-Shop Cart)"]
        CHECKOUT["Checkout & Parent/SubOrder<br/>(Atomic Split, Snapshots, State Machine)"]
        VOUCHER["Vouchers & Promos<br/>(Claim, Validate, 100% Platform Subsidy)"]
        SHIP["Shipping Calculator<br/>(InternalShipping Mock & Legacy RajaOngkir)"]
        CANCEL["Cancel, Dispute & Media<br/>(Phase Rules, 7-Day Protection, Photo/Video)"]
        REPORTS["Vendor & Admin Dashboards<br/>(GMV SSOT, 5-Step Waterfall, XLSX/CSV Export)"]
        SETTINGS["Platform Settings<br/>(Commission 2%, Vendor Quotas, Redis Cache)"]
    end

    CLIENT["Storefront B2C / Portal B2B / Admin Panel"] -->|"HTTPS /api/v1/*"| OrderModule
    OrderModule -->|"USER_CONTRACT, VENDOR_CONTRACT, PRODUCT_CONTRACT, PAYMENT_CONTRACT"| PEERS["User / Vendor / Product / Payment"]
    PAY["Payment Module"] -->|"ORDER_CONTRACT & Event: payment.success"| OrderModule
    OrderModule -->|"Event: suborder.cancelled_refund_required"| PAY
    OrderModule -->|"Event: parent_order.created, suborder.completed/cancelled"| DOWN["Vendor / Product / Review / Notif / Chat"]
    VENDOR["Vendor Module"] -->|"PLATFORM_SETTINGS_CONTRACT & stock.check-active-orders"| OrderModule
    OrderModule -->|"Prisma 7 (@prisma/adapter-pg)"| PG[("PostgreSQL 16<br/>DB: larisin_orders")]
    OrderModule -->|"ioredis (platform:settings:global)"| REDIS[("Redis DB 0")]
    CANCEL -->|"ORDER_FILE_GATEWAY_TOKEN"| FG["File Gateway :8001"]
```

| Sub-Domain | Controller / Komponen Utama | Tanggung Jawab Inti |
|---|---|---|
| **Cart Management** | `CartController`, `CartService`, `cart-availability.policy.ts`, `cart.presenter.ts` | Keranjang belanja wajib login per user, validasi zero-trust (produk/toko/varian/stok/harga), evaluasi 7-state availability non-destruktif saat baca, snapshot fallback, dan bulk hapus item unavailable |
| **Multi-Store Checkout & Lifecycle** | `OrderController`, `ParentOrderService`, `OrderEventHandler` | Split 1 `ParentOrder` + N `SubOrder`, snapshot harga/alamat/komisi, transisi status, completion idempoten |
| **Vouchers & Promos** | `VoucherController`, `ParentOrderService` | CRUD voucher admin, klaim pembeli, validasi kelayakan kategori (`POST /vouchers/validate`), penebusan atomik |
| **Cancellation, Dispute & Media** | `OrderController`, `VendorSubOrderController`, `AdminOrderController`, `DisputeMediaController` | Pembatalan berbasis fase, jendela retur 7 hari, arbitrase admin, upload foto 10MB & video 3-fase 50MB |
| **Shipping & Legacy Orders** | `ShippingController`, `ShippingService`, `InternalShippingService`, `ShippingGatewayClient`, `OrderService` | Kalkulasi ongkir multi-toko (mock deterministik aktif) + isolasi jalur single-vendor legacy (`Order`, `ShippingDetails`) |
| **Vendor & Admin Operations/Reports** | `VendorOrderController`, `VendorDashboardController`, `AdminOrderController`, `AdminDashboardController`, `AdminReportController` | Pemrosesan pesanan toko (`PACKED`/`SHIPPED`), dasbor GMV & masking revenue staf, laporan 5-Step Waterfall, ekspor XLSX/CSV |
| **Platform Settings** | `SettingsController`, `SettingsService` | Singleton pengaturan platform (`commissionRate: 2%`, kuota staf/role/retensi) dengan Redis cache 300 detik |

---

## 3. Spesifikasi Teknis Aktual (Code-Verified)

```yaml
Subsystem: Order Module & Multi-Vendor Commerce Engine
Framework: NestJS 12 (Fastify Adapter) + TypeScript 6
Package Manager: pnpm
Test Runner: Node.js Native Test Runner (npx.cmd tsx --test / npx tsx --test)
Port HTTP: PORT=8010 (.env.example) | Fallback 8000 (src/main.ts)
Global Prefix: /api/v1
Database: PostgreSQL 16 (Dedicated DB: larisin_orders, Schema: public)
Database Env & Pool: ORDER_DATABASE_URL (DB_POOL_MAX_ORDER=3, DB_SLOW_QUERY_THRESHOLD_MS=150)
ORM: Prisma Client v7 (@prisma/adapter-pg, output: @prisma/client-order)
Relational Models: 12 Tables (9 Aktif + 3 Legacy), 12 Enums (Decimal(12,2)/(5,2) aktif; Float di legacy)
In-Memory Store: Redis DB 0 (Hanya platform:settings:global TTL 300s + shared ApiRateLimitGuard)
Scheduled Jobs (@Cron): 0 (SLA dispute 3x24 jam dievaluasi secara lazy di getShopOrders)
Commerce & Financial Rules (Code-Verified):
  - Default Platform Commission: 2.0% (PlatformSettings.commissionRate, hanya pada subtotal produk)
  - Voucher Subsidy: 100% ditanggung platform (tidak memotong netPayoutAmount penjual)
  - GMV Single Source of Truth: tabel sub_orders (CompletedGross + EscrowGross)
  - Dispute Window: 7 hari pasca COMPLETED | Seller SLA: 3x24 jam (lazy evaluation)
  - Shipping Engine Aktif: InternalShippingService (mock 7 provinsi, 10 kota tanpa query tabel wilayah UserModule; rumus 10000 + ceil(w/1000)*5000 + (origin !== destination ? 10000 : 0); RajaOngkir hanya di legacy OrderService)
Inter-Module Communication:
  - Exported Sync: ORDER_CONTRACT (4 methods), PLATFORM_SETTINGS_CONTRACT (2 methods), OrderPrismaService (legacy leak)
  - Consumed Sync: USER_CONTRACT, VENDOR_CONTRACT, PRODUCT_CONTRACT, PAYMENT_CONTRACT
  - Async Events: 13 Emitted Events (3 orphan), 4 Listened Events (payment.success, payment.expired, payment.failed, stock.check-active-orders)
Standard Response: ResponseInterceptor & GlobalExceptionFilter (StreamableFile bypass untuk XLSX/CSV)
```

---

## 4. Quickstart 5 Menit untuk Junior Developer

Untuk menjalankan `order-module` beserta master data voucher & pengaturan platform di mesin lokal:

1. Pastikan `.env` sudah memuat `ORDER_DATABASE_URL`, `REDIS_HOST`, `FILE_GATEWAY_BASE_URL`, dan `ORDER_FILE_GATEWAY_TOKEN`.
2. Jalankan instalasi, generate Prisma Client, seeding master data (*Zero-Pollution*: hanya voucher & `PlatformSettings`, tanpa pesanan palsu), dan jalankan server:

```bash
cd larisin-monolith
pnpm install
pnpm run prisma:generate
pnpm run seed -- --only=user,regions,vendor,product,order
pnpm run start:dev
```

3. Verifikasi katalog voucher resmi hasil seeding (`GADGETON50K`, `PROMO100K`, `HEMAT20K`, `SUPERDEAL2026`, `FLASH15PCT`, `AUDIO20PCT`):

```bash
curl -s http://localhost:8010/api/v1/vouchers | head -c 300
```

Panduan konfigurasi lengkap (termasuk perintah Windows PowerShell, daftar akun & voucher QA siap pakai, dan troubleshooting) tersedia di [50-guides/local-setup-and-configuration.md](./50-guides/local-setup-and-configuration.md).

---

## 5. Panduan Jalur Membaca (Reader Pathways)

- **Backend & Junior Developer**:
  1. [00-overview/architecture.md](./00-overview/architecture.md) dan [00-overview/glossary.md](./00-overview/glossary.md) untuk memahami pemecahan Parent/SubOrder & subsidi voucher.
  2. [10-data-model/erd-and-data-dictionary.md](./10-data-model/erd-and-data-dictionary.md) dan [10-data-model/redis-keys.md](./10-data-model/redis-keys.md).
  3. [50-guides/local-setup-and-configuration.md](./50-guides/local-setup-and-configuration.md) → [50-guides/protecting-an-order-endpoint.md](./50-guides/protecting-an-order-endpoint.md) → [50-guides/common-pitfalls.md](./50-guides/common-pitfalls.md).

- **Frontend & Mobile Developer**:
  1. [30-api-reference/README.md](./30-api-reference/README.md) dan [30-api-reference/error-codes.md](./30-api-reference/error-codes.md).
  2. Katalog endpoint sesuai fitur: [cart-and-shipping.md](./30-api-reference/cart-and-shipping.md), [orders-checkout-and-buyer.md](./30-api-reference/orders-checkout-and-buyer.md), [vouchers-and-promos.md](./30-api-reference/vouchers-and-promos.md), [vendor-orders-and-dashboard.md](./30-api-reference/vendor-orders-and-dashboard.md), [admin-orders-reports-and-settings.md](./30-api-reference/admin-orders-reports-and-settings.md), [dispute-media.md](./30-api-reference/dispute-media.md).
  3. Seluruh panduan UI/UX B2C & B2B di [60-frontend-integration/](./60-frontend-integration/).

- **QA & Automated Tester**:
  1. [20-business-flows/](./20-business-flows/) untuk seluruh skenario *happy path*, *edge cases*, dan *race conditions*.
  2. [40-security/security-controls.md](./40-security/security-controls.md) untuk rate limit dan *security backlog*.
  3. [50-guides/testing.md](./50-guides/testing.md) untuk template `node:test` dan matriks pengujian.

- **Security Engineer, Finance Ops, SRE & Tech Lead**:
  1. [40-security/permission-catalog.md](./40-security/permission-catalog.md) dan [40-security/data-privacy-and-operations.md](./40-security/data-privacy-and-operations.md) (UU PDP & 4 Production Runbooks).
  2. [90-decisions/README.md](./90-decisions/README.md) dan [99-history/README.md](./99-history/README.md).

---

## 6. Indeks Dokumen Lengkap (52 File)

```text
order-module/
├── README.md                                             # Halaman ini
├── CHANGELOG.md                                          # Log perubahan spesifikasi modul
├── MIGRATION-MAP.md                                      # Peta audit 40 dokumen legacy dari docs/
├── 00-overview/                                          # [Explanation] Arsitektur & glosarium
│   ├── architecture.md
│   └── glossary.md
├── 10-data-model/                                        # [Reference] Prisma ERD, Kamus Data & Redis Keys
│   ├── erd-and-data-dictionary.md
│   └── redis-keys.md
├── 20-business-flows/                                    # [Explanation] 9 Alur Bisnis & Sequence Diagrams
│   ├── cart-and-session-lifecycle.md
│   ├── multi-store-split-checkout.md
│   ├── vouchers-and-promo-security.md
│   ├── order-state-machine-and-fulfillment.md
│   ├── cancellation-and-closed-loop-refund.md
│   ├── disputes-returns-and-evidence-media.md
│   ├── shipping-calculator-and-legacy-orders.md
│   ├── financial-reporting-and-waterfall.md
│   └── platform-settings-and-cross-module-boundaries.md
├── 30-api-reference/                                     # [Reference] 12 Controllers / 65+ Endpoints & Contracts
│   ├── README.md
│   ├── cart-and-shipping.md
│   ├── orders-checkout-and-buyer.md
│   ├── vouchers-and-promos.md
│   ├── vendor-orders-and-dashboard.md
│   ├── admin-orders-reports-and-settings.md
│   ├── dispute-media.md
│   ├── error-codes.md
│   └── internal-contract-and-events.md
├── 40-security/                                          # [Reference] RBAC, Kontrol Keamanan, UU PDP & Ops
│   ├── permission-catalog.md
│   ├── security-controls.md
│   └── data-privacy-and-operations.md
├── 50-guides/                                            # [How-To] 5 Panduan Praktis Developer Junior/Mid
│   ├── local-setup-and-configuration.md
│   ├── protecting-an-order-endpoint.md
│   ├── integrating-order-contracts-and-events.md
│   ├── testing.md
│   └── common-pitfalls.md
├── 60-frontend-integration/                              # [How-To] 4 Kontrak Integrasi UI/UX B2C & B2B
│   ├── b2c-cart-and-multi-store-checkout.md
│   ├── b2c-order-history-and-dispute-ux.md
│   ├── b2c-promo-and-voucher-ux.md
│   └── b2b-order-fulfillment-and-reports-ui.md
├── 90-decisions/                                         # [ADR] 9 Architectural Decision Records (MADR 4.0)
│   ├── README.md
│   └── ADR-0001..0009
└── 99-history/                                           # [History] 6 Catatan Audit, RCA & Perbaikan Lampau
    ├── README.md
    └── 2026-*.md
```
