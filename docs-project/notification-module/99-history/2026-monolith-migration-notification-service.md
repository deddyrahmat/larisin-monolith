---
title: "Histori 2026: Migrasi Notification Service ke Larisin Modular Monolith & Post-Mortem Sign-Off"
module: notification-module
doc_type: history
status: stable
owner: "@team-notification"
last_reviewed: 2026-11-27
source_of_truth:
  - src/modules/notification/notification.module.ts
  - src/modules/notification/service/notification.listener.ts
  - src/modules/notification/service/redis.service.ts
  - src/modules/notification/service/channels/channel.module.ts
  - src/modules/notification/service/channels/email/email.module.ts
  - src/modules/notification/service/channels/push/push.module.ts
  - src/modules/notification/service/channels/in-app/in-app.module.ts
  - src/prisma/notification/schema.prisma
---

# Histori 2026: Migrasi `notification-service` ke Larisin Modular Monolith & Post-Mortem Sign-Off

> [!NOTE] Status Dokumen: Point-in-Time Historical Record
> Dokumen ini mengonsolidasikan sejarah migrasi dari arsip lama `docs/notification-module/06-migration-guide.md`, `docs/migration-plans/plan-notif.md`, `docs/migration-plans/notification-service/01..06`, dan `docs/perbaikan-microservice/`. Seluruh referensi port/broker/gateway microservice pada dokumen ini adalah **konteks historis yang sudah tidak berlaku** di `larisin-monolith` (`PORT=8010`).

---

## 1. Kronologi Evolusi Arsitektur (Polyrepo → Modular Monolith)

```mermaid
flowchart LR
    P1["Fase 1: Polyrepo Awal<br/>MailService di User Service<br/>& Desain Microservice Mandiri"] --> P2["Fase 2: Konsolidasi Layanan<br/>Perbaikan Microservice<br/>Port 3008 -> 3006 (Obsolete)"]
    P2 --> P3["Fase 3: Migrasi Monolith<br/>plan-notif.md & 01..06<br/>NestJS 12 Fastify PORT=8010"]
    P3 --> P4["Fase 4: Audit Kode 2026-11-27<br/>Verifikasi 100% Disk<br/>Temuan 26 Backlog P0-P3"]
```

### Fase 1 — Pemisahan `MailService` dari `user-service` (`docs/notification-module/06-migration-guide.md`)

Pada tahap awal, pengiriman email undangan staf toko berada di `User Module` (`src/mail/mail.service.ts`) dengan HTML hardcoded, tanpa delivery log, dan tanpa mekanisme retry. Panduan migrasi awal memindahkan tanggung jawab email tersebut ke modul notifikasi terpusat dengan pemicu event `user.staff_invited` (`overrideEmail`), lalu menghapus `MailModule` lama dari domain User.

### Fase 2 — Era Perbaikan Polyrepo Microservice (`docs/perbaikan-microservice/*`)

Sebelum keputusan konsolidasi ke modular monolith diambil, tim sempat menjalankan program `perbaikan-microservice` (Phase 0 hingga Phase 6) yang mencakup penyelarasan port layanan historis (bergeser dari rancangan port `3008` ke `3006`), isolasi Docker, private registry, serta perencanaan API gateway terpisah dan message broker eksternal. **Seluruh topologi fase ini resmi ditinggalkan** ketika tim mengonsolidasikan seluruh domain ke satu repositori `larisin-monolith` di port tunggal `PORT=8010`.

### Fase 3 — Migrasi ke `larisin-monolith` (`docs/migration-plans/notification-service/01..06`)

Enam dokumen rencana migrasi (`01-overview.md` s.d. `06-module-wiring.md`) mengarahkan pemindahan `NotificationModule` ke dalam `larisin-monolith`:

| Tahap Rencana Migrasi | Realisasi Aktual di `larisin-monolith` | Deviasi / Residu yang Tertinggal |
|---|---|---|
| `01-overview.md` — Prisma & DB Isolation | `src/prisma/notification/schema.prisma` (`@prisma/client-notification`, 6 model, 5 enum, `DB_POOL_MAX_NOTIFICATION=2`). | 0 seeder untuk `notification_templates`; `NotificationTemplate.type @unique` tanpa multi-locale. |
| `02-core-notification-and-device.md` | `NotificationController` (7 routes), `NotificationService`, dan `DeviceService` berhasil dipindah. | Duplikasi registrasi device antara `NotificationService.registerDeviceToken()` (mengabaikan `appVersion`) dan `DeviceService.registerToken()`; `DELETE /devices/:token` tidak ikut dipindah; `PUT /preferences` memakai `@Body() body: any`. |
| `03-channel-dispatcher.md` | `ChannelDispatcherService`, `EmailService` (5 driver), `EmailTemplateService` (26 `.hbs`), `PushService`, `InAppService`. | Dispatch memakai `setImmediate()` tanpa `@Cron` retry worker; `firebase-admin` tidak pernah di-`initializeApp()`; `InAppService` publish ke `notif:live:{userId}` tanpa subscriber. |
| `04-otp-module.md` | `OtpService` + `OtpController` (3 routes, `InternalAuthGuard`, `ThrottlerGuard`) + 6 `OtpPurpose`. | Log plaintext OTP di `otp.service.ts:111` dan penyimpanan OTP plaintext di `notifications.body` lolos ke produksi. |
| `05-consumers-to-listeners.md` | 4 consumer domain digabung ke `NotificationListener` (24 methods / 27 `@OnEvent`). | `review.consumer.ts` tidak pernah dimigrasikan; 4 `@OnEvent` tertinggal dormant; tidak ada `try/catch` maupun DTO interface event. |
| `06-module-wiring.md` | `NotificationModule` wired ke `AppModule`, `forwardRef(() => AuthModule)`, `exports: [OtpService]`. | 4 sub-module kosong/tidak terpakai (`ChannelModule`, `EmailModule`, `PushModule`, `InAppModule`) masih tertinggal di `src/modules/notification/service/channels/`; `NOTIFICATION_CONTRACT` tidak dibuat. |

---

## 2. Post-Mortem Jujur: Mengapa Sign-Off "100/100" di `plan-notif.md` Keliru?

Arsip lama `docs/migration-plans/plan-notif.md` sempat memberikan evaluasi **"Sempurna - Nilai 100/100"**, **"TEMUAN KRITIS: TIDAK ADA!"**, dan **"100% Siap Produksi"**. Audit verifikasi kode pada **2026-11-27** membuktikan bahwa penilaian tersebut terlalu optimistis karena hanya meninjau struktur permukaan tanpa melakukan verifikasi *end-to-end* lintas modul, pengujian unit, maupun *security review* baris demi baris.

### Lima Hal Nyata yang Luput dari Sign-Off `plan-notif.md`

1. **4 Dead Sub-Module NestJS Tertinggal di Disk**:
   `NotificationModule` (`notification.module.ts:20-31`) mendaftarkan `ChannelDispatcherService`, `EmailService`, `EmailTemplateService`, `PushService`, dan `InAppService` secara flat di array `providers`, sehingga 4 file modul warisan (`channel.module.ts`, `email.module.ts`, `push.module.ts`, `in-app.module.ts`) **tidak pernah diimpor di mana pun**.
2. **`RedisService` Salah Lokasi Kepemilikan Domain**:
   File `src/modules/notification/service/redis.service.ts` diekspor secara global lewat `RedisModule` dan ternyata menampung method domain milik **Chat Module** (`online:*`, `unread_rooms:*`, `typing:*`) — pelanggaran batas modul (*domain boundary leakage*) yang sempat membingungkan saat investigasi bug Chat.
3. **4 Listener Dormant & 3 Template `.hbs` Orphaned**:
   `user.password_reset`, `user.password_reset_requested`, `auth.otp_requested`, dan `withdrawal.rejected` tidak memiliki satu pun emitter aktif, sementara `otp.hbs`, `vendor-order-cancel-requested.hbs`, dan `vendor-withdrawal-requested.hbs` tidak pernah dirender karena tidak cocok dengan nilai enum `NotificationType`.
4. **Celah Keamanan Kritis & Bug Pengiriman Produksi**:
   Sign-off "bebas celah keamanan" melewatkan mass assignment pada `PUT /preferences` (`SEC-01`), log & penyimpanan DB OTP plaintext (`SEC-02`), fallback secret hardcoded (`SEC-03`), kebocoran email seller ke `customerEmail` pembeli (`SEC-04`), false-positive `SENT` pada `PushService` (`SEC-10`), serta bug 404 pada `markAsRead` di B2B frontend (`PATCH /api/notifications/:id/read` tanpa `/v1`).
5. **Nol Automated Test (`0 *.spec.ts`)**:
   Tidak ada satu pun unit test atau integration test yang ditulis selama migrasi, sehingga mismatch payload lintas modul (`totalAmount` → `RpNaN`, hilangnya `customerEmail` pada `payment.*`, `userId = shopId`) tidak pernah terdeteksi secara otomatis.

---

## 3. Pelajaran Utama (Lessons Learned) untuk Migrasi Modul Berikutnya

1. **Jangan Pernah Memberi Sign-Off "Siap Produksi" Tanpa Code-Level & Cross-Module Trace**: Setiap `@OnEvent` wajib dicocokkan 1-lawan-1 dengan baris `.emit()` di modul produsen beserta nama field payload-nya.
2. **Wajib Menjalankan Security & Privacy Checklist Sebelum Merge**: Periksa seluruh `@Body() body: any`, log yang menyentuh PII/OTP, fallback secret, serta listener penghapusan data (`user.deleted` untuk UU PDP).
3. **Minimal Smoke Test & Unit Test untuk Path Kritis**: Setiap migrasi modul wajib membawa minimal unit test untuk kriptografi (`OtpService`), idempotensi (`NotificationService`), dan kontrak DTO controller.

---

## 4. Referensi Silang

- Peta Lengkap Konsolidasi 27 Dokumen Lama: [MIGRATION-MAP.md](../MIGRATION-MAP.md)
- Arsitektur Aktual Monolith: [00-overview/architecture.md](../00-overview/architecture.md)
- Detail 26 Temuan Audit Keamanan & Delivery: [2026-notification-security-and-delivery-audit.md](./2026-notification-security-and-delivery-audit.md)
- Detail Audit Event Lintas Modul: [2026-cross-module-orphan-events-and-payload-gaps.md](./2026-cross-module-orphan-events-and-payload-gaps.md)
