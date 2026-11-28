---
title: "2026: Migrasi Product Catalog ke Modular Monolith & Refaktor EventEmitter2"
module: product-catalog-module
doc_type: history
status: resolved
owner: "@team-catalog"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/product-catalog/product-catalog.module.ts
  - src/modules/product-catalog/service/category.service.ts
  - src/modules/product-catalog/contract/product-contract.impl.ts
  - src/modules/product-catalog/controller/product-media.controller.ts
  - src/modules/product-catalog/service/product-event.listener.ts
---

# 2026: Migrasi Product Catalog ke Modular Monolith & Refaktor `EventEmitter2`

Catatan historis ini mengonsolidasikan hasil eksekusi dari dokumen legacy `docs/migration-plans/plan-product.md` serta arsip migrasi layanan katalog produk ke **Larisin Modular Monolith** (`larisin-monolith`, NestJS 12 + Fastify + Prisma 7).

---

## 1. Konteks & Permasalahan Pra-Migrasi

Sebelum konsolidasi, domain katalog berjalan sebagai microservice terpisah dengan komunikasi gRPC untuk validasi stok/detail produk, Apache Kafka (`ClientKafka`) untuk event kategori dan produk, serta upload `multipart/form-data` tercampur di endpoint CRUD entitas `Product` dan `Banner`.

Pada tahap akhir pemindahan ke `larisin-monolith`, audit kode menemukan satu sisa arsitektur microservice yang tertinggal pada `src/modules/product-catalog/service/category.service.ts`:

- Masih mengimpor `ClientKafka` dari `@nestjs/microservices`.
- Masih menyuntikkan `@Optional() @Inject('KAFKA_SERVICE') private kafkaClient?: ClientKafka`.
- Masih memancarkan event `category.created`, `category.updated`, dan `category.deleted` melalui `this.kafkaClient?.emit(...)`.

---

## 2. Perubahan Arsitektur yang Dieksekusi

| Area Migrasi | Sebelum (Era Microservice) | Sesudah (Modular Monolith Terverifikasi) | Status |
| --- | --- | --- | :---: |
| **Kontrak Sinkron Lintas Modul** | gRPC server & proto client | `PRODUCT_CONTRACT` (`ProductContractImpl`, 8 method in-process DI) diekspor tunggal oleh `ProductCatalogModule` | Selesai |
| **Domain Events Kategori** | `ClientKafka` (`KAFKA_SERVICE`) di `category.service.ts` | `EventEmitter2` in-process (`this.eventEmitter.emit('category.created' \| 'updated' \| 'deleted', payload)`) | Selesai |
| **Event Konsumen Stok & Rating** | Kafka consumer terpisah | `ProductEventListener` (`@OnEvent` untuk `review.rating.updated`, `suborder.completed`, `parent_order.created`, `suborder.cancelled`) | Selesai |
| **Isolasi Upload Media** | `FileInterceptor` & `multipart/form-data` tercampur di endpoint produk/banner | Dipisahkan ke `ProductMediaController` (`/products/:productId/media/*`) & `BannersController.uploadMedia` via `FileGatewayModule.register('PRODUCT_FILE_GATEWAY_TOKEN')`; endpoint entitas menjadi Pure JSON | Selesai |
| **Konfigurasi Database & Env** | Database layanan terpisah & variabel legacy | `PRODUCT_DATABASE_URL` (`larisin_products`, pool `min=1 / max=6`), `FILE_GATEWAY_BASE_URL`, `PRODUCT_FILE_GATEWAY_TOKEN` | Selesai |

---

## 3. Verifikasi & Sisa Pekerjaan Pasca-Migrasi

Seluruh langkah refaktor pada `plan-product.md` telah terverifikasi tuntas pada kode aktual `src/modules/product-catalog/service/category.service.ts` (nol import `@nestjs/microservices` dan nol `ClientKafka`).

> [!WARNING] Implementation Note
> Meskipun migrasi struktural dinyatakan **resolved**, audit forensik lanjutan pada 2026-11-24 mencatat tiga residu pasca-migrasi yang kini dilacak sebagai item aktif pada [2026-promo-banner-ordering-rfc-and-security-audit.md](./2026-promo-banner-ordering-rfc-and-security-audit.md):
>
> 1. Saat pemisahan `ProductMediaController`, pemasangan `@UseGuards(JwtAuthGuard, PermissionsGuard)` terlewat (temuan **P0**).
> 2. Enam domain event yang dipancarkan (`product.created`, `product.updated`, `product.deleted`, `category.created`, `category.updated`, `category.deleted`) saat ini berstatus **orphan** (belum memiliki `@OnEvent` listener di modul lain).
> 3. Method `ProductContractImpl.updateProductStock()` tidak lagi dipanggil oleh modul mana pun (*dead method*) karena pembaruan stok kini mengalir lewat `ProductEventListener`.

---

## Tautan Living Documentation Terkait

- Arsitektur Modul Aktual: [architecture.md](../00-overview/architecture.md)
- Kontrak Internal & Daftar Event: [internal-contract-and-events.md](../30-api-reference/internal-contract-and-events.md)
- ADR Batas `PRODUCT_CONTRACT`: [ADR-0001](../90-decisions/ADR-0001-product-contract-and-presenter-boundary.md)
- ADR Pemisahan Upload Media: [ADR-0006](../90-decisions/ADR-0006-decoupled-media-upload-and-smart-aspect-hero.md)
