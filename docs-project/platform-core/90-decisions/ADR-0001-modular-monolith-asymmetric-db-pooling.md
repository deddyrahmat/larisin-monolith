---
title: "ADR-0001: Konsolidasi Modular Monolith dengan 9 Database PostgreSQL Terisolasi dan Asymmetric pg.Pool Tuning"
module: platform-core
doc_type: adr
status: accepted
owner: "@platform-eng"
last_reviewed: 2026-11-28
source_of_truth:
  - src/app.module.ts
  - src/main.ts
  - src/core/database/database-pool.helper.ts
  - src/core/database/prisma-client.factory.ts
  - src/modules/product-catalog/repository/product-prisma.service.ts
  - src/modules/user/repository/user-prisma.service.ts
  - .env.example
  - package.json
---

# ADR-0001: Konsolidasi Modular Monolith dengan 9 Database PostgreSQL Terisolasi dan Asymmetric `pg.Pool` Tuning

## Context and Problem Statement

Pada fase awal pengembangan, Larisin dirancang dengan arsitektur *polyrepo microservices* (9+ layanan NestJS terpisah berkomunikasi melalui API Gateway, gRPC, dan broker pesan eksternal). Pada skala tim dan infrastruktur VPS / GCP hemat sumber daya, arsitektur tersebut menimbulkan overhead operasional tinggi: konsumsi RAM berlebih dari banyak proses Node.js, kompleksitas sinkronisasi paket bersama, latensi jaringan antar-service, dan kesulitan debugging transaksi lintas domain bagi *junior developer*.

Di sisi lain, menyatukan seluruh modul ke dalam satu aplikasi Node.js menimbulkan tantangan baru pada lapisan basis data: jika seluruh modul menggunakan konfigurasi default connection pool yang seragam dan terlalu besar, jumlah koneksi PostgreSQL dapat meledak (*connection pool exhaustion* / Error `53300`), sedangkan pool tanpa *warm standby* menyebabkan latensi TCP/TLS cold-start `~200 ms` pada request pertama.

Bagaimana Larisin mencapai kesederhanaan deploy dan latensi ultra-rendah tanpa mengorbankan batas *bounded context* data maupun kestabilan memori PostgreSQL?

---

## Decision Drivers

- **Efisiensi RAM & Infrastruktur**: Mampu berjalan stabil pada satu instance VPS / GCP bersumber daya terbatas dengan satu proses Node.js (NestJS 12 + Fastify) dan satu engine PostgreSQL.
- **Isolasi Bounded Context Data**: Tetap menjaga aturan *Database-per-Domain* (9 database terpisah) agar setiap modul tetap bersih dan siap diekstrak bila skala menuntutnya.
- **Latensi Sub-50ms & Nol Pool Exhaustion**: Menghindari overhead jaringan gRPC/broker untuk komunikasi lokal, menghilangkan cold-start koneksi DB, dan memberi kapasitas pool lebih besar pada modul baca intensif (`product-catalog`).
- **Kecepatan Onboarding & Pemeliharaan**: Satu repositori (`larisin-monolith`), satu siklus build (`npm run build`), dan komunikasi antar modul yang *type-safe* via In-Process Contract (`<MOD>_CONTRACT`) dan `EventEmitter2`.

---

## Considered Options

- **Opsi 1: Mempertahankan Polyrepo Microservices Penuh** — Setiap domain berjalan di repositori dan container Node.js terpisah dengan gRPC, message broker eksternal, dan API Gateway terpisah.
- **Opsi 2: Monolith Klasik dengan Satu Database Tunggal (Shared Schema)** — Seluruh tabel 9 domain digabung ke satu schema Prisma dan satu `pg.Pool`.
- **Opsi 3: Modular Monolith + 9 Database PostgreSQL Terisolasi + Asymmetric `pg.Pool` Helper (`createOptimizedPgPool`)** — Satu runtime NestJS 12 Fastify dengan 9 Prisma 7 Client (`@prisma/adapter-pg`), komunikasi lintas modul melalui In-Process Contract + `EventEmitter2`, serta alokasi pool asimetris berbasis environment variable.

---

## Decision Outcome

Opsi terpilih: **Opsi 3 — Modular Monolith dengan 9 Database PostgreSQL Terisolasi dan Asymmetric `pg.Pool` Tuning**.

Implementasi utamanya dipusatkan pada `src/core/database/database-pool.helper.ts` (`createOptimizedPgPool`) dan `src/core/database/prisma-client.factory.ts` (`attachQueryPerformanceLogger` & `closePrismaAndPool`), dikombinasikan dengan `app.enableShutdownHooks()` di `src/main.ts:104`:

- **Prioritas Resolusi `max` Pool**: `DB_POOL_MAX_<MODULE>` → `DB_POOL_MAX_DEFAULT` → `defaultMax` per modul → fallback `2`.
- **Warm Standby (`min`)**: `DB_POOL_MIN_<MODULE>` → `DB_POOL_MIN_DEFAULT` → `defaultMin` → fallback `1` (dibatasi `<= max`) untuk menghilangkan latensi TCP handshake cold-start.
- **Timeout Standar**: `DB_POOL_IDLE_TIMEOUT_MS=30000` (30 detik) dan `DB_POOL_CONNECTION_TIMEOUT_MS=5000` (5 detik).
- **Alokasi Asimetris Aktual di `.env.example`**: `product-catalog` (`max: 6`), `user` / `order` / `payment` / `vendor` (`max: 3`), dan `chat` / `notification` / `blog` / `review` (`max: 2`). *(Catatan: di kode `review-prisma.service.ts:22`, `defaultMax` adalah `5` namun di-override menjadi `2` oleh `.env.example`).*

### Positive Consequences

- **Efisiensi Operasional Drastis**: Pengurangan drastis jumlah proses Node.js, waktu bootstrap lokal, dan kompleksitas deployment tanpa mengorbankan batas kepemilikan tabel antar domain.
- **Komunikasi Antar Modul Zero-Network**: Pemanggilan lintas domain lewat `IUserContract`, `IVendorContract`, `IOrderContract`, dll. terjadi di dalam memori proses dengan keamanan tipe TypeScript penuh.
- **Terbukti Tangguh pada Load Test**: Terverifikasi mampu melayani `> 25.000` request uji beban Autocannon tanpa *connection pool exhaustion*, dengan throughput `/api/v1/products?limit=10` meningkat `3.7×` dan `/api/v1/regions/provinces` mencapai `1.337 req/s` (lihat [Record Histori Benchmark 2026](../99-history/2026-api-benchmark-pool-tuning-and-monolith-consolidation.md)).
- **Observabilitas & Graceful Shutdown Terpusat**: Seluruh modul otomatis mendapatkan logging `[SLOW QUERY]` (`DB_SLOW_QUERY_THRESHOLD_MS=150`) dan pemutusan koneksi bersih via `closePrismaAndPool()`.

### Negative Consequences

- **Utang Teknis Duplikasi 5× `UserPrismaService` (P1)**: Karena `UserPrismaService` didaftarkan ulang di `providers` pada 5 modul (`UserModule`, `AuthModule`, `AddressModule`, `RegionsModule`, `WishlistModule`), saat ini tercipta **13 `pg.Pool` aktual** dengan total **`38` koneksi max** (dengan `.env.example`, atau `41` tanpa `.env`), bukan 9 pool / 26 koneksi max. Ini wajib direfaktor menjadi satu singleton provider yang di-export.
- **Single Blast Radius Runtime**: Kesalahan unhandled exception (seperti error pada `RedisService.subscriber` yang belum memiliki listener `.on('error')`) atau kebocoran memori di satu modul dapat memengaruhi seluruh proses monolith.
- **Sinkronisasi 9 Prisma Client**: Perintah `npm run prisma:generate` harus membangkitkan 9 client terpisah secara beruntun, dan perubahan skema produksi membutuhkan disiplin migrasi per database (`prisma migrate deploy`).

### Revisit Triggers

Keputusan ini perlu ditinjau ulang (membuat ADR pengganti) apabila salah satu kondisi berikut terjadi:

1. Konsumsi CPU atau memori satu domain spesifik (misalnya `product-catalog` atau `chat` WebSocket) membutuhkan *independent horizontal auto-scaling* yang berbeda jauh dari modul transaksional (`order`/`payment`).
2. Ukuran tim backend melampaui `15–20` engineer aktif sehingga konflik rilis pada satu repositori memperlambat deployment secara signifikan.
3. Total koneksi dari replica monolith horizontal mendekati batas `max_connections` PostgreSQL, yang memicu kebutuhan layer *connection pooling* eksternal seperti PgBouncer di depan PostgreSQL.

---

## Pros and Cons of the Options

### Opsi 1: Polyrepo Microservices Penuh

- **Good**, karena setiap layanan dapat di-scale, di-deploy, dan diisolasi kegagalannya secara independen.
- **Bad**, karena overhead RAM, jaringan gRPC, manajemen broker pesan, dan sinkronisasi library bersama terlalu berat untuk ukuran tim dan target efisiensi infrastruktur saat ini.

### Opsi 2: Monolith Klasik Satu Database Tunggal

- **Good**, karena hanya memerlukan satu schema Prisma, satu `pg.Pool`, dan mendukung SQL `JOIN` lintas entitas secara langsung.
- **Bad**, karena merusak batas *bounded context*, mempermudah terjadinya *tight coupling* antar modul (*spaghetti schema*), dan membuat ekstraksi layanan di masa depan sangat mahal.

### Opsi 3: Modular Monolith + 9 Database + Asymmetric `pg.Pool`

- **Good**, karena menggabungkan kesederhanaan operasi satu proses dengan disiplin isolasi data 9 database dan efisiensi pool asimetris.
- **Bad**, karena membutuhkan disiplin DI NestJS (mencegah duplikasi `*PrismaService`) dan manajemen 9 schema Prisma di dalam satu repositori.

---

## Dokumen Terkait

- [Database Pooling & Performance](../10-data-model/database-pooling-and-performance.md)
- [Arsitektur Platform Core](../00-overview/architecture.md)
- [Platform Security Controls & Tech Debt Backlog](../40-security/security-controls.md)
- [Record Histori Benchmark & Konsolidasi 2026](../99-history/2026-api-benchmark-pool-tuning-and-monolith-consolidation.md)
