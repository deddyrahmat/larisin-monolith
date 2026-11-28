---
title: Notification Module & Multi-Channel Delivery Engine
module: notification-module
doc_type: module-index
status: stable
owner: "@team-notification"
last_reviewed: 2026-11-27
source_of_truth:
  - src/main.ts
  - src/app.module.ts
  - src/core/infrastructure/redis/redis.module.ts
  - src/core/database/database-pool.helper.ts
  - src/modules/notification/notification.module.ts
  - src/modules/notification/controller/notification.controller.ts
  - src/modules/notification/controller/otp.controller.ts
  - src/modules/notification/service/notification.service.ts
  - src/modules/notification/service/notification.listener.ts
  - src/modules/notification/service/otp.service.ts
  - src/modules/notification/service/channel-dispatcher.service.ts
  - src/modules/notification/service/redis.service.ts
  - src/prisma/notification/schema.prisma
---

# Notification Module & Multi-Channel Delivery Engine

> **Versi Dokumen**: 2026.1-LTS | **Standar Industri**: E-Commerce Enterprise 2026 (Modular Monolith)
> **Subsystem**: `src/modules/notification/` + `templates/email/` (26 file `.hbs`)
> **Base Rute**: `/api/v1/notifications` dan `/api/v1/notifications/otp` | **Port Server**: `PORT=8010` (`.env.example`, fallback `8000` di `src/main.ts`)
> **Database**: PostgreSQL Dedicated DB `larisin_notifications` (`NOTIFICATION_DATABASE_URL`, Prisma Schema `src/prisma/notification/schema.prisma`)

---

## 1. Ringkasan Eksekutif

**Notification Module** adalah mesin pengiriman notifikasi terpusat dan mesin keamanan OTP (*One-Time Password*) di dalam **Larisin Monolith**. Modul ini menerima domain event asinkron dari modul lain melalui `EventEmitter2` (in-process) maupun pemanggilan sinkron langsung ke `OtpService` melalui NestJS Dependency Injection (DI), kemudian mengoordinasikan deduplikasi idempoten berbasis Redis, pemfilteran preferensi pengguna, pencatatan riwayat kotak masuk (*inbox*) di PostgreSQL, serta pengiriman multi-kanal (*Email*, *Push FCM*, dan *In-App*).

Mengikuti prinsip **Clean Architecture** dan **Separation of Concerns (SoC)**, modul ini berfungsi murni sebagai *downstream consumer* dan *delivery engine*. Modul ini tidak memiliki logika bisnis pesanan, pembayaran, dompet vendor, atau identitas akun, tidak memancarkan domain event baru, dan tidak memiliki peran admin atau izin RBAC tersendiri.

> [!WARNING] Implementation Note: Kondisi Aktual Produksi (Code-Verified 2026)
> Dokumentasi ini 100% terverifikasi langsung terhadap kode sumber aktual. Beberapa komponen yang direncanakan pada era microservice lama **tidak diimplementasikan** di monolith saat ini (tidak ada WebSocket `NotificationGateway`, tidak ada SSE `GET /stream`, tidak ada `RetryScheduler` cron, tidak ada endpoint `/api/v1/admin/notifications/*`, dan Firebase Admin SDK belum pernah diinisialisasi). Selain itu terdapat sejumlah temuan audit keamanan dan payload kritis (seperti mass-assignment di `PUT /preferences`, log OTP plaintext tanpa guard environment, dan kesalahan fallback email penjual ke pembeli pada event order tertentu) yang dijelaskan transparan pada dokumen terkait.

---

## 2. Cakupan Sub-Domain (Bounded Context)

Modul ini memayungi 5 komponen fungsional utama di dalam satu NestJS module (`NotificationModule`):

```mermaid
flowchart TD
    subgraph Producers ["Upstream Domain Modules (In-Process)"]
        AUTH["Auth & User Module<br/>(Direct DI OtpService + 3 Active Events)"]
        VENDOR["Vendor Module<br/>(Direct DI OtpService + 9 Active Events)"]
        ORDER["Order Module<br/>(6 Active Events)"]
        PAYMENT["Payment Module<br/>(4 Active Events)"]
    end

    subgraph NotifModule ["Notification Module (Bounded Context)"]
        LISTENER["NotificationListener<br/>(24 Methods / 27 @OnEvent: 23 Aktif, 4 Dormant)"]
        OTP["OtpService & OtpController<br/>(CSPRNG 6-Digit, SHA-256, Cooldown, Lockout)"]
        CORE["NotificationService<br/>(Idempotency, Preference Filter, Inbox CRUD)"]
        DISP["ChannelDispatcherService<br/>(setImmediate Async Dispatch & DLQ Write)"]
        EMAIL["EmailService + EmailTemplateService<br/>(5-Driver Strategy + 26 .hbs Templates)"]
        PUSH["PushService + DeviceService<br/>(FCM Client & Token Registry)"]
        INAPP["InAppService<br/>(Redis Pub/Sub notif:live:userId)"]
    end

    CLIENT["B2C Storefront / B2B Portal / Mobile App"] -->|"HTTPS /api/v1/notifications/* (JWT)"| CORE
    INTERNAL["Internal Callers"] -->|"HTTPS /api/v1/notifications/otp/* (InternalAuthGuard)"| OTP
    AUTH -->|"Direct DI OtpService"| OTP
    VENDOR -->|"Direct DI OtpService"| OTP
    AUTH -->|"EventEmitter2"| LISTENER
    VENDOR -->|"EventEmitter2"| LISTENER
    ORDER -->|"EventEmitter2"| LISTENER
    PAYMENT -->|"EventEmitter2"| LISTENER

    LISTENER --> CORE
    OTP --> CORE
    CORE --> DISP
    DISP --> EMAIL
    DISP --> PUSH
    DISP --> INAPP

    CORE -->|"Prisma 7 (@prisma/adapter-pg)"| PG[("PostgreSQL 16<br/>DB: larisin_notifications")]
    OTP -->|"ioredis (via Global RedisModule)"| REDIS[("Redis DB 0")]
    CORE -->|"ioredis (Idempotency)"| REDIS
    INAPP -->|"Redis PUBLISH"| REDIS
```

| Komponen | Path Kode Sumber | Tanggung Jawab Utama |
|---|---|---|
| **Event Ingestion** | `src/modules/notification/service/notification.listener.ts` | Menerima 24 handler method / 27 dekorator `@OnEvent` (23 event aktif dipancarkan modul lain, 4 *dormant*) dan meneruskannya ke `NotificationService.createAndDispatch()`. |
| **OTP Engine** | `src/modules/notification/service/otp.service.ts` & `controller/otp.controller.ts` | Pembangkitan OTP 6-digit CSPRNG, hashing SHA-256 + salt, validasi `timingSafeEqual`, cooldown 60s, kuota 5/jam, lockout 15 menit, diekspor via DI (`exports: [OtpService]`) dan endpoint internal `/notifications/otp/*`. |
| **Core Inbox & Preferences** | `src/modules/notification/service/notification.service.ts` & `controller/notification.controller.ts` | Deduplikasi Redis 24 jam, pemfilteran preferensi pengguna, manajemen inbox (`GET /`, `GET /unread-count`, `PATCH /:id/read`, `PATCH /read-all`), preferensi (`GET/PUT /preferences`), dan registrasi token perangkat (`POST /devices`). |
| **Multi-Channel Dispatcher** | `src/modules/notification/service/channel-dispatcher.service.ts` | Membuat baris `NotificationDelivery` per kanal lalu memproses pengiriman non-blocking via `setImmediate()` ke `EmailService`, `PushService`, atau `InAppService`, serta mencatat kegagalan ke `NotificationDLQ`. |
| **Channel Providers & Templates** | `src/modules/notification/service/channels/{email,push,in-app}/` & `templates/email/` | 5-driver strategy Nodemailer (`smtp`, `resend`, `brevo`, `sendgrid`, `console`), renderer Handlebars 3-tier fallback (DB → `.hbs` → inline HTML) dengan 15 custom helpers, client FCM (uninitialized), dan Redis Pub/Sub `notif:live:{userId}`. |

---

## 3. Spesifikasi Teknis Aktual (Code-Verified)

```yaml
Subsystem: Notification Module & Multi-Channel Delivery Engine
Framework: NestJS 12 (Fastify Adapter) + TypeScript 6
Package Manager: pnpm
Test Runner: Node.js Native Test Runner (npx tsx --test) — 0 file *.spec.ts saat ini
Port HTTP: PORT=8010 (.env.example) | Fallback 8000 (src/main.ts)
Global Prefix: /api/v1
Controllers & Routes:
  - NotificationController (/api/v1/notifications): 7 routes (JwtAuthGuard)
  - OtpController (/api/v1/notifications/otp): 3 routes (InternalAuthGuard + ThrottlerGuard 5 req/60s)
  - Total: 2 controllers / 10 routes
Database: PostgreSQL 16 (Dedicated DB: larisin_notifications)
Database Env & Pool: NOTIFICATION_DATABASE_URL (DB_POOL_MAX_NOTIFICATION=2, defaultMin=1)
ORM: Prisma Client v7 (@prisma/adapter-pg, output: @prisma/client-notification)
Prisma Models (6): Notification, NotificationDelivery, NotificationTemplate, UserNotificationPreference, DeviceToken, NotificationDLQ
Prisma Enums (5): NotificationType (34 values), NotificationCategory (5), NotificationChannel (5), NotificationPriority (3), DeliveryStatus (7)
Email Templates: 26 file .hbs (base.hbs + 2 partials + 20 active templates + 3 orphaned templates)
Event Listeners: 24 handler methods / 27 @OnEvent decorators di NotificationListener (23 aktif + 4 dormant)
Emitted Domain Events: 0 (pure downstream consumer)
Scheduled Cron Jobs: 0 (tidak ada RetryScheduler)
RBAC Permissions: 0 (tidak ada endpoint admin / @Permissions)
Inter-Module Communication:
  - Synchronous Export: OtpService (langsung via NestJS DI ke AuthModule & VendorModule; TIDAK ada NOTIFICATION_CONTRACT)
  - Asynchronous Input: EventEmitter2 (wildcard: true)
  - Global Infrastructure Note: RedisService berada di src/modules/notification/service/redis.service.ts tetapi disediakan secara @Global() oleh RedisModule
Standard Response: ResponseInterceptor & GlobalExceptionFilter
```

---

## 4. Quickstart 5 Menit untuk Junior Developer

Jika Anda baru bergabung dan ingin menjalankan serta menguji `NotificationModule` secara lokal:

1. Salin `.env.example` ke `.env`, pastikan PostgreSQL (`localhost:5433`) dan Redis (`localhost:6379`) aktif, lalu pastikan variabel berikut terisi:
   - `NOTIFICATION_DATABASE_URL="postgresql://postgres:postgres@localhost:5433/larisin_notifications?schema=public"`
   - `MAIL_DRIVER="console"` (agar email tercetak aman di terminal tanpa kredensial SMTP eksternal)
   - `INTERNAL_SERVICE_KEY="larisin-internal-secret-2026"`
   - `OTP_SECRET_SALT="ubah-dengan-secret-acak-lokal"`
2. Jalankan instalasi dependensi, generate Prisma Client, push schema notifikasi, dan jalankan server pengembangan:

```bash
cd larisin-monolith
pnpm install
pnpm run prisma:generate
npx prisma db push --schema=src/prisma/notification/schema.prisma
pnpm run start:dev
```

3. Uji kirim OTP internal dengan `curl` (pada mode non-production, respons mengembalikan `data.devOtp` dan log terminal mencetak email console):

```bash
curl -s -X POST http://localhost:8010/api/v1/notifications/otp/send \
  -H "Content-Type: application/json" \
  -H "x-internal-key: larisin-internal-secret-2026" \
  -d '{"identifier":"junior.dev@larisin.local","purpose":"REGISTRATION","name":"Junior Dev"}'
```

Panduan lengkap instalasi Windows PowerShell, konfigurasi driver SMTP/Resend/Brevo/SendGrid, dan pemecahan masalah tersedia di [50-guides/local-setup-and-configuration.md](./50-guides/local-setup-and-configuration.md).

---

## 5. Panduan Jalur Membaca (Reader Pathways)

Pilih jalur baca sesuai peran Anda agar efisien:

- **Backend & Junior Developer**:
  1. [00-overview/architecture.md](./00-overview/architecture.md) dan [00-overview/glossary.md](./00-overview/glossary.md) untuk memahami arsitektur, batas `RedisModule`, dan istilah inti.
  2. [10-data-model/erd-and-data-dictionary.md](./10-data-model/erd-and-data-dictionary.md) dan [10-data-model/redis-keys-and-pubsub.md](./10-data-model/redis-keys-and-pubsub.md) untuk skema PostgreSQL dan seluruh key Redis.
  3. [20-business-flows/event-ingestion-and-idempotent-dispatch.md](./20-business-flows/event-ingestion-and-idempotent-dispatch.md) → [20-business-flows/cross-module-notification-catalog.md](./20-business-flows/cross-module-notification-catalog.md).
  4. [50-guides/adding-a-new-notification-type.md](./50-guides/adding-a-new-notification-type.md) dan [50-guides/common-pitfalls.md](./50-guides/common-pitfalls.md) sebelum mengubah kode.

- **Frontend & Mobile Developer**:
  1. [30-api-reference/README.md](./30-api-reference/README.md) dan [30-api-reference/user-notifications-and-devices.md](./30-api-reference/user-notifications-and-devices.md) untuk kontrak REST inbox, preferensi, dan token perangkat.
  2. [20-business-flows/notification-inbox-and-unread-sync.md](./20-business-flows/notification-inbox-and-unread-sync.md) untuk memahami mengapa real-time WebSocket/SSE belum tersedia dan bug path `/api/notifications/:id/read` di B2B.
  3. Panduan spesifik klien: [60-frontend-integration/b2b-notification-center-ui.md](./60-frontend-integration/b2b-notification-center-ui.md), [60-frontend-integration/b2c-storefront-and-realtime-gap.md](./60-frontend-integration/b2c-storefront-and-realtime-gap.md), dan [60-frontend-integration/mobile-notification-and-push-integration.md](./60-frontend-integration/mobile-notification-and-push-integration.md).

- **QA & Automated Tester**:
  1. Seluruh skenario edge case dan race condition di [20-business-flows/](./20-business-flows/event-ingestion-and-idempotent-dispatch.md) (terutama [OTP Lifecycle](./20-business-flows/otp-lifecycle-and-rate-limiting.md) dan [Multi-Channel Delivery](./20-business-flows/multi-channel-delivery-and-templates.md)).
  2. Daftar error code aktual di [30-api-reference/error-codes.md](./30-api-reference/error-codes.md).
  3. Matriks pengujian dan template test di [50-guides/testing.md](./50-guides/testing.md).

- **Security Engineer, SRE & Tech Lead**:
  1. [40-security/permission-catalog.md](./40-security/permission-catalog.md), [40-security/security-controls.md](./40-security/security-controls.md), dan [40-security/data-privacy-and-operations.md](./40-security/data-privacy-and-operations.md) (temuan P0/P1, UU PDP, dan runbook).
  2. Seluruh catatan keputusan arsitektur di [90-decisions/README.md](./90-decisions/README.md).
  3. Audit riwayat migrasi dan bug di [99-history/README.md](./99-history/README.md).

---

## 6. Indeks Dokumen Lengkap (40 Dokumen)

### Root & Audit Migrasi

| Dokumen | Tipe | Ringkasan Isi |
|---|---|---|
| [README.md](./README.md) | `module-index` | Halaman indeks utama modul, spesifikasi code-verified, quickstart, dan peta navigasi. |
| [CHANGELOG.md](./CHANGELOG.md) | `changelog` | Log perubahan spesifikasi dan baseline audit dokumentasi `2026.1-LTS`. |
| [MIGRATION-MAP.md](./MIGRATION-MAP.md) | `migration-map` | Peta audit konsolidasi 27 kelompok dokumen lama dari `docs/` ke `docs-project/notification-module/`. |

### 00-overview (Arsitektur & Istilah)

| Dokumen | Tipe | Ringkasan Isi |
|---|---|---|
| [00-overview/architecture.md](./00-overview/architecture.md) | `explanation` | Diagram C4, pipeline HTTP & `EventEmitter2`, batas `RedisModule`, failure-mode, dan matriks komunikasi lintas modul. |
| [00-overview/glossary.md](./00-overview/glossary.md) | `reference` | Glosarium 26+ istilah domain, kriptografi OTP, template, dan artefak arsitektur notifikasi. |

### 10-data-model (Database & Redis)

| Dokumen | Tipe | Ringkasan Isi |
|---|---|---|
| [10-data-model/erd-and-data-dictionary.md](./10-data-model/erd-and-data-dictionary.md) | `reference` | ERD Mermaid lengkap, kamus 6 model & 5 enum (34 `NotificationType`), pool DB, PII UU PDP, dan utang skema. |
| [10-data-model/redis-keys-and-pubsub.md](./10-data-model/redis-keys-and-pubsub.md) | `reference` | Spesifikasi 6 key/channel Redis aktif, key Chat yang menumpang di `RedisService`, dan klarifikasi 3 key lama yang tidak ada. |

### 20-business-flows (Alur Bisnis End-to-End)

| Dokumen | Tipe | Ringkasan Isi |
|---|---|---|
| [20-business-flows/event-ingestion-and-idempotent-dispatch.md](./20-business-flows/event-ingestion-and-idempotent-dispatch.md) | `explanation` | Alur `EventEmitter2` → `NotificationListener` → deduplikasi Redis → Prisma → `ChannelDispatcherService` + bug payload P0/P1. |
| [20-business-flows/otp-lifecycle-and-rate-limiting.md](./20-business-flows/otp-lifecycle-and-rate-limiting.md) | `explanation` | Siklus hidup OTP (send, verify, resend), CSPRNG, SHA-256, 6 `OtpPurpose`, lockout 15 menit, dan temuan audit keamanan OTP. |
| [20-business-flows/multi-channel-delivery-and-templates.md](./20-business-flows/multi-channel-delivery-and-templates.md) | `explanation` | 5-driver Email strategy, Handlebars 3-tier fallback & 15 helper, Push FCM fake-success, In-App Pub/Sub, SMS/WA stub, dan DLQ. |
| [20-business-flows/notification-inbox-and-unread-sync.md](./20-business-flows/notification-inbox-and-unread-sync.md) | `explanation` | Alur inbox pengguna, unread count, mark-as-read, ketiadaan real-time gateway, dan bug path B2B / `shopId` seller. |
| [20-business-flows/preferences-and-device-tokens.md](./20-business-flows/preferences-and-device-tokens.md) | `explanation` | Preferensi auto-upsert 15 boolean, kerentanan mass-assignment `PUT /preferences`, filter kanal, dan manajemen `DeviceToken`. |
| [20-business-flows/cross-module-notification-catalog.md](./20-business-flows/cross-module-notification-catalog.md) | `explanation` | Katalog induk 34 `NotificationType`, 24 handler / 27 `@OnEvent` (23 aktif + 4 dormant), dan 25+ orphan domain events lintas 7 modul. |

### 30-api-reference (Kontrak HTTP, DI & Events)

| Dokumen | Tipe | Ringkasan Isi |
|---|---|---|
| [30-api-reference/README.md](./30-api-reference/README.md) | `reference` | Konvensi base URL, amplop respons standar (`ResponseInterceptor` & `GlobalExceptionFilter`), autentikasi, dan rate limiting. |
| [30-api-reference/user-notifications-and-devices.md](./30-api-reference/user-notifications-and-devices.md) | `reference` | Spesifikasi lengkap 7 endpoint `NotificationController` (`/api/v1/notifications/*`). |
| [30-api-reference/internal-otp-api.md](./30-api-reference/internal-otp-api.md) | `reference` | Spesifikasi lengkap 3 endpoint internal `OtpController` (`/api/v1/notifications/otp/*`). |
| [30-api-reference/error-codes.md](./30-api-reference/error-codes.md) | `reference` | Katalog lengkap kode error HTTP & domain (`OTP_*`, `NOT_FOUND`, `UNAUTHORIZED`, Prisma 500, Throttler 429). |
| [30-api-reference/internal-di-and-events.md](./30-api-reference/internal-di-and-events.md) | `reference` | Kontrak sinkron DI `OtpService` (6 service pemanggil) dan kontrak skema payload `EventEmitter2`. |

### 40-security (Keamanan, Privasi & Operasi)

| Dokumen | Tipe | Ringkasan Isi |
|---|---|---|
| [40-security/permission-catalog.md](./40-security/permission-catalog.md) | `reference` | Pemetaan guard (`JwtAuthGuard`, `InternalAuthGuard`, `ThrottlerGuard`) dan dokumentasi 0 permission RBAC saat ini. |
| [40-security/security-controls.md](./40-security/security-controls.md) | `explanation` | Kontrol kriptografi OTP, rate limit, mitigasi Self-DoS, dan daftar temuan kerentanan P0/P1 beserta rekomendasi remediasi. |
| [40-security/data-privacy-and-operations.md](./40-security/data-privacy-and-operations.md) | `explanation` | Klasifikasi PII UU PDP, retensi data, SLO, observability, dan runbook insiden operasional (SMTP/Redis/DLQ). |

### 50-guides (Panduan Praktis Developer)

| Dokumen | Tipe | Ringkasan Isi |
|---|---|---|
| [50-guides/local-setup-and-configuration.md](./50-guides/local-setup-and-configuration.md) | `how-to` | Setup PostgreSQL, Redis, variabel `.env`, dan pengujian driver email lokal di Windows/Linux. |
| [50-guides/adding-a-new-notification-type.md](./50-guides/adding-a-new-notification-type.md) | `how-to` | Checklist langkah demi langkah menambah `NotificationType`, template `.hbs`, subject default, dan handler `@OnEvent`. |
| [50-guides/integrating-otp-and-channels.md](./50-guides/integrating-otp-and-channels.md) | `how-to` | Cara mengintegrasikan `OtpService` dari modul domain lain serta mengaktifkan SMTP produksi dan Firebase Admin SDK. |
| [50-guides/testing.md](./50-guides/testing.md) | `how-to` | Strategi unit & integration testing menggunakan `node:test` + `tsx --test` untuk menutup gap 0 file `.spec.ts`. |
| [50-guides/common-pitfalls.md](./50-guides/common-pitfalls.md) | `how-to` | Kumpulan jebakan umum (impor `NotificationModule` untuk `RedisService`, fallback `customerEmail`, HTML-escape subject, dll.). |

### 60-frontend-integration (Integrasi Web & Mobile)

| Dokumen | Tipe | Ringkasan Isi |
|---|---|---|
| [60-frontend-integration/b2b-notification-center-ui.md](./60-frontend-integration/b2b-notification-center-ui.md) | `how-to` | Integrasi Seller Center / Admin Portal B2B, strategi polling, dan perbaikan bug URL `/api/notifications/:id/read`. |
| [60-frontend-integration/b2c-storefront-and-realtime-gap.md](./60-frontend-integration/b2c-storefront-and-realtime-gap.md) | `how-to` | Integrasi B2C Storefront, penanganan unread badge berbasis polling/focus-refetch, dan celah real-time saat ini. |
| [60-frontend-integration/mobile-notification-and-push-integration.md](./60-frontend-integration/mobile-notification-and-push-integration.md) | `how-to` | Registrasi FCM token (`POST /devices`), deep-link `actionUrl`, dan kesiapan klien terhadap status fake-success push backend. |

### 90-decisions (Architecture Decision Records)

| Dokumen | Tipe | Ringkasan Isi |
|---|---|---|
| [90-decisions/README.md](./90-decisions/README.md) | `adr-index` | Indeks seluruh Architecture Decision Records (ADR) modul notifikasi. |
| [90-decisions/ADR-0001-direct-otp-service-di-and-missing-notification-contract.md](./90-decisions/ADR-0001-direct-otp-service-di-and-missing-notification-contract.md) | `adr` | Ekspor langsung `OtpService` via DI tanpa `NOTIFICATION_CONTRACT`. |
| [90-decisions/ADR-0002-eventemitter2-single-listener-replacing-kafka-consumers.md](./90-decisions/ADR-0002-eventemitter2-single-listener-replacing-kafka-consumers.md) | `adr` | Konsolidasi seluruh event consumer lama ke satu `NotificationListener` berbasis `EventEmitter2`. |
| [90-decisions/ADR-0003-five-driver-strategy-mailer-and-handlebars-templates.md](./90-decisions/ADR-0003-five-driver-strategy-mailer-and-handlebars-templates.md) | `adr` | Strategi 5-driver Nodemailer dan arsitektur template Handlebars 3-tier fallback. |
| [90-decisions/ADR-0004-redis-backed-otp-security-engine.md](./90-decisions/ADR-0004-redis-backed-otp-security-engine.md) | `adr` | Desain mesin OTP berbasis Redis (CSPRNG, SHA-256, `timingSafeEqual`, cooldown, lockout). |
| [90-decisions/ADR-0005-in-process-setimmediate-dispatch-and-dlq-schema-readiness.md](./90-decisions/ADR-0005-in-process-setimmediate-dispatch-and-dlq-schema-readiness.md) | `adr` | Pengiriman asinkron `setImmediate()` dan kesiapan skema `NotificationDLQ` tanpa worker queue eksternal. |
| [90-decisions/ADR-0006-polling-and-on-demand-inbox-vs-realtime-gateway.md](./90-decisions/ADR-0006-polling-and-on-demand-inbox-vs-realtime-gateway.md) | `adr` | Trade-off inbox berbasis REST polling vs belum adanya WebSocket/SSE gateway. |

### 99-history (Riwayat Migrasi & Audit)

| Dokumen | Tipe | Ringkasan Isi |
|---|---|---|
| [99-history/README.md](./99-history/README.md) | `history-index` | Indeks catatan historis migrasi dan temuan audit modul notifikasi. |
| [99-history/2026-monolith-migration-notification-service.md](./99-history/2026-monolith-migration-notification-service.md) | `history` | Catatan migrasi dari layanan terpisah menjadi `NotificationModule` di dalam `larisin-monolith`. |
| [99-history/2026-notification-security-and-delivery-audit.md](./99-history/2026-notification-security-and-delivery-audit.md) | `history` | Baseline audit keamanan (mass-assignment, OTP plaintext log, fallback salt) dan bug pengiriman (FCM/SMTP/DLQ). |
| [99-history/2026-cross-module-orphan-events-and-payload-gaps.md](./99-history/2026-cross-module-orphan-events-and-payload-gaps.md) | `history` | Audit menyeluruh payload mismatch (`vendorEmail`, `totalAmount`, `userId`) dan 23+ orphan domain events. |
