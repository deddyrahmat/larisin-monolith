---
title: "Record Histori: Migrasi Standalone order-service ke Larisin Monolith"
module: order-module
doc_type: history
status: resolved
owner: "@team-order"
incident_date: 2026-02-20
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/order/order.module.ts
  - src/modules/order/contract/order.contract.ts
  - src/modules/order/contract/order-contract.impl.ts
  - src/modules/order/contract/platform-settings.contract.ts
  - src/modules/order/service/order-event.handler.ts
  - src/modules/order/repository/order-prisma.service.ts
supersedes:
  - docs/migration-plans/plan-order.md
  - docs/migration-plans/order-service/01-overview-and-architecture.md
  - docs/migration-plans/order-service/05-module-wiring-and-testing.md
---

# Record Histori: Migrasi Standalone `order-service` ke Larisin Monolith

## 1. Ringkasan Eksekutif & Kronologi

- **Tanggal Inisiatif**: Februari 2026
- **Status**: Selesai (*Resolved*, dengan 1 item *technical debt* tercatat)
- **Ringkasan**: Seluruh kapabilitas transaksi dari repositori microservice `order-service` (Express HTTP port `3003`, gRPC port `50053`, Kafka consumer/producer) dikonsolidasikan ke dalam `larisin-monolith/src/modules/order/` berbasis NestJS 12 Fastify Adapter dengan database terisolasi `larisin_orders` (`ORDER_DATABASE_URL`).

---

## 2. Analisis Akar Masalah & Temuan Awal Migrasi

Pada arsitektur polyrepo sebelumnya dan fase awal konsolidasi monolith, ditemukan hambatan berikut:

1. **Overhead Jaringan Internal Berlebihan**: Setiap checkout multi-vendor membutuhkan beberapa round-trip gRPC (`UserServiceClient`, `ProductServiceClient`, `VendorServiceClient`) dan serialisasi protobuf yang rawan timeout antar-kontainer.
2. **Ketergantungan Infrastruktur Kafka**: Event transaksi seperti `payment.success`, `parent_order.created`, dan `suborder.completed` melewati broker Kafka eksternal yang menambah kompleksitas operasional lokal dan produksi.
3. **Ketiadaan `ORDER_CONTRACT` pada Fase Awal Migrasi**: Hasil audit `docs/migration-plans/plan-order.md` menemukan bahwa `OrderModule` awalnya hanya mengekspor `OrderPrismaService` tanpa mendefinisikan `ORDER_CONTRACT` sehingga modul lain (`PaymentModule`, `ReviewModule`, `VendorModule`) tidak memiliki antarmuka sinkron yang aman.

---

## 3. Solusi yang Diterapkan

1. **Penghapusan gRPC & Kafka**:
   - Seluruh panggilan internal gRPC (`50053`, `order.proto`) digantikan oleh *Dependency Injection* kontrak in-process: `USER_CONTRACT`, `PRODUCT_CONTRACT`, `VENDOR_CONTRACT`, dan `PAYMENT_CONTRACT` (`forwardRef`).
   - Seluruh `@MessagePattern` / `KafkaProducerService` digantikan oleh NestJS `EventEmitter2` (`@OnEvent('payment.success')` dan `@OnEvent('stock.check-active-orders')` di `OrderEventHandler`).
   - Panggilan HTTP pihak ketiga (`HttpModule`) tetap dipertahankan khusus untuk `ShippingGatewayClient` (RajaOngkir legacy).
2. **Penerbitan Kontrak Sinkron Resmi**:
   - Mendaftarkan dan mengekspor `ORDER_CONTRACT` (`OrderContractImpl`) dengan 4 metode: `checkActiveOrders`, `getOrderById`, `verifyCompletedSubOrderItem`, dan `getCompletedSubOrderItemsForUser`.
   - Mendaftarkan dan mengekspor `PLATFORM_SETTINGS_CONTRACT` (`SettingsService`) dengan 2 metode: `getSettings` dan `getEffectiveShopLimits` (digunakan oleh `VendorStaffService` dan `VendorMaintenanceScheduler`).
3. **Isolasi Database & Connection Pool**:
   - Menggunakan Prisma Client v7 (`@prisma/adapter-pg`, output `@prisma/client-order`) dengan koneksi terpisah `ORDER_DATABASE_URL` dan batas pool `DB_POOL_MAX_ORDER=3`.
4. **Pengaktifan File Gateway untuk Bukti Sengketa**:
   - Berbeda dengan asumsi awal migrasi (`01-overview-and-architecture.md` yang menyatakan Order tidak menangani unggahan media), fase berikutnya menambahkan `FileGatewayModule.register('ORDER_FILE_GATEWAY_TOKEN')` beserta `DisputeMediaController` untuk unggahan foto 10 MB dan video unboxing 3-fase 50 MB.

> [!WARNING] Implementation Note
> Dua *technical debt* sisa migrasi masih tercatat pada kode berjalan:
> 1. `OrderModule` masih mengekspor `OrderPrismaService` secara langsung, dan `ChatModule` (`src/modules/chat/service/room.service.ts`) masih menginjeksikannya secara langsung alih-alih melalui `ORDER_CONTRACT`.
> 2. Metode `ORDER_CONTRACT.checkActiveOrders` telah terimplementasi namun saat ini belum dipanggil oleh modul konsumen (stok aktif masih dicek lewat event `stock.check-active-orders`).

---

## 4. Tautan Dokumen Spesifikasi yang Berlaku

- Arsitektur Modul: [00-overview/architecture.md](../00-overview/architecture.md)
- Kontrak Internal & Events: [30-api-reference/internal-contract-and-events.md](../30-api-reference/internal-contract-and-events.md)
- Alur Batas Lintas Modul: [20-business-flows/platform-settings-and-cross-module-boundaries.md](../20-business-flows/platform-settings-and-cross-module-boundaries.md)
- Keputusan Arsitektur: [90-decisions/README.md](../90-decisions/README.md)
