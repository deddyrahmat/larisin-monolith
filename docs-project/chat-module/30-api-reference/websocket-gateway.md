---
title: Referensi WebSocket Gateway — ChatGateway (Socket.IO)
module: chat-module
doc_type: reference
status: stable
owner: "@team-chat"
last_reviewed: 2026-11-27
source_of_truth:
  - src/modules/chat/gateway/chat.gateway.ts
  - src/modules/chat/gateway/ws-jwt.guard.ts
  - src/modules/chat/gateway/socket-with-user.interface.ts
  - src/modules/chat/domain/chat-domain.error.ts
  - src/modules/chat/dto/join-room.dto.ts
  - src/modules/chat/dto/ws-message.dto.ts
  - src/modules/chat/service/chat-messaging.service.ts
  - src/core/adapters/socket-io.adapter.ts
  - src/core/ws/ws-ack.ts
  - src/modules/auth/session/socket-auth.service.ts
  - src/modules/payment/controller/payment.gateway.ts
---

# Referensi WebSocket Gateway — ChatGateway (Socket.IO)

`ChatGateway` (`src/modules/chat/gateway/chat.gateway.ts`) menangani seluruh komunikasi percakapan *real-time* berbasis **Socket.IO v4.8.3** yang terpasang ke HTTP server Fastify melalui custom adapter `SocketIoAdapter` (`src/core/adapters/socket-io.adapter.ts`).

## Konfigurasi Koneksi & Coexistence dengan `PaymentGateway`

| Parameter | Nilai Aktual | Referensi Kode |
| --- | --- | --- |
| Namespace | `/` (default namespace) | `chat.gateway.ts:25` |
| Path | `/socket.io/` | `chat.gateway.ts:27`, `socket-io.adapter.ts:30` |
| Transports | `['polling', 'websocket']` | `chat.gateway.ts:28`, `socket-io.adapter.ts:109` |
| Engine.IO v3 Compatibility | `allowEIO3: true` | `socket-io.adapter.ts:110` |
| Shared Server Cache | Ya — `httpServer:/socket.io/` dibagi dengan `PaymentGateway` | `socket-io.adapter.ts:34–41` |
| CORS Setting | **BUG P0-3**: `cors: { origin: true, credentials: true }` menimpa allowlist adapter! | `chat.gateway.ts:26`, `payment.gateway.ts:22`, `socket-io.adapter.ts:94,105–107` |

Untuk detail protokol sisi pembayaran yang berbagi namespace yang sama, lihat [Payment WebSocket Gateway](../../payment-module/30-api-reference/websocket-gateway.md).

## Autentikasi Handshake (`afterInit` & `SocketAuthService`)

Autentikasi chat dieksekusi pada **middleware handshake** (`server.use(...)` di `chat.gateway.ts:53–75`) sebelum event `connect` terpicu di client, sehingga mencegah *race condition* `join_room` sebelum token terverifikasi.

1. **Coexistence Bypass (`?orderId`)**: Jika `socket.handshake.query.orderId` ada (`chat.gateway.ts:56–58`), middleware `ChatGateway` langsung memanggil `next()` tanpa mengisi `socket.userId`, menyerahkan koneksi tersebut ke `PaymentGateway.handleConnection()`.
2. **Resolusi `clientApp`**: `SocketAuthService.authenticate()` (`socket-auth.service.ts:60–61`) membaca `handshake.auth.clientApp`. Jika bernilai `'b2b-portal'` maka `aud = 'larisin:portal'`; selain itu default ke `'b2c-storefront'` (`aud = 'larisin:storefront'`).
3. **Urutan Ekstraksi Token (4-Tier Priority, `socket-auth.service.ts:119–162`)**:
   - Tier 1: `handshake.auth.token` (in-memory JWT — direkomendasikan)
   - Tier 2: `handshake.query.token` (hindari di produksi karena terekam di access log)
   - Tier 3: Header `Authorization: Bearer <token>`
   - Tier 4: Header `Cookie` khusus nama cookie milik `clientApp` (`lrs_b2c_access` atau `lrs_b2b_access`, tanpa *cross-app cookie fallback*)
4. **Verifikasi JWT**: Memverifikasi tanda tangan HS256 menggunakan `JWT_SECRET` (fallback hardcoded `'larisin-default-jwt-secret-2026'` — lihat P1-7), mengecek `typ === 'access'` dan `aud === expectedAud`.
5. **Post-Connect (`handleConnection`, L80–85)**: Menyimpan status online di Redis (`online:{userId}` TTL 30s + `online_map`) dan otomatis `socket.join('user:' + socket.userId)`.

### Kode Error Handshake (`connect_error.data`)

| `err.data.code` | Penyebab |
| --- | --- |
| `UNAUTHORIZED` | Token tidak ditemukan di keempat tier ekstraksi |
| `TOKEN_EXPIRED` | JWT sudah melewati `exp` (`TokenExpiredError`) |
| `INVALID_TOKEN` | Tanda tangan tidak valid atau `payload.typ !== 'access'` |
| `SESSION_AUDIENCE_MISMATCH` | Token B2C dipakai pada `clientApp: 'b2b-portal'` atau sebaliknya |

### Contoh Koneksi Client (`socket.io-client`)

```ts
import { io } from 'socket.io-client';

const socket = io('http://localhost:8010', {
  path: '/socket.io/',
  transports: ['polling', 'websocket'],
  withCredentials: true,
  auth: {
    token: accessToken,          // opsional jika menggunakan HttpOnly cookie
    clientApp: 'b2c-storefront', // atau 'b2b-portal'
  },
});

socket.on('connect_error', (err: Error & { data?: { code?: string; message?: string } }) => {
  console.error('WS Auth Failed:', err.data?.code, err.data?.message);
});
```

## Format Standar ACK (`WsAck`)

Seluruh handler `@SubscribeMessage` di `ChatGateway` mengembalikan `WsAck<T>` dari `src/core/ws/ws-ack.ts`:

```ts
// Sukses — TANPA top-level key `event`!
{ success: true, data: T }

// Gagal — TANPA top-level key `event`!
{ success: false, error: { code: string, message: string, details?: unknown } }
```

> [!IMPORTANT] Mengapa Tanpa Top-Level `event`?
> Pada `@nestjs/websockets`, jika handler mengembalikan objek yang mengandung key `event` (mis. `{ event: 'pong', data: ... }`), NestJS akan memperlakukannya sebagai *emitted event* terpisah dan **TIDAK memanggil Socket.IO ACK callback** di client. Selalu gunakan helper `wsOk(data)` dan `wsFail(code, message)`.

## Referensi 7 Client-to-Server Events (`@SubscribeMessage`)

### 1. `join_room`

- **Guard**: `WsJwtGuard`
- **Validasi Akses**: Ya (`validateRoomAccess(roomId, socket.userId)`)
- **Request Payload (`JoinRoomDto`)**:

```json
{
  "roomId": "550e8400-e29b-41d4-a716-446655440000"
}
```

- **Side Effects**: `socket.join(roomId)` → `updateLastRead` → `redisService.resetUnreadCount` → broadcast `presence_update` (`isOnline: true`) ke room → emit `unread_update` ke `user:{userId}` + `EventEmitter2` `chat.unread.{userId}`.
- **ACK Sukses**:

```json
{
  "success": true,
  "data": {
    "roomId": "550e8400-e29b-41d4-a716-446655440000",
    "onlineParticipants": ["usr_customer_001", "usr_vendor_001"]
  }
}
```

- **ACK Error**: `VALIDATION_ERROR`, `ACCESS_DENIED`, `ROOM_NOT_FOUND`.

### 2. `leave_room`

- **Guard**: `WsJwtGuard`
- **Validasi Akses**: **TIDAK ADA (P1-1 IDOR)** — tidak mengecek apakah socket memang anggota room tersebut.
- **Request Payload**: `{ "roomId": "550e8400-e29b-41d4-a716-446655440000" }`
- **Side Effects**: `socket.leave(roomId)` dan broadcast `presence_update` (`isOnline: false`) ke `roomId`.
- **ACK Sukses**: `{ "success": true, "data": { "roomId": "550e8400-e29b-41d4-a716-446655440000" } }`

### 3. `send_message`

- **Guard**: `WsJwtGuard`
- **Validasi Akses**: Ya (`ChatMessagingService.sendMessage` memanggil `validateRoomAccess` + memastikan room berstatus `ACTIVE`).
- **Request Payload (`WsSendMessageDto`)**:

| Field | Tipe | Wajib | Aturan Aktual di Runtime |
| --- | --- | --- | --- |
| `roomId` | `string` | Ya | Non-empty setelah `.trim()` |
| `content` | `string` | Ya | Non-empty setelah `.trim()`, maksimal 2000 karakter (teks biasa atau URL File Gateway untuk lampiran) |
| `type` | `MessageType` | Opsional (default `TEXT`) | `'TEXT' \| 'IMAGE' \| 'VIDEO' \| 'DOCUMENT' \| 'SYSTEM'` (**P0-4: `SYSTEM` belum diblokir!**) |
| `metadata` | `Record<string, unknown>` | Opsional | Metadata lampiran (`filename`, `size`, `mimeType`, `fileId`) |
| `clientMessageId` | `string` | Opsional | Kunci idempotensi per `(senderId, clientMessageId)`, disarankan UUID/max 64 char |

- **Side Effects (jika `duplicate === false`)**:
  1. Simpan ke tabel `messages` (unik pada `(senderId, clientMessageId)` — race condition `P2002` ditangani secara idempotent di `message.service.ts:61–71`).
  2. Update `rooms.lastMessageAt` dan `room_participants.lastReadAt` pengirim.
  3. Auto-rejoin socket ke `roomId` jika belum berada di room (mis. pasca reconnect).
  4. Broadcast `new_message` ke seluruh socket yang sedang join di `roomId`.
  5. Untuk setiap partisipan lain yang **tidak memiliki socket aktif di dalam `roomId`** (`server.in(roomId).fetchSockets()`), increment Redis `unread_rooms:{userId}` + `unread:{userId}:{roomId}` dan panggil `notifyUnreadUpdate()`.
- **ACK Sukses**:

```json
{
  "success": true,
  "data": {
    "id": "msg-uuid-123",
    "roomId": "550e8400-e29b-41d4-a716-446655440000",
    "senderId": "usr_customer_001",
    "senderRole": "BUYER",
    "type": "TEXT",
    "content": "Apakah warna hitam ready?",
    "metadata": null,
    "clientMessageId": "temp-1732700012",
    "isDeleted": false,
    "deletedAt": null,
    "createdAt": "2026-11-27T10:35:00.000Z",
    "senderInfo": {
      "name": "Budi Santoso",
      "avatar": ""
    }
  }
}
```

### 4. `typing_start`

- **Guard**: `WsJwtGuard`
- **Validasi Akses**: **TIDAK ADA (P1-1 IDOR)**
- **Request Payload**: `{ "roomId": "550e8400-e29b-41d4-a716-446655440000" }`
- **Side Effects**: Set Redis `typing:{roomId}:{userId} = '1'` (TTL 3 detik), emit `user_typing` via `socket.to(roomId)` (tidak balik ke pengirim).
- **ACK Sukses**: `{ "success": true, "data": { "ok": true } }`

### 5. `typing_stop`

- **Guard**: `WsJwtGuard`
- **Validasi Akses**: **TIDAK ADA (P1-1 IDOR)**
- **Request Payload**: `{ "roomId": "550e8400-e29b-41d4-a716-446655440000" }`
- **Side Effects**: Hapus Redis `typing:{roomId}:{userId}`, emit `user_stopped_typing` via `socket.to(roomId)`.
- **ACK Sukses**: `{ "success": true, "data": { "ok": true } }`

### 6. `mark_as_read`

- **Guard**: `WsJwtGuard`
- **Validasi Akses**: **TIDAK ADA (P1-1 IDOR)** — jika user bukan partisipan room, `updateParticipantLastRead` akan melempar Prisma `P2025` dan ditangkap `GlobalExceptionFilter`!
- **Request Payload**: `{ "roomId": "550e8400-e29b-41d4-a716-446655440000" }`
- **Side Effects**: Update `room_participants.lastReadAt`, hapus unread room di Redis, emit `unread_update` + SSE `chat.unread.{userId}`.
- **ACK Sukses**: `{ "success": true, "data": { "roomId": "550e8400-e29b-41d4-a716-446655440000" } }`

### 7. `heartbeat`

- **Guard**: **TIDAK ADA `@UseGuards(WsJwtGuard)` (P1-3)** — hanya mengecek `if (socket.userId)` di dalam body handler.
- **Request Payload**: Tidak perlu (`{}` atau tanpa payload).
- **Side Effects**: Memperpanjang TTL Redis `online:{userId}` (`ONLINE_PRESENCE_TTL`, default 30 detik) dan memperbarui `online_map`. Disarankan dikirim client setiap 15–20 detik.
- **ACK Sukses**: `{ "success": true, "data": { "ok": true } }`

## Referensi 6 Server-to-Client Events (`emit`)

| Event | Target | Payload JSON | Catatan |
| --- | --- | --- | --- |
| `unread_update` | `user:{userId}` | `{ "totalUnread": 4 }` | Dikirim ke semua tab/device milik user |
| `presence_update` | `{roomId}` | `{ "userId": "usr_001", "isOnline": true }` | **Bug P2-1**: `isOnline: false` saat disconnect **tidak pernah terkirim** karena `socket.rooms` sudah kosong di `handleDisconnect` |
| `new_message` | `{roomId}` | `EnrichedMessagePayload` (identik dengan `data` ACK `send_message`) | Hanya dikirim ke socket yang sudah `join_room` — tidak dikirim ke `user:{userId}` |
| `user_typing` | `{roomId}` (exclude sender) | `{ "userId": "usr_001", "roomId": "rm-001" }` | Client disarankan menambah auto-timeout UI 3–5 detik |
| `user_stopped_typing` | `{roomId}` (exclude sender) | `{ "userId": "usr_001", "roomId": "rm-001" }` | Menghentikan indikator mengetik |
| `room_closed` | `{roomId}` | `{ "roomId": "rm-001", "reason": "ORDER_CANCELLED", "message": "Chat ini telah ditutup karena pesanan dibatalkan." }` | Dipicu `ChatListener` (`suborder.cancelled`, `suborder.returned`). Note: `ORDER_RETURNED` belum dipetakan di `chat.gateway.ts:269–276` sehingga memakai fallback `"Chat ini telah ditutup."` |

## Registrasi `ChatErrorCode` & Exception WebSocket

Definisi resmi pada `src/modules/chat/domain/chat-domain.error.ts`:

| Kode (`ChatErrorCode`) | Asal | Arti & Aksi Client |
| --- | --- | --- |
| `VALIDATION_ERROR` | `ChatGateway` / `ChatMessagingService` | `roomId` kosong, `content` kosong / >2000 karakter, atau `type` tidak valid |
| `ACCESS_DENIED` | `join_room` / `send_message` | User tidak lolos `validateRoomAccess(roomId, userId)` |
| `ROOM_NOT_FOUND` | `join_room` | Room tidak ada di DB |
| `ROOM_ALREADY_CLOSED` | `send_message` | Room tidak ditemukan atau `status !== 'ACTIVE'` — kunci input chat di UI |
| `INTERNAL_SERVER_ERROR` | Fallback `catch` | Error tidak terduga (DB/Redis timeout) — tawarkan tombol *Retry* dengan `clientMessageId` yang sama |
| `UNAUTHORIZED` | `WsJwtGuard` (`GlobalExceptionFilter`) | Socket tidak terautentikasi — emit event `exception` sekaligus ACK fail |

> [!WARNING] Implementation Note — Ringkasan Celah Keamanan & Bug WebSocket
> 1. **CSWSH (P0-3)**: `cors: { origin: true, credentials: true }` pada `ChatGateway` & `PaymentGateway` menimpa whitelist origin di `SocketIoAdapter`.
> 2. **Tanpa `ValidationPipe` di WS (P1-2)**: Global HTTP `ValidationPipe` di `src/main.ts:97` tidak berjalan pada `@WebSocketGateway()`; decorator `class-validator` di `WsSendMessageDto` tidak dieksekusi otomatis.
> 3. **4 Event IDOR (P1-1)**: `leave_room`, `typing_start`, `typing_stop`, dan `mark_as_read` tidak memanggil `validateRoomAccess`.
> 4. **Tanpa WS Rate Limiter (P1-6)**: `ApiRateLimitGuard` melewati konteks `ws`.
> 5. **`MessageType.SYSTEM` & URL XSS (P0-4)**: Client dapat mengirim `type: 'SYSTEM'` maupun URL `javascript:` pada pesan media.
> 6. **Unguarded `heartbeat` (P1-3)**: Tidak memakai `@UseGuards(WsJwtGuard)`.

## Dokumen Terkait

- [Payment WebSocket Gateway](../../payment-module/30-api-reference/websocket-gateway.md)
- [Arsitektur Auth WebSocket & Coexistence](../20-business-flows/websocket-auth-and-namespace-coexistence.md)
- [Alur Realtime Messaging & Idempotensi](../20-business-flows/realtime-messaging-and-idempotency.md)
- [Panduan Mengamankan Endpoint & WS](../50-guides/protecting-chat-endpoints-and-ws.md)
