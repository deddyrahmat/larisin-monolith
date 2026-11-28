---
title: Kontrak Internal, Domain Events & Cron Jobs Vendor Module
module: vendor-module
doc_type: api-reference
status: active
owner: Core Platform / Vendor & Seller Operations Engineering
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/vendor/vendor.module.ts
  - src/modules/vendor/contract/vendor.contract.ts
  - src/modules/vendor/contract/vendor-contract.impl.ts
  - src/core/audit/shop-audit.publisher.ts
  - src/modules/vendor/service/vendor-event.handler.ts
  - src/modules/vendor/service/shop-activity-audit.listener.ts
  - src/modules/vendor/service/withdrawal-cron.service.ts
  - src/modules/vendor/service/vendor-maintenance.scheduler.ts
  - src/modules/vendor/service/vendor.service.ts
  - src/modules/vendor/service/vendor-staff.service.ts
  - src/modules/vendor/service/withdrawal.service.ts
  - src/modules/vendor/service/product-stock.service.ts
---

# Kontrak Internal, Domain Events & Cron Jobs Vendor Module

Dalam arsitektur Modular Monolith Larisin, komunikasi lintas modul **tidak menggunakan HTTP loopback, gRPC, maupun Kafka broker eksternal**. Seluruh integrasi dilakukan secara *in-process* melalui dua mekanisme resmi:

1. **In-Process Dependency Injection Contracts** (`@Inject(VENDOR_CONTRACT)`) untuk kueri sinkron lintas batas database (`larisin_vendors`).
2. **In-Process Event Bus (`@nestjs/event-emitter` / `EventEmitter2`)** untuk orkestrasi asinkron (settlement dompet, pencairan Midtrans IRIS, notifikasi email, audit trail, dan pengecekan stok).

---

## 1. Export Resmi `VendorModule` (`vendor.module.ts`)

`VendorModule` mengekspor tepat **3 provider** untuk dikonsumsi modul lain:

```ts
exports: [VENDOR_CONTRACT, ShopAuditPublisher, VendorStaffService]
```

| Export Token / Class | Implementasi | Tujuan Penggunaan Lintas Modul |
| :--- | :--- | :--- |
| `VENDOR_CONTRACT` (`'VENDOR_CONTRACT'`) | `VendorContractImpl` (`IVendorContract`) | Kontrak baca data toko & dompet secara aman oleh `OrderModule`, `ProductCatalogModule`, dan `ChatModule`. |
| `ShopAuditPublisher` | `src/core/audit/shop-audit.publisher.ts` | Memancarkan event audit `vendor.activity.logged` secara non-blocking dari `VendorModule` maupun `ProductCatalogModule` (`ProductCatalogService`). |
| `VendorStaffService` | `src/modules/vendor/service/vendor-staff.service.ts` | Diekspor untuk potensi integrasi internal konteks staf/peran toko. |

---

## 2. Kontrak `IVendorContract` (`VENDOR_CONTRACT`)

### Definisi Interface (`src/modules/vendor/contract/vendor.contract.ts`)

```ts
export const VENDOR_CONTRACT = 'VENDOR_CONTRACT';

export interface ShopWalletSummary {
  id: string;
  balance: number;
  frozenBalance: number;
  totalEarnings: number;
  totalWithdrawn: number;
  withdrawableBalance: number;
}

export interface IVendorContract {
  getShopById(shopId: string): Promise<any | null>;
  getShopDetails(shopId: string): Promise<any | null>;
  getShopsDetailsBatch(shopIds: string[]): Promise<Map<string, any>>;
  searchShops(
    search?: string,
    limit?: number,
  ): Promise<
    Array<{
      id: string;
      name: string;
      slug: string;
      logoUrl?: string | null;
      status: string;
      verificationStatus: string;
    }>
  >;
  countShops(): Promise<number>;
}
```

### Detail 5 Method & Pemanggil Aktif di Codebase

| Method | Implementasi (`VendorContractImpl`) | Modul & Service Pemanggil |
| :--- | :--- | :--- |
| `getShopById(shopId)` | Query `prisma.shop.findUnique({ where: { id: shopId }, include: { wallet: true } })`, mengonversi field `wallet` Decimal ke `number`. Return `null` jika tidak ditemukan. | **ProductCatalogModule**: `ProductCatalogService` (validasi kepemilikan/keberadaan toko). **[ChatModule](../../chat-module/30-api-reference/internal-contract-and-events.md)**: pemanggil aktif adalah `RoomService` & `MessageService` (resolusi owner toko & metadata ruang chat; sementara `ChatService` adalah *legacy/dead code* yang memiliki bug `getShopById(userId)`). **OrderModule**: `ParentOrderService` (resolusi filter toko). |
| `getShopDetails(shopId)` | Delegate langsung ke `this.getShopById(shopId)`. | **OrderModule**: `ParentOrderService` (checkout, origin alamat, notifikasi suborder), `ShippingController` (origin kota pengiriman). |
| `getShopsDetailsBatch(shopIds)` | Query batch `findMany({ where: { id: { in: shopIds } }, include: { wallet: true } })` lalu mengembalikan `Map<string, any>` untuk menghindari N+1 query. | **OrderModule**: `ParentOrderService` (enrichment daftar order/suborder & laporan admin). |
| `searchShops(search?, limit = 100)` | Pencarian case-insensitive pada `Shop.name`, diurutkan `name ASC`, proyeksi ringan `{ id, name, slug, logoUrl, status, verificationStatus }`. | **OrderModule**: `ParentOrderService` (pencarian order berdasarkan nama toko di dashboard). |
| `countShops()` | Menghitung total toko aktif (`status IN ['ACTIVE_BASIC', 'ACTIVE_VERIFIED']`). | **OrderModule**: `ParentOrderService` (metrik ringkasan dashboard Admin). |

> [!WARNING] Implementation Note
> **Perbedaan Rumus `withdrawableBalance`**:
> - Pada `WalletService.getWalletSummary()` (`GET /api/v1/wallets/:shopId/summary`), rumus yang digunakan adalah `Math.max(0, balance - 600000)` (dikurangi Mandatory Buffer Balance Rp 600.000; karena dana yang sudah diajukan withdrawal sudah didebit dari `balance` dan dipindah ke `frozenBalance`).
> - Sebaliknya, pada `VendorContractImpl.getShopById()` dan `getShopsDetailsBatch()` (baris 24–27 & 54–57), rumus yang tertulis adalah `Math.max(0, Number(shop.wallet.balance) - Number(shop.wallet.frozenBalance))` **tanpa** mengurangi buffer Rp 600.000 dan secara tidak langsung mengurangkan `frozenBalance` dua kali (karena `balance` sudah didebit saat dana dibekukan). Modul konsumen sebaiknya tidak memakai `wallet.withdrawableBalance` dari `IVendorContract` untuk validasi pencairan.

---

## 3. Kontrak Eksternal yang Dikonsumsi `VendorModule`

| Token Kontrak | Modul Penyedia | Method yang Dipanggil oleh `VendorModule` |
| :--- | :--- | :--- |
| `USER_CONTRACT` (`IUserContract`) | `UserModule` | `isPlatformAdminOrStaff`, `getUserById`, `getUserByEmail`, `checkEmailExists`, `hasTenantRole`, `assignTenantRole`, `assignUserRoleToTenant`, `revokeTenantRole`, `createStaffUser`, `getTenantCustomRoles`, `createTenantCustomRole`, `updateTenantCustomRole`, `deleteTenantCustomRole`. |
| `PLATFORM_SETTINGS_CONTRACT` (`IPlatformSettingsContract`) | `OrderModule` (`forwardRef`) | `getEffectiveShopLimits(shopOverride?)` — mengambil batas kuota `maxStaff`, `maxCustomRoles`, `inviteExpiryHours`, dan `retentionDays` (digunakan oleh `VendorStaffService` dan `VendorMaintenanceScheduler`). |

---

## 4. Arsitektur Event Bus Vendor Module

```mermaid
flowchart LR
    OrderMod["OrderModule (ParentOrderService / OrderEventHandler)"]
    PayMod["PaymentModule (PaymentService / IRIS)"]
    NotifMod["NotificationModule (NotificationListener)"]
    ProdMod["ProductCatalogModule (ProductCatalogService)"]
    VendorMod["VendorModule"]

    OrderMod -- "order.paid / suborder.completed" --> VendorMod
    VendorMod -- "stock.check-active-orders (emitAsync)" --> OrderMod
    VendorMod -- "payout.initiate" --> PayMod
    PayMod -- "payout.queued / payout.completed / payout.failed" --> VendorMod
    VendorMod -- "vendor.* / withdrawal.completed / user.staff_invited" --> NotifMod
    ProdMod -- "vendor.activity.logged (ShopAuditPublisher)" --> VendorMod
```

---

## 5. Katalog 16 Event yang Dipancarkan (`Emitted Events`)

| # | Nama Event | Sumber Emitter | Payload Utama | Listener Aktif |
| :--- | :--- | :--- | :--- | :--- |
| 1 | `vendor.created` | `VendorService.registerShop` | `{ shopId, userId, userEmail, userName, shopName, tier: 'BASIC', timestamp }` | `NotificationListener` (`notification.listener.ts:389`) |
| 2 | `vendor.verification_requested` | `VendorService.registerShop`, `VendorService.submitVerification` | `{ shopId, userId, userEmail, userName, shopName, timestamp }` | `NotificationListener` (`notification.listener.ts:405`) |
| 3 | `vendor.approved` | `VendorService.approveShop` (`ACTIVE_VERIFIED`) | `{ shopId, userId, userEmail, userName, shopName, timestamp }` | `NotificationListener` (`notification.listener.ts:441`) |
| 4 | `vendor.suspended` | `VendorService.approveShop` (`SUSPENDED`) | `{ shopId, userId, userEmail, shopName, reason, timestamp }` | `NotificationListener` (`notification.listener.ts:473`) |
| 5 | `vendor.verified` | `VendorService.verifyShop` (`APPROVE`) | `{ shopId, userId, userEmail, userName, shopName, verifiedAt, timestamp }` | `NotificationListener` (`notification.listener.ts:421`) |
| 6 | `vendor.verification_rejected` | `VendorService.verifyShop` (`REJECT`) | `{ shopId, userId, userEmail, userName, shopName, reason, timestamp }` | `NotificationListener` (`notification.listener.ts:457`) |
| 7 | `vendor.withdrawal_requested` | `WithdrawalService.createWithdrawal` (pasca-commit) | `{ withdrawalId, shopId, userId, amount (net), grossAmount, disbursementFee, netAmount, bankCode, bankAccountNumber, bankAccountName, referenceNo, description, timestamp }` *(tanpa `userEmail`)* | `NotificationListener` (`notification.listener.ts:489` — EMAIL `SKIPPED`, hanya `IN_APP` dengan tipe `VENDOR_WALLET_DISBURSEMENT`) |
| 8 | `payout.initiate` | `WithdrawalService.createWithdrawal` (auto-approve `<= 10 jt`), `WithdrawalService.approveWithdrawal` | `{ withdrawalId, shopId, userId, amount (net), grossAmount, disbursementFee, netAmount, bankCode, bankAccountNumber, bankAccountName, referenceNo, description }` | `PaymentService` (`payment.service.ts:449`) |
| 9 | `withdrawal.completed` | `WithdrawalService.handlePayoutCompleted` | `{ key: withdrawalId, value: { withdrawalId, shopId, userId, userEmail, userName, shopName, amount (gross), grossAmount, disbursementFee, netAmount, bankCode, bankAccountNumber, bankAccountName, referenceNumber, status: 'COMPLETED', timestamp } }` | `NotificationListener` (`notification.listener.ts:506`) |
| 10 | `vendor.withdrawal_success` | `WithdrawalService.handlePayoutCompleted` | `{ withdrawalId, shopId, userId, userEmail, userName, shopName, amount (gross), grossAmount, disbursementFee, netAmount, bankCode, bankAccountNumber, bankAccountName, referenceNumber, status: 'COMPLETED', timestamp }` | `NotificationListener` (`notification.listener.ts:507`) |
| 11 | `vendor.withdrawal_failed` | `WithdrawalService.handlePayoutFailed`, `WithdrawalService.rejectWithdrawal` | `{ withdrawalId, shopId, userId, userEmail, userName, shopName, amount (gross), bankCode, bankAccountNumber, bankAccountName, reason, timestamp }` | `NotificationListener` (`notification.listener.ts:529`) |
| 12 | `user.staff_invited` | `VendorStaffService.inviteStaff`, `VendorStaffService.resendStaffInvitation` | `{ userId, email, shopId, shopName, roleName, firstName, inviteUrl, expiresAt, inviterName, inviteId, timestamp }` | `NotificationListener` (`notification.listener.ts:283`) |
| 13 | `vendor.activity.logged` | `ShopAuditPublisher.emit` (dari `VendorService`, `VendorStaffService`, `ProductCatalogService`) | `{ shopId, actor, category, action, targetType?, targetId?, targetLabel?, targetName?, summary?, changes?, diff?, timestamp }` | `ShopActivityAuditListener` (`shop-activity-audit.listener.ts:12`) |
| 14 | `stock.check-active-orders` | `ProductStockService.checkActiveOrders` (`emitAsync`) | `{ productId, vendorId }` → mengharapkan `boolean` dari listener | `OrderEventHandler` (`order-event.handler.ts:65`) — hanya cek status `['PENDING', 'PROCESSING']` (tanpa `PAID`/`PACKED`) & *fail-open* (`return false`) saat DB error di baris 79–82; kontrak sinkron duplikat `ORDER_CONTRACT.checkActiveOrders` memiliki `0 callers` |
| 15 | `product-stock-depleted` | `ProductStockService.publishStockDepletedEvent` | `{ productId, timestamp, reason, version: 'v1' }` | **`[Orphan — Belum Ada Listener]`** (tidak ada listener di codebase) |
| 16 | `admin.withdrawal_sla_reminder` | `WithdrawalCronService.checkSlaWithdrawals` | `{ withdrawalId, shopName, amount, pendingHours }` | **`[Orphan — Belum Ada Listener]`** (tidak ada listener di codebase) |

> [!WARNING] Implementation Note
>
> 1. **Dua Event Orphan**: `admin.withdrawal_sla_reminder` (`[Orphan — Belum Ada Listener]`, dipancarkan oleh `WithdrawalCronService`) dan `product-stock-depleted` (`[Orphan — Belum Ada Listener]`, dipancarkan oleh `ProductStockService`) saat ini **tidak memiliki handler `@OnEvent(...)`** di modul mana pun dalam repositori.
> 2. **Duplikasi & Race Condition Notifikasi Withdrawal (`withdrawal.completed` + `vendor.withdrawal_success`) serta Email `SKIPPED` pada `vendor.withdrawal_requested`**:
>    - `WithdrawalService.createWithdrawal()` tidak menyertakan `userEmail` pada payload `vendor.withdrawal_requested`, sehingga pengiriman **EMAIL diam-diam `SKIPPED`** oleh `NotificationService` (dan `NotificationListener` memetakannya ke tipe `VENDOR_WALLET_DISBURSEMENT`, bukan template `vendor-withdrawal-requested.hbs`).
>    - `WithdrawalService.handlePayoutCompleted()` memancarkan `withdrawal.completed` sekaligus `vendor.withdrawal_success` secara berurutan ke method `NotificationListener` yang sama (baris 506–507). Karena deduplikasi Redis di `NotificationService` memakai pola non-atomik `redis.get` + `redis.set` (*TOCTOU race*), kedua event dapat lolos bersamaan dan memicu **Prisma `P2002` unhandled rejection** pada kolom unik `idempotencyKey`. Lihat detail teknis di [Event Ingestion & Idempotent Dispatch](../../notification-module/20-business-flows/event-ingestion-and-idempotent-dispatch.md) dan [Kontrak DI Internal & Event Notification Module](../../notification-module/30-api-reference/internal-di-and-events.md).
> 3. **Ketidakcocokan Payload Audit (`diff` vs `changes`)**: `ShopAuditPublisher.emit()` menerima `diff` dan `changes`, namun `ShopActivityAuditListener` hanya menyimpan `payload.changes` ke kolom `ShopActivityLog.changes` (bukan `payload.diff`).
> 4. **Perilaku *Fail-Open* & Duplikasi Kontrak `stock.check-active-orders`**: Pada `OrderEventHandler.handleStockCheckActiveOrders()` (`src/modules/order/service/order-event.handler.ts:74–82`), query hanya mengecek `SubOrder.status IN ['PENDING', 'PROCESSING']` (melewatkan `PAID` & `PACKED`) dan menangkap DB error lalu mengembalikan **`false`** (*fail-open* → HTTP `201`), meniadakan fallback `catch { return true }` di `ProductStockService`. Selain itu, `OrderModule` juga menyediakan kontrak sinkron duplikat `ORDER_CONTRACT.checkActiveOrders` yang belum dipanggil oleh modul mana pun (`0 callers`).

---

## 6. Katalog 6 Event yang Didengarkan (`Listened Events`)

| # | Nama Event | Handler di `VendorModule` | Mode | Emitter Asal | Perilaku / Efek Samping |
| :--- | :--- | :--- | :--- | :--- | :--- |
| 1 | `order.paid` | `VendorEventHandler.handleOrderPaid` | `async: true` | `ParentOrderService` | Hanya mencatat log observabilitas; **tidak** mengkredit saldo sebelum pesanan selesai (`COMPLETED`). |
| 2 | `suborder.completed` | `VendorEventHandler.handleSubOrderCompleted` | `async: true` | `ParentOrderService` (`emitAsync`) | Memanggil `WalletService.addFunds(shopId, netAmount, ..., subOrderId)` dengan `SELECT ... FOR UPDATE` dan idempotency guard `referenceId = subOrderId`. |
| 3 | `payout.queued` | `WithdrawalService.handlePayoutQueued` | Sinkron | `PaymentService` | Menyimpan `irisReferenceNo` dari Midtrans IRIS ke kolom `Withdrawal.referenceNumber` untuk status `PROCESSING`. |
| 4 | `payout.completed` | `WithdrawalService.handlePayoutCompleted` | Sinkron | `PaymentService` (webhook IRIS / simulasi) | Mengubah status withdrawal `PROCESSING` → `SUCCESS`, mengurangi `frozenBalance`, menambah `totalWithdrawn`, lalu memancarkan `withdrawal.completed` & `vendor.withdrawal_success`. |
| 5 | `payout.failed` | `WithdrawalService.handlePayoutFailed` | Sinkron | `PaymentService` (webhook IRIS / error API) | Mengubah status withdrawal `PROCESSING` → `REJECTED`, mengembalikan **100% gross amount** dari `frozenBalance` ke `balance`, mencatat `WalletTransaction` `CREDIT` (`payout-failed-{id}`), lalu memancarkan `vendor.withdrawal_failed`. |
| 6 | `vendor.activity.logged` | `ShopActivityAuditListener.handleActivityLogged` | `async: true` | `ShopAuditPublisher` | Menulis snapshot pelaku & aksi ke tabel `shop_activity_logs` secara asinkron tanpa memblokir respons HTTP utama. |

---

## 7. Jadwal Cron Jobs (`@nestjs/schedule`)

| # | Service & Method | Ekspresi Cron | Distributed Lock? | Tugas yang Dijalankan |
| :--- | :--- | :--- | :--- | :--- |
| 1 | `WithdrawalCronService.checkSlaWithdrawals` | `CronExpression.EVERY_HOUR` (`0 * * * *`) | **Tidak ada** | Mencari seluruh withdrawal berstatus `PENDING_REVIEW`. Jika selisih jam `diffHours > 0 && diffHours % 6 === 0` (6, 12, 18, 24 jam, dst.), mencatat log warning dan memancarkan event `admin.withdrawal_sla_reminder` (saat ini orphan). |
| 2 | `VendorMaintenanceScheduler.handleDailyMaintenance` | `'0 30 2 * * *'` (Setiap hari pukul **02:30** waktu server) | **Ya** — Redis `SET lock:vendor:maintenance-scheduler 1 EX 1800 NX` (TTL 30 menit, dilepas di blok `finally`) | (1) Menandai seluruh `ShopStaffInvitation` berstatus `PENDING` yang melewati `expiresAt` menjadi `EXPIRED`. (2) Membaca `retentionDays` dari `PLATFORM_SETTINGS_CONTRACT` (default **180 hari**), lalu menghapus `ShopActivityLog` lama secara bertahap dalam batch **2.000 baris** dengan jeda **100 ms** antar-batch agar tidak membebani I/O PostgreSQL. |

> [!WARNING] Implementation Note
> `WithdrawalCronService.checkSlaWithdrawals` belum menggunakan Redis distributed lock (berbeda dengan `VendorMaintenanceScheduler`). Jika aplikasi dijalankan pada lebih dari satu replika kontainer di produksi, cron SLA akan berjalan serentak di setiap replika dan memancarkan event pengingat ganda.
