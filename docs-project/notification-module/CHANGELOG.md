---
title: Changelog — Notification Module
module: notification-module
doc_type: changelog
status: stable
owner: "@team-notification"
last_reviewed: 2026-11-27
source_of_truth:
  - src/modules/notification/notification.module.ts
  - src/modules/notification/controller/notification.controller.ts
  - src/modules/notification/controller/otp.controller.ts
  - src/modules/notification/service/notification.service.ts
  - src/modules/notification/service/notification.listener.ts
  - src/modules/notification/service/otp.service.ts
  - src/modules/notification/service/channel-dispatcher.service.ts
  - src/prisma/notification/schema.prisma
---

# Changelog — Notification Module

Seluruh perubahan besar pada arsitektur, kontrak API, katalog event, dan dokumentasi resmi **Notification Module** dicatat pada file ini mengikuti format [Keep a Changelog](https://keepachangelog.com/id/1.0.0/).

---

## [2026.1-LTS] - 2026-11-27

### Added (Dokumentasi & Baseline Audit Terverifikasi Kode)

- Menerbitkan bundel dokumentasi standar industri **40 dokumen** di `docs-project/notification-module/` berbasis struktur Diátaxis + C4 + ADR + History, seluruhnya diverifikasi langsung terhadap kode sumber aktual `larisin-monolith`.
- Mengonsolidasikan **8 file dokumentasi lama** dari `docs/notification-module/`, **7 file rencana migrasi** dari `docs/migration-plans/plan-notif.md` dan `docs/migration-plans/notification-service/01..06`, serta referensi lintas-dokumen (pool database, seeding, rate limiting, brief afiliator, chat-400 fix, fixing-auth, RBAC impact analysis, dan catatan onboarding) ke dalam peta audit [MIGRATION-MAP.md](./MIGRATION-MAP.md).
- Memetakan secara menyeluruh seluruh **6 model Prisma** (`Notification`, `NotificationDelivery`, `NotificationTemplate`, `UserNotificationPreference`, `DeviceToken`, `NotificationDLQ`), **5 enum** termasuk seluruh **34 nilai `NotificationType`**, dan **26 file template `.hbs`** (23 aktif + 3 orphaned: `otp.hbs`, `vendor-order-cancel-requested.hbs`, `vendor-withdrawal-requested.hbs`).
- Mendokumentasikan inventaris lengkap **24 handler method / 27 dekorator `@OnEvent`** pada `NotificationListener` (23 event aktif dipancarkan modul lain + 4 *dormant*: `user.password_reset`, `user.password_reset_requested`, `auth.otp_requested`, `withdrawal.rejected`) beserta **25+ orphan domain events** yang dipancarkan oleh 7 modul saudara namun belum memiliki listener notifikasi.
- Mendokumentasikan seluruh **6 key/channel Redis aktif** milik notifikasi (`notif:idempotency:*`, `notif:live:*`, `otp:lockout:*`, `otp:cooldown:*`, `otp:hourly:*`, `otp:data:*`) serta menjelaskan batas infrastruktur `RedisModule` (`@Global()`) yang me-provide `src/modules/notification/service/redis.service.ts` berisi method/key milik `ChatModule`.
- Menambahkan 6 Architecture Decision Records (`ADR-0001` sampai `ADR-0006`) di [90-decisions/README.md](./90-decisions/README.md) dan 3 catatan riwayat audit & migrasi di [99-history/README.md](./99-history/README.md).

### Changed (Koreksi Spesifikasi Terhadap Realitas Monolith)

- Menyelaraskan spesifikasi jaringan dari desain layanan terpisah lama menjadi **Larisin Modular Monolith** pada `PORT=8010` (fallback `8000`) dengan global prefix `/api/v1` dan NestJS 12 (Fastify Adapter) + Prisma Client v7 (`@prisma/adapter-pg`, `DB_POOL_MAX_NOTIFICATION=2`).
- Mengganti klaim antrean eksternal dan gateway lama dengan fakta implementasi aktual: konsumsi event in-process via `EventEmitter2`, pemanggilan OTP sinkron langsung melalui ekspor `OtpService` (tanpa `NOTIFICATION_CONTRACT`), dan pengiriman non-blocking via `setImmediate()`.
- Menghapus klaim fitur yang belum atau tidak pernah diimplementasikan di monolith: tidak ada WebSocket `NotificationGateway`, tidak ada SSE `GET /stream`, tidak ada `RetryScheduler` cron job, tidak ada endpoint `/api/v1/admin/notifications/*`, dan tidak ada cache Redis `notif:unread:*` / `notif:prefs:*` / `notif:tokens:*`.
- Memperbaiki teks rusak akibat skrip migrasi massal lama pada dokumentasi legacy (penggantian string otomatis yang keliru menyebut nama library/arsitektur fiktif).

### Security & Quality Audit Findings (Didokumentasikan Secara Transparan)

- **P0 — Wrong-Recipient Email Leak (`order.new_seller` & `suborder.cancel_requested`)**: Payload event dari `ParentOrderService` tidak menyertakan `vendorEmail` tetapi menyertakan `customerEmail`, sehingga fallback `overrideEmail` di `NotificationListener.notify()` mengirimkan email pesanan/pembatalan penjual ke alamat email pembeli.
- **P0 — Mass Assignment pada `PUT /api/v1/notifications/preferences`**: `NotificationController.updatePreferences()` menerima `@Body() body: any` tanpa DTO `class-validator` dan menyebarkannya langsung ke Prisma `upsert`.
- **P0 — Unguarded Plaintext OTP Logging**: `OtpService.sendOtp()` pada baris 111 selalu mencetak kode OTP 6-digit plaintext ke stdout logger tanpa pengecekan `NODE_ENV !== 'production'`, serta menyimpan teks OTP plaintext di kolom `notifications.body` dengan `userId: 'unregistered'`.
- **P0 — Hardcoded Fallback Secret Keys**: `OTP_SECRET_SALT` (`larisin-security-otp-salt-2026`) dan `INTERNAL_SERVICE_KEY` (`larisin-internal-secret-2026`) menggunakan nilai fallback statis bila env tidak diset.
- **P1 — Silent Fake-Success Push FCM**: Firebase Admin SDK tidak pernah diinisialisasi di aplikasi monolith (`getApps().length === 0`), namun `PushService.send()` mengembalikan `{ sent: tokens.length, failed: 0 }` sehingga `NotificationDelivery` tercatat `SENT` meskipun tidak ada push yang terkirim.
- **P1 — Seller In-App Notifications Tersembunyi (`userId = shopId`)**: Event seller menyimpan `notifications.userId` menggunakan `shopId`, padahal `GET /api/v1/notifications` melakukan filter menggunakan `req.user.userId` dari JWT.
- **P1 — Payload & Template Defects**: Event `payment.*` dan `vendor.withdrawal_requested` tidak mengirim alamat email sehingga kanal `EMAIL` selalu berstatus `SKIPPED`; `parent-order.service.ts:4301` mengirim `totalAmount` alih-alih `amount` (menyebabkan teks `RpNaN`); `payment.refund_processed` tidak mengirim `userId` (tersimpan pada `userId = 'system'`); dan dual-emit `withdrawal.completed` + `vendor.withdrawal_success` memicu race condition TOCTOU `P2002`.
- **P1 — Delivery & Retry Gaps**: Tidak ada `RetryScheduler` cron untuk memanggil `retryDelivery()`, terdapat bug off-by-one pada `handleDeliveryFailure()` (membaca `delivery.attemptCount` sebelum increment), kanal `SMS`/`WHATSAPP` macet di status `SENDING`, dan `EmailService` memiliki bug `secure: this.driver === 'resend'` serta override `SMTP_PASS` oleh API key driver lain.
- **P2 — Zero Automated Test Coverage**: Belum ada satu pun file `*.spec.ts` di `src/modules/notification/` (target perbaikan didokumentasikan di [50-guides/testing.md](./50-guides/testing.md)).
