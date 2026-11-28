---
title: Referensi Internal Contract, Cross-Module Dependencies & Domain Events
module: chat-module
doc_type: reference
status: stable
owner: "@team-chat"
last_reviewed: 2026-11-27
source_of_truth:
  - src/modules/chat/chat.module.ts
  - src/modules/chat/contract/chat.contract.ts
  - src/modules/chat/contract/chat-contract.impl.ts
  - src/modules/chat/service/chat.service.ts
  - src/modules/chat/service/chat-messaging.service.ts
  - src/modules/chat/service/room.service.ts
  - src/modules/chat/service/message.service.ts
  - src/modules/chat/service/chat.listener.ts
  - src/modules/chat/gateway/chat.gateway.ts
  - src/modules/chat/controller/sse.controller.ts
  - src/modules/user/contract/user.contract.ts
  - src/modules/vendor/contract/vendor.contract.ts
  - src/modules/order/contract/order.contract.ts
---

# Referensi Internal Contract, Cross-Module Dependencies & Domain Events

Dalam arsitektur *Modular Monolith* `larisin-monolith`, komunikasi sinkron antar modul dilakukan melalui *Dependency Injection* berbasis *Contract Interface* (`*_CONTRACT`), sementara komunikasi asinkron menggunakan `EventEmitter2` (`@nestjs/event-emitter`). Dokumen ini mencatat secara lengkap kontrak yang diekspor `ChatModule`, kontrak yang diinjeksi, pelanggaran batas DB (*tech debt* `OrderPrismaService`), serta seluruh *event* domain yang didengarkan dan dipancarkan.

## 1. Exported Providers dari `ChatModule`

Pada `src/modules/chat/chat.module.ts:56`, `ChatModule` mengekspor 2 provider:

| Export Token / Class | Implementasi | External Callers Saat Ini | Keterangan |
| --- | --- | --- | --- |
| `CHAT_CONTRACT` (`IChatContract`) | `ChatContractImpl` → `ChatService` | **0 modul** | Kontrak *legacy* untuk membuat room & kirim pesan sistem |
| `ChatMessagingService` | `ChatMessagingService` | **0 modul** | Service *use-case* pengiriman pesan idempotent yang juga dipakai `ChatGateway` |

### Definisi `IChatContract` (`src/modules/chat/contract/chat.contract.ts`)

```ts
export const CHAT_CONTRACT = 'CHAT_CONTRACT';

export interface IChatContract {
  sendSystemMessage(roomId: string, message: string): Promise<void>;
  createRoom(
    buyerId: string,
    vendorId: string,
    shopId: string,
    type: string,
    orderId?: string,
  ): Promise<string>;
}
```

> [!WARNING] Implementation Note — Bug Legacy di `ChatService` (P2-4)
> `ChatContractImpl` mendelegasikan panggilan ke `src/modules/chat/service/chat.service.ts` (bukan `RoomService`). Perhatikan 2 kelemahan di `ChatService`:
> 1. `ChatService.createRoom()` langsung melakukan `prisma.room.create` tanpa validasi kelayakan order, tanpa pengecekan idempotensi `findByOrderId`, dan dapat gagal `P2002` jika room untuk `orderId` sudah ada.
> 2. `ChatService.getParticipantInfo()` (`chat.service.ts:98`) memanggil `this.vendorContract.getShopById(userId)` — salah melempar `userId` ke method yang mengharapkan `shopId`.

## 2. Injected Cross-Module Contracts (Dependency Masuk)

`ChatModule` mengimpor `UserModule`, `VendorModule`, `OrderModule`, `AuthModule`, dan `FileGatewayModule.register('CHAT_FILE_GATEWAY_TOKEN')` (`chat.module.ts:27–33`), serta menggunakan global `RedisService` dari `NotificationModule`.

| Token / Provider | Method yang Dipanggil | Lokasi Pemanggilan (`file:line`) | Tujuan Bisnis |
| --- | --- | --- | --- |
| `USER_CONTRACT` (`IUserContract`) | `validateUserPermissions(userId, ['chat:read', 'order:read'], shopId)` | `room.service.ts:86`, `room.service.ts:109`, `room.service.ts:175` | Memeriksa apakah staf vendor berhak mengakses/membuat room toko |
| `USER_CONTRACT` (`IUserContract`) | `getUserById(userId)` | `room.service.ts:215`, `room.service.ts:295`, `message.service.ts:125`, `chat.service.ts:95` | Mengambil nama pembeli untuk profil partisipan & pengirim pesan |
| `VENDOR_CONTRACT` (`IVendorContract`) | `getShopById(shopId)` | `room.service.ts:61`, `room.service.ts:208`, `room.service.ts:291`, `message.service.ts:117`, `chat.service.ts:98` (bug) | Resolusi pemilik toko (`vendorId`), nama toko, dan `logoUrl` |
| `SocketAuthService` (`AuthModule`) | `authenticate(socket.handshake)` | `chat.gateway.ts:61` | Verifikasi JWT + `clientApp` audience pada handshake WS |
| `JwtAuthGuard` (`AuthModule`) | `canActivate(ctx)` | `room.controller.ts:28`, `message.controller.ts:20`, `chat-media.controller.ts:13`, `sse.controller.ts:23` | Autentikasi REST & SSE |
| `RedisService` (`NotificationModule`) | Presence, unread, typing, cache, video session | `room.controller.ts:32`, `message.controller.ts:26`, `sse.controller.ts:19`, `chat.gateway.ts:38`, `room.service.ts:25`, `message.service.ts:24` | 8 pola Redis key milik ChatModule (coupling P3-2) |
| `FileUploaderService` (`FileGatewayModule`) | `uploadFilePayload`, `initiate/upload/complete/abortVideoUpload`, `uploadGenericFileFromRequest` | `message.controller.ts:25`, `chat-media.controller.ts:15` | Upload media ke File Gateway dengan `CHAT_FILE_GATEWAY_TOKEN` |

## 3. Tech Debt Exception: Direct `OrderPrismaService` Injection (P1-9)

> [!CAUTION] Satu-Satunya Pelanggaran Database-per-Module di Seluruh Monolith
> `RoomService` (`src/modules/chat/service/room.service.ts:14, 26`) menginjeksi **`OrderPrismaService`** langsung dari `OrderModule` dan mengeksekusi query Prisma langsung ke database `larisin_orders`. Ini adalah **satu-satunya pengecualian / pelanggaran isolasi Database-per-Module** di `larisin-monolith` (lihat [ADR-0006](../90-decisions/ADR-0006-order-prisma-direct-injection-tech-debt.md)).

Berikut inventaris eksak **3 call sites** yang wajib direfaktor ke `ORDER_CONTRACT`:

| # | Lokasi (`file:line`) | Query Prisma Langsung ke `larisin_orders` | Masalah Performa & Arsitektur |
| --- | --- | --- | --- |
| 1 | `room.service.ts:50–53` (`createOrGetRoom`) | `orderPrisma.subOrder.findUnique({ where: { id: dto.orderId }, select: { id, userId, status, shopId, updatedAt } })` | Tight coupling ke schema `SubOrder`; seharusnya `ORDER_CONTRACT.getSubOrderChatEligibility(orderId)` |
| 2 | `room.service.ts:222–225` (`enrichRoomDetail`) | `orderPrisma.subOrder.findUnique({ where: { id: room.orderId }, include: { items: true } })` | Memuat seluruh relasi `items` padahal hanya membaca `items[0]` untuk preview |
| 3 | `room.service.ts:273–276` (`findRoomsByUserId`) | `orderPrisma.subOrder.findUnique({ where: { id: room.orderId }, include: { items: true } })` di dalam `Promise.all(result.rooms.map(...))` | **N+1 Query Cross-Database**: 50 room di inbox memicu 50 query paralel ke `larisin_orders` (pool `DB_POOL_MAX_ORDER=3` langsung tersaturasi!). Seharusnya batch `ORDER_CONTRACT.getSubOrdersBatchForChat(orderIds)` |

Ikuti panduan langkah demi langkah untuk menghapus ketiga *call site* ini di [Refactoring OrderPrisma & Scaling WS](../50-guides/refactoring-order-prisma-and-scaling-ws.md).

## 4. Event-Driven Architecture (`EventEmitter2`)

`ChatModule` **tidak memiliki cron job (`0` `@Cron`)** dan **tidak memiliki seeder (`0` seeder)**. Seluruh integrasi asinkron menggunakan `EventEmitter2` *in-process*.

### 4.1 Domain Events yang Didengarkan (`3` `@OnEvent` di `ChatListener`)

| Event Name | Producer Module | Handler (`chat.listener.ts`) | Payload Dibaca | Aksi Aktual |
| --- | --- | --- | --- | --- |
| `suborder.completed` | `OrderModule` | `handleOrderCompleted` (`L12–20`) | `payload.subOrderId` | **NO-OP** (hanya log) — room dibiarkan `ACTIVE` untuk Masa Garansi 7 Hari. **Catatan P2-7**: belum ada scheduler untuk menutup otomatis setelah hari ke-7 |
| `suborder.cancelled` | `OrderModule` | `handleOrderCancelled` (`L22–25`) | `payload.subOrderId` | Tutup room (`reason: 'ORDER_CANCELLED'`), simpan pesan `SYSTEM`, broadcast WS `room_closed` |
| `suborder.returned` | `OrderModule` | `handleOrderReturned` (`L27–30`) | `payload.subOrderId` | Tutup room (`reason: 'ORDER_RETURNED'`), simpan pesan `SYSTEM`, broadcast WS `room_closed` |

### 4.2 Internal Events yang Dipancarkan (`1` Event Internal)

| Event Name | Emitter (`file:line`) | Subscriber (`file:line`) | Payload | Keterangan |
| --- | --- | --- | --- | --- |
| `chat.unread.${userId}` | `ChatGateway.notifyUnreadUpdate` (`chat.gateway.ts:45`) | `SseController.streamUnreadCount` (`sse.controller.ts:50–59`) | `{ totalUnread: number }` | Event *in-process* dinamis per `userId` untuk mendorong pembaruan badge unread ke koneksi SSE aktif |

### Diagram Integrasi Kontrak & Event

```mermaid
flowchart LR
  UM["UserModule (USER_CONTRACT)"] --> CM["ChatModule"]
  VM["VendorModule (VENDOR_CONTRACT)"] --> CM
  OM["OrderModule (EventEmitter2 + OrderPrismaService TD)"] --> CM
  AM["AuthModule (JwtAuthGuard + SocketAuthService)"] --> CM
  NM["NotificationModule (RedisService)"] --> CM
  FG["FileGateway (CHAT_FILE_GATEWAY_TOKEN)"] --> CM
  CM -->|"CHAT_CONTRACT (0 callers)"| EXT["Modul Eksternal (Belum Ada)"]
  CM -->|"chat.unread.{userId}"| SSE["SseController (In-Process)"]
```

## 5. Direktori Referensi Kontrak & Event Lintas 8 Modul Saudara

Gunakan tautan berikut untuk memeriksa definisi kontrak resmi dan event yang diproduksi/dikonsumsi oleh seluruh 8 modul saudara di `larisin-monolith`:

| # | Modul Saudara | Dokumen Internal Contract & Events | Relasi dengan `ChatModule` |
| --- | --- | --- | --- |
| 1 | User Module | [User Internal Contract & Events](../../user-module/30-api-reference/internal-contract-and-events.md) | Diinjeksi (`USER_CONTRACT`: `getUserById`, `validateUserPermissions`) |
| 2 | Vendor Module | [Vendor Internal Contract & Events](../../vendor-module/30-api-reference/internal-contract-and-events.md) | Diinjeksi (`VENDOR_CONTRACT`: `getShopById`) |
| 3 | Order Module | [Order Internal Contract & Events](../../order-module/30-api-reference/internal-contract-and-events.md) | Producer `suborder.*` & target refaktor `OrderPrismaService` → `ORDER_CONTRACT` |
| 4 | Payment Module | [Payment Internal Contract & Events](../../payment-module/30-api-reference/internal-contract-and-events.md) | Coexistence WS namespace `/` (`PaymentGateway`) |
| 5 | Notification Module | [Notification Internal DI & Events](../../notification-module/30-api-reference/internal-di-and-events.md) | Menyediakan `RedisService` yang dipakai ChatModule |
| 6 | Product Catalog Module | [Product Catalog Internal Contract & Events](../../product-catalog-module/30-api-reference/internal-contract-and-events.md) | Rencana integrasi Fase 2 (`PRODUCT_INQUIRY`) |
| 7 | Review Module | [Review Internal Contract & Events](../../review-module/30-api-reference/internal-contract-and-events.md) | Referensi pola integrasi bersih ke `ORDER_CONTRACT` |
| 8 | Blog Module | [Blog Error Codes & Events](../../blog-module/30-api-reference/error-codes-and-events.md) | Modul independen (tanpa relasi langsung) |

## Dokumen Terkait

- [Room Access Control & Cross-Module Boundaries](../20-business-flows/room-access-control-and-cross-module-boundaries.md)
- [ADR-0006 — OrderPrisma Direct Injection Tech Debt](../90-decisions/ADR-0006-order-prisma-direct-injection-tech-debt.md)
- [Refactoring OrderPrisma & Scaling WS](../50-guides/refactoring-order-prisma-and-scaling-ws.md)
