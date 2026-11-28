---
title: Arsitektur Sistem Chat Module (C4, Pipeline & Batas Lintas-Modul)
module: chat-module
doc_type: explanation
status: stable
owner: "@team-chat"
last_reviewed: 2026-11-27
source_of_truth:
  - src/main.ts
  - src/app.module.ts
  - src/core/adapters/socket-io.adapter.ts
  - src/core/ws/ws-ack.ts
  - src/core/interceptors/ResponseInterceptor.ts
  - src/core/exceptions/GlobalExceptionFilter.ts
  - src/core/infrastructure/redis/redis.module.ts
  - src/core/infrastructure/file-gateway/file-gateway.module.ts
  - src/modules/auth/session/socket-auth.service.ts
  - src/modules/notification/service/redis.service.ts
  - src/modules/payment/controller/payment.gateway.ts
  - src/modules/chat/chat.module.ts
  - src/modules/chat/gateway/chat.gateway.ts
  - src/modules/chat/service/room.service.ts
  - src/modules/chat/service/chat-messaging.service.ts
  - src/modules/chat/service/message.service.ts
  - src/modules/chat/service/chat.listener.ts
  - src/prisma/chat/schema.prisma
---

# Arsitektur Sistem Chat Module

Dokumen ini menjelaskan arsitektur aktual **Chat Module** di dalam **Larisin Monolith** berdasarkan inspeksi langsung kode sumber (23 file TypeScript di `src/modules/chat/`). Arsitektur dirancang mengikuti **Modular Monolith Clean Architecture** dengan pemisahan layer *Controller/Gateway* → *Service/Use-Case* → *Repository/Prisma* serta isolasi database terdedikasi (`larisin_chats`), sambil mendokumentasikan secara jujur beberapa pengecualian kopling dan batas skalabilitas aktual.

---

## 1. Diagram C4 Container (Konteks Monolith & Infrastruktur)

Seluruh komunikasi HTTP REST, Server-Sent Events (SSE), dan WebSocket Socket.IO dilayani dari satu proses **NestJS 12 (Fastify Adapter)** pada port tunggal (`PORT=8010` di `.env.example`, *fallback* `8000` di `src/main.ts`).

```mermaid
flowchart TB
    subgraph Users ["Aplikasi Klien"]
        B2C["B2C Storefront<br/>(Next.js Web - Buyer)"]
        B2B["B2B Seller Center<br/>(Next.js Web - Vendor & Staff)"]
        MOB["Mobile Larisin<br/>(Roadmap)"]
    end

    subgraph Monolith ["Larisin Monolith (Single Node.js Process - NestJS 12 + Fastify)"]
        HTTP["Fastify HTTP Server<br/>(Prefix: /api/v1, Multipart 50MB)"]
        WS["SocketIoAdapter<br/>(Attached to Fastify http.Server<br/>Path: /socket.io/, Namespace /)"]
        BUS["EventEmitter2<br/>(In-Process Event Bus)"]

        CHAT["ChatModule<br/>(4 Active Controllers, ChatGateway, ChatListener)"]
        PAY["PaymentModule<br/>(PaymentGateway Coexistence)"]
        ORD["OrderModule<br/>(SubOrder Lifecycle + OrderPrismaService)"]
        USR["UserModule<br/>(USER_CONTRACT + AuthModule)"]
        VND["VendorModule<br/>(VENDOR_CONTRACT)"]
        NTF["NotificationModule<br/>(Global RedisModule / RedisService)"]
    end

    subgraph Storage ["Penyimpanan & Layanan Eksternal"]
        PG_CHAT[("PostgreSQL 16<br/>DB: larisin_chats<br/>(DB_POOL_MAX_CHAT=2)")]
        PG_ORD[("PostgreSQL 16<br/>DB: larisin_orders<br/>(Tech Debt Direct Query)")]
        REDIS[("Redis DB 0<br/>(8 Chat Key Patterns)")]
        FGW["External File Gateway<br/>(FILE_GATEWAY_BASE_URL)"]
    end

    B2C -->|"HTTPS REST + SSE"| HTTP
    B2B -->|"HTTPS REST"| HTTP
    B2C -->|"WSS /socket.io/"| WS
    B2B -->|"WSS /socket.io/"| WS
    MOB -.->|"Planned"| WS

    HTTP --> CHAT
    WS --> CHAT
    WS -.->|"Query ?orderId"| PAY

    ORD -->|"suborder.completed/cancelled/returned"| BUS
    BUS --> CHAT
    CHAT -->|"chat.unread.userId"| BUS

    CHAT -->|"USER_CONTRACT"| USR
    CHAT -->|"VENDOR_CONTRACT"| VND
    CHAT -->|"RedisService"| NTF
    CHAT -->|"ChatPrismaService"| PG_CHAT
    CHAT -.->|"OrderPrismaService (3 Call Sites)"| PG_ORD
    NTF --> REDIS
    CHAT -->|"FileUploaderService"| FGW
```

---

## 2. Diagram C4 Component (Internal `src/modules/chat/`)

Di dalam `ChatModule` (`src/modules/chat/chat.module.ts`), 23 file TypeScript terbagi ke dalam 6 tanggung jawab struktural. Perhatikan keberadaan `ChatController` yang diimpor di `chat.module.ts:6` tetapi **tidak terdaftar** di array `controllers[]` (*dead code*).

```mermaid
flowchart LR
    subgraph Inbound ["Inbound Adapters (HTTP, SSE, WS, Events)"]
        RC["RoomController<br/>(5 REST Routes)"]
        MC["MessageController<br/>(6 REST Routes)"]
        CMC["ChatMediaController<br/>(1 Legacy P0 Route)"]
        SSE["SseController<br/>(1 @Sse Route)"]
        GW["ChatGateway<br/>(7 Client / 6 Server Events)"]
        CL["ChatListener<br/>(3 @OnEvent Handlers)"]
        DEAD["ChatController<br/>(Dead Unregistered)"]
    end

    subgraph Core ["Application & Domain Layer"]
        RS["RoomService"]
        CMS["ChatMessagingService"]
        MS["MessageService"]
        CS["ChatService<br/>(Contract Backing)"]
        ERR["ChatDomainError"]
        CC["ChatContractImpl<br/>(CHAT_CONTRACT)"]
    end

    subgraph Outbound ["Persistence & External Ports"]
        RR["RoomRepository"]
        MR["MessageRepository"]
        CP["ChatPrismaService<br/>(@prisma/client-chat)"]
        OP["OrderPrismaService<br/>(Tech Debt)"]
        FUS["FileUploaderService<br/>(FileGatewayModule)"]
        RDS["RedisService<br/>(from NotificationModule)"]
    end

    RC --> RS
    RC --> RDS
    MC --> MS
    MC --> RS
    MC --> FUS
    MC --> RDS
    CMC --> FUS
    SSE --> RDS
    GW --> CMS
    GW --> RS
    GW --> RDS
    CL --> RS
    CL --> GW
    DEAD -.-> CS

    CC --> CS
    CMS --> RR
    CMS --> RS
    CMS --> MS
    CMS -.-> ERR
    RS --> RR
    RS --> RDS
    RS -.-> OP
    MS --> MR
    MS --> RDS
    CS --> CP
    RR --> CP
    MR --> CP
```

---

## 3. Pipeline Request: HTTP REST, SSE, dan Socket.IO

### 3.1 HTTP REST & SSE Pipeline

Setiap permintaan masuk ke `/api/v1/chat/*` atau `/api/v1/chats/:chatId/media/*` melewati rantai middleware dan interceptor global yang dikonfigurasi di `src/main.ts`:

1. **Fastify Plugins**: `@fastify/multipart` (batas global 50MB) dan `@fastify/cookie` (`COOKIE_SECRET`).
2. **Global ValidationPipe**: `new ValidationPipe({ whitelist: true, transform: true })` (hanya aktif otomatis di konteks HTTP, **tidak** otomatis diterapkan di handler `ChatGateway`).
3. **Authentication Guard**: `JwtAuthGuard` pada seluruh 4 controller aktif (`RoomController`, `MessageController`, `ChatMediaController`, `SseController`).
4. **Response Envelope (`ResponseInterceptor`)**:
   - Mem-bypass `context.getType() !== 'http'` (WebSocket) dan permintaan SSE (`@Sse()`, header `Accept: text/event-stream`, URL `/sse`, atau `headersSent`).
   - Membungkus respons REST standar menjadi `{ success: true, statusCode, message, data, error: null, meta: { timestamp, path, requestId, durationMs } }`.
   - **Pengecualian Aktual**:
     - `GET /api/v1/chat/rooms` mengembalikan objek yang sudah memiliki `success`, `statusCode`, dan `meta`, sehingga masuk jalur *early-return* `ResponseInterceptor` (`L102-116`) — properti `error`, `meta.timestamp`, `meta.path`, dan `meta.requestId` **tidak ikut disisipkan**.
     - `POST /api/v1/chat/rooms` tidak memiliki `@HttpCode(200)` dan tidak mengembalikan `meta`, sehingga `ResponseInterceptor` selalu mengisi `statusCode: 201` (default `@Post()` NestJS) bahkan ketika `isExisting === true`.
5. **Global Error Filter (`GlobalExceptionFilter`)**: Mengubah `HttpException` atau galat tak terduga menjadi amplop error standar `{ success: false, statusCode, message, data: null, error: { code, details }, meta }` dan menyertakan header `x-trace-id`.

### 3.2 Socket.IO Pipeline & Koeksistensi Namespace `/` dengan `PaymentGateway`

`ChatGateway` dan `PaymentGateway` (`src/modules/payment/controller/payment.gateway.ts`) sama-sama beroperasi pada **namespace default `/`** dan **path `/socket.io/`**. Koeksistensi keduanya ditopang oleh tiga mekanisme:

1. **`SocketIoAdapter` (`src/core/adapters/socket-io.adapter.ts`)**: Karena `FastifyAdapter.getInstance()` mengembalikan instance Fastify (bukan Node.js `http.Server`), adapter kustom mengambil `fastifyInstance.server` dan men-cache satu instance Socket.IO `Server` pada `serverCache` berkunci `httpServer:/socket.io/` agar kedua gateway berbagi server yang sama.
2. **Middleware Handshake `ChatGateway.afterInit` (`chat.gateway.ts:53-75`)**: Jika handshake membawa query `?orderId`, middleware segera memanggil `next()` tanpa autentikasi chat agar koneksi diserahkan ke `PaymentGateway`. Selain itu, handshake diautentikasi oleh `SocketAuthService.authenticate()` sebelum event `connect` terpicu di klien.
3. **Isolasi `PaymentGateway.handleConnection`**: Memeriksa keberadaan `socket.handshake.query?.orderId`; jika kosong, handler langsung `return` tanpa memutus koneksi chat.

> [!WARNING] Implementation Note: Celah CSWSH pada Koeksistensi CORS
> Baik `ChatGateway` (`L26`) maupun `PaymentGateway` (`L22`) mendeklarasikan `cors: { origin: true, credentials: true }`. Di `SocketIoAdapter` (`L94` dan `L105-107`), nilai `origin: true` menimpa *allowlist* `allowedOrigins` bahkan pada `NODE_ENV=production`, membuka risiko **P0 Cross-Site WebSocket Hijacking (CSWSH)**. Lihat detail mitigasi di [20-business-flows/websocket-auth-and-namespace-coexistence.md](../20-business-flows/websocket-auth-and-namespace-coexistence.md) dan [50-guides/protecting-chat-endpoints-and-ws.md](../50-guides/protecting-chat-endpoints-and-ws.md).

---

## 4. Pengecualian Utang Teknis & Kopling Infrastruktur

### 4.1 Satu-Satunya Pengecualian *Database-per-Module*: `OrderPrismaService`

Sesuai standar arsitektur Larisin Monolith, modul dilarang mengakses database Prisma milik modul lain secara langsung. Saat ini, `ChatModule` memiliki **satu-satunya pengecualian utang teknis aktif** dengan mengimpor `OrderModule` dan menyuntikkan `OrderPrismaService` secara langsung ke `RoomService` (`src/modules/chat/service/room.service.ts`) pada **3 titik pemanggilan**:

| Call Site | Method di `RoomService` | Query Prisma ke `larisin_orders` | Dampak Arsitektur & Performa |
|---|---|---|---|
| `L50-53` | `createOrGetRoom()` | `orderPrisma.subOrder.findUnique({ where: { id: dto.orderId }, select: { id, userId, status, shopId, updatedAt } })` | Pelanggaran batas modul (*tight coupling* ke tabel `sub_orders`). |
| `L222-225` | `enrichRoomDetail()` | `orderPrisma.subOrder.findUnique({ where: { id: room.orderId }, include: { items: true } })` | Pelanggaran batas modul saat menampilkan detail satu room. |
| `L273-276` | `findRoomsByUserId()` | `orderPrisma.subOrder.findUnique({ where: { id: room.orderId }, include: { items: true } })` di dalam `Promise.all(result.rooms.map(...))` | **Masalah N+1 Query**: 1 halaman berisi 20–50 room memicu hingga 50 query paralel ke `larisin_orders` yang hanya memiliki pool `DB_POOL_MAX_ORDER=3`! |

Keputusan pencatatan utang teknis dan rencana pemindahannya ke `ORDER_CONTRACT` (dengan *batch query*) dijelaskan pada [ADR-0006](../90-decisions/ADR-0006-order-prisma-direct-injection-tech-debt.md) dan [50-guides/refactoring-order-prisma-and-scaling-ws.md](../50-guides/refactoring-order-prisma-and-scaling-ws.md).

### 4.2 Kopling `RedisService` di `NotificationModule`

Meskipun disediakan secara global oleh `RedisModule` (`src/core/infrastructure/redis/redis.module.ts`), kelas implementasinya secara fisik terletak di `src/modules/notification/service/redis.service.ts` dan menyimpan **5 method domain khusus Chat** (`setOnlineStatus`/`removeOnlineStatus`/`isUserOnline`/`refreshOnlineStatus`, `incrementUnreadCount`/`resetUnreadCount`/`getRoomUnreadCount`/`getTotalUnreadCount`, serta `setTypingIndicator`/`removeTypingIndicator`). Chat Module juga menggunakan method generik (`get`, `set`, `del`, `hset`, `hgetall`) untuk 3 pola key lainnya (`room_access:*`, `user_cache:*`, `chat_video_session:*`).

---

## 5. Batas Mode Kegagalan (Failure-Mode Boundaries)

| Skenario Kegagalan | Perilaku Aktual di Kode | Dampak ke Pengguna | Mitigasi Saat Ini / Rekomendasi |
|---|---|---|---|
| **Multi-Instance Horizontal Scaling (>1 Pod)** | `SocketIoAdapter` tidak memakai Redis Adapter Socket.IO; `SseController` memakai `EventEmitter2` in-process. | Pesan `new_message`, `user_typing`, `room_closed`, dan SSE `unread_update` gagal terkirim ke klien yang terhubung di instance berbeda. | Wajib jalankan **1 instance** untuk realtime chat hingga Redis Adapter + Redis Pub/Sub SSE diimplementasikan ([Panduan Scaling](../50-guides/refactoring-order-prisma-and-scaling-ws.md)). |
| **Redis Down / Timeout** | `validateRoomAccess`, `handleConnection`, `incrementUnreadForAbsentParticipants`, `getSenderInfo`, dan sesi video *chunked* memanggil `RedisService` tanpa *circuit breaker*. | Handshake/join room, pengiriman pesan (tahap akses & unread), dan unggah video *chunked* akan melempar galat 500 / `INTERNAL_SERVER_ERROR`. | Pantau ketersediaan Redis; tambahkan *graceful fallback* ke DB untuk `validateRoomAccess` & `getSenderInfo`. |
| **File Gateway Outage / Timeout** | `FileUploaderService` meneruskan error HTTP dari `FileGatewayAdapter` tanpa antrean ulang. | Unggah media gagal (HTTP 5xx); pengiriman pesan teks murni via WebSocket tetap berjalan normal. | Klien menampilkan status gagal unggah dan tombol coba ulang; pisahkan token `CHAT_FILE_GATEWAY_TOKEN` agar tidak jatuh ke fallback modul lain. |
| **PostgreSQL `larisin_chats` Pool Exhaustion** | Pool default sangat ketat (`DB_POOL_MAX_CHAT=2`). | Latensi antre kueri meningkat saat lonjakan pesan/inbox. | Optimalkan N+1 query, tambahkan indeks `lastMessageAt`, dan naikkan `DB_POOL_MAX_CHAT` sesuai beban produksi. |

---

## 6. Matriks Komunikasi Lintas-Modul (Seluruh 8 Modul Saudara)

| Modul Saudara | Arah & Mekanisme Integrasi | Detail Interaksi Aktual | Referensi Dokumentasi Modul |
|---|---|---|---|
| **User & Auth Module** | **Chat → User** (Sync DI `USER_CONTRACT` & `SocketAuthService` & `JwtAuthGuard`) | `getUserById(userId)`, `validateUserPermissions(userId, ['chat:read', 'order:read'], shopId)`, validasi JWT HTTP dan handshake WS (`b2c-storefront` vs `b2b-portal`). | [User Module](../../user-module/README.md) |
| **Vendor Module** | **Chat → Vendor** (Sync DI `VENDOR_CONTRACT`) | `getShopById(shopId)` untuk resolusi `actualVendorId` pemilik toko, nama toko, dan logo pada detail room, inbox, dan `senderInfo`. | [Vendor Module](../../vendor-module/README.md) |
| **Order Module** | **Order → Chat** (Async `EventEmitter2`) & **Chat → Order** (Tech Debt `OrderPrismaService`) | Menerima `suborder.completed` (NO-OP), `suborder.cancelled`, `suborder.returned`; query langsung `subOrder` di `RoomService` (`L50`, `L222`, `L273`). | [Order Module](../../order-module/README.md) |
| **Payment Module** | **Coexistence** (Shared Namespace `/` via `SocketIoAdapter`) | Berbagi path `/socket.io/` dan `serverCache`; koneksi `?orderId` dilewatkan `ChatGateway.afterInit` ke `PaymentGateway`. | [Payment Module](../../payment-module/README.md) |
| **Notification Module** | **Chat → Notification Infra** (Shared `RedisService` via Global `RedisModule`) | Menggunakan 5 method domain chat & 3 key generik di `src/modules/notification/service/redis.service.ts`; belum ada event `chat.message_received` ke push/email notifikasi. | [Notification Module](../../notification-module/README.md) |
| **Product Catalog Module** | **Tidak Terhubung (Fase 1)** | `Room.productId` dan `RoomType.PRODUCT_INQUIRY` telah disiapkan di skema, tetapi ditolak `501 FEATURE_NOT_AVAILABLE` hingga Fase 2 (Q1 2027). | [Product Catalog Module](../../product-catalog-module/README.md) |
| **Review Module** | **Tidak Terhubung** | Terisolasi sepenuhnya; tidak ada interaksi kontrak maupun event antara Chat dan Review. | [Review Module](../../review-module/README.md) |
| **Blog Module** | **Tidak Terhubung** | Terisolasi sepenuhnya; tidak ada interaksi kontrak maupun event antara Chat dan Blog. | [Blog Module](../../blog-module/README.md) |
