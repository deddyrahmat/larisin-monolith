---
title: Peta Audit & Migrasi Dokumentasi Lama (Migration Map)
module: chat-module
doc_type: migration-map
status: stable
owner: "@team-chat"
last_reviewed: 2026-11-27
source_of_truth:
  - src/modules/chat/chat.module.ts
  - src/modules/chat/controller/room.controller.ts
  - src/modules/chat/controller/message.controller.ts
  - src/modules/chat/controller/chat-media.controller.ts
  - src/modules/chat/controller/sse.controller.ts
  - src/modules/chat/gateway/chat.gateway.ts
  - src/modules/chat/service/room.service.ts
  - src/modules/chat/service/chat-messaging.service.ts
  - src/modules/chat/service/chat.listener.ts
  - src/prisma/chat/schema.prisma
---

# Peta Audit & Migrasi Dokumentasi Lama (Migration Map)

Dokumen ini merupakan peta audit hidup (*living audit map*) yang melacak seluruh **42 file dokumentasi lama** di direktori `docs/` yang menyinggung, merancang, atau memperbaiki **Chat Module**, lalu memetakannya ke 40 dokumen kanonik baru di `docs-project/chat-module/`.

Folder lama `docs/` **tidak dihapus atau dimodifikasi** demi menjaga jejak historis repositori, namun seluruh referensi aktif bagi tim Backend, Frontend, Mobile, QA, dan Security kini berpusat secara eksklusif di `docs-project/chat-module/`.

---

## 1. Pembersihan Drift Dokumentasi Era Layanan Terpisah

Sebagian besar file di `docs/chat-module/` dan `docs/migration-plans/` berasal dari rancangan era layanan terpisah yang sebagian sempat diproses oleh skrip penggantian teks massal (*bulk string replacement*). Audit langsung terhadap kode sumber `larisin-monolith` menyingkirkan seluruh ketidaksesuaian berikut dari spesifikasi aktif:

- **Artefak Skrip Penggantian Massal**: Seluruh frasa korup pada nama paket, nama broker, variabel lingkungan, dan protokol komunikasi antarlapisan yang tidak eksis di `package.json` maupun `src/` telah dihapus total.
- **Klaim Fitur Tidak Terimplementasi**: Menghapus klaim mengenai port layanan terpisah, message broker eksternal, API gateway terpisah, pemindai malware pada unggahan file, *rate limiter* WebSocket 30 pesan/menit, verifikasi JWT asimetris pada gateway chat, adapter multi-instance Socket.IO, endpoint *health* khusus chat, dan endpoint penghitung unread per room yang tidak pernah ada di controller aktual.
- **Pelurusan Stack & Kontrak**: Seluruh 40 dokumen baru selaras dengan runtime aktual: **NestJS 12 (Fastify Adapter)**, **TypeScript 6**, **Prisma Client v7 (`@prisma/adapter-pg`)**, **Socket.IO 4.8.3** pada namespace `/` (`/socket.io/`), **PostgreSQL `larisin_chats`** (`DB_POOL_MAX_CHAT=2`), dan amplop respons `ResponseInterceptor` / `GlobalExceptionFilter` / `WsAck`.

---

## 2. Tabel Audit Konsolidasi 42 File Dokumentasi Lama

### 2.1 Dokumentasi Inti Lama `docs/chat-module/` (11 File)

| # | Dokumen Sumber Lama (`docs/`) | Status Audit | Dokumen Kanonik Baru (`docs-project/chat-module/`) | Catatan Audit & Perubahan Kritis |
|---|---|---|---|---|
| 1 | `docs/chat-module/README.md` | **Consolidated & Upgraded** | [README.md](./README.md) | Menghapus klaim layanan terpisah, broker eksternal, dan port lama. Diganti spesifikasi aktual 23 file TS, 4 controller / 13 rute aktif, 7 WS event masuk, 6 WS event keluar, 3 model Prisma, dan 8 pola key Redis. |
| 2 | `docs/chat-module/00-architecture-decision.md` | **Consolidated & Upgraded** | [00-overview/architecture.md](./00-overview/architecture.md), [90-decisions/ADR-0001](./90-decisions/ADR-0001-transaction-only-mvp-and-7day-guarantee-window.md), [20-business-flows/room-lifecycle-and-guarantee-window.md](./20-business-flows/room-lifecycle-and-guarantee-window.md) | Mempertahankan keputusan *Transaction-Only MVP*, gerbang `501 PRODUCT_INQUIRY`, dan *Two-Tier Help Deflection*, sambil memverifikasi jendela garansi 7 hari aktual di `RoomService` dan NO-OP `suborder.completed` di `ChatListener`. |
| 3 | `docs/chat-module/00-chat-timeline-and-date-divider.md` | **Consolidated & Upgraded** | [60-frontend-integration/b2c-storefront-chat-ui.md](./60-frontend-integration/b2c-storefront-chat-ui.md), [60-frontend-integration/b2b-vendor-chat-ui.md](./60-frontend-integration/b2b-vendor-chat-ui.md), [20-business-flows/realtime-messaging-and-idempotency.md](./20-business-flows/realtime-messaging-and-idempotency.md) | Mengintegrasikan spesifikasi pemisah tanggal (*date divider*), pengelompokan gelembung pesan, dan pembalikan urutan DESC dari `MessageRepository.findByRoomId`. |
| 4 | `docs/chat-module/01-project-setup.md` | **Consolidated & Upgraded** | [50-guides/local-setup-and-configuration.md](./50-guides/local-setup-and-configuration.md) | Mengganti langkah setup layanan terpisah dengan alur monolith tunggal (`PORT=8010`, `CHAT_DATABASE_URL`, `pnpm run prisma:generate`, `prisma db push`). |
| 5 | `docs/chat-module/02-service-structure.md` | **Consolidated & Upgraded** | [00-overview/architecture.md](./00-overview/architecture.md), [20-business-flows/room-access-control-and-cross-module-boundaries.md](./20-business-flows/room-access-control-and-cross-module-boundaries.md) | Menyesuaikan peta folder dengan 23 file aktual di `src/modules/chat/`, mencatat `ChatController` yang mati dan utang teknis `OrderPrismaService`. |
| 6 | `docs/chat-module/03-database-schema.md` | **Consolidated & Upgraded** | [10-data-model/erd-and-data-dictionary.md](./10-data-model/erd-and-data-dictionary.md), [10-data-model/redis-keys-and-presence.md](./10-data-model/redis-keys-and-presence.md) | Diverifikasi 1:1 terhadap `src/prisma/chat/schema.prisma` (3 model, 4 enum, `clientMessageId` `@db.VarChar(64)`, unik `[senderId, clientMessageId]`) dan mengungkap hilangnya indeks `lastMessageAt` serta 8 pola key Redis aktual. |
| 7 | `docs/chat-module/04-websocket-protocol.md` | **Consolidated & Upgraded** | [30-api-reference/websocket-gateway.md](./30-api-reference/websocket-gateway.md), [20-business-flows/websocket-auth-and-namespace-coexistence.md](./20-business-flows/websocket-auth-and-namespace-coexistence.md), [20-business-flows/presence-typing-and-unread-sync.md](./20-business-flows/presence-typing-and-unread-sync.md) | Menyelaraskan nama event (7 masuk, 6 keluar), amplop `WsAck`, koeksistensi `?orderId` dengan `PaymentGateway`, dan menghapus klaim *rate limiter* WS 30 pesan/menit serta adapter multi-instance. |
| 8 | `docs/chat-module/05-api-reference.md` | **Consolidated & Upgraded** | [30-api-reference/README.md](./30-api-reference/README.md), [30-api-reference/rooms-and-messages-rest.md](./30-api-reference/rooms-and-messages-rest.md), [30-api-reference/media-upload-and-sse.md](./30-api-reference/media-upload-and-sse.md) | Menghapus rute fiktif, menambahkan 4 rute video *chunked*, rute P0 `ChatMediaController`, serta mendokumentasikan anomali `ResponseInterceptor` pada `GET /chat/rooms` & `POST /chat/rooms`. |
| 9 | `docs/chat-module/06-gateway-and-integration.md` | **Consolidated & Upgraded** | [30-api-reference/internal-contract-and-events.md](./30-api-reference/internal-contract-and-events.md), [20-business-flows/room-access-control-and-cross-module-boundaries.md](./20-business-flows/room-access-control-and-cross-module-boundaries.md), [90-decisions/ADR-0006](./90-decisions/ADR-0006-order-prisma-direct-injection-tech-debt.md) | Menghapus konfigurasi gateway eksternal dan menggantinya dengan integrasi in-process (`USER_CONTRACT`, `VENDOR_CONTRACT`, `EventEmitter2`, `OrderPrismaService`, `CHAT_CONTRACT`). |
| 10 | `docs/chat-module/07-frontend-integration.md` | **Consolidated & Upgraded** | [60-frontend-integration/b2c-storefront-chat-ui.md](./60-frontend-integration/b2c-storefront-chat-ui.md), [60-frontend-integration/b2b-vendor-chat-ui.md](./60-frontend-integration/b2b-vendor-chat-ui.md), [60-frontend-integration/mobile-chat-and-realtime-roadmap.md](./60-frontend-integration/mobile-chat-and-realtime-roadmap.md) | Memisahkan integrasi B2C, B2B, dan Mobile; memverifikasi `clientApp`, *optimistic UI*, SSE + WS *unread sync*, dan keterbatasan `EventSource` HttpOnly cookie di B2B. |
| 11 | `docs/chat-module/08-troubleshooting.md` | **Consolidated & Upgraded** | [50-guides/common-pitfalls.md](./50-guides/common-pitfalls.md), [40-security/data-privacy-and-operations.md](./40-security/data-privacy-and-operations.md) | Mengganti daftar masalah layanan lama dengan 10+ *pitfall* nyata di monolith (koeksistensi `PaymentGateway`, `handleDisconnect` `socket.rooms` kosong, `isOnline: true` hardcode, dan `NULLS FIRST`). |

### 2.2 Arsip Perbaikan Chat `docs/chat-fixes/` (3 File)

| # | Dokumen Sumber Lama (`docs/`) | Status Audit | Dokumen Kanonik Baru (`docs-project/chat-module/`) | Catatan Audit & Perubahan Kritis |
|---|---|---|---|---|
| 12 | `docs/chat-fixes/01-troubleshooting-resolution-2026.md` | **Consolidated & Upgraded** | [99-history/2026-monolith-migration-and-chat-400-fix.md](./99-history/2026-monolith-migration-and-chat-400-fix.md), [90-decisions/ADR-0002](./90-decisions/ADR-0002-shared-socketio-namespace-and-fastify-adapter.md) | Merekam resolusi inisialisasi `SocketIoAdapter` Fastify (`serverCache`) dan perbaikan *handshake* `afterInit`. |
| 13 | `docs/chat-fixes/02-chat-delivery-and-optimistic-ui-fix-2026.md` | **Consolidated & Upgraded** | [99-history/2026-websocket-delivery-optimistic-ui-and-unread-sync-rca.md](./99-history/2026-websocket-delivery-optimistic-ui-and-unread-sync-rca.md), [90-decisions/ADR-0003](./90-decisions/ADR-0003-ws-ack-envelope-and-client-message-id-idempotency.md), [20-business-flows/realtime-messaging-and-idempotency.md](./20-business-flows/realtime-messaging-and-idempotency.md) | Memverifikasi perbaikan `ChatMessagingService`, idempotensi `[senderId, clientMessageId]`, `WsAck` tanpa kunci `event`, dan pembaruan `senderInfo`. |
| 14 | `docs/chat-fixes/03-chat-unread-badge-realtime-sync-2026.md` | **Consolidated & Upgraded** | [99-history/2026-websocket-delivery-optimistic-ui-and-unread-sync-rca.md](./99-history/2026-websocket-delivery-optimistic-ui-and-unread-sync-rca.md), [90-decisions/ADR-0004](./90-decisions/ADR-0004-event-driven-sse-unread-and-redis-presence.md), [20-business-flows/presence-typing-and-unread-sync.md](./20-business-flows/presence-typing-and-unread-sync.md) | Memverifikasi perubahan `SseController` dari polling Redis ke *event-driven* `chat.unread.${userId}`, *dual-write* hash `unread_rooms:{userId}`, dan *keepalive* 30s. |

### 2.3 Rencana Migrasi Monolith `docs/migration-plans/` (5 File)

| # | Dokumen Sumber Lama (`docs/`) | Status Audit | Dokumen Kanonik Baru (`docs-project/chat-module/`) | Catatan Audit & Perubahan Kritis |
|---|---|---|---|---|
| 15 | `docs/migration-plans/plan-chat.md` | **Consolidated & Upgraded** | [99-history/2026-monolith-migration-and-chat-400-fix.md](./99-history/2026-monolith-migration-and-chat-400-fix.md), [00-overview/architecture.md](./00-overview/architecture.md) | Blueprint migrasi chat ke monolith; diverifikasi realisasinya di `src/modules/chat/` termasuk ketidakterpakainya `CHAT_CONTRACT`. |
| 16 | `docs/migration-plans/chat-service/01-overview.md` | **Consolidated & Upgraded** | [99-history/2026-monolith-migration-and-chat-400-fix.md](./99-history/2026-monolith-migration-and-chat-400-fix.md), [10-data-model/erd-and-data-dictionary.md](./10-data-model/erd-and-data-dictionary.md) | Mengonfirmasi migrasi skema Prisma ke `src/prisma/chat/schema.prisma` (`@prisma/client-chat`). |
| 17 | `docs/migration-plans/chat-service/02-gateway-and-messages.md` | **Consolidated & Upgraded** | [20-business-flows/realtime-messaging-and-idempotency.md](./20-business-flows/realtime-messaging-and-idempotency.md), [30-api-reference/websocket-gateway.md](./30-api-reference/websocket-gateway.md) | Memverifikasi migrasi `ChatGateway`, `MessageController`, dan `MessageService` beserta kesenjangan `ValidationPipe` di WS. |
| 18 | `docs/migration-plans/chat-service/03-rooms-and-sse.md` | **Consolidated & Upgraded** | [20-business-flows/room-lifecycle-and-guarantee-window.md](./20-business-flows/room-lifecycle-and-guarantee-window.md), [30-api-reference/media-upload-and-sse.md](./30-api-reference/media-upload-and-sse.md) | Memverifikasi `RoomController`, `RoomService`, `SseController`, serta utang teknis `OrderPrismaService`. |
| 19 | `docs/migration-plans/chat-service/04-events-and-wiring.md` | **Consolidated & Upgraded** | [30-api-reference/internal-contract-and-events.md](./30-api-reference/internal-contract-and-events.md), [90-decisions/ADR-0006](./90-decisions/ADR-0006-order-prisma-direct-injection-tech-debt.md) | Memverifikasi `ChatModule` imports/exports, `ChatListener` (3 `@OnEvent`), dan penemuan `ChatController` yang diimpor tetapi tidak didaftarkan. |

### 2.4 Rencana Perbaikan Spesifik `docs/fix-plans/` (7 File)

| # | Dokumen Sumber Lama (`docs/`) | Status Audit | Dokumen Kanonik Baru (`docs-project/chat-module/`) | Catatan Audit & Perubahan Kritis |
|---|---|---|---|---|
| 20 | `docs/fix-plans/chat-400-bug/README.md` | **Consolidated & Upgraded** | [99-history/2026-monolith-migration-and-chat-400-fix.md](./99-history/2026-monolith-migration-and-chat-400-fix.md) | Indeks insiden HTTP 400 pada pembuatan/pembacaan room chat; dirangkum ke arsip sejarah. |
| 21 | `docs/fix-plans/chat-400-bug/00-root-cause-analysis.md` | **Consolidated & Upgraded** | [99-history/2026-monolith-migration-and-chat-400-fix.md](./99-history/2026-monolith-migration-and-chat-400-fix.md) | Analisis akar masalah validasi DTO `CreateRoomDto`, header tenant, dan *status check* order. |
| 22 | `docs/fix-plans/chat-400-bug/01-backend-fix-plan.md` | **Consolidated & Upgraded** | [20-business-flows/room-lifecycle-and-guarantee-window.md](./20-business-flows/room-lifecycle-and-guarantee-window.md), [10-data-model/redis-keys-and-presence.md](./10-data-model/redis-keys-and-presence.md) | Memverifikasi perbaikan backend dan alasan historis `RedisService` chat berada di `NotificationModule`. |
| 23 | `docs/fix-plans/chat-400-bug/02-frontend-fix-plan.md` | **Consolidated & Upgraded** | [60-frontend-integration/b2c-storefront-chat-ui.md](./60-frontend-integration/b2c-storefront-chat-ui.md), [60-frontend-integration/b2b-vendor-chat-ui.md](./60-frontend-integration/b2b-vendor-chat-ui.md) | Memverifikasi payload `POST /chat/rooms` (`type: 'TRANSACTION'`, `orderId`, `shopId`) di frontend. |
| 24 | `docs/fix-plans/chat-400-bug/03-api-contract-update.md` | **Consolidated & Upgraded** | [30-api-reference/rooms-and-messages-rest.md](./30-api-reference/rooms-and-messages-rest.md) | Kontrak error `ORDER_NOT_ACTIVE`, `GUARANTEE_EXPIRED`, `FEATURE_NOT_AVAILABLE` diverifikasi terhadap `RoomService`. |
| 25 | `docs/fix-plans/chat-400-bug/04-docs-update-plan.md` | **Consolidated & Upgraded** | [MIGRATION-MAP.md](./MIGRATION-MAP.md), [CHANGELOG.md](./CHANGELOG.md) | Rencana pembaruan dokumentasi lama kini terpenuhi sepenuhnya oleh rilis suite 40 file ini. |
| 26 | `docs/fix-plans/chat-fix/file.md` | **Consolidated & Upgraded** | [20-business-flows/media-attachments-and-chunked-video.md](./20-business-flows/media-attachments-and-chunked-video.md), [90-decisions/ADR-0005](./90-decisions/ADR-0005-file-gateway-attachments-and-chunked-video-sessions.md) | Catatan perbaikan unggah file chat ke File Gateway; diverifikasi terhadap `MessageController` dan mengungkap rute warisan P0 `ChatMediaController`. |

### 2.5 Dokumen Lintas-Modul & Referensi Platform Terkait Chat (16 File)

| # | Dokumen Sumber Lama (`docs/`) | Status Audit | Dokumen Kanonik Baru (`docs-project/chat-module/`) | Catatan Audit & Perubahan Kritis |
|---|---|---|---|---|
| 27 | `docs/api-reference-file-gateway.md` | **Link Only — Legacy Caveat** | [20-business-flows/media-attachments-and-chunked-video.md](./20-business-flows/media-attachments-and-chunked-video.md), [90-decisions/ADR-0005](./90-decisions/ADR-0005-file-gateway-attachments-and-chunked-video-sessions.md) | Diverifikasi terhadap `FileGatewayModule.register('CHAT_FILE_GATEWAY_TOKEN')` & `FileUploaderService` (auto-chunk >10MB; mencatat risiko fallback token global). |
| 28 | `docs/MIGRASI_MEDIA_UPLOAD_FRONTEND.md` | **Consolidated & Upgraded** | [20-business-flows/media-attachments-and-chunked-video.md](./20-business-flows/media-attachments-and-chunked-video.md), [30-api-reference/media-upload-and-sse.md](./30-api-reference/media-upload-and-sse.md) | Memverifikasi perpindahan frontend ke `POST /api/v1/chat/rooms/:roomId/upload` dan menandai `ChatMediaController` untuk segera didepresiasi/dihapus. |
| 29 | `docs/DATABASE_POOL_DAN_OPTIMASI_PERFORMA.md` | **Link Only — Legacy Caveat** | [10-data-model/erd-and-data-dictionary.md](./10-data-model/erd-and-data-dictionary.md), [40-security/data-privacy-and-operations.md](./40-security/data-privacy-and-operations.md) | Memverifikasi `DB_POOL_MAX_CHAT=2`, `defaultMin=1`, *idle timeout* 30s, dan *slow query logger* pada `ChatPrismaService`. |
| 30 | `docs/BENCHMARK_DAN_AUDIT_API_PROBLEM.md` | **Link Only — Legacy Caveat** | [50-guides/refactoring-order-prisma-and-scaling-ws.md](./50-guides/refactoring-order-prisma-and-scaling-ws.md), [99-history/2026-chat-security-and-cross-module-audit.md](./99-history/2026-chat-security-and-cross-module-audit.md) | Mengaitkan temuan performa N+1 `OrderPrismaService` di `RoomService.findRoomsByUserId` (`L273`) dan hilangnya indeks `lastMessageAt`. |
| 31 | `docs/PERMISSION_REFERENCE.md` | **Link Only — Legacy Caveat** | [40-security/permission-catalog.md](./40-security/permission-catalog.md) | Memverifikasi izin tenant `chat:read` dan `chat:reply` di `scripts/seed/seed-user.ts` beserta ketidakkonsistenan penegakan `chat:reply`. |
| 32 | `docs/SECURITY_RATE_LIMITING_2026.md` | **Link Only — Legacy Caveat** | [40-security/security-controls.md](./40-security/security-controls.md), [50-guides/protecting-chat-endpoints-and-ws.md](./50-guides/protecting-chat-endpoints-and-ws.md) | Mengonfirmasi `ApiRateLimitGuard` HTTP global aktif, namun `MessageController` belum menginjeksi `MediaUploadRateLimiter` dan WS belum memiliki pembatasan laju. |
| 33 | `docs/rbac-redesign/01-audit-temuan.md` | **Link Only — Legacy Caveat** | [40-security/permission-catalog.md](./40-security/permission-catalog.md), [20-business-flows/room-access-control-and-cross-module-boundaries.md](./20-business-flows/room-access-control-and-cross-module-boundaries.md) | Mencatat celah lintas-tenant `x-shop-id` di inbox dan akses permanen staf toko setelah peran dicabut. |
| 34 | `docs/rbac-redesign/02-permission-taxonomy.md` | **Link Only — Legacy Caveat** | [40-security/permission-catalog.md](./40-security/permission-catalog.md) | Memetakan taksonomi `chat:read` dan `chat:reply` untuk `Vendor Owner`, `Admin Toko`, dan `Layanan Pelanggan`. |
| 35 | `docs/rbac-redesign/03-impact-analysis.md` | **Link Only — Legacy Caveat** | [40-security/permission-catalog.md](./40-security/permission-catalog.md), [50-guides/protecting-chat-endpoints-and-ws.md](./50-guides/protecting-chat-endpoints-and-ws.md) | Mengonfirmasi kebutuhan verifikasi izin eksplisit pada aksi tulis (`send_message`, `upload`) dan isolasi `shopId`. |
| 36 | `docs/rbac-redesign/06-guard-architecture.md` | **Link Only — Legacy Caveat** | [20-business-flows/room-access-control-and-cross-module-boundaries.md](./20-business-flows/room-access-control-and-cross-module-boundaries.md) | Menjelaskan mengapa `ChatModule` memakai `USER_CONTRACT.validateUserPermissions` alih-alih dekorator `PermissionsGuard` statis pada endpoint berbasis `roomId`. |
| 37 | `docs/fix-plans/fixing-auth/03-backend-clean-architecture.md` | **Link Only — Legacy Caveat** | [20-business-flows/websocket-auth-and-namespace-coexistence.md](./20-business-flows/websocket-auth-and-namespace-coexistence.md) | Memverifikasi isolasi sesi `clientApp` (`b2c-storefront` vs `b2b-portal`) dan *cookie* `lrs_b2c_at`/`lrs_b2b_at` di `SocketAuthService`. |
| 38 | `docs/onboarding/09-webhooks-and-websockets/03-websocket-realtime-status.md` | **Link Only — Legacy Caveat** | [20-business-flows/websocket-auth-and-namespace-coexistence.md](./20-business-flows/websocket-auth-and-namespace-coexistence.md), [90-decisions/ADR-0002](./90-decisions/ADR-0002-shared-socketio-namespace-and-fastify-adapter.md) | Meluruskan koeksistensi `ChatGateway` dan `PaymentGateway` di namespace `/` melalui `SocketIoAdapter`. |
| 39 | `docs/order-module/02-business-flows.md` | **Link Only — Legacy Caveat** | [20-business-flows/room-lifecycle-and-guarantee-window.md](./20-business-flows/room-lifecycle-and-guarantee-window.md) | Menyinkronkan transisi status `SubOrder` (`inFlightStatuses`, `disputeStatuses`, `COMPLETED` 7 hari) dan event `suborder.*`. |
| 40 | `docs/vendor-module/06-vendor-staff-and-audit-flow.md` | **Link Only — Legacy Caveat** | [20-business-flows/room-access-control-and-cross-module-boundaries.md](./20-business-flows/room-access-control-and-cross-module-boundaries.md), [40-security/permission-catalog.md](./40-security/permission-catalog.md) | Mengungkap risiko keamanan saat staf toko dinonaktifkan di `VendorModule`, tetapi baris `RoomParticipant` di `larisin_chats` tidak ikut dihapus. |
| 41 | `docs/notification-module/03-business-flows.md` | **Link Only — Legacy Caveat** | [10-data-model/redis-keys-and-presence.md](./10-data-model/redis-keys-and-presence.md), [00-overview/architecture.md](./00-overview/architecture.md) | Menjelaskan kopling historis `RedisService` yang menyimpan 5 method domain chat di dalam `src/modules/notification/service/redis.service.ts`. |
| 42 | `docs/perbaikan-microservice/PHASE-0-audit-dan-temuan.md` | **Link Only — Legacy Caveat** | [99-history/2026-monolith-migration-and-chat-400-fix.md](./99-history/2026-monolith-migration-and-chat-400-fix.md) | Catatan audit historis era pra-monolith; tidak lagi relevan untuk topologi produksi saat ini kecuali sebagai konteks asal-usul modul. |

---

## 3. Tata Kelola Pemeliharaan Dokumentasi

Setiap perubahan pada `src/modules/chat/`, `src/prisma/chat/schema.prisma`, `src/core/adapters/socket-io.adapter.ts`, atau `src/modules/auth/session/socket-auth.service.ts` wajib menyertakan pembaruan pada dokumen terkait di `docs-project/chat-module/` dalam Pull Request yang sama:

1. Verifikasi seluruh path `source_of_truth` pada YAML *frontmatter* masih valid di repositori `larisin-monolith/`.
2. Catat perubahan kontrak HTTP/WS, perbaikan temuan P0–P3, atau perubahan skema di [CHANGELOG.md](./CHANGELOG.md).
3. Untuk perubahan arsitektur besar (seperti menghapus `OrderPrismaService`, menambahkan adapter multi-instance Socket.IO, atau membuka `PRODUCT_INQUIRY` Fase 2), tambahkan ADR baru di [90-decisions/README.md](./90-decisions/README.md).
