---
title: Katalog Autentikasi, Guard & Isolasi Kepemilikan Notification Module
module: notification-module
doc_type: reference
status: stable
owner: "@team-notification"
last_reviewed: 2026-11-27
source_of_truth:
  - src/modules/notification/controller/notification.controller.ts
  - src/modules/notification/controller/otp.controller.ts
  - src/modules/notification/service/notification.service.ts
  - src/modules/notification/service/notification.listener.ts
  - src/modules/auth/jwt-auth.guard.ts
  - src/modules/auth/internal-auth.guard.ts
  - src/core/security/api-rate-limit.guard.ts
  - scripts/migrate/02-full-permission-taxonomy.ts
---

# Katalog Autentikasi, Guard & Isolasi Kepemilikan Notification Module

Dokumen ini memetakan secara lengkap mekanisme autentikasi, rantai guard (*guard chain*), status RBAC/permission, serta analisis isolasi data antar-pengguna pada seluruh endpoint **Notification Module**.

---

## 1. Matriks Autentikasi & Guard (10 Endpoint Aktif)

Urutan eksekusi guard NestJS pada setiap permintaan HTTP adalah: **Global `APP_GUARD` (`ApiRateLimitGuard`)** → **Controller-level `@UseGuards(...)`**.

| No | Method & Path | Controller | Guard Rantai Penuh | Mekanisme Kredensial | Sumber Identitas / Otorisasi |
| :--- | :--- | :--- | :--- | :--- | :--- |
| 1 | `GET /api/v1/notifications` | `NotificationController` | `ApiRateLimitGuard` (`public_read`) → `JwtAuthGuard` | JWT HS256 (`Authorization: Bearer` atau cookie portal) | `req.user.userId` (`payload.sub`) |
| 2 | `GET /api/v1/notifications/unread-count` | `NotificationController` | `ApiRateLimitGuard` (`public_read`) → `JwtAuthGuard` | JWT HS256 | `req.user.userId` |
| 3 | `PATCH /api/v1/notifications/:id/read` | `NotificationController` | `ApiRateLimitGuard` (`mutation`) → `JwtAuthGuard` | JWT HS256 | `where: { id, userId: req.user.userId }` |
| 4 | `PATCH /api/v1/notifications/read-all` | `NotificationController` | `ApiRateLimitGuard` (`mutation`) → `JwtAuthGuard` | JWT HS256 | `where: { userId: req.user.userId, isRead: false }` |
| 5 | `GET /api/v1/notifications/preferences` | `NotificationController` | `ApiRateLimitGuard` (`public_read`) → `JwtAuthGuard` | JWT HS256 | `where: { userId: req.user.userId }` |
| 6 | `PUT /api/v1/notifications/preferences` | `NotificationController` | `ApiRateLimitGuard` (`mutation`) → `JwtAuthGuard` | JWT HS256 | `where: { userId: req.user.userId }` *(rentan mass assignment — lihat Bagian 4)* |
| 7 | `POST /api/v1/notifications/devices` | `NotificationController` | `ApiRateLimitGuard` (`mutation`) → `JwtAuthGuard` | JWT HS256 | Upsert `token` diikat ke `req.user.userId` |
| 8 | `POST /api/v1/notifications/otp/send` | `OtpController` | `ApiRateLimitGuard` (`mutation`) → `InternalAuthGuard` → `ThrottlerGuard` (5/60s) | Header `x-internal-key` / `x-internal-service-key` | Shared Secret SHA-256 + `timingSafeEqual` |
| 9 | `POST /api/v1/notifications/otp/verify` | `OtpController` | `ApiRateLimitGuard` (`mutation`) → `InternalAuthGuard` → `ThrottlerGuard` (5/60s) | Header `x-internal-key` / `x-internal-service-key` | Shared Secret SHA-256 + `timingSafeEqual` |
| 10 | `POST /api/v1/notifications/otp/resend` | `OtpController` | `ApiRateLimitGuard` (`mutation`) → `InternalAuthGuard` → `ThrottlerGuard` (5/60s) | Header `x-internal-key` / `x-internal-service-key` | Shared Secret SHA-256 + `timingSafeEqual` |

---

## 2. Status RBAC & Permission Taxonomy (`0` Permission Terdaftar)

Berdasarkan verifikasi langsung terhadap `scripts/migrate/02-full-permission-taxonomy.ts` dan seluruh controller di `src/modules/notification/`:

- **Jumlah permission `notification:*` di taksonomi RBAC**: **0** (nol).
- **Penggunaan `PermissionsGuard` / `@RequirePermissions()`**: **Tidak digunakan** di `NotificationController` maupun `OtpController`.
- **Implikasi arsitektur**:
  1. Seluruh pengguna terautentikasi dari portal mana pun (`b2c`, `b2b`, `admin`) yang memiliki token JWT valid dengan audience portal sesuai (`JwtAuthGuard` memeriksa `payload.aud === CLIENT_APPS[app].aud`) dapat mengakses 7 endpoint inbox/preferensi/device milik dirinya sendiri.
  2. **Belum ada endpoint Admin Notification** (`/api/v1/admin/notifications/*` untuk daftar global, inspeksi DLQ, retry manual, broadcast, maupun statistik). Jika fitur admin ditambahkan di masa depan, wajib mendaftarkan taksonomi permission baru (misalnya `notification:read`, `notification:retry`, `notification:broadcast`) ke `02-full-permission-taxonomy.ts` dan melindungi controller admin dengan `@UseGuards(JwtAuthGuard, PermissionsGuard)` + `@RequirePermissions(...)`.

---

## 3. Analisis `JwtAuthGuard` & `InternalAuthGuard`

### 3.1 `JwtAuthGuard` (`src/modules/auth/jwt-auth.guard.ts`)

- Mengekstrak token dengan prioritas `Authorization: Bearer <token>`, lalu fallback ke cookie akses sesuai portal (`resolveClientApp(request)`).
- Memverifikasi tanda tangan HS256 menggunakan `JWT_SECRET` (dengan fallback hardcoded `'larisin-default-jwt-secret-2026'` pada `jwt-auth.guard.ts:47-48`).
- Memeriksa `payload.typ === 'access'` (menolak refresh token) dan `payload.aud === CLIENT_APPS[app].aud` (mencegah token lintas portal).
- Mengisi `request.user = { ...payload, id: payload.sub, userId: payload.sub }`.

### 3.2 `InternalAuthGuard` (`src/modules/auth/internal-auth.guard.ts`)

- Menerima kunci layanan internal dari salah satu header: `x-internal-key` atau `x-internal-service-key`.
- Melakukan hashing kedua sisi dengan `SHA-256` sebelum membandingkan buffer dengan `crypto.timingSafeEqual()`, sehingga tahan terhadap serangan *timing side-channel* sekaligus menyamakan panjang buffer.

> [!WARNING] Implementation Note
> `InternalAuthGuard` (`internal-auth.guard.ts:20-22`) memiliki fallback hardcoded:
>
> ```ts
> const expectedKey =
>   this.config.get<string>('INTERNAL_SERVICE_KEY') ||
>   'larisin-internal-secret-2026';
> ```
>
> Jika environment variable `INTERNAL_SERVICE_KEY` lupa disetel di staging/production, siapa pun yang mengetahui nilai fallback di repositori dapat memanggil `/api/v1/notifications/otp/*` (dan bahkan memperoleh `devOtp` jika `NODE_ENV` bukan `'production'`). Guard sebaiknya bersifat **fail-closed** (menolak semua request atau gagal boot saat `INTERNAL_SERVICE_KEY` kosong di production).

---

## 4. Analisis Isolasi Kepemilikan Data (Tenant & User Isolation)

### 4.1 Isolasi yang Bekerja Baik

- **`GET /api/v1/notifications`** & **`GET /api/v1/notifications/unread-count`**: Query selalu memaksa `where: { userId: req.user.userId }`.
- **`PATCH /api/v1/notifications/:id/read`**: Memeriksa `findFirst({ where: { id: notificationId, userId } })` sebelum `update`. Pengguna tidak dapat membaca atau mengubah status baca milik pengguna lain (IDOR dicegah, melempar `404 NOT_FOUND`).
- **`PATCH /api/v1/notifications/read-all`**: `updateMany({ where: { userId, isRead: false } })` terisolasi ketat pada pemilik token.

### 4.2 Celah Isolasi & Bug Kepemilikan di Kode Aktual

| Celah / Bug | Lokasi Kode | Dampak Keamanan / Fungsional |
| :--- | :--- | :--- |
| **Mass Assignment pada `PUT /preferences`** | `notification.controller.ts:64`, `notification.service.ts:171-177` | `@Body() body: any` diteruskan langsung ke `update: data` dan `create: { userId, ...data }`. Penyerang dapat menyisipkan `{ "userId": "<korban>" }` atau `{ "id": "..." }` untuk mencoba memodifikasi kepemilikan record atau memicu error `P2002`. |
| **Ketidakcocokan `shopId` vs `userId` (Seller Inbox)** | `notification.listener.ts:30,136,153,218`, `parent-order.service.ts:816` | Event pesanan untuk seller menyimpan `shopId` di kolom `notifications.userId`, sementara `NotificationController` selalu menyaring dengan `req.user.userId` (ID pengguna). Akibatnya notifikasi in-app seller **tidak pernah tampil** di Notification Center pemilik toko dan tidak dapat ditandai `read`. |
| **Re-assignment Device Token Tanpa Verifikasi Lama** | `notification.service.ts:185-195` | `deviceToken.upsert({ where: { token }, update: { userId, ... } })` memindahkan kepemilikan token FCM ke user terbaru yang login di perangkat tersebut. Ini perilaku normal untuk perangkat bersama, namun karena tidak ada `DELETE /devices/:token`, user yang logout tetap menerima push sampai user baru login dan menimpa token yang sama. |
| **Fallback `userId: 'system'` pada Event Tanpa `userId`** | `notification.listener.ts:30`, `payment-refund.service.ts:250` | Event `payment.refund_processed` tidak menyertakan `userId`, sehingga notifikasi disimpan dengan `userId = 'system'` (tidak terlihat oleh pengguna mana pun). |

---

## Dokumen Terkait

- [Kontrol Keamanan & Backlog 26 Item (P0–P3)](./security-controls.md)
- [Privasi Data UU PDP & Runbook Operasional](./data-privacy-and-operations.md)
- [Referensi API Inbox & Devices](../30-api-reference/user-notifications-and-devices.md)
- [Referensi API Internal OTP](../30-api-reference/internal-otp-api.md)
