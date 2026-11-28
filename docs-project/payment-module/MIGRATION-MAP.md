---
title: Peta Migrasi Dokumentasi Legacy Payment Module
module: payment-module
doc_type: reference
status: stable
owner: "@team-payment"
last_reviewed: 2026-11-24
source_of_truth:
  - docs-project/payment-module/README.md
  - src/modules/payment/payment.module.ts
---

# Peta Migrasi Dokumentasi Legacy (`docs/` → `docs-project/payment-module/`)

Dokumen ini merupakan tabel audit lengkap yang memetakan **35 dokumen legacy** terkait pembayaran, webhook, WebSocket, refund, dan pencairan IRIS yang tersebar di folder lama `larisin-monolith/docs/` menuju struktur baru yang rapi, *code-verified*, dan bebas kontradiksi di `larisin-monolith/docs-project/payment-module/`.

> [!NOTE]
> Folder legacy `larisin-monolith/docs/` **tidak dihapus atau dimodifikasi** dalam migrasi ini agar arsip historis tetap utuh. Mulai rilis **2026.1-LTS**, seluruh pemeliharaan dokumentasi aktif dilakukan **eksklusif** di `larisin-monolith/docs-project/payment-module/`.

---

## 1. Legenda Status Migrasi

| Status | Arti |
|---|---|
| **Consolidated & Upgraded** | Seluruh materi valid disatukan, diperbarui agar 100% sesuai kode aktual NestJS 12 Fastify + Prisma 7, dan kesalahan/mitos lama dikoreksi total. |
| **Archived to History** | Konteks migrasi, rencana perbaikan, atau insiden masa lalu dirangkum sebagai rekaman historis permanen di `99-history/`. |
| **Extracted to ADR** | Keputusan arsitektur inti diekstraksi ke format **MADR 4.0** di `90-decisions/`. |
| **Link Only (Legacy Caveat)** | Dokumen lintas-modul / onboarding yang tetap dipertahankan di lokasi aslinya; dokumen baru hanya merujuk atau memberi catatan koreksi karena berisi istilah microservice lama. |
| **Cross-Module Reference** | Materi utama dimiliki modul lain (`user-module`, `vendor-module`, `order-module`, atau platform-wide), sedangkan irisan aspek `payment-module` telah diserap ke dokumen terkait. |

---

## 2. Tabel Audit 35 Dokumen Legacy

### A. Dokumen Inti `docs/payment-module/` (8 File)

| # | Dokumen Legacy (`larisin-monolith/docs/...`) | Status | Target di `docs-project/payment-module/` | Koreksi Penting terhadap Kode Aktual |
|---|---|---|---|---|
| 1 | `payment-module/README.md` | Consolidated & Upgraded | [README.md](./README.md) | Menghapus klaim NestJS 11, Express, port `3004`, Kong, `@larisin/common`, dan memperbaiki broken links. |
| 2 | `payment-module/00-overview.md` | Consolidated & Upgraded + Extracted to ADR | [00-overview/architecture.md](./00-overview/architecture.md), [00-overview/glossary.md](./00-overview/glossary.md), [ADR-0002](./90-decisions/ADR-0002-facade-and-srp-payment-services.md), [ADR-0005](./90-decisions/ADR-0005-exclusive-payment-module-ownership-of-iris.md) | Mengoreksi "Apache EventEmitter2" (`9092`) & Redis Pub/Sub `payment_updates` menjadi `EventEmitter2` in-process dan `ORDER_CONTRACT`. |
| 3 | `payment-module/01-database-schema.md` | Consolidated & Upgraded | [10-data-model/erd-and-data-dictionary.md](./10-data-model/erd-and-data-dictionary.md), [10-data-model/redis-keys.md](./10-data-model/redis-keys.md) | Mencatat jujur `Payment.amount` & `Refund.amount` bertipe `Float`, `Refund.paymentId` tanpa FK, serta TTL Redis aktual 300s/15s. |
| 4 | `payment-module/02-business-flows.md` | Consolidated & Upgraded | [20-business-flows/snap-checkout-and-idempotent-charge.md](./20-business-flows/snap-checkout-and-idempotent-charge.md), [payin-webhook-and-active-reconciliation.md](./20-business-flows/payin-webhook-and-active-reconciliation.md), [closed-loop-refund-and-cost-allocation.md](./20-business-flows/closed-loop-refund-and-cost-allocation.md), [iris-payout-and-maker-checker.md](./20-business-flows/iris-payout-and-maker-checker.md), [realtime-websocket-payment-push.md](./20-business-flows/realtime-websocket-payment-push.md) | Meluruskan ketiadaan tabel *Buyer Refund Wallet*, silent fallback direct refund, serta mekanisme 2-Phase `FOR UPDATE` lock. |
| 5 | `payment-module/03-api-reference.md` | Consolidated & Upgraded | [30-api-reference/README.md](./30-api-reference/README.md), [payments-and-charge.md](./30-api-reference/payments-and-charge.md), [webhooks-midtrans-and-iris.md](./30-api-reference/webhooks-midtrans-and-iris.md), [admin-payments-and-refunds.md](./30-api-reference/admin-payments-and-refunds.md), [websocket-gateway.md](./30-api-reference/websocket-gateway.md), [error-codes.md](./30-api-reference/error-codes.md), [internal-contract-and-events.md](./30-api-reference/internal-contract-and-events.md) | Memperbaiki path IRIS `/api/v1/payments/webhook/iris`, rumus Raw-Body SHA-512, izin `payment:refund` pada `/reconcile`, dan amplop respons standar. |
| 6 | `payment-module/04-implementation-guide.md` | Consolidated & Upgraded | [40-security/security-controls.md](./40-security/security-controls.md), [50-guides/local-setup-and-configuration.md](./50-guides/local-setup-and-configuration.md), [50-guides/protecting-a-payment-endpoint.md](./50-guides/protecting-a-payment-endpoint.md), [50-guides/common-pitfalls.md](./50-guides/common-pitfalls.md), [60-frontend-integration/b2c-midtrans-snap-and-websocket-ux.md](./60-frontend-integration/b2c-midtrans-snap-and-websocket-ux.md), [b2c-reconcile-and-refund-drawer-ux.md](./60-frontend-integration/b2c-reconcile-and-refund-drawer-ux.md) | Memisahkan panduan backend, keamanan, dan frontend B2C; menambahkan status 0 unit test aktual dan 2 contoh test `tsx --test`. |
| 7 | `payment-module/05-local-testing-with-ngrok.md` | Consolidated & Upgraded | [50-guides/local-webhook-testing-with-ngrok.md](./50-guides/local-webhook-testing-with-ngrok.md) | Memperbarui port `3004` → `8010` Fastify, menghapus path lokal usang `gadgeton/modul-larisin` & `kong-setup.ps1`, menambah skrip signature IRIS. |
| 8 | `payment-module/fix-filter-payment.md` | Consolidated & Archived to History | [20-business-flows/admin-inquiry-and-manual-reconciliation.md](./20-business-flows/admin-inquiry-and-manual-reconciliation.md), [60-frontend-integration/admin-payments-and-refunds-drawers-ui.md](./60-frontend-integration/admin-payments-and-refunds-drawers-ui.md), [99-history/2026-admin-payments-and-refunds-drawers.md](./99-history/2026-admin-payments-and-refunds-drawers.md) | Menambahkan catatan jujur bahwa `summary` admin masih agregat global dan `status` filter belum memiliki `@IsIn`. |

### B. Rencana Migrasi Payment Service `docs/migration-plans/` (5 File)

| # | Dokumen Legacy (`larisin-monolith/docs/...`) | Status | Target di `docs-project/payment-module/` | Koreksi Penting terhadap Kode Aktual |
|---|---|---|---|---|
| 9 | `migration-plans/plan-payment.md` | Archived to History | [99-history/2026-monolith-migration-payment-service.md](./99-history/2026-monolith-migration-payment-service.md) | Menandai migrasi ke monolith sebagai selesai dengan arsitektur Facade + SRP. |
| 10 | `migration-plans/payment-service/01-overview.md` | Archived to History | [99-history/2026-monolith-migration-payment-service.md](./99-history/2026-monolith-migration-payment-service.md) | Mendokumentasikan pemindahan schema ke `src/prisma/payment/schema.prisma` (`larisin_payments`). |
| 11 | `migration-plans/payment-service/02-midtrans-and-gateway.md` | Archived to History + Extracted to ADR | [99-history/2026-monolith-migration-payment-service.md](./99-history/2026-monolith-migration-payment-service.md), [ADR-0006](./90-decisions/ADR-0006-eventemitter2-websocket-isolation-from-chat.md) | Memverifikasi penghapusan Redis Pub/Sub `payment_updates` dan penggunaan `SocketAuthService`. |
| 12 | `migration-plans/payment-service/03-payment-service-and-events.md` | Archived to History | [99-history/2026-monolith-migration-payment-service.md](./99-history/2026-monolith-migration-payment-service.md), [30-api-reference/internal-contract-and-events.md](./30-api-reference/internal-contract-and-events.md) | Mengonfirmasi daftar aktual 9 emitted & 7 listened events serta `PAYMENT_CONTRACT`. |
| 13 | `migration-plans/payment-service/04-module-wiring.md` | Archived to History | [99-history/2026-monolith-migration-payment-service.md](./99-history/2026-monolith-migration-payment-service.md), [00-overview/architecture.md](./00-overview/architecture.md) | Memverifikasi `forwardRef(() => OrderModule)` dan ekspor `[PAYMENT_CONTRACT, PaymentService]`. |

### C. Onboarding Webhooks, WebSocket & Security `docs/onboarding/` (4 File)

| # | Dokumen Legacy (`larisin-monolith/docs/...`) | Status | Target di `docs-project/payment-module/` | Koreksi Penting terhadap Kode Aktual |
|---|---|---|---|---|
| 14 | `onboarding/09-webhooks-and-websockets/01-payment-webhook-architecture.md` | Link Only (Legacy Caveat) | [20-business-flows/payin-webhook-and-active-reconciliation.md](./20-business-flows/payin-webhook-and-active-reconciliation.md) | Materi onboarding lama masih merujuk gaya microservice; rujuk dokumen baru untuk flow monolith. |
| 15 | `onboarding/09-webhooks-and-websockets/02-webhook-security-and-idempotency.md` | Link Only (Legacy Caveat) | [40-security/security-controls.md](./40-security/security-controls.md), [10-data-model/redis-keys.md](./10-data-model/redis-keys.md) | Koreksi TTL idempotency (300s/15s) dan algoritma raw-body SHA-512 IRIS. |
| 16 | `onboarding/09-webhooks-and-websockets/03-websocket-realtime-status.md` | Link Only (Legacy Caveat) | [20-business-flows/realtime-websocket-payment-push.md](./20-business-flows/realtime-websocket-payment-push.md), [30-api-reference/websocket-gateway.md](./30-api-reference/websocket-gateway.md) | Koreksi ketiadaan Redis Pub/Sub dan penambahan `WsAck` + guard koeksistensi `ChatGateway`. |
| 17 | `onboarding/10-security-and-zero-trust/03-hybrid-rbac.md` | Cross-Module Reference | [40-security/permission-catalog.md](./40-security/permission-catalog.md) | Menyinkronkan izin aktual `payment:read` & `payment:refund` serta catatan `payment:manage` yang tidak ter-seed. |

### D. Insiden WebSocket, RBAC Redesign & Dokumen Platform Lintas Modul (18 File)

| # | Dokumen Legacy (`larisin-monolith/docs/...`) | Status | Target di `docs-project/payment-module/` | Koreksi Penting terhadap Kode Aktual |
|---|---|---|---|---|
| 18 | `fix-plans/chat-fix/file.md` | Archived to History + Extracted to ADR | [99-history/2026-payment-gateway-chat-socket-disconnect-rca.md](./99-history/2026-payment-gateway-chat-socket-disconnect-rca.md), [ADR-0006](./90-decisions/ADR-0006-eventemitter2-websocket-isolation-from-chat.md) | Mendokumentasikan guard `if (!socket.handshake.query?.orderId) return;` di `PaymentGateway.handleConnection`. |
| 19 | `chat-fixes/01-troubleshooting-resolution-2026.md` | Cross-Module Reference | [99-history/2026-payment-gateway-chat-socket-disconnect-rca.md](./99-history/2026-payment-gateway-chat-socket-disconnect-rca.md) | Referensi silang dampak koeksistensi shared `/socket.io/` antara `PaymentGateway` dan `ChatGateway`. |
| 20 | `chat-fixes/02-chat-delivery-and-optimistic-ui-fix-2026.md` | Cross-Module Reference | [20-business-flows/realtime-websocket-payment-push.md](./20-business-flows/realtime-websocket-payment-push.md) | Referensi silang kestabilan koneksi Socket.IO pada namespace default `/`. |
| 21 | `chat-fixes/03-chat-unread-badge-realtime-sync-2026.md` | Cross-Module Reference | [20-business-flows/realtime-websocket-payment-push.md](./20-business-flows/realtime-websocket-payment-push.md) | Referensi silang isolasi room `user:{userId}` vs room chat. |
| 22 | `rbac-redesign/00-INDEX.md` | Cross-Module Reference | [40-security/permission-catalog.md](./40-security/permission-catalog.md) | Peta induk perancangan ulang RBAC lintas monolith. |
| 23 | `rbac-redesign/01-audit-temuan.md` | Archived to History | [99-history/2026-payment-rbac-audit-and-hardening.md](./99-history/2026-payment-rbac-audit-and-hardening.md) | Menyerap temuan audit endpoint payment & pencabutan `order:read_own`. |
| 24 | `rbac-redesign/02-permission-taxonomy.md` | Cross-Module Reference | [40-security/permission-catalog.md](./40-security/permission-catalog.md) | Verifikasi taksonomi `payment:read` dan `payment:refund`. |
| 25 | `rbac-redesign/03-impact-analysis.md` | Archived to History | [99-history/2026-payment-rbac-audit-and-hardening.md](./99-history/2026-payment-rbac-audit-and-hardening.md) | Mencatat celah residu `payment:manage` & penggunaan `payment:refund` di `/reconcile`. |
| 26 | `rbac-redesign/04-implementation-plan.md` | Cross-Module Reference | [40-security/permission-catalog.md](./40-security/permission-catalog.md) | Referensi silang implementasi `@RequirePermissions` di `AdminPaymentController`. |
| 27 | `rbac-redesign/05-migration-script-design.md` | Cross-Module Reference | [40-security/permission-catalog.md](./40-security/permission-catalog.md) | Referensi silang seeding izin RBAC pada `user-module`. |
| 28 | `rbac-redesign/06-guard-architecture.md` | Cross-Module Reference | [50-guides/protecting-a-payment-endpoint.md](./50-guides/protecting-a-payment-endpoint.md) | Pola `JwtAuthGuard` + `PermissionsGuard` + buyer ownership check. |
| 29 | `PERMISSION_REFERENCE.md` | Cross-Module Reference | [40-security/permission-catalog.md](./40-security/permission-catalog.md), [99-history/2026-payment-rbac-audit-and-hardening.md](./99-history/2026-payment-rbac-audit-and-hardening.md) | Memverifikasi definisi izin payment terhadap seed aktual. |
| 30 | `SECURITY_RATE_LIMITING_2026.md` | Cross-Module Reference | [30-api-reference/README.md](./30-api-reference/README.md), [40-security/security-controls.md](./40-security/security-controls.md) | Verifikasi tier `transactional_write` (30/m), `public_read` (240/m), dan `@SkipRateLimit()` di 4 route webhook. |
| 31 | `DATABASE_POOL_DAN_OPTIMASI_PERFORMA.md` | Cross-Module Reference | [10-data-model/erd-and-data-dictionary.md](./10-data-model/erd-and-data-dictionary.md), [40-security/data-privacy-and-operations.md](./40-security/data-privacy-and-operations.md) | Verifikasi `DB_POOL_MAX_PAYMENT=3` dan `DB_SLOW_QUERY_THRESHOLD_MS=150`. |
| 32 | `SEEDING_AND_MASTER_DATA_GUIDE.md` | Cross-Module Reference + Extracted to ADR | [50-guides/local-setup-and-configuration.md](./50-guides/local-setup-and-configuration.md), [ADR-0007](./90-decisions/ADR-0007-zero-pollution-seeding-for-payments.md) | Memverifikasi kebijakan *Zero-Pollution Seeding* pada `larisin_payments`. |
| 33 | `vendor-module/04-implementation-guide.md` | Cross-Module Reference + Archived to History | [20-business-flows/iris-payout-and-maker-checker.md](./20-business-flows/iris-payout-and-maker-checker.md), [99-history/2026-iris-fail-closed-and-rawbody-hardening.md](./99-history/2026-iris-fail-closed-and-rawbody-hardening.md) | Menegaskan batas `VendorModule` (`payout.initiate`) vs eksklusivitas IRIS di `PaymentModule`. |
| 34 | `order-module/02-business-flows.md` | Cross-Module Reference | [20-business-flows/closed-loop-refund-and-cost-allocation.md](./20-business-flows/closed-loop-refund-and-cost-allocation.md), [30-api-reference/internal-contract-and-events.md](./30-api-reference/internal-contract-and-events.md) | Sinkronisasi event `suborder.cancelled_refund_required` dan `PAYMENT_CONTRACT.getPaymentsRefundSummaryByOrderIds`. |
| 35 | `user-module/fix-filter-permissions.md` | Cross-Module Reference | [40-security/permission-catalog.md](./40-security/permission-catalog.md) | Memastikan pemisahan izin B2B/Admin terhadap `AdminPaymentController`. |
