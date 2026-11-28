---
title: Panduan Testing & Matriks Verifikasi QA Chat Module
module: chat-module
doc_type: how-to
status: stable
owner: "@team-chat"
last_reviewed: 2026-11-27
source_of_truth:
  - src/modules/chat/service/room.service.ts
  - src/modules/chat/service/chat-messaging.service.ts
  - src/modules/chat/gateway/chat.gateway.ts
  - src/core/ws/ws-ack.ts
  - scripts/test-ws.ts
  - package.json
---

# Panduan Testing & Matriks Verifikasi QA Chat Module

> [!WARNING] Implementation Note — Status Test Coverage Aktual (`0` `.spec.ts` Files)
> Per tanggal review `2026-11-27`, direktori `src/modules/chat/` memiliki **`0` file automated test (`*.spec.ts`)** (temuan **P3-1**). Satu-satunya skrip verifikasi otomatis terkait WebSocket di repository adalah `scripts/test-ws.ts` yang menguji coexistence `SocketIoAdapter` dengan `PaymentGateway` dan `MockChatGateway`.

Dokumen ini menyediakan:

1. **2 template unit test siap jalan** berbasis built-in `node:test` (`npx.cmd tsx --test` di Windows atau `npx tsx --test` di macOS/Linux — tanpa perlu menginstal Jest/Vitest tambahan).
2. **18-Case QA Verification Matrix** yang wajib lulus sebelum rilis ke staging/produksi.

## 1. Menjalankan Test dengan `node:test` + `tsx`

Karena `larisin-monolith` menggunakan `"type": "module"` (ESM) dan Node.js v24, runner `node:test` via `tsx` dapat langsung mengeksekusi file `.spec.ts`:

```powershell
# Windows PowerShell
npx.cmd tsx --test src/modules/chat/service/room.service.spec.ts src/modules/chat/service/chat-messaging.service.spec.ts
```

```bash
# macOS / Linux Bash
npx tsx --test src/modules/chat/service/room.service.spec.ts src/modules/chat/service/chat-messaging.service.spec.ts
```

## 2. Template Unit Test #1 — `RoomService` (Garansi 7 Hari, Re-Open & Tenant Isolation)

Simpan di `src/modules/chat/service/room.service.spec.ts`:

```ts
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ForbiddenException, NotImplementedException } from '@nestjs/common';
import { RoomService } from './room.service.js';

function createRoomServiceFixture(overrides: Record<string, any> = {}) {
  const roomRepository = {
    findByOrderId: async () => null,
    reopenRoom: async (id: string) => ({ id, status: 'ACTIVE', closedAt: null, closedReason: null }),
    create: async (data: any) => ({ id: 'rm-new', status: 'ACTIVE', ...data }),
    createParticipants: async () => undefined,
    findParticipant: async () => null,
    findById: async () => null,
    ...overrides.roomRepository,
  };

  const redisService = {
    get: async () => null,
    set: async () => undefined,
    isUserOnline: async () => false,
    ...overrides.redisService,
  };

  const orderPrisma = {
    subOrder: {
      findUnique: async () => ({
        id: 'sub-001',
        userId: 'usr_buyer_1',
        shopId: 'shp_1',
        status: 'PROCESSING',
        updatedAt: new Date(),
      }),
    },
    ...overrides.orderPrisma,
  };

  const vendorContract = {
    getShopById: async () => ({ id: 'shp_1', userId: 'usr_vendor_1', name: 'Toko Uji' }),
    ...overrides.vendorContract,
  };

  const userContract = {
    validateUserPermissions: async () => ({ is_authorized: false }),
    getUserById: async () => ({ id: 'usr_buyer_1', name: 'Pembeli Uji' }),
    ...overrides.userContract,
  };

  return new RoomService(
    roomRepository as any,
    redisService as any,
    orderPrisma as any,
    vendorContract as any,
    userContract as any,
  );
}

describe('RoomService — Business Rules & Eligibility', () => {
  it('menolak PRODUCT_INQUIRY dengan 501 FEATURE_NOT_AVAILABLE', async () => {
    const service = createRoomServiceFixture();
    await assert.rejects(
      () => service.createOrGetRoom({ type: 'PRODUCT_INQUIRY', productId: 'prd-1', shopId: 'shp_1' }, 'usr_buyer_1'),
      (err: unknown) => {
        assert.ok(err instanceof NotImplementedException);
        const res = err.getResponse() as any;
        assert.equal(res.code, 'FEATURE_NOT_AVAILABLE');
        return true;
      },
    );
  });

  it('menolak pembuatan room baru jika COMPLETED melewati 7 hari (403 GUARANTEE_EXPIRED)', async () => {
    const eightDaysAgo = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
    const service = createRoomServiceFixture({
      orderPrisma: {
        subOrder: {
          findUnique: async () => ({
            id: 'sub-old',
            userId: 'usr_buyer_1',
            shopId: 'shp_1',
            status: 'COMPLETED',
            updatedAt: eightDaysAgo,
          }),
        },
      },
    });

    await assert.rejects(
      () => service.createOrGetRoom({ type: 'TRANSACTION', orderId: 'sub-old', shopId: 'shp_1' }, 'usr_buyer_1'),
      (err: unknown) => {
        assert.ok(err instanceof ForbiddenException);
        const res = err.getResponse() as any;
        assert.equal(res.code, 'GUARANTEE_EXPIRED');
        return true;
      },
    );
  });

  it('otomatis membuka kembali room CLOSED jika order masuk status DISPUTE_IN_MEDIATION', async () => {
    let reopenedCalled = false;
    const service = createRoomServiceFixture({
      orderPrisma: {
        subOrder: {
          findUnique: async () => ({
            id: 'sub-disp',
            userId: 'usr_buyer_1',
            shopId: 'shp_1',
            status: 'DISPUTE_IN_MEDIATION',
            updatedAt: new Date(),
          }),
        },
      },
      roomRepository: {
        findByOrderId: async () => ({ id: 'rm-closed', status: 'CLOSED', orderId: 'sub-disp', shopId: 'shp_1' }),
        reopenRoom: async (id: string) => {
          reopenedCalled = true;
          return { id, status: 'ACTIVE', closedAt: null, closedReason: null };
        },
      },
    });

    const result = await service.createOrGetRoom(
      { type: 'TRANSACTION', orderId: 'sub-disp', shopId: 'shp_1' },
      'usr_buyer_1',
    );
    assert.equal(reopenedCalled, true);
    assert.equal(result.isExisting, true);
    assert.equal(result.status, 'ACTIVE');
  });

  it('menolak user pihak ketiga tanpa tenant permission (403 ORDER_ACCESS_DENIED)', async () => {
    const service = createRoomServiceFixture();
    await assert.rejects(
      () => service.createOrGetRoom({ type: 'TRANSACTION', orderId: 'sub-001', shopId: 'shp_1' }, 'usr_intruder'),
      (err: unknown) => {
        assert.ok(err instanceof ForbiddenException);
        const res = err.getResponse() as any;
        assert.equal(res.code, 'ORDER_ACCESS_DENIED');
        return true;
      },
    );
  });
});
```

## 3. Template Unit Test #2 — `ChatMessagingService` & `WsAck` Contract

Simpan di `src/modules/chat/service/chat-messaging.service.spec.ts`:

```ts
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ChatMessagingService } from './chat-messaging.service.js';
import { wsOk, wsFail } from '../../../core/ws/ws-ack.js';

describe('ChatMessagingService & WsAck Envelope', () => {
  it('mengembalikan duplicate: true saat clientMessageId sudah pernah diproses', async () => {
    let lastMsgUpdated = false;
    const roomRepo = {
      findActiveWithParticipants: async () => ({
        id: 'rm-1',
        shopId: 'shp_1',
        status: 'ACTIVE',
        participants: [{ userId: 'usr_buyer_1', role: 'BUYER' }],
      }),
      updateLastMessageAt: async () => { lastMsgUpdated = true; },
      updateParticipantLastRead: async () => undefined,
    };
    const roomService = { validateRoomAccess: async () => true };
    const messageService = {
      createIdempotent: async () => ({
        duplicate: true,
        message: {
          id: 'msg-existing',
          roomId: 'rm-1',
          senderId: 'usr_buyer_1',
          senderRole: 'BUYER',
          type: 'TEXT',
          content: 'Halo',
          metadata: null,
          clientMessageId: 'cmsg-001',
          isDeleted: false,
          deletedAt: null,
          createdAt: new Date(),
        },
      }),
      getSenderInfo: async () => ({ name: 'Budi', avatar: '' }),
    };

    const svc = new ChatMessagingService(roomRepo as any, roomService as any, messageService as any);
    const res = await svc.sendMessage(
      { roomId: 'rm-1', content: 'Halo', clientMessageId: 'cmsg-001' },
      { senderId: 'usr_buyer_1', senderRoleFallback: 'CUSTOMER' },
    );

    assert.equal(res.duplicate, true);
    assert.equal(res.message.id, 'msg-existing');
    assert.equal(lastMsgUpdated, false, 'Tidak boleh memperbarui lastMessageAt saat retry duplikat');
  });

  it('wsOk & wsFail tidak pernah menyertakan top-level key event', () => {
    const ok = wsOk({ roomId: 'rm-1' });
    const fail = wsFail('ROOM_ALREADY_CLOSED', 'Chat ini sudah ditutup');

    assert.equal('event' in ok, false);
    assert.equal('event' in fail, false);
    assert.equal(ok.success, true);
    assert.equal(fail.success, false);
  });

  // Catatan: aktifkan test berikut setelah menerapkan Resep 3 (fix P0-4) untuk menolak MessageType.SYSTEM
  it.todo('menolak pengiriman type MessageType.SYSTEM dari klien dengan VALIDATION_ERROR');
});
```

## 4. Matriks Verifikasi QA (18 Test Cases)

| # | Kategori | Skenario Uji | Ekspektasi Lulus |
| --- | --- | --- | --- |
| 1 | REST Room | `POST /chat/rooms` dengan `type: PRODUCT_INQUIRY` | HTTP `501`, `error.code === 'FEATURE_NOT_AVAILABLE'` |
| 2 | REST Room | `POST /chat/rooms` dengan `type: TRANSACTION` untuk `SubOrder` aktif | HTTP `201`, `data.isExisting === false`, 2 partisipan (`BUYER` & `VENDOR`) |
| 3 | REST Room | Ulangi `POST /chat/rooms` untuk `orderId` yang sama | `data.isExisting === true`, `data.id` identik (tidak duplikat) |
| 4 | 7-Day Window | `POST /chat/rooms` pada `COMPLETED` hari ke-5 | Berhasil (`ACTIVE`) |
| 5 | 7-Day Window | `POST /chat/rooms` baru pada `COMPLETED` hari ke-8 | HTTP `403`, `error.code === 'GUARANTEE_EXPIRED'` |
| 6 | Auto Re-Open | `POST /chat/rooms` pada room `CLOSED` yang ordernya menjadi `RETURN_REQUESTED` | Room berubah ke `status: 'ACTIVE'`, `closedAt: null` |
| 7 | REST History | `GET /chat/rooms/:roomId/messages?limit=30` & halaman 2 dengan `cursor=nextCursor` | Pesan urut `desc`, tanpa duplikat antar halaman, `hasMore` akurat |
| 8 | WS Handshake | Koneksi WS B2C token dengan `auth.clientApp: 'b2b-portal'` | Ditolak `connect_error`, `err.data.code === 'SESSION_AUDIENCE_MISMATCH'` |
| 9 | WS Coexistence | Jalankan `scripts/test-ws.ts` (`?orderId=...`) bersamaan dengan koneksi Chat | Keduanya terhubung tanpa upgrade collision |
| 10 | WS Messaging | `send_message` dengan `clientMessageId: 'abc'` dikirim 2x berturut-turut | ACK ke-1 & ke-2 mengembalikan `id` sama; `new_message` hanya di-broadcast **1x** |
| 11 | WS Closed Room | `send_message` ke room `CLOSED` | ACK `{ success: false, error: { code: 'ROOM_ALREADY_CLOSED' } }` |
| 12 | Presence & Typing | `join_room` + `typing_start` + `heartbeat` | Lawan bicara menerima `presence_update` & `user_typing`; Redis `online:{userId}` refresh 30s |
| 13 | Unread Sync | Kirim pesan saat lawan bicara belum `join_room`, lalu buka SSE `/chat/sse/unread` | Lawan bicara menerima `unread_update` (WS) dan `data: {"totalUnread": N}` (SSE) |
| 14 | Media Upload | `POST /chat/rooms/:roomId/upload` JPG 1MB & PDF 5MB & MP4 15MB | JPG/PDF single upload; MP4 >10MB otomatis multipart 5MB; file > batas ditolak `400` |
| 15 | Auto-Close Event | Emit `suborder.cancelled` / `suborder.returned` | Room menjadi `CLOSED`, pesan `SYSTEM` tersimpan, WS menerima `room_closed` |
| 16 | Security (P0-1) | User A memanggil `GET /chat/rooms` dengan header `X-Shop-Id: <toko_B>` | Pasca fix P0-1 wajib `403 SHOP_ACCESS_DENIED` (sebelum fix: bocor!) |
| 17 | Security (P0-3) | `curl -H "Origin: https://evil.example" .../socket.io/?EIO=4&transport=polling` | Pasca fix P0-3 wajib ditolak CORS |
| 18 | Security (P0-4) | Emit `send_message` dengan `type: 'SYSTEM'` atau `content: 'javascript:alert(1)'` | Pasca fix P0-4 wajib ditolak `VALIDATION_ERROR` |

## Dokumen Terkait

- [Panduan Local Setup & Konfigurasi](./local-setup-and-configuration.md)
- [Panduan Mengamankan Endpoint & WS](./protecting-chat-endpoints-and-ws.md)
- [Common Pitfalls (Bad vs Good)](./common-pitfalls.md)
