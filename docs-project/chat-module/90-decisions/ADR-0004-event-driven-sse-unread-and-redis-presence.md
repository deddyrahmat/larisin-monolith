---
title: "ADR-0004: Event-Driven SSE Unread (EventEmitter2 + 30s Keepalive) & Redis Presence"
module: chat-module
doc_type: adr
status: stable
owner: "@team-chat"
last_reviewed: 2026-11-27
source_of_truth:
  - src/modules/chat/controller/sse.controller.ts
  - src/modules/chat/gateway/chat.gateway.ts
  - src/modules/chat/service/room.service.ts
  - src/modules/notification/service/redis.service.ts
---

# ADR-0004: Event-Driven SSE Unread (`EventEmitter2` + 30s Keepalive) & Redis Presence

- **Status**: `accepted`
- **Tanggal**: 2026-11-27
- **Pemilik**: `@team-chat`
- **Modul Terdampak**: `ChatModule`, `NotificationModule` (`RedisService`), `EventEmitter2`

---

## 1. Context and Problem Statement

Tampilan *unread badge* pada Navbar B2C Storefront sebelumnya mengandalkan *polling* interval 15 detik di sisi SSE/klien dan state lokal React terisolasi. Akibatnya:

1. **Beban Redis/DB Tidak Perlu**: Ribuan pengguna yang hanya membuka halaman katalog terus memicu query pembacaan `unread` setiap 15 detik meskipun tidak ada pesan baru.
2. **Stale Badge Saat Membuka Room**: Saat pengguna membuka percakapan (`/chat/[roomId]`), angka badge di Navbar tetap macet hingga pengguna menekan refresh (F5) karena tidak ada jalur *push* balik dari server saat `join_room` / `mark_as_read`.
3. **Status Presence & Typing Bersifat Ephemeral**: Status *online*, indikator *typing*, penghitung *unread* per room, dan cache izin akses room tidak cocok disimpan di PostgreSQL `larisin_chats` karena frekuensi mutasinya sangat tinggi dan berumur pendek (*short-lived*).

Bagaimana cara menyajikan pembaruan *unread*, *presence*, dan *typing* secara reaktif dengan biaya infrastruktur minimal di arsitektur modular monolith?

---

## 2. Decision Drivers

- Menghilangkan *background polling* periodik pada SSE dan REST demi menjaga kapasitas `DB_POOL_MAX_CHAT=2` dan Redis.
- Menyediakan jalur cadangan (*fallback*) SSE yang ringan apabila koneksi WebSocket B2C terblokir firewall/proxy korporat (> 5 detik).
- Memakai ulang infrastruktur `RedisService` yang sudah aktif di monolith tanpa menambah driver koneksi Redis baru pada Fase 1.
- Menjaga koneksi SSE tetap hidup melewati *reverse proxy* / *load balancer* tanpa membebani Redis maupun PostgreSQL.

---

## 3. Considered Options

- **Opsi 1 (Dipilih)**: **Event-Driven SSE (`EventEmitter2` `chat.unread.${userId}` + 30s Comment Ping Keepalive) + Primary WS `unread_update` + 8 Pola Key Redis di `RedisService`**.
- **Opsi 2**: Mempertahankan interval polling 15 detik di SSE (`interval(15000)`) atau REST polling di frontend.
- **Opsi 3**: Langsung memakai Redis Pub/Sub (`SUBSCRIBE`/`PUBLISH`) untuk setiap koneksi SSE sejak single-instance MVP.

---

## 4. Decision Outcome

Dipilih **Opsi 1**:

1. **Event-Driven SSE (`src/modules/chat/controller/sse.controller.ts`)**:
   - Endpoint `GET /api/v1/chat/sse/unread` (`@UseGuards(JwtAuthGuard)`, `@Sse('unread')`) hanya membaca Redis **satu kali** saat koneksi dibuka (`getTotalUnreadCount(userId)`).
   - Selanjutnya, stream hanya mendaftarkan listener `EventEmitter2` pada channel `chat.unread.${userId}` (`L50-59`) yang dipancarkan oleh `ChatGateway` setiap kali total unread berubah (`join_room`, `mark_as_read`, atau pesan masuk untuk peserta yang tidak aktif di room).
   - Untuk mencegah *idle timeout* dari proxy/Nginx, server mengirim komentar SSE ringan `{ comment: 'ping' }` setiap **30 detik** (`L63-69`) tanpa menyentuh Redis atau DB, serta membersihkan timer dan listener saat koneksi ditutup (`L72-75`).
2. **8 Pola Key Redis untuk State Ephemeral**:
   - **5 pola domain di `src/modules/notification/service/redis.service.ts`**: `online:{userId}` (TTL 30s), `online_map` (Hash), `unread:{userId}:{roomId}` (counter), `unread_rooms:{userId}` (Hash `HVALS` O(M) anti-`KEYS`), dan `typing:{roomId}:{userId}` (TTL 5s).
   - **3 pola generik via `get/set/del`**: `room_access:{roomId}:{userId}` (cache otorisasi), `user_cache:{role}:{userId}` (cache profil pengirim), dan `chat_video_session:{uploadId}` (TTL 24 jam).
3. **Dual-Layer Sync di B2C Storefront**:
   - Klien B2C menjadikan WebSocket `unread_update` sebagai transport utama dan baru mengaktifkan SSE `EventSource` apabila WS gagal terkoneksi selama >= 5 detik (*Single Transport Guarantee*).

### Positive Consequences

- Zero polling ke Redis maupun PostgreSQL selama pengguna *idle* di halaman katalog.
- Pembaruan badge terjadi dalam milidetik baik via WebSocket (`unread_update`) maupun fallback SSE (`chat.unread.${userId}`).
- Penggunaan Hash `unread_rooms:{userId}` dengan `HVALS` menghindari perintah berbahaya `KEYS *` di produksi Redis.

### Negative Consequences

- **Batas Single-Instance (`EventEmitter2` In-Memory)**: Jika monolith dijalankan > 1 replika, event `chat.unread.${userId}` yang dipancarkan di Pod A tidak akan diterima koneksi SSE di Pod B (**P2-2**).
- **Risiko `MaxListenersExceededWarning`**: Pengguna yang membuka > 10 tab browser bersamaan akan mendaftarkan > 10 listener pada event name yang sama di `EventEmitter2` (**P2-2**).
- **Keterbatasan B2B `EventSource`**: Native browser `EventSource` tidak dapat mengirim header kustom `X-Client-App: b2b-portal`, sehingga SSE ini saat ini hanya dimanfaatkan secara native oleh B2C Storefront.

> [!WARNING] Implementation Note: Celah Aktual Redis & Presence (Temuan P2-1, P2-2, P2-3, P3-2)
> 1. **P2-1 (Offline Presence & Hardcoded Online)**: Pada `ChatGateway.handleDisconnect` (`src/modules/chat/gateway/chat.gateway.ts:87-93`), `socket.rooms` sudah dikosongkan oleh Socket.IO sehingga `presence_update: { isOnline: false }` tidak pernah terkirim; selain itu `RoomService.findRoomsByUserId` (`L308`) meng-*hardcode* `isOnline: true`.
> 2. **P2-3 (Unbounded `online_map` & Multi-Tab Overwrite)**: Hash `online_map` di `redis.service.ts:69-78` tidak pernah memiliki TTL/pembersihan otomatis dan menutup 1 dari 2 tab langsung menghapus status online user.
> 3. **P3-2 (Ownership Coupling)**: Lima method Redis milik Chat saat ini hidup di dalam `src/modules/notification/service/redis.service.ts`, menciptakan ketergantungan lintas-modul yang sebaiknya diekstrak ke `CoreRedisModule` + `ChatRedisService`.

### Revisit Triggers

- Saat deployment berpindah dari 1 instance ke multi-instance (> 1 pod): wajib migrasi distribusi `chat.unread.${userId}` dari `EventEmitter2` ke **Redis Pub/Sub** (bersamaan dengan `@socket.io/redis-adapter`).
- Saat memperbaiki `online_map` menjadi Redis Set per user `online_sockets:{userId}` (**P2-3**) dan memindahkan 5 method Redis keluar dari `NotificationModule` (**P3-2**).

---

## 5. Pros and Cons of the Options

| Opsi | Pro | Kontra |
| --- | --- | --- |
| **Opsi 1: EventEmitter2 SSE + 30s Keepalive + Redis State (Dipilih)** | Zero polling; latensi real-time; hemat koneksi Redis & DB; sangat sederhana di single-instance. | Tidak bekerja lintas pod tanpa Redis Pub/Sub; rentan `MaxListenersExceededWarning` di banyak tab. |
| **Opsi 2: Interval Polling 15s** | Tidak butuh state event di memori. | Menimbulkan beban konstan O(N pengguna) ke Redis setiap 15 detik dan UX badge terasa lambat/macet. |
| **Opsi 3: Redis Pub/Sub Penuh Sejak Hari 1** | Langsung siap *horizontal scaling* sejak awal. | Membutuhkan koneksi subscriber Redis terdedikasi dan manajemen lifecycle multiplexer sejak MVP single-instance. |

---

## 6. Referensi Silang

- [Model Data Redis: 8 Pola Key & Presence](../10-data-model/redis-keys-and-presence.md)
- [Alur Bisnis: Presence, Typing & Unread Sync](../20-business-flows/presence-typing-and-unread-sync.md)
- [Referensi API Media Upload & SSE](../30-api-reference/media-upload-and-sse.md)
- [Notification Module: Redis Keys & Pub/Sub](../../notification-module/10-data-model/redis-keys-and-pubsub.md)
- [Panduan Refactor OrderPrisma & Scaling WS Multi-Instance](../50-guides/refactoring-order-prisma-and-scaling-ws.md)
