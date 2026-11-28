---
title: Standar API Response Envelope, 51 ErrorCode & Kontrak Inti
module: platform-core
doc_type: reference
status: stable
owner: "@platform-eng"
last_reviewed: 2026-11-28
source_of_truth:
  - src/core/interceptors/ResponseInterceptor.ts
  - src/core/exceptions/GlobalExceptionFilter.ts
  - src/core/exceptions/app.exception.ts
  - src/core/exceptions/error-codes.ts
  - src/core/utils/pagination.ts
  - src/core/ws/ws-ack.ts
  - src/app.controller.ts
  - src/app.service.ts
  - src/main.ts
---

# Standar API Response Envelope, 51 `ErrorCode` & Kontrak Inti

Dokumen ini adalah **Single Source of Truth (SSOT)** untuk format amplop (*envelope*) REST API, standar header HTTP, seluruh **51 anggota `enum ErrorCode`**, **10 subclass `AppException`**, struktur paginasi, dan endpoint root pada **Larisin Monolith**.

---

## 1. Standar Amplop Respons (`ApiResponse<T>` & `ErrorResponse`)

Seluruh endpoint REST di bawah global prefix `/api/v1` (kecuali SSE, `StreamableFile`, dan `Buffer`) dibungkus otomatis oleh `ResponseInterceptor` dan `GlobalExceptionFilter`.

### 1.1 Respons Sukses (`ApiResponse<T>`)

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": {
    "id": "usr_buyer_001",
    "email": "budi.santoso@gmail.com"
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-28T09:00:00.000Z",
    "path": "/api/v1/users/me",
    "requestId": "req-7a2b",
    "durationMs": 14
  }
}
```

Catatan perilaku `ResponseInterceptor.ts:102-138`:

- Jika controller mengembalikan objek yang sudah memiliki `success`, `statusCode`, dan `meta`, interceptor hanya menyuntikkan `meta.durationMs` tanpa membungkus ganda.
- Jika payload controller memiliki field opsional `summary`, field tersebut dipertahankan di level root JSON; jika memiliki `aggregate`, field tersebut digabungkan ke dalam `meta.aggregate`.

### 1.2 Respons Error (`ErrorResponse`)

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
      "tier": "auth_sensitive"
    }
  },
  "meta": {
    "timestamp": "2026-11-28T09:00:00.000Z",
    "path": "/api/v1/auth/login",
    "requestId": "req-7a2c"
  }
}
```

### 1.3 Respons WebSocket ACK (`WsAck<T>`)

Untuk event Socket.IO (`src/core/ws/ws-ack.ts`), digunakan amplop ringan tanpa `statusCode`/`meta`:

```json
{
  "success": true,
  "data": { "roomId": "rm_001" }
}
```

```json
{
  "success": false,
  "error": {
    "code": "FORBIDDEN",
    "message": "Anda tidak memiliki akses ke room ini"
  }
}
```

---

## 2. Standar Header HTTP

Header berikut dikelola secara otomatis oleh `src/main.ts`, `ResponseInterceptor`, `GlobalExceptionFilter`, dan `ApiRateLimitGuard`, serta didaftarkan pada `exposedHeaders` CORS agar terbaca oleh browser frontend:

| Header | Arah | Deskripsi |
|---|---|---|
| `x-trace-id` | Request / Response | Korelasi tracing end-to-end. Mengambil dari header masuk `x-trace-id`, fallback ke `request.id` Fastify atau `'unknown-trace-id'`. |
| `x-response-time` | Response (Sukses) | Total durasi eksekusi endpoint dalam format `<ms>ms` (mis. `18ms`). |
| `X-RateLimit-Limit` | Response | Batas maksimum request per jendela waktu pada tier terkait. |
| `X-RateLimit-Remaining` | Response | Sisa kuota request pada jendela aktif. |
| `X-RateLimit-Reset` | Response | Unix epoch timestamp (detik) saat kuota di-reset. |
| `Retry-After` | Response (`429`) | Standar RFC 9110: jumlah detik tunggu sebelum klien boleh melakukan retry (fallback `60` detik). |

---

## 3. Katalog Lengkap 51 `ErrorCode` (`src/core/exceptions/error-codes.ts`)

Seluruh **51** anggota `enum ErrorCode` yang terverifikasi pada `src/core/exceptions/error-codes.ts:1-60`:

### 3.1 Umum & HTTP Standar (10 Kode)

| # | `ErrorCode` | HTTP Tipikal | Penggunaan |
|---:|---|---:|---|
| 1 | `VALIDATION_ERROR` | `400` | Kegagalan validasi DTO atau parameter |
| 2 | `UNAUTHORIZED` | `401` | Token tidak ada, tidak valid, atau gagal autentikasi |
| 3 | `FORBIDDEN` | `403` | Pengguna terautentikasi tetapi tidak diizinkan mengakses resource |
| 4 | `INSUFFICIENT_PERMISSION` | `403` | Permission PBAC/RBAC yang disyaratkan `@RequirePermissions` tidak terpenuhi |
| 5 | `NOT_FOUND` | `404` | Resource umum tidak ditemukan |
| 6 | `CONFLICT` | `409` | Duplikasi data atau konflik state transaksi |
| 7 | `BAD_REQUEST` | `400` | Permintaan tidak valid secara semantik atau format |
| 8 | `UNPROCESSABLE_ENTITY` | `422` | Aturan bisnis tidak dapat diproses walau sintaks valid |
| 9 | `INTERNAL_SERVER_ERROR` | `500` | Kesalahan tak terduga di server atau infrastruktur |
| 10 | `UNKNOWN_ERROR` | `500` | Fallback error tidak terklasifikasi |

### 3.2 User, Auth, Session & Keamanan Akun (10 Kode)

| # | `ErrorCode` | HTTP Tipikal | Penggunaan |
|---:|---|---:|---|
| 11 | `USER_NOT_FOUND` | `404` | Akun pengguna tidak ditemukan |
| 12 | `ROLE_NOT_FOUND` | `404` | Role global/tenant tidak ditemukan |
| 13 | `USER_ALREADY_EXISTS` | `409` | Email/akun sudah terdaftar |
| 14 | `INVALID_TOKEN` | `401` | Access/refresh token rusak atau signature tidak cocok |
| 15 | `SESSION_EXPIRED` | `401` | Sesi atau refresh token telah kedaluwarsa/dicabut |
| 16 | `SESSION_AUDIENCE_MISMATCH` | `403` | Token digunakan pada portal/audience yang salah (B2C vs B2B) |
| 17 | `SSO_TOKEN_INVALID` | `401` | Tiket *SSO handoff* lintas portal tidak valid atau sudah dipakai |
| 18 | `ACCOUNT_LOCKED_OUT` | `423` / `403` | Akun terkunci sementara akibat kegagalan login berulang |
| 19 | `LOGIN_FAILED_ATTEMPTS_EXCEEDED` | `429` / `403` | Batas percobaan login salah terlampaui |
| 20 | `RATE_LIMIT_EXCEEDED` | `429` | Kuota `ApiRateLimitGuard` atau `MediaUploadRateLimiter` terlampaui |

### 3.3 OTP & Privileged 2FA (9 Kode)

| # | `ErrorCode` | HTTP Tipikal | Penggunaan |
|---:|---|---:|---|
| 21 | `OTP_INVALID` | `400` | Payload atau status OTP tidak valid |
| 22 | `OTP_COOLDOWN_ACTIVE` | `429` | Jeda tunggu (*cooldown*) pengiriman ulang OTP masih aktif |
| 23 | `OTP_HOURLY_LIMIT_EXCEEDED` | `429` | Kuota permintaan OTP per jam telah terlampaui |
| 24 | `OTP_LOCKED` | `429` / `423` | Verifikasi OTP dikunci sementara |
| 25 | `OTP_EXPIRED_OR_NOT_FOUND` | `400` | Kode OTP sudah kedaluwarsa atau belum pernah diminta |
| 26 | `OTP_MAX_ATTEMPTS_EXCEEDED` | `429` | Salah memasukkan OTP melebihi batas percobaan |
| 27 | `OTP_INVALID_CODE` | `400` | Kode OTP 6-digit tidak cocok |
| 28 | `STEP_UP_OTP_REQUIRED` | `403` | Aksi sensitif (mis. payout/rekening bank) mewajibkan verifikasi Step-Up OTP |
| 29 | `PRIVILEGED_2FA_REQUIRED` | `403` | Akun berhak istimewa wajib menyelesaikan 2FA |

### 3.4 Order, Payment, Product, Review & Notification (10 Kode)

| # | `ErrorCode` | HTTP Tipikal | Penggunaan |
|---:|---|---:|---|
| 30 | `ORDER_NOT_FOUND` | `404` | Pesanan (`ParentOrder`/`SubOrder`) tidak ditemukan |
| 31 | `CART_EMPTY` | `400` | Checkout gagal karena keranjang belanja kosong |
| 32 | `PAYMENT_FAILED` | `400` / `422` | Inisiasi atau pemrosesan pembayaran gagal |
| 33 | `PAYMENT_NOT_FOUND` | `404` | Record transaksi pembayaran tidak ditemukan |
| 34 | `PRODUCT_NOT_FOUND` | `404` | Produk atau SKU tidak ditemukan |
| 35 | `CATEGORY_NOT_FOUND` | `404` | Kategori katalog tidak ditemukan |
| 36 | `WISHLIST_LIMIT_REACHED` | `400` / `422` | Jumlah item wishlist mencapai batas maksimum |
| 37 | `REVIEW_NOT_FOUND` | `404` | Ulasan produk tidak ditemukan |
| 38 | `COMMENT_NOT_FOUND` | `404` | Komentar ulasan tidak ditemukan |
| 39 | `NOTIFICATION_NOT_FOUND` | `404` | Data notifikasi tidak ditemukan |

### 3.5 Vendor, KYC, Toko & Media Upload (12 Kode)

| # | `ErrorCode` | HTTP Tipikal | Penggunaan |
|---:|---|---:|---|
| 40 | `VENDOR_NOT_FOUND` | `404` | Data vendor tidak ditemukan |
| 41 | `SHOP_NOT_FOUND` | `404` | Toko tidak ditemukan |
| 42 | `WALLET_NOT_FOUND` | `404` | Dompet seller (`SellerWallet`) tidak ditemukan |
| 43 | `VENDOR_ALREADY_REGISTERED` | `409` | Pengguna sudah mendaftarkan toko sebelumnya |
| 44 | `VENDOR_ROLE_SYNC_FAILED` | `500` | Sinkronisasi role vendor ke `UserModule` gagal |
| 45 | `KYC_DOCUMENT_REQUIRED` | `400` | Dokumen KTP/NPWP wajib diunggah sebelum submit KYC |
| 46 | `KYC_ALREADY_PENDING` | `409` | Pengajuan verifikasi KYC masih dalam antrean review |
| 47 | `SHOP_ACCESS_DENIED` | `403` | Pengguna bukan anggota aktif toko atau tidak punya akses tenant |
| 48 | `SELLER_CENTER_NOT_ELIGIBLE` | `403` | Akun tidak memenuhi syarat Seller Center (mis. Admin Platform mencoba onboarding toko) |
| 49 | `VENDOR_ALREADY_VERIFIED` | `409` | Toko sudah berstatus terverifikasi |
| 50 | `MEDIA_TYPE_NOT_ALLOWED` | `400` / `415` | MIME/magic-byte tidak diizinkan, polyglot terdeteksi, atau dimensi melebihi `4096x4096 px` |
| 51 | `MEDIA_TOO_LARGE` | `413` | Ukuran berkas melampaui batas kebijakan konteks upload |

---

## 4. Hierarki 10 Subclass `AppException` (`src/core/exceptions/app.exception.ts`)

Selalu gunakan kelas turunan `AppException` berikut (bukan exception NestJS mentah) agar `error.code` di JSON respons tidak tertimpa oleh perilaku `resolveErrorCode()` di `GlobalExceptionFilter`:

| # | Kelas Exception | HTTP Status | Default `ErrorCode` |
|---:|---|---:|---|
| 1 | `BadRequestAppException` | `400` | `BAD_REQUEST` |
| 2 | `ValidationAppException` | `400` | `VALIDATION_ERROR` |
| 3 | `UnauthorizedAppException` | `401` | `UNAUTHORIZED` |
| 4 | `ForbiddenAppException` | `403` | `FORBIDDEN` |
| 5 | `NotFoundAppException` | `404` | `NOT_FOUND` |
| 6 | `ConflictAppException` | `409` | `CONFLICT` |
| 7 | `UnprocessableAppException` | `422` | `UNPROCESSABLE_ENTITY` |
| 8 | `TooManyRequestsAppException` | `429` | `RATE_LIMIT_EXCEEDED` |
| 9 | `InternalServerAppException` | `500` | `INTERNAL_SERVER_ERROR` |
| 10 | `ServiceUnavailableAppException` | `503` | `INTERNAL_SERVER_ERROR` |

---

## 5. Helper Paginasi (`src/core/utils/pagination.ts`)

```ts
import { createPaginationMeta } from '../../core/utils/pagination.js';

const meta = createPaginationMeta(total, page, limit);
// Hasil: { total, page, limit, totalPages: Math.ceil(total / limit) }
```

Saat controller mengembalikan `{ data: items, meta: createPaginationMeta(total, page, limit) }`, `ResponseInterceptor` menggabungkan properti `total`, `page`, `limit`, dan `totalPages` ke dalam objek `meta` bersama `timestamp`, `path`, `requestId`, dan `durationMs`.

---

## 6. Root Endpoint (`GET /api/v1`)

Didefinisikan oleh `src/app.controller.ts` & `src/app.service.ts`:

- **Endpoint**: `GET /api/v1`
- **Autentikasi**: Publik (tanpa JWT; masuk tier `public_read` rate limiter)
- **Respons `200 OK`**:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": "Hello World!",
  "error": null,
  "meta": {
    "timestamp": "2026-11-28T09:00:00.000Z",
    "path": "/api/v1",
    "requestId": "req-1",
    "durationMs": 1
  }
}
```

---

## Referensi Silang

- [Stateless Media Upload API](./stateless-media-upload-api.md)
- [External File Gateway API (MinIO)](./external-file-gateway-api.md)
- [Siklus Hidup Request & Error Handling](../20-business-flows/request-lifecycle-and-error-handling.md)
- [Standar Integrasi Klien Frontend](../60-frontend-integration/universal-media-and-api-client-standards.md)
