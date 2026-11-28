---
title: Katalog Induk Notifikasi, Event Listeners & Orphan Domain Events Lintas Modul
module: notification-module
doc_type: explanation
status: stable
owner: "@team-notification"
last_reviewed: 2026-11-27
source_of_truth:
  - src/prisma/notification/schema.prisma
  - src/modules/notification/service/notification.listener.ts
  - src/modules/notification/service/channels/email/email-template.service.ts
  - src/modules/notification/service/otp.service.ts
  - src/modules/auth/service/register.service.ts
  - src/modules/auth/session/security-audit.service.ts
  - src/modules/user/service/user.service.ts
  - src/modules/user/contract/user-contract.impl.ts
  - src/modules/vendor/service/vendor.service.ts
  - src/modules/vendor/service/vendor-staff.service.ts
  - src/modules/vendor/service/withdrawal.service.ts
  - src/modules/vendor/service/withdrawal-cron.service.ts
  - src/modules/vendor/service/product-stock.service.ts
  - src/modules/order/service/parent-order.service.ts
  - src/modules/order/service/order.service.ts
  - src/modules/payment/service/payment-reconciliation.service.ts
  - src/modules/payment/service/payment-refund.service.ts
  - src/modules/payment/service/payment.service.ts
  - src/modules/review/service/review.service.ts
  - src/modules/review/service/review.scheduler.ts
  - src/modules/blog/service/blog.service.ts
  - src/modules/product-catalog/service/product-catalog.service.ts
  - src/modules/product-catalog/service/category.service.ts
---

# Katalog Induk Notifikasi, Event Listeners & Orphan Domain Events Lintas Modul

Dokumen ini adalah referensi induk (*master catalog*) yang memetakan secara menyeluruh:

1. **Tabel 1**: Seluruh **34 nilai `NotificationType`** beserta kategori, file `.hbs` (termasuk 3 template *orphaned*), dan status implementasinya.
2. **Tabel 2**: Seluruh **24 handler method / 27 dekorator `@OnEvent`** pada `NotificationListener` (**23 event aktif + 4 event dormant**) beserta lokasi exact file:baris produsen, kanal pengiriman, bug payload, dan tautan ke modul produsen.
3. **Tabel 3**: Seluruh **25+ Orphan Domain Events** yang dipancarkan oleh 7 modul saudara (`user`, `vendor`, `order`, `payment`, `review`, `blog`, `product-catalog`) namun belum memiliki listener di `NotificationListener`.

---

## 1. Konteks, Aktor & Prakondisi

- **Tujuan Bisnis**: Memberikan satu sumber kebenaran (*Single Source of Truth*) bagi backend developer, QA, dan product manager untuk mengetahui notifikasi apa saja yang benar-benar aktif terkirim di monolith, mana yang *dormant*, mana yang memiliki bug payload, dan event mana yang masih *orphan*.
- **Cakupan Verifikasi**: Diverifikasi langsung terhadap `src/prisma/notification/schema.prisma`, `src/modules/notification/service/notification.listener.ts`, seluruh 26 file di `templates/email/`, dan hasil pemindaian seluruh `.emit()` / `.emitAsync()` di `src/modules/`.
- **Prakondisi**: Modul notifikasi hanya menangkap event yang didaftarkan melalui `@OnEvent(...)` pada `NotificationListener` atau pemanggilan langsung ke `OtpService`.

---

## 2. Diagram Alur (Peta Arus Event Lintas Modul)

```mermaid
flowchart LR
    subgraph ActiveProducers ["Produsen Event Terhubung"]
        U1["User & Auth Module<br/>(3 Active Events + 4 Orphan)"]
        V1["Vendor Module<br/>(10 Active Events + 3 Orphan)"]
        O1["Order Module<br/>(7 Active Events + 5 Orphan)"]
        P1["Payment Module<br/>(4 Active Events + 5 Orphan)"]
    end

    subgraph UnhookedProducers ["Produsen Belum Terhubung (100% Orphan)"]
        R1["Review Module<br/>(3 Orphan Events)"]
        B1["Blog Module<br/>(5 Orphan Events)"]
        PC1["Product Catalog Module<br/>(6 Orphan Events)"]
    end

    EE["EventEmitter2 Bus<br/>(In-Process, wildcard: true)"]
    NL["NotificationListener<br/>(24 Methods / 27 @OnEvent:<br/>23 Aktif + 4 Dormant)"]
    ORPHAN["Tidak Ada Listener Notifikasi<br/>(Event Berlalu Tanpa Notifikasi)"]

    U1 --> EE
    V1 --> EE
    O1 --> EE
    P1 --> EE
    R1 --> EE
    B1 --> EE
    PC1 --> EE

    EE -->|"23 Event Aktif"| NL
    EE -.->|"25+ Orphan Events"| ORPHAN
```

---

## 3. Tahapan Eksekusi & Katalog Induk (3 Tabel Lengkap)

### 3.1 Tabel 1 — Seluruh 34 `NotificationType` & Pemetaan 26 File `.hbs`

Total file di `templates/email/` adalah **26 file**: **3 file struktural** (`base.hbs`, `partials/header.hbs`, `partials/footer.hbs`), **20 file terpetakan ke enum**, dan **3 file orphaned** (`otp.hbs`, `vendor-order-cancel-requested.hbs`, `vendor-withdrawal-requested.hbs`).

| # | `NotificationType` | Kategori | File Template `.hbs` | Status Implementasi Aktual |
|---|---|---|---|---|
| 1 | `USER_WELCOME` | `TRANSACTIONAL` | `user-welcome.hbs` | **Aktif** (`user.registered`) |
| 2 | `USER_PASSWORD_RESET` | `SECURITY` | `user-password-reset.hbs` | **Dormant** (listener tidak pernah di-emit; reset password memakai OTP `OtpService`) |
| 3 | `USER_EMAIL_VERIFICATION` | `SECURITY` | `user-email-verification.hbs` | **Aktif via `OtpService`** (listener `auth.otp_requested` dormant) |
| 4 | `USER_SECURITY_ALERT` | `SECURITY` | *(Tidak ada `.hbs` → Tier-3 Inline HTML)* | **Aktif** (`security.alert`, jarang terpicu otomatis — lihat audit User Module) |
| 5 | `USER_STAFF_INVITATION` | `TRANSACTIONAL` | `user-staff-invitation.hbs` | **Aktif** (`user.staff_invited`) |
| 6 | `ORDER_CREATED` | `TRANSACTIONAL` | `order-created.hbs` | **Aktif** (`parent_order.created`) |
| 7 | `ORDER_CONFIRMED` | `TRANSACTIONAL` | *(Tidak ada `.hbs`)* | **Tidak Digunakan** (belum ada listener/emitter) |
| 8 | `ORDER_SHIPPED` | `TRANSACTIONAL` | `order-shipped.hbs` | **Aktif** (`suborder.shipped`) |
| 9 | `ORDER_ARRIVED` | `TRANSACTIONAL` | *(Tidak ada `.hbs`)* | **Tidak Digunakan** (belum ada listener/emitter) |
| 10 | `ORDER_COMPLETED` | `TRANSACTIONAL` | `order-completed.hbs` | **Aktif** (`suborder.completed` → pembeli) |
| 11 | `ORDER_CANCELLED` | `TRANSACTIONAL` | `order-cancelled.hbs` | **Aktif** (`suborder.cancelled` & `suborder.cancel_requested` — bug P0 email penjual!) |
| 12 | `ORDER_NEW_SELLER` | `TRANSACTIONAL` | `order-new-seller.hbs` | **Aktif dengan Bug P0** (`order.new_seller` — email terkirim ke pembeli & in-app ke `shopId`) |
| 13 | `PAYMENT_CREATED` | `TRANSACTIONAL` | *(Tidak ada `.hbs`)* | **Tidak Digunakan** (belum ada listener) |
| 14 | `PAYMENT_SUCCESS` | `TRANSACTIONAL` | `payment-success.hbs` | **Aktif dengan Bug P1** (email selalu `SKIPPED`; dual-emit `parent-order.service.ts:4301` → `RpNaN`) |
| 15 | `PAYMENT_FAILED` | `TRANSACTIONAL` | `payment-failed.hbs` | **Aktif dengan Bug P1** (email selalu `SKIPPED` karena tidak ada `customerEmail`) |
| 16 | `PAYMENT_EXPIRED` | `TRANSACTIONAL` | `payment-expired.hbs` | **Aktif dengan Bug P1** (email selalu `SKIPPED` karena tidak ada `customerEmail`) |
| 17 | `PAYMENT_REFUND_INITIATED` | `TRANSACTIONAL` | *(Tidak ada `.hbs`)* | **Tidak Digunakan** (belum ada listener) |
| 18 | `PAYMENT_REFUND_SUCCESS` | `TRANSACTIONAL` | *(Tidak ada `.hbs` → Tier-3 Inline HTML)* | **Aktif dengan Bug P1** (`payment.refund_processed` → `userId='system'` & email `SKIPPED`) |
| 19 | `REVIEW_REMINDER_D3` | `REMINDER` | *(Tidak ada `.hbs`)* | **Tidak Digunakan** (`review.reminder` masih orphan) |
| 20 | `REVIEW_REMINDER_D14` | `REMINDER` | *(Tidak ada `.hbs`)* | **Tidak Digunakan** (`review.reminder` masih orphan) |
| 21 | `REVIEW_REMINDER_D25` | `REMINDER` | *(Tidak ada `.hbs`)* | **Tidak Digunakan** (`review.reminder` masih orphan) |
| 22 | `REVIEW_RECEIVED` | `TRANSACTIONAL` | *(Tidak ada `.hbs`)* | **Tidak Digunakan** (`review.created` masih orphan) |
| 23 | `REVIEW_REPLY_RECEIVED` | `TRANSACTIONAL` | *(Tidak ada `.hbs`)* | **Tidak Digunakan** (belum ada emitter maupun listener) |
| 24 | `VENDOR_REGISTERED` | `TRANSACTIONAL` | `vendor-registered.hbs` | **Aktif** (`vendor.created`) |
| 25 | `VENDOR_VERIFICATION_SUBMITTED` | `TRANSACTIONAL` | `vendor-verification-submitted.hbs` | **Aktif** (`vendor.verification_requested`) |
| 26 | `VENDOR_VERIFICATION_APPROVED` | `TRANSACTIONAL` | `vendor-verification-approved.hbs` | **Aktif** (`vendor.verified` & `vendor.approved`) |
| 27 | `VENDOR_VERIFICATION_REJECTED` | `TRANSACTIONAL` | `vendor-verification-rejected.hbs` | **Aktif** (`vendor.verification_rejected`) |
| 28 | `VENDOR_SUSPENDED` | `SECURITY` | `vendor-suspended.hbs` | **Aktif** (`vendor.suspended`) |
| 29 | `VENDOR_WALLET_DISBURSEMENT` | `TRANSACTIONAL` | `vendor-wallet-disbursement.hbs` | **Aktif** (`suborder.completed` seller & `vendor.withdrawal_requested` — bug email `SKIPPED`) |
| 30 | `VENDOR_WITHDRAWAL_SUCCESS` | `TRANSACTIONAL` | `vendor-withdrawal-success.hbs` | **Aktif dengan Race P1** (dual-emit `withdrawal.completed` + `vendor.withdrawal_success`) |
| 31 | `VENDOR_WITHDRAWAL_FAILED` | `TRANSACTIONAL` | `vendor-withdrawal-failed.hbs` | **Aktif** (`vendor.withdrawal_failed`; `withdrawal.rejected` dormant) |
| 32 | `VENDOR_ACCOUNT_VERIFIED` | `TRANSACTIONAL` | *(Tidak ada `.hbs`)* | **Tidak Digunakan** (belum ada listener; subject default ada di `EmailTemplateService`) |
| 33 | `SYSTEM_MAINTENANCE` | `SYSTEM` | *(Tidak ada `.hbs`)* | **Tidak Digunakan** (tidak ada endpoint admin broadcast) |
| 34 | `SYSTEM_ANNOUNCEMENT` | `SYSTEM` | *(Tidak ada `.hbs`)* | **Tidak Digunakan** (tidak ada endpoint admin broadcast) |

**Tiga File `.hbs` Orphaned (Ada di Disk, Tidak Pernah Terpanggil oleh `EmailTemplateService`):**

| File `.hbs` Orphaned | Alasan Tidak Pernah Terpanggil |
|---|---|
| `templates/email/otp.hbs` | Tidak ada nilai enum `OTP`; `OtpService` mengirim `USER_EMAIL_VERIFICATION` yang memuat `user-email-verification.hbs`. |
| `templates/email/vendor-order-cancel-requested.hbs` | Tidak ada nilai enum `VENDOR_ORDER_CANCEL_REQUESTED`; `handleSubOrderCancelRequested()` mengirim `ORDER_CANCELLED` yang memuat `order-cancelled.hbs`. |
| `templates/email/vendor-withdrawal-requested.hbs` | Tidak ada nilai enum `VENDOR_WITHDRAWAL_REQUESTED`; `handleWithdrawalRequested()` mengirim `VENDOR_WALLET_DISBURSEMENT` yang memuat `vendor-wallet-disbursement.hbs`. |

### 3.2 Tabel 2 — Seluruh 27 Dekorator `@OnEvent` (24 Handler Methods: 23 Aktif + 4 Dormant)

| # | Event Name (`@OnEvent`) | Handler Method | Status | Produsen (`file:line`) | Kanal | Catatan Bug Payload & Modul Produsen |
|---|---|---|---|---|---|---|
| 1 | `parent_order.created` | `handleParentOrderCreated` | **Aktif** | `src/modules/order/service/parent-order.service.ts:781` | `EMAIL`, `IN_APP` | Normal · [Order Events](../../order-module/30-api-reference/internal-contract-and-events.md) |
| 2 | `order.new_seller` | `handleOrderNewSeller` | **Aktif** | `src/modules/order/service/parent-order.service.ts:811` | `EMAIL`, `IN_APP` | **P0**: tanpa `vendorEmail` → fallback ke `customerEmail`! **P1**: `userId=shopId` · [Order](../../order-module/30-api-reference/internal-contract-and-events.md) |
| 3 | `suborder.shipped` | `handleSubOrderShipped` | **Aktif** | `src/modules/order/service/parent-order.service.ts:2761` | `EMAIL`, `PUSH`, `IN_APP` | Push fake-success (FCM uninit) · [Order](../../order-module/30-api-reference/internal-contract-and-events.md) |
| 4 | `suborder.completed` | `handleSubOrderCompleted` | **Aktif** | `src/modules/order/service/parent-order.service.ts:4411` (`emitAsync`) | Buyer: `EMAIL`, `PUSH`, `IN_APP` · Seller: `EMAIL`, `IN_APP` | **P1**: in-app seller memakai `userId=shopId`; Push fake-success · [Order](../../order-module/30-api-reference/internal-contract-and-events.md) |
| 5 | `suborder.cancel_requested` | `handleSubOrderCancelRequested` | **Aktif** | `src/modules/order/service/parent-order.service.ts:2854` | Seller & Buyer: `EMAIL`, `IN_APP` | **P0**: tanpa `vendorEmail` → email SLA penjual bocor ke `customerEmail`! **P1**: `userId=shopId`, `Date.now()` di key · [Order](../../order-module/30-api-reference/internal-contract-and-events.md) |
| 6 | `payment.refund_processed` | `handlePaymentRefundProcessed` | **Aktif** | `src/modules/payment/service/payment-refund.service.ts:250` | `EMAIL`, `IN_APP` | **P1**: tanpa `userId` (`'system'`) & tanpa `customerEmail` (email `SKIPPED`); tanpa `.hbs` · [Payment](../../payment-module/30-api-reference/internal-contract-and-events.md) |
| 7 | `suborder.cancelled` | `handleSubOrderCancelled` | **Aktif** | `src/modules/order/service/parent-order.service.ts:2933, 3072` | Buyer & Seller (jika `vendorEmail` ada): `EMAIL`, `IN_APP` | **P1**: in-app seller memakai `userId=shopId` · [Order](../../order-module/30-api-reference/internal-contract-and-events.md) |
| 8 | `payment.success` | `handlePaymentSuccess` | **Aktif** | `payment-reconciliation.service.ts:281` & `parent-order.service.ts:4301` | `EMAIL`, `PUSH`, `IN_APP` | **P1**: tanpa `customerEmail` (email `SKIPPED`); dual-emit `parent-order.service.ts:4301` kirim `totalAmount` → `RpNaN` · [Payment](../../payment-module/30-api-reference/internal-contract-and-events.md) |
| 9 | `payment.failed` | `handlePaymentFailed` | **Aktif** | `src/modules/payment/service/payment-reconciliation.service.ts:289` | `EMAIL`, `IN_APP` | **P1**: tanpa `customerEmail` → email `SKIPPED` · [Payment](../../payment-module/30-api-reference/internal-contract-and-events.md) |
| 10 | `payment.expired` | `handlePaymentExpired` | **Aktif** | `src/modules/payment/service/payment-reconciliation.service.ts:295` | `EMAIL`, `IN_APP` | **P1**: tanpa `customerEmail` → email `SKIPPED` · [Payment](../../payment-module/30-api-reference/internal-contract-and-events.md) |
| 11 | `user.staff_invited` | `handleStaffInvited` | **Aktif** | `user-contract.impl.ts:238`, `vendor-staff.service.ts:331, 767` | `EMAIL` | Normal · [User](../../user-module/30-api-reference/internal-contract-and-events.md) · [Vendor](../../vendor-module/30-api-reference/internal-contract-and-events.md) |
| 12 | `user.registered` | `handleUserRegistered` | **Aktif** | `src/modules/auth/service/register.service.ts:109` | `EMAIL`, `IN_APP` | Normal · [User Events](../../user-module/30-api-reference/internal-contract-and-events.md) |
| 13 | `user.password_reset` | `handlePasswordReset` | **Dormant** | *(Tidak ada emitter)* | `EMAIL` | Warisan link-reset lama; `resetToken` di `idempotencyKey` |
| 14 | `user.password_reset_requested` | `handlePasswordReset` | **Dormant** | *(Tidak ada emitter)* | `EMAIL` | Alias pada method yang sama dengan #13 |
| 15 | `auth.otp_requested` | `handleOtpRequested` | **Dormant** | *(Tidak ada emitter)* | `EMAIL` | Digantikan direct DI `OtpService.sendOtp()` |
| 16 | `security.alert` | `handleSecurityAlert` | **Aktif** | `src/modules/auth/session/security-audit.service.ts:93` | `EMAIL`, `IN_APP` | Tanpa `.hbs` (Tier-3 inline HTML); belum otomatis dipicu dari brute-force lockout · [User](../../user-module/30-api-reference/internal-contract-and-events.md) |
| 17 | `vendor.created` | `handleVendorCreated` | **Aktif** | `src/modules/vendor/service/vendor.service.ts:171` | `EMAIL`, `IN_APP` | Normal · [Vendor Events](../../vendor-module/30-api-reference/internal-contract-and-events.md) |
| 18 | `vendor.verification_requested` | `handleVerificationRequested` | **Aktif** | `src/modules/vendor/service/vendor.service.ts:181, 690` | `EMAIL`, `IN_APP` | Normal · [Vendor Events](../../vendor-module/30-api-reference/internal-contract-and-events.md) |
| 19 | `vendor.verified` | `handleVendorVerified` | **Aktif** | `src/modules/vendor/service/vendor.service.ts:624` | `EMAIL`, `IN_APP`, `PUSH` | Push fake-success · [Vendor Events](../../vendor-module/30-api-reference/internal-contract-and-events.md) |
| 20 | `vendor.approved` | `handleVendorApproved` | **Aktif** | `src/modules/vendor/service/vendor.service.ts:560` | `EMAIL`, `IN_APP` | Normal · [Vendor Events](../../vendor-module/30-api-reference/internal-contract-and-events.md) |
| 21 | `vendor.verification_rejected` | `handleVerificationRejected` | **Aktif** | `src/modules/vendor/service/vendor.service.ts:638` | `EMAIL`, `IN_APP` | Normal · [Vendor Events](../../vendor-module/30-api-reference/internal-contract-and-events.md) |
| 22 | `vendor.suspended` | `handleVendorSuspended` | **Aktif** | `src/modules/vendor/service/vendor.service.ts:572` | `EMAIL`, `IN_APP` | Kategori `SECURITY` (kebal mute) · [Vendor Events](../../vendor-module/30-api-reference/internal-contract-and-events.md) |
| 23 | `vendor.withdrawal_requested` | `handleWithdrawalRequested` | **Aktif** | `src/modules/vendor/service/withdrawal.service.ts:294` | `EMAIL`, `IN_APP` | **P1**: tanpa `userEmail` → email `SKIPPED`; salah tipe enum (`VENDOR_WALLET_DISBURSEMENT`) · [Vendor](../../vendor-module/30-api-reference/internal-contract-and-events.md) |
| 24 | `withdrawal.completed` | `handleWithdrawalSuccess` | **Aktif** | `src/modules/vendor/service/withdrawal.service.ts:655` | `EMAIL`, `IN_APP`, `PUSH` | **P1**: dual-emit serentak dengan #25 → TOCTOU `P2002` · [Vendor](../../vendor-module/30-api-reference/internal-contract-and-events.md) |
| 25 | `vendor.withdrawal_success` | `handleWithdrawalSuccess` | **Aktif** | `src/modules/vendor/service/withdrawal.service.ts:656` | `EMAIL`, `IN_APP`, `PUSH` | **P1**: dual-emit serentak dengan #24 → TOCTOU `P2002` · [Vendor](../../vendor-module/30-api-reference/internal-contract-and-events.md) |
| 26 | `withdrawal.rejected` | `handleWithdrawalFailed` | **Dormant** | *(Tidak ada emitter)* | `EMAIL`, `IN_APP` | Alias legacy pada method yang sama dengan #27 |
| 27 | `vendor.withdrawal_failed` | `handleWithdrawalFailed` | **Aktif** | `src/modules/vendor/service/withdrawal.service.ts:724, 785` | `EMAIL`, `IN_APP` | Normal · [Vendor Events](../../vendor-module/30-api-reference/internal-contract-and-events.md) |

### 3.3 Tabel 3 — Seluruh 26 Orphan Domain Events Lintas 7 Modul Saudara

Event berikut dipancarkan ke `EventEmitter2` oleh modul saudara tetapi **tidak memiliki listener di `NotificationListener`** (sebagian dikonsumsi modul domain lain untuk sinkronisasi internal, sebagian sepenuhnya tanpa notifikasi ke pengguna):

| Modul Produsen | Event Name (Orphan untuk Notifikasi) | Sumber Kode (`file:line`) | Catatan Dampak & Tautan Modul |
|---|---|---|---|
| **User / Auth** (4) | `user.created`, `user.updated`, `user.deleted`, `user.status_updated` | `register.service.ts:110`, `user.service.ts:59, 188, 214, 236, 303, 334` | **KRITIS UU PDP**: `user.deleted` tidak menghapus data notifikasi/preferensi/device token pengguna · [User Events](../../user-module/30-api-reference/internal-contract-and-events.md) |
| **Vendor** (3) | `product-stock-depleted`, `admin.withdrawal_sla_reminder`, `vendor.activity.logged` | `product-stock.service.ts:37`, `withdrawal-cron.service.ts:39`, `shop-audit.publisher.ts:79` | Peringatan stok habis ke penjual & pengingat SLA penarikan ke admin belum terkirim · [Vendor Events](../../vendor-module/30-api-reference/internal-contract-and-events.md) |
| **Order** (6) | `order.created`, `order.processing`, `order.paid`, `suborder.cancelled_refund_required`, `suborder.dispute_created`, `suborder.returned` | `order.service.ts:187, 261`, `parent-order.service.ts:2954, 3093, 4310, 4579, 4703, 4709, 4817, 4823, 4875, 4881` | Komplain (`suborder.dispute_created`) dan retur (`suborder.returned`) belum memberi notifikasi ke penjual/pembeli · [Order Events](../../order-module/30-api-reference/internal-contract-and-events.md) |
| **Payment** (5) | `payment.status_updated`, `payment.events`, `payout.queued`, `payout.completed`, `payout.failed` | `payment-reconciliation.service.ts:265, 302`, `payment.service.ts:465, 480, 488, 499, 522, 579, 593` | Dipakai internal oleh `PaymentGateway`/`OrderModule`/`VendorModule`; tidak ada notifikasi langsung dari event ini · [Payment Events](../../payment-module/30-api-reference/internal-contract-and-events.md) |
| **Review** (3) | `review.reminder`, `review.created`, `review.rating.updated` | `review.scheduler.ts:53`, `review.service.ts:327, 388` | **GAP FITUR**: Pengingat ulasan D+3/D+14/D+25 dan notifikasi ulasan baru belum terkirim padahal enum `REVIEW_*` sudah ada · [Review Events](../../review-module/30-api-reference/internal-contract-and-events.md) |
| **Blog** (5) | `article.viewed`, `article.created`, `article.published`, `article.updated`, `article.deleted` | `blog.service.ts:56, 106, 107, 120, 128` | Tidak ada notifikasi publikasi artikel · [Blog Events](../../blog-module/30-api-reference/error-codes-and-events.md) |
| **Product Catalog** (6) | `product.created`, `product.updated`, `product.deleted`, `category.created`, `category.updated`, `category.deleted` | `product-catalog.service.ts:201, 751, 841`, `category.service.ts:35, 127, 156` | Event katalog internal; tidak terhubung ke notifikasi · [Product Catalog Events](../../product-catalog-module/30-api-reference/internal-contract-and-events.md) |

---

## 4. Matriks Edge Cases, Kegagalan & Rollback

| Skenario / Edge Case | Dampak Aktual | Rekomendasi Perbaikan |
|---|---|---|
| Produsen mengubah nama field payload (mis. `amount` → `totalAmount`) | Tidak terdeteksi saat kompilasi karena parameter handler bertipe `event: any` | Definisikan interface TypeScript bersama di `src/core/events/` untuk seluruh event kontrak |
| Modul saudara memancarkan event baru tanpa menambah `@OnEvent` | Event lenyap diam-diam di memori tanpa log peringatan | Ikuti checklist di [50-guides/adding-a-new-notification-type.md](../50-guides/adding-a-new-notification-type.md) |
| Penambahan fitur masa depan (seperti program Afiliasi 2026) | Belum ada enum `AFFILIATE_*` maupun listener | Tambahkan nilai `NotificationType` baru lewat migrasi Prisma + file `.hbs` + handler `@OnEvent` |

> [!WARNING] Implementation Note: Prioritas Perbaikan Katalog Lintas Modul
> Berdasarkan dampak pengguna dan kepatuhan regulasi, urutan prioritas perbaikan katalog event adalah:
> 1. **P0**: Tambahkan `vendorEmail` dan `vendorOwnerUserId` pada payload `order.new_seller` & `suborder.cancel_requested` (dan hapus fallback `event.customerEmail` untuk notifikasi penjual).
> 2. **P0 (UU PDP)**: Tambahkan `@OnEvent('user.deleted')` untuk menghapus/menganonimkan `notifications`, `user_notification_preferences`, dan `device_tokens`.
> 3. **P1**: Lengkapi `customerEmail`/`userId` pada `payment.*` & `vendor.withdrawal_requested`, samakan `amount` pada `parent-order.service.ts:4301`, dan hentikan dual-emit `withdrawal.completed` + `vendor.withdrawal_success`.
> 4. **P2**: Hubungkan `review.reminder`, `review.created`, `suborder.dispute_created`, `product-stock-depleted`, dan `admin.withdrawal_sla_reminder`, serta bersihkan 4 dormant listener dan 3 orphaned `.hbs`.

---

## 5. Concurrency & Race Conditions

- Karena `EventEmitter2` memanggil listener pada proses Node.js yang sama, dual-emit sinkron (`withdrawal.completed` + `vendor.withdrawal_success` pada dua baris berturut-turut) memicu dua eksekusi `NotificationService.createAndDispatch()` yang saling berlomba membaca Redis `notif:idempotency:*` sebelum salah satunya sempat menulis `'processing'`.
- Untuk `suborder.completed` yang memakai `emitAsync()`, kegagalan di dalam `NotificationListener` (jika terjadi sebelum `setImmediate`) akan menunggu diselesaikan dan ditangkap oleh blok `try/catch` di `ParentOrderService`.

---

## 6. Observability, Audit & Domain Events

- `NotificationListener` tidak mencatat log info untuk setiap event masuk; audit keberhasilan hanya terlihat dari baris yang tercipta di tabel `notifications` (`sourceService`, `type`, `referenceId`) dan `notification_deliveries`.
- Untuk mengaudit event yang gagal mengirim email karena payload tidak lengkap, jalankan query berikut di `larisin_notifications`:

```sql
SELECT n.type, n."sourceService", d.channel, d.status, d."failureReason", COUNT(*)
FROM notification_deliveries d
JOIN notifications n ON n.id = d."notificationId"
WHERE d.status IN ('SKIPPED', 'FAILED')
GROUP BY n.type, n."sourceService", d.channel, d.status, d."failureReason"
ORDER BY COUNT(*) DESC;
```

---

## 7. Referensi Silang

- Alur Detail Ingesti Event & Deduplikasi: [Event Ingestion & Idempotent Dispatch](./event-ingestion-and-idempotent-dispatch.md)
- Kontrak Skema Payload DI & Event: [Internal DI & Events](../30-api-reference/internal-di-and-events.md)
- Cara Menambah Tipe Notifikasi Baru: [Adding a New Notification Type](../50-guides/adding-a-new-notification-type.md)
- Riwayat Audit Payload & Orphan Events: [2026 Cross-Module Orphan Events & Payload Gaps](../99-history/2026-cross-module-orphan-events-and-payload-gaps.md)
- Arsitektur Modul Saudara: [User](../../user-module/README.md) · [Vendor](../../vendor-module/README.md) · [Order](../../order-module/README.md) · [Payment](../../payment-module/README.md) · [Chat](../../chat-module/README.md) *(catatan: topic `EventEmitter2` `chat.unread.${userId}` adalah event internal Chat yang dikonsumsi oleh `SseController` `GET /api/v1/chat/sse/unread`, bukan orphan event)* · [Review](../../review-module/README.md) · [Blog](../../blog-module/README.md) · [Product Catalog](../../product-catalog-module/README.md)
