---
title: "Histori 2026: Audit Keamanan Chat Module & Rekonsiliasi Batas Lintas Modul"
module: chat-module
doc_type: history
status: stable
owner: "@team-chat"
last_reviewed: 2026-11-27
source_of_truth:
  - src/modules/chat/chat.module.ts
  - src/modules/chat/controller/room.controller.ts
  - src/modules/chat/controller/message.controller.ts
  - src/modules/chat/controller/chat-media.controller.ts
  - src/modules/chat/controller/chat.controller.ts
  - src/modules/chat/controller/sse.controller.ts
  - src/modules/chat/gateway/chat.gateway.ts
  - src/modules/chat/service/room.service.ts
  - src/modules/chat/service/chat-messaging.service.ts
  - src/modules/chat/service/message.service.ts
  - src/modules/chat/service/chat.listener.ts
  - src/modules/chat/service/chat.service.ts
  - src/core/adapters/socket-io.adapter.ts
  - src/modules/payment/controller/payment.gateway.ts
  - src/modules/notification/service/redis.service.ts
  - src/prisma/chat/schema.prisma
---

# Histori 2026: Audit Keamanan Chat Module & Rekonsiliasi Batas Lintas Modul

- **Tanggal Audit**: 27 November 2026
- **Status**: `Open Backlog (Tracked)` — seluruh temuan didokumentasikan secara transparan dan dipetakan ke panduan remediasi konkret
- **Cakupan Audit**:
  - **Backend**: 23 file di `src/modules/chat/`, skema `src/prisma/chat/schema.prisma`, serta komponen bersama (`SocketIoAdapter`, `WsAck`, `ResponseInterceptor`, `GlobalExceptionFilter`, `SocketAuthService`, `FileGatewayModule`, `RedisService`, `PaymentGateway`).
  - **Klien Frontend & Mobile**: `b2c-workspace/apps/storefront`, `b2b-workspace/apps/remote-vendor` (plus verifikasi 0 kode chat di `shared-api`, `remote-admin`, `host-app`), dan `mobile-larisin-code`.
  - **Dokumentasi Lintas Modul**: Rekonsiliasi penuh dengan 8 modul saudara di `docs-project/` (menyelesaikan cakupan dokumentasi **9/9 modul** Larisin Monolith).

---

## 1. Ringkasan Hasil Audit

Audit berbasis kode (*100% code-verified*) pada 27 November 2026 mengungkap dua hal besar:

1. **Pembersihan Total Dokumentasi Legacy (42 File)**: Dokumentasi lama di `docs/chat-module/` masih membawa artefak skrip penggantian teks dan klaim era microservice yang tidak pernah ada di monolith (mis. port `3002`/`3010`/`50060`, Kafka/Kong, pemindaian ClamAV, WS rate limit `30 msg/min`, rute fiktif `unread-count` & `/health`, dan `@socket.io/redis-adapter`). Seluruhnya digantikan oleh suite dokumentasi kanonik **40 file** di `docs-project/chat-module/`.
2. **Penemuan 24 Temuan Backend (`4 P0`, `9 P1`, `9 P2`, `2 P3`) + 12 Temuan Klien (7 B2C, 5 B2B) + 2 Mismatch Mobile**: Seluruh kerentanan keamanan, bug fungsional, dan utang arsitektur kini memiliki nomor pelacakan resmi dan rencana perbaikan siap eksekusi.

---

## 2. Rekapitulasi 24 Temuan Backend (`P0–P3`)

Detail *line-by-line* dan kode patch tersedia pada [Kontrol Keamanan & Backlog 24 Temuan](../40-security/security-controls.md) serta [Panduan Mengamankan Endpoint & WS](../50-guides/protecting-chat-endpoints-and-ws.md).

| Tingkat | Jumlah | Daftar ID & Ringkasan Temuan |
| --- | :---: | --- |
| **P0 — Critical** | **4** | **P0-1** Cross-Tenant Inbox IDOR (`GET /chat/rooms` menerima `x-shop-id`/`?shopId=` tanpa cek kepemilikan toko); **P0-2** Unrestricted Legacy Upload IDOR (`ChatMediaController` tanpa `validateRoomAccess`/MIME filter); **P0-3** Cross-Site WebSocket Hijacking (`cors: { origin: true }` di `ChatGateway` & `PaymentGateway` menimpa whitelist `SocketIoAdapter`); **P0-4** `MessageType.SYSTEM` spoofing & unvalidated media URL yang memicu Stored XSS di B2C & B2B. |
| **P1 — High** | **9** | **P1-1** IDOR pada 4 event WS (`leave_room`, `typing_start`, `typing_stop`, `mark_as_read`); **P1-2** `ChatGateway` tanpa `ValidationPipe`; **P1-3** `heartbeat` tanpa `WsJwtGuard`; **P1-4** RBAC gaps (`chat:reply` tidak dicek, staf dicabut tetap lolos via `room_participants`, Super Admin terkunci); **P1-5** upload kanonik tanpa `verifyFileMagicBytes` & `MediaUploadRateLimiter`; **P1-6** nol WS rate limiter; **P1-7** hardcoded fallback `JWT_SECRET` & absen di `.env.example`; **P1-8** pembeli bisa menutup room tanpa broadcast; **P1-9** injeksi langsung `OrderPrismaService` di 3 titik `RoomService` (`L50`, `L222`, `L273` N+1). |
| **P2 — Medium** | **9** | **P2-1** offline `presence_update` tidak terkirim (`socket.rooms` kosong saat `disconnect`) & inbox hardcode `isOnline: true`; **P2-2** single-instance WS/SSE + `MaxListenersExceededWarning`; **P2-3** unbounded Redis `online_map` & multi-tab overwrite; **P2-4** bug `ChatService.getShopById(userId)`, dead `ChatController`, & unused `CHAT_CONTRACT`; **P2-5** anomali amplop `GET /rooms` & HTTP `201` pada `POST /rooms` eksisting; **P2-6** PostgreSQL `NULLS FIRST` pada `lastMessageAt`; **P2-7** `suborder.completed` no-op tanpa cron auto-close 7 hari; **P2-8** `unread-summary` `rooms: []`, binary fallback, N+1 `getSenderInfo`, & chunk video tanpa batas ukuran; **P2-9** nol retensi/erasure UU PDP (`user.deleted`) & key pesan `ORDER_RETURNED` hilang di `ChatGateway`. |
| **P3 — Low** | **2** | **P3-1** `0` file automated test (`.spec.ts`) & 4 endpoint video chunked tanpa pemanggil frontend; **P3-2** coupling `RedisService` di `NotificationModule`, param tak terpakai `queryShopId` di `closeRoom`, & belum ada inbox WS preview untuk *unjoined rooms*. |

---

## 3. Rekapitulasi Temuan Lintas Klien (B2C, B2B, Mobile)

| Aplikasi Klien | Ringkasan Temuan Terverifikasi | Dokumen Rincian |
| --- | --- | --- |
| **B2C Storefront** (`b2c-workspace/apps/storefront`) | **7 temuan**: (1) **P0 Stored XSS** `<a href={message.content}>` di `ChatBubble.tsx:77-80`; (2) presence header statis (`ChatRoomHeader.tsx:35,55-56`); (3) sidebar selalu online (`ChatSidebar.tsx:202`); (4) belum ada update inbox real-time untuk unjoined room (`useChatRooms.ts`); (5) `chatUpload.ts:11-19` menolak `.mov`/`.avi`/`.mkv` iOS; (6) param `direction` tak terpakai (`chatService.ts:149`); (7) anomali tipe `{ items, meta }` yang dimitigasi `normalizeChatRoomListResponse`. | [B2C Storefront Chat UI](../60-frontend-integration/b2c-storefront-chat-ui.md) |
| **B2B Remote Vendor** (`b2b-workspace/apps/remote-vendor`) | **5 temuan**: (1) **P0 Stored XSS** `<a href>` & `window.open(message.content)` di `ChatMessageBubble.tsx:59,64-66`; (2) `.doc`/`.docx` diterima di `ChatRoomPage.tsx:67,267` lalu gagal 400 di backend; (3) belum ada update inbox real-time untuk unjoined room (`ChatPage.tsx:63-94`); (4) tanpa cursor pagination (`useChatRoom.ts:37` fixed `limit: 50`); (5) tanpa UI gate `chat:reply` & tanpa sidebar unread badge. Selain itu, `remote-admin` memiliki 0 UI chat mediasi. | [B2B Vendor Chat UI](../60-frontend-integration/b2b-vendor-chat-ui.md) |
| **Mobile App** (`mobile-larisin-code`) | Layar `ChatRoomListScreen` & `ChatRoomScreen` masih stub `EmptyState`; `src/core/realtime/socket.ts` tidak dipakai, JSDoc salah menyebut namespace `/chat` & `/payment` (monolith memakai `/`), dan belum mengirim `auth.clientApp: 'b2c-storefront'`. | [Mobile Chat Roadmap](../60-frontend-integration/mobile-chat-and-realtime-roadmap.md) |

---

## 4. Sembilan Rekonsiliasi Lintas Modul (Menuntaskan 9/9 Modul `docs-project/`)

Audit ini menyelaraskan seluruh batas integrasi antara `ChatModule` dan 8 modul saudara di `larisin-monolith`:

| # | Modul Saudara | Hasil Rekonsiliasi & Batas Aktual |
| --- | --- | --- |
| **1** | **Auth / User Module** | Diverifikasi memakai `USER_CONTRACT` (`getUserById`, `validateUserPermissions`), `JwtAuthGuard`, dan `SocketAuthService` (4-tier auth + pemisahan audiens `larisin:storefront` vs `larisin:portal`); tercatat backlog `user.deleted` (UU PDP) dan `JWT_SECRET` di `.env.example`. |
| **2** | **Vendor Module** | Diverifikasi memakai `VENDOR_CONTRACT.getShopById` secara bersih (tanpa akses DB vendor); tercatat bug `ChatService.getShopById(userId)` di jalur legacy (**P2-4**) dan perlunya validasi `shopId` di `GET /chat/rooms` (**P0-1**). |
| **3** | **Order Module** | Diverifikasi menerima 3 event `suborder.completed` (no-op 7 hari), `suborder.cancelled`, dan `suborder.returned`; disepakati bahwa injeksi langsung `OrderPrismaService` di `RoomService` (`L50`, `L222`, `L273`) adalah satu-satunya pengecualian *Database-per-Module* di monolith dan dipetakan keluar ke `ORDER_CONTRACT` ([ADR-0006](../90-decisions/ADR-0006-order-prisma-direct-injection-tech-debt.md)). |
| **4** | **Payment Module** | Diverifikasi koeksistensi `ChatGateway` & `PaymentGateway` pada namespace `/` via `?orderId` guard dan `SocketIoAdapter.serverCache`; diselaraskan perbaikan serentak P0-3 CSWSH CORS di kedua gateway ([Payment ADR-0006](../../payment-module/90-decisions/ADR-0006-eventemitter2-websocket-isolation-from-chat.md)). |
| **5** | **Notification Module** | Diverifikasi 5 pola key Redis milik Chat masih berada di `src/modules/notification/service/redis.service.ts` dan disinkronkan dalam peta Redis monolith ([Notification Redis Keys](../../notification-module/10-data-model/redis-keys-and-pubsub.md)); direncanakan ekstraksi `CoreRedisModule` (**P3-2**). |
| **6** | **Review Module** | Diselaraskan pola integrasi External File Gateway & kebutuhan adopsi `uploadWithPolicy` / `verifyFileMagicBytes` + `MediaUploadRateLimiter` ([Review ADR-0005](../../review-module/90-decisions/ADR-0005-review-first-multipart-video-and-file-gateway.md)). |
| **7** | **Product Module** | Dikonfirmasi nol ketergantungan runtime pada Fase 1 (karena `PRODUCT_INQUIRY` diblokir gerbang `501` di [ADR-0001](../90-decisions/ADR-0001-transaction-only-mvp-and-7day-guarantee-window.md)); integrasi `PRODUCT_CONTRACT` baru relevan di Fase 2 (`Q1 2027`). |
| **8** | **Logistics Module** | Dikonfirmasi nol ketergantungan langsung; seluruh status pengiriman (`SHIPPED`, `DELIVERED`, `RETURN_SHIPPED`) mengalir secara tidak langsung melalui status `SubOrder` di `OrderModule`. |
| **9** | **Core Infrastructure & `docs-project/`** | Diselaraskan amplop standar `ResponseInterceptor`, `GlobalExceptionFilter`, `WsAck`, `DB_POOL_MAX_CHAT=2`, serta struktur kanonik 40 file yang melengkapi **9/9 modul dokumentasi** di `larisin-monolith/docs-project/`. |

---

## 5. Urutan Prioritas Remediasi yang Direkomendasikan

1. **Sprint 0 — Hotfix Keamanan Kritis (P0)**: Tutup **P0-1** (IDOR `shopId`), hapus **P0-2** (`ChatMediaController`), tutup **P0-3** (CSWSH CORS di `SocketIoAdapter` + kedua gateway), tutup **P0-4** (validasi `MessageType.SYSTEM` & origin URL media di backend + sanitasi `href`/`window.open` di B2C & B2B).
2. **Sprint 1 — Hardening Otorisasi, Validasi & Media (P1)**: Pasang `validateRoomAccess` di 4 WS event (**P1-1**), `WsValidationPipe` (**P1-2**), `WsJwtGuard` di `heartbeat` (**P1-3**), perbaiki RBAC `chat:reply`/revoked staff/Super Admin (**P1-4**), aktifkan `verifyFileMagicBytes` + `MediaUploadRateLimiter` (**P1-5**), `WsRateLimitGuard` (**P1-6**), fail-fast `JWT_SECRET` (**P1-7**), batasi `PATCH /close` (**P1-8**), dan migrasikan `OrderPrismaService` ke `ORDER_CONTRACT` (**P1-9**).
3. **Sprint 2 — Kualitas Real-Time, Skala & Kepatuhan (P2–P3)**: Perbaiki offline presence (`disconnecting`) & multi-tab `online_sockets` (**P2-1**, **P2-3**), tambahkan `@socket.io/redis-adapter` + Redis Pub/Sub SSE (**P2-2**), cron 7-hari (**P2-7**), retensi/erasure UU PDP (**P2-9**), dan suite pengujian `node:test` (**P3-1**).

---

## 6. Referensi Silang

- [Kontrol Keamanan & Backlog 24 Temuan (P0–P3)](../40-security/security-controls.md)
- [Panduan Mengamankan Endpoint & WS](../50-guides/protecting-chat-endpoints-and-ws.md)
- [Panduan Refactor OrderPrisma & Scaling WS](../50-guides/refactoring-order-prisma-and-scaling-ws.md)
- [Panduan Testing Chat Module](../50-guides/testing.md)
- [Changelog Dokumentasi Chat Module](../CHANGELOG.md)
