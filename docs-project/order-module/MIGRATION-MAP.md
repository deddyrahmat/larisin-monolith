---
title: Peta Migrasi & Verifikasi Dokumen Order Module
module: order-module
doc_type: reference
status: stable
owner: "@team-order"
last_reviewed: 2026-11-24
source_of_truth:
  - docs-project/order-module/README.md
  - src/modules/order/order.module.ts
  - src/prisma/order/schema.prisma
  - scripts/seed/seed-order.ts
---

# Peta Migrasi & Verifikasi Dokumen: `order-module`

> **Tujuan**: Memetakan seluruh **40 dokumen legacy** di `larisin-monolith/docs/` yang berkaitan dengan **Order Module** ke struktur terstandarisasi `docs-project/order-module/`.
> Setiap entri telah diverifikasi terhadap 29 file kode aktual di `src/modules/order/`, menghapus sisa era microservice (port `3003`, gRPC `50053`, Express, Kafka), memulihkan bagian yang terpotong, dan menyelesaikan 16 kontradiksi antar dokumen lama.

---

## Matriks Status Pemindahan & Verifikasi Dokumen

| # | Dokumen Legacy (`docs/`) | Dokumen Target (`docs-project/order-module/`) | Status | Keterangan & Hasil Verifikasi Kode |
|---|---|---|:---:|---|
| 1 | `order-module/README.md` | `README.md` | ✅ Verified | Hapus port `3003`, gRPC, Express, & 5 broken links; selaraskan ke NestJS 12 Fastify + Prisma 7 |
| 2 | `order-module/00-overview.md` | `00-overview/architecture.md`<br>`00-overview/glossary.md` | ✅ Verified | Tambah C4 Component, request pipeline, batas modul, & 26 istilah glosarium |
| 3 | `order-module/01-database-schema.md` | `10-data-model/erd-and-data-dictionary.md`<br>`10-data-model/redis-keys.md` | ✅ Verified | Luruskan 12 tabel (9 aktif + 3 legacy), 8 enums aktual (`PENDING_SELLER_REVIEW`, tanpa `CANCEL_REQUESTED`), & `platform:settings:global` |
| 4 | `order-module/02-business-flows.md` | `20-business-flows/*` (9 file modular) | ✅ Verified | Pulihkan Seksi 1–4 yang terpotong, hilangkan duplikasi `## 7`, & tambah edge cases + concurrency |
| 5 | `order-module/03-api-reference.md` | `30-api-reference/*` (9 file modular) | ✅ Verified | Hilangkan duplikasi export, seragamkan amplop `ResponseInterceptor`, & verifikasi 12 controllers / 65+ endpoints |
| 6 | `order-module/04-implementation-guide.md` | `50-guides/*` (5 file) | ✅ Verified | Hapus struktur microservice & `@EventPattern`; ganti dengan panduan `node:test`, contract DI, & 11 pitfalls |
| 7 | `order-module/MULTI_STORE_CHECKOUT_STANDARD_2026.md` | `20-business-flows/multi-store-split-checkout.md`<br>`60-frontend-integration/b2c-cart-and-multi-store-checkout.md`<br>`90-decisions/ADR-0001-*.md` | ✅ Verified | Catat realita aktual: tanpa `Idempotency-Key` & tanpa sync stock check di `createParentOrder`, ongkir pakai `InternalShippingService` |
| 8 | `order-module/PROMO_AND_VOUCHER_SECURITY_ARCHITECTURE_2026.md` | `20-business-flows/vouchers-and-promo-security.md`<br>`30-api-reference/vouchers-and-promos.md`<br>`60-frontend-integration/b2c-promo-and-voucher-ux.md`<br>`99-history/2026-promo-voucher-security-hardening.md` | ✅ Verified | Verifikasi `updateMany isUsed: false` & `POST /vouchers/validate` + catat backlog `SELECT FOR UPDATE` & fallback `userId` |
| 9 | `order-module/FINANCIAL_TRANSPARENCY_AND_SUBSIDY_ARCHITECTURE_2026.md` | `20-business-flows/financial-reporting-and-waterfall.md`<br>`90-decisions/ADR-0003-*.md` | ✅ Verified | Luruskan komisi default `2.0%`, 100% platform voucher subsidy, `sub_orders` GMV SSOT, & 5-Step Waterfall |
| 10 | `order-module/B2C_ORDER_HISTORY_INFINITE_SCROLL_2026.md` | `30-api-reference/orders-checkout-and-buyer.md`<br>`60-frontend-integration/b2c-order-history-and-dispute-ux.md`<br>`90-decisions/ADR-0005-*.md` | ✅ Verified | `UserOrdersQueryDto`, Hybrid Infinite Scroll, `emitAsync('suborder.completed')`, & 4-Tier Zero-Polling Sync |
| 11 | `order-module/fix-filter-order.md` | `99-history/2026-fix-filter-order-and-vouchers.md`<br>`60-frontend-integration/b2b-order-fulfillment-and-reports-ui.md` | ✅ Verified | Arsip RCA paginasi palsu 20 item Admin & badge `needsAction` Vendor |
| 12 | `order-module/fix-flow-proses-order.md` | `99-history/2026-fix-flow-proses-order-packed.md`<br>`90-decisions/ADR-0002-*.md` | ✅ Verified | Arsip RCA bug `PACKED` → `PROCESSING` & aturan pemisahan DB vs B2C UI |
| 13 | `migration-plans/plan-order.md` & `order-service/01..05*.md` (6 file) | `99-history/2026-monolith-migration-order-service.md`<br>`30-api-reference/internal-contract-and-events.md` | ✅ Verified | Konsolidasi migrasi `order-service` → monolith (`ORDER_CONTRACT`, `PLATFORM_SETTINGS_CONTRACT`) |
| 14 | `migration-plans/plan-payment.md`, `plan-review.md`, `plan-chat.md` (3 file) | `99-history/2026-order-rbac-and-cross-module-events-fix.md`<br>`30-api-reference/internal-contract-and-events.md` | ✅ Verified | Verifikasi caller aktual `ORDER_CONTRACT` (`PaymentService`, `ReviewService`) & event `suborder.completed`/`cancelled` |
| 15 | `SEEDING_AND_MASTER_DATA_GUIDE.md` (bagian Order) | `50-guides/local-setup-and-configuration.md`<br>`90-decisions/ADR-0004-*.md` | ✅ Verified | `scripts/seed/seed-order.ts` (`PlatformSettings`, 4 voucher resmi, Zero-Pollution Principle) |
| 16 | `DATABASE_POOL_DAN_OPTIMASI_PERFORMA.md` (bagian Order) | `10-data-model/erd-and-data-dictionary.md`<br>`40-security/data-privacy-and-operations.md` | ✅ Verified | `ORDER_DATABASE_URL`, `DB_POOL_MAX_ORDER=3`, `DB_SLOW_QUERY_THRESHOLD_MS=150` |
| 17 | `SECURITY_RATE_LIMITING_2026.md` (bagian Order) | `40-security/security-controls.md`<br>`30-api-reference/README.md` | ✅ Verified | `transactional_write` (30/m pada `/vouchers`, `/orders`, `/checkout`), `mutation` (90/m), `public_read` (240/m) |
| 18 | `PERMISSION_REFERENCE.md` & `rbac-redesign/02, 04, 06` (bagian Order) | `40-security/permission-catalog.md`<br>`90-decisions/ADR-0007-*.md`<br>`99-history/2026-order-rbac-and-cross-module-events-fix.md` | ✅ Verified | Izin aktual + Hybrid Guard `VendorSubOrderController` + Strict Portal Segregation |
| 19 | `BENCHMARK_DAN_AUDIT_API_PROBLEM.md` & `fix-plans/fixing-auth/05-b2c-optimistic-auth-and-cart-sync.md` | `99-history/2026-b2c-optimistic-cart-sync-and-regions-fix.md`<br>`60-frontend-integration/b2c-cart-and-multi-store-checkout.md` | ✅ Verified | Sinkronisasi cart non-blocking pasca-login & dampak perbaikan `/regions/provinces` ke checkout |
| 20 | `MIGRASI_MEDIA_UPLOAD_FRONTEND.md` (§7 Dispute Media) | `30-api-reference/dispute-media.md`<br>`20-business-flows/disputes-returns-and-evidence-media.md` | ✅ Verified | Foto 10MB WebP & 3-phase multipart video 50MB via `DisputeMediaController` (`ORDER_FILE_GATEWAY_TOKEN`) |
| 21 | `vendor-module/fix-filter-promo-vendor.md` (bagian `GET /vouchers`) | `30-api-reference/vouchers-and-promos.md`<br>`99-history/2026-fix-filter-order-and-vouchers.md` | ✅ Verified | `VoucherQueryDto` paginasi/pencarian/sortir pada `VoucherController` |
| 22 | `payment-module/01..03`, `fix-filter-payment.md` (bagian Checkout/Refund) | `20-business-flows/cancellation-and-closed-loop-refund.md`<br>`30-api-reference/internal-contract-and-events.md` | 🔗 Cross-Ref Only | Eksekusi Midtrans Snap/Webhook/Refund milik `payment-module`; hanya integrasi event & kontrak dicatat di sini |
| 23 | `review-module/02, 04`, `vendor-module/02`, `product-catalog-module/02`, `notification-module/02, 05, 06`, `chat-module/06`, `chat-400-bug` | `30-api-reference/internal-contract-and-events.md`<br>`20-business-flows/platform-settings-and-cross-module-boundaries.md` | 🔗 Cross-Ref Only | Dipetakan pada tabel listener event & kontrak sinkron tanpa duplikasi spesifikasi modul tetangga |
| 24 | `affiliate-program-2026/02, 04, 08` (kolom `affiliatorId` & `affiliateCommissionAmount`) | *Belum ada di `src/prisma/order/schema.prisma`* | ⚪ Planned / Future Scope | Dicatat sebagai roadmap masa depan agar dokumentasi hidup 100% akurat terhadap kode saat ini |

---

## Status Legenda

- ✅ **Verified**: Telah dimigrasikan, diverifikasi 100% terhadap kode sumber aktual (`src/modules/order/` & `scripts/seed/seed-order.ts`), dan lolos validasi otomatis.
- 🔗 **Cross-Ref Only**: Domain utama milik modul lain; `order-module` hanya mendokumentasikan kontrak dan event integrasinya.
- ⚪ **Planned / Future Scope**: Rancangan masa depan yang belum ada di `src/modules/order/` saat ini.
