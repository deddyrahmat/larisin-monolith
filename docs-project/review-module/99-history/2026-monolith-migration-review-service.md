---
title: "Record Histori: Migrasi Standalone review-service ke Larisin Modular Monolith"
module: review-module
doc_type: history
status: resolved
owner: "@team-review"
incident_date: 2026-02-25
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/review/review.module.ts
  - src/modules/review/service/review.listener.ts
  - src/modules/review/service/review.service.ts
  - src/modules/review/service/review.scheduler.ts
  - src/modules/review/controller/review-media.controller.ts
  - src/modules/review/repository/review-prisma.service.ts
supersedes:
  - docs/migration-plans/plan-review.md
  - docs/migration-plans/review-service/01-overview.md
  - docs/migration-plans/review-service/02-review-core-and-scheduler.md
  - docs/migration-plans/review-service/03-comments-and-admin.md
  - docs/migration-plans/review-service/04-module-wiring.md
---

# Record Histori: Migrasi Standalone `review-service` ke Larisin Modular Monolith

## 1. Ringkasan Eksekutif & Kronologi

- **Tanggal Kejadian / Migrasi**: `2026-02-25`
- **Status**: Selesai (*Resolved*)
- **Ringkasan**: Layanan ulasan Larisin dimigrasikan dari arsitektur *microservice* terpisah (`review-service` dengan Kafka, Redis lokal, dan folder media legacy) ke dalam **Larisin Modular Monolith** (`src/modules/review/`). Selama verifikasi pasca-migrasi, ditemukan insiden kritis ketidakcocokan kontrak event (`order.completed` vs `suborder.completed` dan bentuk payload `items[]`) yang menyebabkan `ReviewEligibility` tidak pernah terbentuk jika tidak diperbaiki.

---

## 2. Analisis Akar Masalah (Root Cause Analysis)

### 2.1 Insiden Kontrak Event `order.completed` → `suborder.completed`

Saat memindahkan `review.consumer.ts` menjadi `review.listener.ts` (`src/modules/review/service/review.listener.ts`), terjadi dua ketidaksesuaian kontrak event terhadap `OrderModule`:

1. **Nama Event Salah**: Listener awal mendaftarkan `@OnEvent('order.completed')`, sedangkan `ParentOrderService.markSubOrderAsCompleted` di `OrderModule` memancarkan event **`suborder.completed`**.
2. **Bentuk Payload Datar vs Array `items[]`**: Listener awal mengasumsikan payload datar dengan satu `productId` tunggal. Faktanya, satu `SubOrder` dapat berisi banyak produk di dalam array **`payload.items[]`**.

**Dampak potensial**: Jika tidak terdeteksi saat inspeksi migrasi, tidak ada satu pun pembeli yang pernah menerima baris `ReviewEligibility` setelah menyelesaikan pesanan.

### 2.2 Residu Infrastruktur Microservice

Versi *microservice* lama bergantung pada 3 komponen yang tidak lagi cocok dengan arsitektur Modular Monolith:

- `ClientKafka` & `@MessagePattern(...)` untuk komunikasi antar-layanan.
- Folder `media/` legacy berbasis `FileInterceptor` dan `FileGatewayService` lokal per service.
- `RedisService` / `RedisModule` lokal untuk caching daftar ulasan yang justru menyulitkan invalidasi kombinasi filter dinamis.

---

## 3. Solusi yang Diterapkan

Seluruh perubahan berikut telah diterapkan dan diverifikasi pada codebase `src/modules/review/`:

1. **Perbaikan Kontrak `ReviewListener` (`src/modules/review/service/review.listener.ts`)**:
   - Mengubah dekorator menjadi `@OnEvent('suborder.completed')`.
   - Melakukan iterasi pada `payload.items` dengan validasi defensif (`if (!Array.isArray(payload.items)) return`) serta **idempotent `upsert`** berdasarkan constraint unik `userId_subOrderId_productId` dan masa berlaku 30 hari (`expiresAt`).
2. **Migrasi Message Broker ke In-Process `EventEmitter2`**:
   - Mengganti seluruh `ClientKafka` di `ReviewService` dan `ReviewScheduler` menjadi `EventEmitter2` (`review.created`, `review.rating.updated`, `review.reminder`).
   - Mempertahankan isolasi database melalui `ReviewPrismaService` (`REVIEW_DATABASE_URL` → database `larisin_reviews`) serta kontrak DI lintas-modul (`USER_CONTRACT`, `ORDER_CONTRACT`, dan ekspor `REVIEW_CONTRACT`).
3. **Migrasi Media ke `FileUploaderService` Terpusat**:
   - Menghapus seluruh logika media legacy dan mendaftarkan `FileGatewayModule.register('REVIEW_FILE_GATEWAY_TOKEN')` di `review.module.ts`.
   - Menggunakan `ReviewMediaController` dengan `FileUploaderService` (berbasis Fastify Multipart + File Gateway eksternal).
4. **Penghapusan Sengaja `RedisService`**:
   - Sesuai panduan migrasi (`02-review-core-and-scheduler.md` dan `04-module-wiring.md`), seluruh injeksi `RedisService` dan `RedisModule` dihapus dari `ReviewService` dan `ReviewModule` untuk menjamin konsistensi baca langsung terhadap PostgreSQL (`product_rating_aggregates` ter-denormalisasi) tanpa risiko *stale cache* (lihat [ADR-0006](../90-decisions/ADR-0006-rest-and-in-process-eventemitter2-over-graphql-kafka-redis.md)).
5. **Registrasi Modul & Scheduler**:
   - Mendaftarkan `ReviewController`, `ReviewMediaController`, `CommentController`, `AdminReviewController`, `ReviewScheduler`, dan `ScheduleModule.forRoot()` di `src/modules/review/review.module.ts`.

---

## 4. Tautan Dokumen Spesifikasi yang Berlaku

- Arsitektur Modul Terkini: [Arsitektur Review Module](../00-overview/architecture.md)
- Kontrak Event & DI: [Internal Contract & Events](../30-api-reference/internal-contract-and-events.md)
- Status Cache Redis: [Redis Keys (N/A di Review Module)](../10-data-model/redis-keys.md)
- Keputusan Arsitektur: [ADR-0006: REST & EventEmitter2 over GraphQL/Kafka/Redis](../90-decisions/ADR-0006-rest-and-in-process-eventemitter2-over-graphql-kafka-redis.md)
