---
title: "Histori 2026-02: Migrasi Polyrepo vendor-service ke Larisin Modular Monolith"
module: vendor-module
doc_type: history
status: archived
owner: "@team-vendor"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/vendor/vendor.module.ts
  - src/modules/vendor/service/vendor.service.ts
  - src/modules/vendor/service/product-stock.service.ts
  - src/modules/vendor/service/withdrawal.service.ts
  - src/modules/vendor/contract/vendor.contract.ts
  - src/modules/vendor/contract/vendor-contract.impl.ts
  - src/modules/vendor/repository/vendor-prisma.service.ts
---

# Histori 2026-02: Migrasi Polyrepo `vendor-service` ke Larisin Modular Monolith

> **Tanggal Inisiatif**: Februari 2026 | **Status**: Resolved  
> **Sumber Arsip Legacy**: `docs/migration-plans/plan-vendor.md`  
> **Living Documentation Terkait**: [Arsitektur Vendor Module](../00-overview/architecture.md), [Kontrak & Events Internal](../30-api-reference/internal-contract-and-events.md)

---

## 1. Latar Belakang & Kondisi Pra-Migrasi

Sebelum konsolidasi ke **Larisin Modular Monolith**, layanan penjual berjalan sebagai microservice terpisah bernama `vendor-service` dengan konfigurasi legacy berikut:

- **HTTP Port**: `3005` dan **gRPC Server Port**: `50055` (`vendor.proto`).
- **Event Broker**: Apache Kafka (`@EventPattern` / Kafka producer-consumer).
- **Komunikasi Sinkron Lintas Layanan**: Panggilan HTTP internal via `axios.get('http://localhost:3001/...')` ke `user-service` serta gRPC `OrderServiceGrpc` lengkap dengan header `x-grpc-secret` dan operator RxJS `firstValueFrom` + `timeout()`.
- **Shared Package**: `@larisin/common`.

Saat kode `vendor-service` pertama kali dipindahkan ke `src/modules/vendor/`, audit kode (*architecture review*) menemukan **3 pelanggaran kritis Modular Monolith**:

1. **HTTP Loopback Internal (`axios`)**: `vendor.service.ts` masih memanggil `axios.get('http://localhost:3001/...')` untuk mengambil info pengguna dan menyinkronkan role, membuang *socket* dan *latency* jaringan di dalam proses Node.js yang sama.
2. **Sisa Logika gRPC**: `product-stock.service.ts` masih mempertahankan interface `OrderServiceGrpc` dan blok `timeout()` seolah-olah melakukan panggilan RPC lintas host.
3. **Event Emitter Palsu (`console.log`)**: Selama penghapusan Kafka di `vendor.service.ts` dan `withdrawal.service.ts`, pemancaran event hanya diganti sementara menjadi `console.log('vendor.verified', payload)` sehingga `NotificationModule` dan `PaymentModule` tidak pernah menerima notifikasi domain.

---

## 2. Remediasi yang Dilaksanakan

| Komponen | Pola Microservice Legacy | Implementasi Modular Monolith Terverifikasi (`src/`) |
|---|---|---|
| **Runtime & Port** | Standalone service `:3005` + gRPC `:50055` | Satu proses NestJS 12 Fastify (`PORT=8010` di `.env.example`, fallback `8000` di `src/main.ts`), tanpa `vendor.proto` |
| **Database & Pool** | Prisma global terpisah | `VendorPrismaService` (`@prisma/adapter-pg`, output `@prisma/client-vendor`) ke `VENDOR_DATABASE_URL` (`larisin_vendors`), `DB_POOL_MAX_VENDOR=3`, `DB_SLOW_QUERY_THRESHOLD_MS=150` |
| **Komunikasi ke User Module** | `axios.get('http://localhost:3001/...')` | In-process DI `@Inject(USER_CONTRACT)` dari `UserModule` (`getUserById`, `getUserByEmail`, `assignTenantRole`, `createTenantCustomRole`, `createStaffUser`, `isPlatformAdminOrStaff`) |
| **Ekspor Kontrak Vendor** | gRPC `vendor.proto` | In-process DI `VENDOR_CONTRACT` → `VendorContractImpl` (`getShopById`, `getShopDetails`, `getShopsDetailsBatch`, `searchShops`, `countShops`) |
| **Pengecekan Stok Aktif** | `OrderServiceGrpc` + `x-grpc-secret` | `ProductStockService` menggunakan `EventEmitter2.emitAsync('stock.check-active-orders', { productId, vendorId })` (decoupled tanpa circular dependency) |
| **Domain Events** | Kafka / `console.log(...)` | `EventEmitter2` nyata untuk seluruh event (`vendor.created`, `vendor.verified`, `vendor.approved`, `vendor.suspended`, `payout.initiate`, `suborder.completed`, dll.) |
| **Media Upload** | Coupled multipart di register | Decoupled via `FileGatewayModule.register('VENDOR_FILE_GATEWAY_TOKEN')` + `VendorMediaController` & `MediaController` |

---

## 3. Catatan Sisa Pasca-Migrasi (Code-Verified)

Audit pada codebase berjalan (`src/modules/vendor/`) menunjukkan beberapa peninggalan minor era migrasi yang terdokumentasi jujur untuk dibersihkan secara bertahap:

- Beberapa komentar kode di `vendor.service.ts` dan `product-stock.controller.ts` masih menyebut kata *"Kafka"* atau *"via gRPC / HTTP fallback"* meskipun implementasi aktual sudah 100% menggunakan `EventEmitter2` dan `USER_CONTRACT`.
- `ProductStockService.publishStockDepletedEvent()` memancarkan event `product-stock-depleted`, namun saat ini belum ada listener aktif pada `ProductCatalogModule` (*orphan event*).
- `ProductStockController` masih menggunakan `throw new HttpException(..., HttpStatus.CONFLICT)` mentah (bukan `ConflictAppException` dengan `ErrorCode` terstandarisasi).
- Belum ada file unit test (`*.spec.ts`) di dalam `src/modules/vendor/` (berbeda dengan `src/modules/media/media.controller.spec.ts` yang sudah memiliki unit test).
