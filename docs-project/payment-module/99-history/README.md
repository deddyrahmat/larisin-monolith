---
title: Record Histori Audit, Insiden, dan Perbaikan — Payment Module
module: payment-module
doc_type: history-index
status: stable
owner: "@team-payment"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/payment/payment.module.ts
  - src/modules/payment/controller/payment.controller.ts
  - src/modules/payment/controller/admin.payment.controller.ts
  - src/modules/payment/controller/payment.gateway.ts
  - src/modules/payment/service/payment.service.ts
  - src/modules/payment/service/midtrans.service.ts
  - src/core/guards/permissions.guard.ts
  - src/main.ts
---

# Record Histori Audit, Insiden, dan Perbaikan — Payment Module

Direktori ini mengarsipkan catatan *Root Cause Analysis (RCA)*, temuan audit keamanan, migrasi arsitektur, dan resolusi historis pada sub-sistem **Payment Module** di **Larisin Monolith**. Seluruh berkas di sini bersifat **arsip historis (*point-in-time record*)** — untuk kontrak API, alur bisnis, dan panduan integrasi yang berlaku saat ini, selalu rujuk tautan *Living Documentation* pada indeks di bawah.

---

## Indeks Catatan Histori

| Dokumen Histori | Tanggal Inisiatif / Insiden | Ruang Lingkup & Sumber Legacy yang Dikonsolidasikan | Status | Living Documentation Terkait |
|---|---|---|:---:|---|
| [2026-monolith-migration-payment-service.md](./2026-monolith-migration-payment-service.md) | 2026-02 | Migrasi standalone `payment-service` (port `3004`, Express, Kong, Kafka, Redis Pub/Sub) ke `larisin-monolith` + remediasi temuan audit kritis *amount tampering* `dto.amount` via `ORDER_CONTRACT` (`docs/migration-plans/payment-service/*`, `plan-payment.md`) | Resolved | [Arsitektur Payment](../00-overview/architecture.md), [ADR-0001](../90-decisions/ADR-0001-authoritative-amount-via-order-contract.md) |
| [2026-admin-payments-and-refunds-drawers.md](./2026-admin-payments-and-refunds-drawers.md) | 2026-10 | Perbaikan rute mati `/payments` & `/payments/refunds` di `remote-admin`, penambahan `AdminPaymentController`, serta 640 px `ReconcileDrawer` & `RefundDrawer` (`docs/payment-module/fix-filter-payment.md`) | Resolved | [Admin Payments & Refunds UI](../60-frontend-integration/admin-payments-and-refunds-drawers-ui.md), [API Admin Payments](../30-api-reference/admin-payments-and-refunds.md) |
| [2026-payment-gateway-chat-socket-disconnect-rca.md](./2026-payment-gateway-chat-socket-disconnect-rca.md) | 2026-10 | RCA & perbaikan insiden `PaymentGateway` memutus paksa socket `ChatGateway` pada shared namespace `/` akibat perbedaan token `RS256` (`access_token`) vs `HS256` (`lrs_b2c_at`/`lrs_b2b_at`) (`docs/fix-plans/chat-fix/file.md`) | Resolved (catatan backlog CORS wildcard & double emit) | [WebSocket Gateway API](../30-api-reference/websocket-gateway.md), [ADR-0006](../90-decisions/ADR-0006-eventemitter2-websocket-isolation-from-chat.md) |
| [2026-payment-rbac-audit-and-hardening.md](./2026-payment-rbac-audit-and-hardening.md) | 2026-09-30 & 2026-11 | Penghapusan permission tak ter-seed `order:read_own` dari rute pembeli, aktivasi `PermissionsGuard`, pemasangan `payment:read`/`payment:refund` pada rute Admin, serta catatan backlog `payment:manage` & `/reconcile` (`docs/rbac-redesign/01-audit-temuan.md`) | Resolved (sebagian backlog permission) | [Katalog Permission](../40-security/permission-catalog.md), [Kontrol Keamanan](../40-security/security-controls.md) |
| [2026-iris-fail-closed-and-rawbody-hardening.md](./2026-iris-fail-closed-and-rawbody-hardening.md) | 2026-11 | Sentralisasi webhook Midtrans IRIS ke `PaymentModule`, aktivasi Fastify `rawBody: true`, verifikasi raw-body SHA-512 `iris-signature`, mode `MIDTRANS_IRIS_MODE` *fail-closed*, dan isolasi kunci Snap/IRIS (`docs/payment-module/04-implementation-guide.md`) | Resolved | [Webhooks Midtrans & IRIS](../30-api-reference/webhooks-midtrans-and-iris.md), [ADR-0003](../90-decisions/ADR-0003-fail-closed-iris-mode-and-maker-checker.md), [ADR-0005](../90-decisions/ADR-0005-exclusive-payment-module-ownership-of-iris.md) |
