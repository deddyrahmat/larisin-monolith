---
title: Pola Key Redis, Presence, Unread & Batas Skalabilitas Chat
module: chat-module
doc_type: reference
status: stable
owner: "@team-chat"
last_reviewed: 2026-11-27
source_of_truth:
  - src/core/infrastructure/redis/redis.module.ts
  - src/modules/notification/service/redis.service.ts
  - src/modules/chat/gateway/chat.gateway.ts
  - src/modules/chat/service/room.service.ts
  - src/modules/chat/service/message.service.ts
  - src/modules/chat/controller/message.controller.ts
  - src/modules/chat/controller/sse.controller.ts
  - src/core/adapters/socket-io.adapter.ts
---

# Pola Key Redis, Presence, Unread & Batas Skalabilitas Chat

**Chat Module** mengandalkan Redis (DB 0, melalui `ioredis` di global `RedisModule`) untuk mengelola status *online presence*, penghitung pesan belum terbaca (*unread count*), indikator mengetik (*typing*), cache akses room, cache profil pengirim, dan sesi unggah video *multipart*.

Secara fisik, seluruh operasi Redis menggunakan `RedisService` yang berada di **`src/modules/notification/service/redis.service.ts`** (diekspos secara global oleh `src/core/infrastructure/redis/redis.module.ts`). Untuk dokumentasi menyeluruh seluruh key Redis milik `NotificationModule` dan saluran Pub/Sub `notif:live:*`, lihat [Notification Module — Redis Keys & Pub/Sub](../../notification-module/10-data-model/redis-keys-and-pubsub.md).

---

## 1. Inventaris Lengkap 8 Pola Key Redis Chat Module

Terdapat tepat **8 pola key Redis** yang digunakan oleh Chat Module: **5 pola** dikelola melalui method domain khusus di `RedisService`, dan **3 pola** dikelola melalui method generik (`get`/`set`/`del`/`hset`/`hgetall`).

| # | Pola Key Redis | Tipe Data | TTL Aktual | Produsen (Write/Del) | Konsumen (Read) | Status Audit & Catatan Kritis |
|---|---|---|---|---|---|---|
| 1 | `online:{userId}` | `STRING` (`socketId`) | `ONLINE_PRESENCE_TTL` (default **30s**) | `RedisService.setOnlineStatus`, `refreshOnlineStatus`, `removeOnlineStatus` (dipanggil `ChatGateway`) | `RedisService.isUserOnline()` (`RoomService.enrichRoomDetail`, `ChatGateway.getOnlineParticipants`) | **Bug Multi-Tab**: 1 key per `userId` menimpa `socketId` tab lain; disconnect 1 tab menghapus status daring seluruh tab. |
| 2 | `online_map` | `HASH` (`field: userId`, `val: socketId`) | **Tidak ada TTL (Unbounded)** | `HSET` di `setOnlineStatus`, `HDEL` di `removeOnlineStatus` | **Tidak pernah dibaca (0 callers)** | **Memory Leak (P2)**: Jika koneksi terputus tak wajar (server restart/network drop), entri tetap menumpuk selamanya karena Redis tidak punya TTL per field hash. |
| 3 | `unread_rooms:{userId}` | `HASH` (`field: roomId`, `val: count`) | **Tidak ada TTL** (dihapus via `HDEL` saat dibaca) | `HINCRBY` di `incrementUnreadCount`, `HDEL` di `resetUnreadCount` | `HGET` di `getRoomUnreadCount`, `HVALS` di `getTotalUnreadCount` | **Pola Kanonik O(M)**: Menggantikan pola lama `KEYS` yang memblokir Redis; dipakai oleh WS `unread_update`, SSE `unread`, dan `GET /unread-summary`. |
| 4 | `unread:{userId}:{roomId}` | `STRING` (integer counter) | **Tidak ada TTL** (dihapus via `DEL` saat dibaca) | **Dual-Write**: `INCR` di `incrementUnreadCount`, `DEL` di `resetUnreadCount` | Fallback `GET` di `getRoomUnreadCount` bila field di hash belum ada | Dipertahankan untuk kompatibilitas mundur; menimbulkan 2x round-trip Redis pada setiap increment dan reset. |
| 5 | `typing:{roomId}:{userId}` | `STRING` (`'1'`) | **3 detik** | `setTypingIndicator` (`typing_start`), `removeTypingIndicator` (`typing_stop`) | **Tidak pernah dibaca (0 callers)** | **Write-Only Key (P2)**: Server memancarkan event `user_typing`/`user_stopped_typing` langsung via Socket.IO tanpa pernah membaca key Redis ini. |
| 6 | `room_access:{roomId}:{userId}` | `STRING` (`'1'` atau `'0'`) | `'1'`: **300s** (5 menit); `'0'`: **5s** | `RoomService.validateRoomAccess()` (`L157`, `L168`, `L178`, `L187`) | `RoomService.validateRoomAccess()` (`L152-153`) | **Dead Negative Cache `'0'` (P2)**: Baris `L153` hanya memeriksa `if (cached === '1') return true`, sehingga nilai `'0'` yang ditulis di `L187` tidak pernah dibaca/digunakan! Selain itu, tidak ada invalidasi saat staf toko dicabut. |
| 7 | `user_cache:{userId}:{shopId\|'none'}` | `HASH` (`name`, `avatar`) | **300s** (5 menit) | `MessageService.getSenderInfo()` (`L120`, `L129`) | `MessageService.getSenderInfo()` (`L112-113`) | Mengurangi panggilan berulang ke `VENDOR_CONTRACT.getShopById` dan `USER_CONTRACT.getUserById` saat memuat riwayat 30–50 pesan. |
| 8 | `chat_video_session:{sessionId}` | `STRING` (JSON payload sesi) | **86.400s** (24 jam) | `MessageController.initiateVideoUpload()` (`L208`), `completeVideoUpload()` (`L346`), `abortVideoUpload()` (`L384`) | `MessageController.uploadVideoPart()` (`L277`), `completeVideoUpload()` (`L318`), `abortVideoUpload()` (`L375`) | Menyimpan `{ sessionId, userId, roomId, uploadId, filePath, fileName, fileSize, mimeType, totalParts }`. Saat ini **0 pemanggil frontend** memakai rute video *chunked*. |

---

## 2. Siklus Hidup Presence, Unread & Caching

```mermaid
sequenceDiagram
    autonumber
    actor Client as Browser / App
    participant GW as ChatGateway
    participant RDS as RedisService (Redis DB 0)
    participant SSE as SseController (EventEmitter2)

    Note over Client,RDS: 1. Koneksi & Heartbeat (Presence)
    Client->>GW: WS Connect (Auth via SocketAuthService)
    GW->>RDS: SET online:{userId} {socketId} EX 30<br/>HSET online_map {userId} {socketId}
    loop Setiap 20 detik
        Client->>GW: emit("heartbeat")
        GW->>RDS: SET online:{userId} {socketId} EX 30
    end

    Note over Client,SSE: 2. Pesan Baru untuk Partisipan Tidak Aktif di Room
    GW->>RDS: HINCRBY unread_rooms:{targetUser} {roomId} 1<br/>INCR unread:{targetUser}:{roomId}
    GW->>RDS: HVALS unread_rooms:{targetUser} -> totalUnread
    GW-->>Client: emit("unread_update", { totalUnread }) ke room user:{targetUser}
    GW->>SSE: eventEmitter.emit("chat.unread.{targetUser}", { totalUnread })
    SSE-->>Client: SSE data: {"totalUnread": N}

    Note over Client,SSE: 3. Membaca Room (join_room / mark_as_read)
    Client->>GW: emit("join_room" / "mark_as_read", { roomId })
    GW->>RDS: HDEL unread_rooms:{userId} {roomId}<br/>DEL unread:{userId}:{roomId}
    GW->>RDS: HVALS unread_rooms:{userId} -> totalUnread
    GW-->>Client: emit("unread_update") + EventEmitter2 -> SSE
```

---

## 3. Anomali Redis yang Terverifikasi di Kode

> [!WARNING] Implementation Note: 5 Utang Teknis & Bug Redis Aktual
>
> 1. **Kebocoran Memori `online_map`**: `RedisService.setOnlineStatus()` menulis `HSET online_map userId socketId` tanpa mekanisme kedaluwarsa atau pembersihan berkala. Jika pod direstart atau koneksi terputus tanpa `handleDisconnect`, hash `online_map` terus tumbuh tanpa pernah dibaca oleh fitur mana pun.
> 2. **Bug Multi-Tab pada `online:{userId}`**: Jika satu akun (misalnya admin toko) membuka 2 tab browser, `tab-2` menimpa `online:{userId}` dengan `socketId-2`. Ketika `tab-1` ditutup, `handleDisconnect` langsung memanggil `DEL online:{userId}`, menjadikan pengguna tampak *offline* padahal `tab-2` masih aktif. Solusi jangka panjang adalah menyimpan himpunan (`SADD online_sockets:{userId} {socketId}`).
> 3. **Key *Write-Only* `typing:{roomId}:{userId}`**: Setiap ketikan menulis/menghapus key Redis, namun `ChatGateway` langsung menyiarkan `socket.to(roomId).emit('user_typing', ...)` tanpa membaca Redis. Ini menambah beban penulisan Redis tanpa manfaat fungsional.
> 4. **Dead Negative Cache `'0'` di `room_access:{roomId}:{userId}`**: Penulisan `'0'` ber-TTL 5 detik pada `RoomService.ts:187` tidak memiliki percabangan `if (cached === '0') return false;` di awal fungsi (`L153`). Setiap permintaan tak berizin berulang tetap memukul PostgreSQL (`room_participants` + `rooms`) dan `USER_CONTRACT`.
> 5. **Cache Positif `room_access:*` Tidak Terinvalidasi**: Saat peran staf toko dicabut di `VendorModule`, cache `'1'` bertahan hingga 300 detik (dan baris permanen `room_participants` di PostgreSQL membuat akses tetap hidup melebihi 300 detik).

---

## 4. Keterbatasan Horizontal Scaling (Single-Instance Only)

Meskipun Redis sudah terhubung dan `RedisService` memiliki client `subscriber` (`publish`/`subscribe`), **Chat Module saat ini HANYA aman dijalankan pada 1 instance (single pod/process)**:

1. **Socket.IO Tanpa Redis Adapter**: `SocketIoAdapter` (`src/core/adapters/socket-io.adapter.ts`) memakai *in-memory adapter* bawaan Socket.IO. Paket adapter Redis Socket.IO **tidak terpasang** di `package.json`. Akibatnya:
   - `this.server.to(roomId).emit('new_message', ...)` hanya menjangkau socket yang menempel di instance pengirim.
   - `this.server.in(roomId).fetchSockets()` di `incrementUnreadForAbsentParticipants()` hanya melihat socket lokal, sehingga partisipan yang sedang membuka room di instance lain tetap dianggap absen dan mendapat tambahan *unread count* palsu.
2. **SSE Tanpa Redis Pub/Sub**: `SseController` berlangganan `this.eventEmitter.on('chat.unread.' + userId, ...)` yang murni *in-process* (`EventEmitter2`). Jika pesan masuk di Instance A sementara koneksi SSE pembeli terbuka di Instance B, pembaruan *badge* SSE tidak akan pernah terkirim.

Langkah konkret untuk menaikkan kapabilitas ke *multi-instance* (pemasangan Redis Adapter Socket.IO dan pemindahan event `chat.unread.*` ke Redis Pub/Sub) tersedia di [50-guides/refactoring-order-prisma-and-scaling-ws.md](../50-guides/refactoring-order-prisma-and-scaling-ws.md).
