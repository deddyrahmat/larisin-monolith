---
title: Arsitektur Payment Module (Pay-In, Refund & IRIS Payout)
module: payment-module
doc_type: explanation
status: stable
owner: "@team-payment"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/payment/payment.module.ts
  - src/modules/payment/service/payment.service.ts
  - src/modules/payment/service/midtrans.service.ts
  - src/modules/payment/service/payment-reconciliation.service.ts
  - src/modules/payment/service/payment-refund.service.ts
  - src/modules/payment/service/payment-admin.service.ts
  - src/modules/payment/controller/payment.gateway.ts
  - src/modules/payment/contract/payment.contract.ts
---

# Arsitektur Payment Module (Pay-In, Refund & IRIS Payout)

Dokumen ini menjelaskan **gambaran besar (*mental model*)**, struktur komponen internal, alur permintaan HTTP & WebSocket, kontrak komunikasi lintas modul, serta batas ketahanan kegagalan (*failure-mode boundaries*) dari `PaymentModule` agar mudah dipahami bahkan oleh *junior developer* pada hari pertama bergabung.

---

## 1. Mental Model untuk Junior Developer

Bayangkan **Payment Module** sebagai **"Brankas & Kasir Eksklusif"** di dalam supermarket multi-toko (Larisin Monolith). Lima aturan emas berikut mendefinisikan cara kerjanya:

1. **Pola Facade + SRP Domain Services**: Controller hanya berbicara dengan `PaymentService` (Facade). Tugas keuangan berat didelegasikan ke 4 layanan terfokus: `MidtransService` (gateway & kriptografi), `PaymentReconciliationService` (webhook & FDS), `PaymentRefundService` (penguncian 2-fase & refund), dan `PaymentAdminService` (dasbor, *live inquiry*, & ringkasan batch).
2. **Jangan Pernah Percaya Nominal dari Browser (*Authoritative Order Amount*)**: Meskipun frontend mengirim `amount` di payload checkout, `PaymentService.createPayment()` selalu mengabaikannya dan mengambil nominal resmi dari `OrderModule` melalui `ORDER_CONTRACT.getOrderById(orderId)` sekaligus memverifikasi kepemilikan `userId`.
3. **Verifikasi Kriptografi Sebelum Ubah Status**: Setiap webhook dari Midtrans (baik Pay-In maupun IRIS) wajib lulus verifikasi SHA-512 *constant-time* (`crypto.timingSafeEqual`), validasi nominal `Decimal.js`, evaluasi *Fraud Detection System* (FDS), dan penguncian atomik `updateMany` agar tidak pernah terjadi pelunasan ganda (*double settlement*).
4. **Kepemilikan Eksklusif Midtrans IRIS**: Modul penjual (`VendorModule`) mengelola saldo dompet dan menyetujui penarikan, tetapi **hanya `PaymentModule`** yang memegang kredensial Midtrans IRIS dan memanggil API pencairan via jembatan event `payout.initiate`.
5. **Realtime Tanpa Redis Pub/Sub**: Karena seluruh modul berjalan di dalam satu proses monolith, `PaymentGateway` menerima perubahan status secara langsung melalui **`EventEmitter2`** in-process (bukan Redis Pub/Sub) dan berbagi path `/socket.io/` secara aman dengan `ChatGateway`.

---

## 2. C4 Container Diagram

```mermaid
flowchart TB
    BUYER["Pembeli (B2C Storefront)"] -->|"HTTPS /api/v1/payments*<br/>Socket.IO /socket.io/"| APP
    ADMIN["Admin Finance (Portal B2B / Admin)"] -->|"HTTPS /api/v1/admin/payments*"| APP
    MIDTRANS["Midtrans Platform<br/>(Snap / Core API / IRIS)"] -->|"HTTPS Webhook<br/>(SHA-512 Signed)"| APP

    subgraph APP ["Larisin Monolith (NestJS 12 Fastify rawBody: true, PORT=8010)"]
        PAY["PaymentModule<br/>(15 files, 17 REST + 1 WS)"]
        ORDER["OrderModule<br/>(ORDER_CONTRACT)"]
        VENDOR["VendorModule<br/>(Wallet & Withdrawal)"]
        NOTIF["NotificationModule<br/>(Email & In-App Push)"]
        AUTH["AuthModule<br/>(JwtAuthGuard, PermissionsGuard, SocketAuthService)"]
    end

    PAY <-->|"Sync: ORDER_CONTRACT & PAYMENT_CONTRACT<br/>Async: EventEmitter2"| ORDER
    VENDOR <-->|"Async: payout.initiate / queued / completed / failed"| PAY
    PAY -->|"Async: payment.success / failed / expired / refund_processed"| NOTIF
    PAY -->|"Auth & RBAC"| AUTH
    PAY -->|"HTTPS SDK & REST"| MIDTRANS
    PAY -->|"Prisma 7 (@prisma/adapter-pg)"| PG[("PostgreSQL 16<br/>DB: larisin_payments<br/>Max Pool: 3")]
    PAY -->|"ioredis (idemp:payment:*)"| REDIS[("Redis DB 0<br/>Idempotency & Rate Limit")]
```

---

## 3. C4 Component Diagram (`src/modules/payment/`)

```mermaid
flowchart LR
    subgraph Inbound ["Inbound Transport Layer"]
        PC["PaymentController<br/>(12 routes: Buyer & Webhooks)"]
        APC["AdminPaymentController<br/>(5 routes: Admin RBAC)"]
        PGW["PaymentGateway<br/>(Socket.IO /socket.io/)"]
        PCE["PaymentContractImpl<br/>(PAYMENT_CONTRACT)"]
    end

    subgraph Facade ["Application Facade"]
        PS["PaymentService<br/>(Checkout, Idempotency, IRIS Event Bridge)"]
    end

    subgraph Domain ["SRP Domain Services"]
        MS["MidtransService<br/>(Snap, Core API, IRIS, SHA-512)"]
        PRS["PaymentReconciliationService<br/>(Webhook Pay-In, FDS, Active/Manual Reconcile)"]
        PRFS["PaymentRefundService<br/>(2-Phase FOR UPDATE, Direct vs Ledger Refund)"]
        PAS["PaymentAdminService<br/>(Admin Listing, Live Inquire, Batch Summary)"]
        META["midtrans-metadata.util.ts<br/>(Channel & Refund Destination Meta)"]
    end

    subgraph Infra ["Persistence & External"]
        PRISMA["PaymentPrismaService<br/>(larisin_payments)"]
        REDIS["RedisService<br/>(Optional Injection)"]
        EE["EventEmitter2"]
        OC["ORDER_CONTRACT"]
    end

    PC --> PS
    APC --> PS
    PGW --> PS
    PCE --> PS

    PS --> MS
    PS --> PRS
    PS --> PRFS
    PS --> PAS
    PS --> REDIS
    PS --> OC

    PRS --> MS
    PRS --> PRISMA
    PRS --> EE
    PRFS --> MS
    PRFS --> PRISMA
    PRFS --> META
    PRFS --> EE
    PAS --> MS
    PAS --> PRISMA
    PAS --> META
```

---

## 4. Siklus Hidup Request (HTTP & WebSocket Pipeline)

### A. Pipeline HTTP Request

1. **Fastify Raw Body Preservation**: `src/main.ts` mengaktifkan `rawBody: true` pada `FastifyAdapter` sehingga endpoint `POST /api/v1/payments/webhook/iris` dapat mengakses `req.rawBody` mentah (*exact byte payload*) sebelum parsing JSON untuk menghitung SHA-512 IRIS.
2. **Global Rate Limiting (`ApiRateLimitGuard`)**: Endpoint mutasi buyer seperti `POST /payments/charge` terkena tier `transactional_write` (30 req/menit), endpoint baca terkena `public_read` (240 req/menit), sedangkan 4 endpoint webhook publik (`GET/POST /payments/webhook` dan `GET/POST /payments/webhook/iris`) diberi dekorator `@SkipRateLimit()` agar lonjakan callback Midtrans tidak pernah diblokir HTTP `429`.
3. **Authentication & Authorization**:
   - Endpoint buyer memakai `JwtAuthGuard` + verifikasi kepemilikan `orderData.userId === req.user.userId` atau `payment.userId === req.user.userId`.
   - Endpoint admin memakai `@UseGuards(JwtAuthGuard, PermissionsGuard)` + `@RequirePermissions('payment:read' | 'payment:refund')`.
   - Endpoint webhook bersifat publik tetapi wajib lulus verifikasi tanda tangan SHA-512 *constant-time*.
4. **ValidationPipe & Facade Delegation**: Payload DTO divalidasi oleh `class-validator` lalu diteruskan ke `PaymentService` dan layanan SRP terkait.
5. **Standardized Response Envelope**:
   - Sukses dibungkus oleh `ResponseInterceptor` menjadi `{ success: true, statusCode, message, data, error: null, meta: { timestamp, path, requestId, durationMs } }` (dengan properti root opsional `summary` untuk daftar admin).
   - Galat ditangani oleh `GlobalExceptionFilter` menjadi `{ success: false, statusCode, message, data: null, error: { code, details }, meta }`.

### B. Pipeline WebSocket (`PaymentGateway`)

1. Klien membuka koneksi Socket.IO ke path `/socket.io/` pada namespace default `/`.
2. `PaymentGateway.handleConnection()` memeriksa apakah terdapat `socket.handshake.query.orderId`. Jika **tidak ada**, handler langsung `return` tanpa memutus koneksi agar klien `ChatGateway` yang berbagi namespace `/` tidak terputus (lihat [ADR-0006](../90-decisions/ADR-0006-eventemitter2-websocket-isolation-from-chat.md)).
3. Jika ada `orderId`, atau saat klien mengirim event `subscribeToOrder` / `join_order_room` / `subscribeToUser`, gateway memanggil `SocketAuthService.authenticate(socket.handshake)` lalu mengecek kepemilikan melalui `PaymentService.canAccessOrderPayment()`.
4. Perubahan status dari `PaymentReconciliationService` atau `OrderModule` memicu `@OnEvent(...)` pada `PaymentGateway` yang meneruskan event ke room `order:{orderId}` dan `user:{userId}`.

---

## 5. Matriks Komunikasi Lintas Modul

### A. Komunikasi Sinkron (Contracts & Imports)

| Arah | Kontrak / Token | Metode | Pemanggil / Tujuan | Catatan Kode Aktual |
|---|---|---|---|---|
| **Exported** | `PAYMENT_CONTRACT` | `getPaymentsRefundSummaryByOrderIds(orderIds)` | `OrderModule` (`ParentOrderService`) | Aktif dipanggil untuk menampilkan rincian pembayaran & refund pada riwayat pesanan B2C. |
| **Exported** | `PAYMENT_CONTRACT` | `createPayment(dto)` | — | Terdefinisi di kontrak namun saat ini **0 pemanggil** (*unused*). |
| **Consumed** | `ORDER_CONTRACT` | `getOrderById(orderId)` | `PaymentService` (`createPayment`, `canAccessOrderPayment`) | Di-import via `forwardRef(() => OrderModule)` untuk memutus ketergantungan sirkular. |
| **Consumed** | `AuthModule` | `JwtAuthGuard`, `PermissionsGuard`, `SocketAuthService` | `PaymentController`, `AdminPaymentController`, `PaymentGateway` | Autentikasi HTTP JWT, RBAC, dan WebSocket handshake. |
| **Optional** | `RedisService` | `getClient()` | `PaymentService` (`@Optional()`) | Di-inject secara opsional; jika Redis tidak siap, fallback ke `inFlightCharges` in-process + DB upsert. |

### B. Komunikasi Asinkron (`EventEmitter2` — 9 Emitted, 7 Listened, 0 `@Cron`)

| Arah | Nama Event | Produsen / Konsumen | Tujuan Utama |
|---|---|---|---|
| **Emitted** | `payment.status_updated` | `PaymentReconciliationService` → `PaymentGateway` | Broadcast pembaruan status ke WebSocket (`order:{orderId}`, `user:{userId}`). |
| **Emitted** | `payment.success` | `PaymentReconciliationService` → `OrderModule`, `PaymentGateway`, `NotificationModule` | Menandai pesanan lunas (`PAID`) dan memicu notifikasi pembayaran berhasil (`IN_APP`; EMAIL `SKIPPED` tanpa `customerEmail`). |
| **Emitted** | `payment.failed` | `PaymentReconciliationService` → `NotificationModule` | Menginformasikan pembayaran gagal/ditolak FDS (`IN_APP`; EMAIL `SKIPPED` tanpa `customerEmail`). |
| **Emitted** | `payment.expired` | `PaymentReconciliationService` → `NotificationModule` | Menginformasikan batas waktu pembayaran habis (`IN_APP`; EMAIL `SKIPPED` tanpa `customerEmail`). |
| **Emitted** | `payment.events` | `PaymentReconciliationService` → *(0 listeners)* | Event *orphan* peninggalan migrasi awal. |
| **Emitted** | `payment.refund_processed` | `PaymentRefundService` → `NotificationModule` | Menginformasikan refund telah diproses *(lihat Implementation Note di bawah)*. |
| **Emitted** | `payout.queued` | `PaymentService` → `VendorModule` | Menyinkronkan `reference_no` IRIS yang menunggu persetujuan Maker-Checker. |
| **Emitted** | `payout.completed` | `PaymentService` → `VendorModule` | Menandai penarikan saldo penjual selesai ditransfer IRIS. |
| **Emitted** | `payout.failed` | `PaymentService` → `VendorModule` | Mengembalikan saldo dompet penjual saat pencairan IRIS gagal/ditolak. |
| **Listened** | `payout.initiate` | `VendorModule` → `PaymentService` | Memulai pencairan dana penjual ke rekening bank via Midtrans IRIS. |
| **Listened** | `suborder.cancelled_refund_required` | `OrderModule` → `PaymentRefundService` | Memicu refund otomatis proporsional saat sub-order dibatalkan pasca bayar. |
| **Listened** | `payment.status_updated`, `payment.success`, `suborder.shipped`, `suborder.completed`, `suborder.cancelled` | Internal & `OrderModule` → `PaymentGateway` | Mendorong pembaruan status realtime ke browser pembeli. |

> [!WARNING] Implementation Note
> 1. **Ketiadaan `@Cron` Scheduler**: `PaymentModule` memiliki **0 scheduled jobs (`@Cron`)**. Jika webhook Midtrans terlewat, pemulihan dilakukan melalui *Active Reconciliation* (`GET /payments/:orderId/status`) dari sisi pembeli atau *Admin Live Inquiry & Manual Reconcile* (`GET /admin/payments/:orderId/inquire` & `POST /admin/payments/:orderId/reconcile`).
> 2. **Double Broadcast `payment.success`**: `PaymentReconciliationService` memancarkan `payment.success`, lalu `ParentOrderService` di `OrderModule` memancarkan ulang event bernama sama sehingga `PaymentGateway.handlePaymentSuccess` berjalan 2 kali. Frontend wajib melakukan deduplikasi berdasarkan `(orderId, status)`.
> 3. **Payload Event Notifikasi Belum Lengkap (EMAIL `SKIPPED`)**: `payment.refund_processed` tidak menyertakan `userId` maupun `customerEmail` (sehingga in-app jatuh ke `'system'` dan EMAIL `SKIPPED`), sedangkan `payment.success` / `failed` / `expired` tidak menyertakan `customerEmail`. Karena `NotificationModule` **tidak** memanggil `USER_CONTRACT` maupun membaca `UserNotificationPreference.notificationEmail`, kanal EMAIL pada seluruh event `payment.*` tersebut selalu berstatus **`SKIPPED`** (hanya `IN_APP` yang tersimpan — lihat [Kontrak DI Internal & Event Notification Module](../../notification-module/30-api-reference/internal-di-and-events.md)).
> 4. **Orphan & Unused Surface**: Event `payment.events` tidak memiliki pendengar, sedangkan `PAYMENT_CONTRACT.createPayment` dan `MidtransService.approveTransaction` saat ini belum memiliki pemanggil aktif.

---

## 6. Batas Kegagalan & Resiliensi (*Failure-Mode Boundaries*)

| Skenario Gangguan | Perilaku Aktual Sistem | Mitigasi Operasional |
|---|---|---|
| **Redis Down / Timeout** | `getRedisClientSafe()` mengembalikan `null`; `createPaymentWithIdempotency()` otomatis *degrade* ke `inFlightCharges` in-process Map + re-entry check DB `Payment` (`PENDING`). | Tidak memblokir checkout; di lingkungan multi-replika, periksa kesehatan Redis agar deduplikasi lintas-instance tetap aktif. |
| **Webhook Midtrans Terlewat / Timeout** | Status lokal tetap `PENDING` walau dana sudah masuk di Midtrans. | Pembeli dapat menekan tombol cek status (*Active Reconcile* `GET /payments/:orderId/status`) atau Admin menjalankan `inquire` + `reconcile`. |
| **Midtrans Direct Refund API Gagal** | `PaymentRefundService` menangkap error dan tetap menandai `Refund.status = 'PROCESSED'` dengan catatan `directRefundSucceeded: false` di `PaymentLog.rawData`. | Wajib diaudit menggunakan [Runbook Investigasi Direct Refund Gagal](../40-security/data-privacy-and-operations.md) karena belum ada cron retry otomatis. |
| **Konfigurasi IRIS Salah di Production** | `MidtransService` menerapkan *fail-closed*: melempar error jika `MIDTRANS_IRIS_MODE=simulation` di production atau jika key berawalan `SB-Mid-` / `Mid-server-`. | Mencegah transaksi simulasi palsu dianggap uang nyata di production; memicu event `payout.failed` agar saldo penjual dikembalikan utuh. |
| **Database `larisin_payments` Lambat** | Pool dibatasi ke `DB_POOL_MAX_PAYMENT=3` per instance dengan `attachQueryPerformanceLogger` (ambang batas `DB_SLOW_QUERY_THRESHOLD_MS=150` ms). | Query lambat langsung muncul di log peringatan untuk investigasi indeks. |
