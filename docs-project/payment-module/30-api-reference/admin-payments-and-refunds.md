---
title: "Admin Payments & Refunds API"
module: payment-module
doc_type: api-reference
status: active
owner: backend-payment-team
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/payment/controller/admin.payment.controller.ts
  - src/modules/payment/dto/admin-payment-query.dto.ts
  - src/modules/payment/service/payment-admin.service.ts
  - src/modules/payment/service/payment-refund.service.ts
  - src/modules/payment/utils/midtrans-metadata.util.ts
---

# Admin Payments & Refunds API

Dokumen ini merinci **5 endpoint operasional Admin Finance** pada `AdminPaymentController` (`@Controller('admin/payments')`). Seluruh controller dilindungi class-level `@UseGuards(JwtAuthGuard, PermissionsGuard)`, sehingga setiap request wajib membawa token JWT valid (umumnya audience `b2b-portal` via header `X-Client-App: b2b-portal`) serta permission yang sesuai atau role Super Admin.

## Ringkasan 5 Endpoint Admin

| Method | Path | Permission | Rate Limit | HTTP Sukses | Ringkasan |
| --- | --- | --- | --- | --- | --- |
| `GET` | `/api/v1/admin/payments` | `payment:read` | `public_read` (240/m) | `200` | Daftar seluruh transaksi pembayaran + root `summary` |
| `GET` | `/api/v1/admin/payments/refunds` | `payment:read` | `public_read` (240/m) | `200` | Daftar seluruh refund + root `summary` |
| `POST` | `/api/v1/admin/payments/refunds` | `payment:refund` | `transactional_write` (30/m) | `201` | Eksekusi refund manual terstruktur oleh admin finance |
| `GET` | `/api/v1/admin/payments/:orderId/inquire` | `payment:read` | `public_read` (240/m) | `200` | Bandingkan status DB internal vs Midtrans Core API (`matchStatus`) |
| `POST` | `/api/v1/admin/payments/:orderId/reconcile` | `payment:refund` | `transactional_write` (30/m) | `201` | Rekonsiliasi manual ke `PAID` setelah verifikasi live ke Midtrans |

---

## 1. Daftar Transaksi Pembayaran (`GET /api/v1/admin/payments`)

Menampilkan daftar transaksi pembayaran dengan pagination, filter, pencarian lintas kolom (`orderId`, `transactionId`, `vaNumber`, `userId` secara case-insensitive), 5 `logs` terbaru per pembayaran, serta objek `summary` pada root response.

- **Permission**: `payment:read`.
- **Rate Limit**: `public_read` (240 req/menit).

### Query Parameters (`AdminPaymentQueryDto`)

| Parameter | Tipe | Default | Validasi (`class-validator`) | Keterangan |
| --- | --- | --- | --- | --- |
| `page` | `number` | `1` | `@IsOptional()`, `@Type(() => Number)`, `@IsInt()`, `@Min(1)` | Nomor halaman |
| `limit` | `number` | `20` | `@IsOptional()`, `@Type(() => Number)`, `@IsInt()`, `@Min(1)`, `@Max(100)` | Item per halaman |
| `search` | `string` | — | `@IsOptional()`, `@IsString()`, `@MaxLength(100)` | Pencarian `contains` (case-insensitive) pada `orderId`, `transactionId`, `vaNumber`, `userId` |
| `status` | `string` | — | `@IsOptional()`, `@IsString()` | Nilai yang diharapkan: `ALL`, `UNPAID`, `PENDING`, `PAID`, `FAILED`, `EXPIRED`, `REFUNDED` |
| `paymentMethod` | `string` | — | `@IsOptional()`, `@IsString()` | Filter exact match `paymentMethod` (abaikan bila `'ALL'`) |
| `startDate` | `string` | — | `@IsOptional()`, `@IsString()` | Filter `createdAt >= new Date(startDate)` (diabaikan jika tanggal tidak valid) |
| `endDate` | `string` | — | `@IsOptional()`, `@IsString()` | Filter `createdAt <= endDate 23:59:59.999` (diabaikan jika tanggal tidak valid) |
| `sortBy` | `string` | `'createdAt'` | `@IsIn(['createdAt', 'updatedAt', 'paidAt', 'amount', 'status', 'paymentMethod'])` | Kolom pengurutan |
| `sortOrder` | `'asc' \| 'desc'` | `'desc'` | `@IsIn(['asc', 'desc'])` | Arah pengurutan |

### Contoh cURL (`GET /api/v1/admin/payments`)

```bash
curl -X GET "http://localhost:8010/api/v1/admin/payments?page=1&limit=20&status=PAID&sortBy=paidAt&sortOrder=desc" \
  -H "Authorization: Bearer <ADMIN_TOKEN>" \
  -H "X-Client-App: b2b-portal"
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
    }
  ],
  "summary": {
    "totalGmv": 15250000,
    "paidCount": 42,
    "pendingCount": 3,
    "failedCount": 1,
    "expiredCount": 5,
    "refundedCount": 2,
    "totalCount": 53
  },
  "error": null,
  "meta": {
    "total": 42,
    "page": 1,
    "limit": 20,
    "totalPages": 3,
    "timestamp": "2026-11-24T07:45:00.000Z",
    "path": "/api/v1/admin/payments?page=1&limit=20&status=PAID&sortBy=paidAt&sortOrder=desc",
    "requestId": "req-30",
    "durationMs": 19
  }
}
```

> [!WARNING] Implementation Note
> 1. **Tidak Ada `@IsIn` pada `status`**: Meski konstanta `ADMIN_PAYMENT_STATUSES` didefinisikan di `admin-payment-query.dto.ts`, decorator `@IsIn(ADMIN_PAYMENT_STATUSES)` **tidak dipasang** pada properti `status`. Jika client mengirim nilai sembarang (contoh `?status=INVALID`), nilai tersebut diteruskan mentah sebagai `where.status` ke Prisma dan memicu `500 INTERNAL_SERVER_ERROR` (`PrismaClientValidationError`).
> 2. **Global Unfiltered `summary`**: Objek root `summary` (`totalGmv`, `paidCount`, `pendingCount`, `failedCount`, `expiredCount`, `refundedCount`, `totalCount`) selalu dihitung atas **seluruh tabel `Payment` tanpa menerapkan filter `where`** (`search`, `startDate`, `endDate`, `paymentMethod`, `status`). Perhatikan bahwa `unpaidCount` juga tidak diekspos pada `summary`, meskipun baris `UNPAID` ikut dihitung dalam `totalCount`.

---

## 2. Daftar Refund (`GET /api/v1/admin/payments/refunds`)

Menampilkan daftar seluruh record refund beserta root `summary` agregasi refund.

- **Permission**: `payment:read`.
- **Rate Limit**: `public_read` (240 req/menit).

### Query Parameters (`AdminRefundQueryDto`)

| Parameter | Tipe | Default | Validasi (`class-validator`) | Keterangan |
| --- | --- | --- | --- | --- |
| `page` | `number` | `1` | `@IsOptional()`, `@Type(() => Number)`, `@IsInt()`, `@Min(1)` | Nomor halaman |
| `limit` | `number` | `20` | `@IsOptional()`, `@Type(() => Number)`, `@IsInt()`, `@Min(1)`, `@Max(100)` | Item per halaman |
| `search` | `string` | — | `@IsOptional()`, `@IsString()`, `@MaxLength(100)` | Pencarian `contains` (case-insensitive) pada `id`, `paymentId`, `reason`, `transactionId` |
| `status` | `string` | — | `@IsOptional()`, `@IsString()` | Nilai yang diharapkan: `ALL`, `PENDING`, `APPROVED`, `PROCESSED`, `REJECTED`, `FAILED` |
| `startDate` | `string` | — | `@IsOptional()`, `@IsString()` | Filter `createdAt >= startDate` |
| `endDate` | `string` | — | `@IsOptional()`, `@IsString()` | Filter `createdAt <= endDate 23:59:59.999` |
| `sortBy` | `string` | `'createdAt'` | `@IsIn(['createdAt', 'updatedAt', 'amount', 'status'])` | Kolom pengurutan |
| `sortOrder` | `'asc' \| 'desc'` | `'desc'` | `@IsIn(['asc', 'desc'])` | Arah pengurutan |

### Contoh cURL (`GET /api/v1/admin/payments/refunds`)

```bash
curl -X GET "http://localhost:8010/api/v1/admin/payments/refunds?page=1&limit=20&status=PROCESSED" \
  -H "Authorization: Bearer <ADMIN_TOKEN>" \
  -H "X-Client-App: b2b-portal"
```

### Contoh Response `200 OK`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": [
    {
      "id": "cm8ref001xyz",
      "paymentId": "cm8pay001abc",
      "amount": 125000,
      "reason": "[DISPUTE_RESOLUTION] Barang rusak saat pengiriman",
      "status": "PROCESSED",
      "transactionId": "ref-cm8pay001abc-1763969000000",
      "createdAt": "2026-11-24T07:30:00.000Z",
      "updatedAt": "2026-11-24T07:30:00.250Z"
    }
  ],
  "summary": {
    "totalRefundAmount": 850000,
    "processedCount": 6,
    "pendingCount": 0,
    "approvedCount": 0,
    "rejectedCount": 0,
    "failedCount": 0,
    "totalCount": 6
  },
  "error": null,
  "meta": {
    "total": 6,
    "page": 1,
    "limit": 20,
    "totalPages": 1,
    "timestamp": "2026-11-24T07:46:00.000Z",
    "path": "/api/v1/admin/payments/refunds?page=1&limit=20&status=PROCESSED",
    "requestId": "req-31",
    "durationMs": 14
  }
}
```

> [!WARNING] Implementation Note
> 1. **Tidak Ada `@IsIn` pada `status`**: Sama seperti `AdminPaymentQueryDto`, `AdminRefundQueryDto.status` tidak diberi `@IsIn(ADMIN_REFUND_STATUSES)` sehingga nilai invalid memicu `500 INTERNAL_SERVER_ERROR` dari Prisma.
> 2. **Global Unfiltered `summary`**: `totalRefundAmount` dan hitungan per status pada `summary` selalu dihitung secara global atas seluruh tabel `Refund` (tidak mengikuti filter `startDate`/`endDate`/`search`/`status`), dan menjumlahkan seluruh status refund termasuk `REJECTED`/`FAILED` bila ada.

---

## 3. Eksekusi Refund Admin (`POST /api/v1/admin/payments/refunds`)

Memproses closed-loop refund oleh admin finance dengan format alasan terstruktur `[{reasonCategory}] {reasonDetails}` dan audit log `status: 'refund_processed_by_admin'`.

- **Permission**: `payment:refund`.
- **Rate Limit**: `transactional_write` (30 req/menit).
- **HTTP Sukses**: `201 Created`.

### Request Body (`CreateAdminRefundDto`)

| Field | Tipe | Wajib | Validasi (`class-validator`) | Keterangan |
| --- | --- | --- | --- | --- |
| `paymentId` | `string` | Ya | `@IsNotEmpty()`, `@IsString()` | Primary key `Payment.id` |
| `amount` | `number` | Ya | `@Type(() => Number)`, `@IsNumber()`, `@Min(1000)` | Nominal refund minimal Rp 1.000, tidak boleh melebihi sisa refundable |
| `reasonCategory` | `string` | Ya | `@IsNotEmpty()`, `@IsString()` | Kategori alasan refund (contoh: `DISPUTE_RESOLUTION`, `OUT_OF_STOCK`, `DUPLICATE_PAYMENT`) |
| `reasonDetails` | `string` | Ya | `@IsNotEmpty()`, `@IsString()`, `@MinLength(5)` | Penjelasan detail minimal 5 karakter untuk jejak audit |

### Contoh cURL (`POST /api/v1/admin/payments/refunds`)

```bash
curl -X POST "http://localhost:8010/api/v1/admin/payments/refunds" \
  -H "Authorization: Bearer <ADMIN_TOKEN>" \
  -H "X-Client-App: b2b-portal" \
  -H "Content-Type: application/json" \
  -d '{
    "paymentId": "cm8pay001abc",
    "amount": 250000,
    "reasonCategory": "DISPUTE_RESOLUTION",
    "reasonDetails": "Disetujui tim resolusi sengketa berdasarkan bukti unboxing"
  }'
```

### Contoh Response `201 Created`

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Success",
  "data": {
    "id": "cm8ref002xyz",
    "paymentId": "cm8pay001abc",
    "amount": 250000,
    "reason": "[DISPUTE_RESOLUTION] Disetujui tim resolusi sengketa berdasarkan bukti unboxing",
    "status": "PROCESSED",
    "transactionId": "ref-cm8pay001abc-1763969800000",
    "createdAt": "2026-11-24T07:47:00.000Z",
    "updatedAt": "2026-11-24T07:47:00.310Z"
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T07:47:00.320Z",
    "path": "/api/v1/admin/payments/refunds",
    "requestId": "req-32",
    "durationMs": 320
  }
}
```

### Tabel Error (`POST /api/v1/admin/payments/refunds`)

| HTTP | `error.code` | Kondisi |
| --- | --- | --- |
| `400` | `VALIDATION_ERROR` | Field wajib kosong, `amount < 1000`, atau `reasonDetails.length < 5` |
| `400` | `BAD_REQUEST` | `amount` melebihi `remainingRefundable` |
| `403` | `INSUFFICIENT_PERMISSION` | Tidak memiliki permission `payment:refund` |
| `404` | `PAYMENT_NOT_FOUND` | `paymentId` tidak ditemukan |
| `409` | `PAYMENT_FAILED` | Status pembayaran bukan `PAID` atau `REFUNDED` |

> [!WARNING] Implementation Note
> 1. **HTTP `201` + `data.status: "PROCESSED"` Tetap Dikembalikan Meski Midtrans Direct Refund Gagal**: Pada `PaymentRefundService.executeClosedLoopRefund()`, jika panggilan Midtrans Direct Refund API (`credit_card`, `gopay`, `qris`, `shopeepay`) melempar error, aplikasi hanya mencatat warning dan **tetap** menandai `Refund.status = 'PROCESSED'` serta mengembalikan HTTP `201 Created`. Tim operasional wajib mengaudit `PaymentLog.rawData.directRefundSucceeded === false` secara berkala melalui **Runbook C (runbook ke-3)** di [Privasi Data, Observabilitas & Runbook Operasional](../40-security/data-privacy-and-operations.md).
> 2. **0 Retry Cron**: `PaymentModule` tidak memiliki `@Cron` scheduler untuk mengulang Direct Refund yang gagal secara otomatis.
> 3. **Belum Ada Tabel Buyer Refund Wallet**: Refund untuk metode Virtual Account / transfer bank hanya mencatat `Refund.status = 'PROCESSED'` di `larisin_payments` dan menampilkan label `"Saldo Akun Larisin"` di UI — **tidak** mengkredit tabel *Buyer Refund Wallet* mana pun di Prisma.

---

## 4. Inquiry Status Live Midtrans (`GET /api/v1/admin/payments/:orderId/inquire`)

Membandingkan data transaksi internal (beserta maksimum **20 `logs` terbaru**) terhadap status live dari Midtrans Core API secara **read-only** (tidak mengubah database), dan menghasilkan analisis kesiapan rekonsiliasi (`matchStatus`).

- **Permission**: `payment:read`.
- **Rate Limit**: `public_read` (240 req/menit).

### Matriks Nilai `matchStatus.recommendedAction`

| `recommendedAction` | Kondisi Kode | Aksi yang Disarankan di Admin UI |
| --- | --- | --- |
| `SETTLE_AS_PAID` | `isSettlement && amountMatch && payment.status !== 'PAID'` (`canReconcile === true`) | Aktifkan tombol **Rekonsiliasi Manual** (`POST /admin/payments/:orderId/reconcile`) |
| `SETTLE_WITH_ROUNDING_ADJUSTMENT` | `canReconcileWithVariance === true` (selisih pembulatan gateway `1 <= |roundingDifference| <= 2`) | Tampilkan peringatan selisih pembulatan dan aktifkan tombol **Setujui & Catat Penyesuaian** |
| `ALREADY_PAID` | `payment.status === 'PAID'` | Tampilkan badge sudah lunas; tidak perlu rekonsiliasi |
| `REVIEW_FDS_CHALLENGE` | `transaction_status === 'capture'` dan `fraud_status === 'challenge'` | Arahkan admin memeriksa & approve/deny transaksi di Midtrans Dashboard terlebih dahulu |
| `WAIT_OR_INVESTIGATE` | Kondisi lainnya (misal masih `pending`, `expire`, nominal tidak cocok, atau Midtrans unreachable) | Jangan paksa settlement; tampilkan detail `gatewayStatus` untuk investigasi |

### Contoh cURL (`GET /api/v1/admin/payments/:orderId/inquire`)

```bash
curl -X GET "http://localhost:8010/api/v1/admin/payments/po_01j9abc123/inquire" \
  -H "Authorization: Bearer <ADMIN_TOKEN>" \
  -H "X-Client-App: b2b-portal"
```

### Contoh Response `200 OK`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": {
    "internalPayment": {
      "id": "cm8pay001abc",
      "orderId": "po_01j9abc123",
      "userId": "usr_01xyz",
      "amount": 250000,
      "paymentMethod": "bank_transfer",
      "status": "PENDING",
      "transactionId": "66e4fa55-fdac-4ef9-91b5-733b97d1b862",
      "logs": []
    },
    "gatewayStatus": {
      "status_code": "200",
      "transaction_id": "tx-midtrans-998877",
      "order_id": "po_01j9abc123",
      "gross_amount": "250000.00",
      "payment_type": "bank_transfer",
      "transaction_status": "settlement",
      "fraud_status": "accept",
      "settlement_time": "2026-11-24 14:22:15"
    },
    "matchStatus": {
      "amountMatch": true,
      "isSettlement": true,
      "fraudChallenge": false,
      "canReconcile": true,
      "recommendedAction": "SETTLE_AS_PAID"
    }
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T07:48:00.000Z",
    "path": "/api/v1/admin/payments/po_01j9abc123/inquire",
    "requestId": "req-33",
    "durationMs": 285
  }
}
```

> [!NOTE]
> Jika koneksi ke Midtrans gagal saat inquiry, endpoint ini **tidak** mengembalikan HTTP `500`, melainkan tetap `200 OK` dengan `gatewayStatus: { error: true, message: "..." }` dan `matchStatus.canReconcile = false`.

---

## 5. Rekonsiliasi Manual ke `PAID` (`POST /api/v1/admin/payments/:orderId/reconcile`)

Menyinkronkan status transaksi lokal ke `PAID` ketika webhook gagal diterima, dengan tetap memverifikasi ulang secara live ke Midtrans Core API (`settlement` atau `capture` + `accept`, bukan FDS `challenge`, serta `gross_amount` cocok dengan toleransi `< Rp 0.01`).

- **Permission**: `payment:refund`.
- **Rate Limit**: `transactional_write` (30 req/menit).
- **HTTP Sukses**: `201 Created`.

> [!WARNING] Implementation Note
> Endpoint `POST /api/v1/admin/payments/:orderId/reconcile` di `AdminPaymentController` menggunakan `@RequirePermissions({ action: 'payment:refund' })`, **bukan** `order:mark_paid` atau permission terpisah `payment:reconcile`. Pastikan role finance/ops yang berwenang melakukan rekonsiliasi memiliki `payment:refund`.

### Request Body (`ReconcilePaymentDto`)

| Field | Tipe | Wajib | Validasi (`class-validator`) | Keterangan |
| --- | --- | --- | --- | --- |
| `notes` | `string` | Ya | `@IsNotEmpty()`, `@IsString()`, `@MinLength(5)` | Catatan audit rekonsiliasi (minimal 5 karakter), disimpan di `PaymentLog` dengan `status: 'reconciled_by_admin'` |

### Contoh cURL (`POST /api/v1/admin/payments/:orderId/reconcile`)

```bash
curl -X POST "http://localhost:8010/api/v1/admin/payments/po_01j9abc123/reconcile" \
  -H "Authorization: Bearer <ADMIN_TOKEN>" \
  -H "X-Client-App: b2b-portal" \
  -H "Content-Type: application/json" \
  -d '{
    "notes": "Webhook Midtrans timeout saat maintenance ISP; terkonfirmasi settlement di Midtrans Dashboard"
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
    "paymentMethod": "bank_transfer",
    "status": "PAID",
    "transactionId": "tx-midtrans-998877",
    "transactionStatus": "settlement",
    "vaNumber": "1234567890123456",
    "bankCode": "bca",
    "paidAt": "2026-11-24T07:22:15.000Z",
    "logs": [
      {
        "id": "cm8log009",
        "paymentId": "cm8pay001abc",
        "status": "reconciled_by_admin",
        "message": "Status disinkronkan ke PAID oleh admin (finance@larisin.id). Catatan: Webhook Midtrans timeout saat maintenance ISP; terkonfirmasi settlement di Midtrans Dashboard",
        "createdAt": "2026-11-24T07:49:00.000Z"
      }
    ]
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T07:49:00.340Z",
    "path": "/api/v1/admin/payments/po_01j9abc123/reconcile",
    "requestId": "req-34",
    "durationMs": 340
  }
}
```

### Tabel Error (`POST /api/v1/admin/payments/:orderId/reconcile`)

| HTTP | `error.code` | Kondisi |
| --- | --- | --- |
| `400` | `VALIDATION_ERROR` | `notes` kosong atau kurang dari 5 karakter |
| `400` | `PAYMENT_FAILED` | Transaksi ditahan Midtrans FDS (`capture` + `challenge`), atau status live Midtrans belum `settlement` / `capture(accept)` |
| `400` | `BAD_REQUEST` | `gross_amount` di Midtrans tidak cocok dengan `payment.amount` lokal |
| `403` | `INSUFFICIENT_PERMISSION` | Tidak memiliki permission `payment:refund` |
| `404` | `PAYMENT_NOT_FOUND` | Record pembayaran untuk `orderId` tidak ditemukan |
| `409` | `PAYMENT_FAILED` | Pembayaran sudah berstatus `PAID` |
| `500` | `INTERNAL_SERVER_ERROR` | Gagal menghubungi Midtrans Core API (`midtrans-client` error mentah) |
