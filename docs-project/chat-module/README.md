---
title: Chat Module & Real-Time Transaction Messaging Engine
module: chat-module
doc_type: module-index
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
  - src/modules/auth/session/socket-auth.service.ts
  - src/modules/notification/service/redis.service.ts
  - src/modules/chat/chat.module.ts
  - src/modules/chat/controller/room.controller.ts
  - src/modules/chat/controller/message.controller.ts
  - src/modules/chat/controller/chat-media.controller.ts
  - src/modules/chat/controller/sse.controller.ts
  - src/modules/chat/gateway/chat.gateway.ts
  - src/modules/chat/service/room.service.ts
  - src/modules/chat/service/chat-messaging.service.ts
  - src/modules/chat/service/message.service.ts
  - src/modules/chat/service/chat.listener.ts
  - src/prisma/chat/schema.prisma
---

# Chat Module & Real-Time Transaction Messaging Engine

> **Versi Dokumen**: 2026.1-LTS | **Standar Industri**: E-Commerce Enterprise 2026 (Modular Monolith)
> **Subsystem**: `src/modules/chat/` (23 file TypeScript)
> **Base Rute**: `/api/v1/chat/*`, `/api/v1/chats/:chatId/media/attachment`, dan WebSocket `/socket.io/` (Namespace `/`)
> **Port Server**: `PORT=8010` (`.env.example`, fallback `8000` di `src/main.ts`)
> **Database**: PostgreSQL Dedicated DB `larisin_chats` (`CHAT_DATABASE_URL`, Prisma Schema `src/prisma/chat/schema.prisma`, `DB_POOL_MAX_CHAT=2`)

---

## 1. Ringkasan Eksekutif

**Chat Module** adalah mesin komunikasi transaksi *real-time* antara pembeli (*buyer*) dan toko penjual (*vendor owner* beserta staf toko berizin) di dalam **Larisin Monolith**. Modul ini menggabungkan **REST API** (manajemen room, riwayat pesan berbasis *cursor*, unggah media ke File Gateway, dan ringkasan *unread*), **Socket.IO WebSocket** (pengiriman pesan idempoten berbasis `clientMessageId`, *typing indicator*, *presence*, dan sinkronisasi *unread*), **Server-Sent Events (SSE)** berbasis `EventEmitter2` untuk pembaruan *badge* pesan belum terbaca, serta **Event Listener** untuk sinkronisasi siklus hidup room terhadap status pesanan (*sub-order*).

Pada rilis Fase 1 saat ini, modul menerapkan kebijakan **Transaction-Only Chat MVP**: hanya percakapan yang terikat ke `subOrderId` (`RoomType.TRANSACTION`) yang diizinkan, dengan jendela garansi purnajual **7 hari** setelah pesanan berstatus `COMPLETED` serta dukungan pembukaan kembali otomatis (*auto-reopen*) saat masuk sengketa/retur. Permintaan ruang tanya-jawab pra-pembelian (`RoomType.PRODUCT_INQUIRY`) sengaja ditahan oleh gerbang `501 Not Implemented` (`FEATURE_NOT_AVAILABLE`) guna mengarahkan pertanyaan umum ke sistem *Two-Tier Help Deflection*.

> [!WARNING] Implementation Note: Kondisi Aktual Produksi (Code-Verified 2026)
> Dokumentasi ini **100% terverifikasi terhadap kode sumber aktual** di `larisin-monolith`. Hasil audit mengungkap **24 temuan keamanan & utang teknis (4 P0, 9 P1, 9 P2, 2 P3)** yang didokumentasikan secara transparan pada dokumen terkait, meliputi:
>
> - **4 Temuan P0 Kritis**: (1) *Cross-Tenant Inbox IDOR* di `GET /api/v1/chat/rooms` melalui `x-shop-id`/`?shopId=` tanpa verifikasi akses toko; (2) *Unrestricted Media Upload IDOR* di rute warisan `POST /api/v1/chats/:chatId/media/attachment` (`ChatMediaController`); (3) *Cross-Site WebSocket Hijacking (CSWSH)* akibat `cors: { origin: true, credentials: true }` pada `ChatGateway` & `PaymentGateway` yang menimpa *allowlist* `SocketIoAdapter`; (4) *Stored XSS via Unvalidated Media URL* & *`MessageType.SYSTEM` Spoofing* di `send_message` (merender `<a href={message.content}>` di B2C & B2B tanpa validasi skema/origin). *(Lihat katalog lengkap 24 temuan P0–P3 di [`40-security/security-controls.md`](./40-security/security-controls.md).)*
> - **Batasan Arsitektur Aktual**: Single-instance only (belum memakai Redis Adapter Socket.IO maupun Redis Pub/Sub untuk SSE lintas pod), ketergantungan injeksi langsung `OrderPrismaService` di 3 titik `RoomService` (`L50`, `L222`, `L273` N+1) sebagai satu-satunya pengecualian *Database-per-Module*, izin `chat:reply` belum pernah diperiksa di runtime, belum ada cron penutupan otomatis pasca 7 hari, serta **0 file unit/integration test (`.spec.ts`)** dan **0 script seeder**.

---

## 2. Cakupan Sub-Domain (Bounded Context)

Modul ini berjalan sebagai satu NestJS module (`ChatModule`) yang berinteraksi dengan 3 modul inti melalui kontrak/DI/event serta infrastruktur bersama (`SocketIoAdapter`, `RedisService`, `FileGatewayModule`).

```mermaid
flowchart TD
    subgraph Clients ["Client Applications"]
        B2C["B2C Storefront<br/>(Next.js Web)"]
        B2B["B2B Seller Center<br/>(Next.js Portal)"]
        MOB["Mobile App<br/>(Roadmap)"]
    end

    subgraph CoreInfra ["Shared Monolith Infrastructure"]
        ADAPTER["SocketIoAdapter<br/>(Fastify http.Server + serverCache)"]
        SAUTH["SocketAuthService<br/>(4-Tier JWT + clientApp Aud)"]
        FGW["FileGatewayModule<br/>(CHAT_FILE_GATEWAY_TOKEN)"]
    end

    subgraph ChatCtx ["Chat Module (Bounded Context)"]
        RCTRL["RoomController<br/>(5 REST Routes)"]
        MCTRL["MessageController<br/>(6 REST Routes: History + Upload)"]
        LCTRL["ChatMediaController<br/>(1 Legacy P0 Route)"]
        SCTRL["SseController<br/>(1 @Sse Route)"]
        GW["ChatGateway<br/>(Namespace / : 7 Client, 6 Server Events)"]
        SVC["RoomService + ChatMessagingService<br/>+ MessageService + ChatService"]
        LST["ChatListener<br/>(3 @OnEvent Order Handlers)"]
    end

    subgraph Siblings ["Sibling Monolith Modules"]
        USER["UserModule<br/>(USER_CONTRACT)"]
        VENDOR["VendorModule<br/>(VENDOR_CONTRACT)"]
        ORDER["OrderModule<br/>(EventEmitter2 + Tech Debt OrderPrismaService)"]
        NOTIF["NotificationModule<br/>(Shared RedisService)"]
        PAY["PaymentModule<br/>(PaymentGateway Coexistence via ?orderId)"]
    end

    B2C -->|"HTTPS /api/v1/chat/* & SSE"| RCTRL
    B2C -->|"HTTPS Upload & History"| MCTRL
    B2B -->|"HTTPS /api/v1/chat/*"| RCTRL
    B2C -->|"WSS /socket.io/"| ADAPTER
    B2B -->|"WSS /socket.io/"| ADAPTER
    MOB -.->|"Planned"| ADAPTER

    ADAPTER -->|"Handshake Auth"| SAUTH
    ADAPTER -->|"Shared Namespace /"| GW
    ADAPTER -.->|"?orderId Bypass"| PAY

    RCTRL --> SVC
    MCTRL --> SVC
    MCTRL --> FGW
    LCTRL --> FGW
    GW --> SVC
    GW -->|"chat.unread.userId"| SCTRL
    ORDER -->|"suborder.completed / cancelled / returned"| LST
    LST --> SVC
    LST --> GW

    SVC -->|"getUserById / validateUserPermissions"| USER
    SVC -->|"getShopById"| VENDOR
    SVC -.->|"Tech Debt: 3 Direct Queries"| ORDER
    SVC -->|"8 Redis Key Patterns"| NOTIF
    SVC -->|"Prisma 7 (@prisma/adapter-pg)"| PG[("PostgreSQL 16<br/>DB: larisin_chats")]
    NOTIF --> REDIS[("Redis DB 0")]
```

| Komponen | Path Kode Sumber | Tanggung Jawab Utama |
|---|---|---|
| **Room REST API** | `src/modules/chat/controller/room.controller.ts` & `service/room.service.ts` | Pembuatan/pembukaan ulang room transaksi (`POST /chat/rooms`), daftar inbox (`GET /chat/rooms`), detail room (`GET /chat/rooms/:roomId`), penutupan manual (`PATCH /chat/rooms/:roomId/close`), dan ringkasan unread (`GET /chat/unread-summary`). |
| **Message & Media API** | `src/modules/chat/controller/message.controller.ts` & `service/message.service.ts` | Riwayat pesan berbasis *cursor* (`GET /messages`), unggah media resmi (`POST /upload`) dengan auto-chunk >10MB, dan 4 endpoint sesi video *multipart* (`/upload/video/{initiate,part,complete,abort}`). |
| **Legacy Media API** | `src/modules/chat/controller/chat-media.controller.ts` | Endpoint warisan `POST /chats/:chatId/media/attachment` (P0: tanpa `validateRoomAccess`, tanpa filter MIME/ukuran). |
| **Unread SSE Stream** | `src/modules/chat/controller/sse.controller.ts` | Push *event-driven* `GET /api/v1/chat/sse/unread` yang berlangganan `chat.unread.${userId}` via `EventEmitter2` dengan *keepalive* 30 detik. |
| **Realtime WS Gateway** | `src/modules/chat/gateway/chat.gateway.ts` & `service/chat-messaging.service.ts` | Gateway Socket.IO pada namespace `/` (`/socket.io/`): 7 event masuk, 6 event keluar, *envelope* `WsAck`, idempotensi `[senderId, clientMessageId]`, *presence*, dan *typing*. |
| **Order Lifecycle Listener** | `src/modules/chat/service/chat.listener.ts` | Mendengarkan `suborder.completed` (NO-OP untuk jendela garansi 7 hari), `suborder.cancelled`, dan `suborder.returned` (menutup room + pesan sistem + broadcast `room_closed`). |
| **Internal Contract & Legacy** | `src/modules/chat/contract/` & `service/chat.service.ts` | Mengekspor `CHAT_CONTRACT` (`createRoom`, `sendSystemMessage`, saat ini 0 pemanggil eksternal) dan `ChatMessagingService`; mencakup `ChatController` yang tidak terdaftar (*dead code*). |

---

## 3. Spesifikasi Teknis Aktual (Code-Verified)

```yaml
Subsystem: Chat Module & Real-Time Transaction Messaging Engine
Source Files: 23 file TypeScript di src/modules/chat/
Framework: NestJS 12 (Fastify Adapter) + TypeScript 6 + Socket.IO 4.8.3
Package Manager: pnpm
Test Runner: Node.js Native Test Runner (npx tsx --test) — 0 file *.spec.ts di modul chat
Port HTTP & WS: PORT=8010 (.env.example) | Fallback 8000 (src/main.ts)
Global HTTP Prefix: /api/v1
WebSocket Endpoint: Namespace '/' | Path '/socket.io/' | Transports: ['polling', 'websocket']
WebSocket Adapter: SocketIoAdapter (Fastify http.Server + serverCache, berbagi dengan PaymentGateway)
WebSocket Scaling: Single-Instance Only (tidak ada Redis Adapter Socket.IO)
Active Controllers & Routes (4 Controller / 13 Route):
  - RoomController (/api/v1/chat): 5 routes (JwtAuthGuard)
  - MessageController (/api/v1/chat/rooms/:roomId): 6 routes (JwtAuthGuard; 4 rute video chunked 0 caller FE)
  - ChatMediaController (/api/v1/chats/:chatId/media): 1 legacy P0 route (JwtAuthGuard, tanpa room authz)
  - SseController (/api/v1/chat/sse): 1 @Sse route (JwtAuthGuard, bypassed oleh ResponseInterceptor)
Dead Unregistered Controller: ChatController (diimpor di chat.module.ts:6, tidak masuk array controllers[])
WebSocket Events:
  - Client -> Server (7 @SubscribeMessage): join_room, leave_room, send_message, typing_start, typing_stop, mark_as_read, heartbeat
  - Server -> Client (6 emit): unread_update, presence_update, new_message, user_typing, user_stopped_typing, room_closed
  - ACK Envelope: WsAck (wsOk / wsFail tanpa top-level event key)
Database: PostgreSQL 16 (Dedicated DB: larisin_chats)
Database Env & Pool: CHAT_DATABASE_URL (DB_POOL_MAX_CHAT=2, defaultMin=1)
ORM: Prisma Client v7 (@prisma/adapter-pg, output: @prisma/client-chat)
Prisma Models (3): Room, RoomParticipant, Message
Prisma Enums (4): RoomType, RoomStatus, MessageType, ParticipantRole
Seed Scripts: 0 (tidak ada seeder chat di scripts/seed/)
Redis Key Patterns (8):
  - 5 Domain Methods (di NotificationModule RedisService): online:{userId}, online_map, unread_rooms:{userId}, unread:{userId}:{roomId}, typing:{roomId}:{userId}
  - 3 Generic Keys: room_access:{roomId}:{userId}, user_cache:{userId}:{shopId|'none'}, chat_video_session:{sessionId}
Event Listeners (3 @OnEvent): suborder.completed (NO-OP), suborder.cancelled, suborder.returned
Emitted Internal Events (1): chat.unread.${userId} (dikonsumsi SseController)
Scheduled Cron Jobs: 0 (belum ada auto-close 7 hari)
Module Exports: CHAT_CONTRACT (0 caller eksternal), ChatMessagingService
Cross-Module Dependencies:
  - USER_CONTRACT (getUserById, validateUserPermissions)
  - VENDOR_CONTRACT (getShopById)
  - OrderPrismaService (Tech Debt: 3 direct query di RoomService L50, L222, L273 N+1)
  - RedisService (dari global RedisModule / src/modules/notification/service/redis.service.ts)
  - SocketAuthService (dari AuthModule)
  - FileGatewayModule.register('CHAT_FILE_GATEWAY_TOKEN')
RBAC Permissions (seed-user.ts): chat:read, chat:reply (TENANT: Vendor Owner, Admin Toko, Layanan Pelanggan; runtime hanya cek ['chat:read', 'order:read'], chat:reply tidak pernah dicek)
Audit Findings Backlog: 24 temuan (4 P0, 9 P1, 9 P2, 2 P3)
```

---

## 4. Quickstart 5 Menit (Developer Onboarding)

Jalankan perintah berikut dari direktori `larisin-monolith/`:

```bash
# 1. Pastikan variabel CHAT_DATABASE_URL, REDIS_HOST/PORT, JWT_SECRET, dan FILE_GATEWAY_* terisi di .env
cp .env.example .env

# 2. Generate seluruh Prisma Client (termasuk @prisma/client-chat) dan sinkronkan skema DB larisin_chats
pnpm run prisma:generate
npx prisma db push --schema=src/prisma/chat/schema.prisma

# 3. Jalankan Larisin Monolith dalam mode development (default PORT=8010)
pnpm run start:dev
```

Verifikasi cepat endpoint dan koneksi Socket.IO lokal:

```bash
# Cek ringkasan unread (ganti <JWT_ACCESS_TOKEN> dengan token login B2C/B2B)
curl -H "Authorization: Bearer <JWT_ACCESS_TOKEN>" \
  http://localhost:8010/api/v1/chat/unread-summary

# Cek daftar room chat
curl -H "Authorization: Bearer <JWT_ACCESS_TOKEN>" \
  "http://localhost:8010/api/v1/chat/rooms?page=1&limit=20"
```

Lihat panduan instalasi, konfigurasi `.env`, dan pengujian WebSocket lengkap di [Panduan Setup Lokal & Konfigurasi](./50-guides/local-setup-and-configuration.md).

---

## 5. Panduan Baca Berdasarkan Peran (Role-Based Reading Map)

| Peran Tim | Jalur Baca Disarankan |
|---|---|
| **Backend Engineer Baru** | [Arsitektur](./00-overview/architecture.md) → [ERD & Data Dictionary](./10-data-model/erd-and-data-dictionary.md) → [Redis & Presence](./10-data-model/redis-keys-and-presence.md) → [Setup Lokal](./50-guides/local-setup-and-configuration.md) → [Common Pitfalls](./50-guides/common-pitfalls.md) |
| **Frontend Engineer (B2C / B2B)** | [WebSocket Gateway API](./30-api-reference/websocket-gateway.md) → [Rooms & Messages REST](./30-api-reference/rooms-and-messages-rest.md) → [Media Upload & SSE](./30-api-reference/media-upload-and-sse.md) → [B2C Chat UI](./60-frontend-integration/b2c-storefront-chat-ui.md) / [B2B Vendor Chat UI](./60-frontend-integration/b2b-vendor-chat-ui.md) |
| **Mobile Engineer** | [WebSocket Auth & Coexistence](./20-business-flows/websocket-auth-and-namespace-coexistence.md) → [Realtime Messaging & Idempotency](./20-business-flows/realtime-messaging-and-idempotency.md) → [Mobile Chat Roadmap](./60-frontend-integration/mobile-chat-and-realtime-roadmap.md) |
| **Security & QA Engineer** | [Security Controls](./40-security/security-controls.md) → [Permission Catalog](./40-security/permission-catalog.md) → [Room Access Control](./20-business-flows/room-access-control-and-cross-module-boundaries.md) → [Hardening Guide](./50-guides/protecting-chat-endpoints-and-ws.md) → [Testing Guide](./50-guides/testing.md) |
| **Tech Lead / Architect** | [ADR Index](./90-decisions/README.md) → [Refactoring OrderPrisma & Scaling WS](./50-guides/refactoring-order-prisma-and-scaling-ws.md) → [Audit Keamanan & Lintas-Modul](./99-history/2026-chat-security-and-cross-module-audit.md) |

---

## 6. Indeks Lengkap Modul (40 Dokumen Kanonik)

### A. Root & Tata Kelola Dokumentasi (3 File)

| Dokumen | Deskripsi |
|---|---|
| [README.md](./README.md) | Halaman indeks utama, ringkasan eksekutif, bounded context, spesifikasi teknis, dan peta navigasi 40 file. |
| [CHANGELOG.md](./CHANGELOG.md) | Riwayat rilis dokumentasi `2026.1-LTS`, konsolidasi 42 file lama, dan rangkuman 24 temuan audit. |
| [MIGRATION-MAP.md](./MIGRATION-MAP.md) | Peta audit hidup seluruh 42 file dokumentasi lama di `docs/` menuju 40 dokumen kanonik baru. |

### B. Ringkasan Arsitektur & Glosarium — `00-overview/` (2 File)

| Dokumen | Deskripsi |
|---|---|
| [00-overview/architecture.md](./00-overview/architecture.md) | Diagram C4 Container & Component, pipeline HTTP/WS/SSE, koeksistensi `PaymentGateway`, utang teknis `OrderPrismaService`, dan matriks lintas-modul. |
| [00-overview/glossary.md](./00-overview/glossary.md) | Kamus istilah domain dan rekayasa Chat Module (28+ entri kanonik). |

### C. Model Data & Cache — `10-data-model/` (2 File)

| Dokumen | Deskripsi |
|---|---|
| [10-data-model/erd-and-data-dictionary.md](./10-data-model/erd-and-data-dictionary.md) | ERD 3 model & 4 enum Prisma, anomali indeks `lastMessageAt` & `NULL != NULL`, konfigurasi pool DB, serta klasifikasi PII UU PDP. |
| [10-data-model/redis-keys-and-presence.md](./10-data-model/redis-keys-and-presence.md) | Spesifikasi 8 pola key Redis (5 domain methods + 3 generic keys), kebocoran `online_map`, dead cache `'0'`, dan batas skala horizontal. |

### D. Alur Bisnis Inti — `20-business-flows/` (6 File)

| Dokumen | Deskripsi |
|---|---|
| [20-business-flows/room-lifecycle-and-guarantee-window.md](./20-business-flows/room-lifecycle-and-guarantee-window.md) | Siklus hidup room transaksi, gerbang `501 PRODUCT_INQUIRY`, jendela garansi 7 hari, *auto-reopen* sengketa, dan `ChatListener`. |
| [20-business-flows/realtime-messaging-and-idempotency.md](./20-business-flows/realtime-messaging-and-idempotency.md) | Pengiriman pesan `send_message`, idempotensi `[senderId, clientMessageId]`, *broadcast* `new_message`, paginasi *cursor*, dan temuan spoofing/XSS. |
| [20-business-flows/presence-typing-and-unread-sync.md](./20-business-flows/presence-typing-and-unread-sync.md) | Status online 30s + *heartbeat* 20s, bug `handleDisconnect` & multi-tab, *typing indicator* 3s, dan sinkronisasi *unread* ganda (WS + SSE). |
| [20-business-flows/media-attachments-and-chunked-video.md](./20-business-flows/media-attachments-and-chunked-video.md) | Unggah media resmi (`POST /upload`), auto-chunk >10MB, 4 rute video *multipart*, rute warisan P0 `ChatMediaController`, dan risiko token File Gateway. |
| [20-business-flows/websocket-auth-and-namespace-coexistence.md](./20-business-flows/websocket-auth-and-namespace-coexistence.md) | `SocketIoAdapter`, koeksistensi `PaymentGateway` via `?orderId`, ekstraksi token 4-lapis `SocketAuthService`, CSWSH CORS wildcard, dan `WsJwtGuard`. |
| [20-business-flows/room-access-control-and-cross-module-boundaries.md](./20-business-flows/room-access-control-and-cross-module-boundaries.md) | Matriks `validateRoomAccess`, P0 Cross-Tenant Inbox IDOR, akses permanen staf tercabut, `chat:reply` tak tercek, dan batas lintas-modul. |

### E. Referensi API & Kontrak — `30-api-reference/` (5 File)

| Dokumen | Deskripsi |
|---|---|
| [30-api-reference/README.md](./30-api-reference/README.md) | Indeks API, amplop standar `ResponseInterceptor`/`GlobalExceptionFilter`/`WsAck`, dan katalog kode error. |
| [30-api-reference/rooms-and-messages-rest.md](./30-api-reference/rooms-and-messages-rest.md) | Spesifikasi 5 endpoint `RoomController`, `GET /messages`, anomali status code `POST /rooms`, dan *early-return* `GET /rooms`. |
| [30-api-reference/media-upload-and-sse.md](./30-api-reference/media-upload-and-sse.md) | Spesifikasi `POST /upload`, 4 endpoint `/upload/video/*`, rute P0 `ChatMediaController`, dan stream `GET /chat/sse/unread`. |
| [30-api-reference/websocket-gateway.md](./30-api-reference/websocket-gateway.md) | Protokol Socket.IO lengkap: *handshake*, 7 event masuk dengan payload & `WsAck`, serta 6 event keluar. |
| [30-api-reference/internal-contract-and-events.md](./30-api-reference/internal-contract-and-events.md) | Spesifikasi `CHAT_CONTRACT`, `ChatMessagingService`, 3 `@OnEvent` masuk, dan event keluar `chat.unread.${userId}`. |

### F. Keamanan, Privasi & Operasional — `40-security/` (3 File)

| Dokumen | Deskripsi |
|---|---|
| [40-security/permission-catalog.md](./40-security/permission-catalog.md) | Katalog izin `chat:read` & `chat:reply`, pemetaan peran tenant, dan kesenjangan penegakan di runtime. |
| [40-security/security-controls.md](./40-security/security-controls.md) | Inventaris 24 temuan audit (4 P0, 9 P1, 9 P2, 2 P3) beserta kontrol mitigasi dan prioritas perbaikan. |
| [40-security/data-privacy-and-operations.md](./40-security/data-privacy-and-operations.md) | Kepatuhan UU PDP untuk pesan plaintext, retensi data, observabilitas pool DB, dan *runbook* operasional. |

### G. Panduan Praktis Engineer — `50-guides/` (5 File)

| Dokumen | Deskripsi |
|---|---|
| [50-guides/local-setup-and-configuration.md](./50-guides/local-setup-and-configuration.md) | Panduan *setup* lokal PostgreSQL, Redis, File Gateway, variabel `.env`, dan uji koneksi cepat. |
| [50-guides/protecting-chat-endpoints-and-ws.md](./50-guides/protecting-chat-endpoints-and-ws.md) | Blueprint *hardening* konkret untuk menutup seluruh celah P0 dan P1 di HTTP dan WebSocket. |
| [50-guides/refactoring-order-prisma-and-scaling-ws.md](./50-guides/refactoring-order-prisma-and-scaling-ws.md) | Rencana migrasi `OrderPrismaService` ke `ORDER_CONTRACT` dan panduan *scaling* multi-instance (Redis Adapter & Pub/Sub). |
| [50-guides/testing.md](./50-guides/testing.md) | Strategi dan contoh uji unit/integrasi berbasis Node.js native test runner (`node:test`) untuk menutup gap 0 `.spec.ts`. |
| [50-guides/common-pitfalls.md](./50-guides/common-pitfalls.md) | Daftar kesalahan paling sering terjadi saat mengembangkan atau mengintegrasikan Chat Module. |

### H. Integrasi Frontend & Mobile — `60-frontend-integration/` (3 File)

| Dokumen | Deskripsi |
|---|---|
| [60-frontend-integration/b2c-storefront-chat-ui.md](./60-frontend-integration/b2c-storefront-chat-ui.md) | Integrasi chat pembeli di B2C Storefront (*optimistic UI*, *Two-Tier Help Deflection*, SSE & WS *unread sync*). |
| [60-frontend-integration/b2b-vendor-chat-ui.md](./60-frontend-integration/b2b-vendor-chat-ui.md) | Integrasi Seller Center B2B, *header* `x-shop-id`, batasan `EventSource` HttpOnly cookie, dan manajemen multi-staf. |
| [60-frontend-integration/mobile-chat-and-realtime-roadmap.md](./60-frontend-integration/mobile-chat-and-realtime-roadmap.md) | Status kesiapan dan panduan integrasi Socket.IO + REST untuk aplikasi Mobile Larisin. |

### I. Keputusan Arsitektur (ADR) — `90-decisions/` (7 File)

| Dokumen | Deskripsi |
|---|---|
| [90-decisions/README.md](./90-decisions/README.md) | Indeks seluruh *Architecture Decision Records* (ADR-0001 hingga ADR-0006) beserta status dan pemicu peninjauan ulang. |
| [90-decisions/ADR-0001-transaction-only-mvp-and-7day-guarantee-window.md](./90-decisions/ADR-0001-transaction-only-mvp-and-7day-guarantee-window.md) | Keputusan pembatasan Fase 1 ke `TRANSACTION` saja (`501 PRODUCT_INQUIRY`) dan jendela garansi 7 hari. |
| [90-decisions/ADR-0002-shared-socketio-namespace-and-fastify-adapter.md](./90-decisions/ADR-0002-shared-socketio-namespace-and-fastify-adapter.md) | Keputusan penggunaan `SocketIoAdapter` Fastify dan berbagi namespace `/` bersama `PaymentGateway`. |
| [90-decisions/ADR-0003-ws-ack-envelope-and-client-message-id-idempotency.md](./90-decisions/ADR-0003-ws-ack-envelope-and-client-message-id-idempotency.md) | Keputusan format `WsAck` tanpa kunci `event` dan idempotensi pesan berbasis `[senderId, clientMessageId]`. |
| [90-decisions/ADR-0004-event-driven-sse-unread-and-redis-presence.md](./90-decisions/ADR-0004-event-driven-sse-unread-and-redis-presence.md) | Keputusan SSE *event-driven* (`EventEmitter2`) dan penyimpanan *presence*/*unread* di `RedisService` bersama. |
| [90-decisions/ADR-0005-file-gateway-attachments-and-chunked-video-sessions.md](./90-decisions/ADR-0005-file-gateway-attachments-and-chunked-video-sessions.md) | Keputusan integrasi File Gateway (auto-chunk >10MB) dan sesi video *multipart* berbasis Redis 24 jam. |
| [90-decisions/ADR-0006-order-prisma-direct-injection-tech-debt.md](./90-decisions/ADR-0006-order-prisma-direct-injection-tech-debt.md) | Pencatatan resmi pengecualian *Database-per-Module* melalui `OrderPrismaService` dan rencana pelunasannya. |

### J. Sejarah & Post-Mortem — `99-history/` (4 File)

| Dokumen | Deskripsi |
|---|---|
| [99-history/README.md](./99-history/README.md) | Indeks arsip sejarah migrasi, RCA insiden produksi, dan hasil audit modul chat. |
| [99-history/2026-monolith-migration-and-chat-400-fix.md](./99-history/2026-monolith-migration-and-chat-400-fix.md) | Sejarah migrasi layanan chat ke modular monolith dan resolusi insiden bug HTTP 400. |
| [99-history/2026-websocket-delivery-optimistic-ui-and-unread-sync-rca.md](./99-history/2026-websocket-delivery-optimistic-ui-and-unread-sync-rca.md) | RCA kegagalan pengiriman pesan WS, rekonsiliasi *optimistic UI*, dan desinkronisasi *unread badge*. |
| [99-history/2026-chat-security-and-cross-module-audit.md](./99-history/2026-chat-security-and-cross-module-audit.md) | Laporan audit menyeluruh 2026 yang merangkum 24 temuan keamanan, performa, dan batas lintas-modul. |
