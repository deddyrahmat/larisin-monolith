---
title: Common Pitfalls Chat Module (12 Kasus Bad vs Good dari Kode Nyata)
module: chat-module
doc_type: how-to
status: stable
owner: "@team-chat"
last_reviewed: 2026-11-27
source_of_truth:
  - src/modules/chat/dto/create-room.dto.ts
  - src/modules/chat/dto/ws-message.dto.ts
  - src/modules/chat/gateway/chat.gateway.ts
  - src/modules/chat/controller/room.controller.ts
  - src/modules/chat/controller/chat-media.controller.ts
  - src/modules/chat/service/chat-messaging.service.ts
  - src/modules/chat/service/chat.listener.ts
  - src/modules/chat/service/room.service.ts
  - src/modules/chat/repository/room.repository.ts
  - src/core/adapters/socket-io.adapter.ts
  - src/core/ws/ws-ack.ts
---

# Common Pitfalls Chat Module (12 Kasus Bad vs Good dari Kode Nyata)

Dokumen ini merangkum **12 jebakan nyata (*real-world pitfalls*)** yang pernah menyebabkan insiden produksi atau temuan audit pada `ChatModule` di `larisin-monolith`. Bacalah daftar *Bad vs Good* ini sebelum mengubah controller, DTO, gateway, atau komponen frontend chat.

## Pitfall 1 — Menggunakan `@IsEnum(RoomType)` dari Prisma pada ESM DTO (Crash `400`)

Pada proyek ESM (`"type": "module"`) dengan Prisma v7 (`@prisma/client-chat`), runtime enum kadang undefined saat evaluasi decorator `class-validator`, menyebabkan `POST /api/v1/chat/rooms` selalu gagal `400 Bad Request` (lihat [Sejarah Migrasi & Fix Chat 400](../99-history/2026-monolith-migration-and-chat-400-fix.md)).

- **Bad**:

```ts
import { RoomType } from '@prisma/client-chat';
@IsEnum(RoomType)
type!: RoomType;
```

- **Good** (`src/modules/chat/dto/create-room.dto.ts:3–8`):

```ts
const ROOM_TYPES = ['TRANSACTION', 'PRODUCT_INQUIRY'] as const;
@IsIn([...ROOM_TYPES])
type!: (typeof ROOM_TYPES)[number];
```

## Pitfall 2 — Mengembalikan Key Top-Level `event` pada Handler `@SubscribeMessage`

NestJS `@nestjs/websockets` memperlakukan return object yang memiliki properti `event` sebagai perintah *emit event baru*, sehingga callback ACK Socket.IO di frontend **tidak pernah dipanggil** (*hanging optimistic UI*!).

- **Bad**:

```ts
return { event: 'message_sent', data: message }; // ACK client hang selamanya!
```

- **Good** (`src/core/ws/ws-ack.ts`):

```ts
return wsOk(message); // { success: true, data: message }
return wsFail('ROOM_ALREADY_CLOSED', 'Chat ini sudah ditutup');
```

## Pitfall 3 — Membaca `socket.rooms` di Dalam `handleDisconnect` (Event `disconnect`)

Saat Socket.IO memicu event `disconnect` (`OnGatewayDisconnect`), `socket.rooms` **sudah dikosongkan** oleh Engine.IO. Loop di `chat.gateway.ts:90` selalu beriterasi 0 kali sehingga `presence_update: { isOnline: false }` tidak pernah terkirim (**P2-1**).

- **Bad** (`chat.gateway.ts:87–93`):

```ts
async handleDisconnect(socket: SocketWithUser) {
  for (const roomId of Array.from(socket.rooms)) { // Selalu kosong!
    this.server.to(roomId).emit('presence_update', { userId: socket.userId, isOnline: false });
  }
}
```

- **Good**:

```ts
// Daftarkan di handleConnection sebelum room dikosongkan:
socket.on('disconnecting', () => {
  for (const roomId of socket.rooms) {
    if (roomId !== socket.id && !roomId.startsWith('user:')) {
      this.server.to(roomId).emit('presence_update', { userId: socket.userId, isOnline: false });
    }
  }
});
```

## Pitfall 4 — Memasang `cors: { origin: true }` pada `@WebSocketGateway`

`SocketIoAdapter` (`socket-io.adapter.ts:94,105–107`) memberi prioritas pada `options.cors` dari decorator gateway. Memasang `cors: { origin: true, credentials: true }` pada `ChatGateway` atau `PaymentGateway` **menghancurkan seluruh proteksi origin produksi** dan membuka kerentanan **CSWSH (P0-3)**.

- **Bad**: `@WebSocketGateway({ cors: { origin: true, credentials: true }, path: '/socket.io/' })`
- **Good**: Hapus properti `cors` dari decorator dan biarkan `SocketIoAdapter` menegakkan allowlist `CORS_ORIGINS`.

## Pitfall 5 — Mempercayai `x-shop-id` / `?shopId=` di `GET /api/v1/chat/rooms`

Header `X-Shop-Id` dan query `?shopId=` sepenuhnya dikontrol oleh klien. Menggunakannya langsung di klausa `OR` (`room.repository.ts:57`) memungkinkan user mana pun mengintip seluruh inbox toko lain (**P0-1**).

- **Bad**: Melempar `request.headers['x-shop-id']` langsung ke `findRoomsByUserId`.
- **Good**: Verifikasi kepemilikan toko atau `validateUserPermissions(userId, ['chat:read'], shopId)` terlebih dahulu (lihat [Resep 1](./protecting-chat-endpoints-and-ws.md)).

## Pitfall 6 — Memanggil Endpoint Legacy `POST /api/v1/chats/:chatId/media/attachment`

Endpoint di `ChatMediaController` adalah sisa *legacy* tanpa `validateRoomAccess`, tanpa filter MIME, dan tanpa batas ukuran per tipe (**P0-2**).

- **Bad**: `POST /api/v1/chats/${roomId}/media/attachment`
- **Good**: Selalu gunakan endpoint kanonik `POST /api/v1/chat/rooms/${roomId}/upload`.

## Pitfall 7 — Merender `<a href={message.content}>` Tanpa Sanitasi Skema URL

Karena `ChatMessagingService` saat ini belum memvalidasi origin/protokol URL pada pesan `IMAGE`/`VIDEO`/`DOCUMENT` (**P0-4**), merender `message.content` mentah ke `href` membuka celah **Stored XSS** (`javascript:alert(document.cookie)`).

- **Bad**: `<a href={message.content} target="_blank">{metadata.filename}</a>`
- **Good**: Validasi di backend agar hanya menerima origin `FILE_GATEWAY_BASE_URL` **dan** gunakan helper frontend yang hanya mengizinkan `https:` / `http:` (`getSafeMediaUrl`).

## Pitfall 8 — Mengira Global HTTP `ValidationPipe` Otomatis Berjalan di WebSocket

`app.useGlobalPipes(new ValidationPipe(...))` di `src/main.ts:97` tidak memvalidasi payload `@SubscribeMessage` di `ChatGateway` (**P1-2**), dan `Object.values(MessageType)` di `chat-messaging.service.ts:57` ikut meloloskan `MessageType.SYSTEM` (**P0-4**).

- **Bad**: Mengandalkan decorator `@MaxLength(64)` di `WsSendMessageDto` tanpa `@UsePipes` di gateway dan membiarkan klien mengirim `type: 'SYSTEM'`.
- **Good**: Pasang `@UsePipes(new ValidationPipe(...))` pada `ChatGateway` dan batasi `type` dari klien hanya pada `['TEXT', 'IMAGE', 'VIDEO', 'DOCUMENT']`.

## Pitfall 9 — Mengira Event `suborder.completed` Otomatis Menutup Room Setelah 7 Hari

`ChatListener.handleOrderCompleted` (`chat.listener.ts:12–20`) sengaja berupa **NO-OP** agar ruang diskusi tetap terbuka selama Masa Garansi 7 Hari. Namun karena saat ini ada **`0` cron job** (**P2-7**), room yang sudah pernah dibuat **tidak pernah berubah ke `CLOSED`** secara otomatis di hari ke-8 (hanya pembuatan room *baru* di `createOrGetRoom` yang dicegat `GUARANTEE_EXPIRED`).

- **Bad**: Berasumsi room `COMPLETED` > 7 hari otomatis terkunci di DB tanpa verifikasi tambahan.
- **Good**: Tambahkan scheduler harian atau cek batas 7 hari saat `sendMessage` bila bisnis mewajibkan penutupan otomatis.

## Pitfall 10 — Mengharapkan Event `new_message` Masuk di Halaman Inbox Sidebar Tanpa `join_room`

`ChatGateway` mem-broadcast `new_message` ke room Socket.IO `{roomId}` (`chat.gateway.ts:170`), **bukan** ke room personal `user:{userId}`. Jika user sedang berada di halaman daftar inbox dan belum memanggil `join_room` untuk room tersebut, client **hanya** akan menerima `unread_update` (`{ totalUnread }`), bukan payload `new_message`.

- **Bad**: Menunggu event `new_message` di komponen sidebar inbox untuk memperbarui *snippet* pesan terakhir dari room lain yang belum dibuka.
- **Good**: Dengarkan `unread_update` untuk memperbarui badge + panggil refetch ringan `GET /api/v1/chat/rooms` (atau tambahkan event `inbox_preview_update` ke `user:{userId}` di backend).

## Pitfall 11 — Mengabaikan Perilaku `NULLS FIRST` PostgreSQL pada `lastMessageAt: 'desc'`

Di PostgreSQL, `ORDER BY last_message_at DESC` secara default menempatkan baris bernilai `NULL` di posisi **paling atas** (`NULLS FIRST`, **P2-6**). Akibatnya room transaksi yang baru dibuka tanpa pesan apa pun melompat di atas percakapan yang baru saja dibalas.

- **Bad** (`room.repository.ts:64`): `orderBy: { lastMessageAt: 'desc' }`
- **Good**: `orderBy: [{ lastMessageAt: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }]`

## Pitfall 12 — Menginjeksi `OrderPrismaService` Langsung Alih-Alih Memperluas `ORDER_CONTRACT`

`RoomService` adalah satu-satunya service di seluruh `larisin-monolith` yang melanggar isolasi *Database-per-Module* dengan mengimpor `OrderPrismaService` secara langsung (`room.service.ts:14,26`, **P1-9**). Hal ini mengikat `ChatModule` ke skema tabel internal `larisin_orders` dan memicu N+1 query di inbox.

- **Bad**: `constructor(private readonly orderPrisma: OrderPrismaService)` di modul selain `OrderModule`.
- **Good**: Tambahkan method khusus (termasuk *batch query*) pada `ORDER_CONTRACT` (`src/modules/order/contract/order.contract.ts`) seperti yang dilakukan `ReviewModule` dan `PaymentModule`.

## Dokumen Terkait

- [Panduan Mengamankan Endpoint & WS](./protecting-chat-endpoints-and-ws.md)
- [Refactoring OrderPrisma & Scaling WS](./refactoring-order-prisma-and-scaling-ws.md)
- [Kontrol Keamanan & Backlog 24 Temuan](../40-security/security-controls.md)
- [RCA WebSocket Delivery, Optimistic UI & Unread Sync](../99-history/2026-websocket-delivery-optimistic-ui-and-unread-sync-rca.md)
