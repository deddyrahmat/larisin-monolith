---
title: "API Reference — Payment Module"
module: payment-module
doc_type: api-reference
status: active
owner: backend-payment-team
last_reviewed: 2026-11-24
source_of_truth:
  - src/main.ts
  - src/core/interceptors/ResponseInterceptor.ts
  - src/core/exceptions/GlobalExceptionFilter.ts
  - src/core/security/api-rate-limit.guard.ts
  - src/core/guards/permissions.guard.ts
  - src/core/utils/pagination.ts
  - src/modules/payment/payment.module.ts
  - src/modules/payment/controller/payment.controller.ts
  - src/modules/payment/controller/admin.payment.controller.ts
  - src/modules/payment/controller/payment.gateway.ts
---

# API Reference — Payment Module

Dokumentasi ini adalah referensi resmi seluruh **17 REST API endpoint**, **Socket.IO WebSocket Gateway**, **Internal Contract (`PAYMENT_CONTRACT`)**, **9 emitted events**, dan **7 listened events** yang dikelola oleh `PaymentModule` pada Larisin Monolith (NestJS 12 + Fastify Adapter `{ rawBody: true }` + Prisma 7). Seluruh path, method, guard, header, DTO, status code, dan response envelope diverifikasi 100% langsung terhadap source code di `src/modules/payment/` dan `src/core/`.

## Base URL dan Konvensi Global

Seluruh endpoint HTTP di Larisin Monolith menggunakan global prefix `/api/v1` yang dikonfigurasi pada `src/main.ts`:

- **Development Base URL**: `http://localhost:8010/api/v1` (mengikuti `.env.example` `PORT=8010`; fallback di `src/main.ts` bila `PORT` tidak diset adalah `8000`).
- **Fastify Raw Body**: `NestFactory.create(..., new FastifyAdapter({ trustProxy: true }), { rawBody: true })` mengaktifkan `request.rawBody` secara global agar verifikasi SHA-512 webhook Midtrans IRIS bekerja terhadap raw HTTP body persis seperti yang dikirim gateway.
- **Global ValidationPipe**: `new ValidationPipe({ whitelist: true, transform: true })`. Properti JSON yang tidak dideklarasikan di DTO dihapus otomatis (tanpa menolak request karena `forbidNonWhitelisted` tidak diaktifkan), sedangkan query string dan payload dikonversi via `class-transformer`.
- **Database Isolation**: `PaymentModule` menggunakan schema terpisah `src/prisma/payment/schema.prisma` (output `@prisma/client-payment`, koneksi `PAYMENT_DATABASE_URL` ke `larisin_payments?schema=public`, pool `DB_POOL_MAX_PAYMENT=3`).

### Request dan Response Headers

| Arah | Header | Wajib | Deskripsi |
| --- | --- | --- | --- |
| Request | `Authorization` | Ya (endpoint terproteksi) | Format `Bearer <access_token>` (JWT terverifikasi oleh `JwtAuthGuard`; fallback ke cookie akses aplikasi jika header tidak dikirim) |
| Request | `X-Client-App` | Opsional | Menentukan audience aplikasi (`b2c-storefront` default → `larisin:storefront`, atau `b2b-portal` → `larisin:portal`) pada `JwtAuthGuard` |
| Request | `Content-Type` | Ya (POST/DELETE ber-body) | `application/json` |
| Request | `X-Idempotency-Key` | Disarankan (`POST /payments/charge`) | Prioritas utama kunci idempotensi pembayaran; mencegah double-charge saat user klik ganda |
| Request | `Idempotency-Key` | Alternatif (`POST /payments/charge`) | Fallback standar RFC jika `X-Idempotency-Key` tidak dikirim |
| Request | `iris-signature` | Wajib (`POST /payments/webhook/iris`) | Signature SHA-512 raw body dari Midtrans IRIS. Fallback header berurutan: `signature-key` → `x-iris-signature` |
| Request | `X-Trace-Id` | Opsional | Trace ID dari client/gateway; di-echo kembali ke response header `x-trace-id` dan field `meta.requestId` |
| Response | `x-trace-id` | Selalu ada | ID pelacakan request (`request.headers['x-trace-id']` atau `request.id` dari Fastify) |
| Response | `x-response-time` | JSON response | Durasi eksekusi handler dalam milidetik (contoh: `12ms`). Request `>= 1000ms` mencetak `[SLOW REQUEST]` di server log |
| Response | `X-RateLimit-Limit` | Non-webhook | Batas maksimum request per jendela waktu (`API_RATE_LIMIT_WINDOW_SEC`, default `60` detik) |
| Response | `X-RateLimit-Remaining` | Non-webhook | Sisa kuota request pada jendela waktu berjalan |
| Response | `X-RateLimit-Reset` | Non-webhook | Unix timestamp (detik) saat kuota rate limit reset |
| Response | `Retry-After` | Saat HTTP `429` | Detik tunggu sebelum client boleh mengulang request (RFC 9110) |

## Standar Response Envelope

### Success Envelope (`ResponseInterceptor`)

Setiap response HTTP non-streaming, non-binary, dan non-204 dibungkus otomatis oleh `src/core/interceptors/ResponseInterceptor.ts`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": { "...": "..." },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T07:15:00.000Z",
    "path": "/api/v1/payments/ord_01",
    "requestId": "req-1",
    "durationMs": 12
  }
}
```

Aturan khusus `ResponseInterceptor.ts` yang wajib diketahui frontend & QA pada `PaymentModule`:

1. **Paginated Response**: Jika service mengembalikan `{ data, meta }` (contoh `GET /api/v1/payments`), `ResponseInterceptor` menggabungkan `payload.meta` (hasil `createPaginationMeta`: `total`, `page`, `limit`, `totalPages`) langsung ke dalam objek `meta` bersama `timestamp`, `path`, `requestId`, dan `durationMs`.
2. **Optional Root `summary`**: Jika service mengembalikan `{ data, meta, summary }` (digunakan pada `GET /api/v1/admin/payments` dan `GET /api/v1/admin/payments/refunds`), `ResponseInterceptor` menempatkan `summary` sebagai **root-level property** sejajar dengan `data`, `error`, dan `meta`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": [],
  "summary": {
    "totalGmv": 15000000,
    "paidCount": 42,
    "pendingCount": 3,
    "failedCount": 1,
    "expiredCount": 5,
    "refundedCount": 2,
    "totalCount": 53
  },
  "error": null,
  "meta": {
    "total": 53,
    "page": 1,
    "limit": 20,
    "totalPages": 3,
    "timestamp": "2026-11-24T07:15:00.000Z",
    "path": "/api/v1/admin/payments?page=1&limit=20",
    "requestId": "req-2",
    "durationMs": 18
  }
}
```

3. **HTTP `204 No Content`**: Pada `DELETE /api/v1/payments/:orderId`, decorator `@HttpCode(HttpStatus.NO_CONTENT)` mengembalikan body kosong (`void`).
4. **WebSocket Bypass**: Jika `context.getType() !== 'http'` (misalnya `'ws'`), `ResponseInterceptor` langsung melakukan bypass agar ACK envelope `WsAck` (`{ success, data }` / `{ success, error }`) pada `PaymentGateway` tidak terganggu.

### Error Envelope (`GlobalExceptionFilter`)

Setiap exception HTTP maupun unhandled error diformat oleh `src/core/exceptions/GlobalExceptionFilter.ts`:

```json
{
  "success": false,
  "statusCode": 404,
  "message": "Payment not found for order ord_unknown",
  "data": null,
  "error": {
    "code": "PAYMENT_NOT_FOUND",
    "details": {
      "orderId": "ord_unknown"
    }
  },
  "meta": {
    "timestamp": "2026-11-24T07:15:05.000Z",
    "path": "/api/v1/payments/ord_unknown",
    "requestId": "req-3"
  }
}
```

Lihat katalog lengkap kode error dan panduan handling UI di [error-codes.md](./error-codes.md).

## Standar Pagination

`PaymentModule` menggunakan `createPaginationMeta(total, page, limit)` dari `src/core/utils/pagination.ts`:

```json
{
  "total": 45,
  "page": 2,
  "limit": 20,
  "totalPages": 3
}
```

| Endpoint | Default `page` | Default `limit` | Max `limit` | Validasi DTO |
| --- | --- | --- | --- | --- |
| `GET /api/v1/payments` | `1` | `10` | `50` | Tidak menggunakan DTO (parsing manual `Number(page)` / `Number(limit)`) |
| `GET /api/v1/admin/payments` | `1` | `20` | `100` | `AdminPaymentQueryDto` (`@IsInt()`, `@Min(1)`, `@Max(100)`) |
| `GET /api/v1/admin/payments/refunds` | `1` | `20` | `100` | `AdminRefundQueryDto` (`@IsInt()`, `@Min(1)`, `@Max(100)`) |

## Kebijakan Rate Limiting (`ApiRateLimitGuard`)

`ApiRateLimitGuard` (`src/core/security/api-rate-limit.guard.ts`) berjalan sebagai global `APP_GUARD` sebelum `JwtAuthGuard`, dengan Redis atomic `INCR`/`EXPIRE` (dan fallback FIFO in-memory berkapasitas maksimum `20_000` key jika Redis tidak siap). Klasifikasi tier pada `PaymentModule` dilakukan otomatis berdasarkan HTTP method dan URL path:

| Tier | Default Kuota (per 60 detik) | Env Override | Endpoint `PaymentModule` yang Terkena |
| --- | --- | --- | --- |
| `skip` (`@SkipRateLimit()`) | Tidak dibatasi | — | `GET /payments/webhook`, `POST /payments/webhook`, `GET /payments/webhook/iris`, `POST /payments/webhook/iris` |
| `transactional_write` | `30 req/menit` | `API_RATE_LIMIT_TRANSACTIONAL_MAX` | Seluruh `POST`/`DELETE` yang path-nya mengandung `/payments`: `POST /payments`, `POST /payments/charge`, `DELETE /payments/:orderId`, `POST /payments/refunds`, `POST /admin/payments/refunds`, `POST /admin/payments/:orderId/reconcile` |
| `public_read` | `240 req/menit` | `API_RATE_LIMIT_PUBLIC_READ_MAX` | Seluruh `GET` non-webhook: `GET /payments/methods`, `GET /payments`, `GET /payments/:orderId`, `GET /payments/:orderId/status`, `GET /admin/payments`, `GET /admin/payments/refunds`, `GET /admin/payments/:orderId/inquire` |

> [!NOTE]
> Karena `ApiRateLimitGuard` berjalan sebelum `JwtAuthGuard`, `request.user` umumnya belum terisi pada tahap guard global, sehingga kunci kuota terikat pada trusted client IP: `ratelimit:api:{tier}:ip:{clientIp}`. Saat kuota terlampaui, server mengembalikan HTTP `429` dengan kode `RATE_LIMIT_EXCEEDED` dan header `Retry-After`.

## Master Endpoint Index (17 REST Endpoints + WebSocket Gateway)

### Payment & Charge User Endpoints (`PaymentController`)

Detail lengkap tersedia di [payments-and-charge.md](./payments-and-charge.md).

| # | Method | Path | Auth & RBAC | Rate Limit Tier | HTTP Sukses | Ringkasan |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `GET` | `/api/v1/payments/methods` | `JwtAuthGuard` | `public_read` (240/m) | `200` | Daftar 7 metode pembayaran statis untuk UI checkout |
| 2 | `POST` | `/api/v1/payments` | `JwtAuthGuard` | `transactional_write` (30/m) | `201` | Inisiasi transaksi Midtrans Snap tanpa idempotency key header |
| 3 | `POST` | `/api/v1/payments/charge` | `JwtAuthGuard` | `transactional_write` (30/m) | `201` | Inisiasi transaksi Midtrans Snap idempoten (Redis cache 300s + lock 15s + in-flight map) |
| 4 | `GET` | `/api/v1/payments` | `JwtAuthGuard` | `public_read` (240/m) | `200` | Riwayat pembayaran milik user yang login (paginated + 5 log terbaru) |
| 5 | `GET` | `/api/v1/payments/:orderId` | `JwtAuthGuard` (+ ownership / admin read) | `public_read` (240/m) | `200` | Detail pembayaran berdasarkan `orderId` beserta seluruh `logs` |
| 6 | `GET` | `/api/v1/payments/:orderId/status` | `JwtAuthGuard` (+ ownership / admin read) | `public_read` (240/m) | `200` | Active Reconciliation: cek status live ke Midtrans Core API bila belum `PAID`/`REFUNDED` |
| 7 | `DELETE` | `/api/v1/payments/:orderId` | `JwtAuthGuard` (+ ownership) | `transactional_write` (30/m) | `204` | Membatalkan pembayaran yang belum lunas (cancel ke Midtrans + set status `FAILED`) |
| 8 | `POST` | `/api/v1/payments/refunds` | `JwtAuthGuard` + `payment:refund` | `transactional_write` (30/m) | `201` | Proses closed-loop refund 2-fase (row lock `FOR UPDATE` + Midtrans direct refund opsional) |

### Public Webhook Endpoints (`PaymentController`)

Detail lengkap tersedia di [webhooks-midtrans-and-iris.md](./webhooks-midtrans-and-iris.md).

| # | Method | Path | Auth & Verifikasi | Rate Limit Tier | HTTP Sukses | Ringkasan |
| --- | --- | --- | --- | --- | --- | --- |
| 9 | `GET` | `/api/v1/payments/webhook` | Public | `@SkipRateLimit()` | `200` | Reachability health probe untuk konfigurasi Notification URL Midtrans Pay-In |
| 10 | `POST` | `/api/v1/payments/webhook` | SHA-512 `signature_key` (`timingSafeEqual`) | `@SkipRateLimit()` | `200` | Callback status transaksi Midtrans Snap/Core API + guard FDS & anti-tampering `gross_amount` |
| 11 | `GET` | `/api/v1/payments/webhook/iris` | Public | `@SkipRateLimit()` | `200` | Reachability health probe untuk konfigurasi Notification URL Midtrans IRIS Payout |
| 12 | `POST` | `/api/v1/payments/webhook/iris` | SHA-512 raw body (`iris-signature`, `timingSafeEqual`) | `@SkipRateLimit()` | `200` | Callback status pencairan dana (payout) Midtrans IRIS (`payout.completed` / `payout.failed`) |

### Admin Payment & Refund Endpoints (`AdminPaymentController`)

Detail lengkap tersedia di [admin-payments-and-refunds.md](./admin-payments-and-refunds.md).

| # | Method | Path | Auth & RBAC | Rate Limit Tier | HTTP Sukses | Ringkasan |
| --- | --- | --- | --- | --- | --- | --- |
| 13 | `GET` | `/api/v1/admin/payments` | `JwtAuthGuard` + `payment:read` | `public_read` (240/m) | `200` | Daftar seluruh transaksi pembayaran dengan filter, search, sort, dan root `summary` |
| 14 | `GET` | `/api/v1/admin/payments/refunds` | `JwtAuthGuard` + `payment:read` | `public_read` (240/m) | `200` | Daftar seluruh refund dengan filter, search, sort, dan root `summary` |
| 15 | `POST` | `/api/v1/admin/payments/refunds` | `JwtAuthGuard` + `payment:refund` | `transactional_write` (30/m) | `201` | Eksekusi refund oleh admin finance dengan kategori & detail alasan terstruktur |
| 16 | `GET` | `/api/v1/admin/payments/:orderId/inquire` | `JwtAuthGuard` + `payment:read` | `public_read` (240/m) | `200` | Bandingkan status DB internal vs live Midtrans Core API + rekomendasi aksi (`matchStatus`) |
| 17 | `POST` | `/api/v1/admin/payments/:orderId/reconcile` | `JwtAuthGuard` + `payment:refund` | `transactional_write` (30/m) | `201` | Sinkronisasi manual ke `PAID` setelah validasi live status settlement & kecocokan nominal |

### Real-Time WebSocket Gateway (`PaymentGateway`)

Detail lengkap tersedia di [websocket-gateway.md](./websocket-gateway.md).

| Protokol | Path & Namespace | Transport | Autentikasi | Event Utama |
| --- | --- | --- | --- | --- |
| Socket.IO | `/socket.io/` (namespace `/`) | `['polling', 'websocket']` | `SocketAuthService` (4 sumber JWT + audience check) | Client → Server: `subscribeToOrder`, `join_order_room`, `subscribeToUser`; Server → Client: `payment_status:{orderId}`, `payment_status`, `order_updated` |

## Navigasi Dokumentasi API Reference

- [payments-and-charge.md](./payments-and-charge.md) — 8 endpoint checkout, active reconciliation, cancel, dan refund standar.
- [webhooks-midtrans-and-iris.md](./webhooks-midtrans-and-iris.md) — 4 endpoint public webhook Midtrans Pay-In & IRIS Payout beserta rumus SHA-512.
- [admin-payments-and-refunds.md](./admin-payments-and-refunds.md) — 5 endpoint Admin Finance (listing, gateway inquiry, manual reconciliation, admin refund).
- [websocket-gateway.md](./websocket-gateway.md) — Protokol real-time Socket.IO `PaymentGateway`, room IDOR guard, dan snippet `socket.io-client`.
- [error-codes.md](./error-codes.md) — Katalog seluruh `ErrorCode`, raw error Midtrans, dan matriks aksi UI.
- [internal-contract-and-events.md](./internal-contract-and-events.md) — `PAYMENT_CONTRACT`, dependensi `ORDER_CONTRACT`, 9 emitted events, 7 listened events, dan status cron (`0` scheduler).
