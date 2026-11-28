---
title: Changelog Dokumentasi Chat Module
module: chat-module
doc_type: changelog
status: stable
owner: "@team-chat"
last_reviewed: 2026-11-27
source_of_truth:
  - src/modules/chat/chat.module.ts
  - src/modules/chat/gateway/chat.gateway.ts
  - src/modules/chat/service/room.service.ts
  - src/modules/chat/service/chat-messaging.service.ts
  - src/modules/chat/controller/room.controller.ts
  - src/modules/chat/controller/message.controller.ts
  - src/modules/chat/controller/chat-media.controller.ts
  - src/modules/chat/controller/sse.controller.ts
  - src/prisma/chat/schema.prisma
---

# Changelog Dokumentasi Chat Module

Semua perubahan penting pada dokumentasi kanonik **Chat Module** (`docs-project/chat-module/`) dicatat pada berkas ini mengikuti konvensi [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) dengan skema penomoran versi **2026.x-LTS**.

---

## [2026.1-LTS] - 2026-11-27

### Added (Ditambahkan)

- **Suite Dokumentasi Kanonik 40 File**: Meluncurkan struktur dokumentasi terstandar di `docs-project/chat-module/` yang terverifikasi 100% langsung terhadap kode sumber `larisin-monolith` (23 file TypeScript di `src/modules/chat/`, skema Prisma 7 di `src/prisma/chat/schema.prisma`, serta komponen bersama `SocketIoAdapter`, `WsAck`, `SocketAuthService`, `RedisService`, dan `FileGatewayModule`).
- **Arsitektur & Glosarium (`00-overview/`)**: Menambahkan diagram C4 Container & Component, alur koeksistensi `ChatGateway` dan `PaymentGateway` di namespace default `/` (`/socket.io/`), matriks komunikasi lintas-modul dengan 8 modul saudara, serta 28+ istilah domain & rekayasa.
- **Model Data & Redis (`10-data-model/`)**: Mendokumentasikan 3 model (`Room`, `RoomParticipant`, `Message`) dan 4 enum Prisma (`RoomType`, `RoomStatus`, `MessageType`, `ParticipantRole`), konfigurasi pool `DB_POOL_MAX_CHAT=2`, klasifikasi PII UU PDP, serta 8 pola key Redis (5 domain methods di `NotificationModule` + 3 generic keys).
- **6 Alur Bisnis 7-Seksi (`20-business-flows/`)**: Mendokumentasikan siklus hidup room & jendela garansi 7 hari, pengiriman pesan *real-time* & idempotensi `clientMessageId`, *presence*/*typing*/*unread* (WS + SSE), unggah media & video *chunked*, autentikasi WebSocket & koeksistensi namespace, serta kontrol akses room & batas lintas-modul.
- **Referensi API Lengkap (`30-api-reference/`)**: Mendokumentasikan 4 controller aktif / 13 rute HTTP & SSE, 7 event WebSocket masuk (`@SubscribeMessage`), 6 event WebSocket keluar, amplop `WsAck` (`wsOk`/`wsFail`), anomali amplop `ResponseInterceptor` pada `GET /chat/rooms` & `POST /chat/rooms`, serta kontrak internal `CHAT_CONTRACT` dan 3 handler `ChatListener`.
- **Audit Keamanan & Operasional (`40-security/`)**: Mendokumentasikan katalog izin RBAC (`chat:read`, `chat:reply`), inventaris lengkap **24 temuan audit keamanan & utang teknis (4 P0, 9 P1, 9 P2, 2 P3)**, serta panduan privasi data UU PDP.
- **Panduan Praktis & Integrasi Frontend (`50-guides/` & `60-frontend-integration/`)**: Menambahkan panduan setup lokal, *blueprint* hardening P0/P1, rencana refactor `OrderPrismaService` & *scaling* WebSocket multi-instance, strategi pengujian `node:test`, *common pitfalls*, serta panduan integrasi B2C Storefront, B2B Seller Center, dan Mobile Roadmap.
- **6 ADR & 3 Arsip Sejarah (`90-decisions/` & `99-history/`)**: Mencatat keputusan arsitektur formal (ADR-0001 sampai ADR-0006) serta rekaman historis migrasi monolith, perbaikan bug HTTP 400, RCA *optimistic UI* & *unread sync*, dan laporan audit keamanan 2026.

### Changed (Diubah & Dikonsolidasikan)

- **Konsolidasi 42 File Dokumentasi Lama**: Seluruh konten valid dari 42 file historis di `docs/` (11 file `docs/chat-module/`, 3 file `docs/chat-fixes/`, 5 file `docs/migration-plans/`, 7 file `docs/fix-plans/`, dan 16 dokumen lintas-modul terkait) dikonsolidasi dan diperbarui pada [MIGRATION-MAP.md](./MIGRATION-MAP.md).
- **Pelurusan Kontrak Amplop Respons**: Menyelaraskan dokumentasi REST dengan `ResponseInterceptor` & `GlobalExceptionFilter` serta WebSocket dengan `WsAck` (tanpa properti `event` di *top-level* ACK).
- **Kejujuran Kode (*Code-Verified Transparency*)**: Mengganti seluruh klaim rancangan era layanan terpisah yang sudah usang dengan realitas monolith aktual (NestJS 12 Fastify, TypeScript 6, Prisma 7 `@prisma/adapter-pg`, port tunggal `8010`, single-instance WebSocket, dan injeksi sementara `OrderPrismaService`).

### Security & Technical Debt Documented (Temuan Audit Tercatat)

Ringkasan 24 temuan dari audit kode 2026 yang kini terlacak secara formal di [40-security/security-controls.md](./40-security/security-controls.md) dan [99-history/2026-chat-security-and-cross-module-audit.md](./99-history/2026-chat-security-and-cross-module-audit.md):

- **4 Temuan P0 (Kritis)**:
  1. Cross-Tenant Inbox IDOR di `RoomController.getRooms` melalui `x-shop-id` / `x-tenant-id` / `?shopId=` tanpa validasi kepemilikan toko.
  2. Unrestricted Media Upload IDOR di rute warisan `ChatMediaController` (`POST /chats/:chatId/media/attachment`) tanpa `validateRoomAccess`, tanpa daftar putih MIME, dan tanpa batas ukuran spesifik.
  3. Cross-Site WebSocket Hijacking (CSWSH) akibat `cors: { origin: true, credentials: true }` pada `ChatGateway` (`L26`) dan `PaymentGateway` (`L22`) yang membypass *allowlist* produksi di `SocketIoAdapter`.
  4. Celah validasi unggah media di `MessageController` (tidak memakai `verifyFileMagicBytes` & `MediaUploadRateLimiter`, *buffer* penuh di RAM, serta *fallback* token global `CHAT_FILE_GATEWAY_TOKEN` di `FileGatewayModule`).
- **9 Temuan P1 (Tinggi)**: Izin `chat:reply` tidak pernah ditegakkan di runtime; staf toko yang dicabut aksesnya tetap memiliki akses room permanen via `RoomParticipant`; `ChatGateway` tanpa `ValidationPipe` sehingga `MessageType.SYSTEM` dapat di-*spoof*; potensi Stored XSS melalui URL media tak tervalidasi di `content`/`metadata`; bypass keanggotaan room pada `typing_start`/`typing_stop`/`mark_as_read`; *fallback* `JWT_SECRET` *hardcoded* di `SocketAuthService`; `Super Admin` tidak dapat mengakses room saat mediasi sengketa; `PATCH /chat/rooms/:roomId/close` memungkinkan pembeli menutup room tanpa broadcast `room_closed` maupun pesan sistem; ketiadaan validasi akses pada `abortVideoUpload`.
- **9 Temuan P2 (Menengah)**: Injeksi langsung `OrderPrismaService` di 3 titik `RoomService` (`L50`, `L222`, `L273` N+1); ketiadaan cron penutupan otomatis pasca 7 hari; `handleDisconnect` tidak memancarkan `presence_update` karena `socket.rooms` sudah kosong serta bug multi-tab; `isOnline: true` di-*hardcode* di inbox; *unbounded hash* `online_map` & kunci *write-only* `typing:*` & *dead negative cache* `'0'`; tidak ada indeks `lastMessageAt` + anomali PostgreSQL `NULLS FIRST`; *race condition* non-transaksional di `createOrGetRoom`; *single-instance only* (WS & SSE); `ChatController` mati (*dead code*) masih diimpor di `chat.module.ts:6`.
- **2 Temuan P3 (Rendah)**: 4 endpoint video *chunked* `/upload/video/*` belum memiliki pemanggil frontend dan `GET /chat/unread-summary` selalu mengembalikan `rooms: []`; 0 file tes otomatis (`.spec.ts`) dan 0 *seed script* di modul chat.

### Removed (Dihapus dari Spesifikasi Aktif)

- Seluruh artefak hasil skrip penggantian teks massal lama dan klaim fitur yang tidak pernah ada di kode sumber monolith (termasuk port layanan terpisah, broker pesan eksternal, API gateway eksternal, pemindaian antivirus file, pembatas laju WebSocket 30 pesan/menit, rute fiktif `unread-count` per room dan rute `health` khusus chat, serta klaim verifikasi JWT asimetris pada gateway chat).
