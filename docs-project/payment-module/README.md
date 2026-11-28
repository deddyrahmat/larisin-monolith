---
title: Payment Module, Midtrans Snap Pay-In & IRIS Payout Engine
module: payment-module
doc_type: explanation
status: stable
owner: "@team-payment"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/payment/payment.module.ts
  - src/modules/payment/contract/payment.contract.ts
  - src/modules/payment/contract/payment-contract.impl.ts
  - src/modules/payment/repository/payment-prisma.service.ts
  - src/prisma/payment/schema.prisma
  - .env.example
---

# Payment Module, Midtrans Snap Pay-In & IRIS Payout Engine

> **Versi Dokumen**: 2026.1-LTS | **Standar Industri**: E-Commerce Enterprise & Fintech 2026 (Clean Architecture, Defense-in-Depth & Separation of Concerns)
> **Subsystem**: `src/modules/payment/` (15 file kode sumber, 2 controller classes, 17 REST endpoints, 1 WebSocket Gateway)
> **Base Rute**: `/api/v1/payments` & `/api/v1/admin/payments` | **WebSocket Path**: `/socket.io/` (namespace default `/`)
> **Port Server**: `PORT=8010` (`.env.example`, fallback `8000` di `src/main.ts`)
> **Database**: PostgreSQL Dedicated DB `larisin_payments` (`PAYMENT_DATABASE_URL`, Prisma Schema `src/prisma/payment/schema.prisma`)

---

## 1. Ringkasan Eksekutif

**Payment Module** adalah mesin gerbang pembayaran (*Pay-In*), pengembalian dana (*Closed-Loop Refund*), dan pencairan dana penjual (*Midtrans IRIS Disbursement*) pada platform **Larisin Monolith**. Modul ini menjadi satu-satunya penjaga integrasi eksternal ke **Midtrans Snap/Core API** dan **Midtrans IRIS**, memastikan tidak ada modul bisnis lain yang menyimpan kredensial gateway atau memanggil HTTP API Midtrans secara langsung.

Mengikuti prinsip **Clean Architecture** dan **Separation of Concerns (SoC)**, seluruh alur finansial kritikal dipecah dari Facade `PaymentService` ke layanan domain berfokus tunggal (*Single Responsibility Principle*): `MidtransService` (integrasi Snap/Core/IRIS & kriptografi SHA-512), `PaymentReconciliationService` (webhook Pay-In, *FDS Guard*, dan rekonsiliasi atomik), `PaymentRefundService` (penguncian 2-fase `FOR UPDATE` & *Closed-Loop Refund*), serta `PaymentAdminService` (dasbor operasional, *live gateway inquiry*, dan ringkasan refund lintas modul).

Modul ini **tidak** menghitung subtotal/ongkir/voucher pesanan (`OrderModule`) dan **tidak** mengelola saldo dompet penjual atau kalkulasi biaya pencairan Rp 5.000 (`VendorModule`). Semua komunikasi lintas batas dilakukan secara eksplisit melalui **`PAYMENT_CONTRACT`**, **`ORDER_CONTRACT`**, dan **`EventEmitter2`**.

---

## 2. Cakupan Sub-Domain (Bounded Context)

```mermaid
flowchart TD
    subgraph PaymentModule ["Payment Module (Financial Gateway Bounded Context)"]
        CHECKOUT["Snap Checkout & Idempotent Charge<br/>(PaymentService + Redis Lock/Cache)"]
        RECON["Pay-In Webhook & Reconciliation<br/>(SHA-512, FDS Guard, Atomic updateMany)"]
        REFUND["Closed-Loop Refund Engine<br/>(2-Phase FOR UPDATE + Direct Core API)"]
        IRIS["Midtrans IRIS Payout Bridge<br/>(Fail-Closed Mode + Maker-Checker + Raw-Body SHA-512)"]
        ADMIN["Admin Inquiry & Manual Reconcile<br/>(Live Gateway Probe + Audited Override)"]
        WS["Realtime WebSocket Push<br/>(PaymentGateway + EventEmitter2)"]
    end

    CLIENT["Storefront B2C / Portal B2B / Admin Panel"] -->|"HTTPS /api/v1/payments*"| PaymentModule
    CLIENT <-->|"Socket.IO /socket.io/"| WS
    PaymentModule -->|"ORDER_CONTRACT.getOrderById"| ORDER["Order Module"]
    ORDER -->|"PAYMENT_CONTRACT & Event: suborder.cancelled_refund_required"| PaymentModule
    PaymentModule -->|"Events: payment.success/failed/expired/refund_processed"| DOWN["Order / Notification Modules"]
    VENDOR["Vendor Module"] -->|"Event: payout.initiate"| IRIS
    IRIS -->|"Events: payout.queued/completed/failed"| VENDOR
    PaymentModule -->|"Prisma 7 (@prisma/adapter-pg)"| PG[("PostgreSQL 16<br/>DB: larisin_payments")]
    CHECKOUT -->|"ioredis (idemp:payment:*)"| REDIS[("Redis DB 0")]
    PaymentModule <-->|"HTTPS Snap / Core API / IRIS"| MIDTRANS["Midtrans Platform<br/>(Snap + Core API + IRIS)"]
```

| Sub-Domain | Controller / Komponen Utama | Tanggung Jawab Inti |
|---|---|---|
| **Snap Checkout & Charge** | `PaymentController`, `PaymentService` | Membuat transaksi Midtrans Snap dengan *Authoritative Amount* dari `ORDER_CONTRACT`, deduplikasi klik ganda via Redis 15s lock + 300s cache + `inFlightCharges` |
| **Pay-In Webhook & Active Reconcile** | `PaymentController`, `PaymentReconciliationService`, `MidtransService` | Verifikasi SHA-512 `timingSafeEqual`, validasi `gross_amount` via `Decimal.js`, matriks FDS `capture`, update status atomik `updateMany`, serta sinkronisasi proaktif `GET /payments/:orderId/status` |
| **Closed-Loop Refund** | `PaymentController`, `AdminPaymentController`, `PaymentRefundService` | Penguncian 2-fase `SELECT ... FOR UPDATE`, pembatasan plafon refund sisa, Direct Midtrans API (`credit_card`, `gopay`, `qris`, `shopeepay`) vs ledger fallback (VA/bank transfer), serta refund otomatis pembatalan sub-order. **Caveat aktual**: jika panggilan Midtrans Direct Refund gagal, `Refund.status` tetap berubah menjadi `'PROCESSED'` dengan `directRefundSucceeded: false` di `PaymentLog.rawData` (0 retry cron), dan belum ada tabel *Buyer Refund Wallet* di Prisma untuk refund VA/bank transfer (detail di [Closed-Loop Refund & Alokasi Biaya](./20-business-flows/closed-loop-refund-and-cost-allocation.md)) |
| **IRIS Payout & Maker-Checker** | `PaymentService`, `MidtransService`, `PaymentController` | Menerima event `payout.initiate` dari `VendorModule`, memvalidasi `MIDTRANS_IRIS_MODE` fail-closed & kredensial terisolasi, memanggil IRIS `createPayout`, serta menangani raw-body SHA-512 webhook IRIS |
| **Admin Operations & Inquiry** | `AdminPaymentController`, `PaymentAdminService`, `PaymentReconciliationService` | Daftar pembayaran & refund, agregat KPI global, *live inquiry* ke Midtrans untuk deteksi divergensi, serta rekonsiliasi manual Zero-Trust beraudit |
| **Realtime WebSocket Push** | `PaymentGateway` | Menyiarkan pembaruan status pembayaran dan pesanan ke room `order:{orderId}` dan `user:{userId}` via `EventEmitter2` tanpa mengganggu koneksi `ChatGateway` pada namespace `/` |

---

## 3. Spesifikasi Teknis Aktual (Code-Verified)

```yaml
Subsystem: Payment Module (Pay-In, Closed-Loop Refund & IRIS Payout)
Framework: NestJS 12 (Fastify Adapter, rawBody: true) + TypeScript 6
Package Manager: pnpm
Test Runner: Node.js Native Test Runner (npx.cmd tsx --test / npx tsx --test)
Port HTTP: PORT=8010 (.env.example) | Fallback 8000 (src/main.ts)
Global Prefix: /api/v1
WebSocket: Socket.IO shared namespace "/" di path /socket.io/ (polling & websocket)
Database: PostgreSQL 16 (Dedicated DB: larisin_payments, Schema: public)
Database Env & Pool: PAYMENT_DATABASE_URL (DB_POOL_MAX_PAYMENT=3, DB_SLOW_QUERY_THRESHOLD_MS=150)
ORM: Prisma Client v7 (@prisma/adapter-pg, output: @prisma/client-payment)
Relational Models: 3 Tables (Payment, PaymentLog, Refund), 2 Enums (PaymentStatus, RefundStatus)
Seeding Strategy: Zero-Pollution (tidak ada script seed yang menyisipkan data ke larisin_payments)
In-Memory Store: Redis DB 0 (idemp:payment:res:* TTL 300s, idemp:payment:lock:* TTL 15s, shared ratelimit:api:*)
Scheduled Jobs (@Cron): 0 (sinkronisasi bergantung pada Webhook + Active Reconcile + Admin Inquire)
Cryptography & Gateway Controls (Code-Verified):
  - Pay-In Webhook: SHA512(order_id + status_code + gross_amount + MIDTRANS_SERVER_KEY) via timingSafeEqual
  - IRIS Webhook: SHA512(rawBodyString + webhookSecret) via timingSafeEqual (header: iris-signature -> signature-key -> x-iris-signature)
  - Amount Integrity: Authoritative totalAmount dari ORDER_CONTRACT.getOrderById + Decimal diff < 0.01
  - IRIS Mode Guard: MIDTRANS_IRIS_MODE (simulation | sandbox | production), fail-closed jika simulation di production
  - IRIS Key Guard: Menolak key berawalan SB-Mid- atau Mid-server- (mencegah salah tempel Server Key Snap)
Inter-Module Communication:
  - Exported Sync: PAYMENT_CONTRACT (2 methods), PaymentService
  - Consumed Sync: ORDER_CONTRACT (getOrderById)
  - Async Events: 9 Emitted Events (1 orphan: payment.events), 7 Listened Events
Standard Response: ResponseInterceptor (opsional root summary) & GlobalExceptionFilter
```

---

## 4. Quickstart 5 Menit untuk Junior Developer

Untuk menjalankan `payment-module` di mesin lokal dengan mode sandbox aman:

1. Pastikan `.env` memuat `PAYMENT_DATABASE_URL`, `REDIS_HOST`, `MIDTRANS_SERVER_KEY`, `MIDTRANS_CLIENT_KEY`, `MIDTRANS_ENV=sandbox`, dan `MIDTRANS_IRIS_MODE=simulation`.
2. Jalankan instalasi, generate Prisma Client, sinkronisasi skema database payment, dan jalankan server monolith:

```bash
cd larisin-monolith
pnpm install
pnpm run prisma:generate
pnpm exec prisma db push --schema=src/prisma/payment/schema.prisma
pnpm run start:dev
```

3. Verifikasi endpoint publik daftar metode pembayaran dan health-check webhook Pay-In / IRIS:

```bash
curl -s http://localhost:8010/api/v1/payments/methods | head -c 300
curl -s http://localhost:8010/api/v1/payments/webhook
curl -s http://localhost:8010/api/v1/payments/webhook/iris
```

> [!NOTE]
> Database `larisin_payments` **sengaja dibiarkan kosong** oleh script seeding (*Zero-Pollution Seeding*, lihat [ADR-0007](./90-decisions/ADR-0007-zero-pollution-seeding-for-payments.md)) agar tidak pernah ada transaksi atau refund fiktif yang mengotori rekonsiliasi keuangan. Untuk menguji alur bayar penuh secara lokal, lanjutkan ke [Panduan Testing Webhook Lokal dengan Ngrok](./50-guides/local-webhook-testing-with-ngrok.md).

---

## 5. Jalur Membaca Sesuai Peran (Reader Pathways)

| Peran Anda | Urutan Dokumen yang Disarankan | Estimasi Waktu |
|---|---|---|
| **Junior Backend Developer (Baru Bergabung)** | [Arsitektur](./00-overview/architecture.md) → [Glosarium](./00-overview/glossary.md) → [ERD & Kamus Data](./10-data-model/erd-and-data-dictionary.md) → [Setup Lokal](./50-guides/local-setup-and-configuration.md) → [Common Pitfalls](./50-guides/common-pitfalls.md) | 40 menit |
| **Backend Engineer (Fitur Pembayaran / Refund / IRIS)** | [Snap Checkout & Charge](./20-business-flows/snap-checkout-and-idempotent-charge.md) → [Pay-In Webhook & Reconcile](./20-business-flows/payin-webhook-and-active-reconciliation.md) → [Closed-Loop Refund](./20-business-flows/closed-loop-refund-and-cost-allocation.md) → [IRIS Payout](./20-business-flows/iris-payout-and-maker-checker.md) → [Internal Contract & Events](./30-api-reference/internal-contract-and-events.md) | 45 menit |
| **Frontend Engineer (B2C Storefront & Admin Panel)** | [API Overview](./30-api-reference/README.md) → [B2C Snap & WebSocket UX](./60-frontend-integration/b2c-midtrans-snap-and-websocket-ux.md) → [B2C Reconcile & Refund Drawer](./60-frontend-integration/b2c-reconcile-and-refund-drawer-ux.md) → [Admin Payments & Refunds Drawers](./60-frontend-integration/admin-payments-and-refunds-drawers-ui.md) | 35 menit |
| **Security, SRE & QA Engineer** | [Security Controls](./40-security/security-controls.md) → [Permission Catalog](./40-security/permission-catalog.md) → [Data Privacy & Runbooks](./40-security/data-privacy-and-operations.md) → [Testing Strategy](./50-guides/testing.md) → [Local Ngrok Webhook Testing](./50-guides/local-webhook-testing-with-ngrok.md) | 45 menit |
| **Tech Lead & Software Architect** | [Arsitektur](./00-overview/architecture.md) → [Indeks ADR](./90-decisions/README.md) → [Histori & RCA](./99-history/README.md) → [Peta Migrasi Legacy](./MIGRATION-MAP.md) | 30 menit |

---

## 6. Indeks Lengkap Dokumentasi (`payment-module/` — 45 File)

### Root Modul (3 File)

- [README.md](./README.md) — Landing page, spesifikasi code-verified, quickstart, dan indeks penuh.
- [CHANGELOG.md](./CHANGELOG.md) — Log versi dokumentasi dan rekonsiliasi kode aktual.
- [MIGRATION-MAP.md](./MIGRATION-MAP.md) — Peta audit konsolidasi 35 dokumen legacy `docs/` ke struktur baru.

### 00-overview — Arsitektur & Glosarium (2 File)

- [architecture.md](./00-overview/architecture.md) — Mental model, diagram C4 Container & Component, siklus request HTTP/WS, dan batas kegagalan.
- [glossary.md](./00-overview/glossary.md) — Kamus 24+ istilah finansial, Midtrans Snap/IRIS, kriptografi webhook, dan WebSocket.

### 10-data-model — Database & Redis (2 File)

- [erd-and-data-dictionary.md](./10-data-model/erd-and-data-dictionary.md) — ERD Mermaid, kamus data 3 tabel & 2 enum, klasifikasi PII UU PDP, dan konfigurasi pool DB.
- [redis-keys.md](./10-data-model/redis-keys.md) — Kamus key Redis idempotency charge (`idemp:payment:*`), shared rate-limiter, dan fallback in-process.

### 20-business-flows — Alur Bisnis End-to-End (6 File)

- [snap-checkout-and-idempotent-charge.md](./20-business-flows/snap-checkout-and-idempotent-charge.md) — Pembuatan Snap token, authoritative amount, Redis idempotency, dan pembatalan pembayaran.
- [payin-webhook-and-active-reconciliation.md](./20-business-flows/payin-webhook-and-active-reconciliation.md) — Verifikasi SHA-512, Decimal guard, matriks FDS, atomic `updateMany`, dan active reconcile.
- [closed-loop-refund-and-cost-allocation.md](./20-business-flows/closed-loop-refund-and-cost-allocation.md) — 2-Phase `FOR UPDATE` lock, Direct Midtrans refund vs ledger fallback, dan alokasi biaya.
- [iris-payout-and-maker-checker.md](./20-business-flows/iris-payout-and-maker-checker.md) — Event bridge `payout.initiate`, fail-closed `MIDTRANS_IRIS_MODE`, Maker-Checker, dan raw-body SHA-512 webhook IRIS.
- [admin-inquiry-and-manual-reconciliation.md](./20-business-flows/admin-inquiry-and-manual-reconciliation.md) — Dasbor admin, live gateway inquiry (`matchStatus`), dan rekonsiliasi manual Zero-Trust.
- [realtime-websocket-payment-push.md](./20-business-flows/realtime-websocket-payment-push.md) — `PaymentGateway` di shared namespace `/`, koeksistensi `ChatGateway`, dan broadcast `EventEmitter2`.

### 30-api-reference — Referensi API, WebSocket & Kontrak (7 File)

- [README.md](./30-api-reference/README.md) — Standar amplop respons, header wajib, rate limit, dan indeks 17 REST endpoints + WebSocket.
- [payments-and-charge.md](./30-api-reference/payments-and-charge.md) — 8 endpoint user/buyer di `PaymentController`.
- [webhooks-midtrans-and-iris.md](./30-api-reference/webhooks-midtrans-and-iris.md) — 4 endpoint webhook publik Pay-In & IRIS beserta rumus tanda tangan kriptografis.
- [admin-payments-and-refunds.md](./30-api-reference/admin-payments-and-refunds.md) — 5 endpoint operasional di `AdminPaymentController`.
- [websocket-gateway.md](./30-api-reference/websocket-gateway.md) — Spesifikasi Socket.IO, autentikasi 4 kanal, `WsAck`, serta payload client/server events.
- [error-codes.md](./30-api-reference/error-codes.md) — Katalog kode galat standar, contoh amplop error, dan aksi pemulihan UI.
- [internal-contract-and-events.md](./30-api-reference/internal-contract-and-events.md) — Kontrak `PAYMENT_CONTRACT`, dependensi `ORDER_CONTRACT`, 9 emitted & 7 listened events.

### 40-security — Keamanan, RBAC & Operasional (3 File)

- [permission-catalog.md](./40-security/permission-catalog.md) — Katalog izin RBAC (`payment:read`, `payment:refund`), buyer ownership, dan portal segregation.
- [security-controls.md](./40-security/security-controls.md) — Kontrol pertahanan berlapis dan daftar transparan *Security Backlog (P0–P3)*.
- [data-privacy-and-operations.md](./40-security/data-privacy-and-operations.md) — Matriks UU PDP, SLI/SLO, observability, dan 4 Production Runbooks.

### 50-guides — Panduan Praktis Developer (5 File)

- [local-setup-and-configuration.md](./50-guides/local-setup-and-configuration.md) — Konfigurasi `.env` lengkap (3 skenario Snap & IRIS) dan smoke test lokal.
- [local-webhook-testing-with-ngrok.md](./50-guides/local-webhook-testing-with-ngrok.md) — Uji webhook Midtrans Sandbox & IRIS secara lokal via Ngrok (`PORT=8010`) dan skrip signature.
- [protecting-a-payment-endpoint.md](./50-guides/protecting-a-payment-endpoint.md) — Resep kode menjaga endpoint buyer, admin, webhook publik, dan WebSocket.
- [testing.md](./50-guides/testing.md) — Status test aktual, panduan `npx.cmd tsx --test`, 2 unit test siap jalan, dan QA Matrix.
- [common-pitfalls.md](./50-guides/common-pitfalls.md) — 11 jebakan fatal rekayasa payment & fintech beserta perbandingan kode salah vs benar.

### 60-frontend-integration — Integrasi Frontend B2C & Admin (3 File)

- [b2c-midtrans-snap-and-websocket-ux.md](./60-frontend-integration/b2c-midtrans-snap-and-websocket-ux.md) — Snap In-Page Drop-in, larangan `window.open`, `Idempotency-Key`, dan dedup Socket.IO.
- [b2c-reconcile-and-refund-drawer-ux.md](./60-frontend-integration/b2c-reconcile-and-refund-drawer-ux.md) — Copywriting ramah manusia, `MidtransReconcileModal`, dan `MidtransRefundDrawer`.
- [admin-payments-and-refunds-drawers-ui.md](./60-frontend-integration/admin-payments-and-refunds-drawers-ui.md) — Dasbor `remote-admin`, 640px `ReconcileDrawer`, `RefundDrawer` Target Lock, dan ekspor CSV.

### 90-decisions — Architecture Decision Records (8 File)

- [README.md](./90-decisions/README.md) — Indeks seluruh ADR `payment-module` (format MADR 4.0).
- [ADR-0001-authoritative-amount-via-order-contract.md](./90-decisions/ADR-0001-authoritative-amount-via-order-contract.md) — Nominal otoritatif dari `ORDER_CONTRACT` (anti-tampering `dto.amount`).
- [ADR-0002-facade-and-srp-payment-services.md](./90-decisions/ADR-0002-facade-and-srp-payment-services.md) — Dekomposisi `PaymentService` menjadi Facade + layanan SRP.
- [ADR-0003-fail-closed-iris-mode-and-maker-checker.md](./90-decisions/ADR-0003-fail-closed-iris-mode-and-maker-checker.md) — Mode fail-closed IRIS, isolasi kunci API, dan Dual-Control Maker-Checker.
- [ADR-0004-closed-loop-refund-and-two-phase-locking.md](./90-decisions/ADR-0004-closed-loop-refund-and-two-phase-locking.md) — Closed-Loop Refund dengan penguncian 2-fase `FOR UPDATE`.
- [ADR-0005-exclusive-payment-module-ownership-of-iris.md](./90-decisions/ADR-0005-exclusive-payment-module-ownership-of-iris.md) — Kepemilikan eksklusif integrasi Midtrans IRIS di `PaymentModule`.
- [ADR-0006-eventemitter2-websocket-isolation-from-chat.md](./90-decisions/ADR-0006-eventemitter2-websocket-isolation-from-chat.md) — Migrasi Redis Pub/Sub ke `EventEmitter2` dan koeksistensi `ChatGateway`.
- [ADR-0007-zero-pollution-seeding-for-payments.md](./90-decisions/ADR-0007-zero-pollution-seeding-for-payments.md) — Larangan penyisipan data transaksi/refund palsu pada database `larisin_payments`.

### 99-history — Histori Migrasi, Audit & RCA (6 File)

- [README.md](./99-history/README.md) — Indeks rekaman historis dan post-mortem `payment-module`.
- [2026-monolith-migration-payment-service.md](./99-history/2026-monolith-migration-payment-service.md) — Migrasi Payment Service ke Modular Monolith (NestJS 12 Fastify & Prisma 7).
- [2026-admin-payments-and-refunds-drawers.md](./99-history/2026-admin-payments-and-refunds-drawers.md) — Evolusi filter pembayaran admin serta UX drawer rekonsiliasi & refund.
- [2026-payment-gateway-chat-socket-disconnect-rca.md](./99-history/2026-payment-gateway-chat-socket-disconnect-rca.md) — Root Cause Analysis insiden `PaymentGateway` memutus koneksi WebSocket `ChatGateway`.
- [2026-payment-rbac-audit-and-hardening.md](./99-history/2026-payment-rbac-audit-and-hardening.md) — Audit & perancangan ulang RBAC untuk endpoint pembayaran dan rekonsiliasi admin.
- [2026-iris-fail-closed-and-rawbody-hardening.md](./99-history/2026-iris-fail-closed-and-rawbody-hardening.md) — Penguatan keamanan IRIS mode fail-closed, isolasi key, dan raw-body SHA-512.
