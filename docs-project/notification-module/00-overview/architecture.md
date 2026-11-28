---
title: Arsitektur Teknis Notification Module
module: notification-module
doc_type: explanation
status: stable
owner: "@team-notification"
last_reviewed: 2026-11-27
source_of_truth:
  - src/app.module.ts
  - src/core/infrastructure/redis/redis.module.ts
  - src/core/database/database-pool.helper.ts
  - src/modules/notification/notification.module.ts
  - src/modules/notification/controller/notification.controller.ts
  - src/modules/notification/controller/otp.controller.ts
  - src/modules/notification/service/notification.listener.ts
  - src/modules/notification/service/notification.service.ts
  - src/modules/notification/service/otp.service.ts
  - src/modules/notification/service/channel-dispatcher.service.ts
  - src/modules/notification/service/device.service.ts
  - src/modules/notification/service/redis.service.ts
  - src/modules/notification/service/channels/channel.module.ts
  - src/modules/notification/service/channels/email/email.service.ts
  - src/modules/notification/service/channels/email/email-template.service.ts
  - src/modules/notification/service/channels/push/push.service.ts
  - src/modules/notification/service/channels/in-app/in-app.service.ts
  - src/modules/notification/repository/notification-prisma.service.ts
---

# Arsitektur Teknis Notification Module

Dokumen ini menjelaskan arsitektur aktual **Notification Module** di dalam **Larisin Monolith** menggunakan pendekatan C4 Model (Container & Component), membedah pipeline HTTP & `EventEmitter2`, pola *Multi-Channel Strategy*, batas kegagalan (*failure-mode boundaries*), pemisahan infrastruktur `RedisModule`, serta matriks komunikasi lintas modul.

---

## 1. Gambaran C4 Container (Posisi dalam Larisin Monolith)

Di dalam proses tunggal `larisin-monolith` (`PORT=8010`), `NotificationModule` bertindak sebagai **mesin hilir (downstream delivery engine)** dan **penyedia layanan OTP (OTP engine)**. Modul ini memiliki database PostgreSQL tersendiri (`larisin_notifications`) namun berbagi instance Redis DB 0 global bersama modul lain melalui `RedisModule`.

```mermaid
flowchart TB
    subgraph Clients ["Klien Eksternal & Internal"]
        B2C["B2C Storefront (Next.js)"]
        B2B["B2B Seller & Admin Portal (Next.js)"]
        MOB["Mobile App (Flutter)"]
        INT["Internal HTTP Caller<br/>(x-internal-key)"]
    end

    subgraph Monolith ["Larisin Monolith (NestJS 12 + Fastify, PORT=8010, /api/v1)"]
        GUARD["Global ApiRateLimitGuard +<br/>ResponseInterceptor + GlobalExceptionFilter"]
        AUTH["Auth & User Module"]
        VENDOR["Vendor Module"]
        ORDER["Order Module"]
        PAYMENT["Payment Module"]
        EE["EventEmitter2 Bus<br/>(wildcard: true, in-process)"]
        RMOD["RedisModule (@Global)<br/>provides RedisService"]
        NOTIF["NotificationModule<br/>(2 Controllers, 10 Routes, 27 @OnEvent)"]
    end

    subgraph External ["Datastore & Provider Eksternal"]
        PG[("PostgreSQL 16<br/>DB: larisin_notifications<br/>Pool Max: 2")]
        REDIS[("Redis DB 0<br/>OTP, Idempotency, Pub/Sub")]
        SMTP["SMTP / Resend / Brevo / SendGrid<br/>(atau Console Fallback)"]
        FCM["Firebase Cloud Messaging<br/>(Belum Diinisialisasi)"]
        FS["Filesystem<br/>templates/email/*.hbs (26 file)"]
    end

    B2C -->|"HTTPS + JWT Cookie/Bearer"| GUARD
    B2B -->|"HTTPS + JWT Cookie/Bearer"| GUARD
    MOB -->|"HTTPS + JWT Bearer"| GUARD
    INT -->|"HTTPS /notifications/otp/*"| GUARD
    GUARD --> NOTIF

    AUTH -->|"Direct DI: OtpService"| NOTIF
    VENDOR -->|"Direct DI: OtpService"| NOTIF
    AUTH -->|"emit()"| EE
    VENDOR -->|"emit()"| EE
    ORDER -->|"emit() / emitAsync()"| EE
    PAYMENT -->|"emit()"| EE
    EE -->|"@OnEvent()"| NOTIF

    NOTIF -->|"Prisma 7 (@prisma/adapter-pg)"| PG
    NOTIF -->|"Injects RedisService"| RMOD
    RMOD -->|"ioredis (client + subscriber)"| REDIS
    NOTIF -->|"Nodemailer"| SMTP
    NOTIF -.->|"firebase-admin (Uninit -> Fake Success)"| FCM
    NOTIF -->|"fs.readFile()"| FS
```

---

## 2. Diagram C4 Component (Internal `NotificationModule`)

Secara internal, `NotificationModule` mendaftarkan seluruh provider-nya secara datar (*flat registration*) pada `src/modules/notification/notification.module.ts` dan hanya mengekspor `OtpService`.

```mermaid
flowchart LR
    subgraph Entrypoints ["Entry Points"]
        NC["NotificationController<br/>/notifications (7 Routes, JwtAuthGuard)"]
        OC["OtpController<br/>/notifications/otp (3 Routes, InternalAuthGuard + ThrottlerGuard)"]
        NL["NotificationListener<br/>(24 Methods / 27 @OnEvent: 23 Aktif, 4 Dormant)"]
        DI["Direct DI Export<br/>(OtpService -> Auth & Vendor)"]
    end

    subgraph CoreServices ["Core Domain Services"]
        OTP["OtpService<br/>(CSPRNG, SHA-256, Cooldown, Lockout)"]
        NS["NotificationService<br/>(Idempotency, Preference Filter, Inbox CRUD)"]
        CD["ChannelDispatcherService<br/>(setImmediate Async Dispatch + DLQ)"]
        DEV["DeviceService<br/>(Active FCM Tokens & Invalid Token Cleanup)"]
    end

    subgraph Channels ["Multi-Channel Providers"]
        ES["EmailService<br/>(5-Driver Strategy)"]
        ETS["EmailTemplateService<br/>(DB -> .hbs -> Inline Fallback)"]
        PS["PushService<br/>(FCM Multicast Client)"]
        IAS["InAppService<br/>(Redis PUBLISH notif:live:userId)"]
    end

    subgraph Infra ["Infrastructure"]
        NP["NotificationPrismaService<br/>(Pool Max 2, Slow Query Logger)"]
        RS["RedisService<br/>(Injected from @Global RedisModule)"]
    end

    NC --> NS
    OC --> OTP
    DI --> OTP
    NL --> NS
    OTP -->|"createAndDispatch()"| NS
    OTP --> RS

    NS --> RS
    NS --> NP
    NS --> CD

    CD --> NP
    CD --> ES
    CD --> PS
    CD --> IAS

    ES --> ETS
    ETS --> NP
    PS --> DEV
    DEV --> NP
    IAS --> RS
```

---

## 3. Pipeline Eksekusi: HTTP & `EventEmitter2`

### 3.1 HTTP Request Pipeline

Setiap request HTTP ke `/api/v1/notifications/*` melewati urutan middleware dan interceptor standar Larisin:

1. **Global Guard (`ApiRateLimitGuard`)**: Terdaftar via `APP_GUARD` di `AppModule`.
2. **Controller Guard**:
   - `NotificationController`: `@UseGuards(JwtAuthGuard)` mengekstrak `req.user.userId` dari JWT (cookie `HttpOnly` atau header `Authorization: Bearer`).
   - `OtpController`: `@UseGuards(InternalAuthGuard, ThrottlerGuard)` memverifikasi header `x-internal-key` / `x-internal-service-key` dengan `timingSafeEqual` lalu menerapkan batas `ThrottlerModule.forRoot([{ ttl: 60_000, limit: 5 }])`.
3. **Validation & Pipes**:
   - `OtpController` menggunakan DTO `class-validator` (`SendOtpDto`, `VerifyOtpDto`, `ResendOtpDto`).
   - `NotificationController` hanya memakai `DefaultValuePipe` + `ParseIntPipe` pada `page`/`limit`; rute `PUT /preferences` dan `POST /devices` belum memakai DTO `class-validator`.
4. **Standard Response Envelope**:
   - Sukses dibungkus `ResponseInterceptor` menjadi `{ success: true, statusCode, message, data, meta }`.
   - Error dibungkus `GlobalExceptionFilter` menjadi `{ success: false, statusCode, message, error: { code, details }, meta }`.

### 3.2 `EventEmitter2` Asynchronous Pipeline

1. Modul hulu memanggil `this.eventEmitter.emit(eventName, payload)` (atau `emitAsync()` khusus pada `suborder.completed` di `ParentOrderService`).
2. `NotificationListener` menangkap event melalui 24 handler method / 27 dekorator `@OnEvent(...)` dan memanggil helper internal `this.notify(...)`.
3. `NotificationService.createAndDispatch()` menjalankan urutan:
   - Cek deduplikasi Redis (`notif:idempotency:{idempotencyKey}` TTL 24 jam).
   - Filter kanal berdasarkan preferensi di tabel `user_notification_preferences`.
   - Insert 1 baris pada tabel `notifications`.
   - Memanggil `ChannelDispatcherService.dispatch()` yang membuat 1 baris `notification_deliveries` (`status = QUEUED`) per kanal aktif.
4. Untuk setiap baris `NotificationDelivery`, dispatcher menjadwalkan `processDelivery()` melalui `setImmediate(...)` agar thread event handler segera bebas (*non-blocking fire-and-forget*).

---

## 4. Pola Multi-Channel Strategy

`ChannelDispatcherService.processDelivery()` merutekan pengiriman berdasarkan enum `NotificationChannel`:

| Kanal | Implementasi Aktual | Status Akhir Sukses | Perilaku Aktual di Produksi |
|---|---|---|---|
| `EMAIL` | `EmailService` + `EmailTemplateService` | `SENT` (atau `SKIPPED` jika tidak ada alamat email) | Memilih 1 dari 5 driver (`smtp`, `resend`, `brevo`, `sendgrid`, `console`). Jika `MAIL_DRIVER=console` atau tanpa kredensial, mencetak log dan mengembalikan `console-{timestamp}`. |
| `PUSH` | `PushService` + `DeviceService` | `SENT` jika `result.sent > 0`, selain itu `SKIPPED` | Membaca token aktif dari `device_tokens`. Karena Firebase Admin SDK belum pernah diinisialisasi (`getApps().length === 0`), `PushService` mengembalikan `{ sent: tokens.length, failed: 0 }` (fake-success). |
| `IN_APP` | `InAppService` | `DELIVERED` | Data sudah tersimpan di tabel `notifications` sejak tahap `createAndDispatch()`. `InAppService` menerbitkan JSON ke channel Redis Pub/Sub `notif:live:{userId}`, namun **belum ada subscriber** yang mendengarkannya. |
| `SMS` | Belum ada branch `else if` | Macet permanen di `SENDING` | `processDelivery()` menaikkan `status` ke `SENDING` lalu tidak mengeksekusi handler apa pun dan keluar tanpa error. |
| `WHATSAPP` | Belum ada branch `else if` | Macet permanen di `SENDING` | Sama seperti `SMS`; meskipun `SendOtpDto.channel` menerima `'WHATSAPP'`, `OtpService` selalu memaksa `[NotificationChannel.EMAIL]`. |

---

## 5. Failure-Mode Boundaries (Batas Kegagalan)

Memahami bagaimana sistem bereaksi ketika komponen eksternal bermasalah sangat penting untuk ketahanan operasional:

| Titik Kegagalan | Perilaku Aktual di Kode | Dampak & Risiko |
|---|---|---|
| **SMTP Outage / Salah Kredensial** | `transporter.sendMail()` melempar exception → ditangkap `handleDeliveryFailure()` → `status = FAILED`, `nextRetryAt` dihitung. | **Tidak pernah di-retry otomatis** karena tidak ada `RetryScheduler` cron. Jika `MAIL_DRIVER=console` atau env kosong, fallback diam-diam ke console log dan tercatat `SENT`. |
| **Firebase Admin Tidak Diinisialisasi** | `PushService` mencatat `warn` saat startup. Saat `send()`, jika user punya token aktif, langsung return `{ sent: tokens.length, failed: 0 }`. | **Silent Fake-Success**: Database menampilkan `DeliveryStatus.SENT` padahal nol notifikasi push yang benar-benar dikirim ke perangkat pengguna. |
| **Redis Outage / Terputus** | `RedisService` melempar error ioredis pada `get()`/`set()`. Di `NotificationListener` (tanpa `try/catch`), promise reject menjadi unhandled rejection; di `OtpService`, seluruh alur kirim/verifikasi OTP gagal `500`. | **Hard Dependency**: Baik deduplikasi notifikasi maupun seluruh fitur OTP (registrasi, 2FA, reset password, step-up withdrawal/bank) berhenti total saat Redis down. |
| **Non-Atomic Idempotency (`get` + `set`)** | `NotificationService.createAndDispatch()` mengecek `redis.get()` lalu memanggil `redis.set()` secara terpisah (bukan `SET NX EX`), sebelum `prisma.notification.create()`. | Dua event identik yang datang serentak (contoh: dual-emit `withdrawal.completed` + `vendor.withdrawal_success`) dapat sama-sama lolos `get()`, lalu salah satunya gagal Prisma `P2002` pada `idempotencyKey @unique`. Sebaliknya, jika `prisma.create()` gagal setelah `redis.set()`, kunci tetap ter-cache 24 jam (*24-hour idempotency poison*). |
| **Zero `RetryScheduler` & Stale `attemptCount`** | `ChannelDispatcherService.retryDelivery()` ada di kode tetapi tidak pernah dipanggil oleh cron/worker mana pun. Selain itu `handleDeliveryFailure()` menerima objek `delivery` lama (sebelum `attemptCount: { increment: 1 }`), sehingga `isFinalAttempt` selalu bernilai `false` pada percobaan ke-1 (`0 >= 3`), dan baru memicu `NotificationDLQ` pada percobaan ke-4 jika dipanggil ulang. | Baris `FAILED` menumpuk tanpa pemrosesan ulang; tabel `notification_dlq` praktis tidak pernah terisi secara alami di produksi. |
| **Crash Proses Node.js Saat `setImmediate`** | Tugas pengiriman hidup sepenuhnya di memori proses Node.js tanpa antrean persisten (BullMQ/Redis Stream). | Jika container restart tepat setelah baris `QUEUED` dibuat, pengiriman hilang dan tetap berstatus `QUEUED` selamanya. |

---

## 6. Batas Infrastruktur: Shared `RedisService` & Dead Sub-Modules

### 6.1 Peringatan Kritis Tentang `RedisModule` vs `NotificationModule`

> [!WARNING] Implementation Note: JANGAN Pernah Mengimpor `NotificationModule` Hanya Untuk Menggunakan `RedisService`
> Secara historis, kelas `RedisService` masih berada di lokasi fisik `src/modules/notification/service/redis.service.ts`. Namun, sejak refaktor Clean Architecture 2026, **`RedisService` TIDAK lagi didaftarkan di `providers` milik `NotificationModule`**, melainkan disediakan secara global oleh **`RedisModule`** (`src/core/infrastructure/redis/redis.module.ts`, dekorator `@Global()`) yang diimpor langsung oleh `AppModule`.
>
> - Modul mana pun di monolith (termasuk `ChatModule`, `FileGatewayModule`, dan `NotificationModule`) cukup meng-inject `RedisService` langsung di constructor tanpa mengimpor `NotificationModule`.
> - Mengimpor `NotificationModule` secara tidak perlu akan menyebabkan ketergantungan sirkular (`forwardRef(() => AuthModule)`) atau duplikasi registrasi controller.
> - Selain method generik (`get`, `set`, `del`, `ttl`, `incr`, `publish`, `subscribe`, `hset`, `hgetall`), `RedisService` juga masih menampung 5 method spesifik domain Chat (`online:*`, `online_map`, `unread_rooms:*`, `unread:*:*`, `typing:*:*`) yang belum diekstrak ke `ChatModule`. Secara keseluruhan, `ChatModule` memakai **8 pola key Redis** (5 method domain tersebut ditambah 3 key generik: `room_access:*`, `user_cache:*:*`, dan `chat_video_session:*`). Detail lengkap ada di [10-data-model/redis-keys-and-pubsub.md](../10-data-model/redis-keys-and-pubsub.md) dan [Redis Keys & Presence Chat Module](../../chat-module/10-data-model/redis-keys-and-presence.md).

### 6.2 Empat Dead NestJS Sub-Modules

Di dalam direktori `src/modules/notification/service/channels/`, terdapat 4 file module NestJS warisan fase migrasi awal yang **tidak pernah diimpor** oleh `NotificationModule` maupun `AppModule`:

- `src/modules/notification/service/channels/channel.module.ts` (`ChannelModule`)
- `src/modules/notification/service/channels/email/email.module.ts` (`EmailModule`)
- `src/modules/notification/service/channels/push/push.module.ts` (`PushModule`)
- `src/modules/notification/service/channels/in-app/in-app.module.ts` (`InAppModule`)

Alasan: `NotificationModule` mendaftarkan `EmailService`, `EmailTemplateService`, `PushService`, dan `InAppService` langsung pada array `providers` miliknya. Keempat file `*.module.ts` tersebut merupakan *dead code* (kandidat pembersihan di sprint refaktor mendatang).

---

## 7. Matriks Komunikasi Lintas Modul

`NotificationModule` tidak memancarkan event ke modul lain dan tidak menyediakan `NOTIFICATION_CONTRACT`. Seluruh integrasinya masuk dari modul saudara:

| Modul Saudara | Arah & Mekanisme | Interaksi Aktual | Referensi Dokumentasi Modul |
|---|---|---|---|
| **User & Auth Module** | `AuthModule` → `NotificationModule` (Direct DI `OtpService` + `EventEmitter2`) | 4 service (`AuthService`, `OtpAuthService`, `PasswordAuthService`, `RegisterService`) memanggil `OtpService` secara langsung; 3 event aktif (`user.registered`, `user.staff_invited`, `security.alert`) + 4 orphan event (`user.created`, `user.updated`, `user.deleted`, `user.status_updated`). `NotificationModule` juga mengimpor `forwardRef(() => AuthModule)` untuk `JwtAuthGuard` & `InternalAuthGuard`. | [User Module README](../../user-module/README.md) · [User Internal Contract & Events](../../user-module/30-api-reference/internal-contract-and-events.md) |
| **Vendor Module** | `VendorModule` → `NotificationModule` (Direct DI `OtpService` + `EventEmitter2`) | 2 service (`BankAccountService`, `WithdrawalService`) memanggil `OtpService` (Step-Up OTP); 9 event aktif (`vendor.created`, `vendor.verification_requested`, `vendor.verified`, `vendor.approved`, `vendor.verification_rejected`, `vendor.suspended`, `vendor.withdrawal_requested`, `withdrawal.completed`/`vendor.withdrawal_success`, `vendor.withdrawal_failed`, plus `user.staff_invited`); 3 orphan event (`product-stock-depleted`, `admin.withdrawal_sla_reminder`, `vendor.activity.logged`). | [Vendor Module README](../../vendor-module/README.md) · [Vendor Internal Contract & Events](../../vendor-module/30-api-reference/internal-contract-and-events.md) |
| **Order Module** | `OrderModule` → `NotificationModule` (`EventEmitter2`) | 6 event aktif (`parent_order.created`, `order.new_seller`, `suborder.shipped`, `suborder.completed` via `emitAsync`, `suborder.cancel_requested`, `suborder.cancelled`) + `payment.success` (emitter duplikat); 5 orphan event untuk notifikasi (`order.created`, `order.processing`, `order.paid`, `suborder.dispute_created`, `suborder.returned`). | [Order Module README](../../order-module/README.md) · [Order Internal Contract & Events](../../order-module/30-api-reference/internal-contract-and-events.md) |
| **Payment Module** | `PaymentModule` → `NotificationModule` (`EventEmitter2`) | 4 event aktif (`payment.success`, `payment.failed`, `payment.expired`, `payment.refund_processed`); 5 orphan event untuk notifikasi (`payment.status_updated`, `payment.events`, `payout.queued`, `payout.completed`, `payout.failed`). | [Payment Module README](../../payment-module/README.md) · [Payment Internal Contract & Events](../../payment-module/30-api-reference/internal-contract-and-events.md) |
| **Review Module** | `ReviewModule` → *(Belum Terhubung)* | Memancarkan 3 event (`review.reminder`, `review.created`, `review.rating.updated`) — **seluruhnya belum memiliki listener** di `NotificationListener` meskipun enum `REVIEW_REMINDER_D3/D14/D25`, `REVIEW_RECEIVED`, dan `REVIEW_REPLY_RECEIVED` sudah ada di Prisma. | [Review Module README](../../review-module/README.md) · [Review Internal Contract & Events](../../review-module/30-api-reference/internal-contract-and-events.md) |
| **Blog Module** | `BlogModule` → *(Belum Terhubung)* | Memancarkan 5 event (`article.viewed`, `article.created`, `article.published`, `article.updated`, `article.deleted`) — tidak ada listener di `NotificationListener`. | [Blog Module README](../../blog-module/README.md) · [Blog Error Codes & Events](../../blog-module/30-api-reference/error-codes-and-events.md) |
| **Product Catalog Module** | `ProductCatalogModule` → *(Belum Terhubung)* | Memancarkan 6 event (`product.created`, `product.updated`, `product.deleted`, `category.created`, `category.updated`, `category.deleted`) — tidak ada listener di `NotificationListener`. | [Product Catalog README](../../product-catalog-module/README.md) · [Product Catalog Contract & Events](../../product-catalog-module/30-api-reference/internal-contract-and-events.md) |

---

## 8. Referensi Lanjutan

- Istilah & Konsep Inti: [00-overview/glossary.md](./glossary.md)
- Skema Database & Utang Skema: [10-data-model/erd-and-data-dictionary.md](../10-data-model/erd-and-data-dictionary.md)
- Kunci Redis & Pub/Sub: [10-data-model/redis-keys-and-pubsub.md](../10-data-model/redis-keys-and-pubsub.md)
- Keputusan Arsitektur (ADR-0001 s/d ADR-0006): [90-decisions/README.md](../90-decisions/README.md)
