---
title: Referensi API Inbox Notifikasi, Preferensi & Device Token
module: notification-module
doc_type: reference
status: stable
owner: "@team-notification"
last_reviewed: 2026-11-27
source_of_truth:
  - src/modules/notification/controller/notification.controller.ts
  - src/modules/notification/service/notification.service.ts
  - src/modules/auth/jwt-auth.guard.ts
  - src/core/interceptors/ResponseInterceptor.ts
  - src/core/utils/pagination.ts
  - src/prisma/notification/schema.prisma
---

# Referensi API Inbox Notifikasi, Preferensi & Device Token

Dokumen ini merinci kontrak lengkap **7 endpoint** yang dikelola oleh `NotificationController` (`@Controller('notifications')`) pada prefix global `/api/v1/notifications`.

Seluruh endpoint di halaman ini dilindungi `@UseGuards(JwtAuthGuard)` (`src/modules/auth/jwt-auth.guard.ts`), yang menerima token JWT akses melalui header `Authorization: Bearer <access_token>` atau cookie akses per aplikasi (`b2c`, `b2b`, `admin`). Nilai kepemilikan selalu diambil dari `req.user.userId` (yang dipetakan dari klaim `payload.sub`).

---

## Ringkasan 7 Endpoint

| Method | Endpoint | Rate-Limit Tier | Deskripsi Singkat |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/v1/notifications` | `public_read` (240/60s) | Daftar notifikasi terpaginasi milik user login + `unreadCount`. |
| `GET` | `/api/v1/notifications/unread-count` | `public_read` (240/60s) | Jumlah notifikasi belum dibaca (`isRead: false`). |
| `PATCH` | `/api/v1/notifications/:id/read` | `mutation` (90/60s) | Menandai satu notifikasi milik user sebagai sudah dibaca. |
| `PATCH` | `/api/v1/notifications/read-all` | `mutation` (90/60s) | Menandai seluruh notifikasi belum dibaca milik user sebagai sudah dibaca. |
| `GET` | `/api/v1/notifications/preferences` | `public_read` (240/60s) | Mengambil (atau auto-create default) preferensi notifikasi user. |
| `PUT` | `/api/v1/notifications/preferences` | `mutation` (90/60s) | Memperbarui preferensi notifikasi user (upsert). |
| `POST` | `/api/v1/notifications/devices` | `mutation` (90/60s) | Mendaftarkan atau memperbarui token push device (FCM). |

---

## 1. Daftar Notifikasi Pengguna

`GET /api/v1/notifications`

Mengambil daftar notifikasi milik `req.user.userId` yang diurutkan dari terbaru (`createdAt DESC`), disertai total notifikasi belum dibaca dan metadata paginasi.

### Query Parameters

| Parameter | Tipe | Wajib | Default | Validasi & Perilaku Aktual di Kode |
| :--- | :--- | :--- | :--- | :--- |
| `page` | `number` | Tidak | `1` | Menggunakan `DefaultValuePipe(1), ParseIntPipe`. Di service di-clamp `Math.max(1, page)`. |
| `limit` | `number` | Tidak | `20` | Menggunakan `DefaultValuePipe(20), ParseIntPipe`. Di service di-clamp `Math.min(Math.max(1, limit), 100)`. |
| `isRead` | `string` | Tidak | `undefined` | Dikonversi dengan ekspresi `isRead !== undefined ? isRead === 'true' : undefined`. Nilai selain `'true'` (termasuk `'false'`, `'0'`, atau string kosong `''`) dievaluasi menjadi `false`. |
| `category` | `NotificationCategory` | Tidak | `undefined` | Enum valid: `TRANSACTIONAL`, `SECURITY`, `REMINDER`, `SYSTEM`, `MARKETING`. Tidak divalidasi di controller sebelum masuk ke Prisma! |

> [!WARNING] Implementation Note
>
> 1. **Unvalidated `category` → HTTP 500**: Query `category` langsung diteruskan ke `prisma.notification.findMany({ where })` tanpa `ParseEnumPipe` atau DTO validator (`notification.controller.ts:30`). Jika klien mengirim nilai di luar enum `NotificationCategory` (misal `?category=INVALID` atau `?category=transactional` huruf kecil), Prisma melempar `PrismaClientValidationError` yang dibungkus menjadi **`500 Internal Server Error`**.
> 2. **Parsing `isRead` yang longgar**: Karena menggunakan `isRead === 'true'` (`notification.controller.ts:33`), query `?isRead=` atau `?isRead=abc` akan dianggap `isRead: false` (menampilkan yang belum dibaca) alih-alih mengembalikan `400 Bad Request`.
> 3. **Isolasi Notifikasi Seller (`shopId` vs `userId`)**: Beberapa event order seller (`order.new_seller`, `suborder.completed` bagian seller, `suborder.cancel_requested` bagian seller, `suborder.cancelled` bagian seller) menyimpan `shopId` pada kolom `notifications.userId`. Akibatnya, notifikasi tersebut **tidak muncul** ketika pemilik toko memanggil `GET /api/v1/notifications` karena query menyaring berdasarkan `req.user.userId`.

### Contoh Request (`curl`)

```bash
curl -X GET "http://localhost:8010/api/v1/notifications?page=1&limit=10&isRead=false&category=TRANSACTIONAL" \
  -H "Authorization: Bearer <ACCESS_TOKEN>"
```

### Contoh Response (`200 OK`)

`NotificationService.getUserNotifications()` mengembalikan `{ data: { items, unreadCount }, meta: createPaginationMeta(total, safePage, safeLimit) }`. Karena objek tersebut sudah memiliki properti `data`, `ResponseInterceptor` (`ResponseInterceptor.ts:118-138`) **tidak** membungkus ganda (`data.data`), melainkan langsung mengangkat `data` ke root dan menggabungkan `meta` paginasi dengan metadata *observability*:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": {
    "items": [
      {
        "id": "cm3notif00001abc",
        "userId": "usr_clx9k2a100001",
        "type": "ORDER_SHIPPED",
        "category": "TRANSACTIONAL",
        "priority": "TRANSACTIONAL",
        "title": "Pesananmu Sedang Dikirim!",
        "body": "Pesanan dari Toko Nusantara sudah dikirim dengan resi JNE123456789.",
        "imageUrl": null,
        "actionUrl": "/orders/sub_001",
        "sourceService": "order-service",
        "sourceEventId": null,
        "referenceId": "sub_001",
        "referenceType": "ORDER",
        "idempotencyKey": "ORDER_SHIPPED:sub_001",
        "isRead": false,
        "readAt": null,
        "requestedChannels": ["EMAIL", "PUSH", "IN_APP"],
        "scheduledAt": null,
        "sentAt": null,
        "createdAt": "2026-11-27T07:30:00.000Z",
        "updatedAt": "2026-11-27T07:30:00.000Z"
      }
    ],
    "unreadCount": 4
  },
  "error": null,
  "meta": {
    "total": 12,
    "page": 1,
    "limit": 10,
    "totalPages": 2,
    "timestamp": "2026-11-27T08:00:00.120Z",
    "path": "/api/v1/notifications?page=1&limit=10&isRead=false&category=TRANSACTIONAL",
    "requestId": "req-notif-001",
    "durationMs": 11
  }
}
```

---

## 2. Jumlah Notifikasi Belum Dibaca

`GET /api/v1/notifications/unread-count`

Mengembalikan jumlah total notifikasi milik `req.user.userId` dengan `isRead = false` langsung dari PostgreSQL (`prisma.notification.count`).

> [!NOTE] Implementation Note
> Berbeda dengan dokumen desain lama yang mengklaim caching Redis `notif:unread:{userId}`, implementasi aktual (`notification.service.ts:132-137`) selalu melakukan query `COUNT(*)` langsung ke tabel `notifications` (terbantu oleh indeks komposit `@@index([userId, isRead])`).

### Contoh Request (`curl`)

```bash
curl -X GET "http://localhost:8010/api/v1/notifications/unread-count" \
  -H "Authorization: Bearer <ACCESS_TOKEN>"
```

### Contoh Response (`200 OK`)

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": {
    "unreadCount": 4
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-27T08:01:00.050Z",
    "path": "/api/v1/notifications/unread-count",
    "requestId": "req-notif-002",
    "durationMs": 6
  }
}
```

---

## 3. Tandai Satu Notifikasi Sudah Dibaca

`PATCH /api/v1/notifications/:id/read`

Memverifikasi kepemilikan notifikasi (`where: { id, userId }`), lalu memperbarui `isRead = true` dan `readAt = new Date()`.

### Path Parameters

| Parameter | Tipe | Wajib | Deskripsi |
| :--- | :--- | :--- | :--- |
| `id` | `string` | Ya | Primary key `Notification.id` (CUID). |

### Contoh Request (`curl`)

```bash
curl -X PATCH "http://localhost:8010/api/v1/notifications/cm3notif00001abc/read" \
  -H "Authorization: Bearer <ACCESS_TOKEN>"
```

### Contoh Response (`200 OK`)

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": {
    "id": "cm3notif00001abc",
    "userId": "usr_clx9k2a100001",
    "type": "ORDER_SHIPPED",
    "category": "TRANSACTIONAL",
    "priority": "TRANSACTIONAL",
    "title": "Pesananmu Sedang Dikirim!",
    "body": "Pesanan dari Toko Nusantara sudah dikirim dengan resi JNE123456789.",
    "imageUrl": null,
    "actionUrl": "/orders/sub_001",
    "sourceService": "order-service",
    "sourceEventId": null,
    "referenceId": "sub_001",
    "referenceType": "ORDER",
    "idempotencyKey": "ORDER_SHIPPED:sub_001",
    "isRead": true,
    "readAt": "2026-11-27T08:02:10.000Z",
    "requestedChannels": ["EMAIL", "PUSH", "IN_APP"],
    "scheduledAt": null,
    "sentAt": null,
    "createdAt": "2026-11-27T07:30:00.000Z",
    "updatedAt": "2026-11-27T08:02:10.000Z"
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-27T08:02:10.015Z",
    "path": "/api/v1/notifications/cm3notif00001abc/read",
    "requestId": "req-notif-003",
    "durationMs": 9
  }
}
```

### Error Spesifik (`404 Not Found`)

Jika `id` tidak ditemukan atau bukan milik `req.user.userId`, service melempar `NotFoundAppException` dengan `ErrorCode.NOT_FOUND` (bukan `NOTIFICATION_NOT_FOUND`):

```json
{
  "success": false,
  "statusCode": 404,
  "message": "Notifikasi tidak ditemukan",
  "data": null,
  "error": {
    "code": "NOT_FOUND",
    "details": {
      "notificationId": "cm3notif99999xyz",
      "userId": "usr_clx9k2a100001"
    }
  },
  "meta": {
    "timestamp": "2026-11-27T08:02:30.000Z",
    "path": "/api/v1/notifications/cm3notif99999xyz/read",
    "requestId": "req-notif-004"
  }
}
```

---

## 4. Tandai Semua Notifikasi Sudah Dibaca

`PATCH /api/v1/notifications/read-all`

Menjalankan `updateMany` pada seluruh baris `notifications` milik `req.user.userId` dengan `isRead: false`, mengubahnya menjadi `isRead: true` dan `readAt: new Date()`.

> [!WARNING] Implementation Note
> Handler `markAllAsRead(@Req() req: any)` (`notification.controller.ts:53-56`) **mengabaikan seluruh request body**. Jika klien mengirim `{ "category": "TRANSACTIONAL" }` seperti pada spesifikasi lama, filter `category` tidak akan diproses — semua kategori akan ditandai telah dibaca.

### Contoh Request (`curl`)

```bash
curl -X PATCH "http://localhost:8010/api/v1/notifications/read-all" \
  -H "Authorization: Bearer <ACCESS_TOKEN>"
```

### Contoh Response (`200 OK`)

Perhatikan bahwa `NotificationService.markAllAsRead()` mengembalikan `{ message: "Semua notifikasi berhasil ditandai telah dibaca" }` tanpa field `data`, sehingga `ResponseInterceptor` membungkusnya ke dalam `data.message` sementara root `message` tetap `"Success"`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": {
    "message": "Semua notifikasi berhasil ditandai telah dibaca"
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-27T08:03:00.040Z",
    "path": "/api/v1/notifications/read-all",
    "requestId": "req-notif-005",
    "durationMs": 8
  }
}
```

---

## 5. Ambil Preferensi Notifikasi

`GET /api/v1/notifications/preferences`

Mengembalikan rekaman `UserNotificationPreference` milik `req.user.userId`. Jika belum ada, Prisma otomatis membuatnya lewat `upsert` dengan seluruh nilai default schema (`emailMarketing: false`, `pushMarketing: false`, sisanya `true`, `isMuted: false`).

### Contoh Request (`curl`)

```bash
curl -X GET "http://localhost:8010/api/v1/notifications/preferences" \
  -H "Authorization: Bearer <ACCESS_TOKEN>"
```

### Contoh Response (`200 OK`)

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": {
    "id": "cm3pref00001abc",
    "userId": "usr_clx9k2a100001",
    "emailTransactional": true,
    "emailSecurity": true,
    "emailReminder": true,
    "emailMarketing": false,
    "emailSystem": true,
    "pushTransactional": true,
    "pushSecurity": true,
    "pushReminder": true,
    "pushMarketing": false,
    "pushSystem": true,
    "inAppTransactional": true,
    "inAppSecurity": true,
    "inAppReminder": true,
    "inAppMarketing": true,
    "inAppSystem": true,
    "isMuted": false,
    "mutedUntil": null,
    "notificationEmail": null,
    "createdAt": "2026-11-27T07:00:00.000Z",
    "updatedAt": "2026-11-27T07:00:00.000Z"
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-27T08:04:00.010Z",
    "path": "/api/v1/notifications/preferences",
    "requestId": "req-notif-006",
    "durationMs": 7
  }
}
```

---

## 6. Perbarui Preferensi Notifikasi

`PUT /api/v1/notifications/preferences`

Memperbarui (atau membuat jika belum ada) preferensi notifikasi untuk `req.user.userId`.

### Request Body (Field yang Didukung Schema)

| Field | Tipe | Default | Keterangan |
| :--- | :--- | :--- | :--- |
| `emailTransactional` | `boolean` | `true` | Catatan: di `filterChannelsByPreference()`, kategori `TRANSACTIONAL` & `SECURITY` selalu dipaksa aktif (`return true`) meskipun disetel `false`, kecuali `isMuted: true` pada `TRANSACTIONAL`. |
| `emailSecurity` | `boolean` | `true` | Tidak pernah dinonaktifkan (termasuk saat `isMuted: true`). |
| `emailReminder` | `boolean` | `true` | Mengontrol email kategori `REMINDER`. |
| `emailMarketing` | `boolean` | `false` | Mengontrol email kategori `MARKETING`. |
| `emailSystem` | `boolean` | `true` | Mengontrol email kategori `SYSTEM`. |
| `pushTransactional` | `boolean` | `true` | Di-override selalu `true` pada `filterChannelsByPreference()` selama tidak di-mute. |
| `pushSecurity` | `boolean` | `true` | Tidak pernah dinonaktifkan. |
| `pushReminder` | `boolean` | `true` | Mengontrol push kategori `REMINDER`. |
| `pushMarketing` | `boolean` | `false` | Mengontrol push kategori `MARKETING`. |
| `pushSystem` | `boolean` | `true` | Mengontrol push kategori `SYSTEM`. |
| `inAppTransactional` | `boolean` | `true` | Di-override selalu `true` selama tidak di-mute. |
| `inAppSecurity` | `boolean` | `true` | Tidak pernah dinonaktifkan. |
| `inAppReminder` | `boolean` | `true` | Mengontrol in-app kategori `REMINDER`. |
| `inAppMarketing` | `boolean` | `true` | Mengontrol in-app kategori `MARKETING`. |
| `inAppSystem` | `boolean` | `true` | Mengontrol in-app kategori `SYSTEM`. |
| `isMuted` | `boolean` | `false` | Membisukan seluruh kategori selain `SECURITY`. |
| `mutedUntil` | `string (ISO-8601) \| null` | `null` | Batas waktu mute otomatis; jika sudah lewat, sistem mereset `isMuted=false` saat pengiriman berikutnya. |
| `notificationEmail` | `string \| null` | `null` | Disimpan di DB, **namun belum dibaca** oleh `ChannelDispatcherService` saat resolusi penerima email. |

> [!WARNING] Implementation Note
> **Temuan Keamanan P0 — Mass Assignment (`@Body() body: any`)**:
> Pada `notification.controller.ts:63-69` dan `notification.service.ts:171-177`, body diteruskan langsung ke `prisma.userNotificationPreference.upsert({ where: { userId }, update: data, create: { userId, ...data } })` **tanpa kelas DTO `class-validator`**. Karena `ValidationPipe({ whitelist: true })` tidak dapat menyaring tipe `any`:
>
> - Penyerang dapat mengirim `{ "userId": "<targetUserId>" }` atau `{ "id": "..." }` yang menimpa kolom sensitif pada `update`/`create` (berpotensi menimbulkan *account preference takeover* atau error `P2002` / `500`).
> - Field asing atau tipe data keliru (misal `isMuted: "yes"`) memicu `PrismaClientValidationError` (`500 Internal Server Error`) alih-alih `400 Bad Request`.
> - Lihat rencana perbaikan di [Kontrol Keamanan & Backlog](../40-security/security-controls.md).

### Contoh Request (`curl`)

```bash
curl -X PUT "http://localhost:8010/api/v1/notifications/preferences" \
  -H "Authorization: Bearer <ACCESS_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{
    "emailMarketing": false,
    "pushReminder": true,
    "isMuted": false,
    "mutedUntil": null
  }'
```

### Contoh Response (`200 OK`)

Mengembalikan objek `UserNotificationPreference` terbaru di dalam `data` (struktur identik dengan `GET /api/v1/notifications/preferences`).

---

## 7. Registrasi / Pembaruan Device Token (Push FCM)

`POST /api/v1/notifications/devices`

Melakukan `upsert` pada tabel `device_tokens` berdasarkan kunci unik `token`. Jika `token` sudah terdaftar (termasuk dari akun sebelumnya pada perangkat yang sama), kepemilikan `userId`, `platform`, `deviceName`, `isActive: true`, dan `lastUsedAt` diperbarui.

### Request Body

| Field | Tipe | Wajib | Keterangan |
| :--- | :--- | :--- | :--- |
| `token` | `string` | Ya | FCM registration token perangkat. |
| `platform` | `string` | Ya | Platform perangkat (konvensi klien: `ANDROID`, `IOS`, `WEB`). Tidak ada validasi enum di backend. |
| `deviceName` | `string` | Tidak | Nama perangkat, misal `"Samsung Galaxy S24"`. |

> [!WARNING] Implementation Note
>
> 1. **Inline Type Tanpa DTO**: Parameter `@Body() body: { token: string; platform: string; deviceName?: string }` (`notification.controller.ts:74`) bukan kelas DTO `class-validator`, sehingga `ValidationPipe` tidak memvalidasi apakah `token` dan `platform` kosong atau bertipe non-string. Jika `token` tidak dikirim (`undefined`), Prisma akan melempar error `500 Internal Server Error`.
> 2. **`appVersion` Dibuang (Dropped)**: Meskipun schema `DeviceToken` memiliki kolom `appVersion` dan `DeviceService.registerToken()` (`device.service.ts:29-55`) mendukung parameter `appVersion`, `NotificationController.registerDevice()` memanggil `NotificationService.registerDeviceToken()` (`notification.service.ts:179-196`) yang **tidak menerima maupun menyimpan `appVersion`**.
> 3. **Push Notification Belum Aktif di Runtime**: `PushService` (`push.service.ts:9-10`) tidak pernah memanggil `initializeApp()` dari `firebase-admin/app`, sehingga pengiriman FCM hanya mengembalikan status simulasi `SENT` tanpa benar-benar menghubungi server Google FCM. Lihat [Panduan Integrasi OTP & Channel](../50-guides/integrating-otp-and-channels.md).

### Contoh Request (`curl`)

```bash
curl -X POST "http://localhost:8010/api/v1/notifications/devices" \
  -H "Authorization: Bearer <ACCESS_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{
    "token": "fcm_token_eXyZ1234567890abcdef",
    "platform": "ANDROID",
    "deviceName": "Pixel 8 Pro"
  }'
```

### Contoh Response (`201 Created`)

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Success",
  "data": {
    "id": "cm3dev00001abc",
    "userId": "usr_clx9k2a100001",
    "token": "fcm_token_eXyZ1234567890abcdef",
    "platform": "ANDROID",
    "deviceName": "Pixel 8 Pro",
    "appVersion": null,
    "isActive": true,
    "lastUsedAt": "2026-11-27T08:05:00.000Z",
    "expiresAt": null,
    "createdAt": "2026-11-27T08:05:00.000Z",
    "updatedAt": "2026-11-27T08:05:00.000Z"
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-27T08:05:00.012Z",
    "path": "/api/v1/notifications/devices",
    "requestId": "req-notif-007",
    "durationMs": 10
  }
}
```

---

## Dokumen Terkait

- [Indeks API Reference](./README.md)
- [Katalog Kode Error](./error-codes.md)
- [Alur Inbox & Unread Sync](../20-business-flows/notification-inbox-and-unread-sync.md)
- [Alur Preferensi & Device Tokens](../20-business-flows/preferences-and-device-tokens.md)
- [Integrasi UI Notification Center B2B](../60-frontend-integration/b2b-notification-center-ui.md)
