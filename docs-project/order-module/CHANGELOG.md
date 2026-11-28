---
title: Changelog Order Module & Multi-Vendor Commerce Engine
module: order-module
doc_type: reference
status: stable
owner: "@team-order"
last_reviewed: 2026-11-24
source_of_truth:
  - docs-project/order-module/README.md
  - docs-project/order-module/MIGRATION-MAP.md
---

# Changelog: Order Module & Multi-Vendor Commerce Engine

Semua perubahan penting pada spesifikasi dokumentasi dan arsitektur `order-module` dicatat pada berkas ini mengacu pada [Keep a Changelog](https://keepachangelog.com/id/1.1.0/).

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
