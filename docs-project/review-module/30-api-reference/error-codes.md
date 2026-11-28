---
title: Katalog Kode Error & Penanganan Kesalahan — Review Module
module: review-module
doc_type: reference
status: stable
owner: "@team-review"
last_reviewed: 2026-11-24
source_of_truth:
  - src/core/exceptions/error-codes.ts
  - src/core/exceptions/app.exception.ts
  - src/core/exceptions/GlobalExceptionFilter.ts
  - src/modules/auth/jwt-auth.guard.ts
  - src/core/security/api-rate-limit.guard.ts
  - src/core/infrastructure/file-gateway/file-uploader.service.ts
  - src/core/infrastructure/file-gateway/file-gateway.adapter.ts
  - src/modules/review/controller/review.controller.ts
  - src/modules/review/controller/review-media.controller.ts
  - src/modules/review/controller/admin.review.controller.ts
  - src/modules/review/service/review.service.ts
  - src/modules/review/service/comment.service.ts
---

# Katalog Kode Error & Penanganan Kesalahan — Review Module

Dokumen ini menjadi acuan resmi bagi tim Backend dan Frontend untuk memetakan seluruh **kode error (`error.code`)**, HTTP status code, bentuk JSON *envelope* aktual, serta **aksi pemulihan UI (*UI Recovery Actions*)** yang dapat muncul pada seluruh 18 endpoint `review-module`.

---

## 1. Mekanisme Resolusi Error (`GlobalExceptionFilter`)

Setiap exception pada `review-module` ditangkap oleh `GlobalExceptionFilter` (`src/core/exceptions/GlobalExceptionFilter.ts`) dan diformat ke *envelope* standar:

```json
{
  "success": false,
  "statusCode": 400,
  "message": "Pesan error yang dapat dibaca",
  "data": null,
  "error": {
    "code": "BAD_REQUEST",
    "details": {}
  },
  "meta": {
    "timestamp": "2026-11-24T12:30:00.000Z",
    "path": "/api/v1/reviews",
    "requestId": "req-err-001"
  }
}
```

### Urutan Prioritas `resolveErrorCode()` (Baris 16–37)

1. Jika `exception` adalah `HttpException` dengan `errorResponse` berupa objek:
   - **Prioritas 1**: Jika `payload.error` berupa string non-kosong → kembalikan `payload.error` (terjadi pada exception bawaan NestJS seperti `BadRequestException` → `"Bad Request"`, `InternalServerErrorException` → `"Internal Server Error"`).
   - **Prioritas 2**: Jika `payload.code` berupa string non-kosong → kembalikan `payload.code` (terjadi pada semua subclass `AppException` seperti `BadRequestAppException`, `NotFoundAppException`, `ForbiddenAppException`, `UnauthorizedAppException`, `TooManyRequestsAppException`).
2. Jika keduanya tidak ada, fallback berdasarkan HTTP status (`400 → VALIDATION_ERROR`, `401 → UNAUTHORIZED`, `403 → FORBIDDEN`, `404 → NOT_FOUND`, `409 → CONFLICT`, `422 → UNPROCESSABLE_ENTITY`, `429 → RATE_LIMIT_EXCEEDED`, `≥ 500 → INTERNAL_SERVER_ERROR`).
3. Untuk HTTP `429`, filter otomatis melampirkan header RFC 9110 `Retry-After` (diambil dari `details.retryAfterSeconds` atau fallback `60`).

---

## 2. Katalog `AppException` `ErrorCode` pada `review-module`

### Ringkasan Matriks Error Code

| `error.code` | HTTP Status | Status Penggunaan di `review-module` | Sumber Pemicu Utama |
|---|---|---|---|
| `REVIEW_NOT_FOUND` | `404` | **Aktif** | `ReviewService.getReviewById`, `ReviewService.updateReview`, `ReviewMediaController.uploadPhoto`, `CommentService.addComment` |
| `COMMENT_NOT_FOUND` | `404` | **Aktif** | `CommentService.deleteComment` |
| `NOT_FOUND` | `404` | **Aktif** | `ReviewMediaController.deleteMedia` |
| `BAD_REQUEST` | `400` | **Aktif** | `ReviewController.getReviews`, `ReviewService.createReview`/`updateReview`, `ReviewMediaController.*`, `CommentService.addComment`, `AdminReviewController.updateStatus` |
| `FORBIDDEN` | `403` (dan `400` di `deleteComment`) | **Aktif** | `ReviewService.createReview`/`updateReview`, `ReviewMediaController.*`, `AdminReviewController.*`, `CommentService.deleteComment` (HTTP `400`!) |
| `CONFLICT` | `409` | **Belum dipakai** (lihat catatan) | Tersedia di `ErrorCode` enum, tetapi tabrakan unik (`P2002`) belum dipetakan ke `ConflictAppException` |
| `UNAUTHORIZED` | `401` | **Aktif** (via `JwtAuthGuard`) | Token autentikasi tidak dikirim (`Missing authentication token`) |
| `INVALID_TOKEN` | `401` | **Aktif** (via `JwtAuthGuard`) | Token JWT rusak, kedaluwarsa, atau `typ !== 'access'` |
| `SESSION_AUDIENCE_MISMATCH` | `401` | **Aktif** (via `JwtAuthGuard`) | Klaim `aud` JWT tidak cocok dengan header `X-Client-App` |
| `VALIDATION_ERROR` | `400` | **Fallback** (lihat catatan) | `ValidationPipe` / `ParseIntPipe` melempar raw `BadRequestException` → `error.code: "Bad Request"` |
| `RATE_LIMIT_EXCEEDED` | `429` | **Aktif** (via `ApiRateLimitGuard`) | Kuota tier `mutation` (90/60s) atau `public_read` (240/60s) per IP terlampaui |
| `INTERNAL_SERVER_ERROR` | `500` | **Aktif** (unhandled / Prisma) | Error tak tertangani, raw Prisma (`P2025`, `P2002`, `P2003`, `PrismaClientValidationError`) |

---

### Detail per Kode Error & UI Recovery Action

#### 2.1 `REVIEW_NOT_FOUND` (`404 Not Found`)

- **Pemicu**: `GET /reviews/:id`, `PATCH /reviews/:id`, `POST /reviews/:reviewId/media/photo`, `POST /reviews/:reviewId/comments` saat record `Review` tidak ditemukan di DB.
- **Contoh Envelope**:

```json
{
  "success": false,
  "statusCode": 404,
  "message": "Ulasan tidak ditemukan.",
  "data": null,
  "error": {
    "code": "REVIEW_NOT_FOUND",
    "details": {
      "reviewId": "rev_clx999"
    }
  },
  "meta": {
    "timestamp": "2026-11-24T12:30:00.000Z",
    "path": "/api/v1/reviews/rev_clx999",
    "requestId": "req-404-001"
  }
}
```

- **UI Recovery Action**: Tampilkan *empty state* "Ulasan tidak ditemukan atau sudah dihapus", tutup dialog edit/komentar, dan arahkan pengguna kembali ke daftar pesanan atau halaman detail produk.

#### 2.2 `COMMENT_NOT_FOUND` & `NOT_FOUND` (`404 Not Found`)

- **Pemicu**:
  - `COMMENT_NOT_FOUND`: `DELETE /reviews/:reviewId/comments/:commentId` jika `commentId` tidak ada.
  - `NOT_FOUND`: `DELETE /reviews/:reviewId/media/:mediaId` jika `mediaId` tidak ditemukan pada ulasan tersebut.
- **UI Recovery Action**: Perlakukan penghapusan secara idempoten di UI — hapus item dari daftar lokal dan lakukan *refetch* data ulasan agar sinkron dengan server.

#### 2.3 `BAD_REQUEST` (`400 Bad Request`)

- **Pemicu Aktual**:
  - `GET /reviews` tanpa query `productId` (`Query parameter "productId" is required`).
  - `POST /reviews` pada eligibility yang sudah `REVIEWED` (`Ulasan sudah pernah dikirimkan sebelumnya.`) atau sudah melewati `expiresAt` (`Masa pengisian ulasan telah berakhir.`).
  - `PATCH /reviews/:id` melewati 30 hari (`Batas waktu perubahan ulasan telah berakhir (30 hari sejak ulasan dibuat).`) atau `editCount ≥ 1` (`Batas maksimal perubahan ulasan telah tercapai (1 kali).`).
  - `ReviewMediaController`: field wajib `fileName`/`mimeType`/`fileSize`/`sessionId`/`partNumber`/`parts` kosong, request bukan multipart, status sesi bukan `INITIATED`/`UPLOADING`, sesi sudah `ABORTED`, atau `DELETE /:mediaId` melewati `editableUntil`.
  - `CommentService.addComment`: `parentId` tidak valid atau mencoba membalas komentar kedalaman > 1 level.
  - `AdminReviewController.updateStatus`: query `status` di luar `PUBLISHED | HIDDEN | DELETED`.
- **Contoh Envelope**:

```json
{
  "success": false,
  "statusCode": 400,
  "message": "Batas maksimal perubahan ulasan telah tercapai (1 kali).",
  "data": null,
  "error": {
    "code": "BAD_REQUEST",
    "details": {
      "reviewId": "rev_clx100",
      "editCount": 1
    }
  },
  "meta": {
    "timestamp": "2026-11-24T12:32:00.000Z",
    "path": "/api/v1/reviews/rev_clx100",
    "requestId": "req-400-001"
  }
}
```

- **UI Recovery Action**: Tampilkan `message` dari backend langsung pada *toast* atau *inline form banner*. Untuk kasus `already reviewed`, `expired`, atau `edit limit reached`, nonaktifkan tombol submit/edit dan sinkronkan ulang `GET /reviews/eligibilities`.

#### 2.4 `FORBIDDEN` (`403 Forbidden` — dan anomali `400` di `deleteComment`)

- **Pemicu Aktual**:
  - `POST /reviews`: Eligibility tidak ada, bukan milik `userId`, atau SubOrder belum `COMPLETED`.
  - `PATCH /reviews/:id` & seluruh endpoint `ReviewMediaController`: Pengguna bukan pemilik ulasan atau pemilik `VideoUploadSession`.
  - `AdminReviewController` (`GET /admin/reviews`, `PUT /admin/reviews/:id/status`): `req.user.primaryRole !== 'ADMIN'` (catatan bug P0: memblokir `SUPER_ADMIN`!).
  - `CommentService.deleteComment`: Pemanggil bukan pembuat komentar dan `role !== 'ADMIN'` (**melempar `BadRequestAppException` → HTTP `400` dengan `error.code: "FORBIDDEN"`**).
- **Contoh Envelope**:

```json
{
  "success": false,
  "statusCode": 403,
  "message": "Anda tidak memiliki hak untuk memberikan ulasan pada produk ini (transaksi belum selesai atau tidak ditemukan).",
  "data": null,
  "error": {
    "code": "FORBIDDEN",
    "details": {
      "eligibilityId": "elig_clx999",
      "userId": "usr_buyer_001"
    }
  },
  "meta": {
    "timestamp": "2026-11-24T12:33:00.000Z",
    "path": "/api/v1/reviews",
    "requestId": "req-403-001"
  }
}
```

- **UI Recovery Action**: Jangan ulangi request secara otomatis (*no auto-retry*). Tampilkan pesan izin ditolak, sembunyikan aksi edit/hapus pada item yang bukan milik pengguna, dan pastikan klien mencocokkan `error.code === 'FORBIDDEN'` (bukan hanya `statusCode === 403`) agar anomali HTTP 400 dari `deleteComment` tetap tertangani.

#### 2.5 `CONFLICT` (`409 Conflict`)

- **Status Aktual**: Kode `ErrorCode.CONFLICT` tersedia di `src/core/exceptions/error-codes.ts`, namun **belum digunakan di satu pun file `src/modules/review/`**.
- **Dampak Nyata**: Skenario konflik konkurensi seperti double-submit `POST /reviews` (`Review.eligibilityId @unique`) atau double-click `POST /reviews/:id/vote` (`ReviewVote @@unique([reviewId, userId])`) saat ini memicu raw Prisma `P2002` → HTTP **500 `INTERNAL_SERVER_ERROR`**.
- **UI Recovery Action**: Terapkan *button loading lock* (*idempotency guard* sisi UI) pada tombol Kirim Ulasan dan tombol Vote; jika `409 CONFLICT` diterapkan di masa depan, *refetch* state terbaru dari server.

#### 2.6 `UNAUTHORIZED` / `INVALID_TOKEN` / `SESSION_AUDIENCE_MISMATCH` (`401 Unauthorized`)

- **Pemicu Aktual** (`JwtAuthGuard` di `src/modules/auth/jwt-auth.guard.ts`):
  - `UNAUTHORIZED`: Header `Authorization: Bearer ...` maupun cookie akses tidak ada.
  - `INVALID_TOKEN`: JWT gagal verifikasi tanda tangan, kedaluwarsa (> 15 menit), atau `payload.typ !== 'access'`.
  - `SESSION_AUDIENCE_MISMATCH`: Token dari aplikasi berbeda (misalnya token portal B2B dipakai di storefront B2C).
- **Contoh Envelope**:

```json
{
  "success": false,
  "statusCode": 401,
  "message": "Invalid or expired token",
  "data": null,
  "error": {
    "code": "INVALID_TOKEN",
    "details": null
  },
  "meta": {
    "timestamp": "2026-11-24T12:34:00.000Z",
    "path": "/api/v1/reviews/eligibilities",
    "requestId": "req-401-001"
  }
}
```

- **UI Recovery Action**: Untuk `INVALID_TOKEN`, jalankan *silent refresh* satu kali via endpoint refresh token lalu ulangi request; untuk `UNAUTHORIZED` atau `SESSION_AUDIENCE_MISMATCH` (atau jika refresh gagal), bersihkan sesi lokal dan arahkan pengguna ke halaman login dengan query `?next=<currentPath>`.

#### 2.7 `VALIDATION_ERROR` & Raw `Bad Request` (`400 Bad Request`)

- **Perilaku Aktual**:
  - `ValidationPipe({ whitelist: true, transform: true })` (pada `PATCH /reviews/:id` via `UpdateReviewDto`) dan `ParseIntPipe` (pada parameter `page`/`limit`) melempar `BadRequestException` bawaan NestJS dengan `response = { message: string | string[], error: 'Bad Request', statusCode: 400 }`.
  - Karena `GlobalExceptionFilter.resolveErrorCode()` memprioritaskan `payload.error` di atas fallback status 400 (`VALIDATION_ERROR`), respons aktualnya membawa `error.code: "Bad Request"` dan `message` berupa string gabungan (*comma-joined*) dari array pesan validasi!
- **Contoh Envelope Aktual (`PATCH /reviews/:id` dengan `body` < 10 karakter)**:

```json
{
  "success": false,
  "statusCode": 400,
  "message": "Deskripsi ulasan minimal 10 karakter",
  "data": null,
  "error": {
    "code": "Bad Request",
    "details": null
  },
  "meta": {
    "timestamp": "2026-11-24T12:35:00.000Z",
    "path": "/api/v1/reviews/rev_clx100",
    "requestId": "req-val-001"
  }
}
```

- **UI Recovery Action**: Cek `statusCode === 400` bersama `error.code` di himpunan `['VALIDATION_ERROR', 'BAD_REQUEST', 'Bad Request']`, lalu tampilkan `message` pada pesan validasi formulir.

#### 2.8 `RATE_LIMIT_EXCEEDED` (`429 Too Many Requests`)

- **Pemicu Aktual**: `ApiRateLimitGuard` saat kuota `mutation` (90 req / 60 detik per IP) atau `public_read` (240 req / 60 detik per IP) habis.
- **Contoh Envelope** (disertai header `Retry-After: 42`):

```json
{
  "success": false,
  "statusCode": 429,
  "message": "Terlalu banyak permintaan. Silakan coba lagi dalam 42 detik.",
  "data": null,
  "error": {
    "code": "RATE_LIMIT_EXCEEDED",
    "details": {
      "retryAfterSeconds": 42,
      "tier": "mutation"
    }
  },
  "meta": {
    "timestamp": "2026-11-24T12:36:00.000Z",
    "path": "/api/v1/reviews/rev_clx100/media/video/part",
    "requestId": "req-429-001"
  }
}
```

- **UI Recovery Action**: Baca header `Retry-After` atau `error.details.retryAfterSeconds`. Untuk unggah chunk video `/video/part`, hentikan sementara loop chunk dan jadwalkan *backoff retry* setelah `retryAfterSeconds` detik tanpa membatalkan sesi! Untuk aksi pengguna biasa, tampilkan *countdown toast*.

#### 2.9 `INTERNAL_SERVER_ERROR` (`500 Internal Server Error`)

- **Pemicu Aktual**: Semua exception non-`HttpException` (error jaringan, bug runtime, raw Prisma errors).
- **Contoh Envelope** (mode `NODE_ENV=production`):

```json
{
  "success": false,
  "statusCode": 500,
  "message": "Internal server error",
  "data": null,
  "error": {
    "code": "INTERNAL_SERVER_ERROR",
    "details": {
      "name": "PrismaClientKnownRequestError"
    }
  },
  "meta": {
    "timestamp": "2026-11-24T12:37:00.000Z",
    "path": "/api/v1/admin/reviews/rev_tidak_ada/status?status=HIDDEN",
    "requestId": "req-500-001"
  }
}
```

- **UI Recovery Action**: Tampilkan pesan ramah generik ("Terjadi gangguan pada server, silakan coba beberapa saat lagi"), sertakan `meta.requestId` sebagai kode referensi dukungan, dan sediakan tombol "Coba Lagi" (hanya untuk operasi idempoten / GET).

---

## 3. Raw NestJS Exceptions dari Lapisan File Gateway

> [!WARNING] Implementation Note
> `FileUploaderService` (`src/core/infrastructure/file-gateway/file-uploader.service.ts`) dan `FileGatewayAdapter` (`src/core/infrastructure/file-gateway/file-gateway.adapter.ts`) masih melempar **raw NestJS `BadRequestException`** dan **`InternalServerErrorException`** alih-alih `AppException`. Karena `GlobalExceptionFilter` memprioritaskan `payload.error`, kode error yang diterima frontend adalah string berhuruf spasi **`"Bad Request"`** dan **`"Internal Server Error"`** (bukan `MEDIA_TYPE_NOT_ALLOWED` atau `MEDIA_TOO_LARGE`).

| Sumber Kode | Exception Mentah | HTTP Status | `error.code` Aktual | Contoh `message` Aktual |
|---|---|---|---|---|
| `FileUploaderService.uploadImageFromRequest` | `BadRequestException` | `400` | `"Bad Request"` | `'Request harus berupa multipart/form-data'`, `'File tidak ditemukan dalam form-data'`, `'Hanya file gambar yang diperbolehkan'` |
| `FileUploaderService.initiateVideoUpload` | `BadRequestException` | `400` | `"Bad Request"` | `'Hanya file video yang diperbolehkan'` |
| `FileGatewayAdapter.*` (respons File Gateway `success: false`) | `BadRequestException` | `400` | `"Bad Request"` | Pesan upstream dari File Gateway atau fallback `'Failed to upload file to File Gateway'` / `'Failed to initiate multipart upload'` / `'Failed to complete multipart upload'` |
| `FileGatewayAdapter.handleError` (timeout 60s/120s, DNS/socket error, File Gateway down) | `InternalServerErrorException` | `500` | `"Internal Server Error"` | `'Gagal mengunggah file ke File Gateway'`, `'Gagal inisiasi multipart upload'`, `'Gagal mengunggah part ke File Gateway'`, `'Gagal menyelesaikan multipart upload'`, `'Gagal membatalkan multipart upload'` |

---

## 4. Raw Prisma Errors yang Belum Dipetakan (HTTP 500 Leaks)

> [!WARNING] Implementation Note
> `review-module` tidak memiliki Prisma exception mapper. Seluruh error Prisma berikut saat ini jatuh langsung ke `GlobalExceptionFilter` sebagai **HTTP 500 `INTERNAL_SERVER_ERROR`** (dengan `error.details.stack` ikut terekspos jika `NODE_ENV !== 'production'`):

| Kode / Jenis Prisma Error | Endpoint Pemicu Aktual | Penyebab di Kode Sumber | Dampak & Rekomendasi Perbaikan |
|---|---|---|---|
| **`P2025`** (`Record to update not found`) | `PUT /api/v1/admin/reviews/:id/status` | `AdminReviewController.updateStatus()` langsung memanggil `prisma.review.update({ where: { id } })` tanpa cek eksistensi terlebih dahulu. | Mengembalikan 500 alih-alih `404 REVIEW_NOT_FOUND`. |
| **`P2002`** (`Unique constraint failed`) | `POST /api/v1/reviews` (double-submit paralel), `POST /api/v1/reviews/:id/vote` (double-click paralel) | Pelanggaran `Review.eligibilityId @unique` atau `ReviewVote @@unique([reviewId, userId])` pada *race condition*. | Mengembalikan 500 alih-alih `409 CONFLICT` atau hasil idempoten. |
| **`P2003`** (`Foreign key constraint failed`) | `POST /api/v1/reviews/:id/vote` | `toggleHelpfulVote()` tidak memverifikasi keberadaan `reviewId` sebelum `reviewVote.create`. | Mengembalikan 500 alih-alih `404 REVIEW_NOT_FOUND`. |
| **`PrismaClientValidationError` (`Unknown argument 'rating6Count'`)** | `POST /api/v1/reviews` dengan `rating` di luar `1..5` (misal `6` atau `-1`) | `createReview()` memakai `@Body() body: any` dan `Number(rating) \|\| 5`, lalu `recalculateProductAggregate()` menyuntikkan key dinamis `` `rating${row.rating}Count` `` ke `productRatingAggregate.upsert()`. | Mengembalikan 500 dan menggagalkan seluruh transaksi pembuatan ulasan. |
| **`PrismaClientValidationError` (Invalid Enum)** | `GET /api/v1/admin/reviews?status=INVALID`, `GET /api/v1/reviews/eligibilities?status=INVALID` | Nilai query `status` diteruskan mentah ke Prisma `where.status` tanpa validasi terhadap enum `ReviewStatus` / `EligibilityStatus`. | Mengembalikan 500 alih-alih `400 BAD_REQUEST`. |
| **`PrismaClientValidationError` (Missing Required Field / Negative Skip-Take)** | `POST /api/v1/reviews/:reviewId/comments` tanpa `content`, `POST /video/complete` tanpa `sessionId`, `GET /reviews?page=0` atau `limit=-1` | Tidak ada validasi DTO/pipe untuk `content`, `sessionId`, serta batas minimum `page ≥ 1` dan `limit ≥ 1`. | Mengembalikan 500 alih-alih `400 BAD_REQUEST`. |

---

## 5. Perilaku `error.details` di Development vs Production

Berdasarkan `GlobalExceptionFilter.ts` baris 144–154:

| Jenis Exception | `NODE_ENV !== 'production'` | `NODE_ENV === 'production'` |
|---|---|---|
| `AppException` (mis. `NotFoundAppException`) | Mengembalikan objek `details` yang dikirim kode (mis. `{ reviewId }`) | Sama (`details` sesuai payload exception) |
| Raw NestJS `HttpException` (`BadRequestException`) | `null` (kecuali ada properti `details`/`errors`) | `null` |
| Non-`HttpException` (Prisma error, runtime `TypeError`) | `{ name: exception.name, stack: exception.stack }` | `{ name: exception.name }` (*stack trace* disembunyikan) |

---

## Dokumen Terkait

- [Referensi API & Kontrak — Index](./README.md)
- [API Ulasan, Eligibility & Helpful Vote](./reviews-and-eligibility.md)
- [API Unggah Media Foto & Video Multipart](./review-media-upload.md)
- [API Komentar & Moderasi Admin](./comments-and-admin-moderation.md)
- [Kesalahan Umum & Pitfalls](../50-guides/common-pitfalls.md)
