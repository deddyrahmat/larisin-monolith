---
title: "ADR-0006: REST + In-Process EventEmitter2 & Penghapusan Redis Cache Lokal"
module: review-module
doc_type: adr
status: accepted
owner: "@team-review"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/review/review.module.ts
  - src/modules/review/controller/review.controller.ts
  - src/modules/review/service/review.service.ts
  - src/modules/review/service/review.listener.ts
  - src/modules/review/service/review.scheduler.ts
  - src/modules/product-catalog/service/product-event.listener.ts
---

# ADR-0006: REST + In-Process `EventEmitter2` & Penghapusan Redis Cache Lokal

## Context and Problem Statement

Ketika sistem ulasan Larisin dimigrasikan dari arsitektur *microservice* mandiri ke **Larisin Modular Monolith** (NestJS + Fastify), terdapat tiga keputusan infrastruktur besar yang harus ditetapkan ulang:

1. **Protokol API**: Apakah tetap memakai REST JSON atau mengadopsi GraphQL untuk mengambil ulasan beserta media dan komentar bersarang?
2. **Komunikasi Event Lintas-Modul**: Apakah mempertahankan Kafka message broker (`ClientKafka`) atau beralih ke in-process event bus (`EventEmitter2`)?
3. **Strategi Caching**: Apakah mempertahankan `RedisService` cache lokal untuk daftar ulasan, agregat rating, dan eligibility di dalam `ReviewService`, atau menghapusnya untuk menyederhanakan konsistensi data?

Bagaimana komposisi protokol API, event bus, dan penyimpanan yang paling tepat bagi skala dan kecepatan iterasi tim di Modular Monolith?

---

## Decision Drivers

- **Kesederhanaan Operasional Modular Monolith**: Menghilangkan *network hop*, kompleksitas *consumer group* Kafka, dan operasional broker ekstra untuk komunikasi dalam satu proses Node.js.
- **Konsistensi Data Tanpa Bug Cache Invalidation**: Di aplikasi ulasan yang memiliki filter dinamis (`rating`, `withMedia`, `sortBy`, `page`, `limit`), pola invalidasi wildcard `KEYS reviews:{productId}:*` pada Redis mahal dan rawan *stale data*.
- **Dukungan Synchronous Event Barrier**: Alur *Zero-Polling* (`/account/orders`) membutuhkan kepastian bahwa `ReviewEligibility` sudah tersimpan sebelum HTTP `200 OK` kembali — hal yang mudah dicapai lewat `eventEmitter.emitAsync()`, tetapi sulit dilakukan dengan broker asinkron Kafka.
- **Konsistensi Arsitektur & Kurva Belajar Junior Developer**: Seluruh modul lain di `larisin-monolith` menggunakan REST + Prisma + `EventEmitter2` + DI Contract (`IOrderContract`, `IUserContract`, `IReviewContract`).

---

## Considered Options

- **Opsi 1**: GraphQL + Kafka + Redis Cache + Elasticsearch.
- **Opsi 2**: REST + `EventEmitter2` + Redis Cache lokal per key pattern (`reviews:{productId}:*`, `product:rating:{productId}`, `review:eligibility:{userId}`).
- **Opsi 3 (Terpilih)**: **REST + Prisma PostgreSQL (`larisin_reviews`) + In-Process `EventEmitter2` + DI Module Contracts** tanpa `RedisService` di `review-module`.

---

## Decision Outcome

Opsi terpilih: **Opsi 3**, sebagaimana terverifikasi pada `src/modules/review/review.module.ts` dan `src/modules/review/service/review.service.ts`.

Keputusan teknis yang dikunci:

1. **REST JSON (Bukan GraphQL)**: Struktur relasi ulasan datar dan terprediksi (ulasan + media + komentar maksimal 1 level balasan). Prisma `include` + `Promise.all` sudah mencukupi tanpa DataLoader atau kompleksitas skema GraphQL, serta mendukung HTTP caching dan envelope seragam `ResponseInterceptor`.
2. **In-Process `EventEmitter2` (Bukan Kafka)**:
   - Inbound: `@OnEvent('suborder.completed')` di `ReviewListener` (dipicu via `emitAsync` oleh `ParentOrderService`).
   - Outbound: `review.created`, `review.rating.updated` (dikonsumsi `ProductEventListener`), dan `review.reminder` (diterbitkan `ReviewScheduler`).
   - Cross-module synchronous read: menggunakan token DI `USER_CONTRACT`, `ORDER_CONTRACT`, dan mengekspor `REVIEW_CONTRACT`.
3. **Penghapusan `RedisService` dari `ReviewModule`**:
   - Selama migrasi ke Monolith (`docs/migration-plans/review-service/02-review-core-and-scheduler.md` dan `04-module-wiring.md`), injeksi `RedisService` dan `RedisModule` **secara sengaja dihapus** dari `ReviewService`.
   - Pembacaan agregat sudah cepat karena disimpan ter-denormalisasi di tabel `product_rating_aggregates` dengan Primary Key `productId`, dan indeks PostgreSQL (`@@index([productId])`, `@@index([userId])`, `@@index([shopId])`) melayani query langsung dengan konsistensi kuat.

### Positive Consequences

- **Zero Stale Cache**: Setelah pembeli mengirim atau mengedit ulasan, halaman produk langsung menampilkan data terbaru tanpa risiko cache Redis basi atau bug wildcard invalidation.
- **Zero-Latency Event Barrier**: `await eventEmitter.emitAsync('suborder.completed', payload)` menjamin konsistensi instan antara konfirmasi penerimaan barang dan ketersediaan tombol "Beri Ulasan".
- **Biaya Infrastruktur & Maintenance Rendah**: Tidak ada broker Kafka atau sinkronisasi Elasticsearch yang harus dipelihara; onboarding junior developer sangat cepat.

### Negative Consequences

- **Tidak Ada Durabilitas Event saat Process Crash**: `EventEmitter2` bekerja di memori; jika proses Node.js mati sebelum listener asinkron (`review.rating.updated`) selesai, event bisa hilang (meskipun `getProductReviews` memiliki *on-the-fly aggregate self-heal* untuk DB Review, `Product.rating` di DB Catalog bisa tertinggal).
- **Pola N+1 pada Resolusi Nama User (`getProductReviews`)**: Saat ini `ReviewService.getProductReviews()` memanggil `this.userContract.getUser(r.userId)` di dalam `Promise.all(reviews.map(...))` untuk setiap ulasan non-anonim. Tanpa batching atau cache singkat, `limit` yang tidak dibatasi berpotensi membebani `UserModule`. Mitigasi target: batasi `limit <= 50` dan gunakan batch lookup `getUsersByIds(userIds[])`.
- **Revisit Trigger**:
  - Tambahkan **Redis cache-aside** (TTL 60–300 detik pada `ProductRatingAggregate` / halaman 1 ulasan populer) apabila beban baca `GET /api/v1/reviews` melebihi 500 RPS pada produk flash sale.
  - Pertimbangkan **Transactional Outbox / BullMQ** apabila kehilangan event `review.rating.updated` saat restart server menjadi masalah operasional.
  - Pertimbangkan **Elasticsearch** atau PostgreSQL `pg_trgm` hanya jika volume melampaui > 500.000 ulasan dan dibutuhkan pencarian teks bebas di dalam isi ulasan.

---

## Pros and Cons of the Options

### Opsi 1: GraphQL + Kafka + Redis + Elasticsearch

- **Good**, karena sangat fleksibel untuk query dinamis skala jutaan ulasan dan komunikasi lintas-layanan terdistribusi.
- **Bad**, karena *over-engineering* berat untuk Modular Monolith saat ini, memperlambat pengembangan, sulit di-debug, dan menggagalkan *synchronous event barrier* `emitAsync`.

### Opsi 2: REST + `EventEmitter2` + Redis Cache Lokal

- **Good**, karena berpotensi menurunkan latensi baca pada produk viral (< 1ms saat cache hit).
- **Bad**, karena invalidasi cache terfilter multi-kombinasi (`page`, `limit`, `rating`, `withMedia`, `sortBy`) rentan *stale data* dan menambah kompleksitas kode invalidasi di setiap mutasi.

### Opsi 3: REST + Prisma + `EventEmitter2` (Tanpa Redis di `ReviewModule`)

- **Good**, karena sederhana, konsisten kuat, mendukung `emitAsync`, dan selaras 100% dengan arsitektur Modular Monolith Larisin.
- **Bad**, karena semua pembacaan menyentuh PostgreSQL secara langsung (membutuhkan disiplin indeks, batas `limit`, dan optimasi batch lookup `USER_CONTRACT`).
