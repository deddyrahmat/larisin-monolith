---
title: Panduan Mengamankan Endpoint Chat & WebSocket (5 Resep Remediasi P0–P1)
module: chat-module
doc_type: how-to
status: stable
owner: "@team-chat"
last_reviewed: 2026-11-27
source_of_truth:
  - src/modules/chat/controller/room.controller.ts
  - src/modules/chat/controller/message.controller.ts
  - src/modules/chat/controller/chat-media.controller.ts
  - src/modules/chat/gateway/chat.gateway.ts
  - src/modules/chat/service/room.service.ts
  - src/modules/chat/service/chat-messaging.service.ts
  - src/core/adapters/socket-io.adapter.ts
  - src/core/infrastructure/file-gateway/media-upload.policy.ts
  - src/core/infrastructure/file-gateway/media-upload-rate-limiter.service.ts
  - src/modules/payment/controller/payment.gateway.ts
---

# Panduan Mengamankan Endpoint Chat & WebSocket (5 Resep Remediasi P0–P1)

Panduan praktis ini berisi **5 resep kode TypeScript siap pakai** untuk menutup seluruh temuan keamanan **P0 (Critical)** dan **P1 (High)** yang terdokumentasi di [Kontrol Keamanan & Backlog 24 Temuan](../40-security/security-controls.md).

## Resep 1 — Menutup P0-1 Cross-Tenant IDOR pada `GET /api/v1/chat/rooms`

**Masalah**: `room.controller.ts:68` menerima header `x-shop-id` / `x-tenant-id` atau `?shopId=` tanpa verifikasi, lalu memasukkannya ke klausa `OR` di `room.repository.ts:57`.

**Solusi**: Verifikasi kepemilikan toko (`shop.userId === userId`) atau izin tenant RBAC `chat:read` sebelum melewatkan `requestedShopId` ke query repository.

```ts
// src/modules/chat/service/room.service.ts
async resolveAuthorizedShopId(userId: string, requestedShopId?: string): Promise<string | undefined> {
  if (!requestedShopId) return undefined;

  const shop = await this.vendorContract.getShopById(requestedShopId);
  const ownerId = shop?.userId || shop?.user_id || shop?.vendorId;
  if (ownerId && ownerId === userId) {
    return requestedShopId;
  }

  const check = await this.userContract.validateUserPermissions(
    userId,
    ['chat:read'],
    requestedShopId,
  );
  if (check?.is_authorized) {
    return requestedShopId;
  }

  throw new ForbiddenException({
    code: 'SHOP_ACCESS_DENIED',
    message: 'Anda tidak memiliki akses percakapan untuk toko ini',
  });
}
```

Lalu di `RoomController.getRooms`:

```ts
// src/modules/chat/controller/room.controller.ts
const rawShopId =
  request.headers?.['x-shop-id'] ||
  request.headers?.['x-tenant-id'] ||
  queryShopId ||
  request.user?.shopId;

const verifiedShopId = await this.roomService.resolveAuthorizedShopId(
  request.user.sub,
  typeof rawShopId === 'string' ? rawShopId : undefined,
);

const result = await this.roomService.findRoomsByUserId(
  request.user.sub,
  parsedPage,
  parsedLimit,
  status,
  verifiedShopId,
);
```

## Resep 2 — Menghapus `ChatMediaController` (P0-2) & Memperkeras Upload Kanonik (P1-5)

**Masalah**: `ChatMediaController` (`POST /api/v1/chats/:chatId/media/attachment`) tidak memiliki `validateRoomAccess`, filter MIME, maupun rate limit; sementara `MessageController.uploadFile` belum memeriksa *magic bytes* dan belum memanggil `MediaUploadRateLimiter`.

**Langkah 1 — Hapus `ChatMediaController` dari `ChatModule`**:

```ts
// src/modules/chat/chat.module.ts
controllers: [
  // ChatMediaController, // DIHAPUS — P0-2 unsecured legacy route
  MessageController,
  RoomController,
  SseController,
],
```

**Langkah 2 — Tambahkan `MediaUploadRateLimiter` & Magic-Byte Verification di `MessageController.uploadFile`**:

```ts
// src/modules/chat/controller/message.controller.ts
import { verifyFileMagicBytes } from '../../../core/infrastructure/file-gateway/media-upload.policy.js';
import { MediaUploadRateLimiter } from '../../../core/infrastructure/file-gateway/media-upload-rate-limiter.service.js';

// Di dalam uploadFile(@Param('roomId') roomId: string, @Req() req: any):
await this.mediaUploadRateLimiter.enforce(userId); // 15 upload / 60 detik per user

const buffer = await data.toBuffer();

// Untuk image (JPEG/PNG/WebP) dan PDF, panggil verifyFileMagicBytes dari core policy:
if (['image/jpeg', 'image/png', 'image/webp', 'application/pdf'].includes(data.mimetype)) {
  verifyFileMagicBytes(buffer, data.mimetype, [
    'image/jpeg',
    'image/png',
    'image/webp',
    'application/pdf',
  ]);
}
// Untuk GIF (47 49 46 38) dan Video (ftyp / 1A 45 DF A3 / RIFF..AVI), validasi header signature:
if (data.mimetype === 'image/gif' && buffer.subarray(0, 4).toString('ascii') !== 'GIF8') {
  throw new BadRequestException('Magic bytes GIF tidak valid');
}
```

## Resep 3 — Memblokir `MessageType.SYSTEM` Spoofing & Validasi URL Media Anti-XSS (P0-4)

**Masalah**: Klien dapat mengirim `type: 'SYSTEM'` pada `send_message` dan menyisipkan skema `javascript:` atau domain phishing pada `content` untuk pesan `IMAGE`/`VIDEO`/`DOCUMENT`.

**Langkah 1 — Backend Guard di `ChatMessagingService.sendMessage`**:

```ts
// src/modules/chat/service/chat-messaging.service.ts
const CLIENT_ALLOWED_MESSAGE_TYPES: MessageType[] = [
  MessageType.TEXT,
  MessageType.IMAGE,
  MessageType.VIDEO,
  MessageType.DOCUMENT,
];

const messageType = dto.type || MessageType.TEXT;
if (!CLIENT_ALLOWED_MESSAGE_TYPES.includes(messageType)) {
  throw new ChatDomainError('VALIDATION_ERROR', 'Tipe pesan tidak diizinkan dari klien');
}

if (messageType !== MessageType.TEXT) {
  const allowedOrigin = new URL(
    process.env.FILE_GATEWAY_PUBLIC_BASE_URL || process.env.FILE_GATEWAY_BASE_URL || 'http://127.0.0.1:8001',
  ).origin;

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(content);
  } catch {
    throw new ChatDomainError('VALIDATION_ERROR', 'URL lampiran tidak valid');
  }

  if (!['http:', 'https:'].includes(parsedUrl.protocol) || parsedUrl.origin !== allowedOrigin) {
    throw new ChatDomainError('VALIDATION_ERROR', 'URL lampiran harus berasal dari File Gateway resmi');
  }
}
```

**Langkah 2 — Frontend Safe URL Helper (Defense-in-Depth di B2C/B2B UI)**:

```ts
// Helper wajib di komponen ChatBubble sebelum merender <a href> / <img src>
export function getSafeMediaUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    return parsed.toString();
  } catch {
    return null;
  }
}
```

## Resep 4 — WS `ValidationPipe`, Akses 4 Event IDOR, Enforcing `chat:reply` & Revoking Staff (P1-1 s/d P1-4)

**Masalah**: `ChatGateway` belum punya `ValidationPipe`, `leave_room`/`typing_start`/`typing_stop`/`mark_as_read` tidak mengecek akses room, `heartbeat` tanpa `WsJwtGuard`, `chat:reply` tidak pernah dicek, dan staf yang dicabut aksesnya tetap lolos via `room_participants`.

```ts
// src/modules/chat/gateway/chat.gateway.ts
import { UsePipes, ValidationPipe } from '@nestjs/common';
import { WsException } from '@nestjs/websockets';

@UsePipes(
  new ValidationPipe({
    whitelist: true,
    transform: true,
    exceptionFactory: (errors) =>
      new WsException({
        code: 'VALIDATION_ERROR',
        message: errors.flatMap((e) => Object.values(e.constraints ?? {})).join(', '),
      }),
  }),
)
@WebSocketGateway({
  path: '/socket.io/',
  transports: ['polling', 'websocket'],
})
export class ChatGateway {
  private async assertRoomAccess(roomId: string, userId: string): Promise<WsAck<never> | null> {
    if (!roomId?.trim()) return wsFail('VALIDATION_ERROR', 'roomId wajib diisi');
    const allowed = await this.roomService.validateRoomAccess(roomId, userId);
    return allowed ? null : wsFail('ACCESS_DENIED', 'Tidak memiliki akses ke room ini');
  }

  @UseGuards(WsJwtGuard)
  @SubscribeMessage('typing_start')
  async handleTypingStart(@ConnectedSocket() socket: SocketWithUser, @MessageBody() dto: JoinRoomDto) {
    const denied = await this.assertRoomAccess(dto.roomId, socket.userId!);
    if (denied) return denied;
    await this.redisService.setTypingIndicator(dto.roomId, socket.userId!);
    socket.to(dto.roomId).emit('user_typing', { userId: socket.userId, roomId: dto.roomId });
    return wsOk({ ok: true });
  }

  // Terapkan assertRoomAccess yang sama pada leave_room, typing_stop, dan mark_as_read!

  @UseGuards(WsJwtGuard) // Fix P1-3
  @SubscribeMessage('heartbeat')
  async handleHeartbeat(@ConnectedSocket() socket: SocketWithUser) {
    await this.redisService.refreshOnlineStatus(socket.userId!, socket.id);
    return wsOk({ ok: true });
  }
}
```

**Enforce `chat:reply` + Re-validasi Staf Non-Owner di `RoomService.validateRoomAccess`**:

```ts
// src/modules/chat/service/room.service.ts
async validateRoomAccess(
  roomId: string,
  userId: string,
  requiredAction: 'read' | 'reply' = 'read',
): Promise<boolean> {
  const room = await this.roomRepository.findById(roomId);
  if (!room) return false;

  // 1. Pembeli & Pemilik Toko langsung berwenang (read & reply)
  if (room.buyerId === userId || room.vendorId === userId) {
    return true;
  }

  // 2. Platform Admin / CS Supervisor (untuk mediasi sengketa — read-only atau full sesuai kebijakan)
  if (await this.userContract.isPlatformAdminOrStaff(userId)) {
    return true;
  }

  // 3. Staf Toko: WAJIB cek ulang tenant permissions (jangan hanya percaya tabel room_participants!)
  const requiredPerms = requiredAction === 'reply' ? ['chat:read', 'chat:reply'] : ['chat:read'];
  const cacheKey = `room_access:${roomId}:${userId}:${requiredAction}`;
  const cached = await this.redisService.get(cacheKey);
  if (cached === '1') return true;
  if (cached === '0') return false;

  const check = await this.userContract.validateUserPermissions(userId, requiredPerms, room.shopId);
  if (check?.is_authorized) {
    await this.redisService.set(cacheKey, '1', 60); // TTL pendek 60s agar pencabutan staf cepat berlaku
    return true;
  }

  await this.redisService.set(cacheKey, '0', 5);
  return false;
}
```

## Resep 5 — Menutup P0-3 CSWSH CORS Override (`ChatGateway` + `PaymentGateway` + `SocketIoAdapter`)

**Masalah**: `cors: { origin: true, credentials: true }` pada `ChatGateway` (`L26`) dan `PaymentGateway` (`L22`) bersama `socket-io.adapter.ts:94,105–107` mematikan proteksi origin di produksi.

**Langkah 1 — Hapus properti `cors` dari kedua `@WebSocketGateway` decorator**:

```ts
// src/modules/chat/gateway/chat.gateway.ts & src/modules/payment/controller/payment.gateway.ts
@WebSocketGateway({
  path: '/socket.io/',
  transports: ['polling', 'websocket'],
})
```

**Langkah 2 — Kunci `SocketIoAdapter` agar tidak pernah bisa di-bypass oleh `options.cors`**:

```ts
// src/core/adapters/socket-io.adapter.ts
const optionsWithCors: ServerOptions = {
  ...options,
  path,
  cors: {
    origin: (origin, callback) => {
      // Izinkan klien non-browser (native mobile / server-to-server)
      if (!origin) return callback(null, true);
      if (allowedOrigins.includes(origin) || process.env.NODE_ENV !== 'production') {
        return callback(null, true);
      }
      return callback(new Error(`Origin ${origin} not allowed by CORS`), false);
    },
    credentials: true,
    methods: ['GET', 'POST'],
    // JANGAN spread ...(options?.cors) di sini agar gateway tidak bisa menimpa fungsi origin!
  },
  transports: options?.transports ?? ['polling', 'websocket'],
  allowEIO3: true,
};
```

## Dokumen Terkait

- [Kontrol Keamanan & Backlog 24 Temuan](../40-security/security-controls.md)
- [Katalog Permission & Guard](../40-security/permission-catalog.md)
- [Runbook Hardening CORS / CSWSH](../40-security/data-privacy-and-operations.md)
