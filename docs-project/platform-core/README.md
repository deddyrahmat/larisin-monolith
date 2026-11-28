---
title: Platform Core & Infrastruktur Modular Monolith (Indeks Modul)
module: platform-core
doc_type: module-index
status: stable
owner: "@platform-eng"
last_reviewed: 2026-11-28
source_of_truth:
  - src/main.ts
  - src/app.module.ts
  - src/app.controller.ts
  - src/app.service.ts
  - src/core/database/database-pool.helper.ts
  - src/core/database/prisma-client.factory.ts
  - src/core/interceptors/ResponseInterceptor.ts
  - src/core/exceptions/GlobalExceptionFilter.ts
  - src/core/exceptions/error-codes.ts
  - src/core/security/api-rate-limit.guard.ts
  - src/modules/media/media.controller.ts
  - scripts/seed/run-all.ts
  - scripts/push-schemas.mjs
  - infra-monolith/docker-compose.yml
  - package.json
  - .env.example
---

# Platform Core & Infrastruktur Larisin Modular Monolith

> **Versi**: 2026.1-LTS | **Status**: Aktif & Terverifikasi Kode (*Code-Verified*) | **Pemilik**: `@platform-eng`

Direktori `platform-core/` adalah **Single Source of Truth (SSOT)** untuk fondasi lintas modul (*cross-cutting infrastructure*) pada **Larisin Monolith**. Modul ini mencakup *bootstrap* aplikasi (`src/main.ts`, `src/app.module.ts`), 31 berkas pustaka inti di `src/core/**`, modul *stateless media upload* (`src/modules/media/`), 15 skrip otomasi *seeding* & migrasi di `scripts/`, serta orkestrasi container lokal (`Dockerfile`, `docker-entrypoint.sh`, `infra-monolith/docker-compose.yml`).

---

## Ringkasan Eksekutif & Batas Kewenangan

`platform-core` tidak menyimpan entitas bisnis seperti produk atau pesanan; tugasnya adalah menjamin **konsistensi kontrak API, isolasi database, keamanan perimeter, keandalan upload media, dan ergonomika developer** di seluruh 9 modul domain aktif serta modul yang sedang direncanakan (`affiliate-module`).

```mermaid
flowchart TB
  Client["Klien Web & Mobile<br/>(B2C Storefront, B2B Seller/Admin, Mobile)"]

  subgraph CoreLayer["Platform Core (src/main.ts + src/core/** + src/modules/media/)"]
    Fastify["Fastify HTTP + SocketIoAdapter<br/>(trustProxy, Multipart 50MB, Cookie, CORS)"]
    RateLimit["ApiRateLimitGuard (APP_GUARD)<br/>(4-Tier Redis + FIFO In-Memory)"]
    Pipeline["ValidationPipe + ResponseInterceptor + GlobalExceptionFilter<br/>(ApiResponse Envelope, 51 ErrorCode, x-trace-id)"]
    MediaGW["MediaModule + FileGatewayModule<br/>(Magic-Byte, Dimension Check, Chunked Video)"]
    DbInfra["Database Pool Helper + Prisma Factory<br/>(Asymmetric pg.Pool + Slow Query Profiler + Graceful Shutdown)"]
    RedisCore["Global RedisModule<br/>(Singleton ioredis Client)"]
  end

  subgraph DomainModules["9 Modul Domain Aktif (Database-per-Module)"]
    M1["user-module<br/>(larisin_users)"]
    M2["vendor-module<br/>(larisin_vendors)"]
    M3["product-catalog-module<br/>(larisin_products)"]
    M4["order-module<br/>(larisin_orders)"]
    M5["payment-module<br/>(larisin_payments)"]
    M6["notification-module<br/>(larisin_notifications)"]
    M7["chat-module<br/>(larisin_chats)"]
    M8["review-module<br/>(larisin_reviews)"]
    M9["blog-module<br/>(larisin_blogs)"]
  end

  Planned["affiliate-module (Planned / RFC v3.0)<br/>(Belum Diimplementasikan di src/)"]

  Client --> Fastify
  Fastify --> RateLimit
  RateLimit --> Pipeline
  Pipeline --> MediaGW
  Pipeline --> DomainModules
  DomainModules --> DbInfra
  DomainModules --> RedisCore
  DomainModules -.-> Planned
```

---

## Spesifikasi Teknis Terverifikasi Kode

```yaml
runtime:
  framework: "NestJS 12 (@nestjs/core ^12.0.1) + FastifyAdapter (@nestjs/platform-fastify ^12.0.3)"
  language: "TypeScript 6.0.2 (ESM: type=module)"
  node_runtime: "Node.js 24 LTS Slim (Dockerfile)"
  orm_driver: "Prisma 7.8.0 + @prisma/adapter-pg ^7.10.0 + pg ^8.23.0"
  default_port:
    env_example: 8010
    docker_compose: 8010
    main_ts_fallback: 8000
  global_prefix: "/api/v1"
architecture:
  nestjs_root_modules: 14 # Auth, Address, Regions, User, Vendor, ProductCatalog, Payment, Order, Notification, Blog, Review, Chat, Wishlist, Media
  infra_root_modules: 3   # ConfigModule(global), EventEmitterModule(wildcard:true), RedisModule(global)
  dedicated_databases: 9  # larisin_{users,vendors,products,orders,payments,notifications,blogs,reviews,chats}
  error_codes_total: 51   # src/core/exceptions/error-codes.ts
  app_exception_subclasses: 10
  rate_limit_tiers: 4     # auth_sensitive(25), transactional_write(30), mutation(90), public_read(240) / 60s
  media_upload_rate_limit: "15 req / 60s per user (Redis + 10k FIFO fallback)"
tooling_and_testing:
  seeder_scripts: 7       # seed-{user,user-regions,vendor,product,order,review,blog}.ts
  intentionally_clean_dbs: 3 # larisin_payments, larisin_chats, larisin_notifications
  existing_unit_specs: 5  # node:test (.spec.ts)
  linter: "oxlint --type-aware src/ test/"
```

> [!WARNING] Implementation Note — Fakta Teknis Penting pada Kode Aktual
> Sebelum menyalin angka atau konfigurasi ke environment produksi, perhatikan 3 temuan terverifikasi berikut:
>
> 1. **Perbedaan Port Default**: `.env.example` dan `infra-monolith/docker-compose.yml` memakai `PORT=8010`, sedangkan fallback di `src/main.ts:106` adalah `8000`. Jika `.env` belum dibuat, server akan berjalan di port `8000` (berbeda dari dokumentasi Docker `8010`).
> 2. **Duplikasi 5x `UserPrismaService` Pool**: `UserPrismaService` didaftarkan ulang sebagai provider lokal di 5 modul (`AddressModule`, `AuthModule`, `RegionsModule`, `UserModule`, `WishlistModule`), sehingga pada runtime tercipta **13 instance `pg.Pool`** (maksimal 38 koneksi) alih-alih 9 pool (maksimal 26 koneksi). Detail lengkap di [Database Pooling & Performa](./10-data-model/database-pooling-and-performance.md).
> 3. **Audit Drift Seeding**: Terdapat 9 catatan ketidaksesuaian lintas-skrip pada `scripts/seed/*` (termasuk format ID produk `prd_v001_001` vs `prd_v1_001`). Detail lengkap di [Seeding & Master Data](./10-data-model/seeding-and-master-data.md).

---

## Quickstart 5 Menit (Fresh Bootstrap Lokal)

Langkah tercepat untuk menyalakan infrastruktur PostgreSQL (9 database), Redis, mendorong skema Prisma, mengisi master data, dan menjalankan API Larisin Monolith:

```bash
# 1. Salin template environment lokal (PORT=8010, Postgres port 5433)
cp .env.example .env

# 2. Nyalakan PostgreSQL 16 (port 5433) & Redis 7 (port 6379) via Docker
docker compose -f infra-monolith/docker-compose.yml up -d postgres redis

# 3. Install dependensi & generate 9 Prisma Client (otomatis via postinstall)
npm install --legacy-peer-deps

# 4. Sinkronkan 9 skema Prisma ke PostgreSQL
node scripts/push-schemas.mjs

# 5. Isi Master Data baseline (7 skrip seeder, ~25-40 detik)
npm run seed

# 6. Jalankan server pengembangan (hot-reload)
npm run start:dev
```

Verifikasi aplikasi hidup:

```bash
curl http://localhost:8010/api/v1
```

Respons standar yang diharapkan (dibungkus `ResponseInterceptor`):

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": "Hello World!",
  "error": null,
  "meta": {
    "timestamp": "2026-11-28T09:00:00.000Z",
    "path": "/api/v1",
    "requestId": "req-1",
    "durationMs": 2
  }
}
```

Untuk panduan langkah demi langkah lengkap termasuk mode full-Docker (`AUTO_MIGRATE=true`, `AUTO_SEED=true`) dan troubleshooting Windows PowerShell, lihat [Fresh Bootstrap & Docker Seeding](./20-business-flows/fresh-bootstrap-and-docker-seeding.md).

---

## Peta Baca Berdasarkan Peran (*Role-Based Reading Map*)

| Peran | Urutan Baca yang Disarankan |
|---|---|
| **Junior Backend Developer (Hari Pertama)** | 1. [Arsitektur Modular Monolith](./00-overview/architecture.md) → 2. [Onboarding Junior Developer](./50-guides/junior-developer-onboarding.md) → 3. [Fresh Bootstrap & Seeding](./20-business-flows/fresh-bootstrap-and-docker-seeding.md) → 4. [Common Pitfalls](./50-guides/common-pitfalls.md) |
| **Senior Backend / Feature Developer** | 1. [Request Lifecycle & Error Handling](./20-business-flows/request-lifecycle-and-error-handling.md) → 2. [Standar API & 51 ErrorCode](./30-api-reference/README.md) → 3. [Menambah Modul Baru](./50-guides/adding-a-new-monolith-module.md) → 4. [Testing & Scripts](./50-guides/testing-and-scripts-reference.md) |
| **Frontend (B2C / B2B) & Mobile Engineer** | 1. [Standar API & Envelope](./30-api-reference/README.md) → 2. [Stateless Media Upload API](./30-api-reference/stateless-media-upload-api.md) → 3. [Universal Media & API Client Standards](./60-frontend-integration/universal-media-and-api-client-standards.md) |
| **DevOps / SRE / Platform Engineer** | 1. [Database Pooling & Performa](./10-data-model/database-pooling-and-performance.md) → 2. [Rate Limiting & Cyber Defense](./40-security/rate-limiting-and-cyber-defense.md) → 3. [Incident Response & Operations](./40-security/incident-response-and-operations.md) → 4. [ADR Index](./90-decisions/README.md) |
| **QA Engineer / Tester** | 1. [Seeding & Master Data (Akun QA & Voucher)](./10-data-model/seeding-and-master-data.md) → 2. [Fresh Bootstrap & Midtrans Demo](./20-business-flows/fresh-bootstrap-and-docker-seeding.md) |

---

## Indeks Lengkap Dokumentasi `platform-core/` (26 Berkas)

### Root Modul

| Berkas | Tipe | Ringkasan |
|---|---|---|
| [`README.md`](./README.md) | Module Index | Indeks utama, ringkasan arsitektur, quickstart 5 menit, dan peta baca peran |
| [`CHANGELOG.md`](./CHANGELOG.md) | Changelog | Riwayat konsolidasi spesifikasi `platform-core` (`2026.1-LTS`) |
| [`MIGRATION-MAP.md`](./MIGRATION-MAP.md) | Migration Map | Akuntansi master 270/270 berkas legacy `docs/` dan peta deduplikasi 9 klaster duplikat |

### `00-overview/` — Konsep & Glosarium

| Berkas | Tipe | Ringkasan |
|---|---|---|
| [`architecture.md`](./00-overview/architecture.md) | Explanation | Diagram C4, 11 langkah bootstrap `main.ts`, peta 14 modul `app.module.ts`, dan audit celah arsitektur |
| [`glossary.md`](./00-overview/glossary.md) | Reference | 30+ istilah rekayasa platform-wide (Modular Monolith, Asymmetric Pooling, Magic-Byte, Portal Segregation) |

### `10-data-model/` — Infrastruktur Data & Seeding

| Berkas | Tipe | Ringkasan |
|---|---|---|
| [`database-pooling-and-performance.md`](./10-data-model/database-pooling-and-performance.md) | Reference | Formula pool asimetris 9 DB, audit duplikasi 5x `UserPrismaService`, rumus Cloud SQL, & slow query profiler |
| [`seeding-and-master-data.md`](./10-data-model/seeding-and-master-data.md) | Reference | Pipeline 7 skrip seed + 3 DB bersih, akun QA, voucher, Unsplash CDN, 5 resep ekstensi, & 9 catatan bug kode |

### `20-business-flows/` — Alur Eksekusi End-to-End

| Berkas | Tipe | Ringkasan |
|---|---|---|
| [`request-lifecycle-and-error-handling.md`](./20-business-flows/request-lifecycle-and-error-handling.md) | Explanation | Siklus hidup HTTP & WebSocket (Fastify → Rate Limit → Guards → Pipes → Interceptor/Exception Filter) |
| [`media-upload-and-file-gateway-pipeline.md`](./20-business-flows/media-upload-and-file-gateway-pipeline.md) | Explanation | Pipeline upload media (stream limit, magic-byte, polyglot, dimensi, rate limiter, auto-chunked video) |
| [`fresh-bootstrap-and-docker-seeding.md`](./20-business-flows/fresh-bootstrap-and-docker-seeding.md) | Explanation | Alur bootstrap nol-ke-jalan (Docker vs lokal), verifikasi Midtrans Sandbox, dan troubleshooting |

### `30-api-reference/` — Kontrak API & Envelope

| Berkas | Tipe | Ringkasan |
|---|---|---|
| [`README.md`](./30-api-reference/README.md) | Reference | SSOT amplop `ApiResponse<T>` & `ErrorResponse`, tabel 51 `ErrorCode`, 10 `AppException`, header standar, & paginasi |
| [`stateless-media-upload-api.md`](./30-api-reference/stateless-media-upload-api.md) | Reference | Spesifikasi REST `POST /api/v1/media/upload/:context`, 5 konteks upload, & 5 kebijakan `VENDOR_SHOP_MEDIA_POLICIES` |
| [`external-file-gateway-api.md`](./30-api-reference/external-file-gateway-api.md) | Reference | Referensi 10 endpoint eksternal File Gateway MinIO (`:8001/api/v1`), 7 token modul, & audit `FileGatewayAdapter` |

### `40-security/` — Keamanan & Operasi Insiden

| Berkas | Tipe | Ringkasan |
|---|---|---|
| [`rate-limiting-and-cyber-defense.md`](./40-security/rate-limiting-and-cyber-defense.md) | Reference | Pertahanan 3 lapis (Edge, `ApiRateLimitGuard` 4-tier, Domain limiters), IP spoofing defense, & konfigurasi env |
| [`security-controls.md`](./40-security/security-controls.md) | Reference | Kontrol keamanan inti (`portal-policy`, `safe-storage-url`, `PermissionsGuard`, cookie, CORS, & audit celah) |
| [`incident-response-and-operations.md`](./40-security/incident-response-and-operations.md) | How-To | Runbook operasional insiden (DB pool exhaustion, Redis failover, File Gateway outage, rollback, post-mortem) |

### `50-guides/` — Panduan Praktis Developer

| Berkas | Tipe | Ringkasan |
|---|---|---|
| [`junior-developer-onboarding.md`](./50-guides/junior-developer-onboarding.md) | How-To | Jalur belajar terstruktur bagi developer baru (Clean Architecture, Prisma, REST, RBAC, PR checklist) |
| [`adding-a-new-monolith-module.md`](./50-guides/adding-a-new-monolith-module.md) | How-To | Panduan langkah demi langkah membuat modul domain baru lengkap dengan Prisma DB, Contract, & Event |
| [`testing-and-scripts-reference.md`](./50-guides/testing-and-scripts-reference.md) | Reference | Katalog lengkap `npm` scripts, 5 file unit test `node:test`, dan 15 skrip di `scripts/` |
| [`common-pitfalls.md`](./50-guides/common-pitfalls.md) | How-To | 10+ anti-pattern & jebakan umum Modular Monolith beserta contoh kode salah vs benar |

### `60-frontend-integration/` — Standar Integrasi Klien

| Berkas | Tipe | Ringkasan |
|---|---|---|
| [`universal-media-and-api-client-standards.md`](./60-frontend-integration/universal-media-and-api-client-standards.md) | How-To | Standar integrasi media upload, parsing `ApiResponse`, penanganan `429 Retry-After`, & migrasi B2C/B2B |

### `90-decisions/` & `99-history/` — ADR & Arsip Historis

| Berkas | Tipe | Ringkasan |
|---|---|---|
| [`90-decisions/README.md`](./90-decisions/README.md) | ADR Index | Indeks keputusan arsitektur lintas platform |
| [`ADR-0001-modular-monolith-asymmetric-db-pooling.md`](./90-decisions/ADR-0001-modular-monolith-asymmetric-db-pooling.md) | ADR | Keputusan pola Modular Monolith + Database-per-Module + Asymmetric Pooling |
| [`ADR-0002-three-layer-rate-limiting-and-external-file-gateway.md`](./90-decisions/ADR-0002-three-layer-rate-limiting-and-external-file-gateway.md) | ADR | Keputusan rate limiting 3 lapis dan delegasi object storage ke File Gateway eksternal |
| [`99-history/README.md`](./99-history/README.md) | History Index | Indeks catatan audit historis platform |
| [`2026-api-benchmark-pool-tuning-and-monolith-consolidation.md`](./99-history/2026-api-benchmark-pool-tuning-and-monolith-consolidation.md) | History | Ringkasan historis benchmark API, pool tuning, dan konsolidasi dari microservices ke monolith |

---

## Tautan ke Modul Domain Lainnya

- **9 Modul Domain Aktif**: [`user-module`](../user-module/README.md) · [`vendor-module`](../vendor-module/README.md) · [`product-catalog-module`](../product-catalog-module/README.md) · [`order-module`](../order-module/README.md) · [`payment-module`](../payment-module/README.md) · [`notification-module`](../notification-module/README.md) · [`chat-module`](../chat-module/README.md) · [`review-module`](../review-module/README.md) · [`blog-module`](../blog-module/README.md)
- **Modul Terencana (*Planned / RFC v3.0*)**: [`affiliate-module`](../affiliate-module/README.md)
- **Induk Dokumentasi**: [`docs-project/README.md`](../README.md) · [`CONTRIBUTING-DOCS.md`](../CONTRIBUTING-DOCS.md)
