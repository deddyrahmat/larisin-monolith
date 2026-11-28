---
title: Glosarium Istilah Notification Module
module: notification-module
doc_type: reference
status: stable
owner: "@team-notification"
last_reviewed: 2026-11-27
source_of_truth:
  - src/modules/notification/notification.module.ts
  - src/modules/notification/controller/notification.controller.ts
  - src/modules/notification/controller/otp.controller.ts
  - src/modules/notification/dto/otp.dto.ts
  - src/modules/notification/service/notification.service.ts
  - src/modules/notification/service/notification.listener.ts
  - src/modules/notification/service/otp.service.ts
  - src/modules/notification/service/channel-dispatcher.service.ts
  - src/modules/notification/service/channels/email/email.service.ts
  - src/modules/notification/service/channels/email/email-template.service.ts
  - src/modules/notification/service/channels/push/push.service.ts
  - src/modules/notification/service/channels/in-app/in-app.service.ts
  - src/modules/auth/internal-auth.guard.ts
  - src/core/database/database-pool.helper.ts
  - src/prisma/notification/schema.prisma
---

# Glosarium Istilah Notification Module

Glosarium ini mendefinisikan istilah teknis, konsep keamanan, pola arsitektur, dan artefak spesifik kode yang digunakan di seluruh dokumentasi **Notification Module**.

---

## 1. Arsitektur, Event & Dispatch

| Istilah | Definisi |
|---|---|
| **Multi-Channel Dispatcher** | Komponen `ChannelDispatcherService` yang membuat baris `NotificationDelivery` per kanal aktif lalu menjadwalkan pengiriman paralel non-blocking melalui `setImmediate()` ke `EmailService`, `PushService`, atau `InAppService`. |
| **Idempotency Key** | Kunci unik bisnis (`notifications.idempotencyKey @unique`, contoh `ORDER_CREATED:{parentOrderId}`) yang dicek di Redis (`notif:idempotency:{key}`, TTL 24 jam) dan ditegakkan oleh constraint unik PostgreSQL agar event ganda tidak mengirim notifikasi berulang. |
| **24-Hour Idempotency Poison** | Kondisi edge case di `NotificationService.createAndDispatch()` ketika `redis.set(redisKey, 'processing', 86400)` berhasil tetapi penulisan Prisma `notification.create()` gagal, sehingga percobaan ulang selama 24 jam berikutnya ikut diblokir seolah duplikat. |
| **Dormant Listener** | Handler `@OnEvent` yang terdaftar di `NotificationListener` tetapi nama event-nya **tidak pernah dipancarkan** oleh modul mana pun saat ini. Terdapat 4 dormant listener: `user.password_reset`, `user.password_reset_requested`, `auth.otp_requested`, dan `withdrawal.rejected`. |
| **Orphan Domain Event** | Domain event yang dipancarkan oleh modul saudara via `eventEmitter.emit()` namun belum memiliki handler `@OnEvent` di `NotificationListener` (seperti `review.reminder`, `review.created`, `suborder.dispute_created`, `user.deleted`, dan 19+ event lainnya). |
| **Dead NestJS Sub-Modules** | Empat file module NestJS (`ChannelModule`, `EmailModule`, `PushModule`, `InAppModule`) di `src/modules/notification/service/channels/` yang tidak pernah diimpor oleh `NotificationModule` karena seluruh service sudah didaftarkan datar pada `providers`. |
| **NotificationDLQ** | Model Prisma `notification_dlq` (*Dead Letter Queue*) yang dirancang untuk menampung payload pengiriman yang gagal permanen setelah mencapai `maxAttempts` (default `3`). Saat ini praktis tidak terisi karena tidak ada `RetryScheduler` cron dan terdapat bug off-by-one `attemptCount`. |
| **Shared `RedisModule` Boundary** | Keputusan arsitektur di `src/core/infrastructure/redis/redis.module.ts` (`@Global()`) yang menyediakan `src/modules/notification/service/redis.service.ts` sebagai singleton global agar modul lain tidak mengimpor `NotificationModule` hanya demi koneksi Redis. |

---

## 2. Keamanan OTP & Autentikasi

| Istilah | Definisi |
|---|---|
| **`OtpPurpose`** | Enum di `src/modules/notification/dto/otp.dto.ts` yang membedakan konteks bisnis OTP sekaligus memisahkan ruang penyimpanan Redis `otp:data:{identifier}:{purpose}`. Terdiri dari 6 nilai: `REGISTRATION`, `PASSWORD_RESET`, `LOGIN_2FA`, `PHONE_CHANGE`, `WITHDRAWAL`, dan `CRITICAL_OPERATION`. |
| **Step-Up OTP** | Tantangan OTP tambahan di atas sesi JWT yang sudah aktif untuk mengotorisasi operasi sensitif (seperti penambahan rekening bank di `BankAccountService`, penarikan saldo di `WithdrawalService`, atau operasi keamanan akun via `CRITICAL_OPERATION`). |
| **CSPRNG (`crypto.randomInt`)** | *Cryptographically Secure Pseudo-Random Number Generator* bawaan Node.js `crypto` yang digunakan `OtpService.sendOtp()` (`randomInt(100000, 1000000)`) untuk membangkitkan kode OTP 6-digit yang tidak dapat ditebak secara statistik (menggantikan `Math.random()`). |
| **Salted SHA-256 OTP Hash** | Teknik penyimpanan OTP di Redis (`otp:data:{identifier}:{purpose}`): kode 6-digit digabung dengan `OTP_SECRET_SALT` lalu di-hash dengan SHA-256 (`createHash('sha256').update(otp + salt).digest('hex')`) sehingga kode plaintext tidak tersimpan di key OTP Redis. |
| **`timingSafeEqual`** | Fungsi perbandingan buffer *constant-time* dari modul `crypto` Node.js yang digunakan di `OtpService.verifyOtp()` dan `InternalAuthGuard.canActivate()` untuk mencegah serangan *timing side-channel*. |
| **OTP Cooldown & Hourly Quota** | Dua lapisan rate-limit berbasis Redis di `OtpService`: jeda kirim ulang 60 detik (`otp:cooldown:{identifier}`) dan kuota maksimal 5 permintaan per jam (`otp:hourly:{identifier}`, TTL 3600 detik). |
| **OTP Lockout** | Pemblokiran sementara selama 15 menit (`otp:lockout:{identifier}`, TTL 900 detik) yang aktif otomatis ketika pengguna salah memasukkan OTP sebanyak 5 kali berturut-turut (`OTP_MAX_ATTEMPTS_EXCEEDED`), lalu menolak seluruh `sendOtp`/`verifyOtp` dengan `403 OTP_LOCKED`. |
| **Self-DoS Protection (`resendOtp`)** | Aturan keamanan di `OtpService.resendOtp()` agar tidak menghapus `otp:data:*` sebelum pemeriksaan lockout, cooldown 60 detik, dan kuota per jam lulus, sehingga pengguna atau pihak luar tidak dapat membatalkan OTP valid yang sedang aktif hanya dengan menekan kirim ulang saat cooldown. |
| **`InternalAuthGuard`** | Guard di `src/modules/auth/internal-auth.guard.ts` yang melindungi `OtpController` (`/api/v1/notifications/otp/*`) dengan memvalidasi header `x-internal-key` atau `x-internal-service-key` terhadap `INTERNAL_SERVICE_KEY` menggunakan SHA-256 + `timingSafeEqual`. |
| **`ThrottlerGuard`** | Guard rate-limiting dari `@nestjs/throttler` yang dipasang di `OtpController` bersama konfigurasi modul `ThrottlerModule.forRoot([{ ttl: 60_000, limit: 5 }])` (maks 5 request per 60 detik per IP). |

---

## 3. Kanal Pengiriman, Template & Data

| Istilah | Definisi |
|---|---|
| **5-Driver Strategy Mailer** | Pola seleksi transport di `EmailService` berdasarkan env `MAIL_DRIVER`: `smtp`, `resend`, `brevo`, `sendgrid`, dan `console` (mode fallback otomatis bila env kosong atau `MAIL_DRIVER=console`). |
| **Handlebars 3-Tier Fallback** | Urutan resolusi template email di `EmailTemplateService.render()`: Tier 1 dari tabel PostgreSQL `notification_templates` (jika ada), Tier 2 dari file disk `templates/email/{kebab-type}.hbs`, dan Tier 3 dari template HTML inline generik jika keduanya tidak tersedia. |
| **Orphaned `.hbs` Templates** | Tiga file template di `templates/email/` yang ada di repositori namun tidak pernah cocok dengan nama enum `NotificationType` mana pun: `otp.hbs`, `vendor-order-cancel-requested.hbs`, dan `vendor-withdrawal-requested.hbs`. |
| **`overrideEmail`** | Parameter opsional pada `CreateNotificationDto` yang menjadi prioritas pertama penentuan alamat penerima email. Di `NotificationListener.notify()`, jika parameter `email` kosong (`undefined`), kode melakukan fallback berantai ke `event.customerEmail || event.userEmail || event.vendorEmail || event.email` — sumber bug kebocoran email penjual ke pembeli. |
| **Fake-Success Push** | Perilaku di `PushService.send()` saat Firebase Admin SDK belum diinisialisasi (`this.messaging === null`): alih-alih melempar error atau mengembalikan `SKIPPED`, method mengembalikan `{ sent: tokens.length, failed: 0 }` sehingga `NotificationDelivery` keliru berstatus `SENT`. |
| **`notif:live:{userId}`** | Channel Redis Pub/Sub tempat `InAppService.storeAndPublish()` mempublikasikan payload JSON notifikasi baru. Saat ini berstatus *orphan publish* karena tidak ada WebSocket gateway atau SSE controller yang men-subscribe channel ini. |
| **`DB_POOL_MAX_NOTIFICATION`** | Variabel lingkungan pengatur ukuran maksimum connection pool PostgreSQL untuk `NotificationPrismaService` melalui `createOptimizedPgPool()` di `src/core/database/database-pool.helper.ts` dengan nilai default `2` (dan `defaultMin = 1`). |
| **Mass Assignment (`PUT /preferences`)** | Kerentanan keamanan pada `NotificationController.updatePreferences()` yang meneruskan `@Body() body: any` langsung ke Prisma `userNotificationPreference.upsert()` tanpa DTO whitelist, memungkinkan klien menyuntikkan field internal tabel seperti `userId` atau `id`. |
| **Seller `shopId` Invisibility** | Bug pemetaan identitas di `NotificationListener` di mana notifikasi in-app untuk penjual (`order.new_seller`, `suborder.completed` seller, `suborder.cancel_requested` seller, `suborder.cancelled` seller) disimpan dengan `notifications.userId = event.shopId`, sehingga tidak pernah muncul saat pemilik toko memanggil `GET /api/v1/notifications` yang memfilter berdasarkan `req.user.userId`. |
