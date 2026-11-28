---
title: Kontrak Internal DI & Katalog Domain Events Notification Module
module: notification-module
doc_type: reference
status: stable
owner: "@team-notification"
last_reviewed: 2026-11-27
source_of_truth:
  - src/modules/notification/notification.module.ts
  - src/modules/notification/service/otp.service.ts
  - src/modules/notification/service/notification.listener.ts
  - src/core/infrastructure/redis/redis.module.ts
  - src/modules/auth/auth.service.ts
  - src/modules/auth/service/otp-auth.service.ts
  - src/modules/auth/service/password-auth.service.ts
  - src/modules/auth/service/register.service.ts
  - src/modules/vendor/service/bank-account.service.ts
  - src/modules/vendor/service/withdrawal.service.ts
---

# Kontrak Internal DI & Katalog Domain Events Notification Module

Dokumen ini memetakan seluruh titik integrasi antar-modul (*in-process*) milik **Notification Module**: ekspor Dependency Injection (`OtpService`), katalog lengkap seluruh listener `@OnEvent` (`EventEmitter2`), serta kesenjangan kontrak (*payload mismatch*) dengan modul produsen.

---

## 1. Status Kontrak Internal (`NOTIFICATION_CONTRACT` Belum Ada)

Berbeda dengan modul monolith lain yang mengekspor *port/interface* abstrak (`USER_CONTRACT`, `VENDOR_CONTRACT`, `ORDER_CONTRACT`, `PAYMENT_CONTRACT`, `PRODUCT_CATALOG_CONTRACT`), **Notification Module belum memiliki `NOTIFICATION_CONTRACT` / `INotificationContract`**.

Berdasarkan `src/modules/notification/notification.module.ts:17-34`:

- **Satu-satunya provider yang diekspor**: `exports: [OtpService]` (`notification.module.ts:32`).
- **Circular Dependency dengan `AuthModule`**: `NotificationModule` mengimpor `forwardRef(() => AuthModule)` (agar `NotificationController` dapat memakai `JwtAuthGuard` dan `OtpController` memakai `InternalAuthGuard`), sementara `AuthModule` mengimpor `NotificationModule` (untuk menyuntikkan `OtpService`). Lihat [ADR-0001](../90-decisions/ADR-0001-direct-otp-service-di-and-missing-notification-contract.md).
- **`RedisService` bukan ekspor `NotificationModule`**: Walaupun file sumber `redis.service.ts` masih tinggal di `src/modules/notification/service/redis.service.ts`, singleton `RedisService` disediakan secara global melalui `RedisModule` (`src/core/infrastructure/redis/redis.module.ts`). Modul lain **tidak boleh** mengimpor `NotificationModule` hanya untuk mendapatkan `RedisService`.

### Peta 6 Pemanggil Langsung `OtpService` Lintas Modul

| No | Modul Pemanggil | Service & Lokasi Injeksi | Method `OtpService` & Lokasi Pemanggilan | `OtpPurpose` yang Digunakan |
| :--- | :--- | :--- | :--- | :--- |
| 1 | `AuthModule` | `AuthService` (`src/modules/auth/auth.service.ts:48`) | `verifyOtp` (`:183`, `:515`), `sendOtp` (`:226`, `:474`), `resendOtp` (`:583`) | `LOGIN_2FA`, `PASSWORD_RESET`, `REGISTRATION` |
| 2 | `AuthModule` | `OtpAuthService` (`src/modules/auth/service/otp-auth.service.ts:41`) | `sendOtp` (`:85`), `verifyOtp` (`:123`), `resendOtp` (`:202`) | `LOGIN_2FA`, `CRITICAL_OPERATION` |
| 3 | `AuthModule` | `PasswordAuthService` (`src/modules/auth/service/password-auth.service.ts:62`) | `sendOtp` (`:160`) | `PASSWORD_RESET` |
| 4 | `AuthModule` | `RegisterService` (`src/modules/auth/service/register.service.ts:72`) | `sendOtp` (`:173`), `verifyOtp` (`:247`), `resendOtp` (`:303`) | `REGISTRATION` |
| 5 | `VendorModule` | `BankAccountService` (`src/modules/vendor/service/bank-account.service.ts:22`) | `sendOtp` (`:155`), `verifyOtp` (`:186`) | `WITHDRAWAL` / `CRITICAL_OPERATION` |
| 6 | `VendorModule` | `WithdrawalService` (`src/modules/vendor/service/withdrawal.service.ts:38`) | `sendOtp` (`:84`), `verifyOtp` (`:115`) | `WITHDRAWAL` |

---

## 2. Katalog Lengkap `@OnEvent` Listener (`NotificationListener`)

`NotificationListener` (`src/modules/notification/service/notification.listener.ts`) mendaftarkan **24 method handler** yang mendengarkan **27 nama event `@OnEvent`** (23 binding event aktif + 4 binding event dorman tanpa produsen).

- **Event yang dipancarkan oleh Notification Module**: **0** (*pure sink* — tidak memancarkan event `EventEmitter2` ke modul lain).
- **Scheduled Cron Jobs di Notification Module**: **0** (tidak ada `@Cron` untuk retry delivery, DLQ sweep, maupun data retention).

### Tabel 27 Binding `@OnEvent` (Aktif & Dorman)

| No | Event Name (`@OnEvent`) | Handler & Baris | Status | Produsen Aktual (`file:line`) | `NotificationType` & Channel | Field Diharapkan Listener vs Realitas Produsen |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| 1 | `parent_order.created` | `handleParentOrderCreated` (`:63`) | Aktif | `parent-order.service.ts:781` | `ORDER_CREATED` (`EMAIL`, `IN_APP`) | Selaras (`parentOrderId`, `userId`, `customerEmail`, `subOrders`). |
| 2 | `order.new_seller` | `handleOrderNewSeller` (`:79`) | Aktif *(Bug P0)* | `parent-order.service.ts:811` | `ORDER_NEW_SELLER` (`EMAIL`, `IN_APP`) | **Mismatch P0**: Produsen mengirim `userId: so.shopId` dan `customerEmail` **tanpa `vendorEmail`** → email pesanan seller terkirim ke **pembeli**, dan in-app disimpan dengan `userId = shopId`! |
| 3 | `suborder.shipped` | `handleSubOrderShipped` (`:95`) | Aktif | `parent-order.service.ts:2761` | `ORDER_SHIPPED` (`EMAIL`, `PUSH`, `IN_APP`) | Selaras (`subOrderId`, `userId`, `customerEmail`, `trackingNumber`, `shopName`). |
| 4 | `suborder.completed` | `handleSubOrderCompleted` (`:115`) | Aktif *(Bug P1)* | `parent-order.service.ts:4411` (`emitAsync`) | Buyer: `ORDER_COMPLETED` (`EMAIL`, `PUSH`, `IN_APP`)<br/>Seller: `VENDOR_WALLET_DISBURSEMENT` (`EMAIL`, `IN_APP`) | Buyer selaras. Seller: menyimpan `userId: event.shopId` (in-app tidak terbaca di inbox owner). |
| 5 | `suborder.cancel_requested` | `handleSubOrderCancelRequested` (`:149`) | Aktif *(Bug P0)* | `parent-order.service.ts:2854` | Seller & Buyer: `ORDER_CANCELLED` (`EMAIL`, `IN_APP`) | **Mismatch P0**: Produsen tidak mengirim `vendorEmail` → notifikasi #1 (SLA 24 jam seller) fallback ke `customerEmail` (terkirim ke pembeli) dan `userId: event.shopId`. Key memakai `Date.now()` (tidak idempoten). |
| 6 | `payment.refund_processed` | `handlePaymentRefundProcessed` (`:184`) | Aktif *(Bug P1)* | `payment-refund.service.ts:250` | `PAYMENT_REFUND_SUCCESS` (`EMAIL`, `IN_APP`) | **Mismatch P1**: Produsen tidak mengirim `userId` maupun `customerEmail` → `userId` jatuh ke `'system'` dan email `SKIPPED`. |
| 7 | `suborder.cancelled` | `handleSubOrderCancelled` (`:201`) | Aktif *(Bug P1)* | `parent-order.service.ts:2933,3072` | Buyer & Seller: `ORDER_CANCELLED` (`EMAIL`, `IN_APP`) | Buyer selaras. Produsen tidak mengirim `vendorEmail`, sehingga blok `if (event.vendorEmail)` untuk seller tidak pernah dieksekusi. |
| 8 | `payment.success` | `handlePaymentSuccess` (`:231`) | Aktif *(Bug P0)* | `parent-order.service.ts:4301` **&** `payment-reconciliation.service.ts:281` | `PAYMENT_SUCCESS` (`EMAIL`, `PUSH`, `IN_APP`) | **Mismatch P0**: `parent-order.service.ts` mengirim `totalAmount` (bukan `amount`) → body menjadi **`RpNaN`**. Kedua produsen **tidak mengirim `customerEmail`** → email selalu `SKIPPED`. |
| 9 | `payment.failed` | `handlePaymentFailed` (`:251`) | Aktif *(Bug P1)* | `payment-reconciliation.service.ts:289` | `PAYMENT_FAILED` (`EMAIL`, `IN_APP`) | **Mismatch P1**: Produsen tidak mengirim `customerEmail` → email `SKIPPED`. |
| 10 | `payment.expired` | `handlePaymentExpired` (`:267`) | Aktif *(Bug P1)* | `payment-reconciliation.service.ts:295` | `PAYMENT_EXPIRED` (`EMAIL`, `IN_APP`) | **Mismatch P1**: Produsen tidak mengirim `customerEmail` → email `SKIPPED`. |
| 11 | `user.staff_invited` | `handleStaffInvited` (`:283`) | Aktif | `vendor-staff.service.ts:331,767`, `user-contract.impl.ts:238` | `USER_STAFF_INVITATION` (`EMAIL`) | `vendor-staff.service.ts` lengkap. `user-contract.impl.ts:238` tidak mengirim `shopName` → judul menjadi `"Undangan bergabung ke undefined"`. |
| 12 | `user.registered` | `handleUserRegistered` (`:299`) | Aktif | `register.service.ts:109` | `USER_WELCOME` (`EMAIL`, `IN_APP`) | Selaras (`userId`, `email`, `firstName`). |
| 13 | `user.password_reset` | `handlePasswordReset` (`:315`) | **Dorman** | *Tidak ada produsen* | `USER_PASSWORD_RESET` (`EMAIL`) | Tidak pernah dipicu; reset password sekarang memakai alur OTP (`OtpService`). Key `...:${event.resetToken}` juga menyimpan token sensitif di DB/Redis jika diaktifkan. |
| 14 | `user.password_reset_requested` | `handlePasswordReset` (`:316`) | **Dorman** | *Tidak ada produsen* | `USER_PASSWORD_RESET` (`EMAIL`) | Alias dorman untuk handler yang sama dengan nomor 13. |
| 15 | `auth.otp_requested` | `handleOtpRequested` (`:332`) | **Dorman** | *Tidak ada produsen* | `USER_EMAIL_VERIFICATION` (`EMAIL`) | Legacy event; pengiriman OTP saat ini memakai DI `OtpService.sendOtp()` secara langsung. |
| 16 | `security.alert` | `handleSecurityAlert` (`:373`) | Aktif | `security-audit.service.ts:93` | `USER_SECURITY_ALERT` (`EMAIL`, `IN_APP`) | Selaras (`email`, `userId`, `reason`, `ipAddress`, `timestamp`). |
| 17 | `vendor.created` | `handleVendorCreated` (`:389`) | Aktif | `vendor.service.ts:171` | `VENDOR_REGISTERED` (`EMAIL`, `IN_APP`) | Selaras (`shopId`, `userId`, `userEmail`, `shopName`). |
| 18 | `vendor.verification_requested` | `handleVerificationRequested` (`:405`) | Aktif | `vendor.service.ts:181,690` | `VENDOR_VERIFICATION_SUBMITTED` (`EMAIL`, `IN_APP`) | Selaras (`shopId`, `userId`, `userEmail`, `shopName`). |
| 19 | `vendor.verified` | `handleVendorVerified` (`:421`) | Aktif | `vendor.service.ts:624` | `VENDOR_VERIFICATION_APPROVED` (`EMAIL`, `IN_APP`, `PUSH`) | Selaras (`shopId`, `userId`, `userEmail`, `shopName`). |
| 20 | `vendor.approved` | `handleVendorApproved` (`:441`) | Aktif | `vendor.service.ts:560` | `VENDOR_VERIFICATION_APPROVED` (`EMAIL`, `IN_APP`) | Selaras (`shopId`, `userId`, `userEmail`, `shopName`). |
| 21 | `vendor.verification_rejected` | `handleVerificationRejected` (`:457`) | Aktif | `vendor.service.ts:638` | `VENDOR_VERIFICATION_REJECTED` (`EMAIL`, `IN_APP`) | Selaras (`shopId`, `userId`, `userEmail`, `shopName`, `reason`). |
| 22 | `vendor.suspended` | `handleVendorSuspended` (`:473`) | Aktif | `vendor.service.ts:572` | `VENDOR_SUSPENDED` (`EMAIL`, `IN_APP`) | Selaras (`shopId`, `userId`, `userEmail`, `shopName`, `reason`). |
| 23 | `vendor.withdrawal_requested` | `handleWithdrawalRequested` (`:489`) | Aktif *(Bug P1)* | `withdrawal.service.ts:294` | `VENDOR_WALLET_DISBURSEMENT` (`EMAIL`, `IN_APP`) | **Mismatch P1**: Produsen tidak mengirim `userEmail` → email `SKIPPED` (hanya In-App berhasil). |
| 24 | `withdrawal.completed` | `handleWithdrawalSuccess` (`:506`) | Aktif *(Race P1)* | `withdrawal.service.ts:655` | `VENDOR_WITHDRAWAL_SUCCESS` (`EMAIL`, `IN_APP`, `PUSH`) | Dipancarkan berbarengan dengan `vendor.withdrawal_success` (`:656`) menggunakan `idempotencyKey` identik; cek Redis non-atomik berisiko memicu race `P2002`. |
| 25 | `vendor.withdrawal_success` | `handleWithdrawalSuccess` (`:507`) | Aktif *(Race P1)* | `withdrawal.service.ts:656` | `VENDOR_WITHDRAWAL_SUCCESS` (`EMAIL`, `IN_APP`, `PUSH`) | Duplikat event dari `withdrawal.completed` di transaksi yang sama. |
| 26 | `withdrawal.rejected` | `handleWithdrawalFailed` (`:528`) | **Dorman** | *Tidak ada produsen* | `VENDOR_WITHDRAWAL_FAILED` (`EMAIL`, `IN_APP`) | Produsen hanya memancarkan `vendor.withdrawal_failed`. |
| 27 | `vendor.withdrawal_failed` | `handleWithdrawalFailed` (`:529`) | Aktif | `withdrawal.service.ts:724,785` | `VENDOR_WITHDRAWAL_FAILED` (`EMAIL`, `IN_APP`) | Selaras (`withdrawalId`, `userId`, `userEmail`, `reason`). |

> [!WARNING] Implementation Note
> Tidak satu pun dari 24 handler di `NotificationListener` yang dibungkus `try/catch`. Karena `EventEmitter2` memanggil fungsi async tanpa menangkap *rejected promise* pada `.emit()`, kegagalan Prisma (misalnya `P2002` saat *dual emit* `withdrawal.completed` + `vendor.withdrawal_success`) atau gangguan Redis dapat memicu *unhandled promise rejection* di Node.js.

---

## 3. Referensi Silang Kontrak Event Modul Lain

Untuk menelusuri sisi produsen event dan kontrak internal masing-masing domain, rujuk dokumen berikut:

- [User Module — Internal Contract & Domain Events](../../user-module/30-api-reference/internal-contract-and-events.md)
- [Vendor Module — Internal Contract & Domain Events](../../vendor-module/30-api-reference/internal-contract-and-events.md)
- [Order Module — Internal Contract & Domain Events](../../order-module/30-api-reference/internal-contract-and-events.md)
- [Payment Module — Internal Contract & Domain Events](../../payment-module/30-api-reference/internal-contract-and-events.md)
- [Review Module — Internal Contract & Domain Events](../../review-module/30-api-reference/internal-contract-and-events.md)
- [Blog Module — Error Codes & Domain Events](../../blog-module/30-api-reference/error-codes-and-events.md)
- [Product Catalog Module — Internal Contract & Domain Events](../../product-catalog-module/30-api-reference/internal-contract-and-events.md)

---

## Dokumen Terkait

- [Katalog Notifikasi Lintas Modul](../20-business-flows/cross-module-notification-catalog.md)
- [Audit Orphan Events & Payload Gaps](../99-history/2026-cross-module-orphan-events-and-payload-gaps.md)
- [ADR-0001 Direct OtpService DI & Missing Notification Contract](../90-decisions/ADR-0001-direct-otp-service-di-and-missing-notification-contract.md)
- [ADR-0002 EventEmitter2 Single Listener Replacing Kafka](../90-decisions/ADR-0002-eventemitter2-single-listener-replacing-kafka-consumers.md)
