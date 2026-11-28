---
title: Glosarium Domain & Rekayasa Chat Module
module: chat-module
doc_type: reference
status: stable
owner: "@team-chat"
last_reviewed: 2026-11-27
source_of_truth:
  - src/core/adapters/socket-io.adapter.ts
  - src/core/ws/ws-ack.ts
  - src/modules/auth/session/socket-auth.service.ts
  - src/modules/auth/session/client-app.ts
  - src/modules/chat/domain/chat-domain.error.ts
  - src/modules/chat/gateway/chat.gateway.ts
  - src/modules/chat/service/room.service.ts
  - src/modules/chat/service/chat-messaging.service.ts
  - src/modules/chat/controller/message.controller.ts
  - src/modules/chat/controller/sse.controller.ts
  - src/prisma/chat/schema.prisma
---

# Glosarium Domain & Rekayasa Chat Module

Kamus referensi kanonik ini menyelaraskan terminologi bisnis dan teknis di seluruh 40 dokumen **Chat Module** agar Backend, Frontend, Mobile, QA, dan Product menggunakan bahasa yang sama (*Ubiquitous Language*).

---

## 1. Istilah Domain Bisnis

| Istilah | Definisi Kanonik | Lokasi Kode / Referensi |
|---|---|---|
| **Transaction Chat (`RoomType.TRANSACTION`)** | Percakapan antara pembeli dan toko yang wajib terikat pada satu `subOrderId` (`Room.orderId`). Merupakan satu-satunya tipe room yang aktif pada rilis Fase 1 MVP. | `src/prisma/chat/schema.prisma`, `RoomService.createOrGetRoom()` |
| **Product Inquiry Gate (`501 PRODUCT_INQUIRY`)** | Mekanisme penolakan eksplisit (`HttpStatus 501`, kode `FEATURE_NOT_AVAILABLE`, target rilis `Q1 2027`) terhadap permintaan pembuatan room pra-pembelian (`RoomType.PRODUCT_INQUIRY`) selama Fase 1. | `RoomService.createOrGetRoom()` (`L35-41`) |
| **7-Day Guarantee Window (Jendela Garansi 7 Hari)** | Kebijakan purnajual standar e-commerce 2026 yang menjaga room transaksi tetap terbuka selama **7 × 24 jam** sejak `subOrder.updatedAt` pada status `COMPLETED`. Lewat dari 7 hari, permintaan buat/buka room baru ditolak dengan `403 GUARANTEE_EXPIRED`. | `RoomService.createOrGetRoom()` (`L70-73`, `L121-127`), `ChatListener.handleOrderCompleted()` |
| **In-Flight Order Statuses** | Daftar 6 status pesanan berjalan yang otomatis memenuhi syarat chat aktif: `PENDING`, `PAID`, `PROCESSING`, `PACKED`, `SHIPPED`, `DELIVERED`. | `RoomService.createOrGetRoom()` (`L68`) |
| **Dispute & Return Statuses** | Daftar 4 status sengketa/retur yang otomatis memenuhi syarat chat aktif sekaligus memicu *auto-reopen* bila room sebelumnya berstatus `CLOSED`: `RETURN_REQUESTED`, `RETURN_APPROVED`, `RETURN_SHIPPED`, `DISPUTE_IN_MEDIATION`. | `RoomService.createOrGetRoom()` (`L69`, `L97-100`) |
| **Two-Tier Help Deflection** | Strategi UX B2C Storefront untuk menekan beban pertanyaan berulang di Fase 1: Tier 1 menyediakan FAQ & informasi produk/pesanan terstruktur sebelum Tier 2 mengarahkan pengguna ke Transaction Chat berbasis `subOrderId`. | [ADR-0001](../90-decisions/ADR-0001-transaction-only-mvp-and-7day-guarantee-window.md), [B2C Chat UI](../60-frontend-integration/b2c-storefront-chat-ui.md) |
| **Room Auto-Reopen** | Perilaku `RoomService.createOrGetRoom()` yang mengubah status room `CLOSED` kembali menjadi `ACTIVE` (mengosongkan `closedAt` dan `closedReason`) ketika `subOrder` kembali memenuhi syarat chat (misalnya masuk status sengketa atau masih dalam garansi 7 hari). | `RoomRepository.reopenRoom()`, `RoomService` (`L97-100`) |
| **System Message (`MessageType.SYSTEM`)** | Pesan otomatis dari server (`senderId: 'SYSTEM'`, `senderRole: 'SYSTEM'`) untuk mengumumkan perubahan siklus hidup room seperti penutupan karena pembatalan atau retur pesanan. | `RoomRepository.createSystemMessage()`, `ChatListener` |
| **Lazy Guarantee Expiration** | Kondisi aktual di mana jendela garansi 7 hari hanya dievaluasi secara *lazy* ketika pengguna memanggil `POST /chat/rooms` untuk room baru, bukan oleh cron penutupan otomatis di latar belakang (0 `@Cron` saat ini). | [Room Lifecycle](../20-business-flows/room-lifecycle-and-guarantee-window.md) |

---

## 2. Istilah Protokol, WebSocket & Event

| Istilah | Definisi Kanonik | Lokasi Kode / Referensi |
|---|---|---|
| **`WsAck` (`wsOk` / `wsFail`)** | Amplop balasan (*acknowledgement*) standar WebSocket monolith: `{ success: true, data }` atau `{ success: false, error: { code, message, details? } }`. **Tidak memiliki** properti `event` di *top-level* agar selaras dengan REST `ResponseInterceptor`. | `src/core/ws/ws-ack.ts` |
| **`clientMessageId`** | ID unik buatan klien (maksimal 64 karakter, `VarChar(64)`) yang dikirim pada payload `send_message` untuk rekonsiliasi *optimistic UI* dan jaminan idempotensi di sisi server melalui indeks unik `[senderId, clientMessageId]`. | `WsSendMessageDto`, `MessageService.createIdempotent()`, `schema.prisma:94,101` |
| **Optimistic UI Reconciliation** | Pola antarmuka klien yang langsung merender gelembung pesan sementara menggunakan `clientMessageId`, lalu menggantinya dengan `message.id` dan `createdAt` permanen saat menerima `WsAck` atau event `new_message`. | [Realtime Messaging](../20-business-flows/realtime-messaging-and-idempotency.md) |
| **`SocketIoAdapter` & `serverCache`** | Adapter WebSocket kustom untuk kompatibilitas NestJS + Fastify yang mengekstrak `fastifyInstance.server` dan men-cache instance `Server` Socket.IO per kunci `httpServer:${path}` agar `ChatGateway` dan `PaymentGateway` dapat berbagi port dan path. | `src/core/adapters/socket-io.adapter.ts` |
| **Shared `/` Namespace Coexistence** | Pola operasional di mana `ChatGateway` dan `PaymentGateway` sama-sama berjalan pada namespace `/` dan path `/socket.io/`. Pembedaan lalu lintas handshake dilakukan melalui keberadaan query `?orderId`. | `ChatGateway.afterInit()` (`L56-58`), `PaymentGateway.handleConnection()` |
| **Event-Driven SSE (`chat.unread.${userId}`)** | Arsitektur endpoint `GET /api/v1/chat/sse/unread` yang tidak melakukan *polling* Redis periodik, melainkan membaca saldo awal 1 kali lalu mendengarkan event in-process `EventEmitter2` (`chat.unread.${userId}`) dengan *heartbeat comment* `:ping` setiap 30 detik. | `src/modules/chat/controller/sse.controller.ts`, `ChatGateway.notifyUnreadUpdate()` |
| **Absent Participant Unread Increment** | Mekanisme penghitungan pesan belum terbaca pada `ChatGateway.incrementUnreadForAbsentParticipants()`: server memanggil `server.in(roomId).fetchSockets()` dan hanya menambah counter Redis bagi partisipan selain pengirim yang tidak sedang aktif di dalam room Socket.IO tersebut. | `ChatGateway` (`L254-267`) |
| **Online Presence TTL & Heartbeat** | Status daring pengguna yang disimpan di Redis (`online:{userId}`) dengan TTL default **30 detik** (`ONLINE_PRESENCE_TTL=30`) dan diperbarui secara berkala melalui event WebSocket `heartbeat` (direkomendasikan tiap 20 detik). | `RedisService.setOnlineStatus()`, `ChatGateway.handleHeartbeat()` |
| **Typing Indicator TTL** | Penanda mengetik sementara di Redis (`typing:{roomId}:{userId}`) ber-TTL **3 detik** yang dipicu `typing_start` dan dihapus `typing_stop`. Saat ini kunci Redis-nya bersifat *write-only* (tidak pernah dibaca ulang oleh server). | `RedisService.setTypingIndicator()`, `ChatGateway` (`L190-211`) |

---

## 3. Istilah Keamanan, Data & Arsitektur

| Istilah | Definisi Kanonik | Lokasi Kode / Referensi |
|---|---|---|
| **`ChatDomainError`** | Kelas galat domain internal modul chat dengan 5 kode terstandar (`VALIDATION_ERROR`, `ACCESS_DENIED`, `ROOM_NOT_FOUND`, `ROOM_ALREADY_CLOSED`, `INTERNAL_SERVER_ERROR`) yang ditangkap `ChatGateway` dan dikonversi menjadi `wsFail(...)`. | `src/modules/chat/domain/chat-domain.error.ts` |
| **`SocketAuthService` & `clientApp`** | Layanan autentikasi handshake WebSocket 4-lapis (`auth.token` → `query.token` → `Authorization: Bearer` → strict app-scoped cookie `lrs_b2c_at` / `lrs_b2b_at`) yang memvalidasi `typ === 'access'` dan `aud` (`larisin:storefront` vs `larisin:portal`). | `src/modules/auth/session/socket-auth.service.ts`, `client-app.ts` |
| **CSWSH (Cross-Site WebSocket Hijacking)** | Kerentanan ketika halaman web berbahaya di domain lain dapat membuka koneksi WebSocket terautentikasi menggunakan *cookie* sesi korban karena konfigurasi CORS WebSocket mengizinkan semua origin (`cors: { origin: true, credentials: true }`). | `ChatGateway` (`L26`), `PaymentGateway` (`L22`), `SocketIoAdapter` (`L94`) |
| **Cross-Tenant Inbox IDOR** | Kerentanan P0 di `RoomController.getRooms()` di mana header `x-shop-id`/`x-tenant-id` atau query `?shopId=` langsung masuk klausa `OR: [{ shopId }]` tanpa memverifikasi apakah pengguna benar-benar pemilik/staf toko tersebut. | `RoomController` (`L68`), `RoomRepository.findRoomsByUserId()` (`L57`) |
| **Dead Negative Cache (`'0'`)** | Bug logika pada `RoomService.validateRoomAccess()`: server menyimpan `'0'` selama 5 detik saat akses ditolak (`L187`), namun pembacaan awal hanya mengecek `if (cached === '1') return true` (`L153`), sehingga nilai `'0'` tidak pernah menghentikan kueri ulang. | `RoomService.validateRoomAccess()` (`L151-188`) |
| **Auto-Chunk Video Upload (>10MB)** | Perilaku `FileUploaderService.uploadFilePayload()` ketika menerima berkas `video/*` berukuran di atas 10MB via `POST /chat/rooms/:roomId/upload`: buffer di RAM dipotong per 5MB dan diunggah ke File Gateway lewat API multipart secara otomatis. | `src/core/infrastructure/file-gateway/file-uploader.service.ts` (`L255-327`) |
| **Chunked Video Session (`chat_video_session:*`)** | Sesi unggah video multipart eksplisit 4-langkah (`/upload/video/{initiate,part,complete,abort}`) yang menyimpan metadata sesi (`uploadId`, `filePath`, `roomId`, `userId`) di Redis selama **24 jam (86.400 detik)**. Saat ini memiliki 0 pemanggil frontend. | `MessageController` (`L160-392`) |
| **`CHAT_CONTRACT` (`IChatContract`)** | Antarmuka kontrak internal modul chat (`createRoom`, `sendSystemMessage`) yang diekspor `ChatModule` untuk pemanggilan lintas-modul via NestJS DI. Saat ini memiliki **0 pemanggil eksternal** di seluruh monolith. | `src/modules/chat/contract/chat.contract.ts`, `chat-contract.impl.ts` |
| **Database-per-Module Exception (`OrderPrismaService`)** | Utang teknis terkontrol di mana `RoomService` menginjeksi langsung `OrderPrismaService` (milik `OrderModule`) di 3 titik (`L50`, `L222`, `L273`) alih-alih menggunakan `ORDER_CONTRACT`. | [ADR-0006](../90-decisions/ADR-0006-order-prisma-direct-injection-tech-debt.md) |
| **Unbounded Redis Hash (`online_map`)** | Hash Redis global yang terus diisi `HSET online_map {userId} {socketId}` setiap pengguna daring, namun tidak memiliki TTL tingkat field; jika pengguna terputus tak wajar (crash/timeout jaringan), entri tetap menumpuk tanpa batas. | `RedisService.setOnlineStatus()` (`L72`) |
| **Dead Unregistered Controller (`ChatController`)** | Kelas `ChatController` (`@Controller('chats')`, tanpa guard) yang diimpor pada `chat.module.ts:6` namun sengaja tidak dimasukkan ke array `controllers[]`, sehingga tidak aktif di runtime tetapi berisiko jika suatu saat terdaftar kembali secara tidak sengaja. | `src/modules/chat/controller/chat.controller.ts`, `chat.module.ts:6` |
