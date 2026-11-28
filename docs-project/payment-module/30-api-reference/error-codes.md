---
title: "Error Codes Catalog — Payment Module"
module: payment-module
doc_type: api-reference
status: active
owner: backend-payment-team
last_reviewed: 2026-11-24
source_of_truth:
  - src/core/exceptions/error-codes.ts
  - src/core/exceptions/app.exception.ts
  - src/core/exceptions/GlobalExceptionFilter.ts
  - src/core/guards/permissions.guard.ts
  - src/core/security/api-rate-limit.guard.ts
  - src/modules/auth/jwt-auth.guard.ts
  - src/modules/payment/controller/payment.controller.ts
  - src/modules/payment/service/payment.service.ts
  - src/modules/payment/service/payment-reconciliation.service.ts
  - src/modules/payment/service/payment-refund.service.ts
  - src/modules/payment/service/payment-admin.service.ts
  - src/modules/payment/service/midtrans.service.ts
---

# Error Codes Catalog — Payment Module

Dokumen ini mengatalogkan seluruh kode error (`ErrorCode`) yang dapat dilemparkan oleh `PaymentModule` beserta lapisan guard/pipe globalnya, format JSON error envelope dari `GlobalExceptionFilter`, kasus error mentah dari `midtrans-client`, dan panduan aksi yang direkomendasikan pada sisi frontend/client.

## Format Standar Error Envelope (HTTP)

Seluruh exception pada endpoint HTTP ditangkap oleh `GlobalExceptionFilter` (`src/core/exceptions/GlobalExceptionFilter.ts`):

```json
{
  "success": false,
  "statusCode": 409,
  "message": "Payment already completed for order po_01j9abc123",
  "data": null,
  "error": {
    "code": "PAYMENT_FAILED",
    "details": {
      "orderId": "po_01j9abc123"
    }
  },
  "meta": {
    "timestamp": "2026-11-24T07:50:00.000Z",
    "path": "/api/v1/payments/charge",
    "requestId": "req-40"
  }
}
```

Aturan resolusi `error.code` di `GlobalExceptionFilter`:

1. Untuk `AppException` (`BadRequestAppException`, `ConflictAppException`, `NotFoundAppException`, dll.), `error.code` berasal dari properti `code` pada payload exception.
2. Untuk `BadRequestException` bawaan NestJS `ValidationPipe`, payload memiliki `{ error: "Bad Request", message: [...] }` sehingga `resolveErrorCode()` mengembalikan `payload.error` (`"Bad Request"`) atau fallback `"VALIDATION_ERROR"` jika `payload.error` tidak diset.
3. Pada HTTP `429 Too Many Requests`, filter selalu memastikan response header `Retry-After` terisi (RFC 9110).
4. Untuk non-`HttpException` (error mentah seperti `midtrans-client` atau `PrismaClientValidationError`), status diset ke `500`, `message` menjadi `"Internal server error"`, `error.code` menjadi `"INTERNAL_SERVER_ERROR"`, dan `error.details` berisi `{ name }` di production atau `{ name, stack }` di non-production.

---

## Katalog Lengkap `ErrorCode` pada `PaymentModule`

| `error.code` | HTTP Status | Sumber Throw di Kode | Skenario Pemicu | Recommended UI Action |
| --- | --- | --- | --- | --- |
| `PAYMENT_NOT_FOUND` | `404` | `PaymentService.getPaymentByOrderId`, `PaymentReconciliationService.handleWebhookCallback`, `PaymentRefundService.executeClosedLoopRefund`, `PaymentAdminService.inquireGatewayStatusForAdmin` / `reconcilePaymentForAdmin` | Record `Payment` untuk `orderId` atau `paymentId` tidak ditemukan di `larisin_payments` | Di storefront: tampilkan status belum ada tagihan dan sediakan tombol **Bayar Sekarang** (`POST /payments/charge`). Di admin: verifikasi `orderId`/`paymentId`. |
| `PAYMENT_FAILED` | `409` atau `400` | `PaymentService.createPayment` (`409`), `PaymentService.cancelPayment` (`409`), `PaymentRefundService.executeClosedLoopRefund` (`409`), `PaymentAdminService.reconcilePaymentForAdmin` (`409` / `400`) | `409`: Order sudah `CANCELLED`/`PAID`, cancel pembayaran yang sudah `PAID`/`REFUNDED`, refund untuk pembayaran belum `PAID`, atau rekonsiliasi transaksi yang sudah `PAID`. `400`: Rekonsiliasi ditolak karena status Midtrans masih `pending`/bukan settlement atau ditahan FDS (`capture` + `challenge`). | Untuk `409` status sudah lunas: refresh halaman pesanan & alihkan ke detail order terbayar. Untuk `400` FDS challenge di admin: arahkan admin meninjau transaksi di Midtrans Dashboard terlebih dahulu. |
| `INVALID_TOKEN` | `401` atau `400` | `JwtAuthGuard` (`401`), `PaymentReconciliationService.handleWebhookCallback` (`400`) | `401`: Access token JWT kedaluwarsa, rusak, atau `typ !== 'access'`. `400`: `signature_key` webhook Pay-In Midtrans tidak cocok dengan SHA-512 `MIDTRANS_SERVER_KEY`. | Pada `401`: lakukan silent token refresh (`/api/v1/auth/refresh`) lalu retry request; jika gagal, redirect ke login. Pada `400` webhook: periksa kecocokan `MIDTRANS_SERVER_KEY` di environment. |
| `UNAUTHORIZED` | `401` | `JwtAuthGuard`, `PaymentController.handleIrisWebhook` | Header `Authorization` / cookie akses tidak ditemukan, atau signature webhook IRIS (`iris-signature`) tidak valid | Redirect user ke halaman login. Untuk webhook IRIS: verifikasi `MIDTRANS_IRIS_MERCHANT_KEY` / `MIDTRANS_IRIS_WEBHOOK_SECRET` dan pastikan reverse proxy tidak memodifikasi raw body. |
| `SESSION_AUDIENCE_MISMATCH` | `401` | `JwtAuthGuard` | Token `b2c-storefront` dipakai dengan `X-Client-App: b2b-portal` (atau sebaliknya) | Pastikan frontend mengirim header `X-Client-App` sesuai portal (`b2c-storefront` vs `b2b-portal`) dan lakukan login ulang pada aplikasi terkait. |
| `FORBIDDEN` | `403` | `PaymentService.createPayment`, `PaymentService.getPaymentByOrderId`, `PermissionsGuard` (user kosong) | User mencoba membuat, melihat, mengecek status, atau membatalkan pembayaran milik user lain (IDOR guard) | Tampilkan pesan akses ditolak dan kembalikan user ke daftar pesanan miliknya sendiri. |
| `INSUFFICIENT_PERMISSION` | `403` | `PermissionsGuard` | User terautentikasi tetapi tidak memiliki permission `payment:read` atau `payment:refund` yang disyaratkan endpoint admin/refund | Sembunyikan tombol aksi di UI admin sesuai daftar permission JWT; tampilkan toast izin tidak mencukupi beserta `error.details.required`. |
| `RATE_LIMIT_EXCEEDED` | `429` | `ApiRateLimitGuard` | Melebihi 30 req/menit (`transactional_write`) pada endpoint write `/payments*` atau 240 req/menit (`public_read`) pada GET | Nonaktifkan tombol submit selama durasi header `Retry-After` / `error.details.retryAfterSeconds`, tampilkan countdown retry kepada user. |
| `VALIDATION_ERROR` (atau `"Bad Request"` dari `ValidationPipe`) | `400` | Global `ValidationPipe` (`whitelist: true, transform: true`) | Payload DTO tidak valid (`amount < 1000`, `paymentMethod` di luar enum, `notes` / `reasonDetails` `< 5` karakter, `limit > 100`, dsb.) | Sorot field form yang bermasalah dan tampilkan `message` validasi kepada user tanpa retry otomatis. |
| `BAD_REQUEST` | `400` | `PaymentService.createPayment`, `PaymentReconciliationService`, `PaymentRefundService`, `PaymentAdminService` | `orderData.totalAmount <= 0`, `order_id` webhook kosong, selisih `gross_amount` Midtrans vs `payment.amount`, atau `amount` refund melebihi `remainingRefundable` | Untuk refund melebihi sisa: muat ulang sisa nominal refundable dan koreksi input. Untuk mismatch nominal: eskalasi ke tim Finance/SRE. |
| `NOT_FOUND` | `404` | `PaymentService.createPayment` | `ORDER_CONTRACT.getOrderById(orderId)` mengembalikan `null` (`"Order tidak ditemukan"`) | Tampilkan pesan pesanan tidak ditemukan dan arahkan user kembali ke riwayat pesanan. |
| `INTERNAL_SERVER_ERROR` | `500` | `GlobalExceptionFilter` (unhandled error) | Error mentah dari `midtrans-client`, Prisma validation error (misal invalid `status` query di admin atau `page=abc` di `GET /payments`), atau DB timeout | Tampilkan pesan error generik + `meta.requestId` agar user/CS dapat melacak log via `x-trace-id`. Jangan tampilkan stack trace di UI. |

---

## Contoh JSON Error Envelope per Skenario

### 1. Pembayaran Tidak Ditemukan (`404 PAYMENT_NOT_FOUND`)

```json
{
  "success": false,
  "statusCode": 404,
  "message": "Payment not found for order po_unknown",
  "data": null,
  "error": {
    "code": "PAYMENT_NOT_FOUND",
    "details": {
      "orderId": "po_unknown"
    }
  },
  "meta": {
    "timestamp": "2026-11-24T07:51:00.000Z",
    "path": "/api/v1/payments/po_unknown",
    "requestId": "req-41"
  }
}
```

### 2. Nominal Refund Melebihi Sisa (`400 BAD_REQUEST`)

```json
{
  "success": false,
  "statusCode": 400,
  "message": "Nominal refund (Rp 300,000) melebihi sisa dana yang dapat di-refund (Rp 125,000)",
  "data": null,
  "error": {
    "code": "BAD_REQUEST",
    "details": {
      "requestedAmount": 300000,
      "remainingRefundable": 125000
    }
  },
  "meta": {
    "timestamp": "2026-11-24T07:52:00.000Z",
    "path": "/api/v1/admin/payments/refunds",
    "requestId": "req-42"
  }
}
```

### 3. Permission Admin Tidak Cukup (`403 INSUFFICIENT_PERMISSION`)

```json
{
  "success": false,
  "statusCode": 403,
  "message": "Akses ditolak: izin \"payment:refund\" diperlukan",
  "data": null,
  "error": {
    "code": "INSUFFICIENT_PERMISSION",
    "details": {
      "required": "payment:refund"
    }
  },
  "meta": {
    "timestamp": "2026-11-24T07:53:00.000Z",
    "path": "/api/v1/admin/payments/po_01j9abc123/reconcile",
    "requestId": "req-43"
  }
}
```

### 4. Rate Limit Terlampaui (`429 RATE_LIMIT_EXCEEDED`)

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
      "tier": "transactional_write"
    }
  },
  "meta": {
    "timestamp": "2026-11-24T07:54:00.000Z",
    "path": "/api/v1/payments/charge",
    "requestId": "req-44"
  }
}
```

### 5. Error WebSocket ACK (`WsAck` — `PaymentGateway`)

Pada event Socket.IO (`subscribeToOrder`, `join_order_room`, `subscribeToUser`), kode error yang dapat dikembalikan adalah `UNAUTHORIZED`, `VALIDATION_ERROR`, dan `FORBIDDEN`:

```json
{
  "success": false,
  "error": {
    "code": "FORBIDDEN",
    "message": "Anda tidak memiliki akses ke pesanan ini"
  }
}
```

---

## Propagasi Raw Error dari `midtrans-client`

> [!WARNING] Implementation Note
> `MidtransService.createTransaction()`, `getTransactionStatus()`, `approveTransaction()`, `cancelTransaction()`, dan `refundTransaction()` tidak menerjemahkan `MidtransError` dari library `midtrans-client` menjadi `AppException` (seperti `BadRequestAppException` atau `ServiceUnavailableAppException`). Konsekuensinya di runtime saat ini:
> - **`POST /payments` & `POST /payments/charge`**: Jika Midtrans menolak (misal `400 transaction_details.order_id has already been taken`, `401 Access denied due to unauthorized transaction`), endpoint mengembalikan HTTP `500 INTERNAL_SERVER_ERROR` dengan `message: "Internal server error"`.
> - **`GET /payments/:orderId/status`**: Jika pembeli membuka Snap popup tetapi belum memilih metode bayar, Midtrans Core API `/v2/{orderId}/status` mengembalikan `404 Transaction doesn't exist`, yang merambat menjadi HTTP `500 INTERNAL_SERVER_ERROR` pada Active Reconciliation. Frontend polling harus menangani `500` sementara secara graceful tanpa menganggap transaksi gagal permanen.
> - **`POST /admin/payments/:orderId/reconcile`**: Gagal komunikasi ke Midtrans juga merambat menjadi HTTP `500 INTERNAL_SERVER_ERROR` (berbeda dengan `GET /admin/payments/:orderId/inquire` yang menangkap error ke `gatewayStatus: { error: true, message }`).
> - **`POST /payments/refunds` & `POST /admin/payments/refunds`**: Error `midtrans-client` pada Fase 2 **ditangkap** dengan `logger.warn` dan refund tetap difinalisasi sebagai `PROCESSED` (`PaymentLog.rawData.directRefundSucceeded = false`).
