---
title: Pengiriman Pesan Real-Time, Idempotensi & Riwayat Cursor
module: chat-module
doc_type: explanation
status: stable
owner: "@team-chat"
last_reviewed: 2026-11-27
source_of_truth:
  - src/modules/chat/gateway/chat.gateway.ts
  - src/modules/chat/service/chat-messaging.service.ts
  - src/modules/chat/service/message.service.ts
  - src/modules/chat/repository/message.repository.ts
  - src/modules/chat/controller/message.controller.ts
  - src/modules/chat/dto/ws-message.dto.ts
  - src/modules/chat/domain/chat-domain.error.ts
  - src/core/ws/ws-ack.ts
  - src/prisma/chat/schema.prisma
---

# Pengiriman Pesan Real-Time, Idempotensi & Riwayat Cursor

## 1. Konteks, Aktor & Prakondisi

- **Tujuan Bisnis**: Menjamin pengiriman pesan transaksi secara *real-time* dengan latensi rendah, kebal terhadap duplikasi saat jaringan klien tidak stabil (*retry* otomatis dengan `clientMessageId`), serta menyediakan pembacaan riwayat pesan *infinite scroll* yang efisien melalui paginasi berbasis *cursor*.
- **Aktor Terlibat**:
  - **Pengirim (`BUYER` / `VENDOR`)**: Mengirim event Socket.IO `send_message` dengan `clientMessageId` untuk *optimistic UI*, atau memuat pesan lama lewat `GET /api/v1/chat/rooms/:roomId/messages`.
  - **Penerima (Partisipan Room)**: Menerima event `new_message` bila sedang bergabung di room Socket.IO, atau menerima kenaikan *unread count* + event `unread_update` / SSE bila tidak berada di room.
  - **ChatGateway, ChatMessagingService, MessageService, MessageRepository, RoomService**: Menjalankan orkestrasi validasi domain, pembuatan idempoten, pengayaan `senderInfo`, penyiaran, dan *acknowledgement* `WsAck`.
- **Prakondisi**:
  - Koneksi Socket.IO pengirim telah lolos *handshake* `SocketAuthService` dan terpasang `socket.userId` (diperiksa oleh `WsJwtGuard`).
  - Room berstatus `ACTIVE` di tabel `rooms`.

---

## 2. Diagram Alur (Sequence Diagram)

```mermaid
sequenceDiagram
    autonumber
    actor Sender as Pengirim (B2C / B2B)
    participant GW as ChatGateway (@SubscribeMessage send_message)
    participant CMS as ChatMessagingService
    participant RS as RoomService
    participant MS as MessageService
    participant PG as PostgreSQL (larisin_chats)
    participant RDS as RedisService
    actor Peer as Penerima di Room

    Sender->>GW: emit("send_message", { roomId, content, type?, metadata?, clientMessageId? }, ack)
    GW->>GW: WsJwtGuard cek socket.userId
    GW->>CMS: sendMessage(dto, { senderId, senderRoleFallback })
    CMS->>CMS: Validasi manual (roomId, content <= 2000, type enum)
    CMS->>RS: validateRoomAccess(roomId, senderId)
    RS-->>CMS: true
    CMS->>PG: roomRepository.findActiveWithParticipants(roomId)
    CMS->>MS: createIdempotent({ roomId, senderId, senderRole, type, content, metadata, clientMessageId })

    alt clientMessageId Sudah Ada di DB (Retry / P2002)
        MS->>PG: findFirst({ senderId, clientMessageId })
        MS-->>CMS: { message: existing, duplicate: true }
    else Pesan Baru
        MS->>PG: INSERT INTO messages
        MS-->>CMS: { message: created, duplicate: false }
        CMS->>PG: Promise.all([updateLastMessageAt, updateParticipantLastRead])
    end

    CMS->>MS: getSenderInfo(senderId, senderRole, room.shopId) (Redis user_cache 300s)
    CMS-->>GW: { message: EnrichedMessagePayload, duplicate }

    opt !socket.rooms.has(roomId)
        GW->>GW: await socket.join(roomId) (Recovery pasca reconnect)
    end

    opt !duplicate
        GW-->>Peer: server.to(roomId).emit("new_message", message)
        GW-->>Sender: (juga diterima pengirim jika berada di roomId)
        GW->>GW: incrementUnreadForAbsentParticipants(roomId, senderId)
        GW->>RDS: fetchSockets() -> HINCRBY unread_rooms:{absentUser}
        GW-->>Peer: notifyUnreadUpdate -> WS unread_update + EventEmitter2 chat.unread.{id}
    end

    GW-->>Sender: ACK wsOk(message) -> { success: true, data: EnrichedMessagePayload }
```

---

## 3. Tahapan Eksekusi & Aturan Bisnis

### 3.1 Validasi Domain & Penentuan `senderRole` (`ChatMessagingService.sendMessage`)

1. **Trim & Validasi Manual (`L46-59`)**:
   - `roomId` dan `content` wajib tidak kosong setelah `.trim()`; bila kosong → `ChatDomainError('VALIDATION_ERROR', 'Pesan tidak boleh kosong')`.
   - Panjang `content` maksimal **2000 karakter**; bila melebihi → `VALIDATION_ERROR`.
   - Jika `dto.type` dikirim, harus termasuk dalam `Object.values(MessageType)`.
2. **Validasi Akses & Status Room (`L61-71`)**:
   - Memanggil `roomService.validateRoomAccess(roomId, senderId)` → gagal melempar `ACCESS_DENIED`.
   - Memanggil `roomRepository.findActiveWithParticipants(roomId)` → jika null (room tidak ada atau sudah `CLOSED`) melempar `ROOM_ALREADY_CLOSED`.
3. **Resolusi `senderRole` (`L73-80`)**:
   - Mencari `participant.role` di `room.participants`. Jika tidak ditemukan secara defensif, memakai fallback: `senderRoleFallback === 'CUSTOMER' ? BUYER : VENDOR`.

### 3.2 Idempotensi Pesan (`MessageService.createIdempotent`)

Untuk mencegah pesan ganda ketika klien mengirim ulang akibat koneksi putus tepat sebelum menerima ACK:

1. Jika `clientMessageId` tersedia, lakukan *pre-check* via `messageRepository.findByClientMessageId(senderId, clientMessageId)`. Bila ditemukan, langsung kembalikan `{ message: existing, duplicate: true }`.
2. Jika belum ada, jalankan `INSERT INTO messages`.
3. Jika terjadi *race condition* antar dua retry bersamaan dan PostgreSQL mengembalikan Prisma error **`P2002`** pada *unique index* `[senderId, clientMessageId]`, catch block membaca kembali record yang sudah tersimpan dan mengembalikan `{ message: existing, duplicate: true }`.
4. Ketika `duplicate === true`, `ChatMessagingService` **tidak memperbarui** `lastMessageAt`/`lastReadAt` dan `ChatGateway` **tidak menyiarkan ulang** `new_message` maupun menambah *unread count*, tetapi tetap mengembalikan `wsOk(message)` agar *optimistic UI* pengirim dapat menyelesaikan rekonsiliasi.

### 3.3 Pengayaan `senderInfo` & Broadcast `new_message`

- `MessageService.getSenderInfo()` (`L102-134`) membaca Redis hash `user_cache:{userId}:{shopId|'none'}` (TTL 300s). Untuk pengirim ber peran `VENDOR`, nama dan avatar diambil dari `VENDOR_CONTRACT.getShopById(shopId)` agar pembeli selalu melihat nama dan logo toko (bukan nama pribadi staf). Untuk `BUYER`, nama diambil dari `USER_CONTRACT.getUserById(userId)`.
- Pengirim yang sempat terputus lalu *reconnect* otomatis dimasukkan kembali ke room Socket.IO (`if (!socket.rooms.has(dto.roomId)) await socket.join(dto.roomId)` di `chat.gateway.ts:164-166`).
- `this.server.to(dto.roomId).emit('new_message', message)` memancarkan payload `EnrichedMessagePayload` (termasuk `clientMessageId` dan `senderInfo`) ke seluruh socket di room tersebut.

### 3.4 Pengambilan Riwayat Berbasis Cursor (`GET /api/v1/chat/rooms/:roomId/messages`)

1. `MessageController.getMessages()` memverifikasi `validateRoomAccess` lalu membatasi `limit` pada rentang `1..50` (default `30`).
2. `MessageService.getMessageHistory()` meminta `safeLimit + 1` baris dari `MessageRepository.findByRoomId()` dengan `orderBy: { createdAt: 'desc' }`, `cursor: cursor ? { id: cursor } : undefined`, `skip: cursor ? 1 : 0`.
3. Jika hasil melebihi `safeLimit`, elemen terakhir dibuang (`messages.pop()`), `hasMore = true`, dan `nextCursor = messages[messages.length - 1].id`.
4. **Penting untuk Klien**: Daftar pesan dikembalikan dalam urutan **terbaru → terlama (`DESC`)**; frontend wajib membalik (*reverse*) urutan array saat merender *timeline* kronologis dari atas ke bawah.

---

## 4. Kontrak Data & Efek Samping (Database, Redis, Events)

- **Amplop ACK (`WsAck`)**:
  - Sukses: `{ "success": true, "data": { "id": "...", "roomId": "...", "senderId": "...", "senderRole": "BUYER", "type": "TEXT", "content": "...", "metadata": null, "clientMessageId": "...", "isDeleted": false, "deletedAt": null, "createdAt": "...", "senderInfo": { "name": "...", "avatar": "..." } } }`.
  - Gagal: `{ "success": false, "error": { "code": "ROOM_ALREADY_CLOSED", "message": "Chat ini sudah ditutup" } }`.
- **Database Writes**: `INSERT INTO messages`, `UPDATE rooms SET last_message_at = NOW()`, `UPDATE room_participants SET last_read_at = NOW()`.
- **Redis Writes**: `HSET user_cache:{userId}:{shopId|'none'}` (TTL 300s), serta `HINCRBY unread_rooms:{targetUser}` + `INCR unread:{targetUser}:{roomId}` bagi partisipan yang tidak sedang berada di room Socket.IO.
- **Internal Event**: `eventEmitter.emit('chat.unread.' + participant.userId, { totalUnread })` untuk setiap partisipan absen.

---

## 5. Penanganan Error & Edge Cases

| Kondisi | Kode Error (`WsAck` / HTTP) | Penanganan |
|---|---|---|
| Socket tidak terautentikasi (`!socket.userId`) | WS `WsException` (`UNAUTHORIZED`) | Ditangkap `GlobalExceptionFilter` (`host.getType() === 'ws'`), dipanggil ke ACK callback dan emit `exception`. |
| `roomId` / `content` kosong atau `content.length > 2000` | `wsFail('VALIDATION_ERROR', ...)` | Ditolak sebelum menyentuh DB. |
| User bukan partisipan / staf berizin | `wsFail('ACCESS_DENIED', ...)` | Dicegah pada tahap `validateRoomAccess`. |
| Room berstatus `CLOSED` atau tidak ditemukan | `wsFail('ROOM_ALREADY_CLOSED', ...)` | Pesan ditolak; klien harus menampilkan banner read-only. |
| Error tak terduga (mis. DB / Redis putus) | `wsFail('INTERNAL_SERVER_ERROR', ...)` | Dilog dengan stack trace; klien menjaga pesan di status gagal (*retryable*). |
| `clientMessageId` > 64 karakter | Error PostgreSQL (`VarChar(64)`) | Karena tidak ada `ValidationPipe` di WS, lolos ke DB dan jatuh ke `INTERNAL_SERVER_ERROR`! |

---

## 6. Batasan Keamanan, Performa & Implementation Notes

> [!WARNING] Implementation Note: 4 Temuan Audit Kritis pada Pipeline Pesan
>
> 1. **Ketiadaan `ValidationPipe` pada `ChatGateway` (Temuan P1)**: Dekorator `class-validator` di `WsSendMessageDto` (`@MaxLength(64)` pada `clientMessageId`, `@IsObject()` pada `metadata`, `@IsEnum(MessageType)`) **tidak pernah dijalankan** karena `ChatGateway` tidak memasang `@UsePipes(new ValidationPipe(...))`. Validasi saat ini hanya mengandalkan pengecekan manual terbatas di `ChatMessagingService`.
> 2. **Spoofing `MessageType.SYSTEM` (Temuan P1)**: Baris `ChatMessagingService:57` mengizinkan seluruh nilai `Object.values(MessageType)`, termasuk **`MessageType.SYSTEM`**. Pembeli atau penjual dapat mengirim pesan palsu bertipe `SYSTEM` (misalnya *"Pesanan dibatalkan, transfer ke rekening X"*) yang dirender frontend sebagai pengumuman resmi sistem!
> 3. **Potensi Stored XSS & URL Injection pada Media (`content` & `metadata`) (Temuan P1)**: Ketika klien mengirim `type: 'IMAGE' | 'VIDEO' | 'DOCUMENT'`, server **tidak memvalidasi** bahwa `content` adalah URL resmi dari `FILE_GATEWAY_BASE_URL` (tidak memakai `SafeStorageUrlValidator` dari `src/core/validators/safe-storage-url.validator.ts`) dan tidak memvalidasi/membatasi ukuran JSON `metadata`. Skema berbahaya seperti `javascript:` atau domain phishing eksternal dapat tersimpan di DB jika frontend tidak menyanitasi URL.
> 4. **Keterbatasan Pembaruan Daftar Inbox untuk Room Belum Di-join (Temuan P2)**: `this.server.to(dto.roomId).emit('new_message', message)` hanya dikirim ke socket yang telah memanggil `join_room(roomId)`, **tidak** disiarkan ke room personal `user:{participantId}`. Akibatnya, klien yang sedang berada di daftar inbox (atau membuka room lain) hanya menerima angka `unread_update` tanpa pratinjau pesan terbaru secara langsung, sehingga harus memicu refetch `GET /api/v1/chat/rooms`.

---

## 7. Referensi Lintas-Dokumen

- [Protokol WebSocket Gateway](../30-api-reference/websocket-gateway.md)
- [ADR-0003: WsAck Envelope & Idempotensi clientMessageId](../90-decisions/ADR-0003-ws-ack-envelope-and-client-message-id-idempotency.md)
- [RCA Pengiriman WebSocket & Optimistic UI](../99-history/2026-websocket-delivery-optimistic-ui-and-unread-sync-rca.md)
- [Panduan Hardening Chat Endpoints & WebSocket](../50-guides/protecting-chat-endpoints-and-ws.md)
- [Integrasi B2C Storefront Chat UI](../60-frontend-integration/b2c-storefront-chat-ui.md)
