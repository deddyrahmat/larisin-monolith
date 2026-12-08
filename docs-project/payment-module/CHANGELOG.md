---
title: Changelog Payment Module, Midtrans Snap Pay-In & IRIS Payout Engine
module: payment-module
doc_type: reference
status: stable
owner: "@team-payment"
last_reviewed: 2026-11-24
source_of_truth:
  - docs-project/payment-module/README.md
  - docs-project/payment-module/MIGRATION-MAP.md
---

# Changelog: Payment Module, Midtrans Snap Pay-In & IRIS Payout Engine

Semua perubahan penting pada spesifikasi dokumentasi dan arsitektur `payment-module` dicatat pada berkas ini mengacu pada [Keep a Changelog](https://keepachangelog.com/id/1.1.0/).

---

## [2026.2-Rounding-Hardening] - 2026-12-08

### Added

- Kolom rekonsiliasi `Payment.gatewayGrossAmount` (`Decimal(15,0)?`) dan `Payment.roundingAdjustment` (`Int @default(0)`), serta relasi FK resmi `Refund.paymentId → Payment.id` (`onDelete: Restrict`).
- Kontrak internal `IPaymentContract.getPaymentsReconciliationByOrderIds()` (`OrderPaymentReconciliationSummary`) dan helper `serializePayment()` / `serializeRefund()`.
- Unit test `src/modules/payment/utils/midtrans-metadata.util.spec.ts`.

### Changed

- **Zero-Decimal IDR Migration**: Memigrasikan `Payment.amount` dan `Refund.amount` dari `Float` menjadi `Decimal(15, 0)`, serta menegakkan `@IsInt()` pada `CreatePaymentDto`, `CreateRefundDto`, dan `CreateAdminRefundDto`.
- **Exact Gateway Parity & Audited Variance**: `isGatewayAmountMatched()` mewajibkan kesamaan eksak integer IDR; `PaymentAdminService` & `PaymentReconciliationService` menyediakan `SETTLE_WITH_ROUNDING_ADJUSTMENT` khusus selisih teraudit `1 <= |diff| <= 2`.

---

## [2026.1-LTS] - 2026-11-24

### Added

- Pembangunan struktur dokumentasi lengkap `docs-project/payment-module/` (**45 file**) mengikuti kerangka *Diátaxis* dan *gold-template* `docs-project/user-module/`, `vendor-module/`, serta `order-module/`.
- Konsolidasi dan pemetaan **35 dokumen legacy** dari `larisin-monolith/docs/` melalui [MIGRATION-MAP.md](./MIGRATION-MAP.md) (termasuk 8 dokumen `docs/payment-module/*`, 5 dokumen `docs/migration-plans/payment-service/*` + `plan-payment.md`, 3 dokumen onboarding webhook/WebSocket, RCA `chat-fix/file.md`, serta referensi silang lintas modul).
- Dokumentasi *code-verified* untuk seluruh **15 file kode sumber** di `src/modules/payment/`, **17 REST endpoints** (`PaymentController` 12 + `AdminPaymentController` 5), **1 WebSocket Gateway** (`PaymentGateway`), **3 tabel Prisma** (`Payment`, `PaymentLog`, `Refund`) & **2 enums** (`PaymentStatus`, `RefundStatus`), **`PAYMENT_CONTRACT`** (2 methods), **9 emitted events**, **7 listened events**, **2 key Redis idempotency aktif**, dan konfirmasi **0 `@Cron` schedulers**.
- Penambahan [40-security/data-privacy-and-operations.md](./40-security/data-privacy-and-operations.md) mencakup matriks PII UU PDP (UU No. 27/2022), SLI/SLO, dan 4 Production Runbooks (Webhook Terlewat, Payout IRIS Tertahan/Gagal, Investigasi Direct Refund Gagal, serta Rotasi Kredensial Midtrans tanpa Downtime).
- Upgrade panduan testing lokal menjadi [50-guides/local-webhook-testing-with-ngrok.md](./50-guides/local-webhook-testing-with-ngrok.md) untuk stack Fastify `PORT=8010`, dilengkapi skrip pembangkit signature SHA-512 untuk Pay-In maupun Raw-Body IRIS.
- Penambahan 3 panduan integrasi frontend (B2C Snap & WebSocket, B2C Reconcile & Refund Drawer, Admin Drawers), 7 ADR berformat **MADR 4.0**, dan 5 catatan histori migrasi/RCA di `99-history/`.

### Changed

- **Rekonsiliasi Penuh terhadap Kode Aktual (`src/modules/payment/` & `src/prisma/payment/schema.prisma`)**:
  - Menghilangkan seluruh mitos arsitektur era microservice yang menyesatkan di dokumentasi lama (NestJS 11 + Express, port `3004`, Kong Gateway, `@larisin/common`, "Apache EventEmitter2" port `9092`, Redis Pub/Sub `payment_updates`, path lokal lama `gadgeton/modul-larisin`, dan izin usang `order:read_own`).
  - Meluruskan fakta kriptografi & konfigurasi aktual: IRIS webhook menggunakan **Constant-Time Raw-Body SHA-512** (`SHA512(rawBody + secret)` melalui urutan header `iris-signature` → `signature-key` → `x-iris-signature`), bukan HMAC SHA-512; TTL Redis charge idempotency aktual adalah **300 detik** (`idemp:payment:res:*`) dan **15 detik** (`idemp:payment:lock:*`), bukan 24 jam / 30 detik.
  - Meluruskan realita tipe data & izin RBAC aktual: `Payment.amount` & `Refund.amount` di PostgreSQL bertipe `Float` (validasi aplikasi memakai `Decimal.js`), `Refund.paymentId` tanpa constraint FK di skema, dan `POST /admin/payments/:orderId/reconcile` dilindungi izin `payment:refund`.
- Menambahkan blok `> [!WARNING] Implementation Note` secara jujur untuk seluruh **12 temuan *technical debt* & *security backlog*** pada kode aktual: ketiadaan tabel *Buyer Refund Wallet*, silent fallback `PROCESSED` saat direct refund gagal, pemblokiran webhook `refund`/`partial_refund` oleh guard terminal, hilangnya `userId`/`customerEmail` pada event `payment.refund_processed`, double broadcast `payment.success`, wildcard CORS `origin: true` pada `PaymentGateway`, race condition pada idempotency lock contention & `cancelPayment`, tipe `Float`/missing FK, ketiadaan `@IsIn` pada query admin & raw error `midtrans-client`, pengecekan unseeded `payment:manage`, ketidakselarasan 7 vs 13 metode bayar, orphan `payment.events`, dan 0 file `*.spec.ts`.
