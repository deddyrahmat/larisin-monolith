---
title: Panduan Standar & Indeks Referensi API Notification Module
module: notification-module
doc_type: reference
status: stable
owner: "@team-notification"
last_reviewed: 2026-11-27
source_of_truth:
  - src/main.ts
  - src/app.module.ts
  - src/core/interceptors/ResponseInterceptor.ts
  - src/core/exceptions/GlobalExceptionFilter.ts
  - src/core/security/api-rate-limit.guard.ts
  - src/core/utils/pagination.ts
  - src/modules/notification/notification.module.ts
  - src/modules/notification/controller/notification.controller.ts
  - src/modules/notification/controller/otp.controller.ts
---

# Referensi API Notification Module (Larisin Monolith)

Dokumen ini menjadi panduan standar kontrak HTTP/REST, *in-process Dependency Injection*, dan *Domain Events* untuk **Notification Module** pada Larisin Monolith. Seluruh spesifikasi di dalam direktori `30-api-reference/` telah diverifikasi langsung terhadap kode sumber aktif pada NestJS 12 (`FastifyAdapter`), Prisma 7 (`@prisma/adapter-pg`), dan Redis (`ioredis` 6).

---

## Ringkasan Base URL & Arsitektur Transport

- **Base URL Lokal (`.env.example`)**: `http://localhost:8010/api/v1` (fallback bawaan di `src/main.ts:106` adalah `PORT=8000` jika variabel `PORT` tidak disetel).
- **Global Prefix**: `/api/v1` (`app.setGlobalPrefix('api/v1')` pada `src/main.ts:36`).
- **Format Payload**: `application/json`.
- **Global Validation Pipe**: `new ValidationPipe({ whitelist: true, transform: true })` (`src/main.ts:97`). Catatan penting: `whitelist: true` hanya bekerja untuk parameter bertipe kelas DTO berdekorator `class-validator` (seperti di `OtpController`); parameter bertipe `any` atau tipe inline TypeScript (seperti di `NotificationController`) **tidak** disaring oleh `ValidationPipe`.
- **Trust Proxy**: `FastifyAdapter({ trustProxy: true })` aktif agar IP klien asli diekstrak secara aman oleh `resolveTrustedClientIp()` untuk rate limiting.

---

## Indeks Dokumen API Reference

| No | Dokumen | Cakupan Kontrak |
| :--- | :--- | :--- |
| 1 | [Inbox Notifikasi, Preferensi & Device Token (`user-notifications-and-devices.md`)](./user-notifications-and-devices.md) | 7 endpoint publik terautentikasi JWT pada `NotificationController` (`/api/v1/notifications/*`). |
| 2 | [Internal OTP API (`internal-otp-api.md`)](./internal-otp-api.md) | 3 endpoint OTP terproteksi kunci internal pada `OtpController` (`/api/v1/notifications/otp/*`). |
| 3 | [Katalog Kode Error (`error-codes.md`)](./error-codes.md) | Pemetaan lengkap status HTTP, `ErrorCode`, struktur `error.details`, dan panduan penanganan klien. |
| 4 | [Internal DI & Domain Events (`internal-di-and-events.md`)](./internal-di-and-events.md) | Integrasi *in-process* `OtpService` (tanpa `NOTIFICATION_CONTRACT`) serta katalog lengkap listener `@OnEvent`. |

---

## Master Tabel 10 Endpoint HTTP Aktif

Notification Module hanya mendaftarkan **2 controller** (`NotificationController` dan `OtpController`) dengan total **10 rute aktif** di bawah prefix `/api/v1`.

| No | Method | Path Lengkap | Controller & Handler | Guard Aktif | Rate-Limit Tier (`ApiRateLimitGuard` + Lainnya) | Status Sukses |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| 1 | `GET` | `/api/v1/notifications` | `NotificationController.getNotifications` | `JwtAuthGuard` | `public_read` (240 req / 60s) | `200 OK` |
| 2 | `GET` | `/api/v1/notifications/unread-count` | `NotificationController.getUnreadCount` | `JwtAuthGuard` | `public_read` (240 req / 60s) | `200 OK` |
| 3 | `PATCH` | `/api/v1/notifications/:id/read` | `NotificationController.markAsRead` | `JwtAuthGuard` | `mutation` (90 req / 60s) | `200 OK` |
| 4 | `PATCH` | `/api/v1/notifications/read-all` | `NotificationController.markAllAsRead` | `JwtAuthGuard` | `mutation` (90 req / 60s) | `200 OK` |
| 5 | `GET` | `/api/v1/notifications/preferences` | `NotificationController.getPreferences` | `JwtAuthGuard` | `public_read` (240 req / 60s) | `200 OK` |
| 6 | `PUT` | `/api/v1/notifications/preferences` | `NotificationController.updatePreferences` | `JwtAuthGuard` | `mutation` (90 req / 60s) | `200 OK` |
| 7 | `POST` | `/api/v1/notifications/devices` | `NotificationController.registerDevice` | `JwtAuthGuard` | `mutation` (90 req / 60s) | `201 Created` |
| 8 | `POST` | `/api/v1/notifications/otp/send` | `OtpController.sendOtp` | `InternalAuthGuard`, `ThrottlerGuard` | `mutation` (90 req / 60s) + `ThrottlerGuard` (5 req / 60s in-memory) | `200 OK` |
| 9 | `POST` | `/api/v1/notifications/otp/verify` | `OtpController.verifyOtp` | `InternalAuthGuard`, `ThrottlerGuard` | `mutation` (90 req / 60s) + `ThrottlerGuard` (5 req / 60s in-memory) | `200 OK` |
| 10 | `POST` | `/api/v1/notifications/otp/resend` | `OtpController.resendOtp` | `InternalAuthGuard`, `ThrottlerGuard` | `mutation` (90 req / 60s) + `ThrottlerGuard` (5 req / 60s in-memory) | `200 OK` |

> [!WARNING] Implementation Note
> Fungsi `classifyApiRateLimitTier()` di `src/core/security/api-rate-limit.guard.ts:66-78` hanya mencocokkan path `/auth/send-otp`, `/auth/verify-otp`, dan `/auth/resend-otp` ke tier `auth_sensitive` (25 req/60s). Path `/api/v1/notifications/otp/*` **tidak** dicocokkan sebagai `auth_sensitive`, sehingga jatuh ke tier `mutation` (90 req/60s). Proteksi rate-limit ketat 5 req/60s pada `OtpController` saat ini hanya mengandalkan `ThrottlerGuard` bawaan NestJS yang bersifat **in-memory per instance** (tidak terdistribusi lintas replica).

---

## Standar Response Envelope

Seluruh endpoint REST HTTP dibungkus otomatis oleh `ResponseInterceptor` (sukses) dan `GlobalExceptionFilter` (gagal). Tidak ada field `traceId` atau `timestamp` di level *root* JSON; seluruh metadata *observability* berada di dalam objek `meta`.

### Envelope Sukses (`ResponseInterceptor`)

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": {
    "unreadCount": 3
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-27T08:15:30.123Z",
    "path": "/api/v1/notifications/unread-count",
    "requestId": "req-7b92c4e1",
    "durationMs": 12
  }
}
```

Perilaku penting `ResponseInterceptor` (`src/core/interceptors/ResponseInterceptor.ts:102-138`):

- Jika handler mengembalikan objek yang memiliki properti `data` (seperti `GET /api/v1/notifications` yang mengembalikan `{ data: { items, unreadCount }, meta: { total, page, limit, totalPages } }`), interceptor **tidak** melakukan *double-nesting*; `data` diangkat ke root `data` dan `meta` paginasi digabung (*merged*) dengan `timestamp`, `path`, `requestId`, serta `durationMs`.
- Jika handler mengembalikan objek biasa tanpa properti `data` (misalnya `{ unreadCount: 3 }`, `{ message: "..." }`, atau respons `OtpService` `{ success: true, identifier, devOtp, message }`), seluruh objek tersebut dibungkus ke dalam field `data`, sementara field `message` di root tetap `"Success"`.
- Response header `x-trace-id` dan `x-response-time` selalu dilampirkan. Request dengan `durationMs >= 1000` dicatat ke log sebagai `[SLOW REQUEST]`.

### Envelope Error (`GlobalExceptionFilter`)

```json
{
  "success": false,
  "statusCode": 400,
  "message": "Mohon tunggu 45 detik sebelum meminta kode OTP baru.",
  "data": null,
  "error": {
    "code": "OTP_COOLDOWN_ACTIVE",
    "details": {
      "remainingSeconds": 45
    }
  },
  "meta": {
    "timestamp": "2026-11-27T08:16:15.456Z",
    "path": "/api/v1/notifications/otp/send",
    "requestId": "req-7b92c4e2"
  }
}
```

Perilaku penting `GlobalExceptionFilter` (`src/core/exceptions/GlobalExceptionFilter.ts:120-185`):

- Header `x-trace-id` selalu dilampirkan.
- Pada status `429 Too Many Requests`, header standar RFC 9110 `Retry-After` otomatis ditambahkan jika belum disetel oleh guard.
- Pada `NODE_ENV=production`, stack trace unhandled error disembunyikan (`details` hanya `{ "name": "Error" }`).

---

## Klarifikasi Endpoint Legacy yang Tidak Ada di Monolith

Dokumen desain lama (`docs/notification-module/04-api-reference.md`) mencantumkan sejumlah endpoint dari arsitektur microservice/perencanaan awal yang **tidak pernah diimplementasikan** di `larisin-monolith`. Tabel berikut meluruskan status aktual setiap endpoint tersebut:

| Endpoint Legacy (Dokumen Lama) | Status di Kode Monolith | Penjelasan & Alternatif Aktif |
| :--- | :--- | :--- |
| `GET /api/v1/notifications/:id` | **Tidak ada** (`404`) | Tidak ada handler detail satu notifikasi di `NotificationController`. Klien mengambil data item dari daftar `GET /api/v1/notifications`. |
| `GET /api/v1/notifications/stream` (SSE) | **Tidak ada** (`404`) | Tidak ada controller `@Sse()` maupun `NotificationGateway` WebSocket. `InAppService` memang melakukan `redis.publish('notif:live:{userId}')`, tetapi belum ada subscriber aktif. Lihat [B2C Storefront & Realtime Gap](../60-frontend-integration/b2c-storefront-and-realtime-gap.md). |
| `GET /api/v1/notifications/devices` | **Tidak ada** (`404`) | Hanya registrasi/upsert (`POST /api/v1/notifications/devices`) yang tersedia. |
| `DELETE /api/v1/notifications/devices/:token` | **Tidak ada** (`404`) | Penghapusan token saat ini hanya berjalan otomatis ketika FCM mengembalikan error token tidak valid di `PushService`. Belum ada endpoint logout device untuk klien. |
| `PATCH /api/v1/notifications/preferences` | **Salah method** (`404`) | Method aktif pada `NotificationController` adalah **`PUT /api/v1/notifications/preferences`**, bukan `PATCH`. |
| `POST /api/v1/notifications/preferences/mute` & `DELETE .../mute` | **Tidak ada** (`404`) | Pengaturan `isMuted` dan `mutedUntil` dikirim melalui payload `PUT /api/v1/notifications/preferences`. |
| `GET /api/v1/admin/notifications` | **Tidak ada** (`404`) | Belum ada admin controller maupun permission `notification:*`. |
| `GET /api/v1/admin/notifications/dlq` | **Tidak ada** (`404`) | Model Prisma `NotificationDLQ` tersedia di database, tetapi belum memiliki API HTTP admin. |
| `POST /api/v1/admin/notifications/dlq/:id/retry` | **Tidak ada** (`404`) | Method `ChannelDispatcherService.retryDelivery()` ada di service tetapi belum terhubung ke controller atau cron. |
| `POST /api/v1/admin/notifications/broadcast` | **Tidak ada** (`404`) | Tidak ada fitur broadcast admin di modul saat ini. |
| `GET /api/v1/admin/notifications/stats` | **Tidak ada** (`404`) | Belum ada endpoint agregasi statistik pengiriman. |

---

## Dokumen Terkait

- [Arsitektur Notification Module](../00-overview/architecture.md)
- [ERD & Data Dictionary](../10-data-model/erd-and-data-dictionary.md)
- [Katalog Autentikasi & Guard](../40-security/permission-catalog.md)
- [Panduan Setup Lokal & Konfigurasi](../50-guides/local-setup-and-configuration.md)
