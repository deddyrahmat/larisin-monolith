---
title: Alur Bisnis Ingesti Event & Pengiriman Idempoten
module: notification-module
doc_type: explanation
status: stable
owner: "@team-notification"
last_reviewed: 2026-11-27
source_of_truth:
  - src/modules/notification/service/notification.listener.ts
  - src/modules/notification/service/notification.service.ts
  - src/modules/notification/service/channel-dispatcher.service.ts
  - src/modules/notification/service/redis.service.ts
  - src/modules/order/service/parent-order.service.ts
  - src/modules/payment/service/payment-reconciliation.service.ts
  - src/modules/payment/service/payment-refund.service.ts
  - src/modules/vendor/service/withdrawal.service.ts
  - src/prisma/notification/schema.prisma
---

# Alur Bisnis Ingesti Event & Pengiriman Idempoten

Dokumen ini membedah alur utama bagaimana domain event dari modul hulu (*Order*, *Payment*, *User/Auth*, dan *Vendor*) masuk melalui `EventEmitter2`, dipetakan oleh `NotificationListener`, disaring secara idempoten dan berbasis preferensi oleh `NotificationService.createAndDispatch()`, lalu dijadwalkan secara non-blocking oleh `ChannelDispatcherService`.

---

## 1. Konteks, Aktor & Prakondisi

- **Tujuan Bisnis**: Memastikan setiap kejadian bisnis penting (pesanan dibuat, dikirim, selesai, pembayaran berhasil/gagal/refund, registrasi akun, undangan staff, verifikasi toko, dan pencairan saldo) menghasilkan notifikasi yang tepat sasaran tanpa duplikasi, sekaligus tidak memblokir respons HTTP modul pengirim.
- **Aktor / Produsen Event**:
  - **Order Module**: Memancarkan 6 event aktif (`parent_order.created`, `order.new_seller`, `suborder.shipped`, `suborder.completed` via `emitAsync`, `suborder.cancel_requested`, `suborder.cancelled`) + 1 emitter duplikat `payment.success`.
  - **Payment Module**: Memancarkan 4 event aktif (`payment.success`, `payment.failed`, `payment.expired`, `payment.refund_processed`).
  - **User / Auth Module**: Memancarkan 3 event aktif (`user.registered`, `user.staff_invited`, `security.alert`).
  - **Vendor Module**: Memancarkan 9 event aktif (`vendor.created`, `vendor.verification_requested`, `vendor.verified`, `vendor.approved`, `vendor.verification_rejected`, `vendor.suspended`, `vendor.withdrawal_requested`, `withdrawal.completed` + `vendor.withdrawal_success`, `vendor.withdrawal_failed`, plus `user.staff_invited`).
- **Prakondisi**:
  - `EventEmitterModule.forRoot({ wildcard: true })` aktif di `AppModule`.
  - Koneksi Redis DB 0 (`RedisModule`) dan PostgreSQL `larisin_notifications` (`NotificationPrismaService`) dalam keadaan sehat.
  - Payload event semestinya membawa `userId`, alamat email target yang benar (`customerEmail` / `vendorEmail` / `userEmail`), dan field referensi bisnis untuk membentuk `idempotencyKey`.

---

## 2. Diagram Alur (Sequence Diagram)

```mermaid
sequenceDiagram
    autonumber
    participant Prod as Modul Hulu (Order / Payment / User / Vendor)
    participant EE as EventEmitter2 (In-Process)
    participant List as NotificationListener (24 Methods / 27 @OnEvent)
    participant Svc as NotificationService
    participant Redis as RedisService (DB 0)
    participant DB as PostgreSQL (larisin_notifications)
    participant Disp as ChannelDispatcherService

    Prod->>EE: emit(eventName, payload) / emitAsync('suborder.completed')
    EE->>List: Panggil handler @OnEvent(...) (tanpa try/catch)
    List->>List: notify() petakan userId, type, category, key, overrideEmail
    List->>Svc: createAndDispatch(CreateNotificationDto)

    Svc->>Redis: GET notif:idempotency:{idempotencyKey}
    alt Key Sudah Ada di Redis
        Redis-->>Svc: "processing"
        Svc-->>List: Return awal (Duplicate prevented)
    else Belum Ada di Redis
        Svc->>Redis: SETEX notif:idempotency:{key} 86400 "processing"
        Svc->>Svc: filterChannelsByPreference(userId, category, channels)
        alt userId bukan kosong dan bukan "system"
            Svc->>DB: UPSERT user_notification_preferences (where userId)
            Note right of Svc: Cek isMuted (kecuali SECURITY) & filter kategori non-TRANSACTIONAL
        end
        alt activeChannels.length === 0
            Svc-->>List: Return awal (No active channels)
        else Minimal 1 Kanal Aktif
            Svc->>DB: INSERT notifications (idempotencyKey @unique)
            Svc->>Disp: dispatch(notificationId, activeChannels, ...)
            loop Untuk setiap channel di activeChannels
                Disp->>DB: INSERT notification_deliveries (status: QUEUED)
                Disp-->>Disp: setImmediate(() => processDelivery(delivery.id, ...))
            end
            Svc-->>List: Selesai (pengiriman kanal berjalan asinkron)
        end
    end
```

---

## 3. Tahapan Eksekusi & Aturan Bisnis

### 3.1 Pemetaan Event pada `NotificationListener` (24 Methods / 27 `@OnEvent`: 23 Aktif + 4 Dormant)

Seluruh 24 handler method (27 dekorator `@OnEvent`) di `src/modules/notification/service/notification.listener.ts` bermuara pada helper privat `this.notify(...)` yang menerapkan aturan pemetaan berikut:

1. **Resolusi `userId`**: `event.userId || event.shopId || 'system'`. Pada beberapa event sisi penjual (`suborder.completed` seller, `suborder.cancel_requested` seller, `suborder.cancelled` seller), listener secara eksplisit menimpa `{ ...event, userId: event.shopId }`.
2. **Resolusi `priority`**: `NotificationPriority.CRITICAL` jika `category === NotificationCategory.SECURITY`, selain itu `NotificationPriority.TRANSACTIONAL`.
3. **Resolusi `overrideEmail`**:

```ts
// src/modules/notification/service/notification.listener.ts (baris 54-59)
overrideEmail:
  email ||
  event.customerEmail ||
  event.userEmail ||
  event.vendorEmail ||
  event.email,
```

4. **Resolusi `templateData`**: Menggabungkan seluruh `...event`, membentuk `orderNumber` dari `event.orderNumber || event.parentOrderId || event.subOrderId || event.orderId`, serta mengisi `timestamp`.
5. **Status 4 Listener *Dormant***: Dekorator `@OnEvent('user.password_reset')`, `@OnEvent('user.password_reset_requested')`, `@OnEvent('auth.otp_requested')`, dan `@OnEvent('withdrawal.rejected')` terdaftar di kode tetapi tidak pernah dipancarkan oleh modul mana pun (OTP kini dipanggil langsung via `OtpService` DI).

### 3.2 Deduplikasi Redis & Filter Preferensi

- `NotificationService.createAndDispatch()` mengecek `notif:idempotency:{idempotencyKey}` di Redis. Jika ditemukan, proses dihentikan diam-diam (`logger.debug`).
- Jika tidak ditemukan, nilai `'processing'` disimpan dengan TTL `86400 detik` (24 jam).
- Berikutnya `filterChannelsByPreference()` mengecek `user_notification_preferences`:
  - Jika `userId` kosong atau `'system'`, seluruh kanal langsung diloloskan tanpa query DB.
  - Jika `isMuted === true` dan `category !== SECURITY`, seluruh kanal diblokir (bila `mutedUntil` sudah lewat, `isMuted` otomatis di-reset ke `false`).
  - Untuk `TRANSACTIONAL` dan `SECURITY`, kode saat ini langsung `return true` untuk semua kanal (mengabaikan toggle boolean per kanal).

### 3.3 Persistensi & Non-Blocking Dispatch (`setImmediate`)

- Satu baris `Notification` dibuat pada tabel `notifications`.
- `ChannelDispatcherService.dispatch()` membuat baris `NotificationDelivery` (`status: QUEUED`) secara berurutan per kanal, lalu menjadwalkan `processDelivery()` melalui `setImmediate()`.
- Exception di dalam `processDelivery()` ditangkap oleh `handleDeliveryFailure()` atau `.catch(...)` pada callback `setImmediate()`, sehingga tidak melempar kembali ke modul pengirim event.

---

## 4. Matriks Edge Cases, Kegagalan & Rollback

| Skenario / Edge Case | Perilaku Aktual Sistem | Dampak / Rollback |
|---|---|---|
| Event identik dipancarkan ulang dalam 24 jam | Terdeteksi di `redis.get(notif:idempotency:*)` → return awal | Tidak ada baris DB baru maupun pengiriman ulang |
| `prisma.notification.create()` gagal setelah `redis.set()` | Exception naik ke `NotificationListener` (tidak ada `try/catch`!) | **24-Hour Idempotency Poison**: key tetap tersimpan di Redis 24 jam tanpa rollback `redis.del()` |
| Event `suborder.cancel_requested` dipicu dua kali | `idempotencyKey` memakai `:${Date.now()}` | Deduplikasi tidak efektif untuk pengulangan lintas milidetik |
| Semua kanal terblokir karena `isMuted === true` | `activeChannels.length === 0` → return sebelum insert DB | Notifikasi tidak tampil bahkan di inbox `IN_APP`; `notif:idempotency:*` sudah terpasang 24 jam |
| Exception di handler `NotificationListener` (mis. `P2002` atau Redis down) | Handler tidak memiliki `try/catch` | Untuk `emit()`, memicu *unhandled promise rejection*; untuk `emitAsync('suborder.completed')`, ditangkap `try/catch` di `ParentOrderService` |

> [!WARNING] Implementation Note: P0 — Kebocoran Email Penjual ke Pembeli (`order.new_seller` & `suborder.cancel_requested`)
> Pada `src/modules/order/service/parent-order.service.ts` baris 811 (`order.new_seller`) dan baris 2854 (`suborder.cancel_requested`), payload yang dipancarkan **TIDAK menyertakan `vendorEmail`**, tetapi **menyertakan `customerEmail`**.
>
> Ketika `NotificationListener` memanggil `this.notify(..., event.vendorEmail)`, parameter `email` bernilai `undefined`. Baris 55-56 pada `notification.listener.ts` kemudian melakukan fallback `email || event.customerEmail`, sehingga:
> 1. Email **"Ada Pesanan Baru Masuk!"** beserta tombol dashboard penjual `https://vendor.larisin.com/orders/...` terkirim ke **alamat email pembeli**.
> 2. Email **"[Penting - SLA 24 Jam] Permintaan Pembatalan Pesanan"** milik penjual juga terkirim ke **alamat email pembeli** (pembeli mendapat 2 email: email seller + email buyer, sedangkan penjual tidak mendapat email sama sekali).

> [!WARNING] Implementation Note: P1 — Seller In-App Notifications Disimpan ke `userId = shopId`
> Event `order.new_seller`, `suborder.completed` (seller), `suborder.cancel_requested` (seller), dan `suborder.cancelled` (seller) menyimpan baris `notifications` dengan `userId = event.shopId`. Padahal `NotificationController.getNotifications()` memfilter tabel berdasarkan `req.user.userId` dari JWT (ID pengguna pemilik toko, bukan ID toko). Akibatnya notifikasi in-app penjual tersebut **tidak pernah terlihat di Notification Center** milik owner maupun staff toko.

> [!WARNING] Implementation Note: P1 — Payload Mismatch pada `payment.*` & `vendor.withdrawal_requested`
> 1. **`payment.success` / `payment.failed` / `payment.expired` / `payment.refund_processed` & `vendor.withdrawal_requested`**: Tidak satu pun emitter mengirimkan `customerEmail` atau `userEmail`, sehingga seluruh delivery kanal `EMAIL` berakhir dengan `DeliveryStatus.SKIPPED` (`"No recipient email specified in payload or user profile"`).
> 2. **`RpNaN` pada `parent-order.service.ts:4301`**: Emitter kedua `payment.success` di `ParentOrderService` mengirim field `totalAmount`, bukan `amount`. `handlePaymentSuccess()` memformat `Number(event.amount).toLocaleString('id-ID')` yang menghasilkan teks **`RpNaN`** di body notifikasi.
> 3. **`payment.refund_processed` Tersimpan di `userId = 'system'`**: `PaymentRefundService` (`payment-refund.service.ts:250`) tidak menyertakan `userId`, sehingga notifikasi refund jatuh ke `userId = 'system'` dan tidak terlihat oleh pembeli di inbox.

---

## 5. Concurrency & Race Conditions

1. **TOCTOU Race pada Dual-Emit `withdrawal.completed` + `vendor.withdrawal_success`**:
   - Pada `src/modules/vendor/service/withdrawal.service.ts` baris 655–656, sistem memancarkan dua event berturut-turut dalam tick yang sama:
     - `this.eventEmitter.emit('withdrawal.completed', { key: withdrawal.id, value: eventPayload })`
     - `this.eventEmitter.emit('vendor.withdrawal_success', eventPayload)`
   - Keduanya ditangani oleh `handleWithdrawalSuccess()` dengan `idempotencyKey` identik: `VENDOR_WITHDRAWAL_SUCCESS:${data.withdrawalId}`.
   - Karena `NotificationService` memakai `redis.get()` lalu `redis.set()` secara non-atomik, kedua panggilan serentak dapat sama-sama melihat `null` di Redis, melewati cek, lalu salah satunya melempar Prisma **`P2002` (Unique constraint failed on `idempotencyKey`)** sebagai unhandled promise rejection.
2. **Parallel Upsert `user_notification_preferences`**:
   - `filterChannelsByPreference()` sudah memiliki penanganan race `P2002` secara eksplisit (baris 211–217): jika dua event untuk user baru yang sama memicu `upsert` paralel dan terjadi `P2002`, kode melakukan fallback `findUnique({ where: { userId } })`.
3. **Dual-Emit `payment.success` dari Dua Modul**:
   - Baik `PaymentReconciliationService` (`payment-reconciliation.service.ts:281`) maupun `ParentOrderService` (`parent-order.service.ts:4301`) memancarkan `payment.success`. Kunci idempoten berbeda (`PAYMENT_SUCCESS:{paymentId}` vs `PAYMENT_SUCCESS:{parentOrderId}`), sehingga pembeli bisa menerima **dua notifikasi** berbeda (satu normal tanpa email, satu bertuliskan `RpNaN`).

---

## 6. Observability, Audit & Domain Events

- **Log Terstruktur**:
  - `NotificationService`: `logger.debug("Duplicate notification prevented for key: ...")`, `logger.log("No active channels for user ...")`.
  - `ChannelDispatcherService`: `logger.error("Error processing delivery ...")`, `logger.error("Delivery failed for ...")`.
  - `NotificationPrismaService`: Slow-query logging otomatis dari `attachQueryPerformanceLogger`.
- **Audit Database**:
  - Setiap event yang berhasil diproses meninggalkan 1 baris di `notifications` dan `N` baris di `notification_deliveries` dengan `sourceService`, `referenceType`, `referenceId`, dan `idempotencyKey`.
- **Domain Events yang Dipancarkan**: **0** — `NotificationModule` murni konsumen hilir.

---

## 7. Referensi Silang

- Katalog Lengkap 27 `@OnEvent` & 25+ Orphan Events: [Cross-Module Notification Catalog](./cross-module-notification-catalog.md)
- Pengiriman Multi-Kanal & Template Handlebars: [Multi-Channel Delivery & Templates](./multi-channel-delivery-and-templates.md)
- Detail Key Redis `notif:idempotency:*`: [Redis Keys & Pub/Sub](../10-data-model/redis-keys-and-pubsub.md)
- Alur Produsen Order: [Order Multi-Store Split Checkout](../../order-module/20-business-flows/multi-store-split-checkout.md) · [Order Cancellation & Refund](../../order-module/20-business-flows/cancellation-and-closed-loop-refund.md)
- Alur Produsen Vendor: [Vendor Withdrawals & IRIS Payout](../../vendor-module/20-business-flows/withdrawals-and-iris-payout.md)
- Alur Produsen Payment: [Payment Internal Contract & Events](../../payment-module/30-api-reference/internal-contract-and-events.md)
- Audit Historis Payload & Orphan Events: [2026 Cross-Module Orphan Events & Payload Gaps](../99-history/2026-cross-module-orphan-events-and-payload-gaps.md)
