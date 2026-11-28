---
title: Kontrol Keamanan & Backlog 24 Temuan Security, Bugs & Tech Debt (P0–P3)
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
  - src/modules/chat/gateway/ws-jwt.guard.ts
  - src/modules/chat/service/room.service.ts
  - src/modules/chat/service/chat-messaging.service.ts
  - src/modules/chat/service/message.service.ts
  - src/modules/chat/service/chat.listener.ts
  - src/modules/chat/service/chat.service.ts
  - src/modules/chat/repository/room.repository.ts
  - src/core/adapters/socket-io.adapter.ts
  - src/core/security/api-rate-limit.guard.ts
  - src/modules/auth/jwt-auth.guard.ts
  - src/modules/auth/session/socket-auth.service.ts
  - src/modules/notification/service/redis.service.ts
  - src/modules/payment/controller/payment.gateway.ts
---

# Kontrol Keamanan & Backlog 24 Temuan Security, Bugs & Tech Debt (P0–P3)

Dokumen ini menyajikan postur pertahanan berlapis (*5-Layer Defense-in-Depth*) yang saat ini berjalan pada `ChatModule` serta daftar lengkap dan transparan **24 temuan terverifikasi dari kode sumber** (`4 P0`, `9 P1`, `9 P2`, `2 P3`) beserta referensi `file:line`, dampak, dan langkah remediasi konkret.

## 1. Arsitektur 5-Layer Defense-in-Depth

| Layer | Kontrol yang Sudah Aktif | Celah yang Masih Terbuka |
| --- | --- | --- |
| **Layer 1 — Network, CORS & Rate Limit** | HTTP CORS allowlist di `src/main.ts:71–95`; global IP-bound `ApiRateLimitGuard` (`public_read` 240/60s, `mutation` 90/60s) dengan fallback FIFO in-memory; Fastify multipart cap 50 MB | **P0-3** WS CSWSH (`cors: { origin: true }`); **P1-6** nol WS rate limiter; **P1-5** `MediaUploadRateLimiter` (15/60s per user) belum terpasang |
| **Layer 2 — Identity & Session Auth** | `JwtAuthGuard` (HTTP/SSE) + `SocketAuthService` (WS handshake) memisahkan audience `larisin:storefront` vs `larisin:portal` dan cookie per-app tanpa fallback lintas-app | **P1-7** hardcoded fallback `'larisin-default-jwt-secret-2026'` & `JWT_SECRET` absen dari `.env.example`; **P1-3** `heartbeat` tanpa `WsJwtGuard` |
| **Layer 3 — Resource & Tenant Authorization** | `RoomService.validateRoomAccess()` pada `getRoom`, `closeRoom`, `getMessages`, `upload`, `join_room`, `send_message` dengan validasi tenant RBAC ke `USER_CONTRACT` | **P0-1** IDOR `shopId` di `GET /chat/rooms`; **P0-2** `ChatMediaController` tanpa authZ; **P1-1** 4 WS events tanpa cek akses; **P1-4** `chat:reply` tidak dicek & revoked staff tetap lolos; **P1-8** buyer bisa tutup room |
| **Layer 4 — Input Validation & Media Integrity** | Global HTTP `ValidationPipe` (`whitelist: true, transform: true`); `CreateRoomDto` memakai `@IsIn()`; 10 MIME whitelist & 10/20/50 MB cap di `MessageController.uploadFile`; idempotensi `(senderId, clientMessageId)` | **P0-4** `MessageType.SYSTEM` spoofing & unvalidated media URL (XSS); **P1-2** WS tanpa `ValidationPipe`; **P1-5** upload tanpa `verifyFileMagicBytes` (no ClamAV) |
| **Layer 5 — Data Isolation, Privacy & Resilience** | Database terpisah `larisin_chats` (`DB_POOL_MAX_CHAT=2`); token File Gateway terisolasi `CHAT_FILE_GATEWAY_TOKEN`; Redis `HVALS` O(M) anti-`KEYS` | **P1-9** direct `OrderPrismaService` injection (+ N+1); **P2-2** single-instance WS/SSE bottleneck; **P2-9** tanpa retensi/erasure UU PDP |

## 2. Ringkasan Statistik 24 Temuan Terverifikasi

| Prioritas | Jumlah | Fokus Utama |
| --- | --- | --- |
| **P0 (Critical)** | **4** | Cross-tenant IDOR, unrestricted legacy upload, WS CSWSH CORS override, stored XSS / `SYSTEM` spoofing |
| **P1 (High)** | **9** | 4 WS IDOR events, no WS `ValidationPipe`, unguarded `heartbeat`, RBAC gaps (`chat:reply`/revoked staff/Super Admin), no magic bytes/upload limiter, no WS rate limit, hardcoded `JWT_SECRET`, buyer close room, `OrderPrismaService` DB-per-Module leak |
| **P2 (Medium)** | **9** | Broken offline presence broadcast, single-instance WS/SSE scaling, unbounded `online_map`, legacy `ChatService` bug & dead controller, envelope/201 anomalies, `NULLS FIRST` sorting, no 7-day auto-close cron, unread summary/N+1 heuristics, zero UU PDP retention/erasure |
| **P3 (Low)** | **2** | Zero `.spec.ts` tests & 0 callers on chunked video routes, cross-module `RedisService` ownership coupling & unused params |
| **Total** | **24** | — |

## 3. Daftar Lengkap 24 Temuan (P0–P3)

### P0 — Critical (4 Temuan — Wajib Fix Sebelum Release Produksi)

| ID | Temuan | Lokasi (`file:line`) | Dampak | Remediasi Konkret |
| --- | --- | --- | --- | --- |
| **P0-1** | **Cross-Tenant IDOR pada `GET /api/v1/chat/rooms`** | `room.controller.ts:68`, `room.repository.ts:57` | User terautentikasi mana pun dapat mengirim header `x-shop-id` / `x-tenant-id` atau query `?shopId=` milik toko lain untuk membaca seluruh inbox, nama pembeli, preview pesanan, dan `lastMessage` toko tersebut | Validasi `shopId` melalui `VENDOR_CONTRACT.getShopById(shopId)` (cek `vendorId === userId`) atau `USER_CONTRACT.validateUserPermissions(userId, ['chat:read'], shopId)` sebelum memasukkannya ke query repository; tolak dengan `403` bila tidak berwenang |
| **P0-2** | **Unrestricted Legacy Upload `ChatMediaController`** | `chat-media.controller.ts:12–43`, `chat.module.ts:35` | `POST /api/v1/chats/:chatId/media/attachment` tidak memiliki `validateRoomAccess`, tidak memfilter MIME type, tidak mengecek magic bytes, dan tidak memakai `MediaUploadRateLimiter` | Hapus `ChatMediaController` dari `ChatModule.controllers` dan hapus file-nya (0 pemanggil frontend aktif) atau alihkan ke pipeline terproteksi |
| **P0-3** | **Cross-Site WebSocket Hijacking (CSWSH) via CORS Override** | `chat.gateway.ts:26`, `payment.gateway.ts:22`, `socket-io.adapter.ts:94,105–107` | `cors: { origin: true, credentials: true }` pada kedua gateway menimpa whitelist origin di `SocketIoAdapter`, memungkinkan situs pihak ketiga membuka sesi WS memakai HttpOnly cookie user | Hapus blok `cors: { origin: true, ... }` dari `@WebSocketGateway` pada `ChatGateway` **dan** `PaymentGateway`, serta hapus baris bypass `origin === true` & spread `...(options.cors)` di `socket-io.adapter.ts` |
| **P0-4** | **Unvalidated Media URL (XSS) & `MessageType.SYSTEM` Spoofing** | `chat-messaging.service.ts:57,82`, `ws-message.dto.ts:15` | Klien dapat mengirim `type: 'SYSTEM'` (pesan sistem palsu untuk phishing) serta menyisipkan `javascript:` atau URL eksternal pada `IMAGE`/`VIDEO`/`DOCUMENT` yang dirender di `<a href={content}>` | Tolak `MessageType.SYSTEM` pada jalur klien; untuk `IMAGE`/`VIDEO`/`DOCUMENT` wajibkan `content` berasal dari origin `FILE_GATEWAY_BASE_URL` (atau allowlist CDN HTTPS); sanitasi skema URL di frontend |

### P1 — High (9 Temuan)

| ID | Temuan | Lokasi (`file:line`) | Dampak | Remediasi Konkret |
| --- | --- | --- | --- | --- |
| **P1-1** | **IDOR pada 4 Event WS (`leave_room`, `typing_start`, `typing_stop`, `mark_as_read`)** | `chat.gateway.ts:132–141,190–225` | User terautentikasi dapat mem-broadcast typing/presence palsu ke room mana pun dan memicu `P2025` pada `mark_as_read` | Panggil `validateRoomAccess(roomId, socket.userId!)` pada keempat handler sebelum mutasi Redis/DB atau broadcast |
| **P1-2** | **Tidak Ada `ValidationPipe` pada `ChatGateway`** | `chat.gateway.ts:25`, `main.ts:97` | Global HTTP `ValidationPipe` tidak berjalan di WS; decorator DTO (`@MaxLength(64)`, `@IsObject()`, `@IsNotEmpty()`) pada `JoinRoomDto` & `WsSendMessageDto` diabaikan | Pasang `@UsePipes(new ValidationPipe({ whitelist: true, transform: true, exceptionFactory: ... }))` pada `ChatGateway` |
| **P1-3** | **Handler `heartbeat` Tanpa `WsJwtGuard`** | `chat.gateway.ts:227–233` | Koneksi tidak terautentikasi (mis. socket payment) dapat memanggil `heartbeat` dan menerima `wsOk` | Tambahkan `@UseGuards(WsJwtGuard)` pada `handleHeartbeat` |
| **P1-4** | **RBAC Gaps: `chat:reply` Tidak Dicek, Staf Revoked Permanen, Super Admin Terkunci** | `room.service.ts:86,109,155–184` | Staf read-only tetap bisa membalas; staf yang dipecat/dicabut perannya tetap memiliki akses permanen via `room_participants`; Super Admin gagal membuka room mediasi | Cek `chat:reply` di `sendMessage`/`uploadFile`; re-validasi `validateUserPermissions` untuk staf non-owner (jangan hanya percaya `room_participants`) & invalidasi `room_access:*` saat role dicabut; izinkan `isPlatformAdminOrStaff` |
| **P1-5** | **Upload Kanonik Tanpa Magic-Byte Check & `MediaUploadRateLimiter`** | `message.controller.ts:71–154` | MIME header mudah di-spoof (mis. HTML/SVG disamarkan sebagai `image/jpeg`); satu user dapat menghabiskan kuota File Gateway (90 req/60s per IP) | Integrasikan `verifyFileMagicBytes()` (diperluas untuk GIF + video signatures MP4/WebM/MOV/AVI/MKV) dan panggil `mediaUploadRateLimiter.enforce(userId)` |
| **P1-6** | **Tidak Ada Rate Limiter pada WebSocket** | `api-rate-limit.guard.ts:145`, `chat.gateway.ts` | Penyerang dapat membanjiri `send_message` & `typing_start` hingga menjenuhkan pool PostgreSQL (`DB_POOL_MAX_CHAT=2`) dan Redis | Implementasikan `WsRateLimitGuard` berbasis Redis sliding/fixed window per `userId` (mis. 30 `send_message`/60s, 60 `typing_*`/60s) |
| **P1-7** | **Hardcoded Fallback `JWT_SECRET` & Absen di `.env.example`** | `jwt-auth.guard.ts:47–48`, `socket-auth.service.ts:72–74`, `.env.example:53–56` | Jika `JWT_SECRET` lupa diset di produksi (karena tidak ada di `.env.example`), seluruh JWT ditandatangani/diverifikasi dengan secret publik `'larisin-default-jwt-secret-2026'` | Tambahkan `JWT_SECRET` wajib di `.env.example` dan fail-fast saat startup jika `NODE_ENV === 'production'` tanpa `JWT_SECRET` |
| **P1-8** | **Pembeli Bisa Menutup Room Transaksi Secara Manual Tanpa Broadcast** | `room.controller.ts:101–121` | Pembeli atau staf read-only dapat menutup room `ACTIVE` secara sepihak, dan lawan bicara tidak menerima pesan sistem maupun event `room_closed` | Batasi `PATCH /close` hanya untuk `Super Admin` atau `Vendor Owner`/`Admin Toko` (dengan izin khusus), tulis pesan `SYSTEM`, dan panggil `chatGateway.broadcastRoomClosed()` |
| **P1-9** | **Direct `OrderPrismaService` Injection (+ N+1 Query)** | `room.service.ts:14,26,50,222,273` | Pelanggaran satu-satunya Database-per-Module di monolith; 1 request `GET /chat/rooms?limit=50` memicu 50 query paralel ke `larisin_orders` (`DB_POOL_MAX_ORDER=3`) | Tambahkan `getSubOrderChatEligibility` dan `getSubOrdersBatchForChat` ke `ORDER_CONTRACT`, lalu hapus import `OrderPrismaService` dari `RoomService` |

### P2 — Medium (9 Temuan)

| ID | Temuan | Lokasi (`file:line`) | Dampak | Remediasi Konkret |
| --- | --- | --- | --- | --- |
| **P2-1** | **Offline Presence Tidak Terkirim & Inbox Hardcode `isOnline: true`** | `chat.gateway.ts:87–93`, `room.service.ts:294,296,308` | `socket.rooms` sudah kosong saat event `disconnect` berjalan sehingga `presence_update: false` tidak pernah terkirim; daftar inbox selalu menampilkan semua toko/user online | Dengarkan `socket.on('disconnecting', ...)` di `handleConnection` untuk broadcast `isOnline: false`; cek Redis `MGET`/`EXISTS` di `findRoomsByUserId` |
| **P2-2** | **Single-Instance WS & SSE Bottleneck (+ `MaxListenersExceededWarning`)** | `socket-io.adapter.ts`, `chat.gateway.ts:45,256`, `sse.controller.ts:59` | Horizontal scaling (>1 pod) memecah broadcast WS dan push SSE lintas instance; >10 tab SSE per user memicu warning `EventEmitter` | Pasang `@socket.io/redis-adapter`, migrasikan push SSE `chat.unread.*` ke Redis Pub/Sub, dan batasi/set `maxListeners` pada emitter |
| **P2-3** | **Pertumbuhan Unbounded Redis `online_map` & Multi-Tab Overwrite** | `redis.service.ts:69–78` | `online_map` tidak memiliki TTL sehingga disconnect tidak bersih menumpuk key mati; menutup 1 dari 2 tab menghapus status online user | Ganti ke Redis Set per user `online_sockets:{userId}` (TTL 30s) dan hapus `online_map` atau pakai ZSET dengan cleanup |
| **P2-4** | **Bug `ChatService.getShopById(userId)`, Dead `ChatController` & Unused `CHAT_CONTRACT`** | `chat.service.ts:98`, `chat.controller.ts`, `chat.module.ts:6` | `getParticipantInfo` gagal saat role `VENDOR`; kode mati membingungkan developer baru | Hapus `chat.controller.ts`, perbaiki `ChatContractImpl` agar mendelegasikan ke `RoomService` atau deprecate `ChatService` |
| **P2-5** | **Anomali Envelope `GET /rooms` & HTTP `201` pada `POST /rooms`** | `room.controller.ts:40–45,71–82`, `ResponseInterceptor.ts:102–119` | `GET /rooms` kehilangan `error`, `timestamp`, `path`, `requestId`; `POST /rooms` selalu HTTP `201` meski `isExisting: true` | Kembalikan `{ message, data, meta }` standar (tanpa `statusCode` manual) dan gunakan `@Res({ passthrough: true })` untuk `200` saat `isExisting: true` |
| **P2-6** | **PostgreSQL `NULLS FIRST` pada `GET /chat/rooms`** | `room.repository.ts:64` | Room baru tanpa pesan (`lastMessageAt: null`) selalu menyalip percakapan aktif di puncak inbox | Ubah ke `orderBy: [{ lastMessageAt: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }]` |
| **P2-7** | **`suborder.completed` No-Op Tanpa Scheduler Auto-Close 7 Hari** | `chat.listener.ts:12–20` | Room dari pesanan `COMPLETED` > 7 hari tetap `ACTIVE` di DB sehingga peserta lama masih dapat mengirim pesan via WS | Tambahkan `@Cron` harian (atau cek `GUARANTEE_WINDOW_MS` di `ChatMessagingService.sendMessage`) untuk menutup room lewat 7 hari dengan `GUARANTEE_EXPIRED` |
| **P2-8** | **`unread-summary` `rooms: []`, Binary Fallback & N+1 `getSenderInfo`** | `room.controller.ts:130`, `room.service.ts:300–304`, `message.service.ts:88–93`, `message.controller.ts:238–297` | `rooms: []` selalu kosong; fallback unread saat Redis kosong hanya `0`/`1`; `getMessageHistory` memanggil Redis/contract per pesan; `uploadVideoPart` tanpa cap ukuran per chunk | Populasikan map `unread_rooms:{userId}` di `unread-summary`, deduplikasi `(senderId, senderRole)` sebelum lookup `getSenderInfo`, batasi chunk ≤ 6 MB |
| **P2-9** | **Zero Retensi UU PDP, Tanpa `user.deleted` Listener & `ORDER_RETURNED` Missing** | `src/prisma/chat/schema.prisma:95–96`, `chat.gateway.ts:269–276` | Tidak ada mekanisme *right to erasure*, kolom `isDeleted`/`deletedAt` tidak terpakai, dan pesan WS `ORDER_RETURNED` memakai fallback generik | Tambah `@OnEvent('user.deleted')` untuk anonimisasi PII + hapus media File Gateway; tambahkan key `ORDER_RETURNED` di `chat.gateway.ts:271` |

### P3 — Low (2 Temuan)

| ID | Temuan | Lokasi (`file:line`) | Dampak | Remediasi Konkret |
| --- | --- | --- | --- | --- |
| **P3-1** | **Zero Automated Tests (`0` `.spec.ts`) & 4 Endpoint Chunked Video Tidak Terpakai** | `src/modules/chat/`, `message.controller.ts:160–392` | Risiko regresi tinggi saat refaktor; *attack surface* tambahan dari 4 route video tanpa pemanggil frontend | Tambahkan suite `node:test` (lihat [Panduan Testing](../50-guides/testing.md)) dan evaluasi apakah 4 route chunked video tetap dibutuhkan |
| **P3-2** | **Coupling `RedisService` di `NotificationModule`, Unused `queryShopId`, Tanpa Inbox WS Preview** | `src/modules/notification/service/redis.service.ts:69–136`, `room.controller.ts:106` | Perubahan Redis di modul Notifikasi berisiko mematahkan Chat; sidebar inbox tidak menerima preview pesan baru tanpa refresh | Ekstrak `CoreRedisModule` + `ChatRedisService` khusus di `ChatModule`, hapus param `queryShopId` tak terpakai di `closeRoom` |

## Dokumen Terkait

- [Katalog Permission & Guard](./permission-catalog.md)
- [Privasi Data (UU PDP) & Runbook Operasional](./data-privacy-and-operations.md)
- [Panduan Mengamankan Endpoint & WS](../50-guides/protecting-chat-endpoints-and-ws.md)
- [Audit Keamanan & Batas Lintas Modul 2026](../99-history/2026-chat-security-and-cross-module-audit.md)
