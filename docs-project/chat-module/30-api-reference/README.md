---
title: Referensi API Chat Module — Indeks Endpoint, Envelope & Rate Limit
module: chat-module
doc_type: reference
status: stable
owner: "@team-chat"
last_reviewed: 2026-11-27
source_of_truth:
  - src/modules/chat/chat.module.ts
  - src/modules/chat/controller/room.controller.ts
  - src/modules/chat/controller/message.controller.ts
  - src/modules/chat/controller/chat-media.controller.ts
  - src/modules/chat/controller/sse.controller.ts
  - src/modules/chat/controller/chat.controller.ts
  - src/modules/chat/gateway/chat.gateway.ts
  - src/core/interceptors/ResponseInterceptor.ts
  - src/core/exceptions/GlobalExceptionFilter.ts
  - src/core/security/api-rate-limit.guard.ts
  - src/core/ws/ws-ack.ts
---

# Referensi API Chat Module — Indeks Endpoint, Envelope & Rate Limit

Dokumen ini merupakan indeks utama (*master API reference*) untuk seluruh antarmuka publik dan internal yang diekspos oleh `ChatModule` di dalam `larisin-monolith`. Semua *route* HTTP berada di bawah *global prefix* `/api/v1` (lihat `src/main.ts:36`), sedangkan *WebSocket* berjalan pada *namespace* default `/` dengan *path* `/socket.io/`.

## Peta Dokumen Referensi API

- [Rooms & Messages REST API](./rooms-and-messages-rest.md) — kontrak lengkap 5 *route* `RoomController` dan riwayat pesan `GET /api/v1/chat/rooms/:roomId/messages`.
- [Media Upload & SSE Unread Stream](./media-upload-and-sse.md) — upload lampiran kanonik, 4 *route* *chunked video*, *route* *legacy* `ChatMediaController` (P0), dan *Server-Sent Events* (`GET /api/v1/chat/sse/unread`).
- [WebSocket Gateway (`ChatGateway`)](./websocket-gateway.md) — protokol Socket.IO, autentikasi *handshake*, 7 *client events*, 6 *server events*, format `WsAck`, dan registrasi `ChatErrorCode`.
- [Internal Contract & Domain Events](./internal-contract-and-events.md) — `CHAT_CONTRACT`, `ChatMessagingService`, dependensi lintas modul (`USER_CONTRACT`, `VENDOR_CONTRACT`, tech debt `OrderPrismaService`), serta 3 *listener* `@OnEvent` dan 1 *event* internal.

## Daftar Master 13 Active HTTP & SSE Routes

`ChatModule` mendaftarkan **4 controller aktif** (`RoomController`, `MessageController`, `ChatMediaController`, `SseController`) dengan total **13 route aktif** (12 HTTP REST + 1 `@Sse`).

| # | Method | Path Lengkap | Controller | Guard | Rate Limit Tier | Status & Catatan |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `POST` | `/api/v1/chat/rooms` | `RoomController` | `JwtAuthGuard` | `mutation` (90/60s) | Aktif; selalu return HTTP `201` walau `isExisting: true` |
| 2 | `GET` | `/api/v1/chat/rooms` | `RoomController` | `JwtAuthGuard` | `public_read` (240/60s) | Aktif; **P0 IDOR** `shopId`, *early-return envelope* |
| 3 | `GET` | `/api/v1/chat/rooms/:roomId` | `RoomController` | `JwtAuthGuard` | `public_read` (240/60s) | Aktif; cek `validateRoomAccess` |
| 4 | `PATCH` | `/api/v1/chat/rooms/:roomId/close` | `RoomController` | `JwtAuthGuard` | `mutation` (90/60s) | Aktif; **P1** buyer dapat menutup room, tanpa `room_closed` broadcast |
| 5 | `GET` | `/api/v1/chat/unread-summary` | `RoomController` | `JwtAuthGuard` | `public_read` (240/60s) | Aktif; `rooms` selalu `[]` |
| 6 | `GET` | `/api/v1/chat/rooms/:roomId/messages` | `MessageController` | `JwtAuthGuard` | `public_read` (240/60s) | Aktif; *cursor-based pagination* (default 30, max 50) |
| 7 | `POST` | `/api/v1/chat/rooms/:roomId/upload` | `MessageController` | `JwtAuthGuard` | `mutation` (90/60s) | Kanonik; 10 MIME, auto-chunk video >10MB (**P1** tanpa magic bytes) |
| 8 | `POST` | `/api/v1/chat/rooms/:roomId/upload/video/initiate` | `MessageController` | `JwtAuthGuard` | `mutation` (90/60s) | Aktif; 0 pemanggil frontend, Redis TTL 24 jam |
| 9 | `POST` | `/api/v1/chat/rooms/:roomId/upload/video/part` | `MessageController` | `JwtAuthGuard` | `mutation` (90/60s) | Aktif; 0 pemanggil frontend, multipart chunk |
| 10 | `POST` | `/api/v1/chat/rooms/:roomId/upload/video/complete` | `MessageController` | `JwtAuthGuard` | `mutation` (90/60s) | Aktif; 0 pemanggil frontend, hapus sesi Redis |
| 11 | `POST` | `/api/v1/chat/rooms/:roomId/upload/video/abort` | `MessageController` | `JwtAuthGuard` | `mutation` (90/60s) | Aktif; 0 pemanggil frontend, batalkan sesi Redis |
| 12 | `POST` | `/api/v1/chats/:chatId/media/attachment` | `ChatMediaController` | `JwtAuthGuard` | `mutation` (90/60s) | **DEPRECATED / P0**: tanpa `validateRoomAccess`, tanpa filter MIME/size |
| 13 | `GET` | `/api/v1/chat/sse/unread` | `SseController` (`@Sse`) | `JwtAuthGuard` | `public_read` (240/60s) | Aktif; `text/event-stream`, ping tiap 30 detik |

> [!WARNING] Implementation Note — Dead Controller Tidak Terdaftar
> File `src/modules/chat/controller/chat.controller.ts` mendefinisikan `GET /api/v1/chats/:roomId/messages` (tanpa guard autentikasi), dan di-import pada `src/modules/chat/chat.module.ts:6`, **namun tidak dimasukkan ke array `controllers: [...]`** (baris 34–39). Route tersebut **tidak pernah aktif** di runtime dan merupakan kode *dead/legacy* yang aman dihapus.

## Ringkasan Event WebSocket (`ChatGateway`)

`ChatGateway` (`src/modules/chat/gateway/chat.gateway.ts`) berbagi *namespace* `/` dan *path* `/socket.io/` bersama `PaymentGateway`.

### 7 Client-to-Server Events (`@SubscribeMessage`)

| Event | Guard | Validasi Akses Room | Deskripsi |
| --- | --- | --- | --- |
| `join_room` | `WsJwtGuard` | Ya (`validateRoomAccess`) | Bergabung ke room Socket.IO, reset unread, kembalikan `onlineParticipants` |
| `leave_room` | `WsJwtGuard` | **Tidak (P1 IDOR)** | Keluar dari room Socket.IO dan broadcast `presence_update` (`isOnline: false`) |
| `send_message` | `WsJwtGuard` | Ya (di `ChatMessagingService`) | Simpan pesan idempotent (`clientMessageId`), broadcast `new_message`, update unread |
| `typing_start` | `WsJwtGuard` | **Tidak (P1 IDOR)** | Set Redis `typing:{roomId}:{userId}` (TTL 3s), broadcast `user_typing` |
| `typing_stop` | `WsJwtGuard` | **Tidak (P1 IDOR)** | Hapus Redis `typing:{roomId}:{userId}`, broadcast `user_stopped_typing` |
| `mark_as_read` | `WsJwtGuard` | **Tidak (P1 IDOR)** | Update `lastReadAt`, reset unread Redis, emit `unread_update` + SSE |
| `heartbeat` | **Tidak ada (P1)** | Tidak perlu | Refresh TTL Redis `online:{userId}` (default 30s) jika `socket.userId` ada |

### 6 Server-to-Client Events (`emit`)

| Event | Target Room | Trigger | Payload |
| --- | --- | --- | --- |
| `unread_update` | `user:{userId}` | `join_room`, `mark_as_read`, `send_message` (peserta absen) | `{ totalUnread: number }` |
| `presence_update` | `{roomId}` | `join_room`, `leave_room`, `handleDisconnect` (rusak — lihat P2-1) | `{ userId: string, isOnline: boolean }` |
| `new_message` | `{roomId}` | `send_message` (jika `duplicate === false`) | `EnrichedMessagePayload` |
| `user_typing` | `{roomId}` (kecuali pengirim) | `typing_start` | `{ userId: string, roomId: string }` |
| `user_stopped_typing` | `{roomId}` (kecuali pengirim) | `typing_stop` | `{ userId: string, roomId: string }` |
| `room_closed` | `{roomId}` | `ChatListener` (`suborder.cancelled`, `suborder.returned`) | `{ roomId: string, reason: string, message: string }` |

## Standard Response & Error Envelopes

### HTTP Success Envelope (`ResponseInterceptor`)

Secara standar, `src/core/interceptors/ResponseInterceptor.ts:121–138` membungkus return value controller ke format JSON berikut:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Room retrieved",
  "data": {},
  "error": null,
  "meta": {
    "timestamp": "2026-11-27T10:30:00.000Z",
    "path": "/api/v1/chat/rooms/rm-001",
    "requestId": "req-abc123",
    "durationMs": 12
  }
}
```

> [!WARNING] Implementation Note — 2 Anomali Envelope & HTTP Status di `RoomController`
> 1. **`GET /api/v1/chat/rooms` (`room.controller.ts:71–82`) — Early-Return Envelope**: Karena controller mengembalikan objek yang sudah memiliki properti `success`, `statusCode`, dan `meta` sekaligus, `ResponseInterceptor` masuk ke cabang *early-return* (`ResponseInterceptor.ts:102–116`). Akibatnya respons **tidak memiliki** field `error`, `meta.timestamp`, `meta.path`, dan `meta.requestId` — hanya `meta: { total, page, limit, totalPages, durationMs }`.
> 2. **`POST /api/v1/chat/rooms` (`room.controller.ts:35–46`) — HTTP Wire Status Selalu `201`**: Meskipun body controller menyertakan `statusCode: isExisting ? 200 : 201`, `ResponseInterceptor` membaca `response.statusCode` dari Fastify (`201` default untuk `@Post`). Hasilnya, baik saat room baru dibuat maupun saat `isExisting: true`, status HTTP pada jaringan **dan** `body.statusCode` yang ditulis ulang oleh interceptor tetap `201`!

### HTTP Error Envelope (`GlobalExceptionFilter`)

Semua error HTTP diformat secara konsisten oleh `src/core/exceptions/GlobalExceptionFilter.ts:171–185`:

```json
{
  "success": false,
  "statusCode": 403,
  "message": "Tidak memiliki akses ke room ini",
  "data": null,
  "error": {
    "code": "ACCESS_DENIED",
    "details": null
  },
  "meta": {
    "timestamp": "2026-11-27T10:30:00.000Z",
    "path": "/api/v1/chat/rooms/rm-001",
    "requestId": "req-abc123"
  }
}
```

### WebSocket ACK Envelope (`WsAck` — `wsOk` / `wsFail`)

`ResponseInterceptor` melewati konteks non-HTTP (`context.getType() !== 'http'`). Seluruh handler `ChatGateway` mengembalikan `WsAck` (`src/core/ws/ws-ack.ts`) **tanpa key top-level `event`** agar Socket.IO menjalankan callback ACK dengan benar:

```json
{
  "success": true,
  "data": {
    "roomId": "rm-001",
    "onlineParticipants": ["usr_buyer_001"]
  }
}
```

```json
{
  "success": false,
  "error": {
    "code": "ROOM_ALREADY_CLOSED",
    "message": "Chat ini sudah ditutup"
  }
}
```

## Matriks Rate Limiting (`ApiRateLimitGuard`)

Rate limiting HTTP diterapkan secara global oleh `src/core/security/api-rate-limit.guard.ts` berbasis Redis (`INCR`/`EXPIRE` dengan fallback in-memory FIFO 20.000 key). Karena `APP_GUARD` berjalan sebelum `JwtAuthGuard`, seluruh endpoint chat dibatasi berbasis **IP klien terpercaya** (`ratelimit:api:{tier}:ip:{clientIp}`).

| Tier | Method / Endpoint Chat | Default Limit | Window | Env Variable Override | Header Respons |
| --- | --- | --- | --- | --- | --- |
| `public_read` | Semua `GET` (`rooms`, `rooms/:roomId`, `messages`, `unread-summary`, `sse/unread`) | 240 req | 60 detik | `API_RATE_LIMIT_PUBLIC_READ_MAX` | `X-RateLimit-Limit`, `Remaining`, `Reset` |
| `mutation` | Semua `POST` & `PATCH` (`rooms`, `close`, `upload`, `upload/video/*`, `media/attachment`) | 90 req | 60 detik | `API_RATE_LIMIT_MUTATION_MAX` | `X-RateLimit-Limit`, `Remaining`, `Reset`, `Retry-After` (saat 429) |
| WebSocket | Semua event `ChatGateway` | **Tidak ada (P1-6)** | — | — | `ApiRateLimitGuard` bypass non-HTTP (`L145`) |
| Upload Per-User | `MessageController` & `ChatMediaController` | **Tidak terpasang (P1-5)** | — | — | `MediaUploadRateLimiter` (15/60s) ada di core tetapi **belum diinjeksi** di ChatModule |

## Debunking: Endpoint & Parameter Legacy yang TIDAK Ada

Dokumentasi lama (era microservice) sering menyebut endpoint atau parameter berikut. Berdasarkan verifikasi kode `larisin-monolith`, **semuanya TIDAK ada**:

| Klaim Legacy | Status di `larisin-monolith` | Pengganti / Fakta Aktual |
| --- | --- | --- |
| `GET /api/v1/chat/rooms/:roomId/messages/unread-count` | **Tidak ada** (`404`) | Gunakan `GET /api/v1/chat/unread-summary` atau `GET /api/v1/chat/rooms` (`unreadCount` per room) |
| `GET /health` pada Chat Service (Port 3002/3010/50060) | **Tidak ada** | Chat berjalan di dalam monolith (Port `8010` / default `8000`), bukan service terpisah |
| Query `?role=vendor` pada `GET /api/v1/chat/rooms` | **Diabaikan** | Parameter yang dibaca hanya `shopId`, `page`, `limit`, `status` (plus header `x-shop-id` / `x-tenant-id`) |
| Query `?type=TRANSACTION` pada `GET /api/v1/chat/rooms` | **Diabaikan** | Tidak ada filter `type` di `RoomController.getRooms` |
| Query `?direction=before\|after` pada `GET /messages` | **Diabaikan** | Hanya mendukung *backward cursor* (`orderBy: { createdAt: 'desc' }`, `cursor`, `limit`) |
| `DELETE /api/v1/chat/rooms/:roomId/messages/:id` | **Tidak ada** | Kolom `isDeleted`/`deletedAt` ada di Prisma tetapi belum memiliki endpoint |

## Dokumen Terkait

- [Arsitektur Chat Module](../00-overview/architecture.md)
- [Katalog Permission & Guard](../40-security/permission-catalog.md)
- [Kontrol Keamanan & Backlog 24 Temuan](../40-security/security-controls.md)
- [Panduan Mengamankan Endpoint & WS](../50-guides/protecting-chat-endpoints-and-ws.md)
