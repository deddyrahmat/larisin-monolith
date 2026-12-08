---
title: "Internal Contracts, Events & Schedulers — Order Module"
module: order-module
doc_type: api-reference
status: active
owner: backend-order-team
last_reviewed: 2026-12-08
source_of_truth:
  - src/modules/order/order.module.ts
  - src/modules/order/contract/order.contract.ts
  - src/modules/order/contract/order-contract.impl.ts
  - src/modules/order/contract/platform-settings.contract.ts
  - src/modules/order/service/settings.service.ts
  - src/modules/order/service/order-event.handler.ts
  - src/modules/order/service/parent-order.service.ts
  - src/modules/order/service/order.service.ts
  - src/modules/chat/service/room.service.ts
---

# Internal Contracts, Events & Schedulers — Order Module

Dalam arsitektur Modular Monolith Larisin, komunikasi antar-modul **tidak** menggunakan gRPC maupun Apache Kafka, melainkan:

1. **Sinkron (In-Process DI Contract)**: Token kontrak NestJS (`ORDER_CONTRACT`, `PLATFORM_SETTINGS_CONTRACT`, dll.).
2. **Asinkron / Event-Driven (In-Process)**: `EventEmitter2` (`@nestjs/event-emitter`).

Dokumen ini mendokumentasikan seluruh kontrak yang diekspor, kontrak yang dikonsumsi, 13 event yang dipancarkan, 4 event yang didengarkan, serta status scheduler di `OrderModule`.

---

## 1. Kontrak yang Diekspor oleh `OrderModule`

Berdasarkan `src/modules/order/order.module.ts:83`, `OrderModule` mengekspor 3 provider:

```ts
exports: [OrderPrismaService, ORDER_CONTRACT, PLATFORM_SETTINGS_CONTRACT]
```

### 1.1 `ORDER_CONTRACT` (`IOrderContract` → `OrderContractImpl`)

Sumber: `src/modules/order/contract/order.contract.ts` & `src/modules/order/contract/order-contract.impl.ts`.

| Method | Signature | Implementasi Aktual | Pemanggil di Monolith |
| --- | --- | --- | --- |
| `checkActiveOrders` | `(productId: string, vendorId: string) => Promise<{ hasActiveOrders: boolean }>` | Mengecek `subOrderItem.findFirst` pada `shopId = vendorId` dengan `status in ['PENDING', 'PROCESSING']` | **0 pemanggil** (tidak dipakai; `VendorModule` memakai event `stock.check-active-orders`) |
| `getOrderById` | `(orderId: string) => Promise<OrderPaymentSnapshot \| null>` | Membaca `{ totalAmount, userId, status, paymentStatus }` dari `parentOrder.findUnique` | `PaymentService` (`src/modules/payment/service/payment.service.ts`) |
| `verifyCompletedSubOrderItem` | `(userId: string, subOrderId: string, productId: string) => Promise<VerifiedCompletedOrderItem \| null>` | Memastikan `userId` pemilik `SubOrder`, `status === 'COMPLETED'`, dan `productId` cocok dengan item di `subOrder.items` | `ReviewService` (`src/modules/review/service/review.service.ts:226`) |
| `getCompletedSubOrderItemsForUser` | `(userId: string, subOrderId?: string) => Promise<VerifiedCompletedOrderItem[]>` | Mengembalikan hingga 50 `SubOrder` berstatus `COMPLETED` dalam **30 hari terakhir** milik user | `ReviewService` (`src/modules/review/service/review.service.ts:45`) |

> [!WARNING] Implementation Note
> `ORDER_CONTRACT.checkActiveOrders()` saat ini memiliki **0 pemanggil** di seluruh repositori karena `VendorModule` (`ProductStockService.checkActiveOrders`) lebih memilih mekanisme `eventEmitter.emitAsync('stock.check-active-orders', ...)`. Pertimbangkan konsolidasi ke satu mekanisme saja agar tidak ada duplikasi logika query `PENDING`/`PROCESSING`.

### 1.2 `PLATFORM_SETTINGS_CONTRACT` (`IPlatformSettingsContract` → `SettingsService`)

Sumber: `src/modules/order/contract/platform-settings.contract.ts` & `src/modules/order/service/settings.service.ts`.

| Method | Signature | Implementasi Aktual | Pemanggil di Monolith |
| --- | --- | --- | --- |
| `getSettings` | `() => Promise<PlatformSettingsDto>` | Membaca dari Redis `platform:settings:global` (TTL 300s), fallback DB `platform_settings` (`id = 'global'`), auto-seed jika kosong | Dipanggil internal oleh `getEffectiveShopLimits()` dan `SettingsController` |
| `getEffectiveShopLimits` | `(shopOverride?: { maxStaffQuota?: number \| null; maxCustomRolesQuota?: number \| null }) => Promise<EffectiveShopLimits>` | Menggabungkan override per-toko (jika `> 0`) dengan batas global (`maxStaffPerShop=20`, `maxCustomRolesPerShop=10`, `staffInviteExpiryHours=72`, `shopAuditRetentionDays=180`) | `VendorStaffService` (`vendor-staff.service.ts:95,1153`) & `VendorMaintenanceScheduler` (`vendor-maintenance.scheduler.ts:58`) |

### 1.3 Ekspor Langsung `OrderPrismaService` (Boundary Anti-Pattern)

> [!WARNING] Implementation Note
> `OrderModule` mengekspor `OrderPrismaService` secara langsung (`order.module.ts:83`), dan **[ChatModule](../../chat-module/30-api-reference/internal-contract-and-events.md)** (`src/modules/chat/service/room.service.ts:14,26,50,222,273`) menyuntikkannya untuk melakukan query langsung `this.orderPrisma.subOrder.findUnique(...)` di **3 *call sites***: (1) cek eligibilitas chat transaksi & masa garansi 7 hari (`L50`), (2) hidrasi `orderInfo` pada `enrichRoomDetail()` (`L222`), dan (3) loop **N+1** hidrasi `orderInfo` pada `findRoomsByUserId()` (`L273`). Hal ini melanggar batas isolasi database antar-modul (Modular Monolith boundary). Refactor yang disarankan: tambahkan method `getSubOrderChatEligibility(subOrderId)` & batch summary pada `ORDER_CONTRACT` lalu hapus `OrderPrismaService` dari daftar `exports` (lihat [ADR-0006 Chat Module](../../chat-module/90-decisions/ADR-0006-order-prisma-direct-injection-tech-debt.md)).

---

## 2. Kontrak Eksternal yang Dikonsumsi oleh `OrderModule`

| Token Kontrak | Modul Penyedia | Dipakai di Service / Controller | Method yang Dipanggil |
| --- | --- | --- | --- |
| `USER_CONTRACT` | `UserModule` | `ParentOrderService`, `OrderService` | `getUserById`, `getUserDefaultAddress`, `validateUserPermissions`, `countUsers` |
| `VENDOR_CONTRACT` | `VendorModule` (`forwardRef`) | `ParentOrderService`, `ShippingController` | `getShopDetails`, `getShopsDetailsBatch`, `getShopById`, `countShops` |
| `PRODUCT_CONTRACT` | `ProductCatalogModule` (`forwardRef`) | `ParentOrderService`, `CartService`, `OrderService` | `checkStockAvailability` (**hanya** `CartService` & legacy `OrderService`, bukan `ParentOrderService`); `getProductsBatch` (`CartService` & `ParentOrderService`); `getProductById` (legacy `OrderService`); `countProductsByVendor`, `getVendorCategories`, `getProductIdsByVendorAndCategory` (`ParentOrderService`) |
| `PAYMENT_CONTRACT` | `PaymentModule` (`@Optional()`, `forwardRef`) | `ParentOrderService` | `getPaymentsRefundSummaryByOrderIds` |

---

## 3. Katalog 13 Event yang Dipancarkan (`EventEmitter2`)

Berikut seluruh **13 nama event unik** yang dipancarkan oleh `OrderModule` (terverifikasi dari seluruh `eventEmitter.emit` / `emitAsync` di `src/modules/order/`):

| No | Nama Event | Mode | Pemicu (File & Baris) | Payload Utama | Listener Terverifikasi di Codebase | Status |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `parent_order.created` | `emit` | `parent-order.service.ts:781` (`createParentOrder`) | `parentOrderId`, `userId`, `customerName`, `customerEmail`, `totalAmount`, `subtotal`, `totalShippingCost`, `discountAmount`, `subOrders[]`, `timestamp` | `NotificationListener` (email/notif buyer), `ProductEventListener` (potong stok produk) | Aktif |
| 2 | `order.new_seller` | `emit` | `parent-order.service.ts:811` (`createParentOrder`, per `SubOrder`) | `subOrderId`, `parentOrderId`, `shopId`, `shopName`, `userId` (`shopId`), `customerName`, `items[]`, `subtotal`, `shippingCost`, `courierName`, `timestamp` *(tanpa `vendorEmail`)* | `NotificationListener` (notif pesanan baru ke penjual — **P0 caveat**: tanpa `vendorEmail` fallback ke email pembeli & `shopId` disimpan sebagai `userId`) | Aktif |
| 3 | `payment.success` | `emit` | `parent-order.service.ts:4301` (`markParentOrderAsPaid`) | `parentOrderId`, `userId`, `totalAmount`, `timestamp` (**tanpa `orderId` & tanpa `amount`**) | `NotificationListener` (**caveat**: membaca `amount` bukan `totalAmount` → `RpNaN`, tanpa `customerEmail` → EMAIL `SKIPPED`), `PaymentGateway` (WS push), `OrderEventHandler` (self-ignore karena `!orderId && parentOrderId`) | Aktif |
| 4 | `order.paid` | `emit` | `parent-order.service.ts:4310` (`markParentOrderAsPaid`, per `SubOrder`) | `orderId` (`subOrder.id`), `amount`, `shopId` | `VendorEventHandler` (`{ async: true }` — catat saldo escrow/masuk) | Aktif |
| 5 | `suborder.shipped` | `emit` | `parent-order.service.ts:2761` (`updateSubOrderStatus` saat `SHIPPED`) | `subOrderId`, `parentOrderId`, `shopId`, `shopName`, `userId`, `trackingNumber`, `courierName`, `estimatedDelivery`, `timestamp` | `NotificationListener`, `PaymentGateway` (WS realtime update) | Aktif |
| 6 | `suborder.cancel_requested` | `emit` | `parent-order.service.ts:2854` (`cancelSubOrder` saat `PACKED`) | `subOrderId`, `parentOrderId`, `shopId`, `userId`, `reason`, `reasonCode`, `note`, `totalAmount`, `buyerPaidAmount`, `timestamp` *(tanpa `vendorEmail`)* | `NotificationListener` (notif permintaan batal ke penjual — **P0 caveat**: tanpa `vendorEmail` fallback ke `customerEmail` pembeli & `shopId` disimpan sebagai `userId`) | Aktif |
| 7 | `suborder.cancelled` | `emit` | `parent-order.service.ts:2933, 3072` (`cancelSubOrder`, `vendorCancelSubOrder`) | `subOrderId`, `parentOrderId`, `shopId`, `userId`, `reason`, `reasonCode`, `note`, `totalAmount`, `buyerPaidAmount`, `items[]`, `timestamp` | [`ChatListener`](../../chat-module/30-api-reference/internal-contract-and-events.md) (tutup room instan), `NotificationListener`, `PaymentGateway`, `ProductEventListener` (restorasi stok) | Aktif |
| 8 | `suborder.cancelled_refund_required` | `emit` | `parent-order.service.ts:2954, 3093, 4703, 4817, 4875` (cancel lunas & semua jalur refund dispute) | `subOrderId`, `parentOrderId`, `amount`, `reason` (+ `shopId`, `userId`, `reasonCode`, `note`, `timestamp` pada jalur cancel) | `PaymentService` (`payment.service.ts:534` — eksekusi closed-loop refund Midtrans; **catatan silent fallback**: bila Direct Refund gagal, `PaymentRefundService` tetap menulis `Refund.status = 'PROCESSED'` + `directRefundSucceeded: false` di `PaymentLog.rawData`, tanpa tabel Buyer Refund Wallet & 0 retry cron — lihat [Closed-Loop Refund](../../payment-module/20-business-flows/closed-loop-refund-and-cost-allocation.md)) | Aktif |
| 9 | `suborder.completed` | **`emitAsync`** | `parent-order.service.ts:4411` (`markSubOrderAsCompleted`) | `subOrderId`, `parentOrderId`, `shopId`, `shopName`, `userId`, `vendorEmail`, `items[]`, `productSubtotal`, `shippingCost`, `adminFeePercent`, `adminFeeAmount`, `netAmount`, `timestamp` | [`ChatListener`](../../chat-module/30-api-reference/internal-contract-and-events.md) (*no-op* jendela garansi 7 hari), `NotificationListener`, `PaymentGateway`, `ProductEventListener`, `ReviewListener`, `VendorEventHandler` (`{ async: true }` — settlement wallet) | Aktif |
| 10 | `suborder.returned` | `emit` | `parent-order.service.ts:4709, 4823, 4881` (`respondSubOrderDispute`, `confirmSubOrderReturnReceived`, `mediateSubOrderDispute`) | `subOrderId`, `parentOrderId`, `shopId`, `refundAmount` | [`ChatListener`](../../chat-module/30-api-reference/internal-contract-and-events.md) (`chat.listener.ts:27` — tutup room transaksi instan) | Aktif |
| 11 | `suborder.dispute_created` | `emit` | `parent-order.service.ts:4579` (`requestSubOrderDispute`) | `subOrderId`, `parentOrderId`, `shopId`, `userId`, `reason`, `refundAmount`, `deadline` | **Tidak ada listener** | **ORPHAN** |
| 12 | `order.created` | `emit` | `order.service.ts:187` (legacy `createOrderFromCart`) | `orderId`, `userId`, `totalAmount`, `items[]`, `createdAt` | **Tidak ada listener** | **ORPHAN (Legacy)** |
| 13 | `order.processing` | `emit` | `order.service.ts:261` (legacy `updatePaymentStatus` saat `PAID`) | `orderId`, `userId`, `status: 'PROCESSING'` | **Tidak ada listener** | **ORPHAN (Legacy)** |

> [!WARNING] Implementation Note
> 1. **3 Orphan Events**: Terdapat **3 orphan event** yang dipancarkan namun tidak memiliki satupun `@OnEvent` subscriber di seluruh monolith: `suborder.dispute_created`, `order.created`, dan `order.processing`. Khusus `suborder.dispute_created`, penjual saat ini tidak mendapat notifikasi push/email otomatis saat pembeli membuka komplain baru sampai `NotificationListener` menambahkan `@OnEvent('suborder.dispute_created')` (lihat [Katalog Notifikasi Lintas Modul](../../notification-module/20-business-flows/cross-module-notification-catalog.md)).
> 2. **Payload Mismatch `Order` → `Notification`**: Event `order.new_seller` dan `suborder.cancel_requested` tidak menyertakan `vendorEmail` (sehingga `NotificationListener` fallback ke `customerEmail` pembeli dan menyimpan `shopId` pada kolom `userId`), sementara re-emit `payment.success` mengirim `totalAmount` alih-alih `amount` sehingga format nominal menjadi `RpNaN`. Lihat rincian kontrak di [Kontrak DI Internal & Event Notification Module](../../notification-module/30-api-reference/internal-di-and-events.md).

---

## 4. Katalog 4 Event yang Didengarkan (`OrderEventHandler`)

Sumber: `src/modules/order/service/order-event.handler.ts`.

| No | Nama Event | Pengirim | Perilaku Handler |
| --- | --- | --- | --- |
| 1 | `payment.success` | `PaymentService` (webhook/konfirmasi bayar) dan re-emit dari `ParentOrderService` | Jika `!orderId && parentOrderId`, event langsung diabaikan (mencegah infinite loop dari re-emit internal). Jika `orderId` ditemukan di `parent_orders`, memanggil `parentOrderService.markParentOrderAsPaid(orderId)`; jika tidak, jatuh ke legacy `orderService.handlePaymentSuccess(payload)`. |
| 2 | `payment.expired` | `PaymentService` (Midtrans webhook `expire` / timeout pembayaran) | Memanggil `parentOrderService.cancelUnpaidParentOrderFromPaymentEvent(orderId, 'EXPIRED')` dengan `SELECT ... FOR UPDATE`: mengubah `ParentOrder` & `SubOrder` yang masih `PENDING` menjadi `CANCELLED` (`paymentStatus = 'EXPIRED'`, `cancelledBy = 'SYSTEM'`), memulihkan kuota pakai & `UserVoucher` via `restoreVoucherOnCancelInTx()`, serta memancarkan `suborder.cancelled` untuk melepaskan reservasi stok produk. |
| 3 | `payment.failed` | `PaymentService` (Midtrans webhook `cancel`/`deny`/`failure`) | Sama seperti `payment.expired`, memanggil `cancelUnpaidParentOrderFromPaymentEvent(orderId, 'FAILED')` untuk membatalkan pesanan unpaid, memulihkan kuota voucher, dan melepaskan stok produk secara idempoten. |
| 4 | `stock.check-active-orders` | `VendorModule` (`ProductStockService.checkActiveOrders` via `emitAsync`) | Menerima `{ productId, vendorId }` dan mengembalikan `Promise<boolean>` (`true` jika ada `subOrderItem` pada `shopId = vendorId` dengan `status in ['PENDING', 'PROCESSING']`, `false` jika aman). **Perhatian implementasi (`order-event.handler.ts:74-82`)**: (a) error DB ditelan di blok `catch` dan mengembalikan **`false` (fail-open)**; (b) hanya memeriksa `PENDING`/`PROCESSING` sehingga pesanan berstatus **`PAID` dan `PACKED` terlewat**. |

```mermaid
flowchart LR
    Pay["PaymentService"] -- "emit('payment.success', { orderId })" --> OEH["OrderEventHandler"]
    Pay -- "emit('payment.expired' / 'payment.failed')" --> OEH
    OEH -- "markParentOrderAsPaid()" --> POS["ParentOrderService"]
    OEH -- "cancelUnpaidParentOrderFromPaymentEvent()" --> POS
    POS -- "emit('payment.success', { parentOrderId })" --> OEH
    POS -- "emit('order.paid')" --> VEH["VendorEventHandler"]
    POS -- "emit('payment.success')" --> NL["NotificationListener & PaymentGateway"]
    POS -- "emit('suborder.cancelled') + restoreVoucherOnCancelInTx" --> Prod["ProductEventListener & VoucherService"]

    PSS["Vendor ProductStockService"] -- "emitAsync('stock.check-active-orders')" --> OEH
    OEH -- "returns boolean" --> PSS
```

---

## 5. Status Scheduler & Background Jobs (`0 @Cron`)

`OrderModule` saat ini memiliki **0 `@Cron`, `@Interval`, maupun `@Timeout` scheduler**.

- **Evaluasi SLA Sengketa 3x24 Jam (`evaluateExpiredDisputes`)**: Dijalankan secara **lazy heartbeat** (fire-and-forget `this.evaluateExpiredDisputes().catch(() => {})`) setiap kali endpoint `GET /api/v1/shops/:shopId/orders` (`getShopOrders`, `parent-order.service.ts:2381`) dipanggil. Method ini mencari semua `SubOrderDispute` dengan `status = 'PENDING_SELLER_REVIEW'` dan `sellerResponseDeadline <= now`, lalu otomatis menyetujuinya via `respondSubOrderDispute()` dengan aktor admin sistem (`ACCEPT_RETURN_GOODS` untuk `RETURN_AND_REFUND`, atau `ACCEPT_REFUND` untuk `REFUND_ONLY`).

> [!WARNING] Implementation Note
> Karena tidak ada `@Cron` scheduler terdedikasi:
> 1. **SLA Sengketa 3x24 jam tidak otomatis dieksekusi** jika tidak ada vendor mana pun yang membuka halaman daftar pesanan (`GET /shops/:shopId/orders`).
> 2. **Belum ada auto-complete pesanan `DELIVERED`** (misal 2x24 jam setelah tiba) maupun **auto-approve pembatalan `PACKED` 24 jam** di dalam `OrderModule`. *(Catatan: auto-cancel pesanan `PENDING` unpaid saat pembayaran gagal/kedaluwarsa kini sudah aktif secara event-driven melalui listener `payment.expired` & `payment.failed` di `OrderEventHandler`.)*
> 3. Saat menambahkan `@Cron` di masa depan, pastikan memakai distributed lock (Redis `SET NX PX`) agar aman untuk deployment multi-replica.
