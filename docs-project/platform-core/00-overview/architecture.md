---
title: Arsitektur Modular Monolith & Bootstrap Aplikasi
module: platform-core
doc_type: explanation
status: stable
owner: "@platform-eng"
last_reviewed: 2026-11-28
source_of_truth:
  - src/main.ts
  - src/app.module.ts
  - src/app.controller.ts
  - src/app.service.ts
  - src/core/adapters/socket-io.adapter.ts
  - src/core/infrastructure/redis/redis.module.ts
  - src/modules/notification/notification.module.ts
  - src/modules/review/review.module.ts
  - src/modules/vendor/vendor.module.ts
  - package.json
  - .env.example
---

# Arsitektur Modular Monolith & Bootstrap Aplikasi

Dokumen ini menjelaskan arsitektur makro **Larisin Monolith**, urutan *bootstrap* 11 langkah pada `src/main.ts`, susunan modul pada `src/app.module.ts`, mekanisme komunikasi lintas-modul, serta daftar temuan arsitektural aktual di kode sumber.

---

## 1. Filosofi Modular Monolith (Clean Architecture & SoC)

Larisin Monolith menggabungkan kecepatan pengembangan dan efisiensi infrastruktur *single deployable binary* (Node.js 24 + NestJS 12 + Fastify) dengan disiplin isolasi domain ala *microservices*:

1. **Database-per-Module**: Satu mesin PostgreSQL 16 menampung **9 database terisolasi** (`larisin_users` hingga `larisin_chats`). Tidak ada *SQL JOIN* lintas database.
2. **In-Process Contracts (`*_CONTRACT`)**: Komunikasi sinkron lintas modul menggunakan antarmuka TypeScript dan `InjectionToken` NestJS DI, bukan HTTP loopback atau gRPC.
3. **In-Process Domain Events (`EventEmitter2`)**: Komunikasi asinkron menggunakan `EventEmitterModule.forRoot({ wildcard: true })` di `AppModule`.
4. **Shared Cross-Cutting Core (`src/core/**`)**: Seluruh standar respons, filter error, *rate limiting*, manajemen pool database, dan gerbang file terpusat di satu lapisan inti.

---

## 2. Diagram C4 — Container & Component View

### 2.1 C4 Container Diagram

```mermaid
flowchart LR
  subgraph Clients["Aplikasi Klien"]
    B2C["B2C Storefront<br/>(Next.js :3000)"]
    B2B["B2B Admin & Seller<br/>(Module Federation :4000-4002)"]
    Mobile["Mobile App / QA Client"]
  end

  subgraph Monolith["Larisin Monolith (NestJS 12 + Fastify :8010)"]
    HTTP["REST API /api/v1<br/>+ SSE Streams"]
    WS["Socket.IO Server<br/>(/ & /payment)"]
    Core["Core Pipeline<br/>(RateLimit, Validation, Interceptor, Filter)"]
    Mod["14 NestJS Modules<br/>(9 Domain + 5 Sub/Utility Modules)"]
  end

  subgraph Infra["Infrastruktur & Eksternal"]
    PG[("PostgreSQL 16<br/>(9 Dedicated DBs :5433)")]
    Redis[("Redis 7<br/>(Cache, OTP, RateLimit, Presence :6379)")]
    FG["External File Gateway<br/>(MinIO S3 Manager :8001/api/v1)"]
    Midtrans["Midtrans Snap & IRIS<br/>(Pay-In & Payout)"]
    MailFCM["SMTP Mailer & Firebase FCM"]
  end

  Clients --> HTTP
  Clients --> WS
  HTTP --> Core
  WS --> Core
  Core --> Mod
  Mod --> PG
  Mod --> Redis
  Mod --> FG
  Mod --> Midtrans
  Mod --> MailFCM
```

### 2.2 C4 Component Diagram (`src/core/**` & `src/modules/media/`)

```mermaid
flowchart TB
  Main["src/main.ts<br/>(11-Step Bootstrap)"] --> AppMod["src/app.module.ts<br/>(Root DI Graph)"]

  subgraph CoreComponents["src/core/** (31 Berkas Aktif)"]
    Adapters["adapters/socket-io.adapter.ts<br/>(Fastify http.Server Bridge)"]
    Security["security/api-rate-limit.guard.ts<br/>http/client-ip.util.ts"]
    AuthCore["auth/portal-policy.ts<br/>guards/permissions.guard.ts<br/>decorators/current-actor.decorator.ts"]
    HttpPipe["interceptors/ResponseInterceptor.ts<br/>exceptions/GlobalExceptionFilter.ts<br/>exceptions/app.exception.ts<br/>exceptions/error-codes.ts"]
    DbCore["database/database-pool.helper.ts<br/>database/prisma-client.factory.ts"]
    FileCore["infrastructure/file-gateway/*<br/>ports/file-storage.port.ts<br/>validators/safe-storage-url.validator.ts"]
    RedisCore["infrastructure/redis/redis.module.ts"]
    MiscCore["audit/shop-audit.publisher.ts<br/>services/report-exporter.service.ts<br/>utils/pagination.ts<br/>ws/ws-ack.ts"]
  end

  MediaMod["src/modules/media/<br/>(POST /api/v1/media/upload/:context)"]

  Main --> Adapters
  Main --> HttpPipe
  AppMod --> Security
  AppMod --> RedisCore
  AppMod --> MediaMod
  MediaMod --> FileCore
  MediaMod --> AuthCore
```

---

## 3. Urutan Bootstrap 11 Langkah (`src/main.ts`)

Ketika proses Node.js memulai `src/main.ts`, 11 langkah dieksekusi secara deterministik:

| Urutan | Baris Kode | Komponen / Aksi | Detail Implementasi Aktual |
|---:|---|---|---|
| 1 | `L1–L5` | Patch `process.emitWarning` | Menekan peringatan noisy driver `pg` yang mengandung string `'already executing a query'` sebelum modul Nest dimuat. |
| 2 | `L20–L24` | `NestFactory.create` + `FastifyAdapter` | Menginisialisasi `NestFastifyApplication` dengan `new FastifyAdapter({ trustProxy: true })` (kritis agar `request.ip` menghormati reverse proxy) dan opsi `{ rawBody: true }` (untuk verifikasi HMAC webhook). |
| 3 | `L26–L30` | `@fastify/multipart` | Mendaftarkan parser multipart dengan batas global `fileSize: 50 * 1024 * 1024` (50 MB — batas maksimal File Gateway untuk video). |
| 4 | `L32–L34` | `@fastify/cookie` | Mengaktifkan cookie parser dengan `process.env.COOKIE_SECRET` atau fallback hardcoded `'larisin-cookie-secret-2026'`. |
| 5 | `L36` | `app.setGlobalPrefix('api/v1')` | Menempatkan seluruh endpoint REST di bawah `/api/v1` (termasuk `GET /api/v1` dari `AppController`). |
| 6 | `L38–L95` | `app.enableCors(...)` | Menggabungkan **10 origin localhost hardcoded** (`localhost`/`127.0.0.1` pada port `3000`, `3001`, `4000`, `4001`, `4002`) dengan CSV dari 7 variabel env (`CORS_ORIGINS`, `CORS_ORIGIN`, `FRONTEND_URL`, `STOREFRONT_URL`, `SITE_URL`, `B2B_FRONTEND_URL`, `SELLER_CENTER_URL`), `credentials: true`, 10 `allowedHeaders`, dan 6 `exposedHeaders` (`Retry-After`, `X-RateLimit-*`, `X-Trace-Id`, `X-Request-ID`). |
| 7 | `L97` | `ValidationPipe` Global | `new ValidationPipe({ whitelist: true, transform: true })` — otomatis menghapus properti asing pada DTO dan melakukan transformasi tipe. (Catatan: `forbidNonWhitelisted` tidak diaktifkan). |
| 8 | `L98` | `ResponseInterceptor` Global | Membungkus seluruh respons HTTP sukses ke amplop `ApiResponse<T>`, menambah `x-trace-id` & `x-response-time`, serta mem-bypass WS, SSE, `StreamableFile`, dan `Buffer`. |
| 9 | `L99` | `GlobalExceptionFilter` Global | Menangkap seluruh exception HTTP maupun WebSocket ACK, menambahkan `Retry-After` pada `429`, dan menyembunyikan stack trace saat `NODE_ENV=production`. |
| 10 | `L101` | `SocketIoAdapter` | Menjembatani Fastify dengan Socket.IO dengan mengekstrak `fastifyInstance.server` (raw Node `http.Server`), mendukung `allowEIO3: true`, serta mengizinkan semua origin saat `NODE_ENV !== 'production'`. |
| 11 | `L104–L108` | `enableShutdownHooks()` & `listen` | Mengaktifkan graceful shutdown (`SIGTERM`/`SIGINT` → `onModuleDestroy` → `closePrismaAndPool`) lalu mendengarkan di `0.0.0.0` pada `process.env.PORT || 8000` (`.env.example` menyetel `PORT=8010`). |

---

## 4. Peta Modul Root (`src/app.module.ts`)

`AppModule` mengimpor **3 modul infrastruktur** + **14 modul bisnis/utilitas** dan mendaftarkan 1 global guard (`APP_GUARD`):

### 4.1 Infrastruktur & Global Guard

| Komponen di `AppModule` | Scope | Peran |
|---|---|---|
| `ConfigModule.forRoot({ isGlobal: true })` | Global | Memuat variabel `.env` ke `ConfigService` di seluruh modul. |
| `EventEmitterModule.forRoot({ wildcard: true })` | Global | Bus event in-process untuk komunikasi asinkron antar-modul (`order.*`, `payment.*`, `review.*`, dll.). |
| `RedisModule` (`src/core/infrastructure/redis/redis.module.ts`) | `@Global()` | Menyediakan singleton `RedisService` tanpa mengimpor `NotificationModule` (mencegah duplikasi route controller). |
| `{ provide: APP_GUARD, useClass: ApiRateLimitGuard }` | Global HTTP Guard | Rate limiter 4-tier berbasis Redis + FIFO in-memory; **berjalan sebelum route `JwtAuthGuard`**. |

### 4.2 Daftar 14 Modul Bisnis & Utilitas Terdaftar

| # | Modul NestJS | Database Prisma | Dokumen Modul Terkait |
|---:|---|---|---|
| 1 | `AuthModule` | `larisin_users` (via `UserPrismaService` lokal*) | [`user-module`](../../user-module/README.md) |
| 2 | `AddressModule` | `larisin_users` (via `UserPrismaService` lokal*) | [`user-module`](../../user-module/README.md) |
| 3 | `RegionsModule` | `larisin_users` (via `UserPrismaService` lokal*) | [`user-module`](../../user-module/README.md) |
| 4 | `WishlistModule` | `larisin_users` (via `UserPrismaService` lokal*) | [`user-module`](../../user-module/README.md) |
| 5 | `UserModule` | `larisin_users` | [`user-module`](../../user-module/README.md) |
| 6 | `VendorModule` | `larisin_vendors` | [`vendor-module`](../../vendor-module/README.md) |
| 7 | `ProductCatalogModule` | `larisin_products` | [`product-catalog-module`](../../product-catalog-module/README.md) |
| 8 | `OrderModule` | `larisin_orders` | [`order-module`](../../order-module/README.md) |
| 9 | `PaymentModule` | `larisin_payments` | [`payment-module`](../../payment-module/README.md) |
| 10 | `NotificationModule` | `larisin_notifications` | [`notification-module`](../../notification-module/README.md) |
| 11 | `ChatModule` | `larisin_chats` (+ tech debt inject `OrderPrismaService`) | [`chat-module`](../../chat-module/README.md) |
| 12 | `ReviewModule` | `larisin_reviews` | [`review-module`](../../review-module/README.md) |
| 13 | `BlogModule` | `larisin_blogs` | [`blog-module`](../../blog-module/README.md) |
| 14 | `MediaModule` | Stateless (tanpa DB — proxy ke File Gateway) | [`stateless-media-upload-api.md`](../30-api-reference/stateless-media-upload-api.md) |

*(Modul `affiliate-module` masih berstatus `[Planned / RFC v3.0]` dan belum terdaftar di `AppModule`; lihat [`../../affiliate-module/00-overview/architecture-and-vision.md`](../../affiliate-module/00-overview/architecture-and-vision.md)).*

---

## 5. Audit Celah & Utang Teknis Arsitektur Aktual

> [!WARNING] Implementation Note — Temuan Audit Kode pada `src/main.ts`, `src/app.module.ts`, & `src/core/`
> Tim engineering perlu mewaspadai 7 fakta aktual berikut sebelum deployment produksi atau refactoring:
>
> 1. **Ketiadaan `@fastify/helmet` & `@fastify/compress`**: Kedua plugin keamanan header HTTP dan kompresi respons Gzip/Brotli **belum terpasang** di `package.json` maupun `src/main.ts`. Pastikan reverse proxy (Nginx/Cloudflare) menyisipkan security headers & kompresi di layer edge.
> 2. **Duplikasi `ScheduleModule.forRoot()`**: `ScheduleModule.forRoot()` dipanggil dua kali secara terpisah pada `src/modules/review/review.module.ts:24` dan `src/modules/vendor/vendor.module.ts:46`, alih-alih sekali saja di `AppModule`.
> 3. **`ThrottlerModule` Terpisah di `NotificationModule`**: `src/modules/notification/notification.module.ts:18` mengimpor `ThrottlerModule.forRoot([{ ttl: 60_000, limit: 5 }])` secara terpisah di luar `ApiRateLimitGuard` global.
> 4. **Lokasi `RedisService` Masih di Modul Notification**: Meskipun `RedisModule` sudah global di `src/core/infrastructure/redis/redis.module.ts`, kelas `RedisService` fisiknya masih tersimpan di `src/modules/notification/service/redis.service.ts` sehingga menciptakan dependensi arah terbalik dari `core` → `modules/notification`.
> 5. **Direktori Kosong di `src/core/`**: `src/core/config/` dan `src/core/event-bus/` eksis di disk namun kosong (sisa rancangan awal; belum dipakai).
> 6. **Duplikasi 5x `UserPrismaService` Pool**: Modul `Address`, `Auth`, `Regions`, `User`, dan `Wishlist` masing-masing mendaftarkan `UserPrismaService` di array `providers`, menciptakan 5 pool koneksi terpisah ke `larisin_users` (lihat [Database Pooling & Performa](../10-data-model/database-pooling-and-performance.md)).
> 7. **Fallback Secret & CORS Dev di `main.ts` / `SocketIoAdapter`**: `COOKIE_SECRET` memiliki fallback hardcoded `'larisin-cookie-secret-2026'` di `src/main.ts:33`, dan `SocketIoAdapter` mengizinkan semua origin jika `NODE_ENV !== 'production'`. Wajib set `NODE_ENV=production` dan `COOKIE_SECRET` kuat di produksi.

---

## Referensi Silang

- [Glosarium Platform Core](./glossary.md)
- [Request Lifecycle & Error Handling](../20-business-flows/request-lifecycle-and-error-handling.md)
- [Database Pooling & Performa](../10-data-model/database-pooling-and-performance.md)
- [ADR-0001: Modular Monolith & Asymmetric DB Pooling](../90-decisions/ADR-0001-modular-monolith-asymmetric-db-pooling.md)
- [Menambah Modul Baru di Monolith](../50-guides/adding-a-new-monolith-module.md)
