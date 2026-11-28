---
title: "Webhooks API — Midtrans Pay-In & IRIS Payout"
module: payment-module
doc_type: api-reference
status: active
owner: backend-payment-team
last_reviewed: 2026-11-24
source_of_truth:
  - src/main.ts
  - src/modules/payment/controller/payment.controller.ts
  - src/modules/payment/service/midtrans.service.ts
  - src/modules/payment/service/payment-reconciliation.service.ts
  - src/modules/payment/service/payment.service.ts
  - src/modules/payment/utils/midtrans-metadata.util.ts
---

# Webhooks API — Midtrans Pay-In & IRIS Payout

Dokumen ini merinci **4 endpoint webhook publik** di `PaymentController` untuk menerima notifikasi server-to-server dari **Midtrans Snap/Core API (Pay-In)** dan **Midtrans IRIS (Payout / Disbursement)**. Keempat endpoint ditandai `@SkipRateLimit()` dan tidak memerlukan `JwtAuthGuard`, tetapi dilindungi oleh verifikasi kriptografi SHA-512 constant-time (`crypto.timingSafeEqual`).

## Ringkasan 4 Endpoint Webhook

| Method | Path | Auth / Verifikasi | Rate Limit | HTTP Sukses | Fungsi |
| --- | --- | --- | --- | --- | --- |
| `GET` | `/api/v1/payments/webhook` | Public | `@SkipRateLimit()` | `200` | Reachability health probe untuk Notification URL Midtrans Pay-In |
| `POST` | `/api/v1/payments/webhook` | SHA-512 `signature_key` (`timingSafeEqual`) | `@SkipRateLimit()` | `200` | Menerima callback status transaksi Pay-In Midtrans |
| `GET` | `/api/v1/payments/webhook/iris` | Public | `@SkipRateLimit()` | `200` | Reachability health probe untuk Notification URL Midtrans IRIS Payout |
| `POST` | `/api/v1/payments/webhook/iris` | SHA-512 raw body (`iris-signature`, `timingSafeEqual`) | `@SkipRateLimit()` | `200` | Menerima callback status pencairan dana Midtrans IRIS |

> [!NOTE]
> Urutan route pada `PaymentController` menempatkan `GET /payments/webhook` dan `GET /payments/webhook/iris` **sebelum** `GET /payments/:orderId` agar probe GET tidak tertangkap sebagai parameter `:orderId`. Pastikan Notification URL di Midtrans IRIS Portal diarahkan persis ke `/api/v1/payments/webhook/iris`.

---

## 1. Health Probe Pay-In Webhook (`GET /api/v1/payments/webhook`)

Digunakan oleh Midtrans Dashboard atau monitoring eksternal untuk memastikan Notification URL dapat dijangkau tanpa autentikasi.

### Contoh cURL (`GET /api/v1/payments/webhook`)

```bash
curl -X GET "http://localhost:8010/api/v1/payments/webhook"
```

### Contoh Response `200 OK`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": {
    "status": "ok",
    "provider": "midtrans"
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T07:35:00.000Z",
    "path": "/api/v1/payments/webhook",
    "requestId": "req-20",
    "durationMs": 1
  }
}
```

---

## 2. Callback Transaksi Pay-In Midtrans (`POST /api/v1/payments/webhook`)

Menerima notifikasi perubahan status pembayaran dari Midtrans Snap / Core API dan memprosesnya melalui `PaymentReconciliationService.handleWebhookCallback()`.

### Rumus Verifikasi Signature Pay-In (SHA-512 Constant-Time)

Diimplementasikan di `MidtransService.verifyWebhookSignature()` dan `isValidWebhookSignature()`:

```text
expectedSignature = SHA512(order_id + status_code + gross_amount + MIDTRANS_SERVER_KEY).hex()
```

Karakteristik keamanan:

- Seluruh 5 nilai (`order_id`, `status_code`, `gross_amount`, `signature_key`, `MIDTRANS_SERVER_KEY`) wajib tidak kosong (fail-closed).
- Nilai `signature_key` dari payload dinormalisasi `.trim().toLowerCase()`, lalu panjang buffer dicek dan dibandingkan menggunakan `crypto.timingSafeEqual(expectedBuf, actualBuf)` untuk mencegah timing attack.
- Verifikasi signature dijalankan **sebelum** query PostgreSQL untuk melindungi database dari payload palsu.

### Synthetic Test Notification (`payment_notif_test_*`)

Saat admin menekan tombol **"Test notification"** pada Midtrans Dashboard, Midtrans mengirim `order_id` berawalan `payment_notif_test_` yang tidak ada di tabel `Payment`. Handler mengenali prefix ini dan langsung mengembalikan `200 OK` **tanpa menyentuh database**:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": {
    "acknowledged": true,
    "testNotification": true,
    "signatureVerified": true,
    "orderId": "payment_notif_test_G123456789_abc"
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T07:36:00.000Z",
    "path": "/api/v1/payments/webhook",
    "requestId": "req-21",
    "durationMs": 2
  }
}
```

Jika `signature_key` pada synthetic probe tidak cocok dengan `MIDTRANS_SERVER_KEY`, server tetap mengembalikan `200 OK` dengan `"signatureVerified": false` dan mencetak warning di log agar proses verifikasi konektivitas URL tetap terlihat jelas.

### Guard Anti-Tampering `gross_amount` & Matriks Status FDS

Setelah signature terverifikasi dan `Payment` ditemukan di DB:

1. **Anti-Tampering `gross_amount`**: Jika `gross_amount` ada, divalidasi lewat `isGatewayAmountMatched(grossAmount, payment.amount)` menggunakan `decimal.js` (`|gateway - expected| < 0.01`). Jika tidak cocok, server mencatat `PaymentLog` dengan `status: 'amount_mismatch_alert'` dan menolak dengan `400 BAD_REQUEST`.
2. **Matriks Mapping Status (`resolveMidtransPaymentStatus`)**:

| Midtrans `transaction_status` | Midtrans `fraud_status` | Status Internal (`PaymentStatus`) | Event Domain yang Dipancarkan |
| --- | --- | --- | --- |
| `settlement` | apa pun | `PAID` | `payment.status_updated`, `payment.success`, `payment.events` `[Orphan — Belum Ada Listener]` |
| `capture` | `accept` atau kosong | `PAID` | `payment.status_updated`, `payment.success`, `payment.events` `[Orphan — Belum Ada Listener]` |
| `capture` | `challenge` | `PENDING` (ditahan FDS) | `payment.status_updated`, `payment.events` `[Orphan — Belum Ada Listener]` (jika status berubah) |
| `capture` | `deny` | `FAILED` | `payment.status_updated`, `payment.failed`, `payment.events` `[Orphan — Belum Ada Listener]` |
| `deny` atau `cancel` | apa pun | `FAILED` | `payment.status_updated`, `payment.failed`, `payment.events` `[Orphan — Belum Ada Listener]` |
| `expire` | apa pun | `EXPIRED` | `payment.status_updated`, `payment.expired`, `payment.events` `[Orphan — Belum Ada Listener]` |
| `refund` atau `partial_refund` | apa pun | `REFUNDED` (lihat Implementation Note) | — (diblokir saat status sudah `PAID`) |
| `pending` atau lainnya | apa pun | `PENDING` | `payment.status_updated`, `payment.events` `[Orphan — Belum Ada Listener]` (jika berubah) |

3. **Atomic Conditional Update**: Perubahan status dijalankan di dalam `$transaction` memakai `tx.payment.updateMany({ where: { id: payment.id, status: { notIn: ['PAID', 'REFUNDED', status] } } })`. Jika `claim.count === 0` (duplikat webhook atau race condition dengan polling), tidak ada event ganda yang dipancarkan dan response tetap `200 OK`.

> [!WARNING] Implementation Note
> Meskipun `resolveMidtransPaymentStatus()` memetakan `refund` dan `partial_refund` ke `PaymentStatus.REFUNDED`, `PaymentReconciliationService.reconcilePaymentStatus()` memiliki guard `((payment.status === 'PAID' || payment.status === 'REFUNDED') && status !== payment.status)` serta klausa DB `status: { notIn: ['PAID', 'REFUNDED', status] }`. Akibatnya, **webhook `refund` atau `partial_refund` dari Midtrans terhadap pembayaran yang sudah berstatus `PAID` akan diabaikan (no-op)** dan tidak mengubah status maupun menulis `PaymentLog`. Refund dari sisi Midtrans Dashboard saat ini tidak otomatis tersinkronisasi melalui webhook ini.

### Contoh cURL (`POST /api/v1/payments/webhook`)

```bash
# Hitung signature terlebih dahulu (contoh dengan Node.js):
# node -e "const c=require('crypto'); console.log(c.createHash('sha512').update('po_01j9abc123'+'200'+'250000.00'+process.env.MIDTRANS_SERVER_KEY).digest('hex'))"

curl -X POST "http://localhost:8010/api/v1/payments/webhook" \
  -H "Content-Type: application/json" \
  -d '{
    "order_id": "po_01j9abc123",
    "transaction_id": "tx-midtrans-998877",
    "status_code": "200",
    "transaction_status": "settlement",
    "fraud_status": "accept",
    "gross_amount": "250000.00",
    "payment_type": "bank_transfer",
    "va_numbers": [{ "bank": "bca", "va_number": "1234567890123456" }],
    "settlement_time": "2026-11-24 14:22:15",
    "signature_key": "<HEX_SHA512_SIGNATURE>"
  }'
```

### Contoh Response `200 OK`

Mengembalikan objek `Payment` terbaru (termasuk `logs`) di dalam `ResponseInterceptor` envelope.

### Jadwal Retry Midtrans Pay-In Webhook

Jika endpoint mengembalikan status non-2xx (`400`, `404`, `500`, atau timeout), Midtrans otomatis melakukan retry hingga **5 kali** dengan jeda progresif:

| Percobaan Retry | Jeda dari Percobaan Sebelumnya | Catatan Operasional |
| --- | --- | --- |
| Retry 1 | `1 menit` | Menangani restart server singkat |
| Retry 2 | `5 menit` | Menangani gangguan koneksi DB sementara |
| Retry 3 | `30 menit` | — |
| Retry 4 | `2 jam` | Pembeli tetap bisa menyinkronkan status lebih cepat via `GET /payments/:orderId/status` |
| Retry 5 | `24 jam` | Setelah gagal ke-5, gunakan Active Reconciliation atau `POST /admin/payments/:orderId/reconcile` |

### Tabel Error (`POST /api/v1/payments/webhook`)

| HTTP | `error.code` | Kondisi |
| --- | --- | --- |
| `400` | `BAD_REQUEST` | `order_id` kosong atau `gross_amount` tidak cocok dengan `payment.amount` |
| `400` | `INVALID_TOKEN` | `signature_key` tidak valid / tidak cocok dengan `MIDTRANS_SERVER_KEY` |
| `404` | `PAYMENT_NOT_FOUND` | `order_id` (bukan `payment_notif_test_*`) tidak ditemukan di tabel `Payment` |

---

## 3. Health Probe IRIS Payout Webhook (`GET /api/v1/payments/webhook/iris`)

Reachability probe publik untuk verifikasi Notification URL di Midtrans IRIS Portal.

### Contoh cURL (`GET /api/v1/payments/webhook/iris`)

```bash
curl -X GET "http://localhost:8010/api/v1/payments/webhook/iris"
```

### Contoh Response `200 OK`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": {
    "status": "ok",
    "provider": "midtrans-iris"
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T07:37:00.000Z",
    "path": "/api/v1/payments/webhook/iris",
    "requestId": "req-22",
    "durationMs": 1
  }
}
```

---

## 4. Callback Payout Midtrans IRIS (`POST /api/v1/payments/webhook/iris`)

Menerima pembaruan status pencairan dana (seller withdrawal) dari Midtrans IRIS dan meneruskannya ke `VendorModule` (`WithdrawalService`) melalui event `payout.completed` atau `payout.failed`.

### Header Signature Fallback Chain

`PaymentController.handleIrisWebhook()` membaca signature secara berurutan dari 3 header berikut:

1. `iris-signature` (header resmi Midtrans IRIS)
2. `signature-key` (fallback 1)
3. `x-iris-signature` (fallback 2)

### Rumus Verifikasi Signature IRIS (Raw-Body SHA-512 — BUKAN HMAC!)

Diimplementasikan di `MidtransService.verifyIrisWebhookSignature()`:

```text
expectedSignature = SHA512(rawBodyString + webhookSecret).hex()
```

Detail penting implementasi:

- **Algoritma adalah SHA-512 plain concatenation (`crypto.createHash('sha512').update(bodyString + webhookSecret)`), BUKAN HMAC-SHA512**.
- `bodyString` diambil dari `request.rawBody` (berkat `{ rawBody: true }` di `src/main.ts`), dengan fallback `JSON.stringify(payload ?? {})` jika `rawBody` tidak tersedia.
- Urutan resolusi `webhookSecret` (`getIrisWebhookSecret()`):
  1. `MIDTRANS_IRIS_MERCHANT_KEY`
  2. `MIDTRANS_IRIS_WEBHOOK_SECRET`
  3. `MIDTRANS_IRIS_CREATOR_KEY` → `MIDTRANS_IRIS_SERVER_KEY`
- Perbandingan menggunakan `crypto.timingSafeEqual` terhadap lowercase hex digest. Jika tidak cocok → `401 UNAUTHORIZED` (`"Invalid Iris Signature"`).

> [!WARNING] Implementation Note
> Pada `PaymentController.handleIrisWebhook()` baris 193 terdapat pengecualian: `if (!isValid && process.env.NODE_ENV !== 'test')`. Artinya, saat `NODE_ENV === 'test'`, signature IRIS yang tidak valid **di-bypass** dan tetap diproses. Jangan pernah menjalankan environment staging/production dengan `NODE_ENV=test`.

### Mapping Status IRIS Webhook (`PaymentService.handleIrisWebhookCallback`)

`referenceNo` diambil dari `payload.reference_no || payload.alias_name`. `rawStatus` diambil dari `String(payload.status || payload.transaction_status || '').trim().toLowerCase()`.

| Kondisi `referenceNo` / `rawStatus` | Aksi di `PaymentService` | Event yang Dipancarkan | Response `data` |
| --- | --- | --- | --- |
| `referenceNo` kosong | Log warning, tidak emit event | — | `{ "success": false }` |
| `completed`, `done`, `successful` | Log sukses | `payout.completed` (`referenceNo`, `status: 'COMPLETED'`, `transactionId`) | `{ "success": true, "referenceNo": "...", "status": "completed" }` |
| `failed`, `rejected` | Ambil `reason` dari `error_message` → `reject_reason` → `error_code` → fallback `'Transfer failed at Midtrans IRIS'` | `payout.failed` (`referenceNo`, `status: 'FAILED'`, `reason`) | `{ "success": true, "referenceNo": "...", "status": "failed" }` |
| `queued`, `processed` | Log status intermediate (no-op) | — | `{ "success": true, "referenceNo": "...", "status": "processed" }` |
| Lainnya / kosong | Log unrecognized status (no-op) | — | `{ "success": true, "referenceNo": "...", "status": "<rawStatus atau 'unknown'>" }` |

### Contoh cURL (`POST /api/v1/payments/webhook/iris`)

```bash
RAW_BODY='{"reference_no":"IRIS-REF-9001","status":"completed","amount":"500000"}'
IRIS_SIG=$(node -e "const c=require('crypto'); console.log(c.createHash('sha512').update(process.argv[1]+process.env.MIDTRANS_IRIS_MERCHANT_KEY).digest('hex'))" "$RAW_BODY")

curl -X POST "http://localhost:8010/api/v1/payments/webhook/iris" \
  -H "Content-Type: application/json" \
  -H "iris-signature: $IRIS_SIG" \
  -d "$RAW_BODY"
```

### Contoh Response `200 OK`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": {
    "success": true,
    "referenceNo": "IRIS-REF-9001",
    "status": "completed"
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T07:40:00.000Z",
    "path": "/api/v1/payments/webhook/iris",
    "requestId": "req-23",
    "durationMs": 5
  }
}
```

### Tabel Error (`POST /api/v1/payments/webhook/iris`)

| HTTP | `error.code` | Kondisi |
| --- | --- | --- |
| `401` | `UNAUTHORIZED` | Signature `iris-signature` / `signature-key` / `x-iris-signature` kosong atau tidak cocok dengan `SHA512(rawBody + webhookSecret)` (ketika `NODE_ENV !== 'test'`) |
