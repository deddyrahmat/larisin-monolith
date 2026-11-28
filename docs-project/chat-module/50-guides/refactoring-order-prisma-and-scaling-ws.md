---
title: Panduan Refactoring OrderPrismaService, Ekstraksi Redis Chat & Scaling WS/SSE
module: chat-module
doc_type: how-to
status: stable
owner: "@team-chat"
last_reviewed: 2026-11-27
source_of_truth:
  - src/modules/chat/service/room.service.ts
  - src/modules/order/contract/order.contract.ts
  - src/modules/notification/service/redis.service.ts
  - src/modules/chat/gateway/chat.gateway.ts
  - src/modules/chat/controller/sse.controller.ts
  - src/core/adapters/socket-io.adapter.ts
---

# Panduan Refactoring OrderPrismaService, Ekstraksi Redis Chat & Scaling WS/SSE

Dokumen ini menyediakan 3 *engineering blueprint* terstruktur untuk melunasi utang arsitektur utama `ChatModule`:

1. Menghapus satu-satunya pelanggaran *Database-per-Module* (`OrderPrismaService` di `RoomService`, **P1-9**) sekaligus melenyapkan *N+1 query*.
2. Memisahkan helper Redis milik Chat keluar dari `NotificationModule` (**P3-2** & **P2-3**).
3. Mengaktifkan *horizontal scaling* untuk WebSocket & SSE lintas pod menggunakan `@socket.io/redis-adapter` + Redis Pub/Sub serta memperbaiki bug `disconnecting` presence (**P2-1** & **P2-2**).

## Blueprint 1 — Migrasi 3 Call Sites `OrderPrismaService` ke `ORDER_CONTRACT` (P1-9)

Saat ini `src/modules/chat/service/room.service.ts` menginjeksi `OrderPrismaService` secara langsung pada 3 titik: `L50` (`createOrGetRoom`), `L222` (`enrichRoomDetail`), dan `L273` (`findRoomsByUserId` N+1).

### Langkah 1 — Tambahkan 2 Method Kontrak di `ORDER_CONTRACT`

Buka `src/modules/order/contract/order.contract.ts` dan tambahkan tipe + method berikut (pola yang sama dengan `getCompletedSubOrderItemsForUser` milik `ReviewModule`):

```ts
// src/modules/order/contract/order.contract.ts
export interface SubOrderChatEligibility {
  id: string;
  userId: string;
  shopId: string;
  status: string;
  updatedAt: Date;
}

export interface SubOrderChatPreview {
  orderId: string;
  orderNumber: string;
  status: string;
  statusLabel: string;
  productPreview: string;
  productImageUrl: string;
  quantity: number;
  orderDate: Date;
}

export interface IOrderContract {
  // ... method existing ...
  getSubOrderChatEligibility(subOrderId: string): Promise<SubOrderChatEligibility | null>;
  getSubOrdersBatchForChat(subOrderIds: string[]): Promise<Map<string, SubOrderChatPreview>>;
}
```

### Langkah 2 — Implementasikan Batch Query di `OrderContractImpl`

Di `OrderModule`, gunakan satu query `findMany({ where: { id: { in: uniqueIds } }, include: { items: { take: 1 } } })` sehingga 50 room di inbox cukup **1 query** ke `larisin_orders`, bukan 50 query paralel:

```ts
// src/modules/order/contract/order-contract.impl.ts
async getSubOrderChatEligibility(subOrderId: string): Promise<SubOrderChatEligibility | null> {
  return this.orderPrisma.subOrder.findUnique({
    where: { id: subOrderId },
    select: { id: true, userId: true, shopId: true, status: true, updatedAt: true },
  });
}

async getSubOrdersBatchForChat(subOrderIds: string[]): Promise<Map<string, SubOrderChatPreview>> {
  const uniqueIds = Array.from(new Set(subOrderIds.filter(Boolean)));
  const map = new Map<string, SubOrderChatPreview>();
  if (uniqueIds.length === 0) return map;

  const orders = await this.orderPrisma.subOrder.findMany({
    where: { id: { in: uniqueIds } },
    select: {
      id: true,
      status: true,
      createdAt: true,
      items: {
        take: 1,
        select: { productName: true, productImage: true, quantity: true },
      },
    },
  });

  for (const order of orders) {
    map.set(order.id, {
      orderId: order.id,
      orderNumber: order.id.slice(0, 8).toUpperCase(),
      status: order.status,
      statusLabel: order.status,
      productPreview: order.items[0]?.productName || 'Produk',
      productImageUrl: order.items[0]?.productImage || '',
      quantity: order.items[0]?.quantity || 1,
      orderDate: order.createdAt,
    });
  }
  return map;
}
```

### Langkah 3 — Ganti Ketiga Call Sites di `RoomService`

```ts
// src/modules/chat/service/room.service.ts
// 1. Ganti constructor:
//    HAPUS: private readonly orderPrisma: OrderPrismaService
//    TAMBAH: @Inject(ORDER_CONTRACT) private readonly orderContract: IOrderContract

// 2. Call site #1 (L50 — createOrGetRoom):
const order = await this.orderContract.getSubOrderChatEligibility(dto.orderId);

// 3. Call site #2 (L222 — enrichRoomDetail):
const orderMap = room.orderId
  ? await this.orderContract.getSubOrdersBatchForChat([room.orderId])
  : new Map();
const orderInfo = room.orderId ? orderMap.get(room.orderId) ?? null : null;

// 4. Call site #3 (L273 — findRoomsByUserId, ZERO N+1!):
const orderIds = result.rooms.map((r: any) => r.orderId).filter(Boolean);
const shopIds = result.rooms.map((r: any) => r.shopId).filter(Boolean);
const [orderMap, shopMap] = await Promise.all([
  this.orderContract.getSubOrdersBatchForChat(orderIds),
  this.vendorContract.getShopsDetailsBatch(shopIds),
]);
```

## Blueprint 2 — Ekstraksi Helper Redis Chat Keluar dari `NotificationModule` (P3-2 & P2-3)

Saat ini `src/modules/notification/service/redis.service.ts:69–128` menampung seluruh operasi Redis khusus Chat (`online:*`, `online_map`, `unread_rooms:*`, `unread:*`, `typing:*`).

**Target Arsitektur**:

1. Pindahkan koneksi dasar `ioredis` (`client` + `subscriber`) ke `src/core/infrastructure/redis/core-redis.service.ts` yang diekspor secara `@Global()`.
2. Buat `src/modules/chat/service/chat-redis.service.ts` yang mengenkapsulasi seluruh 8 key milik `ChatModule`.
3. Perbaiki bug multi-tab dan kebocoran `online_map` (**P2-3**) dengan menggunakan Redis Set `online_sockets:{userId}`:

```ts
// src/modules/chat/service/chat-redis.service.ts
async registerSocketOnline(userId: string, socketId: string, ttlSec = 30): Promise<void> {
  const key = `online_sockets:${userId}`;
  await this.redis.sadd(key, socketId);
  await this.redis.expire(key, ttlSec);
}

async unregisterSocketOnline(userId: string, socketId: string): Promise<boolean> {
  const key = `online_sockets:${userId}`;
  await this.redis.srem(key, socketId);
  const remaining = await this.redis.scard(key);
  return remaining === 0; // true hanya jika SEMUA tab user sudah tutup!
}
```

## Blueprint 3 — Multi-Instance Scaling WS & SSE + Fix `disconnecting` Presence (P2-1 & P2-2)

### Arsitektur Target Multi-Instance

```mermaid
flowchart TB
  LB["Load Balancer (Sticky Session untuk Polling)"] --> PodA["Monolith Pod A (ChatGateway + SseController)"]
  LB --> PodB["Monolith Pod B (ChatGateway + SseController)"]
  PodA <-->|"Socket.IO Redis Adapter"| Redis["Redis Pub/Sub"]
  PodB <-->|"Socket.IO Redis Adapter"| Redis
  PodA <-->|"Channel chat:unread:{userId}"| Redis
  PodB <-->|"Channel chat:unread:{userId}"| Redis
```

### Langkah 1 — Pasang `@socket.io/redis-adapter` di `SocketIoAdapter`

Install paket resmi (`npm install @socket.io/redis-adapter`), lalu tempelkan adapter pada `SocketIoAdapter.createIOServer()` (`src/core/adapters/socket-io.adapter.ts:114`):

```ts
import { createAdapter } from '@socket.io/redis-adapter';
import { Redis } from 'ioredis';

// Di dalam createIOServer setelah `const io = new Server(httpServer, optionsWithCors);`
if (process.env.REDIS_HOST) {
  const pubClient = new Redis({
    host: process.env.REDIS_HOST,
    port: Number(process.env.REDIS_PORT || 6379),
  });
  const subClient = pubClient.duplicate();
  io.adapter(createAdapter(pubClient, subClient));
}
```

Dengan `@socket.io/redis-adapter`, `this.server.to(roomId).emit(...)` dan `this.server.in(roomId).fetchSockets()` secara otomatis sinkron di seluruh pod!

### Langkah 2 — Migrasikan `chat.unread.${userId}` dari `EventEmitter2` ke Redis Pub/Sub

Ganti `this.eventEmitter.emit('chat.unread.' + userId, ...)` di `chat.gateway.ts:45` menjadi `this.redisService.publish('chat:unread:updates', JSON.stringify({ userId, totalUnread }))`, dan buat 1 *shared subscriber* di `SseController` (dengan `Map<string, Set<Subscriber>>` in-memory) sehingga:

- Push SSE bekerja lintas pod tanpa terikat proses lokal.
- Jumlah listener `EventEmitter2` konstan (`O(1)`), menghilangkan risiko `MaxListenersExceededWarning` saat user membuka > 10 tab.

### Langkah 3 — Perbaiki Bug Offline Presence di `disconnecting` (P2-1)

Pada `src/modules/chat/gateway/chat.gateway.ts:80–93`, pindahkan iterasi `socket.rooms` dari `handleDisconnect` ke listener `socket.on('disconnecting', ...)` di `handleConnection`, karena saat `disconnect` terpanggil, Socket.IO sudah mengosongkan `socket.rooms`:

```ts
// src/modules/chat/gateway/chat.gateway.ts
async handleConnection(socket: SocketWithUser) {
  if (!socket.userId) return;
  await this.redisService.setOnlineStatus(socket.userId, socket.id);
  await socket.join(`user:${socket.userId}`);

  // WAJIB `disconnecting`, BUKAN `disconnect` — `socket.rooms` masih berisi daftar room!
  socket.on('disconnecting', () => {
    for (const roomId of socket.rooms) {
      if (roomId !== socket.id && !roomId.startsWith('user:')) {
        this.server.to(roomId).emit('presence_update', {
          userId: socket.userId,
          isOnline: false,
        });
      }
    }
  });
}
```

## Dokumen Terkait

- [ADR-0006 — OrderPrisma Direct Injection Tech Debt](../90-decisions/ADR-0006-order-prisma-direct-injection-tech-debt.md)
- [ADR-0004 — Event-Driven SSE Unread & Redis Presence](../90-decisions/ADR-0004-event-driven-sse-unread-and-redis-presence.md)
- [Runbook Operasional Single-Instance & `online_map`](../40-security/data-privacy-and-operations.md)
