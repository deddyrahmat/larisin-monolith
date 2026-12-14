---
title: Alur Checkout Midtrans Snap dan Idempotent Charge
module: payment-module
doc_type: explanation
status: stable
owner: "@team-payment"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/payment/service/payment.service.ts
  - src/modules/payment/service/midtrans.service.ts
  - src/modules/payment/controller/payment.controller.ts
  - src/modules/payment/dto/payment.dto.ts
  - src/prisma/payment/schema.prisma
---

# Alur Checkout Midtrans Snap dan Idempotent Charge

## 1. Konteks, Aktor & Prakondisi

- **Tujuan Bisnis**: Menginisiasi transaksi pembayaran masuk (*Pay-In*) melalui **Midtrans Snap** dengan prinsip *Zero Client-Side Price Trust* (nominal selalu ditarik langsung dari `OrderModule`, bukan dari payload browser), mencegah duplikasi tagihan akibat klik ganda atau *network retry* via mekanisme *Idempotent Charge*, serta menyediakan jalur pembatalan tagihan `PENDING` sebelum pembayaran diselesaikan.
- **Aktor Terlibat**:
  - **Customer (Buyer B2C)**: Mengambil daftar metode pembayaran, memulai transaksi Snap (`POST /api/v1/payments/charge` atau `POST /api/v1/payments`), atau membatalkan tagihan `PENDING` (`DELETE /api/v1/payments/:orderId`).
  - **PaymentModule (`PaymentController`, `PaymentService`, `MidtransService`)**: Mengorkestrasi idempotensi Redis, validasi otorisasi & status pesanan, pemanggilan Midtrans Snap API, serta persistensi ke `larisin_payments`.
  - **OrderModule (`ORDER_CONTRACT`)**: Sumber kebenaran tunggal (*Single Source of Truth*) atas kepemilikan, status, dan `totalAmount` pesanan.
  - **Midtrans Snap API**: Penerbit `snapToken` dan `redirectUrl` untuk pop-up / halaman pembayaran.
- **Prakondisi**:
  - `ParentOrder` (atau legacy `Order`) sudah terbentuk di `larisin_orders` dengan status bukan `CANCELLED`, `paymentStatus` bukan `PAID`, dan `totalAmount > 0`.
  - Klien memiliki sesi JWT valid (`JwtAuthGuard`).
  - Variabel lingkungan `MIDTRANS_ENV`, `MIDTRANS_SERVER_KEY`, `MIDTRANS_CLIENT_KEY`, `PAYMENT_EXPIRATION_MINUTES` (default `1440` menit / 24 jam), dan `FRONTEND_URL` telah terkonfigurasi.

---

## 2. Diagram Alur (Sequence Diagram)

```mermaid
sequenceDiagram
    autonumber
    actor Buyer as Customer (Storefront)
    participant Ctrl as PaymentController & Guards
    participant Svc as PaymentService
    participant Redis as Redis Store
    participant Order as OrderModule (ORDER_CONTRACT)
    participant DB as PostgreSQL (larisin_payments)
    participant Snap as Midtrans Snap API

    Buyer->>Ctrl: POST /api/v1/payments/charge (x-idempotency-key)
    Ctrl->>Svc: createPaymentWithIdempotency(dto + request.user.id, key)
    Svc->>Svc: Cek inFlightCharges Map (in-process coalescing)
    Svc->>Redis: GET idemp:payment:res:{userId}:{orderId}:{key}
    alt Cache Hit (TTL 300s)
        Redis-->>Svc: Cached JSON Response
        Svc-->>Ctrl: Return Cached Payment Response
        Ctrl-->>Buyer: 201 Created (ResponseInterceptor Envelope)
    else Cache Miss
        Svc->>Redis: SET idemp:payment:lock:{userId}:{orderId}:{key} 1 EX 15 NX
        alt Lock Diambil Replica Lain
            Svc->>Svc: Sleep 350ms lalu cek ulang cache Redis
        end
        Svc->>Order: getOrderById(dto.orderId)
        Order-->>Svc: orderData (userId, status, paymentStatus, totalAmount)
        Svc->>Svc: Anti-IDOR + State Guard (CANCELLED / PAID / amount <= 0)
        Svc->>DB: findUnique(Payment where orderId)
        alt Existing PENDING & Belum Kedaluwarsa
            DB-->>Svc: Existing Payment Row
            Svc-->>Ctrl: formatPaymentResponse(existing)
        else Belum Ada / Sudah Expired / Failed
            Svc->>Snap: createTransaction(order_id, Math.round(realAmount), expiry, callbacks)
            Snap-->>Svc: token, redirect_url
            Svc->>DB: upsert Payment (status = PENDING, expiresAt)
            DB-->>Svc: Persisted Payment Row
            Svc->>Redis: SETEX idemp:payment:res:* 300 JSON
            Svc->>Redis: DEL idemp:payment:lock:* (finally)
            Svc-->>Ctrl: formatPaymentResponse(payment, transaction)
            Ctrl-->>Buyer: 201 Created (ResponseInterceptor Envelope)
        end
    end
```

---

## 3. Tahapan Eksekusi & Aturan Bisnis

### 3.1 Daftar Metode Pembayaran (`GET /api/v1/payments/methods`)

Endpoint publik-terautentikasi (`@UseGuards(JwtAuthGuard)`) mengembalikan array statis berisi **7 metode pembayaran** dalam 3 grup UI (`E-Wallet / QRIS`, `Transfer Bank (Virtual Account)`, dan `Kartu Kredit / Debit`): `gopay`, `qris`, `ovo`, `bca_va`, `mandiri_va`, `bni_va`, dan `credit_card`.

### 3.2 Inisiasi Pembayaran & 3-Lapis Idempotensi (`POST /api/v1/payments/charge`)

1. **Binding Identitas & Resolusi Header Idempotency**:
   - `PaymentController` menimpa `dto.userId` dengan `request.user.id` dari JWT sehingga klien tidak bisa menyamar sebagai pengguna lain via request body.
   - Header idempotensi dibaca berurutan dari `x-idempotency-key` lalu fallback ke `idempotency-key`.
   - Scope key dibentuk sebagai `${dto.userId || 'anon'}:${dto.orderId}:${cleanKey}`.
2. **Lapis 1 — In-Process Request Coalescing (`inFlightCharges`)**:
   - Jika dua request identik masuk ke instance Node.js yang sama sebelum request pertama selesai, request kedua langsung memakai ulang `Promise` yang tersimpan di `Map<string, Promise<any>>`.
3. **Lapis 2 — Distributed Redis Result Cache**:
   - Membaca key `idemp:payment:res:{userId}:{orderId}:{key}` (TTL **300 detik**). Jika ditemukan, hasil JSON langsung dikembalikan tanpa memanggil `OrderModule` maupun Midtrans.
4. **Lapis 3 — Distributed Redis Mutex Lock**:
   - Mencoba mengakuisisi lock `idemp:payment:lock:{userId}:{orderId}:{key}` dengan `SET key '1' EX 15 NX` (TTL **15 detik**).
   - Jika lock sedang dipegang replica lain, proses menunggu `350ms` lalu membaca `cacheKey` sekali lagi sebelum melanjutkan.
   - Jika Redis tidak siap (`client.status !== 'ready'`), `getRedisClientSafe()` mengembalikan `null` dan sistem melakukan *graceful fallback* ke `inFlightCharges` + `prisma.payment.upsert`.
5. **Authoritative Amount Fetch & Security Guards (`createPayment`)**:
   - Memanggil `ORDER_CONTRACT.getOrderById(dto.orderId)`. Jika `null` → lempar `404 NOT_FOUND` (`Order tidak ditemukan`).
   - **Anti-IDOR Guard**: Jika `orderData.userId && orderData.userId !== dto.userId` → lempar `403 FORBIDDEN`.
   - **Order State Guard**:
     - `orderStatus === 'CANCELLED'` → lempar `409 PAYMENT_FAILED` (`Pesanan telah dibatalkan dan tidak dapat dibayar`).
     - `orderPaymentStatus === 'PAID'` → lempar `409 PAYMENT_FAILED`.
   - **Zero Client-Side Price Trust**: Properti `dto.amount` sepenuhnya diabaikan oleh `PaymentService`. Nilai tagihan diambil mutlak dari `realAmount = orderData.totalAmount`, dan jika `!Number.isFinite(realAmount) || realAmount <= 0` → lempar `400 BAD_REQUEST`.
6. **Idempotent Re-Entry pada Database (`larisin_payments`)**:
   - Membaca `prisma.payment.findUnique({ where: { orderId: dto.orderId } })`.
   - Jika `existing.status === 'PAID'` → lempar `409 PAYMENT_FAILED`.
   - Jika `existing.status === 'PENDING'` dan `(!existing.expiresAt || existing.expiresAt > new Date())` → langsung kembalikan `formatPaymentResponse(existing)` tanpa memanggil Midtrans Snap ulang. Hal ini menghindari error *duplicate `order_id`* dari Midtrans apabila pembeli menyegarkan halaman checkout.
7. **Pemanggilan Midtrans Snap & Sandbox Defense-in-Depth**:
   - `MidtransService` memastikan environment Sandbox tidak pernah salah kirim ke produksi: `this.isSnapProduction = snapEnvironment === 'production' && !serverKey.startsWith('SB-')`.
   - Durasi kedaluwarsa membaca `PAYMENT_EXPIRATION_MINUTES` (default `1440` menit).
   - URL callback dibangun oleh `buildSnapCallbacks(orderId)` menggunakan `PAYMENT_SUCCESS_URL` (default `${frontendOrigin}/payment/success`), `PAYMENT_FAILURE_URL` (`/payment/failed`), dan `PAYMENT_PENDING_URL` (`/checkout/waiting`) dengan query parameter `?orderId={orderId}` yang disisipkan otomatis.
   - Payload `createTransaction()` mengirim `gross_amount: Math.round(realAmount)`, `customer_details`, `expiry`, dan `callbacks`.
8. **Persistensi & Format Respons**:
   - Menyimpan/memperbarui record via `prisma.payment.upsert({ where: { orderId }, ... })` dengan `status: 'PENDING'`, `expiresAt`, `transactionId`, dan `transactionToken`.
   - `formatPaymentResponse()` menambahkan field turunan `snapToken`, `redirectUrl`, `vaNumber`, `bankCode`, `qrCodeUrl`, dan `deeplinkUrl`.
   - Jika dipanggil lewat `createPaymentWithIdempotency()`, hasil disimpan ke `idemp:payment:res:*` selama 300 detik dan lock dihapus pada blok `finally`.

Contoh respons sukses (`201 Created` via `ResponseInterceptor`):

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Success",
  "data": {
    "id": "clxpay001abc",
    "orderId": "ord_parent_20261124_01",
    "userId": "usr_buyer_001",
    "amount": 175000,
    "paymentMethod": "bca_va",
    "status": "PENDING",
    "transactionId": "a1b2c3d4-snap-token",
    "transactionToken": "a1b2c3d4-snap-token",
    "transactionStatus": null,
    "vaNumber": null,
    "bankCode": null,
    "maskedCard": null,
    "cardType": null,
    "expiresAt": "2026-11-25T07:45:00.000Z",
    "paidAt": null,
    "createdAt": "2026-11-24T07:45:00.000Z",
    "updatedAt": "2026-11-24T07:45:00.000Z",
    "snapToken": "a1b2c3d4-snap-token",
    "redirectUrl": "https://app.sandbox.midtrans.com/snap/v2/vtweb/a1b2c3d4-snap-token",
    "qrCodeUrl": null,
    "deeplinkUrl": null
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T07:45:00.120Z",
    "path": "/api/v1/payments/charge",
    "requestId": "req-91f2a3c4d5",
    "durationMs": 284
  }
}
```

### 3.3 Pembatalan Pembayaran (`DELETE /api/v1/payments/:orderId`)

1. Memanggil `getPaymentByOrderId(orderId, request.user.id)` (anti-IDOR: hanya pemilik transaksi yang diizinkan, karena `allowAdminRead` default `false`).
2. Jika `payment.status === 'PAID'` atau `'REFUNDED'` → lempar `409 PAYMENT_FAILED` (`Cannot cancel a paid payment`).
3. Memanggil `midtransService.cancelTransaction(payment.orderId || payment.transactionId)` dengan `.catch()` non-blocking (hanya mencatat warning apabila transaksi belum dibuat di Midtrans Core API).
4. Memperbarui baris `Payment` ke `status: 'FAILED'` dan controller mengembalikan HTTP `204 No Content`.

> [!WARNING] Implementation Note
> Terdapat beberapa keterbatasan implementasi aktual pada kode `src/modules/payment/` yang wajib dipahami tim engineering:
>
> 1. **350ms Sleep Fallthrough pada Lock Contention**: Pada `createPaymentWithIdempotency()` baris 248–255, jika replica B gagal mengambil Redis lock, ia hanya menunggu `350ms` lalu membaca cache satu kali. Apabila pemanggilan Midtrans Snap oleh replica A memakan waktu lebih dari `350ms`, cache masih kosong dan replica B tetap meneruskan eksekusi ke `createPayment(dto)` (berisiko memicu panggilan Snap ganda lintas replica).
> 2. **Tanpa Idempotency Key = Tanpa Proteksi Lock**: Jika klien memanggil `POST /api/v1/payments` atau `POST /api/v1/payments/charge` tanpa header `x-idempotency-key`/`idempotency-key`, `createPaymentWithIdempotency` langsung memanggil `createPayment(dto)` tanpa `inFlightCharges` maupun Redis lock.
> 3. **`dto.paymentMethod` Tidak Diteruskan ke Snap `enabled_payments`**: Nilai `dto.paymentMethod` hanya disimpan ke kolom `Payment.paymentMethod`, namun tidak dikirim sebagai array `enabled_payments` ke `midtransService.createTransaction()`. Akibatnya, pop-up Snap menampilkan semua metode aktif di Midtrans Dashboard. Selain itu, `GET /payments/methods` mengembalikan 7 metode hardcoded sementara `PaymentMethodEnum` menerima 13 metode.
> 4. **TOCTOU Race & Tanpa Audit Trail pada `cancelPayment`**: `cancelPayment()` memperbarui status ke `'FAILED'` menggunakan `where: { id: payment.id }` tanpa syarat `status: { notIn: ['PAID', 'REFUNDED'] }`. Jika webhook `settlement` masuk di jeda antara pembacaan dan update, status `PAID` berisiko tertimpa menjadi `FAILED`. Selain itu, `cancelPayment()` tidak menulis `PaymentLog` dan tidak memancarkan event `payment.failed` maupun `payment.status_updated`.
> 5. **Raw Error Midtrans & Tipe `Float`**: Error dari `midtrans-client` dilempar langsung tanpa pembungkus `AppException` (tertangkap `GlobalExceptionFilter` sebagai `500 INTERNAL_SERVER_ERROR`). Kolom `Payment.amount` di PostgreSQL bertipe `Float` (bukan `Decimal(15,2)`).

---

## 4. Matriks Edge Cases, Kegagalan & Rollback

| Skenario / Edge Case | Perilaku Sistem | HTTP Status & `error.code` | Dampak / Rollback |
|---|---|---|---|
| Payload DTO tidak valid (`orderId` kosong, `amount < 1000`, atau `paymentMethod` di luar `PaymentMethodEnum`) | Ditolak `ValidationPipe` sebelum masuk controller | `400 VALIDATION_ERROR` | Tidak ada perubahan state di DB/Redis |
| Pesanan tidak ditemukan di `OrderModule` | `ORDER_CONTRACT.getOrderById` mengembalikan `null` | `404 NOT_FOUND` | Tidak memanggil Midtrans |
| Pembeli mencoba membayar `orderId` milik pengguna lain (IDOR) | Ditolak guard `orderData.userId !== dto.userId` | `403 FORBIDDEN` | Tidak memanggil Midtrans |
| Pesanan sudah berstatus `CANCELLED` | Ditolak state guard sebelum query payment | `409 PAYMENT_FAILED` | Tidak ada perubahan state |
| Pesanan atau `Payment` sudah berstatus `PAID` | Ditolak state guard / existing payment guard | `409 PAYMENT_FAILED` | Tidak membuat token Snap baru |
| `orderData.totalAmount` tidak valid (`<= 0` atau `NaN`) | Ditolak guard nominal di `createPayment` | `400 BAD_REQUEST` | Tidak memanggil Midtrans |
| `Payment` sudah ada, `PENDING`, dan belum melewati `expiresAt` | Mengembalikan record `Payment` eksisting + `snapToken`/`redirectUrl` | `201 Created` | Hemat panggilan API Midtrans; tidak membuat baris baru |
| `Payment` eksisting sudah `EXPIRED` / `FAILED` | Memanggil Midtrans Snap ulang lalu `upsert` ke `PENDING` dengan `expiresAt` baru | `201 Created` | Catatan: Midtrans dapat menolak jika `order_id` pernah dipakai; raw error dilempar sebagai `500` |
| Redis down / terputus saat `/charge` | `getRedisClientSafe()` mengembalikan `null`; fallback ke `inFlightCharges` + DB `upsert` | `201 Created` | Idempotensi lintas replica melemah sementara |
| Midtrans Snap API timeout / error autentikasi | `MidtransService.createTransaction` log error dan melempar ulang raw error | `500 INTERNAL_SERVER_ERROR` | Lock Redis dihapus di `finally`; tidak ada baris DB yang berubah |
| `DELETE /payments/:orderId` pada transaksi `PAID` / `REFUNDED` | Ditolak oleh `cancelPayment` | `409 PAYMENT_FAILED` | Tidak membatalkan di Midtrans maupun DB |
| Request melampaui batas rate limit (`transactional_write`: 30 req/menit) | Ditolak `ApiRateLimitGuard` dengan header `Retry-After` | `429 RATE_LIMIT_EXCEEDED` | Tidak masuk ke service |

---

## 5. Concurrency & Race Conditions

- **Double-Click pada Instance yang Sama (dengan Idempotency Key)**: Request pertama mendaftarkan `workPromise` di `inFlightCharges` Map. Request kedua yang datang saat request pertama masih berjalan langsung menerima referensi `Promise` yang sama sehingga Midtrans Snap hanya dipanggil 1 kali.
- **Retry Berurutan dalam 5 Menit (dengan Idempotency Key)**: Request kedua menemukan payload di Redis `idemp:payment:res:{userId}:{orderId}:{key}` (TTL 300s) dan langsung mengembalikan hasil tanpa menyentuh PostgreSQL atau Midtrans.
- **Permintaan Paralel Lintas Replica**: Dilindungi Redis lock `idemp:payment:lock:*` (TTL 15s), namun perlu mewaspadai celah *350ms sleep fallthrough* seperti dicatat pada *Implementation Note* di atas. Di tingkat database, kolom `Payment.orderId` memiliki constraint `@unique`, sehingga `prisma.payment.upsert` mencegah terciptanya dua baris `Payment` untuk satu `orderId`.
- **Race antara `DELETE /payments/:orderId` dan Webhook `settlement`**: Karena `cancelPayment()` belum menggunakan conditional `updateMany({ where: { id, status: { notIn: ['PAID', 'REFUNDED'] } } })`, ada jendela *Time-of-Check to Time-of-Use (TOCTOU)* yang dapat menimpa status `PAID` menjadi `FAILED`.

---

## 6. Observability, Audit & Domain Events

- **Audit Log**: `createPayment()` dan `cancelPayment()` saat ini **belum** menulis record ke tabel `PaymentLog`. Pencatatan `PaymentLog` dimulai pada saat webhook/rekonsiliasi (`PaymentReconciliationService`) atau refund (`PaymentRefundService`).
- **Domain Events**: Tidak ada event `EventEmitter2` yang dipancarkan oleh `createPayment()` maupun `cancelPayment()`.
- **Sinyal Monitoring Produksi**:
  - Pantau log warning `[Idempotency] Redis read skipped` dan `[Idempotency] Redis lock skipped` untuk mendeteksi degradasi koneksi Redis.
  - Pantau log error `Failed to create Midtrans transaction` untuk mendeteksi anomali kunci API Midtrans, *duplicate `order_id`*, atau latensi jaringan ke Snap API.
  - Pantau header `x-response-time` dan `x-trace-id` dari `ResponseInterceptor` pada endpoint `POST /api/v1/payments/charge` (peringatan jika p95 melebihi `350ms` karena berpotensi memicu lock fallthrough).

---

## 7. Referensi Silang

- Alur lanjutan setelah checkout: [Webhook Pay-In & Rekonsiliasi Aktif](./payin-webhook-and-active-reconciliation.md)
- Push status checkout ke browser: [Push Status Pembayaran Realtime via WebSocket](./realtime-websocket-payment-push.md)
- Alur hulu pembuatan pesanan: [Multi-Store Split Checkout](../../order-module/20-business-flows/multi-store-split-checkout.md)
- Model data & Redis keys: [ERD & Data Dictionary](../10-data-model/erd-and-data-dictionary.md) dan [Redis Keys](../10-data-model/redis-keys.md)
- Kontrak API & kode error: [API Reference](../30-api-reference/README.md) dan [Error Codes](../30-api-reference/error-codes.md)


---

## 8. Pembaruan Implementasi 2026-12-14 (2-Phase Adaptive Hold & Late-Payment Auto-Refund)

- `PaymentService.createPayment()` menolak inisiasi pembayaran jika `orderData.paymentExpiresAt` sudah lewat (`409 ORDER_RESERVATION_EXPIRED`), menghitung durasi adaptif via `resolvePaymentExpirationMinutes()` (`PAYMENT_EXPIRATION_INSTANT_MINUTES=15` untuk QRIS/E-Wallet/Card, `PAYMENT_EXPIRATION_VA_MINUTES=1440` untuk VA/Snap umum), dan menyinkronkan ke `ORDER_CONTRACT.syncPaymentExpiration()`.
- `IPaymentContract.cancelPendingPaymentIfExists()` mengecek status transaksi ke Midtrans terlebih dahulu sebelum membatalkan agar transaksi yang baru saja `settlement` langsung direkonsiliasi ke `PAID`.
- `PaymentRefundService` mendengarkan `@OnEvent('order.late_payment_refund_required')` untuk menjalankan *closed-loop auto-refund* idempoten bila webhook `settlement` tiba setelah order kedaluwarsa dan stok sudah habis.
