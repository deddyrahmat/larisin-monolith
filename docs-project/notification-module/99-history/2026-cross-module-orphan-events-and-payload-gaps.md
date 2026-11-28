---
title: "Histori Audit 2026-11-27: Penyelarasan Event Lintas 8 Modul, Orphan Events & Payload Gaps"
module: notification-module
doc_type: history
status: stable
owner: "@team-notification"
last_reviewed: 2026-11-27
source_of_truth:
  - src/modules/notification/service/notification.listener.ts
  - src/modules/notification/service/channels/email/email-template.service.ts
  - src/prisma/notification/schema.prisma
  - src/modules/order/service/parent-order.service.ts
  - src/modules/payment/service/payment-reconciliation.service.ts
  - src/modules/payment/service/payment-refund.service.ts
  - src/modules/vendor/service/withdrawal.service.ts
  - src/modules/vendor/service/withdrawal-cron.service.ts
  - src/modules/vendor/service/product-stock.service.ts
  - src/modules/user/service/user.service.ts
  - src/modules/review/service/review.service.ts
  - src/modules/review/service/review.scheduler.ts
  - src/modules/blog/service/blog.service.ts
  - src/modules/product-catalog/service/product-catalog.service.ts
  - src/modules/product-catalog/service/category.service.ts
---

# Histori Audit 2026-11-27: Penyelarasan Event Lintas 8 Modul, Orphan Events & Payload Gaps

> [!NOTE] Status Dokumen: Point-in-Time Cross-Module Audit (2026-11-27)
> Dokumen ini mencatat hasil pemindaian seluruh pemanggilan `eventEmitter.emit()` / `emitAsync()` pada 7 modul saudara dibandingkan dengan seluruh `@OnEvent()` di `NotificationListener` serta 26 file `.hbs` di `templates/email/`. Untuk tabel referensi hidup yang selalu diperbarui, rujuk [Cross-Module Notification Catalog](../20-business-flows/cross-module-notification-catalog.md).

---

## 1. Metodologi & Statistik Temuan Lintas 8 Modul

Pemindaian dilakukan terhadap 8 modul aktif di `larisin-monolith` (`notification`, `user/auth`, `vendor`, `order`, `payment`, `review`, `blog`, `product-catalog`):

| Metrik Audit | Jumlah Terverifikasi | Catatan |
|---|:---:|---|
| Total Handler Method di `NotificationListener` | **24** | Dalam 1 file `notification.listener.ts` (547 baris) |
| Total Dekorator `@OnEvent` di `NotificationListener` | **27** | **23 aktif** + **4 dormant** |
| Total Nilai Enum `NotificationType` | **34** | 21 terpakai (termasuk 1 dormant), 13 belum dipakai sama sekali |
| Total File Template di `templates/email/` | **26** | 3 struktural + 20 aktif terpetakan + **3 orphaned** |
| Total Orphan Domain Events (Dipancarkan, Tanpa Listener Notifikasi) | **26** | Tersebar di 7 modul saudara (3 modul 100% belum terhubung) |
| Event Aktif dengan Bug Payload Kritis/Tinggi | **9** | Berdampak langsung pada email bocor, `SKIPPED`, `RpNaN`, atau in-app tidak terlihat |

---

## 2. Daftar 4 Dormant `@OnEvent` & 3 Orphaned `.hbs`

### 2.1 Empat Listener Dormant (Terdaftar di `NotificationListener`, 0 Emitter di Seluruh Monolith)

| # | Event Name (`@OnEvent`) | Handler Method | Alasan Menjadi Dormant |
|---|---|---|---|
| 1 | `user.password_reset` | `handlePasswordReset` | Alur reset kata sandi beralih dari *reset link* ke OTP 6 digit via direct DI `OtpService.sendOtp()`. |
| 2 | `user.password_reset_requested` | `handlePasswordReset` | Alias nama event pada method yang sama; tidak pernah di-emit. |
| 3 | `auth.otp_requested` | `handleOtpRequested` | Rancangan awal asinkron yang digantikan pemanggilan sinkron `OtpService` (lihat [User ADR-0005](../../user-module/90-decisions/ADR-0005-otp-delivery-delegated-to-notification.md)). |
| 4 | `withdrawal.rejected` | `handleWithdrawalFailed` | Alias legacy; `WithdrawalService` hanya memancarkan `vendor.withdrawal_failed`. |

### 2.2 Tiga File Template `.hbs` Orphaned (Ada di `templates/email/`, 0 Referensi di Runtime)

| File `.hbs` | Penyebab Tidak Pernah Terpanggil |
|---|---|
| `templates/email/otp.hbs` | `EmailTemplateService` memetakan nama file dari `type.toLowerCase().replace(/_/g, '-')`. `OtpService` memakai `NotificationType.USER_EMAIL_VERIFICATION` → memuat `user-email-verification.hbs`, bukan `otp.hbs`. |
| `templates/email/vendor-order-cancel-requested.hbs` | Tidak ada enum `VENDOR_ORDER_CANCEL_REQUESTED`; `handleSubOrderCancelRequested()` mengirim `ORDER_CANCELLED` → memuat `order-cancelled.hbs`. |
| `templates/email/vendor-withdrawal-requested.hbs` | Tidak ada enum `VENDOR_WITHDRAWAL_REQUESTED`; `handleWithdrawalRequested()` mengirim `VENDOR_WALLET_DISBURSEMENT` → memuat `vendor-wallet-disbursement.hbs`. |

---

## 3. Rincian Bug Payload pada 9 Event Aktif (Root Cause Analysis)

Seluruh bug berikut terjadi karena tidak adanya kontrak TypeScript bersama di `src/core/events/` — produsen mengirim objek bebas dan `NotificationListener` menerimanya sebagai `event: any`:

| # | Event Aktif | Produsen (`file:line`) | Mismatch Aktual | Dampak ke Pengguna |
|---|---|---|---|---|
| 1 | `order.new_seller` | `parent-order.service.ts:811` | Tidak mengirim `vendorEmail`, tetapi mengirim `customerEmail`; `userId` diisi `shopId`. | **P0 (`SEC-04`)**: Email pesanan baru untuk seller terkirim ke pembeli! **P1 (`SEC-07`)**: In-app tidak muncul di dashboard owner toko. |
| 2 | `suborder.cancel_requested` | `parent-order.service.ts:2854` | Tidak mengirim `vendorEmail`, tetapi mengirim `customerEmail`; `userId = shopId`; `Date.now()` pada `idempotencyKey`. | **P0 (`SEC-04`)**: Email SLA pembatalan milik seller bocor ke pembeli! In-app seller tak terlihat; duplikasi tak terdeduplikasi. |
| 3 | `suborder.completed` (sisi Seller) | `parent-order.service.ts:4411` | In-app seller memakai `userId = event.shopId`. | **P1 (`SEC-07`)**: Notifikasi pencairan saldo `VENDOR_WALLET_DISBURSEMENT` hilang dari bel notifikasi seller. |
| 4 | `suborder.cancelled` (sisi Seller) | `parent-order.service.ts:2933, 3072` | In-app seller memakai `userId = event.shopId`. | **P1 (`SEC-07`)**: Notifikasi pembatalan seller tidak terlihat di `VendorHeader`. |
| 5 | `payment.success` | `payment-reconciliation.service.ts:281` & `parent-order.service.ts:4301` | Kedua produsen tidak mengirim `customerEmail`; `ParentOrderService` mengirim field `totalAmount` padahal listener membaca `event.amount`. | **P1 (`SEC-08`)**: Email invoice pembayaran selalu `SKIPPED`, dan jalur dari `ParentOrderService` merender **`RpNaN`** di body in-app! |
| 6 | `payment.failed` | `payment-reconciliation.service.ts:289` | Tidak mengirim `customerEmail`. | **P1 (`SEC-08`)**: Email pemberitahuan pembayaran gagal selalu `SKIPPED`. |
| 7 | `payment.expired` | `payment-reconciliation.service.ts:295` | Tidak mengirim `customerEmail`. | **P1 (`SEC-08`)**: Email kedaluwarsa pembayaran selalu `SKIPPED`. |
| 8 | `payment.refund_processed` | `payment-refund.service.ts:250` | Tidak mengirim `userId` (jatuh ke `'system'`) dan tidak mengirim `customerEmail`; tidak ada template `.hbs`. | **P1 (`SEC-08`)**: Pembeli tidak menerima in-app maupun email konfirmasi refund! |
| 9 | `vendor.withdrawal_requested` & dual-emit `withdrawal.completed` + `vendor.withdrawal_success` | `withdrawal.service.ts:294, 655-656` | `withdrawal_requested` tidak mengirim `userEmail` (email `SKIPPED`) & memakai enum salah; dua event sukses dipancarkan berurutan dalam 1 ms. | **P1 (`SEC-08`, `SEC-09`)**: Email pengajuan penarikan `SKIPPED`; dual-emit memicu race condition TOCTOU (`Prisma P2002`). |

---

## 4. Peta 26 Orphan Domain Events di 7 Modul Saudara

Audit mengklasifikasikan 26 orphan event menjadi tiga kelompok berdasarkan urgensi bisnis dan kepatuhan:

### Kelompok A — Wajib Segera Dihubungkan (Kepatuhan Hukum & Core Marketplace UX)

| Modul | Event Name | Sumber (`file:line`) | Alasan Prioritas |
|---|---|---|---|
| **User** | `user.deleted` | `user.service.ts:334` | **P0 UU PDP (`SEC-12`)**: Wajib menghapus/menganonimkan PII di `notifications`, `device_tokens`, `user_notification_preferences`, dan `notification_dlq`. |
| **Order** | `suborder.dispute_created`, `suborder.returned` | `parent-order.service.ts:4579, 4703, 4709, 4817, 4823, 4875, 4881` | Pembeli dan penjual harus segera tahu saat komplain dibuka atau barang dikembalikan. |
| **Review** | `review.reminder`, `review.created` | `review.scheduler.ts:53`, `review.service.ts:327` | Enum `REVIEW_REMINDER_D3/D14/D25` dan `REVIEW_RECEIVED` sudah ada di Prisma serta subject default sudah siap di `EmailTemplateService`, namun `review.consumer.ts` tertinggal saat migrasi! |
| **Vendor** | `product-stock-depleted`, `admin.withdrawal_sla_reminder` | `product-stock.service.ts:37`, `withdrawal-cron.service.ts:39` | Peringatan stok habis ke penjual dan eskalasi SLA pencairan dana ke admin operasional. |

### Kelompok B — Opsional / Fitur Masa Depan

- **User**: `user.created`, `user.updated`, `user.status_updated` (sebagian sudah tercakup oleh `user.registered` atau berguna untuk notifikasi perubahan status akun).
- **Blog (5 events)**: `article.viewed`, `article.created`, `article.published`, `article.updated`, `article.deleted` (relevan bila fitur newsletter/subscriber blog diluncurkan).
- **Product Catalog (6 events)**: `product.created`, `product.updated`, `product.deleted`, `category.created`, `category.updated`, `category.deleted` (event katalog internal, bukan notifikasi pengguna langsung kecuali fitur wishlist/restock alert).

### Kelompok C — Event Internal Antar-Domain (Tidak Perlu Listener Notifikasi)

- **Payment (5 events)**: `payment.status_updated`, `payment.events`, `payout.queued`, `payout.completed`, `payout.failed` — digunakan untuk komunikasi internal `PaymentGateway` WebSocket, `OrderModule`, dan `VendorModule`.
- **Order (4 events)**: `order.created`, `order.processing`, `order.paid`, `suborder.cancelled_refund_required` — event sinkronisasi internal alur checkout/refund (sudah diwakili oleh `parent_order.created`, `payment.success`, dan `payment.refund_processed`).
- **Vendor (1 event)** & **Review (1 event)**: `vendor.activity.logged` (audit trail) dan `review.rating.updated` (agregasi rating produk).

---

## 5. Rekomendasi Tata Kelola Kontrak Event ke Depan

1. Buat direktori kontrak bersama `src/core/events/` berisi interface TypeScript terverifikasi untuk setiap event yang dikonsumsi `NotificationListener`.
2. Terapkan konvensi wajib: setiap event notifikasi audiens penjual **wajib** menyertakan `vendorOwnerUserId` (bukan hanya `shopId`) dan `vendorEmail` secara terpisah dari `customerEmail`.
3. Ikuti panduan langkah-demi-langkah di [Adding a New Notification Type](../50-guides/adding-a-new-notification-type.md) setiap kali modul saudara menambah event yang membutuhkan notifikasi pengguna.

---

## 6. Referensi Silang

- Katalog Induk Aktif (34 Enum, 27 `@OnEvent`, 26 Orphan): [20-business-flows/cross-module-notification-catalog.md](../20-business-flows/cross-module-notification-catalog.md)
- Kontrak Internal DI & Payload Event: [30-api-reference/internal-di-and-events.md](../30-api-reference/internal-di-and-events.md)
- Keputusan Single `NotificationListener`: [ADR-0002](../90-decisions/ADR-0002-eventemitter2-single-listener-replacing-kafka-consumers.md)
- Laporan Audit Keamanan & Delivery: [2026-notification-security-and-delivery-audit.md](./2026-notification-security-and-delivery-audit.md)
