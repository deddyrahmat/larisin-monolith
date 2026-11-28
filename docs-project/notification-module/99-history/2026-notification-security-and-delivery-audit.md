---
title: "Histori Audit 2026-11-27: Audit Keamanan Siber, Delivery Reliability & Tech Debt Notification Module"
module: notification-module
doc_type: history
status: stable
owner: "@team-notification"
last_reviewed: 2026-11-27
source_of_truth:
  - src/modules/notification/notification.module.ts
  - src/modules/notification/controller/notification.controller.ts
  - src/modules/notification/controller/otp.controller.ts
  - src/modules/notification/service/otp.service.ts
  - src/modules/notification/service/notification.service.ts
  - src/modules/notification/service/notification.listener.ts
  - src/modules/notification/service/channel-dispatcher.service.ts
  - src/modules/notification/service/channels/email/email.service.ts
  - src/modules/notification/service/channels/email/email-template.service.ts
  - src/modules/notification/service/channels/push/push.service.ts
  - src/modules/notification/service/channels/in-app/in-app.service.ts
---

# Histori Audit 2026-11-27: Audit Keamanan Siber, Delivery Reliability & Tech Debt Notification Module

> [!NOTE] Status Dokumen: Point-in-Time Audit Report (2026-11-27)
> Laporan ini merekam hasil audit kode menyeluruh (*100% code-verified*) terhadap seluruh 19 file sumber di `src/modules/notification/`, skema `src/prisma/notification/schema.prisma`, 26 file template di `templates/email/`, serta integrasi klien di `b2b-workspace`, `b2c-workspace`, dan `mobile-larisin-code`.

---

## 1. Ringkasan Eksekutif

Audit tanggal **27 November 2026** mengidentifikasi **26 temuan keamanan dan utang teknis (P0–P3)** pada backend `NotificationModule` ditambah **temuan integrasi klien lintas repositori** (termasuk bug `404` pada `markAsRead` di B2B).

| Tingkat Keparahan | Jumlah Item Backend | Kode ID | Status Saat Audit | Target SLA Remediasi |
|---|:---:|---|:---:|---|
| **P0 — Kritis** | 4 | `SEC-01` s.d. `SEC-04` | Open | Hotfix segera (Sprint aktif, < 48 jam) |
| **P1 — Tinggi** | 8 | `SEC-05` s.d. `SEC-12` | Open | Sprint hardening berikutnya (1–2 minggu) |
| **P2 — Menengah** | 8 | `TD-13` s.d. `TD-20` | Open | Sprint stabilisasi (2–4 minggu) |
| **P3 — Rendah** | 6 | `TD-21` s.d. `TD-26` | Open | Backlog kualitas & fitur |
| **Total Backend** | **26** | `SEC-01`..`TD-26` | **Open** | Terlacak di [Security Controls](../40-security/security-controls.md) |

---

## 2. Rincian Temuan Kritis (P0 — 4 Item)

### 2.1 `SEC-01` — Mass Assignment pada `PUT /api/v1/notifications/preferences`

- **Lokasi**: `src/modules/notification/controller/notification.controller.ts:64`, `src/modules/notification/service/notification.service.ts:171-177`.
- **Akar Masalah**: Parameter `@Body() body: any` dilempar mentah ke `prisma.userNotificationPreference.upsert({ update: data, create: { userId, ...data } })`. Global `ValidationPipe({ whitelist: true })` tidak bisa menyaring properti pada tipe `any`.
- **Dampak**: Klien dapat menyuntikkan field internal (`userId`, `id`, `createdAt`) untuk merusak kepemilikan record atau memicu error skema.
- **Remediasi**: Buat `UpdateNotificationPreferencesDto` dengan dekorator `class-validator` eksplisit untuk seluruh 15 boolean preferensi kanal, `isMuted`, `mutedUntil`, dan `notificationEmail`.

### 2.2 `SEC-02` — Kebocoran Plaintext OTP pada Log Aplikasi & Kolom `notifications.body`

- **Lokasi**: `src/modules/notification/service/otp.service.ts:85-93, 111`.
- **Akar Masalah**:
  1. Baris 111 menulis `[DEV/PREVIEW OTP] Sent OTP for ${identifier} (${purpose}): ${otp}` pada **semua environment** tanpa pengecekan `NODE_ENV`.
  2. Baris 93 mengirim `body: context.body` (yang memuat angka 6 digit OTP) ke `NotificationService.createAndDispatch()`, sehingga angka OTP tersimpan **permanen dalam plaintext** di tabel PostgreSQL `notifications.body` — membatalkan manfaat hashing SHA-256 di Redis!
- **Remediasi**: Hapus/gate log OTP hanya untuk lokal dengan redaksi, dan ubah `body` yang tersimpan di DB menjadi string generik tanpa digit OTP (digit OTP hanya hidup di `templateData` in-memory untuk rendering email).

### 2.3 `SEC-03` — Hardcoded Fallback Secrets

- **Lokasi**: `src/modules/auth/internal-auth.guard.ts:20-22`, `src/modules/notification/service/otp.service.ts:67-69, 228-230`, `src/modules/auth/jwt-auth.guard.ts:47-48`.
- **Akar Masalah**: Keberadaan literal fallback (`larisin-internal-secret-2026`, `larisin-security-otp-salt-2026`, `larisin-default-jwt-secret-2026`) memungkinkan aplikasi tetap berjalan dengan secret publik apabila variabel `.env` hilang saat deployment.
- **Remediasi**: Terapkan *fail-fast bootstrap validation* saat `NODE_ENV === 'production'` (wajib ≥ 32 karakter, tanpa default fallback).

### 2.4 `SEC-04` — Wrong-Recipient Data Leak: Email Operasional Seller Terkirim ke Email Pembeli

- **Lokasi**: `src/modules/order/service/parent-order.service.ts:811-830, 2854-2867`, `src/modules/notification/service/notification.listener.ts:54-59`.
- **Akar Masalah**: Event `order.new_seller` dan `suborder.cancel_requested` tidak mengisi field `vendorEmail`, tetapi membawa `customerEmail`. Helper `NotificationListener.notify()` melakukan fallback berantai `event.overrideEmail || event.email || event.vendorEmail || event.customerEmail || event.userEmail`, sehingga email pesanan baru dan SLA pembatalan milik penjual **dikirim ke inbox email pembeli**.
- **Remediasi**: Pisahkan resolusi penerima pembeli vs penjual secara tegas (hapus fallback silang) dan lengkapi `vendorEmail` + `ownerUserId` pada produsen di `ParentOrderService`.

---

## 3. Rincian Temuan Prioritas Tinggi (P1 — 8 Item)

| ID | Ringkasan Temuan | Lokasi Utama | Risiko Operasional / Keamanan |
|---|---|---|---|
| **SEC-05** | Eksposur `devOtp` saat `NODE_ENV !== 'production'` | `otp.service.ts:129` | Staging / misconfigured env mengembalikan OTP asli di respons JSON. |
| **SEC-06** | `/notifications/otp/*` lepas dari tier `auth_sensitive` & `ThrottlerGuard` in-memory | `api-rate-limit.guard.ts:66-78`, `notification.module.ts:18` | Kuota global terlalu longgar (90/60s) dan limit 5/60s tidak sinkron antar replica. |
| **SEC-07** | Mismatch `userId = shopId` untuk notifikasi in-app seller | `notification.listener.ts:30,136,153,218` | Seluruh notifikasi in-app pesanan baru & pencairan dana tidak terlihat oleh owner toko di `VendorHeader`. |
| **SEC-08** | Payload mismatch Payment & Withdrawal (`RpNaN` & email `SKIPPED`) | `parent-order.service.ts:4301`, `payment-reconciliation.service.ts:281-299`, `payment-refund.service.ts:250`, `withdrawal.service.ts:294` | Pembeli tidak menerima email status pembayaran/refund (`SKIPPED`), refund jatuh ke `userId='system'`, dan `totalAmount` merender `RpNaN`. |
| **SEC-09** | Non-atomic Redis idempotency (`GET` lalu `SET`) | `notification.service.ts:45-52`, `withdrawal.service.ts:655-656` | Dual-emit `withdrawal.completed` + `vendor.withdrawal_success` menimbulkan TOCTOU race condition dan error `Prisma P2002`. |
| **SEC-10** | False-positive `SENT` pada `PushService` tanpa `initializeApp()` | `push.service.ts:9-10,30-31` | 0 push terkirim ke FCM tetapi DB mencatat `status = SENT` selama user punya token aktif. |
| **SEC-11** | 0 blok `try/catch` pada 24 handler `@OnEvent` | `notification.listener.ts:63-545` | Kegagalan DB/Redis memicu *unhandled promise rejection* di event loop monolith. |
| **SEC-12** | Tidak ada listener `user.deleted` & cron retensi (UU PDP) | `notification.listener.ts`, `user.service.ts:334` | Data PII notifikasi, preferensi, dan token perangkat user terhapus bertahan tanpa batas waktu. |

---

## 4. Ringkasan Temuan P2 (8 Item) & P3 (6 Item)

- **P2 (Reliability, Validation & Architecture — `TD-13` s.d. `TD-20`)**:
  - `TD-13`: Query `?category=` tidak divalidasi enum → `HTTP 500` Prisma error.
  - `TD-14`: `POST /devices` memakai tipe inline tanpa DTO & membuang `appVersion`.
  - `TD-15`: `MAIL_DRIVER=smtp` tertimpa oleh `RESEND_API_KEY`/`BREVO_API_KEY`/`SENDGRID_API_KEY` di `.env`.
  - `TD-16`: Subject email mengalami HTML-escaping Handlebars (`&` → `&amp;`).
  - `TD-17`: `retryDelivery()` dead code (0 `@Cron` worker; payload email hilang saat retry; off-by-one DLQ di `handleDeliveryFailure()`).
  - `TD-18`: `setImmediate()` in-process kehilangan pengiriman `QUEUED`/`SENDING` saat proses restart.
  - `TD-19`: Redis Pub/Sub `notif:live:{userId}` tanpa subscriber aktif (0 WebSocket/SSE gateway).
  - `TD-20`: Tidak ada `NOTIFICATION_CONTRACT` & siklus `forwardRef(() => AuthModule)`.
- **P3 (Quality, Cleanup & Feature Completeness — `TD-21` s.d. `TD-26`)**:
  - `TD-21`: 0 unit test (`*.spec.ts`).
  - `TD-22`: 4 `@OnEvent` dormant & 2 `ErrorCode` (`NOTIFICATION_NOT_FOUND`, `NOTIFICATION_PREFERENCE_NOT_FOUND`) tidak terpakai.
  - `TD-23`: Kolom `UserNotificationPreference.notificationEmail` disimpan tapi tidak pernah dibaca dispatcher.
  - `TD-24`: `PATCH /read-all` mengabaikan filter `{ category }` dari B2B frontend & parsing `?isRead=` longgar.
  - `TD-25`: `SendOtpDto.channel = 'WHATSAPP'` diabaikan diam-diam dan tetap dikirim ke `EMAIL`.
  - `TD-26`: Tidak ada `DELETE /devices/:token` (logout cleanup) dan tidak ada endpoint Admin RBAC (`notification:*`) untuk inspeksi DLQ/template.

---

## 5. Temuan Tambahan pada Klien Frontend & Mobile (Di Luar 26 Item Backend)

Selain 26 temuan backend di atas, audit lintas repositori menemukan isu penting di klien:

1. **B2B (`b2b-workspace/packages/shared-api/src/notifications.ts:202`) — P1**: `markAsRead()` memanggil `PATCH /api/notifications/${notificationId}/read` (kurang `/v1`) sehingga selalu gagal `404 Not Found`.
2. **B2B (`b2b-workspace/packages/shared-ui/src/components/notification/NotificationCenter.tsx:123`) — P2**: Fallback navigasi `window.location.href = targetPath` tidak memvalidasi skema URL (risiko open redirect/XSS jika `onNavigate` tidak dipasok) dan tab `SECURITY`/`REMINDER` belum tersedia.
3. **B2C (`b2c-workspace/apps/storefront`) — Gap Fitur**: 0 pemanggilan `/api/v1/notifications/*`, tidak ada Notification Bell, dan `usePushNotification.ts` (VAPID) tidak terpakai.
4. **Mobile (`mobile-larisin-code`) — Gap Fitur**: `NotificationsScreen.tsx` masih berupa placeholder `<EmptyState />`, dan `expo-notifications` belum terpasang (baru polling `unread-count` 60 detik untuk badge tab).

---

## 6. Rencana Urutan Eksekusi Remediasi (Roadmap)

```mermaid
flowchart LR
    W1["Gelombang 1 (P0 Hotfix)<br/>SEC-01, SEC-02, SEC-03, SEC-04<br/>+ B2B markAsRead /v1 fix"] --> W2["Gelombang 2 (P1 Hardening)<br/>SEC-05..SEC-12<br/>Atomic Redis, Firebase Init, UU PDP"]
    W2 --> W3["Gelombang 3 (P2 Reliability)<br/>TD-13..TD-20<br/>DTO, BullMQ/Cron, Email Fixes"]
    W3 --> W4["Gelombang 4 (P3 & Client UX)<br/>TD-21..TD-26<br/>Unit Tests, B2C Bell, Mobile Inbox"]
```

---

## 7. Referensi Silang

- Backlog Aktif & Pertahanan 5 Lapis: [40-security/security-controls.md](../40-security/security-controls.md)
- Kepatuhan UU PDP & Runbook Operasional: [40-security/data-privacy-and-operations.md](../40-security/data-privacy-and-operations.md)
- Panduan Integrasi B2B (dengan patch 404 & sanitasi URL): [60-frontend-integration/b2b-notification-center-ui.md](../60-frontend-integration/b2b-notification-center-ui.md)
- Template Unit Test (`node:test`): [50-guides/testing.md](../50-guides/testing.md)
