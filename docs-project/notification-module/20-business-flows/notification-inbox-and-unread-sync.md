---
title: Alur Bisnis Inbox Notifikasi & Sinkronisasi Unread Count
module: notification-module
doc_type: explanation
status: stable
owner: "@team-notification"
last_reviewed: 2026-11-27
source_of_truth:
  - src/modules/notification/controller/notification.controller.ts
  - src/modules/notification/service/notification.service.ts
  - src/modules/notification/service/channels/in-app/in-app.service.ts
  - src/modules/payment/controller/payment.gateway.ts
  - src/modules/chat/gateway/chat.gateway.ts
  - src/prisma/notification/schema.prisma
---

# Alur Bisnis Inbox Notifikasi & Sinkronisasi Unread Count

Dokumen ini menjelaskan bagaimana pengguna mengambil daftar kotak masuk notifikasi (*Notification Center*), memantau jumlah belum dibaca (*unread badge*), menandai satu atau seluruh notifikasi sebagai telah dibaca, mengapa **pengiriman real-time WebSocket/SSE belum tersedia saat ini**, serta dua bug integrasi penting yang memengaruhi portal B2B dan penjual.

---

## 1. Konteks, Aktor & Prakondisi

- **Tujuan Bisnis**: Menyediakan pusat notifikasi in-app (ikon lonceng / *bell icon*) pada B2C Storefront, B2B Seller Center / Admin Portal, dan aplikasi Mobile sehingga pengguna dapat meninjau riwayat transaksi, keamanan, dan status operasional toko.
- **Aktor Terlibat**:
  - **Authenticated User (Customer, Vendor Owner, Vendor Staff, Admin)**: Mengakses 4 endpoint inbox pada `NotificationController` (`/api/v1/notifications`):
    - `GET /api/v1/notifications` (daftar terpaginasi + `unreadCount`)
    - `GET /api/v1/notifications/unread-count` (angka badge belum dibaca)
    - `PATCH /api/v1/notifications/:id/read` (tandai satu notifikasi terbaca)
    - `PATCH /api/v1/notifications/read-all` (tandai semua notifikasi terbaca)
- **Prakondisi**:
  - Klien membawa sesi JWT valid (cookie `HttpOnly` di Web atau header `Authorization: Bearer` di Mobile) yang diverifikasi oleh `JwtAuthGuard`.
  - Seluruh query inbox terisolasi ketat berdasarkan `req.user.userId` dari klaim JWT.

---

## 2. Diagram Alur (Sequence Diagram)

```mermaid
sequenceDiagram
    autonumber
    actor Client as Klien Web / Mobile
    participant Ctrl as NotificationController (JwtAuthGuard)
    participant Svc as NotificationService
    participant DB as PostgreSQL (larisin_notifications)

    Note over Client,Ctrl: 1. Polling / Focus-Refetch Unread Badge
    Client->>Ctrl: GET /api/v1/notifications/unread-count
    Ctrl->>Svc: getUnreadCount(req.user.userId)
    Svc->>DB: COUNT(*) notifications WHERE userId = ? AND isRead = false
    DB-->>Svc: count
    Svc-->>Client: 200 OK { data: { unreadCount: count } }

    Note over Client,Ctrl: 2. Membuka Notification Center (Paginated)
    Client->>Ctrl: GET /api/v1/notifications?page=1&limit=20&isRead=false&category=TRANSACTIONAL
    Ctrl->>Svc: getUserNotifications(userId, page, limit, isReadBool, category)
    Svc->>Svc: Clamp safePage >= 1, safeLimit 1..100
    par Tiga Query Paralel (Promise.all)
        Svc->>DB: findMany(where, skip, take, orderBy createdAt DESC)
    and
        Svc->>DB: count(where)
    and
        Svc->>DB: count({ userId, isRead: false })
    end
    Svc-->>Client: 200 OK { data: { items, unreadCount }, meta: paginationMeta }

    Note over Client,Ctrl: 3. Menandai Satu Notifikasi Terbaca
    Client->>Ctrl: PATCH /api/v1/notifications/:id/read
    Ctrl->>Svc: markAsRead(id, req.user.userId)
    Svc->>DB: findFirst({ where: { id, userId } })
    alt Tidak Ditemukan atau Milik User Lain
        Svc-->>Client: 404 NOT_FOUND ("Notifikasi tidak ditemukan")
    else Ditemukan
        Svc->>DB: UPDATE notifications SET isRead = true, readAt = now() WHERE id = ?
        Svc-->>Client: 200 OK { data: updatedNotification }
    end

    Note over Client,Ctrl: 4. Tandai Semua Terbaca
    Client->>Ctrl: PATCH /api/v1/notifications/read-all
    Ctrl->>Svc: markAllAsRead(req.user.userId)
    Svc->>DB: UPDATE notifications SET isRead = true, readAt = now() WHERE userId = ? AND isRead = false
    Svc-->>Client: 200 OK { data: { message: "Semua notifikasi berhasil ditandai telah dibaca" } }
```

---

## 3. Tahapan Eksekusi & Aturan Bisnis

### 3.1 Pagination, Clamping & Filter (`GET /api/v1/notifications`)

1. **Default & Parsing**: `page` default `1` dan `limit` default `20` diproses melalui `DefaultValuePipe` + `ParseIntPipe`. Nilai non-numerik otomatis ditolak NestJS dengan `400 Bad Request`.
2. **Clamping**:
   - `safePage = Math.max(1, page)` (mencegah halaman `<= 0`).
   - `safeLimit = Math.min(Math.max(1, limit), 100)` (mencegah *excessive data fetching* > 100 baris per permintaan).
3. **Konversi `isRead`**:
   - `const isReadBool = isRead !== undefined ? isRead === 'true' : undefined;`
   - Jika klien mengirim `isRead=true`, filter menjadi `isRead: true`. Jika mengirim string apa pun selain `'true'` (mis. `isRead=false` atau `isRead=abc`), filter menjadi `isRead: false`.
4. **Filter `category`**:
   - Parameter `category` diteruskan langsung ke query Prisma tanpa validasi `ParseEnumPipe` (lihat bagian Edge Cases).
5. **Tiga Query Paralel**: `Promise.all` mengambil `items` (diurutkan `createdAt: 'desc'`), `total` (sesuai filter), dan `unreadCount` global milik `userId` (tidak terpengaruh filter `category`/`isRead`). Indeks komposit `[userId, createdAt]`, `[userId, isRead]`, dan `[userId, category]` menopang performa query ini.

### 3.2 Penandaan Baca (`PATCH /:id/read` & `PATCH /read-all`)

- **Ownership Verification (`markAsRead`)**: Sebelum melakukan update, `NotificationService.markAsRead()` memverifikasi kepemilikan dengan `findFirst({ where: { id: notificationId, userId } })`. Hal ini mencegah serangan IDOR (*Insecure Direct Object Reference*): pengguna tidak bisa menandai baca notifikasi milik pengguna lain dan akan menerima `404 NOT_FOUND`.
- **Mark All As Read (`markAllAsRead`)**: Hanya mengupdate baris milik `userId` yang masih `isRead: false` (`updateMany`), lalu mengembalikan `{ message: 'Semua notifikasi berhasil ditandai telah dibaca' }`. Body opsional seperti `{ category }` dari klien **diabaikan sepenuhnya** karena controller tidak mendeklarasikan `@Body()`.

### 3.3 Mengapa Sinkronisasi Real-Time Belum Tersedia Saat Ini

Di dalam `larisin-monolith`, mekanisme *real-time push* (WebSocket / SSE) yang benar-benar diimplementasikan hanya ada pada `PaymentModule` dan `ChatModule`:

| Kanal Real-Time di Monolith | Lokasi Kode | Fungsi |
|---|---|---|
| `PaymentGateway` (Socket.IO `/`) | `src/modules/payment/controller/payment.gateway.ts` | Push status pembayaran (`payment.status_updated`) ke halaman checkout |
| [`ChatGateway`](../../chat-module/30-api-reference/websocket-gateway.md) (Socket.IO `/`) | `src/modules/chat/gateway/chat.gateway.ts` | Pesan chat real-time, presence online, dan typing indicator |
| [`SseController`](../../chat-module/30-api-reference/media-upload-and-sse.md) (SSE `GET /api/v1/chat/sse/unread`) | `src/modules/chat/controller/sse.controller.ts` | Stream badge unread chat via `EventEmitter2` (`chat.unread.${userId}`) + heartbeat 30 detik |
| `NotificationGateway` / SSE `GET /stream` | **TIDAK ADA** | Belum dibangun di monolith |

Meskipun `InAppService.storeAndPublish()` menerbitkan event ke channel Redis Pub/Sub `notif:live:{userId}`, **tidak ada subscriber** di lapisan HTTP/WebSocket. Oleh karena itu, klien B2C, B2B, dan Mobile saat ini wajib mengandalkan **REST polling** atau **window-focus refetch** terhadap `GET /api/v1/notifications/unread-count` dan `GET /api/v1/notifications`.

---

## 4. Matriks Edge Cases, Kegagalan & Rollback

| Skenario / Edge Case | Perilaku Aktual Sistem | HTTP Status | Catatan / Mitigasi |
|---|---|---|---|
| Query `?category=INVALID_VALUE` | Tidak ada `ParseEnumPipe(NotificationCategory)` di controller; nilai diteruskan langsung ke Prisma | `500 Internal Server Error` | Prisma melempar `PrismaClientValidationError` karena enum tidak cocok |
| Query `?page=0` atau `?limit=500` | Di-clamp ke `page=1` dan `limit=100` | `200 OK` | Aman dari DoS pagination |
| Query `?page=abc` | Ditolak oleh `ParseIntPipe` | `400 Bad Request` | — |
| `PATCH /:id/read` dengan ID tidak ada atau milik user lain | Ditolak `NotFoundAppException` (`ErrorCode.NOT_FOUND`) | `404 Not Found` | Mencegah IDOR |
| `PATCH /:id/read` dipanggil dua kali pada notifikasi yang sudah dibaca | Tetap melakukan `update` dan menimpa `readAt` dengan timestamp baru | `200 OK` | Idempoten secara status, tetapi `readAt` bergeser |
| `PATCH /read-all` dikirim dengan body `{ "category": "TRANSACTIONAL" }` | Body diabaikan; seluruh kategori ditandai terbaca | `200 OK` | Klien tidak boleh berasumsi filter kategori didukung |

> [!WARNING] Implementation Note: Bug URL B2B Portal (`PATCH /api/notifications/:id/read` Missing `/v1`)
> Seluruh rute backend monolith berada di bawah global prefix **`/api/v1`**. Jika klien B2B Portal memanggil `PATCH /api/notifications/:id/read` tanpa segmen `/v1` (kesalahan path yang pernah ditemukan pada audit frontend B2B), permintaan akan gagal **`404 Not Found`**. Pastikan seluruh hook frontend selalu memakai base URL `/api/v1/notifications/*`. Detail perbaikan sisi klien dijelaskan di [60-frontend-integration/b2b-notification-center-ui.md](../60-frontend-integration/b2b-notification-center-ui.md).

> [!WARNING] Implementation Note: Bug Visibilitas Notifikasi In-App Penjual (`userId = shopId`)
> Karena `NotificationListener` menyimpan notifikasi in-app penjual (`order.new_seller`, `suborder.completed` seller, `suborder.cancel_requested` seller, `suborder.cancelled` seller) dengan `notifications.userId = event.shopId`, sementara `GET /api/v1/notifications` dan `GET /api/v1/notifications/unread-count` selalu memfilter berdasarkan `req.user.userId` (UUID pemilik/staff toko dari JWT), maka **seluruh notifikasi pesanan masuk dan pembatalan penjual tidak pernah tampil di Notification Center Seller**. Perbaikan di backend memerlukan resolusi `shopId → ownerUserId` (atau daftar user staff toko dengan izin terkait) melalui `VENDOR_CONTRACT` sebelum memanggil `createAndDispatch()`.

---

## 5. Concurrency & Race Conditions

1. **Multi-Tab Polling & `unreadCount` Consistency**:
   - Karena `getUnreadCount()` membaca langsung dari PostgreSQL (tidak ada cache Redis `notif:unread:*`), tidak ada risiko *stale cache* antara aksi `PATCH /:id/read` dan pembacaan ulang badge dari tab browser lain.
   - Namun, polling berfrekuensi terlalu tinggi (mis. < 15 detik per tab) dapat membebani pool database `larisin_notifications` yang secara default dibatasi **`DB_POOL_MAX_NOTIFICATION=2`**.
2. **Concurrent `markAsRead` & `markAllAsRead`**:
   - Operasi `update` dan `updateMany` bersifat idempoten pada kolom boolean `isRead = true` sehingga aman dijalankan paralel tanpa merusak integritas data.

---

## 6. Observability, Audit & Domain Events

- **Observability**:
  - `NotificationPrismaService` mencatat peringatan slow query otomatis jika query inbox melewati `DB_SLOW_QUERY_THRESHOLD_MS` (default 150ms).
  - Pantau rasio `500` pada `GET /api/v1/notifications` untuk mendeteksi pemanggilan `category` invalid dari klien.
- **Audit & Domain Events**:
  - Aksi membaca notifikasi (`markAsRead`, `markAllAsRead`) tidak memancarkan domain event dan tidak mengubah `NotificationDelivery.status` menjadi `DeliveryStatus.READ`.

---

## 7. Referensi Silang

- Kontrak API Endpoint Inbox: [User Notifications & Devices API](../30-api-reference/user-notifications-and-devices.md)
- Integrasi B2B Notification Center: [B2B Notification Center UI](../60-frontend-integration/b2b-notification-center-ui.md)
- Integrasi B2C Storefront & Real-Time Gap: [B2C Storefront & Realtime Gap](../60-frontend-integration/b2c-storefront-and-realtime-gap.md)
- Keputusan Arsitektur Polling vs Real-Time Gateway: [ADR-0006 Polling & On-Demand Inbox vs Realtime Gateway](../90-decisions/ADR-0006-polling-and-on-demand-inbox-vs-realtime-gateway.md)
- Batas Pool Database: [ERD & Data Dictionary](../10-data-model/erd-and-data-dictionary.md)
