---
title: "Internal Contract, Events & Schedulers — Payment Module"
module: payment-module
doc_type: api-reference
status: active
owner: backend-payment-team
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/payment/payment.module.ts
  - src/modules/payment/contract/payment.contract.ts
  - src/modules/payment/contract/payment-contract.impl.ts
  - src/modules/payment/service/payment.service.ts
  - src/modules/payment/service/payment-reconciliation.service.ts
  - src/modules/payment/service/payment-refund.service.ts
  - src/modules/payment/service/payment-admin.service.ts
  - src/modules/payment/controller/payment.gateway.ts
  - src/modules/order/contract/order.contract.ts
  - src/modules/order/service/parent-order.service.ts
  - src/modules/order/service/order-event.handler.ts
  - src/modules/notification/service/notification.listener.ts
  - src/modules/vendor/service/withdrawal.service.ts
---

# Internal Contract, Events & Schedulers — Payment Module

Di dalam Larisin Modular Monolith, komunikasi antar-modul mengikuti aturan isolasi database dan kontrak eksplisit:

1. **Synchronous Contract (Read/Query & Command Terdefinisi)**: Melalui DI token NestJS (`PAYMENT_CONTRACT` dan `ORDER_CONTRACT`), sehingga modul lain **tidak pernah** mengimpor `PaymentPrismaService` secara langsung. *(Catatan lintas modul: meskipun `OrderModule` saat ini masih mengekspor `OrderPrismaService` sebagai utang teknis warisan khusus untuk `ChatModule`, `PaymentModule` secara ketat menolak mengimpornya dan mengakses seluruh data pesanan secara eksklusif melalui `ORDER_CONTRACT`.)*
2. **Asynchronous Domain Events**: Melalui in-process **NestJS `EventEmitter2`** (bukan Kafka maupun Redis Pub/Sub).

Dokumen ini memetakan secara lengkap kontrak `PAYMENT_CONTRACT`, dependensi `ORDER_CONTRACT`, seluruh **9 emitted events**, seluruh **7 listened events**, serta konfirmasi **0 `@Cron` schedulers** pada `PaymentModule`.

---

## 1. Provided Contract: `PAYMENT_CONTRACT` (`IPaymentContract`)

Didefinisikan pada `src/modules/payment/contract/payment.contract.ts`, diimplementasikan oleh `PaymentContractImpl`, dan diekspor oleh `PaymentModule` (`exports: [PAYMENT_CONTRACT, PaymentService]`).

```ts
export const PAYMENT_CONTRACT = 'PAYMENT_CONTRACT';

export interface OrderPaymentRefundSummary {
  orderId: string;
  paymentMethod: string;
  bankCode?: string | null;
  destinationLabel: string;
  estimatedSla: string;
  paidAt?: string | null;
  paymentStatus: string;
  refund?: {
    id: string;
    amount: number;
    status: 'NONE' | 'PENDING' | 'PROCESSED' | 'FAILED';
    transactionId?: string | null;
    reason?: string | null;
    processedAt?: string | null;
  } | null;
}

export interface OrderPaymentReconciliationSummary {
  orderId: string;
  paymentId: string;
  amount: number;
  gatewayGrossAmount: number | null;
  roundingAdjustment: number;
  paymentMethod: string;
  status: string;
}

export interface IPaymentContract {
  createPayment(orderId: string, amount: number, userId: string): Promise<any>;
  getPaymentsRefundSummaryByOrderIds(
    orderIds: string[],
  ): Promise<Map<string, OrderPaymentRefundSummary>>;
  getPaymentsReconciliationByOrderIds(
    orderIds: string[],
  ): Promise<Map<string, OrderPaymentReconciliationSummary>>;
}
```

### Audit Pemanggil `PAYMENT_CONTRACT` di Seluruh Codebase

| Method | Implementasi | Pemanggil Aktual di Codebase | Catatan |
| --- | --- | --- | --- |
| `createPayment(orderId, amount, userId)` | Mendelegasikan ke `PaymentService.createPayment({ orderId, amount, userId })` | **0 caller** (tidak dipanggil oleh modul mana pun saat ini) | Inisiasi pembayaran dilakukan oleh client melalui REST `POST /api/v1/payments/charge` |
| `getPaymentsRefundSummaryByOrderIds(orderIds)` | Mendelegasikan ke `PaymentAdminService.getPaymentsRefundSummaryByOrderIds(orderIds)` (batch query O(n) + 1 query `refund.findMany` + `resolveRefundDestinationMeta`) | `ParentOrderService` (`src/modules/order/service/parent-order.service.ts` via `@Inject(forwardRef(() => PAYMENT_CONTRACT))`) | Menyediakan label tujuan refund, estimasi SLA, dan detail refund terbaru pada riwayat pesanan pembeli |
| `getPaymentsReconciliationByOrderIds(orderIds)` | Mendelegasikan ke `PaymentAdminService.getPaymentsReconciliationByOrderIds(orderIds)` | `ParentOrderService.getLedgerReports()` & `exportAdminLedgerReports()` | Menyediakan `gatewayGrossAmount` dan `roundingAdjustment` agar Ledger & CSV Admin terekonciliasi tepat Rp 0 |

> [!WARNING] Implementation Note
> 1. **`PAYMENT_CONTRACT.createPayment` Tidak Terpakai**: Method ini memiliki **0 pemanggil** di seluruh repository, dan `PaymentModule` menggunakan `forwardRef(() => OrderModule)` untuk mengatasi circular dependency dengan `OrderModule`.
> 2. **Silent Catch pada Batch Summary**: Jika terjadi error database di `getPaymentsRefundSummaryByOrderIds()`, service menangkap error (`logger.error`) dan mengembalikan `Map` kosong (best-effort) agar daftar pesanan pembeli di `OrderModule` tidak ikut gagal dimuat.

---

## 2. Consumed Contract: `ORDER_CONTRACT` (`IOrderContract`)

`PaymentService` menginjeksi `@Inject(ORDER_CONTRACT) private readonly orderContract: IOrderContract` (diekspor oleh `OrderModule`, lihat [../../order-module/30-api-reference/internal-contract-and-events.md](../../order-module/30-api-reference/internal-contract-and-events.md)).

| Method yang Dipanggil | Lokasi Pemanggilan | Tujuan |
| --- | --- | --- |
| `orderContract.getOrderById(orderId)` | `PaymentService.createPayment()` (baris 93) | Memverifikasi keberadaan order, ownership (`orderData.userId === dto.userId`), status order (`status !== 'CANCELLED'`, `paymentStatus !== 'PAID'`), serta mengambil sumber kebenaran nominal (`orderData.totalAmount`) |
| `orderContract.getOrderById(orderId)` | `PaymentService.canAccessOrderPayment()` (baris 343) | Fallback pengecekan ownership WebSocket `PaymentGateway` jika pembeli masuk halaman waiting room sebelum baris `Payment` dibuat di PostgreSQL |

---

## 3. Katalog 9 Emitted Events (`EventEmitter2`)

Seluruh event yang dipancarkan oleh `PaymentModule` (terverifikasi pada `payment-reconciliation.service.ts`, `payment-refund.service.ts`, dan `payment.service.ts`):

| # | Event Name | Sumber Emitter | Payload Aktual | Consumer di Codebase |
| --- | --- | --- | --- | --- |
| 1 | `payment.status_updated` | `PaymentReconciliationService.reconcilePaymentStatus` | `{ orderId, status, userId }` | `PaymentGateway.handlePaymentStatusUpdated` (broadcast WS) |
| 2 | `payment.success` | `PaymentReconciliationService.reconcilePaymentStatus` (saat `status === 'PAID'`) | `{ paymentId, parentOrderId, orderId, userId, amount, timestamp, paymentMethod, transactionId, paidAt, status: 'PAID' }` | `OrderEventHandler.handlePaymentSuccess` (mark order PAID), `NotificationListener.handlePaymentSuccess` (`IN_APP` tersimpan; EMAIL `SKIPPED` tanpa `customerEmail`), `PaymentGateway.handlePaymentSuccess` (broadcast WS) |
| 3 | `payment.failed` | `PaymentReconciliationService.reconcilePaymentStatus` (saat `status === 'FAILED'`) | `{ paymentId, parentOrderId, orderId, userId, amount, timestamp, reason, status: 'FAILED' }` | `NotificationListener.handlePaymentFailed` (`IN_APP` tersimpan; EMAIL `SKIPPED` tanpa `customerEmail`) |
| 4 | `payment.expired` | `PaymentReconciliationService.reconcilePaymentStatus` (saat `status === 'EXPIRED'`) | `{ paymentId, parentOrderId, orderId, userId, amount, timestamp, reason: 'Payment EXPIRED', status: 'EXPIRED' }` | `NotificationListener.handlePaymentExpired` (`IN_APP` tersimpan; EMAIL `SKIPPED` tanpa `customerEmail`) |
| 5 | `payment.events` | `PaymentReconciliationService.reconcilePaymentStatus` (setiap transisi status) | `{ paymentId, parentOrderId, orderId, userId, amount, timestamp, status }` | **Tidak ada (ORPHAN — 0 listener)** |
| 6 | `payment.refund_processed` | `PaymentRefundService.executeClosedLoopRefund` (Fase 4) | `{ refundId, paymentId, orderId, amount, status: 'PROCESSED', destination, timestamp }` | `NotificationListener.handlePaymentRefundProcessed` (lihat Implementation Note!) |
| 7 | `payout.queued` | `PaymentService.handlePayoutInitiation` (setelah IRIS `createPayout` sukses di mode `sandbox`/`production`) | `{ withdrawalId, referenceNo, irisReferenceNo, status, autoApproved, mode }` | `WithdrawalService.handlePayoutQueued` (`VendorModule` — menyimpan `irisReferenceNo` ke `Withdrawal.referenceNumber`) |
| 8 | `payout.completed` | `PaymentService.handlePayoutInitiation` (simulation 1500ms) & `PaymentService.handleIrisWebhookCallback` (`completed`/`done`/`successful`) | `{ referenceNo, status: 'COMPLETED', transactionId }` | `WithdrawalService.handlePayoutCompleted` (`VendorModule` — ubah `Withdrawal` ke `SUCCESS`, kurangi `frozenBalance`, tambah `totalWithdrawn`) |
| 9 | `payout.failed` | `PaymentService.handlePayoutInitiation` (fail-closed misconfig, simulation `failed`, error IRIS) & `PaymentService.handleIrisWebhookCallback` (`failed`/`rejected`) | `{ referenceNo, status: 'FAILED', reason }` | `WithdrawalService.handlePayoutFailed` (`VendorModule` — ubah `Withdrawal` ke `REJECTED`, kembalikan saldo beku ke seller) |

> [!WARNING] Implementation Note
> 1. **`payment.refund_processed` Menghilangkan `userId` dan `customerEmail`**: Payload yang dipancarkan `PaymentRefundService` baris 250–258 hanya berisi `{ refundId, paymentId, orderId, amount, status, destination, timestamp }` — **tidak menyertakan `userId` maupun `customerEmail`**. Padahal `NotificationListener.handlePaymentRefundProcessed()` meneruskan `event` ke `this.notify(...)` yang membaca `event.userId || event.shopId || 'system'` dan `event.customerEmail`. Akibatnya, notifikasi in-app refund tercatat ke `userId = 'system'` (tidak muncul di inbox pembeli) dan `overrideEmail` bernilai `undefined` (EMAIL `SKIPPED`).
> 2. **Orphan Event `payment.events`**: Event generik `payment.events` masih dipancarkan pada setiap rekonsiliasi status (peninggalan arsitektur event bus lama), tetapi saat ini memiliki **0 `@OnEvent('payment.events')` listener** di seluruh codebase.
> 3. **Tidak Ada `customerEmail` pada `payment.success` / `payment.failed` / `payment.expired` → EMAIL Selalu `SKIPPED`**: `NotificationModule` **tidak** memanggil `UserModule` (`USER_CONTRACT`) maupun membaca `UserNotificationPreference.notificationEmail` untuk me-resolve alamat email penerima. Karena ketiga event ini tidak menyertakan `customerEmail` dalam payload, pengiriman kanal **EMAIL selalu berstatus `SKIPPED`** (hanya notifikasi `IN_APP` yang tersimpan di database). Selain itu, re-emit `payment.success` dari `OrderModule` (`parent-order.service.ts:4301`) mengirim `totalAmount` alih-alih `amount` sehingga memicu tampilan **`RpNaN`**. Lihat detail di [Event Ingestion & Idempotent Dispatch](../../notification-module/20-business-flows/event-ingestion-and-idempotent-dispatch.md) dan [Kontrak DI Internal & Event Notification Module](../../notification-module/30-api-reference/internal-di-and-events.md).

---

## 4. Katalog 7 Listened Events (`@OnEvent`)

Seluruh event yang didengarkan oleh provider di `PaymentModule`:

| # | Event Name | Handler di `PaymentModule` | Pengirim (Producer) | Perilaku Handler |
| --- | --- | --- | --- | --- |
| 1 | `payout.initiate` | `PaymentService.handlePayoutInitiation` | `WithdrawalService` (`VendorModule`) | Memeriksa fail-closed IRIS config; menjalankan simulasi (1500ms timer → `payout.completed`/`payout.failed`) atau memanggil `midtransService.createPayout()` (→ `payout.queued` / `payout.failed`) |
| 2 | `suborder.cancelled_refund_required` | `PaymentService.handleSubOrderCancelledRefund` → `PaymentRefundService.handleSubOrderCancelledRefund` | `ParentOrderService` (`OrderModule`) | Menjalankan closed-loop auto-refund dengan `idempotencyKey: 'ref-auto-' + payment.id + '-' + subOrderId`, `clampToRemaining: true`, dan `logStatus: 'auto_refund_processed'` |
| 3 | `payment.status_updated` | `PaymentGateway.handlePaymentStatusUpdated` | `PaymentReconciliationService` (internal) | Broadcast `payment_status:{orderId}` & `payment_status` ke `order:{orderId}`, serta `payment_status` & `order_updated (type: 'PAYMENT')` ke `user:{userId}` |
| 4 | `payment.success` | `PaymentGateway.handlePaymentSuccess` | `PaymentReconciliationService` (internal) & post-paid emit `ParentOrderService` | Broadcast `payment_status:{orderId}`, `payment_status`, dan `order_updated (type: 'PAYMENT_SUCCESS')` dengan `status: 'PAID'` |
| 5 | `suborder.shipped` | `PaymentGateway.handleSubOrderShipped` | `ParentOrderService` (`OrderModule`) | Broadcast `order_updated` (`status: 'SHIPPED'`, `type: 'SHIPPING'`, `trackingNumber`) ke room `user:{userId}` |
| 6 | `suborder.completed` | `PaymentGateway.handleSubOrderCompleted` | `ParentOrderService` (`OrderModule`) | Broadcast `order_updated` (`status: 'COMPLETED'`, `type: 'COMPLETION'`) ke room `user:{userId}` |
| 7 | `suborder.cancelled` | `PaymentGateway.handleSubOrderCancelled` | `ParentOrderService` (`OrderModule`) | Broadcast `order_updated` (`status: 'CANCELLED'`, `type: 'CANCELLATION'`) ke room `user:{userId}` |

---

## 5. Peta Integrasi Antar-Modul (Mermaid)

```mermaid
flowchart LR
  OrderMod["OrderModule (ParentOrderService / OrderEventHandler)"]
  PayMod["PaymentModule (Service / Reconciliation / Refund / Gateway)"]
  VendorMod["VendorModule (WithdrawalService)"]
  NotifMod["NotificationModule (NotificationListener)"]

  PayMod -- "ORDER_CONTRACT.getOrderById" --> OrderMod
  OrderMod -- "PAYMENT_CONTRACT.getPaymentsRefundSummaryByOrderIds" --> PayMod

  PayMod -- "payment.success" --> OrderMod
  OrderMod -- "suborder.cancelled_refund_required" --> PayMod
  OrderMod -- "suborder.shipped / completed / cancelled" --> PayMod

  VendorMod -- "payout.initiate" --> PayMod
  PayMod -- "payout.queued / completed / failed" --> VendorMod

  PayMod -- "payment.success / failed / expired / refund_processed" --> NotifMod
```

---

## 6. Cron Jobs & Background Schedulers

Saat ini `PaymentModule` memiliki **`0` `@Cron` scheduler**. Seluruh pembaruan status pembayaran dan pembersihan transaksi kedaluwarsa tidak dijalankan oleh cron di `PaymentModule`, melainkan melalui mekanisme berikut:

1. **Webhook Push**: Midtrans mengirim status `expire` / `settlement` / `cancel` secara real-time ke `POST /api/v1/payments/webhook`.
2. **Active Reconciliation (On-Demand Pull)**: Pembeli atau UI memicu `GET /api/v1/payments/:orderId/status`, atau Admin Finance menjalankan `GET /api/v1/admin/payments/:orderId/inquire` dan `POST /api/v1/admin/payments/:orderId/reconcile`.
3. **Order & Vendor Schedulers Terpisah**: Pembatalan otomatis order belum dibayar dan pemantauan withdrawal yang tersangkut dikelola oleh scheduler di modul masing-masing (`OrderModule` dan `VendorModule` `WithdrawalCronService`), bukan di `PaymentModule`.
