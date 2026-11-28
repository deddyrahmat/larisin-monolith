---
title: Siklus Hidup Request HTTP & WebSocket serta Penanganan Error
module: platform-core
doc_type: explanation
status: stable
owner: "@platform-eng"
last_reviewed: 2026-11-28
source_of_truth:
  - src/main.ts
  - src/app.module.ts
  - src/core/security/api-rate-limit.guard.ts
  - src/core/http/client-ip.util.ts
  - src/core/interceptors/ResponseInterceptor.ts
  - src/core/exceptions/GlobalExceptionFilter.ts
  - src/core/exceptions/app.exception.ts
  - src/core/exceptions/error-codes.ts
  - src/core/adapters/socket-io.adapter.ts
  - src/core/ws/ws-ack.ts
---

# Siklus Hidup Request HTTP & WebSocket serta Penanganan Error

Dokumen ini membedah secara menyeluruh jalur eksekusi setiap permintaan (*request*) yang masuk ke **Larisin Monolith**, baik melalui **REST HTTP / SSE** maupun **WebSocket (Socket.IO)**, hingga menghasilkan amplop `ApiResponse<T>`, `ErrorResponse`, atau `WsAck<T>`.

---

## 1. Ringkasan Eksekutif & Tujuan Alur

Tanpa pipa (*pipeline*) global yang terpusat, setiap developer di 14 modul akan menulis format JSON, header tracing, dan penanganan exception secara berbeda-beda. Pipa global di `src/main.ts` dan `src/app.module.ts` menjamin bahwa:

- Setiap request HTTP terlindungi oleh `ApiRateLimitGuard` sebelum menyentuh database.
- Setiap input DTO tervalidasi dan disanitasi otomatis oleh `ValidationPipe`.
- Setiap respons sukses dan error memiliki struktur JSON konsisten serta membawa `x-trace-id` untuk korelasi log lintas-layanan.
- Koneksi non-JSON (SSE, WebSocket, `StreamableFile`, `Buffer`) tidak rusak oleh pembungkus JSON.

---

## 2. Aktor & Prasyarat

- **Aktor**: Aplikasi Klien (B2C Storefront, B2B Admin/Seller, Mobile App, Webhook Midtrans, Socket.IO Client).
- **Komponen Aktif**:
  - `FastifyAdapter({ trustProxy: true })` dengan plugin `@fastify/multipart` (50 MB) dan `@fastify/cookie`.
  - `ApiRateLimitGuard` terdaftar sebagai `APP_GUARD` di `src/app.module.ts:47-50`.
  - `ValidationPipe`, `ResponseInterceptor`, `GlobalExceptionFilter`, dan `SocketIoAdapter` terdaftar global di `src/main.ts:97-101`.

---

## 3. Diagram Alur (*Sequence Diagram*)

```mermaid
sequenceDiagram
  autonumber
  participant C as "Klien (HTTP / WS)"
  participant F as "Fastify + CORS"
  participant RL as "ApiRateLimitGuard (APP_GUARD)"
  participant RG as "Route Guards (JWT / RBAC)"
  participant VP as "ValidationPipe"
  participant CTRL as "Controller & Service"
  participant RI as "ResponseInterceptor"
  participant GEF as "GlobalExceptionFilter"

  C->>F: "HTTP Request /api/v1/..."
  F->>F: "Cek CORS, Multipart 50MB, Cookie"
  F->>RL: "Evaluasi 4-Tier Rate Limit (IP / Redis)"
  alt "Kuota Terlampaui (429)"
    RL-->>GEF: "throw TooManyRequestsAppException"
    GEF-->>C: "429 JSON + Retry-After + X-RateLimit-*"
  else "Lolos Rate Limit"
    RL->>RG: "Lanjut ke JwtAuthGuard & PermissionsGuard"
    RG->>VP: "Validasi DTO (whitelist + transform)"
    VP->>CTRL: "Eksekusi Logika Bisnis"
    alt "Sukses"
      CTRL-->>RI: "Return data / StreamableFile / SSE"
      RI-->>C: "200/201 ApiResponse + x-trace-id + x-response-time"
    else "Error / Exception"
      CTRL-->>GEF: "throw AppException / HttpException / Error"
      GEF-->>C: "4xx/5xx ErrorResponse + x-trace-id"
    end
  end
```

---

## 4. Langkah Eksekusi Detail

### 4.1 Jalur REST HTTP

1. **Fastify & CORS (`src/main.ts:20-95`)**: Fastify menyelesaikan IP klien melalui `trustProxy: true`, menyimpan `rawBody` untuk verifikasi signature webhook, mem-parsing cookie & multipart (batas 50 MB), lalu memvalidasi origin terhadap 10 origin localhost default + variabel env CORS.
2. **Global `ApiRateLimitGuard` (`src/core/security/api-rate-limit.guard.ts`)**: Berjalan **sebelum** `JwtAuthGuard` di level route. Guard mengklasifikasikan request ke salah satu dari 4 tier (`auth_sensitive`, `transactional_write`, `mutation`, `public_read`) atau `skip` (`OPTIONS`, `/health`, `/metrics`, `@SkipRateLimit()`), lalu menempelkan header `X-RateLimit-Limit`, `X-RateLimit-Remaining`, dan `X-RateLimit-Reset`.
3. **Route Guards (`JwtAuthGuard`, `PermissionsGuard`)**: Hanya berjalan pada controller/method yang mendekorasikannya. Memverifikasi token JWT HS256, menempelkan `request.user`, dan memeriksa permission global/tenant.
4. **Global `ValidationPipe` (`src/main.ts:97`)**: Mengonfigurasi `{ whitelist: true, transform: true }`. Field yang tidak dideklarasikan di DTO dihapus secara diam-diam (*stripped*), sedangkan tipe primitif (mis. query string ke `number`) ditransformasi otomatis.
5. **Controller & Service**: Menjalankan use case domain dan mengembalikan objek biasa, `{ message, data, meta, summary, aggregate }`, `StreamableFile`, atau `Observable` SSE.
6. **`ResponseInterceptor` (`src/core/interceptors/ResponseInterceptor.ts`)**:
   - Menetapkan `requestId` dari header masuk `x-trace-id` atau `request.id`, lalu menulis header respons `x-trace-id`.
   - **Bypass Otomatis**: langsung meneruskan `next.handle()` tanpa dibungkus bila:
     - `context.getType() !== 'http'` (WebSocket / RPC),
     - SSE (`@Sse()`, header `Accept: text/event-stream`, URL mengandung `/sse`, atau `response.raw.headersSent`),
     - Nilai kembalian adalah `StreamableFile` atau `Buffer`.
   - Menghitung `durationMs = Date.now() - startTime`, menulis header `x-response-time: <durationMs>ms`, dan mencetak `[SLOW REQUEST]` jika `durationMs >= 1000`.
   - Membungkus payload ke `ApiResponse<T>` (atau hanya menyuntikkan `meta.durationMs` jika controller sudah mengembalikan bentuk `{ success, statusCode, meta }`).
7. **`GlobalExceptionFilter` (`src/core/exceptions/GlobalExceptionFilter.ts`)**:
   - Jika `response.raw?.headersSent` (mis. koneksi SSE terputus), langsung menutup stream tanpa mengirim JSON agar server tidak crash.
   - Menentukan HTTP status, pesan error ternormalisasi, `error.code`, dan `error.details`.
   - Pada `NODE_ENV=production`, untuk `Error` non-HTTP, hanya mengembalikan `{ name: exception.name }` (**stack trace disembunyikan**).
   - Pada status `429 Too Many Requests`, menjamin keberadaan header RFC 9110 `Retry-After` (mengambil dari `details.retryAfterSeconds` / `details.remainingSeconds`, fallback `60` detik).

### 4.2 Jalur WebSocket (Socket.IO)

1. `SocketIoAdapter` (`src/core/adapters/socket-io.adapter.ts`) menempelkan server Socket.IO langsung ke raw Node `http.Server` milik Fastify (`fastifyInstance.server`), dengan cache per path (`/socket.io/`).
2. `ResponseInterceptor` melewati konteks `'ws'` (`L41-L43`), sehingga gateway mengembalikan amplop `WsAck<T>` memakai helper `wsOk(data)` dan `wsFail(code, message, details)` (`src/core/ws/ws-ack.ts`).
3. Jika terjadi exception pada handler WS, `GlobalExceptionFilter` (`L42-L104`) mencari fungsi callback ACK pada argumen NestJS WS, memanggilnya dengan `{ success: false, error: { code, message, details? } }`, **dan** memancarkan event `client.emit('exception', ackResponse)`.

---

## 5. Dampak Data, Header & State

| Aspek | Respons Sukses (HTTP) | Respons Error (HTTP) | WebSocket ACK Error |
|---|---|---|---|
| **Body Envelope** | `{ success: true, statusCode, message, data, error: null, meta }` | `{ success: false, statusCode, message, data: null, error: { code, details }, meta }` | `{ success: false, error: { code, message, details? } }` |
| **Header Trace** | `x-trace-id`, `x-response-time` | `x-trace-id` | Tidak berlaku (event `exception`) |
| **Header Rate Limit** | `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset` | Sama + `Retry-After` (khusus `429`) | Tidak berlaku (`ApiRateLimitGuard` skip non-HTTP) |
| **State Redis** | Increment counter `ratelimit:api:<tier>:ip:<ip>` (TTL 60s) | Sama | Diatur oleh masing-masing Gateway (mis. Presence TTL 30s) |

---

## 6. Skenario Error, Edge Cases & Mitigasi

> [!WARNING] Implementation Note — 3 Perilaku Penting di Kode Pipeline Aktual
> 1. **`ApiRateLimitGuard` Berjalan Sebelum `JwtAuthGuard`**: Karena terdaftar sebagai `APP_GUARD`, `request.user` hampir selalu `undefined` saat `ApiRateLimitGuard` dieksekusi (`api-rate-limit.guard.ts:180-186`). Akibatnya, kunci rate limit HTTP global selalu menggunakan IP (`ratelimit:api:<tier>:ip:<clientIp>`), bukan `userId`. Pembatasan per-user diterapkan di Layer 3 (mis. `MediaUploadRateLimiter`).
> 2. **Quirk Urutan `resolveErrorCode()` (`GlobalExceptionFilter.ts:19-24`)**: Filter memeriksa `payload.error` (string) **sebelum** `payload.code`. Jika Anda melempar built-in NestJS `new BadRequestException({ code: 'CUSTOM_CODE', error: 'Bad Request', message: '...' })` tanpa menggunakan subclass `AppException`, maka `error.code` di JSON respons akan terisi `'Bad Request'`, bukan `'CUSTOM_CODE'`! **Solusi**: Selalu gunakan subclass `AppException` (`BadRequestAppException`, `NotFoundAppException`, dll.) dari `src/core/exceptions/app.exception.ts` karena payload-nya hanya `{ code, message, details }`.
> 3. **Multipart Stream Terpotong / SSE Headers Sent**: Jika exception dilempar setelah streaming dimulai (`headersSent === true`), filter hanya memanggil `response.raw.end()`. Client SSE harus mengandalkan mekanisme reconnect otomatis (`EventSource`).

---

## 7. Implementasi & Referensi Kode

- Bootstrap & global registration: `src/main.ts`
- Global `APP_GUARD`: `src/app.module.ts`
- Rate limit guard: `src/core/security/api-rate-limit.guard.ts`
- Success interceptor: `src/core/interceptors/ResponseInterceptor.ts`
- Exception filter: `src/core/exceptions/GlobalExceptionFilter.ts`
- Exception hierarchy & error codes: `src/core/exceptions/app.exception.ts`, `src/core/exceptions/error-codes.ts`
- WebSocket bridge & ACK helper: `src/core/adapters/socket-io.adapter.ts`, `src/core/ws/ws-ack.ts`
- Kontrak API lengkap & daftar 51 `ErrorCode`: [`../30-api-reference/README.md`](../30-api-reference/README.md)
