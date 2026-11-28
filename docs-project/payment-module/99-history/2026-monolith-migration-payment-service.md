---
title: "Record Histori: Migrasi Standalone payment-service ke Larisin Monolith & Remediasi Amount Tampering"
module: payment-module
doc_type: history
status: resolved
owner: "@team-payment"
incident_date: 2026-02-20
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/payment/payment.module.ts
  - src/modules/payment/service/payment.service.ts
  - src/modules/payment/dto/payment.dto.ts
  - src/modules/payment/controller/payment.gateway.ts
  - src/modules/order/contract/order.contract.ts
  - src/main.ts
supersedes:
  - docs/migration-plans/payment-service/01-overview.md
  - docs/migration-plans/payment-service/02-midtrans-and-gateway.md
  - docs/migration-plans/payment-service/03-payment-service-and-events.md
  - docs/migration-plans/payment-service/04-module-wiring.md
  - docs/migration-plans/plan-payment.md
---

# Record Histori: Migrasi Standalone `payment-service` ke Larisin Monolith & Remediasi *Amount Tampering*

## 1. Ringkasan Eksekutif & Kronologi

- **Tanggal Migrasi & Audit**: Februari 2026
- **Status**: Selesai (*Resolved*)
- **Ringkasan**: Layanan pembayaran independen (`payment-service` pada arsitektur microservice lama: HTTP port `3004`, adapter Express, routing Kong API Gateway, message broker Apache Kafka, dan Redis Pub/Sub `payment_updates`) dikonsolidasikan menjadi modul terisolasi `src/modules/payment/` di dalam `larisin-monolith` (NestJS 12 + Fastify Adapter, database terpisah `larisin_payments`). Tepat pasca-migrasi awal, audit keamanan Tech Lead mendeteksi celah **Critical Price/Amount Tampering** pada `CreatePaymentDto.amount` yang segera ditambal menggunakan kontrak internal `ORDER_CONTRACT.getOrderById`.

---

## 2. Analisis Akar Masalah (Root Cause Analysis)

### 2.1 Kompleksitas Infrastruktur Legacy Microservice

Pada arsitektur polyrepo sebelumnya:

1. **Overhead Transport & Broker**: Status pembayaran dikirim ke `order-service` dan `notification-service` melalui topik Kafka (port `9092`), sementara `PaymentGateway` WebSocket memelihara koneksi subscriber Redis Pub/Sub (`payment_updates`).
2. **Ketergantungan Gateway Eksternal**: Rute publik `/api/v1/payments/*` dan webhook Midtrans bergantung pada konfigurasi rute Kong terpisah (`kong-setup.ps1`) dan paket shared `@larisin/common`.
3. **Resiko Desinkronisasi Deployment**: Perubahan kontrak event antara `order-service` dan `payment-service` menuntut koordinasi rilis lintas repositori.

### 2.2 Temuan Audit Kritis Pasca-Migrasi (`dto.amount` Tampering)

Saat review hasil migrasi (`docs/migration-plans/plan-payment.md`), ditemukan kerentanan tingkat tinggi:

- `CreatePaymentDto` masih mewajibkan klien mengirimkan `amount` (`@IsNumber() @Min(1000)`).
- `PaymentService.createPayment` langsung meneruskan `gross_amount: Math.round(dto.amount)` ke Midtrans Snap API tanpa mencocokkannya dengan tagihan resmi di `OrderModule`.
- **Dampak Potensial**: Penyerang dapat memodifikasi payload HTTP di browser untuk pesanan senilai Rp 20.000.000 menjadi `amount: 1000` (Rp 1.000), membayarnya secara sah di Midtrans, dan memicu event `payment.success` yang melunasi pesanan Rp 20 juta.

---

## 3. Solusi yang Diterapkan

1. **Konsolidasi Runtime ke Fastify Modular Monolith**:
   - Memindahkan seluruh controller, service, DTO, dan skema Prisma (`src/prisma/payment/schema.prisma`, output `@prisma/client-payment`, koneksi `PAYMENT_DATABASE_URL`) ke `larisin-monolith` di bawah prefix global `/api/v1` (tanpa port `3004`, tanpa Express, tanpa Kong).
2. **Penggantian Kafka & Redis Pub/Sub dengan `EventEmitter2`**:
   - Seluruh `KafkaProducerService` diganti dengan `EventEmitter2` in-memory (`payment.status_updated`, `payment.success`, `payment.failed`, `payment.expired`, `payment.refund_processed`).
   - `PaymentGateway` beralih dari subscriber Redis Pub/Sub `payment_updates` ke dekorator `@OnEvent(...)`.
3. **Remediasi Celah *Amount Tampering* & *Cross-User IDOR***:
   - `PaymentModule` mengimpor `forwardRef(() => OrderModule)` dan menyuntikkan `@Inject(ORDER_CONTRACT) orderContract: IOrderContract` ke `PaymentService`.
   - `CreatePaymentDto.amount` diubah menjadi `@IsOptional()` untuk kompatibilitas mundur, namun nilainya **diabaikan 100%** oleh `PaymentService.createPayment`.
   - Server mengambil `orderData = await this.orderContract.getOrderById(dto.orderId)`, memvalidasi kepemilikan `orderData.userId === dto.userId`, memblokir order `CANCELLED`/`PAID`, dan menggunakan `realAmount = orderData.totalAmount` sebagai nominal mutlak ke Midtrans Snap dan PostgreSQL.
4. **Dekomposisi Lanjutan Menjadi Facade + SRP Services**:
   - `PaymentService` kemudian dipecah ke domain service terfokus (`MidtransService`, `PaymentReconciliationService`, `PaymentRefundService`, `PaymentAdminService`, dan `midtrans-metadata.util.ts`).

---

## 4. Tautan Dokumen Spesifikasi yang Berlaku

- Arsitektur Modul Pembayaran: [../00-overview/architecture.md](../00-overview/architecture.md)
- Kontrak Internal & Events: [../30-api-reference/internal-contract-and-events.md](../30-api-reference/internal-contract-and-events.md)
- Alur Checkout Snap & Idempotensi: [../20-business-flows/snap-checkout-and-idempotent-charge.md](../20-business-flows/snap-checkout-and-idempotent-charge.md)
- Keputusan Arsitektur Nominal Otoritatif: [../90-decisions/ADR-0001-authoritative-amount-via-order-contract.md](../90-decisions/ADR-0001-authoritative-amount-via-order-contract.md)
- Keputusan Arsitektur Facade + SRP: [../90-decisions/ADR-0002-facade-and-srp-payment-services.md](../90-decisions/ADR-0002-facade-and-srp-payment-services.md)
