---
title: Mesin Status Pesanan & Alur Pemenuhan (Order State Machine & Fulfillment)
module: order-module
doc_type: explanation
status: stable
owner: "@team-order"
last_reviewed: 2026-11-24
source_of_truth:
  - src/prisma/order/schema.prisma
  - src/modules/order/service/order-event.handler.ts
  - src/modules/order/service/parent-order.service.ts
  - src/modules/order/controller/vendor.order.controller.ts
  - src/modules/order/controller/order.controller.ts
---

# Mesin Status Pesanan & Alur Pemenuhan (Order State Machine & Fulfillment)

Dokumen ini memetakan seluruh **13 status `SubOrderStatus`** dan **6 status `ParentOrderStatus`** di `OrderModule`, alur penerimaan pembayaran (`payment.success` → `markParentOrderAsPaid`), aturan ketat pemenuhan pesanan oleh vendor (`PROCESSING` → `PACKED` → `SHIPPED` wajib resi), konfirmasi penerimaan barang oleh pembeli (`POST /api/v1/orders/suborder/:subOrderId/complete`) yang memicu 6 listener lintas modul via `await emitAsync('suborder.completed')`, serta pemetaan terminologi status antara database, portal B2B Seller Center, dan Storefront B2C.

---

## 1. Konteks, Aktor & Prakondisi

- **Tujuan Bisnis**: Menjamin setiap paket toko (`SubOrder`) melewati tahapan pemenuhan yang terverifikasi, mencegah penjual menyelesaikan pesanan sepihak (*anti-premature settlement*), serta memastikan pelepasan dana escrow ke dompet penjual, penambahan *sold count* produk, dan hak ulasan pembeli hanya aktif setelah pesanan benar-benar `COMPLETED`.
- **Aktor Terlibat**:
  - **PaymentModule (`EventEmitter2`)**: Memancarkan `payment.success` (dengan `orderId`) saat Midtrans mengonfirmasi pembayaran.
  - **Platform Admin (`order:mark_paid`)**: Dapat memicu `POST /api/v1/orders/parent/:parentOrderId/mark-paid` secara manual untuk kebutuhan rekonsiliasi/operasional.
  - **Vendor Owner / Staff (`order:process`, `order:ship`)**: Mengubah status `SubOrder` ke `PROCESSING`, `PACKED`, dan `SHIPPED` melalui `PUT /api/v1/orders/suborder/:id/status`.
  - **Customer (Pembeli) / Admin (`order:manage_all`)**: Menyelesaikan pesanan via `POST /api/v1/orders/suborder/:subOrderId/complete`.
- **Prakondisi**:
  - `ParentOrder` dan `SubOrder` sudah tercipta melalui [Multi-Store Split Checkout](./multi-store-split-checkout.md) dengan status awal `PENDING` dan `paymentStatus: UNPAID`.
  - Penjual memiliki permission tenant `order:process` (untuk `PROCESSING` / `PACKED`) atau `order:ship` (untuk `SHIPPED`).

---

## 2. Diagram Alur (State Diagram & Sequence Diagram)

### 2.1 State Machine 13 Status `SubOrderStatus`

```mermaid
stateDiagram-v2
    [*] --> PENDING: Checkout dibuat (UNPAID)
    PENDING --> PAID: payment.success / markParentOrderAsPaid
    PENDING --> CANCELLED: Pembeli batal (instan)

    PAID --> PROCESSING: Vendor (order:process)
    PAID --> PACKED: Vendor (order:process)
    PAID --> SHIPPED: Vendor (order:ship + trackingNumber)
    PAID --> CANCELLED: Pembeli/Vendor batal + refund

    PROCESSING --> PACKED: Vendor (order:process)
    PROCESSING --> SHIPPED: Vendor (order:ship + trackingNumber)
    PROCESSING --> CANCELLED: Pembeli/Vendor batal + refund

    PACKED --> SHIPPED: Vendor (order:ship + trackingNumber)
    PACKED --> CANCELLED: Vendor approve batal (vendor-cancel) + refund

    SHIPPED --> DELIVERED: Update kurir / sistem
    SHIPPED --> COMPLETED: Pembeli konfirmasi selesai

    DELIVERED --> COMPLETED: Pembeli konfirmasi selesai
    DELIVERED --> RETURN_REQUESTED: Pembeli ajukan komplain/retur

    COMPLETED --> RETURN_REQUESTED: Komplain dalam masa garansi 7 hari

    RETURN_REQUESTED --> RETURN_APPROVED: Seller setuju (RETURN_AND_REFUND)
    RETURN_REQUESTED --> RETURNED: Seller setuju (REFUND_ONLY) / SLA 3x24h expired
    RETURN_REQUESTED --> DISPUTE_IN_MEDIATION: Seller tolak komplain

    RETURN_APPROVED --> RETURN_SHIPPED: Pembeli input resi retur
    RETURN_SHIPPED --> RETURNED: Seller konfirmasi barang diterima

    DISPUTE_IN_MEDIATION --> RETURNED: Admin menangkan BUYER (refund)
    DISPUTE_IN_MEDIATION --> COMPLETED: Admin menangkan SELLER

    COMPLETED --> [*]
    CANCELLED --> [*]
    RETURNED --> [*]
```

### 2.2 State Machine 6 Status `ParentOrderStatus`

```mermaid
stateDiagram-v2
    [*] --> PENDING: createParentOrder()
    PENDING --> PAID: markParentOrderAsPaid()
    PENDING --> CANCELLED: Semua SubOrder CANCELLED
    PAID --> PROCESSING: Status agregasi (tersedia di enum)
    PAID --> COMPLETED: Semua SubOrder COMPLETED / CANCELLED
    PAID --> CANCELLED: Semua SubOrder CANCELLED / RETURNED
    PAID --> RETURNED: Semua SubOrder RETURNED (enum target)
    PROCESSING --> COMPLETED: Semua SubOrder selesai
    COMPLETED --> [*]
    CANCELLED --> [*]
    RETURNED --> [*]
```

### 2.3 Sequence Diagram: Pembayaran hingga Escrow Settlement

```mermaid
sequenceDiagram
    autonumber
    participant Pay as PaymentModule
    participant Evt as EventEmitter2
    participant Handler as OrderEventHandler
    participant Svc as ParentOrderService
    participant DB as OrderPrismaService (PostgreSQL)
    actor Vendor as Vendor (order:process / order:ship)
    actor Buyer as Customer

    Note over Pay,DB: Fase 1 — Konfirmasi Pembayaran
    Pay->>Evt: emit("payment.success", { orderId: parentOrderId, ... })
    Evt-->>Handler: handlePaymentSuccess(payload)
    Handler->>Svc: markParentOrderAsPaid(parentOrderId)
    Svc->>DB: parentOrder.update(PAID) + subOrders.updateMany(notIn CANCELLED/RETURNED -> PAID)
    Svc->>Evt: emit("payment.success", { parentOrderId, userId, totalAmount }) [tanpa orderId]
    loop Untuk tiap SubOrder
        Svc->>Evt: emit("order.paid", { orderId: subOrder.id, amount, shopId })
    end

    Note over Vendor,DB: Fase 2 — Pemenuhan & Input Resi
    Vendor->>Svc: PUT /api/v1/orders/suborder/:id/status { status: "PROCESSING" -> "PACKED" -> "SHIPPED", trackingNumber }
    Svc->>DB: subOrder.update({ status, trackingNumber })
    opt status === "SHIPPED"
        Svc->>Evt: emit("suborder.shipped", { subOrderId, trackingNumber, courierName, ... })
    end

    Note over Buyer,DB: Fase 3 — Konfirmasi Selesai & Settlement Lintas Modul
    Buyer->>Svc: POST /api/v1/orders/suborder/:id/complete
    Svc->>DB: subOrder.update({ status: "COMPLETED" })
    opt Semua SubOrder saudara COMPLETED atau CANCELLED
        Svc->>DB: parentOrder.update({ status: "COMPLETED" })
    end
    Svc->>Svc: netAmount = subtotal + shippingCost - adminFeeAmount
    Svc->>Evt: await emitAsync("suborder.completed", { subOrderId, shopId, netAmount, items[] })
    Note right of Evt: 6 Listener: VendorWallet, Review, ProductCatalog, Notification, Chat (no-op garansi 7h), PaymentGateway WS
```

---

## 3. Tahapan Eksekusi & Aturan Bisnis

### 3.1 Penanganan `payment.success` & Pencegahan Infinite Loop

1. `PaymentModule` memancarkan `payment.success` berisi `{ orderId: parentOrderId, ... }`.
2. `OrderEventHandler.handlePaymentSuccess()` mengecek:
   - Jika `!orderId && parentOrderId`, handler langsung **mengabaikan** event (`return`). Mekanisme ini sengaja dibuat untuk mencegah *infinite loop* karena `ParentOrderService.markParentOrderAsPaid()` memancarkan ulang event `payment.success` **tanpa properti `orderId`** (hanya `{ parentOrderId, userId, totalAmount, timestamp }`) untuk modul lain!
   - Jika `orderId` ditemukan di tabel `parent_orders`, panggil `parentOrderService.markParentOrderAsPaid(orderId)`.
   - Jika tidak ditemukan di `parent_orders`, teruskan ke `orderService.handlePaymentSuccess(payload)` (alur *legacy single-vendor order*).
3. `markParentOrderAsPaid()` meng-update `ParentOrder` ke `status: 'PAID'`, `paymentStatus: 'PAID'`, serta meng-update seluruh `SubOrder` yang statusnya `notIn: ['CANCELLED', 'RETURNED']` ke `PAID`.
4. Memancarkan `order.paid` untuk setiap `SubOrder` (`{ orderId: subOrder.id, amount, shopId }`). Pada `VendorModule`, event ini hanya dicatat log (*escrow hold*), saldo dompet penjual **belum** dikredit.

### 3.2 Aturan Ketat Transisi Status Vendor (`updateSubOrderStatus`)

Endpoint `PUT /api/v1/orders/suborder/:id/status` pada `VendorSubOrderController`:

- **Pemblokiran Eksplisit**: Status `DELIVERED` dan `COMPLETED` **dilarang keras** diubah oleh vendor (`400 Bad Request`: *"Vendor tidak diizinkan mengubah status ke DELIVERED atau COMPLETED"*).
- **Whitelist Status Vendor**: Hanya menerima `PROCESSING`, `PACKED`, atau `SHIPPED`.
- **RBAC Granular & Anti-IDOR Tenant**:
  - Jika `status === 'SHIPPED'`, wajib memiliki permission `order:ship` pada `subOrder.shopId` (atau admin global).
  - Jika `status === 'PROCESSING'` atau `'PACKED'`, wajib memiliki permission `order:process` pada `subOrder.shopId`.
  - Jika klaim `tenant_permissions` tidak ada di JWT, service melakukan fallback verifikasi ke `USER_CONTRACT.validateUserPermissions(user.userId, [requiredPermission], subOrder.shopId)`.
- **Wajib Nomor Resi pada `SHIPPED`**: Jika `status === 'SHIPPED'` dan baik `trackingNumber` di body maupun `subOrder.trackingNumber` di DB kosong, request ditolak (`400 Bad Request`).
- Saat status berhasil diubah ke `SHIPPED`, sistem memancarkan event `suborder.shipped` untuk notifikasi pembeli dan WebSocket `PaymentGateway`.

### 3.3 Penyelesaian Pesanan Idempoten (`markSubOrderAsCompleted`)

Endpoint `POST /api/v1/orders/suborder/:subOrderId/complete`:

1. **Verifikasi Kepemilikan**: Hanya pembeli pemilik (`subOrder.userId === userId || subOrder.parentOrder?.userId === userId`) atau Admin (`roles` mengandung `admin`/`superadmin` atau `global_permissions` mengandung `order:manage_all`).
2. **Idempotency Soft-Return**: Jika `subOrder.status === 'COMPLETED'`, langsung mengembalikan `formatSubOrderResponse(subOrder)` dengan HTTP `200/201` tanpa error dan tanpa memancarkan ulang event `suborder.completed`.
3. **Blokir Status Tidak Valid**: Menolak status `PENDING` atau `CANCELLED` (`400 Bad Request`).
4. **ParentOrder Cascade**: Setelah `SubOrder` di-update ke `COMPLETED`, sistem mengecek apakah masih ada `SubOrder` saudara (*sibling*) dengan status `notIn: ['COMPLETED', 'CANCELLED']`. Jika `0`, `ParentOrder.status` ikut di-update ke `COMPLETED`.
5. **Kalkulasi `netAmount` & Fan-Out 6 Modul**:
   - `netAmount = subtotal + shippingCost - adminFeeAmount` (diskon voucher platform **tidak** memotong `netAmount`).
   - Memanggil `await this.eventEmitter.emitAsync('suborder.completed', payload)` (dengan array `items[]` berisi `productId`, `productName`, `productImageUrl`, `quantity`, `price`).

### 3.4 Pemetaan Status DB vs B2B Seller Center vs B2C Storefront

| Enum `SubOrderStatus` (DB) | Label Operasional B2B (Seller Center) | Label Pengalaman B2C (Storefront) | Fase Keuangan |
|---|---|---|---|
| `PENDING` | Menunggu Pembayaran | Belum Bayar | Belum masuk |
| `PAID` | Pesanan Baru (Perlu Diproses) | Sudah Dibayar / Menunggu Konfirmasi | Escrow Hold |
| `PROCESSING` | Sedang Diproses | Sedang Diproses Penjual | Escrow Hold |
| `PACKED` | Siap Kirim / Dikemas | Sedang Dikemas | Escrow Hold |
| `SHIPPED` | Dalam Pengiriman | Dikirim (Lacak Resi) | Escrow Hold |
| `DELIVERED` | Tiba di Tujuan | Pesanan Tiba | Escrow Hold |
| `COMPLETED` | Selesai (Dana Cair) | Selesai (Bisa Ulas / Garansi 7 Hari) | Settled ke `SellerWallet` |
| `CANCELLED` | Dibatalkan | Dibatalkan | Refunded / Batal |
| `RETURN_REQUESTED` | Komplain Masuk | Komplain Diajukan | Escrow Frozen / Dispute |
| `RETURN_APPROVED` | Retur Disetujui (Menunggu Resi) | Kirim Barang Retur | Escrow Frozen |
| `RETURN_SHIPPED` | Barang Retur Dikirim Pembeli | Retur Dalam Pengiriman | Escrow Frozen |
| `DISPUTE_IN_MEDIATION` | Dalam Mediasi Admin | Dalam Peninjauan Admin | Escrow Frozen |
| `RETURNED` | Dikembalikan / Refund Selesai | Dana Dikembalikan | Refunded |

> [!WARNING] Implementation Note
> Temuan penting pada kode aktual terkait *state machine* dan *fulfillment*:
> 1. **`markParentOrderAsPaid()` Belum Idempoten**: Method ini langsung menjalankan `prisma.parentOrder.update()` dan memancarkan ulang `payment.success` serta `order.paid` tanpa memeriksa apakah `ParentOrder` sudah berstatus `PAID` sebelumnya. Jika `payment.success` terkirim dua kali (mis. webhook retry Midtrans), `SubOrder` yang sudah `PROCESSING`/`PACKED`/`SHIPPED` dapat **tertimpa mundur kembali ke `PAID`** karena filter `updateMany` hanya mengecualikan `['CANCELLED', 'RETURNED']`!
> 2. **Cek Idempotency Non-Atomik di `markSubOrderAsCompleted()`**: Pengecekan `if (subOrder.status === 'COMPLETED') return` dan `prisma.subOrder.update()` tidak dibungkus *conditional update* (`updateMany({ where: { id, status: { not: 'COMPLETED' } } })`) dalam `$transaction`. Dua klik bersamaan pada tombol *"Pesanan Diterima"* dapat sama-sama memancarkan `suborder.completed` (namun kredit dompet penjual tetap aman berkat `referenceId: subOrderId` `@unique` dan `SELECT ... FOR UPDATE` di `VendorModule`).
> 3. **Kolom `processedByUserId` & `shippedByUserId` Belum Diisi**: Schema `SubOrder` memiliki kolom `processedByUserId` dan `shippedByUserId` untuk pelacakan staf pemenuhan, tetapi `updateSubOrderStatus()` saat ini belum menuliskan `user.id` ke kedua kolom tersebut saat update status.
> 4. **Validasi Urutan Transisi Vendor Belum Ketat & Tidak Ada DTO pada `PUT /:id/status`**: `updateSubOrderStatus()` belum memvalidasi status asal (mis. memblokir `CANCELLED` → `PROCESSING` atau `COMPLETED` → `SHIPPED`), dan `VendorSubOrderController.updateSubOrderStatus()` menerima `@Body('status')` langsung tanpa class DTO.
> 5. **Tidak Ada `@Cron` Auto-Complete / Auto-Cancel**: `OrderModule` saat ini memiliki **0 `@Cron` scheduler**. Tidak ada mekanisme otomatis untuk membatalkan pesanan `PENDING` kedaluwarsa maupun menyelesaikan pesanan `SHIPPED`/`DELIVERED` otomatis setelah N hari.

---

## 4. Matriks Edge Cases, Kegagalan & Rollback

| Skenario / Edge Case | Perilaku Sistem | HTTP Status & `error.code` | Dampak / Rollback |
|---|---|---|---|
| Vendor mencoba mengubah status ke `DELIVERED` atau `COMPLETED` | Ditolak langsung di awal `updateSubOrderStatus()` | `400 BAD_REQUEST` | Dana escrow tetap aman, tidak bisa dicairkan sepihak oleh penjual |
| Vendor mengubah status ke `SHIPPED` tanpa `trackingNumber` | Ditolak jika body dan DB sama-sama tidak punya nomor resi | `400 BAD_REQUEST` | Status tidak berubah; event `suborder.shipped` tidak dipancarkan |
| Pembeli lain mencoba memanggil `POST /suborder/:id/complete` | Gagal pengecekan `isOwner && !isAdmin` | `403 FORBIDDEN` | Status tidak berubah |
| Pembeli memanggil `complete` dua kali secara berurutan | Panggilan kedua langsung mengembalikan data `SubOrder` (`status: COMPLETED`) | `200 OK` / `201 Created` | Idempoten; event `suborder.completed` tidak dipancarkan ulang |
| Pembeli memanggil `complete` pada pesanan `PENDING` atau `CANCELLED` | Ditolak dengan `BadRequestException` | `400 BAD_REQUEST` | Status tidak berubah |
| Salah satu listener `suborder.completed` gagal | Error ditangkap di `try/catch` `markSubOrderAsCompleted()`, dicatat via `logger.warn` | `201 Created` | `SubOrder` sudah berstatus `COMPLETED` di DB; rekonsiliasi manual mungkin diperlukan jika `WalletService` gagal |

---

## 5. Concurrency & Race Conditions

1. **Webhook Pembayaran Ganda (`payment.success`)**:
   - Karena `markParentOrderAsPaid()` belum mengecek `status === 'PENDING'`, event duplikat yang datang setelah vendor mulai memproses barang dapat me-reset status `SubOrder` dari `PROCESSING`/`SHIPPED` kembali ke `PAID`. Perbaikan direkomendasikan: tambahkan guard `where: { id: parentOrderId, status: 'PENDING' }` atau `status: { notIn: ['PAID', 'COMPLETED', 'CANCELLED', 'RETURNED'] }`.
2. **Klik Ganda "Pesanan Diterima" (`markSubOrderAsCompleted`)**:
   - Dua request paralel dapat sama-sama membaca `status: 'SHIPPED'` sebelum salah satunya selesai `update()`. Meski `VendorModule.WalletService` sudah memiliki proteksi *pessimistic lock* + `referenceId @unique` terhadap *double-credit*, listener lain seperti `ProductEventListener` (penambahan `soldCount`) berisiko terpicu dua kali jika tidak idempoten.
3. **Race Condition Antara Vendor Input Resi (`SHIPPED`) dan Pembeli Membatalkan (`PACKED`)**:
   - Karena `updateSubOrderStatus()` tidak memeriksa `cancelRequestedAt` secara transaksional, penjual dapat memproses `SHIPPED` dengan nomor resi (yang sekaligus secara efektif menolak permintaan batal `PACKED`).

---

## 6. Observability, Audit & Domain Events

- **Audit Log**: Status pemenuhan tersimpan pada `sub_orders.status`, `sub_orders.trackingNumber`, `sub_orders.updatedAt`, dan `parent_orders.status`.
- **Domain Events (`EventEmitter2`)**:
  - **Diterima**: `payment.success` (dengan `orderId`) oleh `OrderEventHandler`.
  - **Dipancarkan**:
    - `payment.success` (re-emit tanpa `orderId`, hanya `parentOrderId`) → didengar `NotificationListener` & `PaymentGateway` (diabaikan sendiri oleh `OrderEventHandler`).
    - `order.paid` (per `SubOrder`) → didengar `VendorEventHandler` (log escrow hold).
    - `suborder.shipped` → didengar `NotificationListener` & `PaymentGateway` (WebSocket).
    - `suborder.completed` (`await emitAsync`, membawa `netAmount` dan `items[]`) → didengar oleh **6 modul**: `VendorEventHandler` (kredit `SellerWallet`), `ReviewListener` (buka hak ulasan), `ProductEventListener` (tambah `soldCount`), `NotificationListener` (notif selesai), [`ChatListener`](../../chat-module/20-business-flows/room-lifecycle-and-guarantee-window.md) (*intentional no-op*: mencatat log & membiarkan room tetap aktif selama jendela garansi 7 hari tanpa cron auto-close; penutupan instan hanya terjadi pada `suborder.cancelled` & `suborder.returned`), dan `PaymentGateway` (WebSocket real-time).
- **Sinyal Monitoring**:
  - Alert pada error `Failed to process payment.success` (risiko pembeli sudah bayar tapi status tetap `PENDING`).
  - Alert pada warning `Failed to publish Kafka event for suborder completion` (risiko escrow tidak cair ke penjual).

---

## 7. Referensi Silang

- Tahap sebelum pembayaran: [Multi-Store Split Checkout](./multi-store-split-checkout.md)
- Alur pembatalan pesanan: [Cancellation & Closed-Loop Refund](./cancellation-and-closed-loop-refund.md)
- Alur komplain & retur pasca-terima: [Disputes, Returns & Evidence Media](./disputes-returns-and-evidence-media.md)
- Pencairan dana di sisi VendorModule: [Wallet Ledger & Escrow Settlement](../../vendor-module/20-business-flows/wallet-ledger-and-escrow-settlement.md)
- Definisi enum status di database: [ERD & Data Dictionary](../10-data-model/erd-and-data-dictionary.md)
- Kontrak internal & daftar lengkap event: [Internal Contract & Events](../30-api-reference/internal-contract-and-events.md)
