---
title: "Payments, Charge & Standard Refunds API"
module: payment-module
doc_type: api-reference
status: active
owner: backend-payment-team
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/payment/controller/payment.controller.ts
  - src/modules/payment/dto/payment.dto.ts
  - src/modules/payment/service/payment.service.ts
  - src/modules/payment/service/payment-refund.service.ts
  - src/modules/payment/service/midtrans.service.ts
  - src/prisma/payment/schema.prisma
---

# Payments, Charge & Standard Refunds API

Dokumen ini merinci **8 endpoint non-webhook** pada `PaymentController` (`@Controller('payments')`) yang mencakup pengambilan daftar metode pembayaran, inisiasi pembayaran Midtrans Snap (standar dan idempoten), pengecekan detail serta Active Reconciliation status pembayaran, riwayat pembayaran pengguna, pembatalan pembayaran, dan endpoint refund standar berbasis RBAC.

Untuk 4 endpoint webhook publik pada controller yang sama, lihat [webhooks-midtrans-and-iris.md](./webhooks-midtrans-and-iris.md).

## Ringkasan 8 Endpoint

| Method | Path | Guard & Permission | Rate Limit | HTTP Sukses |
| --- | --- | --- | --- | --- |
| `GET` | `/api/v1/payments/methods` | `JwtAuthGuard` | `public_read` (240/m) | `200` |
| `POST` | `/api/v1/payments` | `JwtAuthGuard` | `transactional_write` (30/m) | `201` |
| `POST` | `/api/v1/payments/charge` | `JwtAuthGuard` | `transactional_write` (30/m) | `201` |
| `GET` | `/api/v1/payments` | `JwtAuthGuard` | `public_read` (240/m) | `200` |
| `GET` | `/api/v1/payments/:orderId` | `JwtAuthGuard` (+ owner / admin read) | `public_read` (240/m) | `200` |
| `GET` | `/api/v1/payments/:orderId/status` | `JwtAuthGuard` (+ owner / admin read) | `public_read` (240/m) | `200` |
| `DELETE` | `/api/v1/payments/:orderId` | `JwtAuthGuard` (+ owner only) | `transactional_write` (30/m) | `204` |
| `POST` | `/api/v1/payments/refunds` | `JwtAuthGuard`, `PermissionsGuard` (`payment:refund`) | `transactional_write` (30/m) | `201` |

---

## 1. Daftar Metode Pembayaran (`GET /api/v1/payments/methods`)

Mengembalikan daftar metode pembayaran yang ditampilkan pada UI checkout storefront.

- **Auth**: `JwtAuthGuard` (wajib login; tidak butuh permission khusus).
- **Rate Limit**: `public_read` (240 req/menit).

### Contoh cURL (`GET /api/v1/payments/methods`)

```bash
curl -X GET "http://localhost:8010/api/v1/payments/methods" \
  -H "Authorization: Bearer <ACCESS_TOKEN>"
```

### Contoh Response `200 OK`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": [
    { "group": "E-Wallet / QRIS", "code": "gopay", "name": "GoPay" },
    { "group": "E-Wallet / QRIS", "code": "qris", "name": "QRIS" },
    { "group": "E-Wallet / QRIS", "code": "ovo", "name": "OVO" },
    { "group": "Transfer Bank (Virtual Account)", "code": "bca_va", "name": "BCA Virtual Account" },
    { "group": "Transfer Bank (Virtual Account)", "code": "mandiri_va", "name": "Mandiri Virtual Account" },
    { "group": "Transfer Bank (Virtual Account)", "code": "bni_va", "name": "BNI Virtual Account" },
    { "group": "Kartu Kredit / Debit", "code": "credit_card", "name": "Kartu Kredit" }
  ],
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T07:20:00.000Z",
    "path": "/api/v1/payments/methods",
    "requestId": "req-10",
    "durationMs": 2
  }
}
```

> [!WARNING] Implementation Note
> `GET /api/v1/payments/methods` hanya mengembalikan **7 metode hardcoded**, padahal `PaymentMethodEnum` di `src/modules/payment/dto/payment.dto.ts` mendefinisikan **13 nilai enum** (`gopay`, `ovo`, `dana`, `shopeepay`, `linkaja`, `bca_va`, `mandiri_va`, `bni_va`, `bri_va`, `permata_va`, `cimb_va`, `qris`, `credit_card`). Selain itu, daftar ini tidak mengambil konfigurasi kanal aktif secara dinamis dari Midtrans.

---

## 2. Buat Pembayaran Standar (`POST /api/v1/payments`)

Membuat atau mengambil ulang sesi Midtrans Snap untuk sebuah `orderId`. Endpoint ini tidak membaca header idempotensi; untuk frontend checkout produksi, **gunakan `POST /api/v1/payments/charge`** agar terlindungi dari klik ganda.

- **Auth**: `JwtAuthGuard`. `userId` selalu ditimpa dari `request.user.id` oleh controller (`{ ...dto, userId: request.user.id }`).
- **Rate Limit**: `transactional_write` (30 req/menit).
- **HTTP Sukses**: `201 Created`.

### Request Body (`CreatePaymentDto`)

| Field | Tipe | Wajib | Validasi (`class-validator`) | Perilaku Aktual di `PaymentService.createPayment()` |
| --- | --- | --- | --- | --- |
| `orderId` | `string` | Ya | `@IsString()` | ID ParentOrder atau legacy Order yang diverifikasi ke `ORDER_CONTRACT.getOrderById(orderId)` |
| `userId` | `string` | Tidak | `@IsOptional()`, `@IsString()` | Selalu ditimpa oleh `request.user.id` dari JWT di `PaymentController` |
| `amount` | `number` | Tidak | `@IsOptional()`, `@IsNumber()`, `@Min(1000)` (`"Jumlah pembayaran minimum Rp 1.000"`) | **Diabaikan** untuk kalkulasi tagihan; nominal asli diambil dari `orderData.totalAmount` via `ORDER_CONTRACT` (anti-price-tampering) |
| `paymentMethod` | `string` | Tidak | `@IsOptional()`, `@IsEnum(PaymentMethodEnum)` (`"Metode pembayaran tidak valid"`) | Disimpan di kolom `Payment.paymentMethod` (default `'bank_transfer'`), namun **tidak dikirim** sebagai `enabled_payments` ke Midtrans Snap |
| `customerName` | `string` | Tidak | `@IsOptional()`, `@IsString()` | Dikirim ke `customer_details.first_name` Midtrans Snap (default `'Customer'`) |
| `customerEmail` | `string` | Tidak | `@IsOptional()`, `@IsString()` | Dikirim ke `customer_details.email` Midtrans Snap (default `'customer@example.com'`) |

### Nilai `PaymentMethodEnum` (13 Nilai Valid)

`gopay`, `ovo`, `dana`, `shopeepay`, `linkaja`, `bca_va`, `mandiri_va`, `bni_va`, `bri_va`, `permata_va`, `cimb_va`, `qris`, `credit_card`.

### Alur Keamanan & Reuse Sesi Aktif

1. **Verifikasi Order & Ownership**: Memanggil `ORDER_CONTRACT.getOrderById(dto.orderId)`. Jika tidak ditemukan → `404 NOT_FOUND`. Jika `orderData.userId !== dto.userId` → `403 FORBIDDEN` (anti-IDOR).
2. **State Guard Order**: Jika `orderData.status === 'CANCELLED'` atau `orderData.paymentStatus === 'PAID'` → `409 CONFLICT` (`PAYMENT_FAILED`).
3. **Validasi Nominal Server-Side**: `realAmount = orderData.totalAmount`. Jika bukan angka finite `> 0` → `400 BAD_REQUEST`.
4. **Reuse Token Aktif**: Jika baris `Payment` untuk `orderId` sudah berstatus `PAID` → `409 CONFLICT` (`PAYMENT_FAILED`). Jika sudah berstatus `PENDING` dan belum melewati `expiresAt`, service langsung mengembalikan sesi yang ada tanpa membuat transaksi baru di Midtrans.
5. **Midtrans Snap Creation**: Memanggil `midtransService.createTransaction(...)` dengan `gross_amount: Math.round(realAmount)`, `expiry: { unit: 'minutes', duration: safeExpirationMinutes }` (default `PAYMENT_EXPIRATION_MINUTES = 1440` menit / 24 jam), dan `callbacks` dari `PAYMENT_SUCCESS_URL` / `PAYMENT_FAILURE_URL` / `PAYMENT_PENDING_URL` (fallback `FRONTEND_URL` / `STOREFRONT_URL` / `http://localhost:3000`).
6. **Persistensi**: `prisma.payment.upsert` dengan `status: 'PENDING'`, `transactionId: transaction.token || transaction.transaction_id || ''`, `transactionToken: transaction.token || transaction.redirect_url || ''`.

### Contoh cURL (`POST /api/v1/payments`)

```bash
curl -X POST "http://localhost:8010/api/v1/payments" \
  -H "Authorization: Bearer <ACCESS_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{
    "orderId": "po_01j9abc123",
    "paymentMethod": "bca_va",
    "customerName": "Budi Santoso",
    "customerEmail": "budi@example.com"
  }'
```

### Contoh Response `201 Created`

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Success",
  "data": {
    "id": "cm8pay001abc",
    "orderId": "po_01j9abc123",
    "userId": "usr_01xyz",
    "amount": 250000,
    "paymentMethod": "bca_va",
    "status": "PENDING",
    "transactionId": "66e4fa55-fdac-4ef9-91b5-733b97d1b862",
    "transactionToken": "66e4fa55-fdac-4ef9-91b5-733b97d1b862",
    "transactionStatus": null,
    "vaNumber": null,
    "bankCode": null,
    "maskedCard": null,
    "cardType": null,
    "expiresAt": "2026-11-25T07:20:00.000Z",
    "paidAt": null,
    "createdAt": "2026-11-24T07:20:00.000Z",
    "updatedAt": "2026-11-24T07:20:00.000Z",
    "snapToken": "66e4fa55-fdac-4ef9-91b5-733b97d1b862",
    "redirectUrl": "https://app.sandbox.midtrans.com/snap/v2/vtweb/66e4fa55-fdac-4ef9-91b5-733b97d1b862",
    "qrCodeUrl": null,
    "deeplinkUrl": null
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T07:20:00.412Z",
    "path": "/api/v1/payments",
    "requestId": "req-11",
    "durationMs": 412
  }
}
```

> [!WARNING] Implementation Note
> 1. **`dto.amount` Diabaikan (By Design)**: Meski `CreatePaymentDto` memvalidasi `amount` dengan `@Min(1000)` jika dikirim, `PaymentService.createPayment()` mengabaikannya dan selalu memakai `orderData.totalAmount` dari `ORDER_CONTRACT`. Namun bila client mengirim `amount: 500`, `ValidationPipe` tetap menolak dengan `400 VALIDATION_ERROR`. Disarankan frontend tidak perlu mengirim field `amount`.
> 2. **`dto.paymentMethod` Tidak Dikirim ke Snap**: Nilai `dto.paymentMethod` hanya disimpan di kolom `Payment.paymentMethod` lokal; payload `createTransaction` ke Midtrans tidak menyertakan `enabled_payments`, sehingga Snap menampilkan semua kanal yang aktif di dashboard Midtrans. Kolom `paymentMethod` baru ditimpa oleh metode aktual (`payment_type`) saat webhook/reconciliation masuk.
> 3. **Raw Midtrans Error**: Jika `midtransService.createTransaction()` gagal (misalnya `order_id has already been taken` atau kunci Midtrans tidak valid), error mentah dari `midtrans-client` tidak dibungkus `AppException` sehingga diterjemahkan `GlobalExceptionFilter` menjadi `500 INTERNAL_SERVER_ERROR` (dengan `details.name` / `stack` di non-production).

### Tabel Error (`POST /api/v1/payments` & `POST /api/v1/payments/charge`)

| HTTP | `error.code` | Kondisi |
| --- | --- | --- |
| `400` | `VALIDATION_ERROR` | Payload gagal validasi `CreatePaymentDto` (misal `orderId` kosong, `paymentMethod` di luar enum, `amount < 1000`) |
| `400` | `BAD_REQUEST` | `userId` kosong atau `orderData.totalAmount` tidak valid (`<= 0` atau bukan angka finite) |
| `401` | `UNAUTHORIZED` / `INVALID_TOKEN` | Token JWT tidak ada, kedaluwarsa, atau tidak valid |
| `403` | `FORBIDDEN` | `orderData.userId !== request.user.id` (percobaan IDOR) |
| `404` | `NOT_FOUND` | `ORDER_CONTRACT.getOrderById(orderId)` mengembalikan `null` |
| `409` | `PAYMENT_FAILED` | Order sudah `CANCELLED`, `orderData.paymentStatus === 'PAID'`, atau `Payment.status === 'PAID'` |
| `429` | `RATE_LIMIT_EXCEEDED` | Melebihi 30 req/menit (`transactional_write`) |
| `500` | `INTERNAL_SERVER_ERROR` | Error mentah dari `midtrans-client` atau kegagalan komunikasi gateway |

---

## 3. Buat Pembayaran Idempoten (`POST /api/v1/payments/charge`)

Endpoint checkout utama yang direkomendasikan untuk storefront. Menerima DTO dan mengembalikan bentuk response yang identik dengan `POST /api/v1/payments`, tetapi dilindungi oleh mekanisme deduplikasi 3 lapis (`inFlightCharges` Map in-process + Redis result cache + Redis distributed mutex).

- **Auth**: `JwtAuthGuard`.
- **Rate Limit**: `transactional_write` (30 req/menit).
- **HTTP Sukses**: `201 Created`.
- **Header Idempotensi**:
  - `X-Idempotency-Key` (prioritas pertama)
  - `Idempotency-Key` (fallback standar jika `X-Idempotency-Key` kosong)
  - Jika keduanya tidak dikirim atau kosong setelah `.trim()`, request langsung dialihkan ke `createPayment(dto)` tanpa caching Redis.

### Mekanisme Redis Idempotency (`PaymentService.createPaymentWithIdempotency`)

| Komponen | Format Key / Struktur | TTL | Fungsi |
| --- | --- | --- | --- |
| In-Process Coalescing | `inFlightCharges` (`Map<string, Promise<any>>`) dengan key `{userId}:{orderId}:{key}` | Selama Promise berjalan | Menggabungkan request paralel identik pada 1 instance Node.js |
| Redis Result Cache | `idemp:payment:res:{userId}:{orderId}:{key}` | **300 detik** (5 menit) | Mengembalikan respons JSON identik lintas replica tanpa memanggil Midtrans lagi |
| Redis Distributed Mutex | `idemp:payment:lock:{userId}:{orderId}:{key}` (`SET ... EX 15 NX`) | **15 detik** | Menahan instance replica lain saat instance pertama sedang memanggil Midtrans |

### Contoh cURL (`POST /api/v1/payments/charge`)

```bash
curl -X POST "http://localhost:8010/api/v1/payments/charge" \
  -H "Authorization: Bearer <ACCESS_TOKEN>" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: checkout-po_01j9abc123-attempt-1" \
  -d '{
    "orderId": "po_01j9abc123",
    "paymentMethod": "qris",
    "customerName": "Budi Santoso",
    "customerEmail": "budi@example.com"
  }'
```

> [!WARNING] Implementation Note
> Jika request kedua masuk ke **replica lain** saat Redis lock `idemp:payment:lock:*` sedang dipegang oleh replica pertama (`!acquiredLock`), kode saat ini melakukan `setTimeout(350ms)` sekali lalu membaca `cacheKey`. Apabila panggilan Midtrans Snap di replica pertama memakan waktu lebih dari **350ms** sehingga `cacheKey` belum terisi, eksekusi akan **fallthrough** memanggil `this.createPayment(dto)` lagi (menimbulkan risiko panggilan Midtrans ganda pada multi-replica lambat, walau di level DB terlindungi oleh `upsert` pada `orderId` unik dan reuse status `PENDING`).

---

## 4. Riwayat Pembayaran Pengguna (`GET /api/v1/payments`)

Mengambil daftar riwayat pembayaran milik pengguna yang sedang login (`request.user.id`), diurutkan berdasarkan `createdAt DESC`, masing-masing disertai maksimum **5 `logs` terbaru** (`orderBy: { createdAt: 'desc' }, take: 5`).

- **Auth**: `JwtAuthGuard`.
- **Rate Limit**: `public_read` (240 req/menit).

### Query Parameters

| Parameter | Tipe | Default | Batas | Keterangan |
| --- | --- | --- | --- | --- |
| `page` | `string` (di-parse ke `Number`) | `'1'` | Minimal 1 (efektif) | Nomor halaman |
| `limit` | `string` (di-parse ke `Number`) | `'10'` | Maksimal `50` (`Math.min(Number(limit), 50)`) | Jumlah item per halaman |

### Contoh cURL (`GET /api/v1/payments`)

```bash
curl -X GET "http://localhost:8010/api/v1/payments?page=1&limit=10" \
  -H "Authorization: Bearer <ACCESS_TOKEN>"
```

### Contoh Response `200 OK`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": [
    {
      "id": "cm8pay001abc",
      "orderId": "po_01j9abc123",
      "userId": "usr_01xyz",
      "amount": 250000,
      "paymentMethod": "qris",
      "status": "PAID",
      "transactionId": "tx-midtrans-998877",
      "transactionToken": "66e4fa55-fdac-4ef9-91b5-733b97d1b862",
      "transactionStatus": "settlement",
      "vaNumber": null,
      "bankCode": null,
      "maskedCard": null,
      "cardType": null,
      "expiresAt": "2026-11-25T07:20:00.000Z",
      "paidAt": "2026-11-24T07:22:15.000Z",
      "createdAt": "2026-11-24T07:20:00.000Z",
      "updatedAt": "2026-11-24T07:22:15.000Z",
      "logs": [
        {
          "id": "cm8log001",
          "paymentId": "cm8pay001abc",
          "status": "settlement",
          "message": "Status transitioned to PAID (settlement, fraud=accept)",
          "errorCode": null,
          "errorMessage": null,
          "rawData": { "transaction_status": "settlement" },
          "createdAt": "2026-11-24T07:22:15.000Z"
        }
      ]
    }
  ],
  "error": null,
  "meta": {
    "total": 1,
    "page": 1,
    "limit": 10,
    "totalPages": 1,
    "timestamp": "2026-11-24T07:25:00.000Z",
    "path": "/api/v1/payments?page=1&limit=10",
    "requestId": "req-12",
    "durationMs": 9
  }
}
```

> [!WARNING] Implementation Note
> `GET /api/v1/payments` tidak menggunakan Query DTO dengan `class-validator`; controller langsung menghitung `Math.min(Number(limit), 50)` dan `(Number(page) - 1) * safeLimit`. Jika client mengirim nilai non-numerik seperti `?page=abc` atau `?limit=abc`, hasil `Number(...)` menjadi `NaN`, sehingga `Math.max(1, Math.min(NaN, 50))` tetap `NaN` dan Prisma `findMany({ take: NaN, skip: NaN })` akan gagal dengan `500 INTERNAL_SERVER_ERROR`. Pastikan client selalu mengirim integer positif.

---

## 5. Detail Pembayaran per Order (`GET /api/v1/payments/:orderId`)

Mengambil detail 1 transaksi pembayaran berdasarkan `orderId` beserta **seluruh** riwayat `logs` (`include: { logs: true }`).

- **Auth**: `JwtAuthGuard`.
- **Otorisasi Ownership / Admin Read**:
  - Pemilik pesanan (`payment.userId === request.user.id`) selalu diizinkan.
  - Non-pemilik hanya diizinkan jika lolos `canReadAllPayments(request.user)`: memiliki role super admin (`isSuperAdminRole`) atau `global_permissions` mengandung `payment:read` atau `payment:manage`.
- **Rate Limit**: `public_read` (240 req/menit).

### Contoh cURL (`GET /api/v1/payments/:orderId`)

```bash
curl -X GET "http://localhost:8010/api/v1/payments/po_01j9abc123" \
  -H "Authorization: Bearer <ACCESS_TOKEN>"
```

### Contoh Response `200 OK`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": {
    "id": "cm8pay001abc",
    "orderId": "po_01j9abc123",
    "userId": "usr_01xyz",
    "amount": 250000,
    "paymentMethod": "bank_transfer",
    "status": "PAID",
    "transactionId": "tx-midtrans-998877",
    "transactionToken": "66e4fa55-fdac-4ef9-91b5-733b97d1b862",
    "transactionStatus": "settlement",
    "vaNumber": "1234567890123456",
    "bankCode": "bca",
    "maskedCard": null,
    "cardType": null,
    "expiresAt": "2026-11-25T07:20:00.000Z",
    "paidAt": "2026-11-24T07:22:15.000Z",
    "createdAt": "2026-11-24T07:20:00.000Z",
    "updatedAt": "2026-11-24T07:22:15.000Z",
    "logs": []
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T07:26:00.000Z",
    "path": "/api/v1/payments/po_01j9abc123",
    "requestId": "req-13",
    "durationMs": 7
  }
}
```

> [!WARNING] Implementation Note
> Helper `canReadAllPayments()` di `PaymentController` memeriksa `perms.includes('payment:read') || perms.includes('payment:manage')`. Namun pada seed RBAC saat ini, permission `payment:manage` **tidak di-seed** (permission yang ada pada domain payment adalah `payment:read` dan `payment:refund`).

### Tabel Error (`GET /api/v1/payments/:orderId`)

| HTTP | `error.code` | Kondisi |
| --- | --- | --- |
| `401` | `UNAUTHORIZED` / `INVALID_TOKEN` | Token JWT hilang atau tidak valid |
| `403` | `FORBIDDEN` | User bukan pemilik transaksi dan tidak lolos `canReadAllPayments` |
| `404` | `PAYMENT_NOT_FOUND` | Tidak ada record `Payment` untuk `orderId` tersebut |

---

## 6. Active Reconciliation Status Pembayaran (`GET /api/v1/payments/:orderId/status`)

Endpoint **Active Reconciliation** yang dipanggil halaman waiting-payment atau fallback polling jika webhook Midtrans tertunda (misalnya di lokal tanpa tunnel atau gangguan jaringan sementara).

- **Auth**: `JwtAuthGuard` (aturan ownership / `canReadAllPayments` sama seperti `GET /api/v1/payments/:orderId`).
- **Rate Limit**: `public_read` (240 req/menit).

### Alur Kerja (`PaymentService.getPaymentStatus`)

1. Mengambil record `Payment` via `getPaymentByOrderId` (termasuk verifikasi ownership).
2. **Short-Circuit Finalized State**: Jika `payment.status === 'PAID'` atau `'REFUNDED'`, langsung mengembalikan `payment` dari DB tanpa memanggil Midtrans API.
3. **Live Gateway Inquiry**: Jika belum final (`UNPAID`, `PENDING`, `FAILED`, `EXPIRED`), memanggil `midtransService.getTransactionStatus(payment.orderId || payment.transactionId || '')`.
4. **Atomic Reconciliation**: Jika Midtrans mengembalikan `transaction_status`, memanggil `reconciliationService.reconcilePaymentStatus(...)` (atomic `updateMany` anti-race-condition, validasi FDS `capture + challenge`, validasi `gross_amount`, pembuatan `PaymentLog`, dan emit event domain `payment.status_updated` + `payment.success` / `payment.failed` / `payment.expired`).

### Contoh cURL (`GET /api/v1/payments/:orderId/status`)

```bash
curl -X GET "http://localhost:8010/api/v1/payments/po_01j9abc123/status" \
  -H "Authorization: Bearer <ACCESS_TOKEN>"
```

### Contoh Response `200 OK`

Struktur data sama dengan `GET /api/v1/payments/:orderId`, dengan status dan `logs` yang sudah disinkronkan secara atomik terhadap Midtrans Core API.

### Tabel Error (`GET /api/v1/payments/:orderId/status`)

| HTTP | `error.code` | Kondisi |
| --- | --- | --- |
| `400` | `BAD_REQUEST` | Status gateway mengarah ke `PAID`, tetapi `gross_amount` dari Midtrans berbeda `>= Rp 0.01` dari `payment.amount` |
| `401` | `UNAUTHORIZED` / `INVALID_TOKEN` | Token JWT tidak valid |
| `403` | `FORBIDDEN` | Bukan pemilik pembayaran dan bukan admin berizin |
| `404` | `PAYMENT_NOT_FOUND` | Record pembayaran belum ada di DB |
| `500` | `INTERNAL_SERVER_ERROR` | Error mentah `midtrans-client` (misal transaksi `404 Transaction doesn't exist` di Midtrans ketika user baru membuka Snap token tapi belum memilih metode bayar) |

---

## 7. Batalkan Pembayaran (`DELETE /api/v1/payments/:orderId`)

Membatalkan transaksi pembayaran yang belum lunas milik pengguna yang sedang login.

- **Auth**: `JwtAuthGuard` (strict owner-only; `allowAdminRead` tidak diaktifkan pada `getPaymentByOrderId(orderId, userId)`).
- **Rate Limit**: `transactional_write` (30 req/menit).
- **HTTP Sukses**: `204 No Content` (tanpa body).

### Alur Kerja (`PaymentService.cancelPayment`)

1. Memeriksa kepemilikan lewat `getPaymentByOrderId(orderId, userId)`.
2. Menolak jika `payment.status === 'PAID'` atau `'REFUNDED'` (`409 CONFLICT`, kode `PAYMENT_FAILED`).
3. Memanggil `midtransService.cancelTransaction(payment.orderId || payment.transactionId)` secara best-effort (jika Midtrans error, hanya mencetak warning di log).
4. Memperbarui `Payment.status` menjadi `'FAILED'` di PostgreSQL.

### Contoh cURL (`DELETE /api/v1/payments/:orderId`)

```bash
curl -i -X DELETE "http://localhost:8010/api/v1/payments/po_01j9abc123" \
  -H "Authorization: Bearer <ACCESS_TOKEN>"
```

### Contoh Response `204 No Content`

```text
HTTP/1.1 204 No Content
x-trace-id: req-14
x-response-time: 85ms
```

> [!WARNING] Implementation Note
> `PaymentService.cancelPayment()` memiliki dua keterbatasan penting pada kode saat ini:
> 1. **TOCTOU Race Condition**: Pengecekan `payment.status === 'PAID'` dilakukan sebelum panggilan jaringan `cancelTransaction()` ke Midtrans, lalu `prisma.payment.update({ where: { id: payment.id }, data: { status: 'FAILED' } })` dijalankan tanpa klausa conditional `status: { notIn: ['PAID', 'REFUNDED'] }`. Jika webhook `settlement` tiba tepat di antara dua langkah tersebut, status `PAID` secara teoritis dapat tertimpa menjadi `FAILED`.
> 2. **Tanpa `PaymentLog` & Domain Event**: Pembatalan ini tidak menulis baris audit ke tabel `PaymentLog` dan tidak memancarkan event `payment.status_updated` atau `payment.failed`.

### Tabel Error (`DELETE /api/v1/payments/:orderId`)

| HTTP | `error.code` | Kondisi |
| --- | --- | --- |
| `401` | `UNAUTHORIZED` / `INVALID_TOKEN` | Token JWT hilang atau tidak valid |
| `403` | `FORBIDDEN` | User bukan pemilik transaksi |
| `404` | `PAYMENT_NOT_FOUND` | Record pembayaran untuk `orderId` tidak ditemukan |
| `409` | `PAYMENT_FAILED` | Pembayaran sudah berstatus `PAID` atau `REFUNDED` (`"Cannot cancel a paid payment"`) |

---

## 8. Proses Refund Standar (`POST /api/v1/payments/refunds`)

Menjalankan engine **2-Phase Atomic Closed-Loop Refund** (`PaymentRefundService.executeClosedLoopRefund`) dengan RBAC permission `payment:refund`.

- **Auth & RBAC**: `JwtAuthGuard` + `PermissionsGuard` dengan `@RequirePermissions({ action: 'payment:refund' })`.
- **Rate Limit**: `transactional_write` (30 req/menit).
- **HTTP Sukses**: `201 Created`.

### Request Body (`CreateRefundDto`)

| Field | Tipe | Wajib | Validasi (`class-validator`) | Keterangan |
| --- | --- | --- | --- | --- |
| `paymentId` | `string` | Ya | `@IsString()` | Primary key `Payment.id` (bukan `orderId`) |
| `amount` | `number` | Ya | `@IsNumber()`, `@Min(1000)` (`"Nominal refund minimal Rp 1.000"`) | Nominal pengembalian dana (IDR), tidak boleh melebihi sisa refundable |
| `reason` | `string` | Ya | `@IsString()` | Alasan pengembalian dana untuk audit trail |

### Cara Kerja 4 Fase Closed-Loop Refund

1. **Fase 1 (Row Lock & Reservation)**: Membuka transaksi Prisma dan mengunci baris pembayaran via `SELECT id FROM "Payment" WHERE id = $1 FOR UPDATE`. Menghitung sisa dana (`payment.amount - sum(refunds dengan status PENDING/APPROVED/PROCESSED)`) menggunakan `decimal.js`. Membuat baris `Refund` berstatus `PENDING` untuk mereservasi kuota secara atomik.
2. **Fase 2 (Midtrans Direct Refund di Luar DB Lock)**: Jika `payment.paymentMethod` termasuk `['credit_card', 'gopay', 'qris', 'shopeepay']` dan `payment.transactionId` tersedia, memanggil `midtransService.refundTransaction(payment.transactionId, Math.round(effectiveAmount), initialRefundKey)`.
3. **Fase 3 (Finalisasi & Audit Log)**: Mengubah `Refund.status` menjadi `'PROCESSED'`, mencatat `PaymentLog` dengan `status: 'refund_processed'` (menyertakan flag `rawData.directRefundSucceeded`), dan mengubah `Payment.status` menjadi `'REFUNDED'` jika akumulasi refund `>= payment.amount`.
4. **Fase 4 (Post-Commit Event)**: Memancarkan event `payment.refund_processed`.

### Contoh cURL (`POST /api/v1/payments/refunds`)

```bash
curl -X POST "http://localhost:8010/api/v1/payments/refunds" \
  -H "Authorization: Bearer <ADMIN_OR_FINANCE_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{
    "paymentId": "cm8pay001abc",
    "amount": 125000,
    "reason": "Refund parsial item kosong"
  }'
```

### Contoh Response `201 Created`

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Success",
  "data": {
    "id": "cm8ref001xyz",
    "paymentId": "cm8pay001abc",
    "amount": 125000,
    "reason": "Refund parsial item kosong",
    "status": "PROCESSED",
    "transactionId": "ref-cm8pay001abc-1763969000000",
    "createdAt": "2026-11-24T07:30:00.000Z",
    "updatedAt": "2026-11-24T07:30:00.250Z"
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T07:30:00.260Z",
    "path": "/api/v1/payments/refunds",
    "requestId": "req-15",
    "durationMs": 260
  }
}
```

> [!WARNING] Implementation Note
> 1. **Silent Fallback Saat Midtrans Direct Refund Gagal**: Jika pemanggilan `midtransService.refundTransaction(...)` pada Fase 2 melempar error, error hanya dicatat sebagai `logger.warn` dan Fase 3 **tetap menandai `Refund.status = 'PROCESSED'`**! Indikator apakah refund benar-benar berhasil di Midtrans hanya tersimpan pada `PaymentLog.rawData.directRefundSucceeded` (`false`).
> 2. **Belum Ada Tabel Buyer Refund Wallet**: Untuk metode non-direct-refund (seperti Virtual Account / bank transfer), label UI `resolveRefundDestinationMeta()` menyebut `"Saldo Akun Larisin"`, namun pada seluruh schema Prisma saat ini **belum terdapat tabel Buyer Refund Wallet**; pencatatan hanya berhenti di tabel `Refund` + `PaymentLog` sehingga pencairan ke rekening pembeli tetap memerlukan proses operasional finance.
> 3. **Kolom Nominal `Float` & Tanpa DB Foreign Key**: Di `src/prisma/payment/schema.prisma`, `Payment.amount` dan `Refund.amount` bertipe `Float` (bukan `Decimal`), dan `Refund.paymentId` hanya diindeks tanpa relasi `@relation` / foreign key constraint ke tabel `Payment`.

### Tabel Error (`POST /api/v1/payments/refunds`)

| HTTP | `error.code` | Kondisi |
| --- | --- | --- |
| `400` | `VALIDATION_ERROR` | `paymentId` / `reason` bukan string atau `amount < 1000` |
| `400` | `BAD_REQUEST` | `amount <= 0` atau melebihi `remainingRefundable` |
| `401` | `UNAUTHORIZED` / `INVALID_TOKEN` | Token JWT tidak valid |
| `403` | `INSUFFICIENT_PERMISSION` | User tidak memiliki permission `payment:refund` (atau bukan super admin) |
| `404` | `PAYMENT_NOT_FOUND` | `paymentId` tidak ditemukan di tabel `Payment` |
| `409` | `PAYMENT_FAILED` | Status pembayaran bukan `PAID` atau `REFUNDED` |
