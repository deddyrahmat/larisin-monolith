---
title: Presence, Indikator Mengetik & Sinkronisasi Unread Ganda (WS + SSE)
module: chat-module
doc_type: explanation
status: stable
owner: "@team-chat"
last_reviewed: 2026-11-27
source_of_truth:
  - src/modules/chat/gateway/chat.gateway.ts
  - src/modules/chat/controller/sse.controller.ts
  - src/modules/chat/controller/room.controller.ts
  - src/modules/chat/service/room.service.ts
  - src/modules/notification/service/redis.service.ts
  - src/core/interceptors/ResponseInterceptor.ts
---

# Presence, Indikator Mengetik & Sinkronisasi Unread Ganda (WS + SSE)

## 1. Konteks, Aktor & Prakondisi

- **Tujuan Bisnis**: Menyajikan pengalaman percakapan yang responsif dengan menampilkan status kehadiran daring (*online presence*), indikator lawan bicara sedang mengetik (*typing indicator*), serta menjaga angka *badge* pesan belum terbaca (*unread badge*) di *navbar* B2C/B2B tetap sinkron secara *real-time* tanpa *polling* berkala yang membebani Redis maupun PostgreSQL.
- **Aktor Terlibat**:
  - **Pembeli (B2C Storefront) & Penjual/Staf (B2B Seller Center)**: Mengirim `heartbeat`, `typing_start`, `typing_stop`, `mark_as_read`, mendengarkan event WS (`presence_update`, `user_typing`, `user_stopped_typing`, `unread_update`), dan berlangganan SSE `/api/v1/chat/sse/unread`.
  - **ChatGateway**: Mengelola room personal `user:{userId}`, pembaruan Redis presence/typing/unread, dan pemancaran event internal `chat.unread.${userId}`.
  - **SseController**: Mengubah event internal `EventEmitter2` menjadi *stream* `text/event-stream` dengan *keepalive* 30 detik.
  - **RedisService**: Menyimpan TTL presence 30s, typing 3s, dan dual-write counter unread.
- **Prakondisi**:
  - Aplikasi berjalan pada **1 instance** (single pod) agar `EventEmitter2` dan `server.in(roomId).fetchSockets()` akurat.
  - Untuk SSE, klien harus mampu mengirim autentikasi yang diterima `JwtAuthGuard` (cookie sesi yang valid atau mekanisme *fetch stream* dengan Bearer token).

---

## 2. Diagram Alur (Sequence Diagram)

```mermaid
sequenceDiagram
    autonumber
    actor Buyer as Buyer (Tab Halaman Produk / Navbar)
    actor Vendor as Vendor (B2B Chat Room)
    participant SSE as SseController (/api/v1/chat/sse/unread)
    participant GW as ChatGateway (Namespace /)
    participant BUS as EventEmitter2 (In-Process)
    participant RDS as RedisService (Redis DB 0)

    rect rgb(240, 248, 255)
        Note over Buyer,RDS: Fase 1 — Inisialisasi SSE Unread & Heartbeat Presence
        Buyer->>SSE: GET /api/v1/chat/sse/unread (JwtAuthGuard)
        SSE->>RDS: getTotalUnreadCount(buyerId) (HVALS unread_rooms:{buyerId})
        SSE-->>Buyer: Initial Push: data: {"totalUnread": 0}
        SSE->>BUS: on("chat.unread.{buyerId}", listener)
        loop Setiap 30 detik
            SSE-->>Buyer: :ping (SSE Comment Keepalive — Zero Redis Hit)
        end
        loop Setiap 20 detik (Client WS Aktif)
            Vendor->>GW: emit("heartbeat")
            GW->>RDS: SET online:{vendorId} {socketId} EX 30
        end
    end

    rect rgb(245, 255, 245)
        Note over Buyer,RDS: Fase 2 — Typing Indicator & Pengiriman Pesan Saat Buyer Absen dari Room
        Vendor->>GW: emit("typing_start", { roomId })
        GW->>RDS: SET typing:{roomId}:{vendorId} "1" EX 3
        GW-->>Vendor: socket.to(roomId).emit("user_typing", { userId, roomId })
        Vendor->>GW: emit("send_message", { roomId, content })
        GW->>GW: server.in(roomId).fetchSockets() -> Buyer tidak ada di roomId
        GW->>RDS: HINCRBY unread_rooms:{buyerId} {roomId} 1 & INCR unread:{buyerId}:{roomId}
        GW->>RDS: getTotalUnreadCount(buyerId) -> 1
        GW-->>Buyer: server.to("user:{buyerId}").emit("unread_update", { totalUnread: 1 })
        GW->>BUS: emit("chat.unread.{buyerId}", { totalUnread: 1 })
        BUS->>SSE: unreadListener({ totalUnread: 1 })
        SSE-->>Buyer: data: {"totalUnread": 1}
    end

    rect rgb(255, 248, 240)
        Note over Buyer,RDS: Fase 3 — Buyer Membuka Room & Reset Unread
        Buyer->>GW: emit("join_room" / "mark_as_read", { roomId })
        GW->>RDS: HDEL unread_rooms:{buyerId} {roomId} & DEL unread:{buyerId}:{roomId}
        GW->>RDS: getTotalUnreadCount(buyerId) -> 0
        GW-->>Buyer: WS unread_update { totalUnread: 0 } + SSE data: {"totalUnread": 0}
    end
```

---

## 3. Tahapan Eksekusi & Aturan Bisnis

### 3.1 Online Presence (TTL 30s) & Heartbeat (Interval 20s)

1. Saat `ChatGateway.handleConnection()` berjalan (`L80-85`), server memanggil `redisService.setOnlineStatus(userId, socket.id)` yang menyetel `online:{userId}` dengan TTL default **30 detik** (`ONLINE_PRESENCE_TTL=30`) serta menulis `HSET online_map {userId} {socketId}`, lalu memasukkan socket ke room personal `user:{userId}`.
2. Klien diwajibkan mengirim event `heartbeat` setiap **20 detik** (sebelum TTL 30 detik kedaluwarsa). `handleHeartbeat()` (`L227-233`) memanggil `refreshOnlineStatus()` untuk mereset TTL kembali ke 30 detik dan membalas `wsOk({ ok: true })`.
3. Saat `join_room` berhasil, server memancarkan `presence_update` (`{ userId, isOnline: true }`) ke seluruh anggota room dan mengembalikan daftar `onlineParticipants` di dalam `WsAck` berdasarkan `isUserOnline()` per partisipan.
4. Saat `leave_room` dipanggil, server mengeluarkan socket dari room dan memancarkan `presence_update` (`{ userId, isOnline: false }`).

### 3.2 Typing Indicator (TTL 3s)

- `typing_start` (`L190-199`): Menyimpan `typing:{roomId}:{userId} = '1'` (EX 3s) dan menyiarkan `user_typing` (`{ userId, roomId }`) ke seluruh socket lain di room menggunakan `socket.to(roomId)` (tidak balik ke pengirim).
- `typing_stop` (`L202-211`): Menghapus key Redis dan menyiarkan `user_stopped_typing` (`{ userId, roomId }`).

### 3.3 Dual-Layer Unread Sync (Redis + WebSocket + Event-Driven SSE)

1. **Penambahan Unread (`incrementUnreadForAbsentParticipants`, `L254-267`)**:
   - Hanya dijalankan saat `!duplicate`.
   - Memeriksa daftar socket yang sedang berada di `roomId` via `server.in(roomId).fetchSockets()`.
   - Bagi setiap partisipan yang `userId !== senderId` dan tidak memiliki socket aktif di `roomId`, server menjalankan `incrementUnreadCount(participant.userId, roomId)` (dual-write hash `unread_rooms:{userId}` + string `unread:{userId}:{roomId}`).
   - Menghitung `totalUnread` via `HVALS unread_rooms:{userId}` (kompleksitas `O(M)` berdasarkan jumlah room milik user).
2. **Pemancaran Ganda (`notifyUnreadUpdate`, `L43-46`)**:
   - **Jalur WebSocket**: `this.server.to('user:' + userId).emit('unread_update', { totalUnread })` — menjangkau tab yang memiliki koneksi Socket.IO aktif.
   - **Jalur SSE (`EventEmitter2`)**: `this.eventEmitter.emit('chat.unread.' + userId, { totalUnread })` — menjangkau `SseController` untuk tab halaman non-chat (misalnya *navbar* B2C Storefront).
3. **Reset Unread**: Terjadi pada dua aksi — `join_room` (`L117-123`) dan `mark_as_read` (`L215-224`): memperbarui `RoomParticipant.lastReadAt = NOW()`, menghapus field di `unread_rooms:{userId}` dan key `unread:{userId}:{roomId}`, lalu memancarkan `notifyUnreadUpdate` dengan saldo terbaru.
4. **REST Fallback & Inbox**:
   - `GET /api/v1/chat/unread-summary` membaca `getTotalUnreadCount(userId)` dan mengembalikan `{ totalUnread, rooms: [] }`.
   - `RoomService.findRoomsByUserId()` (`L299-304`) membaca `getRoomUnreadCount(userId, room.id)`; jika Redis 0/kosong, jatuh ke fallback komparasi DB `room.lastMessageAt > participant.lastReadAt ? 1 : 0`.

---

## 4. Kontrak Data & Efek Samping (Database, Redis, Events)

- **Stream SSE (`GET /api/v1/chat/sse/unread`)**:
  - `ResponseInterceptor` mem-bypass rute `@Sse()` sehingga *stream* murni dikirim oleh Fastify/NestJS.
  - Format event data: `data: {"totalUnread": 3}\n\n`.
  - Format *keepalive* tiap 30 detik: `:ping\n\n` (`comment: 'ping'`).
  - Saat koneksi ditutup klien, teardown RxJS membersihkan `clearInterval(keepAliveInterval)` dan `eventEmitter.removeListener(eventName, unreadListener)` untuk mencegah *memory leak*.
- **Event WS Keluar**:
  - `presence_update`: `{ userId: string, isOnline: boolean }`
  - `user_typing` / `user_stopped_typing`: `{ userId: string, roomId: string }`
  - `unread_update`: `{ totalUnread: number }`

---

## 5. Penanganan Error & Edge Cases

- **SSE tanpa `userId`**: Mengirim `{ totalUnread: 0 }` lalu langsung memanggil `subscriber.complete()`.
- **Kegagalan Redis pada Initial Push SSE**: Ditangkap `.catch()` dan dicatat lewat `Logger.error` tanpa menjatuhkan *stream* (listener `EventEmitter2` tetap terpasang).
- **`mark_as_read` / `typing_*` tanpa `roomId`**: Mengembalikan `wsFail('VALIDATION_ERROR', 'roomId wajib diisi')`.
- **Staf Toko Belum Pernah Masuk `RoomParticipant`**: Karena `incrementUnreadForAbsentParticipants` hanya melakukan iterasi atas `roomService.getParticipants(roomId)`, staf toko yang belum pernah membuka room tersebut sebelumnya **tidak akan menerima kenaikan unread count** di Redis sampai mereka pertama kali mengakses room.

---

## 6. Batasan Keamanan, Performa & Implementation Notes

> [!WARNING] Implementation Note: 6 Bug & Gap Aktual pada Presence, Typing & Unread
>
> 1. **Bug `handleDisconnect` `socket.rooms` Selalu Kosong (Temuan P2)**: Pada Socket.IO v4, ketika callback `disconnect` (`handleDisconnect` di `chat.gateway.ts:87-93`) dipanggil, Socket.IO **sudah mengeluarkan socket dari semua room**, sehingga `Array.from(socket.rooms)` kosong dan `presence_update { isOnline: false }` **tidak pernah terkirim** ke room mana pun! (Event yang tepat di Socket.IO v4 adalah `disconnecting`).
> 2. **Bug Multi-Tab Offline (Temuan P2)**: `handleDisconnect` langsung memanggil `removeOnlineStatus(socket.userId)` yang menghapus `online:{userId}` meskipun pengguna masih membuka aplikasi di tab lain.
> 3. **Hardcoded `isOnline: true` di Inbox (`RoomService.findRoomsByUserId`, Temuan P2)**: Baris `room.service.ts:294, 296, 308` secara eksplisit mengembalikan `isOnline: true` untuk semua `participants` dan `shopInfo` di daftar inbox `GET /api/v1/chat/rooms` tanpa pernah memanggil `redisService.isUserOnline()`! Status online nyata hanya diperiksa pada `GET /api/v1/chat/rooms/:roomId` (`enrichRoomDetail`).
> 4. **Membership IDOR pada `typing_start`, `typing_stop`, dan `mark_as_read` (Temuan P1)**: Ketiga handler di `ChatGateway` (`L190`, `L202`, `L214`) **tidak memanggil `validateRoomAccess(data.roomId, socket.userId)`**! Pengguna terautentikasi mana pun dapat menebak/mengetahui `roomId` lalu mengirim spam indikator mengetik (`user_typing`) ke percakapan orang lain. (Pada `mark_as_read`, `updateParticipantLastRead` akan gagal di DB jika bukan partisipan, tetapi tidak dicegah lebih awal).
> 5. **Keterbatasan B2B `EventSource` & HttpOnly Cookie**: `EventSource` native browser tidak mendukung header custom `Authorization: Bearer ...` maupun `x-client-app: b2b-portal`. Pada B2B Seller Center (yang memakai cookie `lrs_b2b_at` atau bearer in-memory), koneksi `EventSource` ke `/api/v1/chat/sse/unread` dapat gagal autentikasi atau salah memetakan `clientApp` ke default `b2c-storefront` jika tidak diatasi dengan *fetch-based SSE* atau *cookie routing* yang sesuai.
> 6. **`GET /api/v1/chat/unread-summary` Selalu `rooms: []` (Temuan P3)**: `RoomController.getUnreadSummary()` (`L130`) mengembalikan array `rooms` kosong yang di-*hardcode*, padahal data rincian per room sebenarnya sudah tersedia di hash Redis `HGETALL unread_rooms:{userId}`.

---

## 7. Referensi Lintas-Dokumen

- [Pola Key Redis, Presence & Unread](../10-data-model/redis-keys-and-presence.md)
- [ADR-0004: Event-Driven SSE Unread & Redis Presence](../90-decisions/ADR-0004-event-driven-sse-unread-and-redis-presence.md)
- [Media Upload & SSE API Reference](../30-api-reference/media-upload-and-sse.md)
- [RCA Pengiriman WebSocket & Unread Sync](../99-history/2026-websocket-delivery-optimistic-ui-and-unread-sync-rca.md)
- [Integrasi B2B Vendor Chat UI](../60-frontend-integration/b2b-vendor-chat-ui.md)
