---
title: Referensi REST API — Rooms & Message History
module: chat-module
doc_type: reference
status: stable
owner: "@team-chat"
last_reviewed: 2026-11-27
source_of_truth:
  - src/modules/chat/controller/room.controller.ts
  - src/modules/chat/controller/message.controller.ts
  - src/modules/chat/dto/create-room.dto.ts
  - src/modules/chat/service/room.service.ts
  - src/modules/chat/service/message.service.ts
  - src/modules/chat/repository/room.repository.ts
  - src/modules/chat/repository/message.repository.ts
  - src/core/interceptors/ResponseInterceptor.ts
---

# Referensi REST API — Rooms & Message History

Dokumen ini merinci kontrak penuh untuk **5 endpoint `RoomController`** dan **1 endpoint riwayat pesan `MessageController`**. Seluruh endpoint di halaman ini diproteksi oleh `JwtAuthGuard` (`src/modules/auth/jwt-auth.guard.ts`), yang menerima token melalui `Authorization: Bearer <token>` atau *HttpOnly cookie* sesuai header `X-Client-App` (`b2c-storefront` default atau `b2b-portal`).

## Header Autentikasi & Konteks Umum

| Header | Wajib | Nilai / Keterangan |
| --- | --- | --- |
| `Authorization` | Opsional (jika cookie ada) | `Bearer <access_token>` |
| `X-Client-App` | Opsional (default `b2c-storefront`) | `b2c-storefront` (`aud: larisin:storefront`) atau `b2b-portal` (`aud: larisin:portal`) |
| `X-Shop-Id` / `X-Tenant-Id` | Opsional (khusus `GET /chat/rooms`) | Filter room berdasarkan `shopId` — **perhatian: belum divalidasi kepemilikannya (P0-1)** |
| `X-Trace-Id` | Opsional | ID pelacakan yang dipantulkan kembali pada header respons `x-trace-id` dan `meta.requestId` |

## 1. Create or Get Chat Room

Membuat room chat transaksi baru atau mengembalikan room yang sudah ada untuk `orderId` tertentu. Jika room lama berstatus `CLOSED` tetapi pesanan masih dalam status *in-flight*, *dispute*, atau masa garansi 7 hari pasca `COMPLETED`, room otomatis dibuka kembali (`status: ACTIVE`, `closedAt: null`, `closedReason: null`).

- **Method & Path**: `POST /api/v1/chat/rooms`
- **Controller**: `RoomController.createRoom` (`src/modules/chat/controller/room.controller.ts:35–46`)
- **Guard**: `JwtAuthGuard`
- **Rate Limit**: `mutation` (`90 req / 60s` per IP)

### Request Body (`CreateRoomDto`)

Validasi memakai `@IsIn(['TRANSACTION', 'PRODUCT_INQUIRY'])` (bukan `@IsEnum(RoomType)` untuk menghindari crash ESM Prisma — lihat [Common Pitfalls](../50-guides/common-pitfalls.md)):

| Field | Tipe | Wajib | Aturan Validasi |
| --- | --- | --- | --- |
| `type` | `string` | Ya | Harus `'TRANSACTION'` atau `'PRODUCT_INQUIRY'` (note: `PRODUCT_INQUIRY` mengembalikan `501`) |
| `orderId` | `string` | Kondisional | Wajib (`@IsString`, `@IsNotEmpty`) jika `type === 'TRANSACTION'` (ID `SubOrder` dari modul Order) |
| `productId` | `string` | Kondisional | Wajib jika `type === 'PRODUCT_INQUIRY'` (belum aktif di Fase 1) |
| `shopId` | `string` | Ya | `@IsString`, `@IsNotEmpty`; harus cocok dengan `subOrder.shopId` |

### Contoh Request (`curl`)

```bash
curl -X POST "http://localhost:8010/api/v1/chat/rooms" \
  -H "Authorization: Bearer <ACCESS_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{
    "type": "TRANSACTION",
    "orderId": "sub_ord_0192abc",
    "shopId": "shp_vendor_001"
  }'
```

### Contoh Respons Sukses (`201 Created`)

> [!WARNING] Implementation Note — Status HTTP Wire Selalu `201`
> Meskipun `RoomController.createRoom` mengembalikan `statusCode: isExisting ? 200 : 201`, NestJS menetapkan status HTTP default `@Post` menjadi `201`, dan `ResponseInterceptor` menimpa field `statusCode` dari `response.statusCode` (`201`). Client harus memeriksa `data.isExisting` (boolean) untuk membedakan room baru vs existing, bukan hanya HTTP status code.

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Chat room created",
  "data": {
    "id": "550e8400-e29b-41d4-a716-446655440000",
    "type": "TRANSACTION",
    "status": "ACTIVE",
    "orderId": "sub_ord_0192abc",
    "productId": null,
    "shopId": "shp_vendor_001",
    "buyerId": "usr_customer_001",
    "vendorId": "usr_vendor_001",
    "lastMessageAt": null,
    "closedAt": null,
    "closedReason": null,
    "createdAt": "2026-11-27T10:00:00.000Z",
    "updatedAt": "2026-11-27T10:00:00.000Z",
    "isExisting": false
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-27T10:00:00.120Z",
    "path": "/api/v1/chat/rooms",
    "requestId": "req-001",
    "durationMs": 34
  }
}
```

### Tabel Error `POST /api/v1/chat/rooms`

| HTTP Status | `error.code` | Kondisi Pemicu (`room.service.ts`) |
| --- | --- | --- |
| `400` | `VALIDATION_ERROR` / `INVALID_REQUEST` | DTO tidak valid, `type` di luar enum, atau `orderId` kosong |
| `401` | `UNAUTHORIZED` / `INVALID_TOKEN` | Token hilang, kedaluwarsa, atau `aud` tidak cocok dengan `X-Client-App` |
| `403` | `ORDER_ACCESS_DENIED` | User bukan `order.userId`, bukan `actualVendorId`, dan gagal `validateUserPermissions(['chat:read', 'order:read'], shopId)` |
| `403` | `GUARANTEE_EXPIRED` | `order.status === 'COMPLETED'` dan `Date.now() - updatedAt > 7 hari` (untuk pembuatan room baru) |
| `403` | `ORDER_NOT_ACTIVE` | Status order bukan *in-flight* (`PENDING`, `PAID`, `PROCESSING`, `PACKED`, `SHIPPED`, `DELIVERED`) dan bukan *dispute* (`RETURN_REQUESTED`, `RETURN_APPROVED`, `RETURN_SHIPPED`, `DISPUTE_IN_MEDIATION`) |
| `404` | `ORDER_NOT_FOUND` | `subOrder` tidak ditemukan di database Order |
| `422` | `INVALID_SHOP` | `order.shopId !== dto.shopId`, atau toko tidak ditemukan / tidak memiliki `userId`/`vendorId` di `VENDOR_CONTRACT` |
| `501` | `FEATURE_NOT_AVAILABLE` | `dto.type === 'PRODUCT_INQUIRY'` (Fase 2, `details: { plannedRelease: "Q1 2027", currentPhase: 1 }`) |

## 2. List Chat Rooms (Inbox)

Mengambil daftar percakapan milik user yang sedang login (sebagai pembeli, pemilik toko, partisipan terdaftar, atau berdasarkan `shopId`), lengkap dengan `shopInfo`, `orderInfo`, `participants`, `lastMessage`, dan `unreadCount`.

- **Method & Path**: `GET /api/v1/chat/rooms`
- **Controller**: `RoomController.getRooms` (`src/modules/chat/controller/room.controller.ts:48–83`)
- **Guard**: `JwtAuthGuard`
- **Rate Limit**: `public_read` (`240 req / 60s` per IP)

### Query Parameters & Headers

| Parameter / Header | Tipe | Default | Keterangan |
| --- | --- | --- | --- |
| `page` (query) | `integer` | `1` | Minimal `1` |
| `limit` (query) | `integer` | `20` | Di-clamp antara `1` sampai `50` |
| `status` (query) | `'ACTIVE' \| 'CLOSED'` | `undefined` | Jika nilai lain dikirim → `400 VALIDATION_ERROR` |
| `shopId` (query) | `string` | `undefined` | Prioritas resolusi `shopId`: `x-shop-id` → `x-tenant-id` → `?shopId=` → `request.user.shopId` |

> [!CAUTION] P0-1 Security Vulnerability — Cross-Tenant IDOR pada `shopId`
> `room.controller.ts:68` meneruskan `x-shop-id`, `x-tenant-id`, atau `?shopId=` langsung ke `room.repository.ts:57` (`OR: [..., { shopId }]`) **tanpa memverifikasi** apakah user tersebut benar pemilik atau staf toko tersebut. Siapa pun yang memiliki JWT valid dapat menyisipkan `x-shop-id: <targetShopId>` untuk membaca seluruh daftar percakapan toko lain. Lihat resep perbaikannya di [Protecting Chat Endpoints & WS](../50-guides/protecting-chat-endpoints-and-ws.md).

> [!WARNING] Implementation Note — 3 Perilaku Penting di `GET /api/v1/chat/rooms`
> 1. **Early-Return Envelope**: Respons mengembalikan `meta: { total, page, limit, totalPages, durationMs }` tanpa field `error`, `meta.timestamp`, `meta.path`, dan `meta.requestId`.
> 2. **PostgreSQL `NULLS FIRST` Ordering (P2-6)**: Query memakai `orderBy: { lastMessageAt: 'desc' }` (`room.repository.ts:64`), sehingga room baru yang belum memiliki pesan (`lastMessageAt: null`) muncul di urutan paling atas di atas percakapan aktif.
> 3. **Hardcoded `isOnline: true` & N+1 Queries (P1-9 / P2-1)**: `room.service.ts:270–314` memanggil `orderPrisma.subOrder.findUnique`, `vendorContract.getShopById`, dan `userContract.getUserById` per room (N+1), serta men-hardcode `isOnline: true` untuk semua `participants` dan `shopInfo` di daftar inbox.

### Contoh Request (`curl`)

```bash
curl -X GET "http://localhost:8010/api/v1/chat/rooms?page=1&limit=20&status=ACTIVE" \
  -H "Authorization: Bearer <ACCESS_TOKEN>" \
  -H "X-Client-App: b2b-portal" \
  -H "X-Shop-Id: shp_vendor_001"
```

### Contoh Respons Sukses (`200 OK` — Early-Return Envelope)

```json
{
  "statusCode": 200,
  "success": true,
  "message": "Chat rooms retrieved",
  "data": [
    {
      "id": "550e8400-e29b-41d4-a716-446655440000",
      "type": "TRANSACTION",
      "status": "ACTIVE",
      "orderId": "sub_ord_0192abc",
      "productId": null,
      "shopId": "shp_vendor_001",
      "buyerId": "usr_customer_001",
      "vendorId": "usr_vendor_001",
      "lastMessageAt": "2026-11-27T10:15:00.000Z",
      "closedAt": null,
      "closedReason": null,
      "shopInfo": {
        "id": "shp_vendor_001",
        "name": "Gadgeton Flagship Store",
        "logoUrl": "https://cdn.example.com/logo.png",
        "isOnline": true
      },
      "orderInfo": {
        "orderId": "sub_ord_0192abc",
        "orderNumber": "SUB_ORD_",
        "status": "PROCESSING",
        "statusLabel": "PROCESSING",
        "productPreview": "Headphone Wireless Pro",
        "productImageUrl": "https://cdn.example.com/prod.jpg",
        "quantity": 1,
        "orderDate": "2026-11-26T08:00:00.000Z"
      },
      "participants": [
        {
          "id": "part-1",
          "roomId": "550e8400-e29b-41d4-a716-446655440000",
          "userId": "usr_customer_001",
          "role": "BUYER",
          "lastReadAt": "2026-11-27T10:10:00.000Z",
          "name": "Budi Santoso",
          "avatar": "",
          "isOnline": true
        }
      ],
      "lastMessage": {
        "id": "msg-001",
        "roomId": "550e8400-e29b-41d4-a716-446655440000",
        "senderId": "usr_customer_001",
        "senderRole": "BUYER",
        "type": "TEXT",
        "content": "Halo kak, kapan barang dikirim?",
        "createdAt": "2026-11-27T10:15:00.000Z"
      },
      "unreadCount": 2
    }
  ],
  "meta": {
    "total": 1,
    "page": 1,
    "limit": 20,
    "totalPages": 1,
    "durationMs": 42
  }
}
```

## 3. Get Room Detail

Mengambil detail lengkap 1 room (baik status `ACTIVE` maupun `CLOSED`) agar pembeli dan vendor tetap dapat melihat riwayat percakapan serta informasi pesanan. Berbeda dengan daftar inbox, endpoint ini mengecek status online aktual ke Redis (`online:{userId}`).

- **Method & Path**: `GET /api/v1/chat/rooms/:roomId`
- **Controller**: `RoomController.getRoom` (`src/modules/chat/controller/room.controller.ts:85–99`)
- **Guard**: `JwtAuthGuard` + `roomService.validateRoomAccess(roomId, userId)`
- **Rate Limit**: `public_read` (`240 req / 60s` per IP)

### Contoh Request (`curl`)

```bash
curl -X GET "http://localhost:8010/api/v1/chat/rooms/550e8400-e29b-41d4-a716-446655440000" \
  -H "Authorization: Bearer <ACCESS_TOKEN>"
```

### Respons & Error

- `200 OK`: Mengembalikan `ApiResponse` standar dengan `data` berisi detail room (`shopInfo`, `orderInfo`, `participants` dengan `isOnline` riil dari Redis).
- `403 Forbidden` (`ACCESS_DENIED`): User gagal lolos `validateRoomAccess`.
- `404 Not Found` (`ROOM_NOT_FOUND`): Room tidak ditemukan di database.

## 4. Close Chat Room

Menutup room transaksi yang sedang berstatus `ACTIVE` secara manual.

- **Method & Path**: `PATCH /api/v1/chat/rooms/:roomId/close`
- **Controller**: `RoomController.closeRoom` (`src/modules/chat/controller/room.controller.ts:101–121`)
- **Guard**: `JwtAuthGuard` + `roomService.validateRoomAccess(roomId, userId)`
- **Rate Limit**: `mutation` (`90 req / 60s` per IP)

### Request Body

| Field | Tipe | Wajib | Default | Keterangan |
| --- | --- | --- | --- | --- |
| `reason` | `string` | Opsional | `'MANUAL'` | Alasan penutupan yang disimpan di kolom `rooms.closed_reason` |

> [!WARNING] Implementation Note — Otorisasi & Side-Effect Gaps (P1-8 & P3-2)
> 1. Endpoint ini **hanya memeriksa `validateRoomAccess`** (bukan khusus admin/vendor), sehingga **pembeli (`BUYER`) juga dapat menutup room** transaksi yang masih aktif.
> 2. Penutupan manual lewat REST **tidak menulis pesan `SYSTEM`** ke tabel `messages` dan **tidak mem-broadcast event `room_closed`** melalui `ChatGateway`, berbeda dengan penutupan otomatis lewat `ChatListener`.
> 3. Parameter `@Query('shopId') queryShopId` di `room.controller.ts:106` dideklarasikan namun tidak pernah digunakan.

### Contoh Request & Respons (`200 OK`)

```bash
curl -X PATCH "http://localhost:8010/api/v1/chat/rooms/550e8400-e29b-41d4-a716-446655440000/close" \
  -H "Authorization: Bearer <ACCESS_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{ "reason": "MANUAL" }'
```

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Room ditutup",
  "data": {
    "status": "CLOSED"
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-27T10:20:00.000Z",
    "path": "/api/v1/chat/rooms/550e8400-e29b-41d4-a716-446655440000/close",
    "requestId": "req-002",
    "durationMs": 15
  }
}
```

## 5. Get Unread Summary

Mengembalikan total pesan belum dibaca milik user dari Redis Hash `unread_rooms:{userId}` (`HVALS` O(M)).

- **Method & Path**: `GET /api/v1/chat/unread-summary`
- **Controller**: `RoomController.getUnreadSummary` (`src/modules/chat/controller/room.controller.ts:123–132`)
- **Guard**: `JwtAuthGuard`
- **Rate Limit**: `public_read` (`240 req / 60s` per IP)

### Contoh Respons (`200 OK`)

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Unread summary retrieved",
  "data": {
    "totalUnread": 5,
    "rooms": []
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-27T10:21:00.000Z",
    "path": "/api/v1/chat/unread-summary",
    "requestId": "req-003",
    "durationMs": 3
  }
}
```

> [!NOTE] Catatan `rooms: []`
> Field `data.rooms` saat ini selalu array kosong (`room.controller.ts:130`). Untuk mendapatkan rincian unread per room, client membaca field `unreadCount` pada respons `GET /api/v1/chat/rooms`.

## 6. Get Message History (Cursor Pagination)

Mengambil riwayat pesan pada sebuah room secara berurutan dari terbaru ke terlama (`orderBy: { createdAt: 'desc' }`) menggunakan *cursor-based pagination* (`limit + 1` lookahead untuk menghitung `hasMore`).

- **Method & Path**: `GET /api/v1/chat/rooms/:roomId/messages`
- **Controller**: `MessageController.getMessages` (`src/modules/chat/controller/message.controller.ts:29–65`)
- **Guard**: `JwtAuthGuard` + `roomService.validateRoomAccess(roomId, userId)`
- **Rate Limit**: `public_read` (`240 req / 60s` per IP)

### Query Parameters

| Parameter | Tipe | Default | Keterangan |
| --- | --- | --- | --- |
| `cursor` | `string` (UUID pesan) | `undefined` | ID pesan terakhir dari halaman sebelumnya (`skip: 1` di Prisma) |
| `limit` | `integer` | `30` | Di-clamp antara `1` sampai `50` |

### Contoh Request (`curl`)

```bash
curl -X GET "http://localhost:8010/api/v1/chat/rooms/550e8400-e29b-41d4-a716-446655440000/messages?limit=30&cursor=msg-099" \
  -H "Authorization: Bearer <ACCESS_TOKEN>"
```

### Contoh Respons Sukses (`200 OK`)

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": {
    "messages": [
      {
        "id": "msg-098",
        "roomId": "550e8400-e29b-41d4-a716-446655440000",
        "senderId": "usr_vendor_001",
        "senderRole": "VENDOR",
        "type": "TEXT",
        "content": "Halo kak, pesanan segera kami proses hari ini ya.",
        "metadata": null,
        "clientMessageId": "cmsg-1732700001",
        "isDeleted": false,
        "deletedAt": null,
        "createdAt": "2026-11-27T10:16:00.000Z",
        "senderInfo": {
          "name": "Gadgeton Flagship Store",
          "avatar": "https://cdn.example.com/logo.png"
        }
      }
    ],
    "pagination": {
      "hasMore": true,
      "nextCursor": "msg-069",
      "limit": 30
    }
  },
  "error": null,
  "meta": {
    "cursor": "msg-099",
    "limit": 30,
    "timestamp": "2026-11-27T10:22:00.000Z",
    "path": "/api/v1/chat/rooms/550e8400-e29b-41d4-a716-446655440000/messages?limit=30&cursor=msg-099",
    "requestId": "req-004",
    "durationMs": 19
  }
}
```

### Perilaku Cache `senderInfo`

Setiap pesan diperkaya oleh `MessageService.getSenderInfo()` (`message.service.ts:102–134`) menggunakan Redis Hash `user_cache:{userId}:{shopId || 'none'}` dengan TTL **300 detik**:

- Jika `senderRole === 'SYSTEM'` atau `senderId === 'SYSTEM'` → `{ name: 'Sistem', avatar: '' }`.
- Jika `senderRole === 'VENDOR'` dan `shopId` tersedia → menampilkan **nama toko & logo toko** dari `VENDOR_CONTRACT.getShopById(shopId)` agar identitas staf toko terabstraksi sebagai toko.
- Jika `senderRole === 'BUYER'` → mengambil `user.name` dari `USER_CONTRACT.getUserById(userId)` (`avatar` selalu `""`).

## Dokumen Terkait

- [Indeks Referensi API](./README.md)
- [Media Upload & SSE Unread Stream](./media-upload-and-sse.md)
- [WebSocket Gateway (`ChatGateway`)](./websocket-gateway.md)
- [Siklus Hidup Room & Masa Garansi 7 Hari](../20-business-flows/room-lifecycle-and-guarantee-window.md)
