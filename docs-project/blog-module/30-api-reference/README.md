---
title: Referensi API & Internal Events — Blog Module
module: blog-module
doc_type: reference
status: stable
owner: "@team-blog"
last_reviewed: 2026-11-24
source_of_truth:
  - src/main.ts
  - src/app.module.ts
  - src/app.controller.ts
  - .env.example
  - src/core/interceptors/ResponseInterceptor.ts
  - src/core/exceptions/GlobalExceptionFilter.ts
  - src/core/security/api-rate-limit.guard.ts
  - src/modules/blog/blog.module.ts
  - src/modules/blog/controller/blog.controller.ts
  - src/modules/blog/controller/blog-media.controller.ts
  - src/modules/blog/controller/categories.controller.ts
  - src/modules/blog/controller/tags.controller.ts
  - src/modules/blog/service/blog.service.ts
---

# Referensi API & Internal Events — Blog Module

Dokumen ini menjadi panduan rujukan utama (*entry point*) untuk seluruh antarmuka **REST API**, standar *envelope* response dan error, kebijakan *rate limiting*, aturan paginasi, serta batas modul internal (`EventEmitter2` dan kontrak lintas modul) pada **Blog Module** di **Larisin Monolith**.

---

## 1. Base URL, Transport & Konvensi Global

Seluruh endpoint `blog-module` berjalan di dalam satu proses **NestJS 12** menggunakan **Fastify Adapter** (`@nestjs/platform-fastify`) dengan prefix global `/api/v1` yang dikonfigurasi pada `src/main.ts`.

| Aspek | Nilai Aktual (Code-Verified) | Sumber Konfigurasi |
|---|---|---|
| **Base URL (Local Dev)** | `http://localhost:8010/api/v1` | `PORT=8010` di `.env.example` |
| **Fallback Port** | `http://localhost:8000/api/v1` | `process.env.PORT \|\| 8000` di `src/main.ts` |
| **Global Prefix** | `/api/v1` | `app.setGlobalPrefix('api/v1')` di `src/main.ts` |
| **Validation Pipe** | `ValidationPipe({ whitelist: true, transform: true })` | Global pipe di `src/main.ts` |
| **Multipart File Limit** | `50 MB` (`50 * 1024 * 1024` bytes) | `@fastify/multipart` di `src/main.ts` |
| **Autentikasi Admin** | `Authorization: Bearer <access_token>` atau HttpOnly Cookie sesi | `JwtAuthGuard` (`src/modules/auth/jwt-auth.guard.ts`) |
| **Header Klien Opsional** | `X-Client-App`, `X-Client-Type`, `X-Request-ID`, `X-Trace-Id` | `enableCors()` di `src/main.ts` & `ResponseInterceptor.ts` |
| **Header Observability** | `x-trace-id`, `x-response-time`, `X-RateLimit-*`, `Retry-After` | `ResponseInterceptor.ts`, `ApiRateLimitGuard`, `GlobalExceptionFilter.ts` |

> [!NOTE]
> **Tidak Ada Endpoint Health-Check Terminus**: Larisin Monolith saat ini **tidak** menginstal `TerminusModule` dan **tidak** mengekspos endpoint pemeriksaan kesehatan (`/health` maupun `/api/v1/health`). Satu-satunya route root pada `AppController` (`src/app.controller.ts`) adalah `GET /api/v1` (`getHello()`). Meskipun `classifyApiRateLimitTier()` di `api-rate-limit.guard.ts` mengecualikan path `/health` dan `/api/v1/health` dari rate limiting, handler HTTP untuk path tersebut belum diimplementasikan.

---

## 2. Format Response Standar (Success Envelope)

Setiap response HTTP sukses dibungkus otomatis oleh global interceptor **`ResponseInterceptor`** (`src/core/interceptors/ResponseInterceptor.ts`) menjadi format *envelope* standar berikut:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": {},
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T10:30:00.000Z",
    "path": "/api/v1/blog/articles/review-gadgeton-ultraphone-15-pro-content-creator",
    "requestId": "req-1a2b3c4d",
    "durationMs": 14
  }
}
```

### Perilaku Khusus `ResponseInterceptor` pada `blog-module`

1. **Paginated List Pass-Through**:
   `BlogService.findAllPublic()` dan `BlogService.findAllAdmin()` mengembalikan `{ data: [...], meta: { total, page, limit, totalPages } }`. Karena key `'data'` ada di objek kembalian, `ResponseInterceptor` mengekstrak `payload.data` sebagai `data` dan menggabungkan (*spread*) `payload.meta` bersama `timestamp`, `path`, `requestId`, serta `durationMs`.
2. **Media Upload Pass-Through**:
   `FileUploaderService.uploadImageFromRequest()` mengembalikan `{ data: FileGatewayUploadResult }`, sehingga `ResponseInterceptor` langsung mengangkat objek snake_case `FileGatewayUploadResult` ke properti `data` (tanpa duplikasi `data.data`).
3. **Response `{ success: true }` dari `incrementViews` dan `delete`**:
   `BlogService.incrementViews()` dan `BlogService.delete()` mengembalikan `{ success: true }` tanpa `statusCode` dan `meta`. Karena tidak mengandung key `'data'`, `ResponseInterceptor` membungkusnya sehingga hasil akhir JSON menjadi `"data": { "success": true }`.
4. **Header & Slow Request Profiling**:
   Interceptor selalu melampirkan header `x-trace-id` dan `x-response-time`, serta mencetak peringatan `[SLOW REQUEST]` pada stdout apabila `durationMs ≥ 1000`.

---

## 3. Format Error Standar (Error Envelope)

Seluruh exception HTTP maupun error tak tertangani ditangkap oleh global filter **`GlobalExceptionFilter`** (`src/core/exceptions/GlobalExceptionFilter.ts`) dan diformat menjadi:

```json
{
  "success": false,
  "statusCode": 404,
  "message": "Artikel tidak ditemukan",
  "data": null,
  "error": {
    "code": "NOT_FOUND",
    "details": null
  },
  "meta": {
    "timestamp": "2026-11-24T10:35:00.000Z",
    "path": "/api/v1/blog/articles/slug-tidak-ada",
    "requestId": "req-9z8y7x6w"
  }
}
```

> [!WARNING] Implementation Note
> Pada `GlobalExceptionFilter.resolveErrorCode()` (baris 16–25), filter memeriksa `payload.error` **sebelum** `payload.code`. Konsekuensinya:
>
> - Exception kustom `AppException` (`NotFoundAppException`, `ConflictAppException`, `BadRequestAppException`, `UnauthorizedAppException`, `ForbiddenAppException`, `TooManyRequestsAppException`) menghasilkan `error.code` sesuai enum `ErrorCode` (misalnya `"NOT_FOUND"`, `"CONFLICT"`, `"INSUFFICIENT_PERMISSION"`).
> - Exception bawaan NestJS (`BadRequestException` dari `ValidationPipe`, `ParseIntPipe`, `FileUploaderService`, atau `FileGatewayAdapter`) memiliki field `error: "Bad Request"`, sehingga `error.code` pada JSON response bernilai `"Bad Request"` (bukan `"VALIDATION_ERROR"` atau `"BAD_REQUEST"`). Demikian pula `InternalServerErrorException` dari `FileGatewayAdapter` menghasilkan `error.code: "Internal Server Error"`.
> - Error mentah Prisma (`P2002`, `PrismaClientValidationError`) tidak dipetakan secara khusus dan jatuh ke HTTP **500** dengan `error.code: "INTERNAL_SERVER_ERROR"`. Di environment non-production (`NODE_ENV !== 'production'`), `error.details` menyertakan `{ name, stack }`.
>
> Lihat tabel lengkap kode error dan strategi pemulihan frontend di [Katalog Kode Error & Internal Events](./error-codes-and-events.md).

---

## 4. Kebijakan Rate Limiting (`ApiRateLimitGuard`)

`ApiRateLimitGuard` terdaftar sebagai global `APP_GUARD` di `src/app.module.ts`. Guard ini menggunakan **Redis** (atomik `INCR`/`EXPIRE`) sebagai penyimpanan utama dan *in-memory bounded FIFO* (maksimal 20.000 key) sebagai *fallback* agar proteksi tetap aktif (*fail-closed*) saat Redis restart.

Karena tidak ada satu pun controller di `blog-module` yang menggunakan dekorator `@RateLimitTier(...)` maupun `@SkipRateLimit()`, seluruh 17 endpoint `blog-module` diklasifikasikan otomatis oleh `classifyApiRateLimitTier()` ke dalam dua tier berikut:

| Tier | Metode HTTP pada `blog-module` | Kuota Default | Env Override | Window Default |
|---|---|---|---|---|
| **`public_read`** | `GET` (publik maupun admin CMS) | **240 req / 60 detik** | `API_RATE_LIMIT_PUBLIC_READ_MAX` | `API_RATE_LIMIT_WINDOW_SEC` (`60`) |
| **`mutation`** | `POST`, `PUT`, `PATCH`, `DELETE` | **90 req / 60 detik** | `API_RATE_LIMIT_MUTATION_MAX` | `API_RATE_LIMIT_WINDOW_SEC` (`60`) |

Setiap response menyertakan header standar:

- `X-RateLimit-Limit`: Batas maksimal permintaan pada jendela aktif.
- `X-RateLimit-Remaining`: Sisa kuota pada jendela aktif.
- `X-RateLimit-Reset`: UNIX timestamp (detik) saat kuota direset.
- `Retry-After`: Detik tunggu sesuai RFC 9110, selalu dilampirkan saat HTTP **429 `RATE_LIMIT_EXCEEDED`**.

> [!WARNING] Implementation Note
>
> 1. **Kunci Rate Limit Berbasis IP (Bukan Per-User)**: Karena `ApiRateLimitGuard` dieksekusi sebagai global `APP_GUARD` **sebelum** route-level `JwtAuthGuard`, properti `request.user` masih `undefined`. Akibatnya key Redis selalu `ratelimit:api:{tier}:ip:{clientIp}` — beberapa admin di balik IP kantor/NAT yang sama berbagi kuota yang sama.
> 2. **Upload Media Tanpa `MediaUploadRateLimiter`**: Meskipun `FileGatewayModule` menyediakan `MediaUploadRateLimiter` (`15 req / 60 detik` per user), `BlogMediaController` tidak menginjeksinya. Ketiga endpoint unggah media hanya terkena tier `mutation` (`90 req / 60 detik` per IP).

---

## 5. Standar Paginasi

Endpoint daftar artikel (`GET /api/v1/blog/articles` dan `GET /api/v1/admin/blog/articles`) menggunakan parameter query `page` dan `limit` berbasis offset (*offset pagination*):

| Parameter | Tipe | Default | Keterangan |
|---|---|---|---|
| `page` | `integer` (`ParseIntPipe({ optional: true })`) | `1` | Nomor halaman berbasis 1 (*1-indexed*) |
| `limit` | `integer` (`ParseIntPipe({ optional: true })`) | `10` | Jumlah artikel per halaman |

Struktur properti paginasi di dalam `meta`:

```json
{
  "meta": {
    "total": 25,
    "page": 1,
    "limit": 10,
    "totalPages": 3,
    "timestamp": "2026-11-24T10:30:00.000Z",
    "path": "/api/v1/blog/articles?page=1&limit=10",
    "requestId": "req-1a2b3c4d",
    "durationMs": 18
  }
}
```

> [!WARNING] Implementation Note
>
> 1. **Tidak Ada `hasNext` / `hasPrev`**: Objek `meta` hanya menyertakan `{ total, page, limit, totalPages }`. Klien frontend harus menghitung navigasi halaman sendiri (`hasNext = page < totalPages`, `hasPrev = page > 1`).
> 2. **Unbounded `limit` & Tanpa Validasi Nilai Negatif**: Baik `BlogController` maupun `BlogService` **tidak membatasi batas atas `limit`** (misalnya `Math.min(limit, 100)`) dan tidak memvalidasi `page ≥ 1` atau `limit ≥ 1`. Mengirim `?limit=10000` akan diteruskan langsung ke `prisma.article.findMany({ take: 10000 })` lengkap dengan kolom `@db.Text content` dan seluruh relasi, berpotensi membebani memori server. Mengirim `?page=-1` atau `?limit=-5` menghasilkan `skip`/`take` negatif yang memicu error Prisma HTTP **500**. Nilai `0` (`?page=0` atau `?limit=0`) diam-diam jatuh ke default (`1` / `10`) karena operator falsy `||`.

---

## 6. Master Index — Seluruh 17 REST Endpoints

Berikut daftar lengkap seluruh **17 endpoint REST** yang terdaftar di keempat controller `blog-module`:

| No | Method | Path (`/api/v1/...`) | Controller | Auth / Guard | Rate Tier | Status Sukses | Dokumentasi Detail |
|---|---|---|---|---|---|---|---|
| 1 | `GET` | `/blog/articles` | `BlogController` | Publik | `public_read` | `200` | [Public Blog & Taxonomy](./public-blog-and-taxonomy.md#1-get-apiv1blogarticles) |
| 2 | `GET` | `/blog/articles/featured` | `BlogController` | Publik | `public_read` | `200` | [Public Blog & Taxonomy](./public-blog-and-taxonomy.md#2-get-apiv1blogarticlesfeatured) |
| 3 | `GET` | `/blog/articles/:slug` | `BlogController` | Publik | `public_read` | `200` | [Public Blog & Taxonomy](./public-blog-and-taxonomy.md#3-get-apiv1blogarticlesslug) |
| 4 | `GET` | `/blog/articles/:slug/related` | `BlogController` | Publik | `public_read` | `200` | [Public Blog & Taxonomy](./public-blog-and-taxonomy.md#4-get-apiv1blogarticlesslugrelated) |
| 5 | `PATCH` | `/blog/articles/:slug/views` | `BlogController` | Publik | `mutation` | `200` | [Public Blog & Taxonomy](./public-blog-and-taxonomy.md#5-patch-apiv1blogarticlesslugviews) |
| 6 | `GET` | `/blog/categories` | `CategoriesController` | Publik | `public_read` | `200` | [Public Blog & Taxonomy](./public-blog-and-taxonomy.md#6-get-apiv1blogcategories) |
| 7 | `GET` | `/blog/tags` | `TagsController` | Publik | `public_read` | `200` | [Public Blog & Taxonomy](./public-blog-and-taxonomy.md#7-get-apiv1blogtags) |
| 8 | `GET` | `/admin/blog/articles` | `BlogController` | `JwtAuthGuard` + `PermissionsGuard` (`blog:read_all` / `blog:manage`) | `public_read` | `200` | [Admin Articles & Categories](./admin-articles-and-categories.md#1-get-apiv1adminblogarticles) |
| 9 | `GET` | `/admin/blog/articles/:id` | `BlogController` | `JwtAuthGuard` + `PermissionsGuard` (`blog:read_all` / `blog:manage`) | `public_read` | `200` | [Admin Articles & Categories](./admin-articles-and-categories.md#2-get-apiv1adminblogarticlesid) |
| 10 | `POST` | `/admin/blog/articles` | `BlogController` | `JwtAuthGuard` + `PermissionsGuard` (`blog:create` / `blog:manage`) | `mutation` | `201` | [Admin Articles & Categories](./admin-articles-and-categories.md#3-post-apiv1adminblogarticles) |
| 11 | `PUT` | `/admin/blog/articles/:id` | `BlogController` | `JwtAuthGuard` + `PermissionsGuard` (`blog:update` / `blog:manage`) | `mutation` | `200` | [Admin Articles & Categories](./admin-articles-and-categories.md#4-put-apiv1adminblogarticlesid) |
| 12 | `DELETE` | `/admin/blog/articles/:id` | `BlogController` | `JwtAuthGuard` + `PermissionsGuard` (`blog:delete` / `blog:manage`) | `mutation` | `200` | [Admin Articles & Categories](./admin-articles-and-categories.md#5-delete-apiv1adminblogarticlesid) |
| 13 | `POST` | `/admin/blog/categories` | `CategoriesController` | `JwtAuthGuard` + `PermissionsGuard` (`blog:create` / `blog:manage`) | `mutation` | `201` | [Admin Articles & Categories](./admin-articles-and-categories.md#6-post-apiv1adminblogcategories) |
| 14 | `PUT` | `/admin/blog/categories/:id` | `CategoriesController` | `JwtAuthGuard` + `PermissionsGuard` (`blog:update` / `blog:manage`) | `mutation` | `200` | [Admin Articles & Categories](./admin-articles-and-categories.md#7-put-apiv1adminblogcategoriesid) |
| 15 | `POST` | `/blogs/:blogId/media/cover` | `BlogMediaController` | **Tanpa Guard (P0)** | `mutation` | `201` | [Blog Media Upload](./blog-media-upload.md#1-post-apiv1blogsblogidmediacover) |
| 16 | `POST` | `/blogs/:blogId/media/inline` | `BlogMediaController` | **Tanpa Guard (P0)** | `mutation` | `201` | [Blog Media Upload](./blog-media-upload.md#2-post-apiv1blogsblogidmediainline) |
| 17 | `POST` | `/admin/blog/upload` | `BlogMediaController` | **Tanpa Guard (P0)** | `mutation` | `201` | [Blog Media Upload](./blog-media-upload.md#3-post-apiv1adminblogupload) |

---

## 7. Peta Dokumen Referensi API & Internal Events

- [API Publik Blog & Taksonomi](./public-blog-and-taxonomy.md) — 7 endpoint publik (daftar artikel, featured, detail, terkait, view counter, kategori, dan tag populer).
- [API Admin Artikel & Kategori](./admin-articles-and-categories.md) — 7 endpoint CMS admin dengan `JwtAuthGuard` & `PermissionsGuard` serta spesifikasi lengkap 4 DTO.
- [API Unggah Media Blog](./blog-media-upload.md) — 3 endpoint `BlogMediaController`, integrasi File Gateway (`:8001`), dan temuan keamanan P0.
- [Katalog Kode Error & Internal Events](./error-codes-and-events.md) — Katalog lengkap `ErrorCode`, exception mentah NestJS/Prisma, batas modul (0 kontrak), dan 5 orphan `EventEmitter2` events.

### Referensi Lintas Bagian

- [Ringkasan Blog Module](../README.md)
- [Arsitektur Blog Module](../00-overview/architecture.md)
- [ERD & Kamus Data](../10-data-model/erd-and-data-dictionary.md)
- [Katalog Permission RBAC](../40-security/permission-catalog.md)
- [Kontrol Keamanan](../40-security/security-controls.md)
- [Panduan Melindungi Endpoint Blog](../50-guides/protecting-a-blog-endpoint.md)
