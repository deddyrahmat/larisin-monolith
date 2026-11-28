---
title: "ADR-0006: Strategi Inbox Polling / On-Demand REST vs Penundaan Real-Time Gateway (NotificationGateway / SSE)"
module: notification-module
doc_type: adr
status: accepted
owner: "@team-notification"
last_reviewed: 2026-11-27
source_of_truth:
  - src/modules/notification/controller/notification.controller.ts
  - src/modules/notification/service/channels/in-app/in-app.service.ts
  - src/modules/payment/controller/payment.gateway.ts
  - src/core/adapters/socket-io.adapter.ts
---

# ADR-0006: Strategi Inbox Polling / On-Demand REST vs Penundaan Real-Time Gateway (`NotificationGateway` / SSE)

## Context and Problem Statement

Pada dokumen rancangan awal microservice, `NotificationModule` direncanakan memiliki kanal *real-time push* ke browser melalui `GET /api/v1/notifications/stream` (Server-Sent Events / SSE) atau WebSocket `NotificationGateway` yang berlangganan pada channel Redis Pub/Sub `notif:live:${userId}`.

Namun, setelah konsolidasi ke **Larisin Modular Monolith**, kondisi nyata di lapangan menunjukkan:

1. `larisin-monolith` sudah menjalankan dua gateway Socket.IO pada shared namespace `/` (`ChatGateway` dan `PaymentGateway`) yang sempat mengalami insiden serius saling memutus koneksi dan konflik CORS (lihat [Payment Module ADR-0006](../../payment-module/90-decisions/ADR-0006-eventemitter2-websocket-isolation-from-chat.md)).
2. Pembaruan *real-time* yang paling sensitif terhadap waktu di B2C (status pembayaran Midtrans & status pengiriman pesanan) sudah ditangani langsung oleh `PaymentGateway` via event `payment_status` dan `order_updated`.
3. Klien B2B dan Mobile sudah dapat membaca daftar notifikasi dan `unreadCount` melalui REST API (`GET /api/v1/notifications`, `GET /api/v1/notifications/unread-count`).

Tim harus memutuskan apakah akan segera membangun `NotificationGateway` / SSE stream atau menundanya dan mengandalkan strategi REST *on-demand* / *polling*.

---

## Decision Drivers

- **Stabilitas `ChatGateway` & `PaymentGateway`**: Tidak boleh memperkenalkan *side-effect* koneksi WebSocket baru pada shared namespace `/` maupun menguras batas file descriptor / koneksi Redis subscriber.
- **Efisiensi Beban Server Monolith Tunggal**: Menjaga jumlah koneksi persistent terbuka tetap rendah saat monolith masih berjalan pada satu replika dengan pool DB kecil (`DB_POOL_MAX_NOTIFICATION=2`).
- **Prioritas Pengiriman Fitur**: Fitur inti B2C belum memiliki komponen UI Notification Bell, sedangkan Mobile masih membatasi integrasi pada polling `unread-count` 60 detik.
- **Kesiapan Fondasi Pub/Sub**: `InAppService.storeAndPublish()` tetap menerbitkan payload ke Redis channel `notif:live:${userId}` agar gateway di masa depan dapat langsung berlangganan tanpa mengubah alur `ChannelDispatcherService`.

---

## Considered Options

- **Opsi 1 — Menambah `NotificationGateway` pada Shared Namespace `/` bersama `ChatGateway` & `PaymentGateway`**: Menggunakan kembali koneksi Socket.IO yang sudah ada di browser.
- **Opsi 2 — Membuka Endpoint SSE `GET /api/v1/notifications/stream` di Fastify**: Koneksi HTTP long-lived satu arah per tab browser yang berlangganan `notif:live:${userId}`.
- **Opsi 3 — Menunda Real-Time Gateway & Menggunakan REST On-Demand / Polling Ringan**: Tidak membuat `NotificationGateway` maupun endpoint `/stream` saat ini; mengandalkan REST API untuk B2B (on-demand saat popover dibuka) dan Mobile (polling 60 detik).

---

## Decision Outcome

Opsi yang saat ini berlaku di produksi: **Opsi 3 — Menunda Real-Time Gateway dan Mengandalkan REST On-Demand / Polling Ringan**.

### Detail Implementasi Aktual

1. **Backend**:
   - **0 WebSocket Gateway** dan **0 endpoint SSE** pada `NotificationModule`.
   - `InAppService.storeAndPublish()` (`in-app.service.ts:8-21`) mengeksekusi `redis.publish('notif:live:' + userId, JSON.stringify(...))` untuk setiap notifikasi in-app, namun **0 subscriber** yang mendengarkan channel tersebut (`TD-19`).
2. **Klien B2B (`b2b-workspace`)**:
   - `useUnreadNotificationCount()` menyetel `refetchInterval: false` dan `refetchOnWindowFocus: false` (`useNotifications.ts:43-44`); badge hanya diperbarui saat mount awal, saat popover bel diklik, atau klik tombol muat ulang manual.
3. **Klien Mobile (`mobile-larisin-code`)**:
   - `useUnreadNotificationCount()` melakukan polling `GET /api/v1/notifications/unread-count` setiap `60_000 ms` (`staleTime: 30_000`) saat pengguna terotentikasi.
4. **Klien B2C (`b2c-workspace`)**:
   - Belum mengonsumsi `/api/v1/notifications/*`; update pesanan *real-time* di `/account/orders` tetap dilayani `PaymentGateway`.

> [!WARNING] Implementation Note
> 1. **Orphan Redis Pub/Sub (`TD-19`)**: Pemanggilan `redis.publish('notif:live:${userId}', ...)` saat ini berhasil secara teknis (mengembalikan jumlah subscriber `0`), tetapi tidak ada penerima yang memproses pesannya.
> 2. **Teks UI B2B Menyesatkan**: Footer `NotificationCenter.tsx:435` di `b2b-workspace` menampilkan *"Disinkronkan otomatis dengan Notification Center"* padahal polling otomatis dan focus-refetch sedang dimatikan.
> 3. **Pelajaran dari `PaymentGateway` vs `ChatGateway`**: Bila suatu saat tim membangun `NotificationGateway`, **wajib** memakai namespace terisolasi `/notifications` (bukan namespace default `/`) dan **dilarang** menuliskan `cors: { origin: true }` pada dekorator `@WebSocketGateway` agar whitelist `SocketIoAdapter` tidak tertimpa (lihat [Payment ADR-0006](../../payment-module/90-decisions/ADR-0006-eventemitter2-websocket-isolation-from-chat.md)).

### Positive Consequences

- **Zero Risiko Gangguan pada Chat & Payment WebSocket**: Tidak ada interaksi *handshake* tambahan yang berisiko memutus `ChatGateway` atau `PaymentGateway`.
- **Operasional Sederhana & Stateless**: Seluruh 7 endpoint user di `NotificationController` murni REST stateless tanpa manajemen *heartbeat*, *reconnection storm*, atau *sticky session* load balancer.
- **Konsumsi Koneksi Redis Rendah**: Tidak membuka koneksi Redis `SUBSCRIBE` per request SSE yang dapat menghabiskan batas koneksi Redis.

### Negative Consequences

- **Pengalaman Admin & Seller Tidak Instan**: Seller yang membuka dashboard tidak langsung melihat lonjakan badge ketika pesanan baru masuk (selain bug `userId = shopId` yang juga harus diperbaiki terlebih dahulu).
- **Pub/Sub `notif:live:{userId}` Terbuang**: Setiap notifikasi in-app tetap melakukan 1 round-trip `PUBLISH` ke Redis yang belum dimanfaatkan.
- **Delay hingga 60 Detik di Mobile**: Badge tab notifikasi di aplikasi mobile bisa tertinggal hingga 1 menit dibanding kejadian nyata.

### Revisit Triggers (Kapan Membangun `/notifications` WebSocket Namespace?)

Keputusan ini akan ditinjau ulang untuk beralih ke `NotificationGateway` ber-namespace terisolasi `/notifications` (dengan `@socket.io/redis-adapter` + `SocketAuthService`) apabila:

1. Bug `SEC-07` (`userId = shopId` untuk seller) dan `B2B markAsRead 404` telah diperbaiki sehingga inbox B2B berfungsi 100%.
2. Tim Produk meluncurkan **B2C Notification Bell** (lihat blueprint di [B2C Storefront & Real-Time Gap](../60-frontend-integration/b2c-storefront-and-realtime-gap.md)) dan membutuhkan notifikasi *toast* instan lintas halaman.
3. Beban polling `GET /api/v1/notifications/unread-count` mulai memengaruhi kapasitas pool `DB_POOL_MAX_NOTIFICATION=2` pada jam sibuk (*flash sale*).

---

## Pros and Cons of the Options

### Opsi 1: `NotificationGateway` di Shared Namespace `/`

- **Good**, karena klien B2C bisa berbagi satu koneksi socket dengan Chat dan Payment.
- **Bad**, karena risiko tinggi konflik `handleConnection`/disconnect dan override CORS dengan `ChatGateway` dan `PaymentGateway`.

### Opsi 2: SSE `GET /api/v1/notifications/stream`

- **Good**, karena protokol HTTP standar, ringan untuk arah server → klien, dan memiliki auto-reconnect bawaan browser (`EventSource`).
- **Bad**, karena terbentur batas 6 koneksi paralel HTTP/1.1 per origin pada browser, memerlukan manajemen *fan-out* subscriber Redis terpusat agar tidak membuka 1 koneksi Redis per klien, serta `EventSource` native tidak mendukung header `Authorization` kustom tanpa polyfill (harus mengandalkan cookie HttpOnly).

### Opsi 3: REST On-Demand / Polling Ringan (Dipilih Sementara)

- **Good**, karena paling aman, stateless, nol risiko regresi pada gateway lain, dan sesuai kapasitas aktual klien B2B/B2C/Mobile saat ini.
- **Bad**, karena tidak menghadirkan notifikasi instan tanpa refresh/polling, serta meninggalkan `notif:live:${userId}` tanpa subscriber.

---

## Referensi Silang

- [Payment Module ADR-0006 — Isolasi WebSocket `PaymentGateway` dari `ChatGateway`](../../payment-module/90-decisions/ADR-0006-eventemitter2-websocket-isolation-from-chat.md)
- [Notification Inbox & Unread Sync](../20-business-flows/notification-inbox-and-unread-sync.md)
- [B2B Notification Center UI](../60-frontend-integration/b2b-notification-center-ui.md)
- [B2C Storefront & Real-Time Gap](../60-frontend-integration/b2c-storefront-and-realtime-gap.md)
- [Redis Keys & Pub/Sub](../10-data-model/redis-keys-and-pubsub.md)
