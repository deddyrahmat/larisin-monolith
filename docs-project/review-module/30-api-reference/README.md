---
title: Referensi API & Kontrak — Review Module
module: review-module
doc_type: reference
status: stable
owner: "@team-review"
last_reviewed: 2026-11-24
source_of_truth:
  - src/main.ts
  - .env.example
  - src/app.module.ts
  - src/core/interceptors/ResponseInterceptor.ts
  - src/core/exceptions/GlobalExceptionFilter.ts
  - src/core/security/api-rate-limit.guard.ts
  - src/core/utils/pagination.ts
  - src/modules/review/controller/review.controller.ts
  - src/modules/review/controller/review-media.controller.ts
  - src/modules/review/controller/comment.controller.ts
  - src/modules/review/controller/admin.review.controller.ts
  - src/modules/review/service/review.service.ts
---

# Referensi API & Kontrak — Review Module

Dokumen ini menjadi panduan rujukan utama (*entry point*) untuk seluruh antarmuka **REST API**, standar *envelope* response/error, kebijakan *rate limiting*, paginasi, serta kontrak internal lintas modul yang dimiliki dan dikonsumsi oleh **Review Module** pada **Larisin Monolith**.

---

## 1. Base URL, Transport & Konvensi Global

Seluruh endpoint `review-module` berjalan di dalam satu proses **NestJS 12** menggunakan **Fastify Adapter** (`@nestjs/platform-fastify`) dengan prefix global `/api/v1` yang dikonfigurasi pada `src/main.ts`.

| Aspek | Nilai Aktual (Code-Verified) | Sumber Konfigurasi |
|---|---|---|
| **Base URL (Local Dev)** | `http://localhost:8010/api/v1` | `PORT=8010` di `.env.example` |
| **Fallback Port** | `http://localhost:8000/api/v1` | `process.env.PORT \|\| 8000` di `src/main.ts` |
| **Global Prefix** | `/api/v1` | `app.setGlobalPrefix('api/v1')` di `src/main.ts` |
| **Validation Pipe** | `ValidationPipe({ whitelist: true, transform: true })` | Global pipe di `src/main.ts` |
| **Multipart File Limit** | `50 MB` (`50 * 1024 * 1024` bytes) | `@fastify/multipart` di `src/main.ts` |
| **Autentikasi** | `Authorization: Bearer <access_token>` atau HttpOnly Cookie sesi | `JwtAuthGuard` (`src/modules/auth/jwt-auth.guard.ts`) |
| **Header Klien Opsional** | `X-Client-App`, `X-Client-Type`, `X-Request-ID`, `X-Trace-Id` | `enableCors()` di `src/main.ts` & `ResponseInterceptor.ts` |
| **Header Observability** | `x-trace-id`, `x-response-time`, `X-RateLimit-*`, `Retry-After` | `ResponseInterceptor.ts`, `ApiRateLimitGuard`, `GlobalExceptionFilter.ts` |

> [!NOTE]
> Meskipun `ValidationPipe({ whitelist: true, transform: true })` aktif secara global, validasi DTO hanya berjalan pada parameter `@Body()` yang bertipe **class** dengan dekorator `class-validator` (saat ini hanya `UpdateReviewDto` pada `PATCH /api/v1/reviews/:id`). Endpoint lain di `review-module` masih menggunakan `@Body() body: any` atau tipe *interface* TypeScript *inline* yang terhapus saat kompilasi.

---

## 2. Format Response Standar (Success Envelope)

Setiap response HTTP sukses dibungkus otomatis oleh global interceptor **`ResponseInterceptor`** (`src/core/interceptors/ResponseInterceptor.ts`) menjadi format *envelope* berikut:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": {},
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T10:30:00.000Z",
    "path": "/api/v1/reviews/rev_01",
    "requestId": "req-1a2b3c4d",
    "durationMs": 14
  }
}
```

### Perilaku Khusus `ResponseInterceptor` pada `review-module`

1. **Pass-Through `meta.aggregate` dan Penghapusan Key Duplikat `reviews`**:
   Method `ReviewService.getProductReviews()` mengembalikan objek `{ aggregate, reviews, data: mapped, meta: { total, page, limit, totalPages } }`. Ketika melewati `ResponseInterceptor` (baris 118–138):
   - Karena properti `'data'` ada pada objek kembalian, `payload` mengambil objek tersebut.
   - `data` diisi dari `payload.data` (daftar ulasan).
   - `payload.aggregate` diangkat ke dalam `meta.aggregate`.
   - `payload.meta` (`total`, `page`, `limit`, `totalPages`) digabungkan (*spread*) ke `meta` bersama `timestamp`, `path`, `requestId`, dan `durationMs`.
   - Key duplikat `payload.reviews` **otomatis dibuang** sehingga payload JSON tidak membengkak dua kali lipat.
2. **Response Controller yang Sudah Membungkus `{ success, message, data }`**:
   Beberapa handler di `ReviewMediaController` mengembalikan `{ success: true, message: '...', data: { ... } }` tanpa `statusCode` dan `meta`. `ResponseInterceptor` tetap menormalkannya ke *envelope* standar dengan mempertahankan `message` dan `data`.
3. **Header & Slow Request Profiling**:
   Interceptor selalu melampirkan header `x-trace-id` dan `x-response-time`, serta mencatat log peringatan `[SLOW REQUEST]` di stdout apabila `durationMs ≥ 1000`.

---

## 3. Format Error Standar (Error Envelope)

Seluruh exception HTTP maupun error tak tertangani ditangkap oleh global filter **`GlobalExceptionFilter`** (`src/core/exceptions/GlobalExceptionFilter.ts`) dan diformat menjadi:

```json
{
  "success": false,
  "statusCode": 404,
  "message": "Ulasan tidak ditemukan.",
  "data": null,
  "error": {
    "code": "REVIEW_NOT_FOUND",
    "details": {
      "reviewId": "rev_tidak_ada"
    }
  },
  "meta": {
    "timestamp": "2026-11-24T10:35:00.000Z",
    "path": "/api/v1/reviews/rev_tidak_ada",
    "requestId": "req-9z8y7x6w"
  }
}
```

> [!WARNING] Implementation Note
> Pada `GlobalExceptionFilter.resolveErrorCode()` (baris 16–25), filter memeriksa `payload.error` **sebelum** `payload.code`. Akibatnya:
>
> - Exception kustom `AppException` (`BadRequestAppException`, `NotFoundAppException`, dll.) menghasilkan `error.code` sesuai enum `ErrorCode` (misalnya `"REVIEW_NOT_FOUND"`, `"BAD_REQUEST"`).
> - Exception bawaan NestJS (`BadRequestException` dari `ValidationPipe`, `ParseIntPipe`, `FileUploaderService`, atau `FileGatewayAdapter`) memiliki properti `error: "Bad Request"`, sehingga `error.code` di JSON response bernilai `"Bad Request"` (bukan `"VALIDATION_ERROR"` atau `"BAD_REQUEST"`).
> - Error mentah Prisma (`P2025`, `P2002`, `P2003`, `PrismaClientValidationError`) tidak ditangani secara spesifik dan jatuh ke HTTP **500** dengan `error.code: "INTERNAL_SERVER_ERROR"`.
>
> Lihat rincian lengkap dan panduan pemulihan UI di [Katalog Kode Error](./error-codes.md).

---

## 4. Kebijakan Rate Limiting (`ApiRateLimitGuard`)

`ApiRateLimitGuard` terdaftar sebagai global `APP_GUARD` di `src/app.module.ts` menggunakan penyimpanan utama **Redis** (atomik `INCR`/`EXPIRE`) dengan *fallback* *in-memory* terikat (*bounded FIFO*, maksimal 20.000 key) agar layanan tetap terlindungi (*fail-closed*) saat Redis restart.

Karena tidak ada controller di `review-module` yang memasang dekorator `@RateLimitTier(...)` atau `@SkipRateLimit()`, seluruh endpoint `review-module` otomatis diklasifikasikan oleh `classifyApiRateLimitTier()` ke dalam dua tier berikut:

| Tier | Metode HTTP pada `review-module` | Kuota Default | Env Override | Window Default |
|---|---|---|---|---|
| **`mutation`** | `POST`, `PUT`, `PATCH`, `DELETE` | **90 req / 60 detik** | `API_RATE_LIMIT_MUTATION_MAX` | `API_RATE_LIMIT_WINDOW_SEC` (`60`) |
| **`public_read`** | `GET` (publik maupun terautentikasi) | **240 req / 60 detik** | `API_RATE_LIMIT_PUBLIC_READ_MAX` | `API_RATE_LIMIT_WINDOW_SEC` (`60`) |

Setiap response menyertakan header standar:

- `X-RateLimit-Limit`: Batas maksimal permintaan dalam satu jendela waktu.
- `X-RateLimit-Remaining`: Sisa kuota pada jendela aktif.
- `X-RateLimit-Reset`: UNIX timestamp (detik) saat kuota direset.
- `Retry-After`: Detik tunggu (RFC 9110), selalu dilampirkan saat HTTP **429 `RATE_LIMIT_EXCEEDED`**.

> [!WARNING] Implementation Note
>
> 1. **Kunci Rate Limit Berbasis IP (Bukan Per-User)**: Karena `ApiRateLimitGuard` dieksekusi sebagai global `APP_GUARD` **sebelum** route-level `JwtAuthGuard`, objek `request.user` masih `undefined`. Akibatnya kunci Redis selalu menggunakan `ratelimit:api:{tier}:ip:{clientIp}` — seluruh pengguna di balik NAT/Wi-Fi kantor yang sama berbagi satu kuota IP.
> 2. **Tidak Memakai `MediaUploadRateLimiter`**: Meskipun `FileGatewayModule` menyediakan `MediaUploadRateLimiter` (15 req/60 detik per-user), `ReviewMediaController` belum menginjeksinya. Seluruh endpoint unggah media saat ini hanya dibatasi tier `mutation` (90 req/60 detik per-IP).

---

## 5. Standar Paginasi

Endpoint daftar ulasan publik (`GET /reviews`, `GET /reviews/product/:productId`) dan daftar moderasi admin (`GET /admin/reviews`) menggunakan parameter query `page` dan `limit` dengan *helper* `createPaginationMeta()` (`src/core/utils/pagination.ts`):

| Parameter | Tipe | Default | Keterangan |
|---|---|---|---|
| `page` | `integer` (`ParseIntPipe`) | `1` | Nomor halaman berbasis 1 (*1-indexed*) |
| `limit` | `integer` (`ParseIntPipe`) | `10` | Jumlah item per halaman |

Properti paginasi di dalam `meta`:

```json
{
  "meta": {
    "total": 42,
    "page": 1,
    "limit": 10,
    "totalPages": 5,
    "timestamp": "2026-11-24T10:30:00.000Z",
    "path": "/api/v1/reviews?productId=prod_01&page=1&limit=10",
    "requestId": "req-1a2b3c4d",
    "durationMs": 22
  }
}
```

> [!WARNING] Implementation Note
> Parameter `limit` dan `page` di `ReviewController` dan `AdminReviewController` **tidak memiliki batas atas (*unbounded `limit`*) maupun validasi nilai minimum (`≥ 1`)**. Permintaan seperti `?limit=50000` akan diteruskan langsung ke `prisma.review.findMany({ take: 50000 })` — dan pada `GET /reviews` juga memicu 50.000 panggilan paralel `USER_CONTRACT.getUser()` (N+1 query). Sementara `?page=0` atau `?limit=-5` memicu `skip`/`take` negatif yang menyebabkan error Prisma HTTP 500.

---

## 6. Master Index — Seluruh 18 REST Endpoints

Berikut daftar lengkap seluruh **18 endpoint REST** yang terdaftar di keempat controller `review-module`:

| No | Method | Path (`/api/v1/...`) | Controller | Auth / Guard | Rate Tier | Status Sukses | Dokumentasi Detail |
|---|---|---|---|---|---|---|---|
| 1 | `GET` | `/reviews/eligibilities` | `ReviewController` | `JwtAuthGuard` | `public_read` | `200` | [Reviews & Eligibility](./reviews-and-eligibility.md#1-get-apiv1reviewseligibilities) |
| 2 | `GET` | `/reviews/eligibility` | `ReviewController` | `JwtAuthGuard` | `public_read` | `200` | [Reviews & Eligibility](./reviews-and-eligibility.md#2-get-apiv1reviewseligibility-alias) |
| 3 | `POST` | `/reviews` | `ReviewController` | `JwtAuthGuard` | `mutation` | `201` | [Reviews & Eligibility](./reviews-and-eligibility.md#3-post-apiv1reviews) |
| 4 | `PATCH` | `/reviews/:id` | `ReviewController` | `JwtAuthGuard` | `mutation` | `200` | [Reviews & Eligibility](./reviews-and-eligibility.md#4-patch-apiv1reviewsid) |
| 5 | `POST` | `/reviews/:id/vote` | `ReviewController` | `JwtAuthGuard` | `mutation` | `201` | [Reviews & Eligibility](./reviews-and-eligibility.md#5-post-apiv1reviewsidvote) |
| 6 | `GET` | `/reviews/:id` | `ReviewController` | `JwtAuthGuard` | `public_read` | `200` | [Reviews & Eligibility](./reviews-and-eligibility.md#6-get-apiv1reviewsid) |
| 7 | `GET` | `/reviews` | `ReviewController` | Publik | `public_read` | `200` | [Reviews & Eligibility](./reviews-and-eligibility.md#7-get-apiv1reviews) |
| 8 | `GET` | `/reviews/product/:productId` | `ReviewController` | Publik | `public_read` | `200` | [Reviews & Eligibility](./reviews-and-eligibility.md#8-get-apiv1reviewsproductproductid) |
| 9 | `POST` | `/reviews/:reviewId/media/photo` | `ReviewMediaController` | `JwtAuthGuard` | `mutation` | `201` | [Review Media Upload](./review-media-upload.md#1-post-apiv1reviewsreviewidmediaphoto) |
| 10 | `POST` | `/reviews/:reviewId/media/video/initiate` | `ReviewMediaController` | `JwtAuthGuard` | `mutation` | `201` | [Review Media Upload](./review-media-upload.md#2-post-apiv1reviewsreviewidmediavideoinitiate) |
| 11 | `POST` | `/reviews/:reviewId/media/video/part` | `ReviewMediaController` | `JwtAuthGuard` | `mutation` | `201` | [Review Media Upload](./review-media-upload.md#3-post-apiv1reviewsreviewidmediavideopart) |
| 12 | `POST` | `/reviews/:reviewId/media/video/abort` | `ReviewMediaController` | `JwtAuthGuard` | `mutation` | `201` | [Review Media Upload](./review-media-upload.md#4-post-apiv1reviewsreviewidmediavideoabort) |
| 13 | `POST` | `/reviews/:reviewId/media/video/complete` | `ReviewMediaController` | `JwtAuthGuard` | `mutation` | `201` | [Review Media Upload](./review-media-upload.md#5-post-apiv1reviewsreviewidmediavideocomplete) |
| 14 | `DELETE` | `/reviews/:reviewId/media/:mediaId` | `ReviewMediaController` | `JwtAuthGuard` | `mutation` | `200` | [Review Media Upload](./review-media-upload.md#6-delete-apiv1reviewsreviewidmediamediaid) |
| 15 | `POST` | `/reviews/:reviewId/comments` | `CommentController` | `JwtAuthGuard` | `mutation` | `201` | [Comments & Admin](./comments-and-admin-moderation.md#1-post-apiv1reviewsreviewidcomments) |
| 16 | `DELETE` | `/reviews/:reviewId/comments/:commentId` | `CommentController` | `JwtAuthGuard` | `mutation` | `200` | [Comments & Admin](./comments-and-admin-moderation.md#2-delete-apiv1reviewsreviewidcommentscommentid) |
| 17 | `GET` | `/admin/reviews` | `AdminReviewController` | `JwtAuthGuard` + `primaryRole === 'ADMIN'` | `public_read` | `200` | [Comments & Admin](./comments-and-admin-moderation.md#3-get-apiv1adminreviews) |
| 18 | `PUT` | `/admin/reviews/:id/status` | `AdminReviewController` | `JwtAuthGuard` + `primaryRole === 'ADMIN'` | `mutation` | `200` | [Comments & Admin](./comments-and-admin-moderation.md#4-put-apiv1adminreviewsidstatus) |

---

## 7. Peta Dokumen Referensi API & Kontrak

- [API Ulasan, Eligibility & Helpful Vote](./reviews-and-eligibility.md) — 8 endpoint `ReviewController`.
- [API Unggah Media Foto & Video Multipart](./review-media-upload.md) — 6 endpoint `ReviewMediaController` + pemetaan File Gateway.
- [API Komentar & Moderasi Admin](./comments-and-admin-moderation.md) — 2 endpoint `CommentController`, 2 endpoint `AdminReviewController`, serta daftar bug otorisasi P0.
- [Katalog Kode Error](./error-codes.md) — Enum `ErrorCode`, raw NestJS exceptions, raw Prisma errors, dan aksi pemulihan UI.
- [Internal Contract, Domain Events & Cron Schedulers](./internal-contract-and-events.md) — `REVIEW_CONTRACT`, `USER_CONTRACT`, `ORDER_CONTRACT`, 3 emitted events, 1 listened event, dan 3 `@Cron` schedulers.

### Referensi Lintas Bagian

- [Ringkasan Modul Review](../README.md)
- [Arsitektur Modul Review](../00-overview/architecture.md)
- [ERD & Kamus Data](../10-data-model/erd-and-data-dictionary.md)
- [Kontrol Keamanan](../40-security/security-controls.md)
- [Integrasi Frontend B2C — Order Sync & Wizard](../60-frontend-integration/b2c-order-review-sync-and-wizard.md)
