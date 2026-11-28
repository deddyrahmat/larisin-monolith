---
title: Kontrol Keamanan Siber & Backlog Tech Debt Notification Module
module: notification-module
doc_type: reference
status: stable
owner: "@team-notification"
last_reviewed: 2026-11-27
source_of_truth:
  - src/core/security/api-rate-limit.guard.ts
  - src/modules/auth/jwt-auth.guard.ts
  - src/modules/auth/internal-auth.guard.ts
  - src/modules/notification/notification.module.ts
  - src/modules/notification/controller/notification.controller.ts
  - src/modules/notification/controller/otp.controller.ts
  - src/modules/notification/service/otp.service.ts
  - src/modules/notification/service/notification.service.ts
  - src/modules/notification/service/notification.listener.ts
  - src/modules/notification/service/channel-dispatcher.service.ts
  - src/modules/notification/service/channels/email/email.service.ts
  - src/modules/notification/service/channels/email/email-template.service.ts
  - src/modules/notification/service/channels/push/push.service.ts
  - src/modules/notification/service/channels/in-app/in-app.service.ts
---

# Kontrol Keamanan Siber & Backlog Tech Debt Notification Module

Dokumen ini merinci arsitektur pertahanan 5 lapis (*5-Layer Defense-in-Depth*) pada **Notification Module** serta daftar transparan **26 item backlog keamanan dan utang teknis (P0–P3)** yang terverifikasi langsung pada kode sumber.

---

## 1. Arsitektur Pertahanan 5 Lapis (Defense-in-Depth)

```mermaid
flowchart LR
    CLIENT["Client / Internal Caller"] --> L1["Layer 1: Rate Limiting<br/>ApiRateLimitGuard + ThrottlerGuard + Redis OTP"]
    L1 --> L2["Layer 2: Auth & Internal Key<br/>JwtAuthGuard HS256 / InternalAuthGuard SHA-256"]
    L2 --> L3["Layer 3: Input Validation<br/>ValidationPipe + DTO / ParseIntPipe"]
    L3 --> L4["Layer 4: Crypto OTP & Templates<br/>CSPRNG + timingSafeEqual + Handlebars"]
    L4 --> L5["Layer 5: Data & Tenant Isolation<br/>Scoped userId Queries + Prisma Adapter"]
```

| Lapisan | Kontrol Aktif di Kode | Status Saat Ini | Celah Utama yang Perlu Ditutup |
| :--- | :--- | :--- | :--- |
| **Layer 1 — Rate Limiting** | Global `ApiRateLimitGuard` (Redis atomic `INCR`/`EXPIRE` + FIFO fallback 20.000 key), `ThrottlerGuard` (5/60s di `OtpController`), serta Redis domain limiter OTP (cooldown 60s, max 5/jam, lockout 900s). | **Parsial** | `/notifications/otp/*` tidak tercakup tier `auth_sensitive` (jatuh ke `mutation` 90/60s); `ThrottlerGuard` bersifat in-memory (tidak sinkron antar replica). |
| **Layer 2 — Auth & Internal Key** | `JwtAuthGuard` (verifikasi HS256, `typ: 'access'`, audience check) pada `NotificationController`; `InternalAuthGuard` (`SHA-256` + `timingSafeEqual`) pada `OtpController`. | **Parsial** | Fallback secret hardcoded (`larisin-internal-secret-2026`, `larisin-default-jwt-secret-2026`) masih ada jika env kosong; belum ada RBAC `notification:*` untuk admin. |
| **Layer 3 — Input Validation** | Global `ValidationPipe({ whitelist: true, transform: true })` aktif penuh pada `SendOtpDto`, `VerifyOtpDto`, `ResendOtpDto` (`@IsEmail`, `@IsEnum`, `@Length(6,6)`, `@Matches`). | **Lemah di User API** | `PUT /preferences` memakai `@Body() body: any` (P0 mass assignment); `POST /devices` memakai tipe inline tanpa DTO; `GET /notifications?category=` tidak divalidasi enum. |
| **Layer 4 — Cryptographic OTP & Templates** | OTP 6 digit dihasilkan dengan `crypto.randomInt(100000, 1000000)` (CSPRNG), disimpan sebagai `SHA-256(otp + salt)` (TTL 300s), dibandingkan dengan `crypto.timingSafeEqual()`, single-use, anti Self-DoS pada `resendOtp`. HTML body email otomatis di-escape oleh Handlebars (`{{var}}`). | **Kuat di Crypto, Bocor di Log/DB** | Plaintext OTP dicatat ke log aplikasi (`otp.service.ts:111`), disimpan di `notifications.body`, dan dikembalikan via `devOtp` saat `NODE_ENV !== 'production'`. |
| **Layer 5 — Data & Tenant Isolation** | Seluruh query `NotificationController` terikat pada `req.user.userId`; `markAsRead` memverifikasi kepemilikan sebelum update (`findFirst({ id, userId })`). | **Parsial** | Event seller menyimpan `shopId` di `notifications.userId` (mismatch kepemilikan); `order.new_seller` & `suborder.cancel_requested` membocorkan email seller ke `customerEmail`. |

---

## 2. Backlog Keamanan & Utang Teknis (26 Item Terverifikasi: P0–P3)

Seluruh 26 temuan di bawah ini diverifikasi langsung dari baris kode aktual (`larisin-monolith`) dan diurutkan berdasarkan tingkat keparahan risiko (*severity*).

### Prioritas P0 — Kritis (4 Item — Wajib Segera Diperbaiki)

| ID | Temuan | Lokasi (`file:line`) | Dampak Risiko | Langkah Remediasi Konkret |
| :--- | :--- | :--- | :--- | :--- |
| **SEC-01** | **Mass Assignment pada `PUT /notifications/preferences`** | `notification.controller.ts:64`, `notification.service.ts:171-177` | Penyerang dapat mengirim `{ "userId": "<target>", "id": "..." }` karena `@Body() body: any` melewati `ValidationPipe({ whitelist: true })`. | Buat kelas `UpdateNotificationPreferencesDto` dengan `@IsOptional() @IsBoolean()` / `@IsISO8601()` / `@IsEmail()` eksplisit; jangan pernah pass `body: any` ke Prisma. |
| **SEC-02** | **Plaintext OTP di Log & Kolom `notifications.body`** | `otp.service.ts:85-93,111` | `this.logger.log('[DEV/PREVIEW OTP] ...: ${otp}')` berjalan di **semua** environment (termasuk production!), dan kode OTP tersimpan permanen dalam plaintext di tabel `notifications.body`. | Hapus/gate log OTP hanya untuk `NODE_ENV === 'development'` (masked `******` di selain dev), dan ganti `body` yang disimpan di DB menjadi teks ter-redact (`"Kode OTP telah dikirim ke email Anda."`) sementara kode hanya dikirim melalui `templateData` in-memory. |
| **SEC-03** | **Hardcoded Fallback Secrets** | `internal-auth.guard.ts:20-22`, `otp.service.ts:67-69,228-230`, `jwt-auth.guard.ts:47-48` | Jika env `INTERNAL_SERVICE_KEY`, `OTP_SECRET_SALT`, atau `JWT_SECRET` hilang saat deploy, aplikasi tetap hidup dengan kunci publik dari source code. | Terapkan *fail-fast bootstrap validation* di `ConfigModule` (tolak start di production jika secret kosong atau `< 32` karakter) dan hapus literal fallback di production. |
| **SEC-04** | **Kebocoran Email Seller ke Pembeli (`customerEmail` Fallback)** | `parent-order.service.ts:811-830,2854-2867`, `notification.listener.ts:54-59` | Event `order.new_seller` dan `suborder.cancel_requested` tidak menyertakan `vendorEmail`, tetapi menyertakan `customerEmail`. `NotificationListener.notify()` fallback ke `event.customerEmail`, sehingga **email operasional seller terkirim ke email pembeli**. | Hapus fallback silang `customerEmail`/`vendorEmail` di `NotificationListener.notify()` (terima `overrideEmail` eksplisit sesuai target audiens saja), dan lengkapi `vendorEmail` + `ownerUserId` pada produsen di `ParentOrderService`. |

### Prioritas P1 — Tinggi (8 Item)

| ID | Temuan | Lokasi (`file:line`) | Dampak Risiko | Langkah Remediasi Konkret |
| :--- | :--- | :--- | :--- | :--- |
| **SEC-05** | **Eksposur `devOtp` di Lingkungan Non-Production** | `otp.service.ts:129` | Selama `NODE_ENV !== 'production'` (termasuk staging atau env tak tersetel), kode OTP asli dikembalikan langsung di JSON respons API. | Gate ketat menggunakan flag eksplisit `ENABLE_DEV_OTP_RESPONSE === 'true' && NODE_ENV === 'development'` alih-alih `!== 'production'`. |
| **SEC-06** | **`/notifications/otp/*` Tidak Masuk Tier `auth_sensitive` & `ThrottlerGuard` In-Memory** | `api-rate-limit.guard.ts:66-78`, `notification.module.ts:18` | `OtpController` jatuh ke kuota 90 req/60s di `ApiRateLimitGuard`, sementara `ThrottlerGuard` (5/60s) hanya tersimpan di RAM satu instance (mudah di-bypass saat multi-replica). | Tambahkan `@RateLimitTier('auth_sensitive')` pada `OtpController` dan hubungkan `ThrottlerModule` ke storage Redis terdistribusi. |
| **SEC-07** | **Mismatch `shopId` vs `userId` pada Notifikasi In-App Seller** | `notification.listener.ts:30,136,153,218`, `parent-order.service.ts:816` | Notifikasi seller (`ORDER_NEW_SELLER`, `VENDOR_WALLET_DISBURSEMENT`, `ORDER_CANCELLED` seller) disimpan dengan `userId = shopId`, sehingga tidak pernah terlihat di inbox owner (`req.user.userId`). | Resolusi `ownerUserId` toko lewat `VENDOR_CONTRACT` di produsen event atau sebelum dispatch, lalu simpan `userId = ownerUserId` dan `referenceId = subOrderId`. |
| **SEC-08** | **Payload Mismatch Payment & Withdrawal (`RpNaN` & Email `SKIPPED`)** | `parent-order.service.ts:4301`, `payment-reconciliation.service.ts:281-299`, `payment-refund.service.ts:250`, `withdrawal.service.ts:294` | `payment.success` dari `ParentOrderService` mengirim `totalAmount` (menghasilkan `RpNaN`), dan seluruh event `payment.*` serta `vendor.withdrawal_requested` tidak mengirim alamat email sehingga delivery selalu `SKIPPED`; `payment.refund_processed` juga tidak mengirim `userId` (jatuh ke `'system'`). | Standarkan payload event Payment & Withdrawal dengan menyertakan `userId`, `amount`, dan `customerEmail` / `userEmail` (atau lookup via `USER_CONTRACT` di listener), serta hapus duplikasi emit `payment.success` di `ParentOrderService`. |
| **SEC-09** | **Non-Atomic Redis Idempotency Check (`GET` lalu `SET`)** | `notification.service.ts:45-52`, `withdrawal.service.ts:655-656` | Dual emit serentak (`withdrawal.completed` + `vendor.withdrawal_success`) dapat melewati `redis.get` bersamaan dan bertabrakan di DB (`Prisma P2002` pada `idempotencyKey`). | Ganti pola `get` + `set` menjadi satu perintah atomik Redis `SET key "processing" EX 86400 NX` (`client.set(redisKey, 'processing', 'EX', 86400, 'NX')`) dan tangani `P2002` secara *graceful*. |
| **SEC-10** | **False-Positive `SENT` pada `PushService` Tanpa `initializeApp()`** | `push.service.ts:9-10,30-31` | `firebase-admin` tidak pernah diinisialisasi; saat `this.messaging === null`, `PushService.send()` mengembalikan `{ sent: tokens.length, failed: 0 }` sehingga delivery tercatat `SENT` padahal 0 notifikasi terkirim ke FCM. | Inisialisasi Firebase Admin SDK di `onModuleInit()` dari env/service account, dan kembalikan `{ sent: 0, failed: 0 }` (status `SKIPPED` + warning jelas) bila kredensial tidak tersedia. |
| **SEC-11** | **Unhandled Promise Rejection di 24 Handler `@OnEvent`** | `notification.listener.ts:63-545` | Tidak ada blok `try/catch` di seluruh handler listener; error Redis/Prisma bisa memunculkan *unhandled rejection* di event loop Node.js. | Bungkus `this.notify()` dengan `try/catch` terpusat yang mencatat error terstruktur (event name, referenceId, stack) tanpa menjatuhkan proses. |
| **SEC-12** | **Ketiadaan Listener `user.deleted` & Cron Retensi Data (UU PDP)** | `notification.listener.ts`, `user.service.ts:334` | `UserModule` memancarkan `user.deleted`, tetapi `NotificationModule` tidak mendengarkannya; PII di `notifications`, `device_tokens`, `user_notification_preferences`, dan `notification_dlq` bertahan selamanya. | Tambahkan `@OnEvent('user.deleted')` untuk anonimisasi/penghapusan data user serta cron retensi berkala (misal 90 hari untuk notifikasi terbaca). |

### Prioritas P2 — Menengah (8 Item)

| ID | Temuan | Lokasi (`file:line`) | Dampak Risiko | Langkah Remediasi Konkret |
| :--- | :--- | :--- | :--- | :--- |
| **TD-13** | **Query `?category=` Tidak Divalidasi → HTTP 500** | `notification.controller.ts:30` | Input sembarang pada `category` melempar `PrismaClientValidationError` (500) alih-alih 400. | Gunakan `GetNotificationsQueryDto` dengan `@IsOptional() @IsEnum(NotificationCategory)` dan `@Transform` boolean ketat untuk `isRead`. |
| **TD-14** | **Inline Body Type pada `POST /devices` & `appVersion` Dibuang** | `notification.controller.ts:74-81`, `notification.service.ts:179-196` | Tidak ada validasi panjang/format `token` dan `platform`; field `appVersion` tidak diteruskan meski ada di schema & `DeviceService`. | Buat `RegisterDeviceDto` (`@IsString() @IsNotEmpty()`, `@IsIn(['ANDROID', 'IOS', 'WEB'])`) dan delegasikan ke `DeviceService.registerToken()`. |
| **TD-15** | **`MAIL_DRIVER=smtp` Tertimpa oleh `RESEND_API_KEY` / Provider Lain** | `email.service.ts:26-29,56` | Jika `.env` berisi `RESEND_API_KEY` namun `MAIL_DRIVER=smtp` (Mailtrap), `pass` memakai `apiKey` alih-alih `SMTP_PASS` sehingga autentikasi SMTP gagal. | Pilih kredensial secara ketat per nilai `this.driver` (`switch (this.driver)`) agar variabel env driver lain tidak saling membajak. |
| **TD-16** | **Handlebars Melakukan HTML-Escaping pada Email Subject** | `email-template.service.ts:213-214` | Karakter `&`, `'`, `"` pada nama toko/pengguna di baris subjek email berubah menjadi `&amp;` atau `&#x27;` (plain-text header tidak merender HTML entity). | Kompilasi subject dengan opsi `handlebars.compile(subjectTemplate, { noEscape: true })` sambil melakukan strip karakter `\r\n` (mencegah SMTP header injection). |
| **TD-17** | **Tidak Ada Retry Worker / `@Cron` untuk `FAILED` & `NotificationDLQ`** | `channel-dispatcher.service.ts:146-161,163-198` | `nextRetryAt` dihitung dengan *exponential backoff* (`5^(attempt-1)` menit) dan `retryDelivery()` sudah ditulis, tetapi tidak pernah dipanggil oleh scheduler mana pun; baris `FAILED` tidak pernah di-retry otomatis. | Tambahkan `@Cron(CronExpression.EVERY_MINUTE)` (dengan lock Redis) untuk memproses `FAILED` dengan `nextRetryAt <= now()` dan bangun admin endpoint untuk manajemen DLQ. |
| **TD-18** | **Dispatch `setImmediate()` In-Process Tidak Tahan Crash** | `channel-dispatcher.service.ts:37-50` | Jika pod/proses restart saat pengiriman SMTP berlangsung, delivery tertinggal permanen pada status `QUEUED` atau `SENDING`. | Pindahkan dispatch ke antrean durable (BullMQ berbasis Redis) atau tambahkan *stuck-delivery sweeper* untuk `QUEUED`/`SENDING` > 5 menit. |
| **TD-19** | **Pub/Sub `notif:live:{userId}` Tanpa Subscriber Aktif** | `in-app.service.ts:13-20` | Setiap notifikasi in-app melakukan `redis.publish`, namun tidak ada gateway SSE/WebSocket yang melakukan `subscribe`; frontend harus polling manual. | Implementasikan endpoint SSE `/api/v1/notifications/stream` atau `NotificationGateway` Socket.IO yang berlangganan `notif:live:{userId}` (lihat [ADR-0006](../90-decisions/ADR-0006-polling-and-on-demand-inbox-vs-realtime-gateway.md)). |
| **TD-20** | **Tidak Ada `NOTIFICATION_CONTRACT` & `forwardRef` Cycle** | `notification.module.ts:18,32` | `AuthModule` dan `VendorModule` bergantung langsung pada kelas konkret `OtpService`; menciptakan *circular dependency* `AuthModule ↔ NotificationModule`. | Perkenalkan token `NOTIFICATION_CONTRACT` / `INotificationContract` di `src/core/contracts/` dan pindahkan `InternalAuthGuard`/`JwtAuthGuard` ke modul core auth shared. |

### Prioritas P3 — Rendah / Peningkatan Kualitas (6 Item)

| ID | Temuan | Lokasi (`file:line`) | Dampak | Langkah Remediasi Konkret |
| :--- | :--- | :--- | :--- | :--- |
| **TD-21** | **0 File Unit Test (`*.spec.ts`)** | `src/modules/notification/` | Regresi pada OTP security, idempotency, dan listener tidak terdeteksi otomatis di CI. | Tambahkan `otp.service.spec.ts` dan `notification.service.spec.ts` berbasis `node:test` (lihat template siap pakai di [Panduan Pengujian](../50-guides/testing.md)). |
| **TD-22** | **4 Event Dorman & 2 `ErrorCode` Tidak Terpakai** | `notification.listener.ts:315-372,528`, `error-codes.ts:31-32` | Menambah beban pemeliharaan dan berpotensi membingungkan developer baru. | Audit dan hapus listener dorman (`user.password_reset*`, `auth.otp_requested`, `withdrawal.rejected`) atau tandai `@deprecated`; konsistenkan `ErrorCode.NOTIFICATION_NOT_FOUND`. |
| **TD-23** | **Kolom `UserNotificationPreference.notificationEmail` Tidak Terpakai** | `schema.prisma:184`, `channel-dispatcher.service.ts:80-86` | User dapat menyimpan alamat email notifikasi alternatif, tetapi sistem selalu mengabaikannya. | Konsultasikan `prefs.notificationEmail` sebagai fallback/override (untuk kategori non-security) di `ChannelDispatcherService`. |
| **TD-24** | **`PATCH /read-all` Abaikan Filter Body & `isRead` Parsing Longgar** | `notification.controller.ts:33,53-56` | `?isRead=abc` dianggap `false`; body `{ category }` pada `read-all` diabaikan diam-diam. | Dukung optional `category` DTO pada `PATCH /read-all` dan validasi strict `'true' \| 'false'` pada `isRead`. |
| **TD-25** | **`SendOtpDto.channel` (`WHATSAPP`) Diabaikan Diam-Diam** | `otp.dto.ts:30,53`, `otp.service.ts:90` | Klien yang mengirim `channel: 'WHATSAPP'` tetap menerima OTP lewat email tanpa peringatan. | Batasi enum sementara hanya ke `'EMAIL'` atau implementasikan adapter WhatsApp secara eksplisit. |
| **TD-26** | **Tidak Ada `DELETE /devices/:token` & Admin RBAC Endpoints** | `notification.controller.ts` | Mobile app tidak dapat mencabut token FCM saat user logout; tim operasional harus query PostgreSQL langsung untuk inspeksi DLQ. | Tambahkan `DELETE /api/v1/notifications/devices/:token` terikat `req.user.userId` serta `AdminNotificationController` dengan RBAC `notification:*`. |

---

## Dokumen Terkait

- [Katalog Autentikasi & Guard](./permission-catalog.md)
- [Privasi Data UU PDP & Runbook Operasional](./data-privacy-and-operations.md)
- [Laporan Audit Keamanan & Pengiriman](../99-history/2026-notification-security-and-delivery-audit.md)
- [Panduan Pengujian](../50-guides/testing.md)
