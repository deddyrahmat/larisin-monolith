---
title: Peta Audit & Migrasi Dokumentasi Lama (Migration Map)
module: notification-module
doc_type: migration-map
status: stable
owner: "@team-notification"
last_reviewed: 2026-11-27
source_of_truth:
  - src/modules/notification/notification.module.ts
  - src/modules/notification/controller/notification.controller.ts
  - src/modules/notification/controller/otp.controller.ts
  - src/modules/notification/service/notification.listener.ts
  - src/modules/notification/service/notification.service.ts
  - src/modules/notification/service/otp.service.ts
  - src/modules/notification/service/redis.service.ts
  - src/core/database/database-pool.helper.ts
  - src/prisma/notification/schema.prisma
---

# Peta Audit & Migrasi Dokumentasi Lama (Migration Map)

Dokumen ini merupakan peta audit hidup (*living audit map*) yang melacak seluruh **27 kelompok/file dokumentasi lama** di direktori `docs/` yang menyinggung atau merancang `NotificationModule` (dahulu direncanakan sebagai layanan mandiri), lalu memetakannya ke dokumen kanonik baru di `docs-project/notification-module/`.

Folder lama `docs/` **tidak dihapus atau dimodifikasi** demi menjaga jejak historis repositori, namun seluruh referensi aktif bagi tim Engineering, QA, Frontend, Mobile, dan Security kini berpusat secara eksklusif di `docs-project/notification-module/`.

---

## 1. Pembersihan Artefak Skrip Migrasi Lama (`update_docs.py`)

Saat repositori dipindahkan dari rancangan layanan terpisah ke `larisin-monolith`, beberapa dokumen di `docs/` sempat diproses oleh skrip pencarian-penggantian massal (*bulk string replacement*). Proses tersebut menimbulkan artefak korup pada teks lama yang harus **dihapus total** dari spesifikasi baru:

- Penggantian kata yang salah konteks sehingga memunculkan frasa non-eksisten (misalnya frasa broker pesan atau nama paket NestJS yang tidak pernah ada di ekosistem Node.js maupun di `package.json`).
- Klaim komponen rancangan awal yang tidak pernah dibawa ke monolith: port layanan terpisah, message broker eksternal, API gateway terpisah, WebSocket `NotificationGateway`, SSE `GET /stream`, `RetryScheduler` cron, endpoint admin `/api/v1/admin/notifications/*`, antarmuka `NOTIFICATION_CONTRACT`, dan tiga key cache Redis (`notif:unread:*`, `notif:prefs:*`, `notif:tokens:*`).
- Perbedaan versi stack: dokumen lama masih merujuk versi framework dan library shared polyrepo lama, sedangkan monolith aktual menggunakan **NestJS 12 (Fastify Adapter)**, **TypeScript 6**, **Prisma Client v7 (`@prisma/adapter-pg`)**, dan utilitas inti di `src/core/`.

Seluruh 40 dokumen pada `docs-project/notification-module/` telah ditulis ulang dari nol berdasarkan pembacaan langsung kode sumber (*100% code-verified*).

---

## 2. Tabel Audit Konsolidasi 27 Kelompok Dokumen Lama

### 2.1 Dokumentasi Inti Lama `docs/notification-module/` (8 File)

| # | Dokumen Sumber Lama (`docs/`) | Status Audit | Dokumen Kanonik Baru (`docs-project/notification-module/`) | Catatan Audit & Perubahan Kritis |
|---|---|---|---|---|
| 1 | `docs/notification-module/README.md` | **Dikonsolidasi & Diperbarui** | [README.md](./README.md) | Menghapus referensi port terpisah, broker eksternal, SSE/WebSocket aktif, dan teks hasil replace massal. Diganti spesifikasi aktual `PORT=8010`, 2 controller/10 route, 6 model Prisma, dan 26 file `.hbs`. |
| 2 | `docs/notification-module/00-brief-and-overview.md` | **Dikonsolidasi & Diperbarui** | [00-overview/architecture.md](./00-overview/architecture.md), [90-decisions/ADR-0002](./90-decisions/ADR-0002-eventemitter2-single-listener-replacing-kafka-consumers.md), [90-decisions/ADR-0006](./90-decisions/ADR-0006-polling-and-on-demand-inbox-vs-realtime-gateway.md) | Memisahkan visi historis dari arsitektur aktual monolith. Mendokumentasikan realitas absennya WebSocket/SSE, batas `RedisModule`, dan 4 dead sub-module (`ChannelModule`, `EmailModule`, `PushModule`, `InAppModule`). |
| 3 | `docs/notification-module/01-database-schema.md` | **Dikonsolidasi & Diperbarui** | [10-data-model/erd-and-data-dictionary.md](./10-data-model/erd-and-data-dictionary.md), [10-data-model/redis-keys-and-pubsub.md](./10-data-model/redis-keys-and-pubsub.md) | Diverifikasi ulang terhadap `src/prisma/notification/schema.prisma`: tepat 6 model, 5 enum (34 `NotificationType`), pool `DB_POOL_MAX_NOTIFICATION=2`, utang skema (`NotificationTemplate.type @unique`), serta membantah 3 key cache Redis yang tidak ada. |
| 4 | `docs/notification-module/02-notification-catalog.md` | **Dikonsolidasi & Diperbarui** | [20-business-flows/cross-module-notification-catalog.md](./20-business-flows/cross-module-notification-catalog.md), [99-history/2026-cross-module-orphan-events-and-payload-gaps.md](./99-history/2026-cross-module-orphan-events-and-payload-gaps.md) | Dibandingkan 1-lawan-1 terhadap `NotificationListener` (24 methods / 27 `@OnEvent`: 23 aktif + 4 dormant) dan seluruh `.emit()` di `src/modules/*`. Mengungkap 25+ orphan events dan 3 file `.hbs` yang tidak terpakai. |
| 5 | `docs/notification-module/03-business-flows.md` | **Dipecah & Diperbarui** | Seluruh 6 file di `20-business-flows/` ([Event Ingestion](./20-business-flows/event-ingestion-and-idempotent-dispatch.md), [OTP](./20-business-flows/otp-lifecycle-and-rate-limiting.md), [Multi-Channel](./20-business-flows/multi-channel-delivery-and-templates.md), [Inbox](./20-business-flows/notification-inbox-and-unread-sync.md), [Preferences](./20-business-flows/preferences-and-device-tokens.md), [Catalog](./20-business-flows/cross-module-notification-catalog.md)) | Dipecah menjadi 6 dokumen alur bisnis 7-seksi. Menambahkan alur `OtpService` (yang belum ada di dokumen lama), temuan bug `setImmediate()` tanpa retry cron, bug fallback email penjual, dan push FCM fake-success. |
| 6 | `docs/notification-module/04-api-reference.md` | **Dipecah & Diperbarui** | [30-api-reference/README.md](./30-api-reference/README.md), [user-notifications-and-devices.md](./30-api-reference/user-notifications-and-devices.md), [internal-otp-api.md](./30-api-reference/internal-otp-api.md), [error-codes.md](./30-api-reference/error-codes.md), [internal-di-and-events.md](./30-api-reference/internal-di-and-events.md) | Menghapus endpoint fiktif (`GET /stream`, `DELETE /devices/:token`, `POST /api/v1/admin/notifications/*`, `GET /admin/dlq`). Mendokumentasikan 10 route aktual termasuk `OtpController` dan amplop standar `ResponseInterceptor`/`GlobalExceptionFilter`. |
| 7 | `docs/notification-module/05-implementation-guide.md` | **Dipecah & Diperbarui** | [50-guides/local-setup-and-configuration.md](./50-guides/local-setup-and-configuration.md), [adding-a-new-notification-type.md](./50-guides/adding-a-new-notification-type.md), [integrating-otp-and-channels.md](./50-guides/integrating-otp-and-channels.md), [testing.md](./50-guides/testing.md), [common-pitfalls.md](./50-guides/common-pitfalls.md) | Menghapus kode contoh boilerplate lama yang sudah usang. Diganti panduan aktual berbasis 5-driver strategy Nodemailer, Handlebars 3-tier fallback, `node:test`, dan daftar pitfall nyata dari kode produksi. |
| 8 | `docs/notification-module/06-migration-guide.md` | **Diarsipkan ke History** | [99-history/2026-monolith-migration-notification-service.md](./99-history/2026-monolith-migration-notification-service.md) | Catatan refactor pemindahan `MailService` lama dari modul user ke modul notifikasi dirangkum sebagai sejarah migrasi. |

### 2.2 Rencana Migrasi Monolith `docs/migration-plans/` (7 File)

| # | Dokumen Sumber Lama (`docs/`) | Status Audit | Dokumen Kanonik Baru (`docs-project/notification-module/`) | Catatan Audit & Perubahan Kritis |
|---|---|---|---|---|
| 9 | `docs/migration-plans/plan-notif.md` | **Diarsipkan & Diverifikasi** | [99-history/2026-monolith-migration-notification-service.md](./99-history/2026-monolith-migration-notification-service.md) | Blueprint awal penggabungan ke monolith; status realisasi akhir diverifikasi ulang (termasuk tidak jadinya `NOTIFICATION_CONTRACT`). |
| 10 | `docs/migration-plans/notification-service/01-overview.md` | **Diarsipkan & Diverifikasi** | [00-overview/architecture.md](./00-overview/architecture.md), [99-history/2026-monolith-migration-notification-service.md](./99-history/2026-monolith-migration-notification-service.md) | Mengonfirmasi migrasi skema Prisma ke `src/prisma/notification/schema.prisma` dan output `@prisma/client-notification`. |
| 11 | `docs/migration-plans/notification-service/02-core-notification-and-device.md` | **Diarsipkan & Diverifikasi** | [20-business-flows/notification-inbox-and-unread-sync.md](./20-business-flows/notification-inbox-and-unread-sync.md), [20-business-flows/preferences-and-device-tokens.md](./20-business-flows/preferences-and-device-tokens.md) | Mencatat bahwa `DeviceService.registerToken()` terduplikasi dengan `NotificationService.registerDeviceToken()` dan `DELETE /devices/:token` belum dipindahkan. |
| 12 | `docs/migration-plans/notification-service/03-channel-dispatcher.md` | **Diarsipkan & Diverifikasi** | [20-business-flows/multi-channel-delivery-and-templates.md](./20-business-flows/multi-channel-delivery-and-templates.md), [90-decisions/ADR-0003](./90-decisions/ADR-0003-five-driver-strategy-mailer-and-handlebars-templates.md), [90-decisions/ADR-0005](./90-decisions/ADR-0005-in-process-setimmediate-dispatch-and-dlq-schema-readiness.md) | Mengonfirmasi implementasi 5-driver strategy dan `setImmediate()`, serta mencatat belum adanya `RetryScheduler` dan inisialisasi Firebase Admin SDK. |
| 13 | `docs/migration-plans/notification-service/04-otp-module.md` | **Diarsipkan & Diverifikasi** | [20-business-flows/otp-lifecycle-and-rate-limiting.md](./20-business-flows/otp-lifecycle-and-rate-limiting.md), [30-api-reference/internal-otp-api.md](./30-api-reference/internal-otp-api.md), [90-decisions/ADR-0004](./90-decisions/ADR-0004-redis-backed-otp-security-engine.md) | Mengonfirmasi `OtpService` + `OtpController` (`InternalAuthGuard`, `ThrottlerGuard`) serta 6 nilai `OtpPurpose` (termasuk `CRITICAL_OPERATION`). |
| 14 | `docs/migration-plans/notification-service/05-consumers-to-listeners.md` | **Diarsipkan & Diverifikasi** | [20-business-flows/event-ingestion-and-idempotent-dispatch.md](./20-business-flows/event-ingestion-and-idempotent-dispatch.md), [90-decisions/ADR-0002](./90-decisions/ADR-0002-eventemitter2-single-listener-replacing-kafka-consumers.md) | Mengonfirmasi penggabungan seluruh consumer menjadi satu kelas `NotificationListener` berisi 24 methods / 27 `@OnEvent`, sekaligus mengungkap 4 listener dormant. |
| 15 | `docs/migration-plans/notification-service/06-module-wiring.md` | **Diarsipkan & Diverifikasi** | [00-overview/architecture.md](./00-overview/architecture.md), [90-decisions/ADR-0001](./90-decisions/ADR-0001-direct-otp-service-di-and-missing-notification-contract.md) | Memverifikasi `forwardRef(() => AuthModule)`, `ThrottlerModule.forRoot([{ ttl: 60_000, limit: 5 }])`, `exports: [OtpService]`, dan isolasi `RedisModule`. |

### 2.3 Referensi Lintas-Modul, Operasi, Keamanan & Blueprint Lama (12 Kelompok)

| # | Dokumen Sumber Lama (`docs/`) | Status Audit | Dokumen Kanonik Baru (`docs-project/notification-module/`) | Catatan Audit & Perubahan Kritis |
|---|---|---|---|---|
| 16 | `docs/DATABASE_POOL_DAN_OPTIMASI_PERFORMA.md` | **Direferensikan & Diverifikasi** | [10-data-model/erd-and-data-dictionary.md](./10-data-model/erd-and-data-dictionary.md), [40-security/data-privacy-and-operations.md](./40-security/data-privacy-and-operations.md) | Diverifikasi terhadap `src/core/database/database-pool.helper.ts` & `NotificationPrismaService`: `DB_POOL_MAX_NOTIFICATION=2`, `defaultMin=1`, idle timeout 30s, slow-query logger aktif. |
| 17 | `docs/SEEDING_AND_MASTER_DATA_GUIDE.md` | **Direferensikan & Diverifikasi** | [10-data-model/erd-and-data-dictionary.md](./10-data-model/erd-and-data-dictionary.md), [50-guides/local-setup-and-configuration.md](./50-guides/local-setup-and-configuration.md) | Mengonfirmasi **0 script seeder** untuk DB `larisin_notifications`; tabel `notification_templates` kosong secara default dan sistem memakai fallback file `.hbs`. |
| 18 | `docs/SECURITY_RATE_LIMITING_2026.md` | **Direferensikan & Diverifikasi** | [40-security/security-controls.md](./40-security/security-controls.md), [20-business-flows/otp-lifecycle-and-rate-limiting.md](./20-business-flows/otp-lifecycle-and-rate-limiting.md) | Memverifikasi `ApiRateLimitGuard` global + `ThrottlerGuard` (5 req/60s di `OtpController`) + 3 lapis pembatasan Redis di `OtpService` (cooldown 60s, 5/jam, lockout 900s). |
| 19 | `docs/affiliate-program-2026/briefs/brief-1-pendaftaran-afiliator/01-brief-backend.md` | **Dicatat Sebagai Backlog Masa Depan** | [20-business-flows/cross-module-notification-catalog.md](./20-business-flows/cross-module-notification-catalog.md), [50-guides/adding-a-new-notification-type.md](./50-guides/adding-a-new-notification-type.md) | Fitur notifikasi afiliator belum diimplementasikan di `NotificationType` maupun `NotificationListener`; dicatat sebagai kebutuhan ekstensi mendatang. |
| 20 | `docs/fix-plans/chat-400-bug/01-backend-fix-plan.md` | **Diverifikasi & Diklarifikasi** | [00-overview/architecture.md](./00-overview/architecture.md), [10-data-model/redis-keys-and-pubsub.md](./10-data-model/redis-keys-and-pubsub.md) | Menjelaskan sejarah mengapa method kehadiran & unread Chat (`online:*`, `unread_rooms:*`, `typing:*`) masih berada di file `src/modules/notification/service/redis.service.ts` dan dipisah via `RedisModule`. |
| 21 | `docs/fix-plans/fixing-auth/*` (terutama `04-critical-operations-step-up-otp.md` & `03-backend-clean-architecture.md`) | **Dikonsolidasi & Diverifikasi** | [20-business-flows/otp-lifecycle-and-rate-limiting.md](./20-business-flows/otp-lifecycle-and-rate-limiting.md), [30-api-reference/internal-di-and-events.md](./30-api-reference/internal-di-and-events.md) | Memverifikasi penambahan `OtpPurpose.CRITICAL_OPERATION`, perbaikan Self-DoS pada `resendOtp()`, dan integrasi langsung `OtpService` dari `AuthModule` & `VendorModule`. |
| 22 | `docs/rbac-redesign/03-impact-analysis.md` | **Diverifikasi** | [40-security/permission-catalog.md](./40-security/permission-catalog.md) | Mengonfirmasi dampak 0 permission RBAC pada `NotificationModule` karena seluruh 7 endpoint user berbasis kepemilikan `req.user.userId` dan 3 endpoint OTP memakai `InternalAuthGuard`. |
| 23 | `docs/perbaikan-microservice/*` | **Diarsipkan (Obsolete untuk Monolith)** | [99-history/2026-monolith-migration-notification-service.md](./99-history/2026-monolith-migration-notification-service.md) | Seluruh fase pemisahan Docker, registry privat, dan gateway eksternal tidak lagi berlaku pada arsitektur modular monolith. |
| 24 | `docs/polyrepo-guide/*` | **Diarsipkan (Obsolete untuk Monolith)** | [30-api-reference/README.md](./30-api-reference/README.md), [99-history/2026-monolith-migration-notification-service.md](./99-history/2026-monolith-migration-notification-service.md) | Hanya standar amplop respons API (`06-standardized-api-response.md`) yang relevan dan telah dipindahkan ke `ResponseInterceptor` & `GlobalExceptionFilter` di `src/core/`. |
| 25 | `docs/onboarding/README.md` | **Diperbarui Jalur Onboarding** | [README.md](./README.md), [50-guides/local-setup-and-configuration.md](./50-guides/local-setup-and-configuration.md) | Mengarahkan developer baru ke alur setup monolith tunggal (`pnpm run start:dev` di port `8010`). |
| 26 | `docs/new-service-guide/*` | **Diarsipkan (Obsolete untuk Monolith)** | [50-guides/adding-a-new-notification-type.md](./50-guides/adding-a-new-notification-type.md) | Pola pembuatan layanan mikro terpisah digantikan pola penambahan fitur di dalam modul monolith. |
| 27 | Referensi Lintas-Modul Lama (mis. `docs/order-module/02-business-flows.md` catatan `useUnreadNotificationCount` & `docs/review-module/02-business-flows.md`) | **Diverifikasi & Diluruskan** | [20-business-flows/notification-inbox-and-unread-sync.md](./20-business-flows/notification-inbox-and-unread-sync.md), [60-frontend-integration/b2b-notification-center-ui.md](./60-frontend-integration/b2b-notification-center-ui.md), [20-business-flows/cross-module-notification-catalog.md](./20-business-flows/cross-module-notification-catalog.md) | Meluruskan bahwa hook `useUnreadNotificationCount` bergantung pada polling REST (bukan WebSocket) dan event `review.reminder`/`review.created` dari modul ulasan hingga kini berstatus **orphan** (belum ada listener di `NotificationListener`). |

---

## 3. Cara Menjaga Sinkronisasi Dokumentasi

Setiap kali tim melakukan perubahan pada `src/modules/notification/`, `src/prisma/notification/schema.prisma`, atau `templates/email/`:

1. Perbarui dokumen terdampak di `docs-project/notification-module/` pada Pull Request yang sama.
2. Pastikan seluruh path pada frontmatter `source_of_truth` tetap valid di repositori.
3. Catat perubahan kontrak, perbaikan bug P0/P1, atau penambahan `NotificationType` pada [CHANGELOG.md](./CHANGELOG.md).
4. Jika membuat keputusan arsitektur baru (misalnya menambah `NotificationGateway`, mengaktifkan BullMQ/retry cron, atau memperkenalkan `NOTIFICATION_CONTRACT`), tambahkan ADR baru di [90-decisions/README.md](./90-decisions/README.md).
