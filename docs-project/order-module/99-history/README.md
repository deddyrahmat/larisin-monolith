---
title: Record Histori Audit, Insiden, dan Perbaikan — Order Module
module: order-module
doc_type: history-index
status: stable
owner: "@team-order"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/order/order.module.ts
  - src/modules/order/service/parent-order.service.ts
  - src/modules/order/controller/order.controller.ts
  - src/modules/order/controller/vendor.order.controller.ts
  - src/modules/order/controller/voucher.controller.ts
  - src/modules/regions/regions.service.ts
---

# Record Histori Audit, Insiden, dan Perbaikan — Order Module

Direktori ini mengarsipkan seluruh *Root Cause Analysis (RCA)*, hasil audit, insiden produksi/QA, dan keputusan remediasi historis pada sub-sistem **Order Module & Multi-Vendor Commerce Engine** di Larisin Monolith. Seluruh dokumen di sini merupakan **arsip historis (*point-in-time archive*)** — untuk kontrak API, alur bisnis, dan panduan implementasi yang berlaku saat ini, selalu rujuk *Living Documentation* pada tabel di bawah.

---

## Indeks Catatan Histori

| Dokumen Histori | Tanggal Insiden / Inisiatif | Ruang Lingkup & Dokumen Legacy yang Dikonsolidasikan | Status | Living Documentation Terkait |
|---|---|---|:---:|---|
| [2026-monolith-migration-order-service.md](./2026-monolith-migration-order-service.md) | 2026-02 | Konsolidasi standalone `order-service` (Express, port `3003`, gRPC `50053`, Kafka) ke `larisin-monolith` (Fastify, `ORDER_CONTRACT`, `PLATFORM_SETTINGS_CONTRACT`, `EventEmitter2`, `ORDER_DATABASE_URL`) (`docs/migration-plans/plan-order.md`, `order-service/*`) | Resolved (backlog penghapusan ekspor `OrderPrismaService`) | [Arsitektur Order Module](../00-overview/architecture.md), [Kontrak & Events](../30-api-reference/internal-contract-and-events.md) |
| [2026-fix-flow-proses-order-packed.md](./2026-fix-flow-proses-order-packed.md) | 2026-09 | RCA & perbaikan tombol *"Tandai Telah Dikemas"* (`PACKED`) di Portal Vendor yang selalu kembali ke `PROCESSING` akibat enum `SubOrderStatus` hilang & *hack* normalisasi backend (`docs/order-module/fix-flow-proses-order.md`) | Resolved | [Order State Machine](../20-business-flows/order-state-machine-and-fulfillment.md), [ADR-0002](../90-decisions/ADR-0002-granular-packed-status-and-b2c-presentation-merge.md) |
| [2026-fix-filter-order-and-vouchers.md](./2026-fix-filter-order-and-vouchers.md) | 2026-10-23 | Audit & remediasi *fake client pagination* 20 item & KPI Admin, pencarian dangkal Vendor + integrasi badge `getOrderSummary`, serta paginasi `GET /api/v1/vouchers` (`docs/order-module/fix-filter-order.md`, `docs/vendor-module/fix-filter-promo-vendor.md`) | Resolved | [B2B Order Fulfillment & Reports UI](../60-frontend-integration/b2b-order-fulfillment-and-reports-ui.md), [API Vouchers & Promos](../30-api-reference/vouchers-and-promos.md) |
| [2026-b2c-optimistic-cart-sync-and-regions-fix.md](./2026-b2c-optimistic-cart-sync-and-regions-fix.md) | 2026-10 | Perbaikan race condition Add-to-Cart pasca-login (`authStore` partialize & non-blocking `fetchCart()`) serta kegagalan SSL proxy `/api/v1/regions/provinces` (4,6% error → local DB + RAM cache 1.337 RPS / 0% error) (`docs/fix-plans/fixing-auth/05-*`, `docs/BENCHMARK_DAN_AUDIT_API_PROBLEM.md`) | Resolved | [B2C Cart & Multi-Store Checkout](../60-frontend-integration/b2c-cart-and-multi-store-checkout.md), [ADR-0004](../90-decisions/ADR-0004-force-login-cart-and-zero-pollution-seeding.md) |
| [2026-order-rbac-and-cross-module-events-fix.md](./2026-order-rbac-and-cross-module-events-fix.md) | 2026-10 | Perbaikan `403` vendor order processing (`order:update` → `order:process`/`order:ship`/`order:cancel`), verifikasi otoritatif `totalAmount` via `ORDER_CONTRACT.getOrderById` di `PaymentModule`, dan penyelarasan event `suborder.completed`/`suborder.cancelled` di `ReviewModule` & `ChatModule` (`docs/rbac-redesign/*`) | Resolved (backlog `user?.shopId` pada dispute) | [Katalog Permission](../40-security/permission-catalog.md), [ADR-0007](../90-decisions/ADR-0007-decoupled-dispute-media-and-hybrid-suborder-rbac.md) |
| [2026-promo-voucher-security-hardening.md](./2026-promo-voucher-security-hardening.md) | 2026-10 | Pengamanan penebusan voucher atomik (`updateMany isUsed: false`), Category Eligibility Engine, `POST /vouchers/validate`, dan Anti-Zombie Voucher client pruning (`docs/order-module/PROMO_AND_VOUCHER_SECURITY_ARCHITECTURE_2026.md`) | Partially Resolved (backlog `OptionalJwtAuthGuard` fallback & `SELECT FOR UPDATE`) | [B2C Promo & Voucher UX](../60-frontend-integration/b2c-promo-and-voucher-ux.md), [Kontrol Keamanan](../40-security/security-controls.md) |
| [2026-transaction-rounding-and-reconciliation-hardening.md](./2026-transaction-rounding-and-reconciliation-hardening.md) | 2026-12 | Penetapan Zero-Decimal IDR (`Decimal(15,0)`), Hamilton Remainder Allocation, arah pembulatan baku (`CEIL`/`HALF_UP`/`FLOOR`), akun penampung `rounding_adjustment`, serta paritas ekspor CSV/XLSX & UI B2C/B2B | Resolved | [ADR-0008](../90-decisions/ADR-0008-zero-decimal-idr-rounding-and-remainder-allocation.md), [Financial Reporting & Waterfall](../20-business-flows/financial-reporting-and-waterfall.md) |
