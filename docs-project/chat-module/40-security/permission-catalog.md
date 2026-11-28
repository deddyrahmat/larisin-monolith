---
title: Katalog Permission, Guard & Matriks Otorisasi Chat Module
module: chat-module
doc_type: reference
status: stable
owner: "@team-chat"
last_reviewed: 2026-11-27
source_of_truth:
  - src/modules/chat/controller/room.controller.ts
  - src/modules/chat/controller/message.controller.ts
  - src/modules/chat/controller/chat-media.controller.ts
  - src/modules/chat/controller/sse.controller.ts
  - src/modules/chat/gateway/chat.gateway.ts
  - src/modules/chat/gateway/ws-jwt.guard.ts
  - src/modules/chat/service/room.service.ts
  - src/modules/chat/service/chat-messaging.service.ts
  - src/modules/auth/jwt-auth.guard.ts
  - src/modules/auth/session/socket-auth.service.ts
  - scripts/migrate/02-full-permission-taxonomy.ts
  - scripts/seed/seed-user.ts
---

# Katalog Permission, Guard & Matriks Otorisasi Chat Module

Dokumen ini memetakan seluruh mekanisme autentikasi (*Authentication*) dan otorisasi (*Authorization / Tenant RBAC*) pada **13 route HTTP/SSE aktif** dan **7 event WebSocket** di `ChatModule`, serta membandingkan taksonomi *permission* yang di-seed di database User dengan penegakan aktual (*runtime enforcement*) di kode backend.

## 1. Mekanisme Autentikasi & Guard

| Layer / Komponen | File Sumber | Cara Kerja Aktual |
| --- | --- | --- |
| `JwtAuthGuard` | `src/modules/auth/jwt-auth.guard.ts` | Memverifikasi JWT HS256 (`Authorization: Bearer` atau HttpOnly cookie sesuai `X-Client-App`), mengecek `typ === 'access'` dan `aud` (`larisin:storefront` vs `larisin:portal`). Menempelkan `request.user` (`sub`, `id`, `userId`, `role`/`primaryRole`) |
| `SocketAuthService` | `src/modules/auth/session/socket-auth.service.ts` | Dipanggil pada middleware handshake `ChatGateway.afterInit`. Membaca `handshake.auth.clientApp`, mengekstrak token dari 4 tier (`auth.token` → `query.token` → `Bearer` → cookie per-app), memvalidasi HS256 + `typ` + `aud` |
| `WsJwtGuard` | `src/modules/chat/gateway/ws-jwt.guard.ts` | Memastikan `socket.userId` telah terpasang dari handshake; jika kosong melempar `WsException({ code: 'UNAUTHORIZED' })` |
| `RoomService.validateRoomAccess` | `src/modules/chat/service/room.service.ts:150–189` | 4 tahap cek akses: (1) Redis cache `room_access:{roomId}:{userId}` TTL 300s/5s → (2) tabel `room_participants` → (3) fallback `room.buyerId` / `room.vendorId` (auto-insert participant) → (4) `USER_CONTRACT.validateUserPermissions(userId, ['chat:read', 'order:read'], room.shopId)` (auto-insert participant `VENDOR`) |

## 2. Matriks Auth & Guard — 13 Active HTTP & SSE Routes

| # | Route | Auth Guard | Cek Akses Room / Tenant Aktual | Celah Otorisasi Aktual |
| --- | --- | --- | --- | --- |
| 1 | `POST /api/v1/chat/rooms` | `JwtAuthGuard` | Buyer (`order.userId`), Vendor Owner (`actualVendorId`), atau staf toko (`['chat:read', 'order:read']` untuk `dto.shopId`) | `Super Admin` ditolak (`ORDER_ACCESS_DENIED`) |
| 2 | `GET /api/v1/chat/rooms` | `JwtAuthGuard` | Filter `OR` (`buyerId`, `vendorId`, `participants`, `shopId`) | **P0-1 IDOR**: `x-shop-id` / `x-tenant-id` / `?shopId=` tidak divalidasi kepemilikannya! |
| 3 | `GET /api/v1/chat/rooms/:roomId` | `JwtAuthGuard` | `validateRoomAccess(roomId, userId)` | Staf yang di-revoke tetap lolos via `room_participants` (P1-4) |
| 4 | `PATCH /api/v1/chat/rooms/:roomId/close` | `JwtAuthGuard` | `validateRoomAccess(roomId, userId)` | **P1-8**: `BUYER` maupun staf read-only dapat menutup room transaksi secara manual |
| 5 | `GET /api/v1/chat/unread-summary` | `JwtAuthGuard` | Scoped ke `request.user.sub` | Aman secara isolasi user |
| 6 | `GET /api/v1/chat/rooms/:roomId/messages` | `JwtAuthGuard` | `validateRoomAccess(roomId, userId)` | Staf revoked tetap bisa membaca histori via `room_participants` (P1-4) |
| 7 | `POST /api/v1/chat/rooms/:roomId/upload` | `JwtAuthGuard` | `validateRoomAccess(roomId, userId)` | **P1-4**: tidak mengecek `chat:reply`; **P1-5**: tanpa magic bytes & per-user upload limit |
| 8 | `POST /api/v1/chat/rooms/:roomId/upload/video/initiate` | `JwtAuthGuard` | `validateRoomAccess(roomId, userId)` | Tidak mengecek `chat:reply` |
| 9 | `POST /api/v1/chat/rooms/:roomId/upload/video/part` | `JwtAuthGuard` | `validateRoomAccess` + `session.roomId === roomId && session.userId === userId` | Sesi terikat ke `(roomId, userId)` |
| 10 | `POST /api/v1/chat/rooms/:roomId/upload/video/complete` | `JwtAuthGuard` | `validateRoomAccess` + `session.roomId === roomId && session.userId === userId` | Sesi terikat ke `(roomId, userId)` |
| 11 | `POST /api/v1/chat/rooms/:roomId/upload/video/abort` | `JwtAuthGuard` | Cek `session.roomId === roomId && session.userId === userId` | Tidak mengecek `validateRoomAccess`, tetapi terikat ke pembuat sesi |
| 12 | `POST /api/v1/chats/:chatId/media/attachment` | `JwtAuthGuard` | **TIDAK ADA** | **P0-2**: Siapa saja yang login bisa upload file apa saja ke room mana saja |
| 13 | `GET /api/v1/chat/sse/unread` | `JwtAuthGuard` | Scoped ke `request.user.id \|\| request.user.sub` | Aman secara isolasi user; native `EventSource` B2B terkendala default `clientApp` |

## 3. Matriks Auth & Guard — 7 WebSocket Events (`ChatGateway`)

| # | Event | Guard | Cek Akses Room / Permission Aktual | Celah Otorisasi Aktual |
| --- | --- | --- | --- | --- |
| 1 | `join_room` | `WsJwtGuard` | `validateRoomAccess(roomId, socket.userId)` | Revoked staff tetap lolos (P1-4) |
| 2 | `leave_room` | `WsJwtGuard` | **TIDAK ADA** | **P1-1 IDOR**: bisa emit `presence_update` palsu ke room orang lain |
| 3 | `send_message` | `WsJwtGuard` | `validateRoomAccess` + room `ACTIVE` (di `ChatMessagingService`) | **P1-4**: tidak mengecek `chat:reply`; **P0-4**: tidak memblokir `MessageType.SYSTEM` |
| 4 | `typing_start` | `WsJwtGuard` | **TIDAK ADA** | **P1-1 IDOR**: bisa spam `user_typing` + tulis key Redis `typing:{roomId}:*` di room orang lain |
| 5 | `typing_stop` | `WsJwtGuard` | **TIDAK ADA** | **P1-1 IDOR**: bisa emit `user_stopped_typing` ke room orang lain |
| 6 | `mark_as_read` | `WsJwtGuard` | **TIDAK ADA** | **P1-1 IDOR**: memanggil `updateLastRead` tanpa cek akses (throw Prisma `P2025` jika bukan participant) |
| 7 | `heartbeat` | **TIDAK ADA (P1-3)** | Hanya cek `if (socket.userId)` | Koneksi `?orderId` tanpa `socket.userId` tetap mendapat ACK `{ success: true, data: { ok: true } }` |

## 4. Taksonomi Tenant RBAC vs Runtime Enforcement

Pada skrip migrasi `scripts/migrate/02-full-permission-taxonomy.ts:32,57–58` dan seeder `scripts/seed/seed-user.ts:1957–1958,1973–2037`, terdapat 2 *tenant permission* khusus chat:

- `chat:read` — *"Read customer chat messages and conversations"*
- `chat:reply` — *"Reply to customer chat messages"*

### Matriks Role Seeded vs Akses Aktual di Runtime

| Role (`seed-user.ts` / `02-full-permission-taxonomy.ts`) | Tipe Role | Permission Chat di DB | `order:read` di DB | Bisa Akses Chat di Runtime? |
| --- | --- | --- | --- | --- |
| `Vendor Owner` | `TENANT` | `chat:read`, `chat:reply` | Ya | **Ya** (juga otomatis lolos via `room.vendorId`) |
| `Admin Toko` | `TENANT` | `chat:read`, `chat:reply` | Ya | **Ya** (`validateUserPermissions` lolos) |
| `Layanan Pelanggan` | `TENANT` | `chat:read`, `chat:reply` | Ya | **Ya** (`validateUserPermissions` lolos) |
| `Vendor Staff` (default legacy) | `TENANT` | Tidak ada | Ya | **Tidak** (gagal `chat:read`) |
| `Operasional Gudang` | `TENANT` | Tidak ada | Ya | **Tidak** (gagal `chat:read`) |
| `Keuangan Toko` | `TENANT` | Tidak ada | Ya | **Tidak** (gagal `chat:read`) |
| `Customer` | `GLOBAL` | Tidak ada | Tidak | **Ya** (hanya untuk room di mana `room.buyerId === userId`) |
| `Super Admin` | `GLOBAL` | Tidak ada (`GLOBAL_PERMISSIONS` tidak memuat `chat:*`) | `order:read_all` (bukan `order:read`) | **TIDAK (P1-4)** — terkunci dari seluruh room transaksi, termasuk saat mediasi sengketa! |

> [!WARNING] Implementation Note — 3 Kesenjangan RBAC Kritis (P1-4)
> 1. **`chat:reply` Tidak Pernah Dicek di Kode**: `room.service.ts:86,109,175` hanya memanggil `validateUserPermissions(userId, ['chat:read', 'order:read'], shopId)`. Akibatnya custom tenant role yang hanya diberi `chat:read` (read-only) tetap bisa mengirim pesan (`send_message`), mengunggah lampiran, dan menutup room.
> 2. **Staf yang Dicabut Perannya Tetap Memiliki Akses Selamanya**: Begitu staf toko lolos verifikasi sekali, `room.service.ts:177` menyisipkan baris permanen ke `room_participants`. Pada request berikutnya, `validateRoomAccess` (L155–159) langsung mengembalikan `true` begitu menemukan record `room_participants` (+ cache Redis 5 menit `room_access:*`) **tanpa memverifikasi ulang `validateUserPermissions`**!
> 3. **`Super Admin` Tidak Bisa Mengakses Room Mediasi**: Karena tidak ada bypass `isPlatformAdminOrStaff` (seperti yang sudah diterapkan di `PaymentGateway`), tim CS/Admin platform tidak dapat membuka riwayat percakapan saat menyelesaikan `DISPUTE_IN_MEDIATION`.

Lihat implementasi perbaikan lengkapnya di [Panduan Mengamankan Endpoint & WS](../50-guides/protecting-chat-endpoints-and-ws.md).

## Dokumen Terkait

- [Kontrol Keamanan & Backlog 24 Temuan](./security-controls.md)
- [Privasi Data (UU PDP) & Runbook Operasional](./data-privacy-and-operations.md)
- [Room Access Control & Cross-Module Boundaries](../20-business-flows/room-access-control-and-cross-module-boundaries.md)
- [User Roles & Permissions API](../../user-module/30-api-reference/roles-and-permissions.md)
