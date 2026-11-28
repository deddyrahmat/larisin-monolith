---
title: Record Histori Audit, Insiden, dan Perbaikan — Chat Module
module: chat-module
doc_type: history-index
status: stable
owner: "@team-chat"
last_reviewed: 2026-11-27
source_of_truth:
  - src/modules/chat/chat.module.ts
  - src/modules/chat/gateway/chat.gateway.ts
  - src/modules/chat/service/room.service.ts
  - src/modules/chat/service/chat.listener.ts
  - src/modules/chat/controller/room.controller.ts
  - src/modules/chat/controller/message.controller.ts
  - src/modules/chat/controller/chat-media.controller.ts
  - src/modules/chat/controller/sse.controller.ts
  - src/core/adapters/socket-io.adapter.ts
  - src/core/ws/ws-ack.ts
---

# Record Histori Audit, Insiden, dan Perbaikan — Chat Module

Direktori ini mengarsipkan seluruh *Root Cause Analysis (RCA)*, kronologi migrasi monolith, insiden pengiriman WebSocket, dan laporan audit keamanan/batas lintas modul pada **Chat Module & Real-Time Transaction Messaging Engine** di Larisin Monolith. Seluruh dokumen di direktori ini bersifat **arsip historis (*point-in-time archive*)** — untuk kontrak API, arsitektur, dan panduan implementasi terbaru yang berlaku saat ini, selalu rujuk *Living Documentation* pada kolom terakhir tabel di bawah.

---

## Indeks Catatan Histori

| Dokumen Histori | Tanggal Inisiatif / Insiden | Ruang Lingkup & Dokumen Legacy yang Dikonsolidasikan | Status | Living Documentation Terkait |
| --- | --- | --- | :---: | --- |
| [2026-monolith-migration-and-chat-400-fix.md](./2026-monolith-migration-and-chat-400-fix.md) | 2026-09 s.d. 2026-10 | Konsolidasi `chat-service` ke `larisin-monolith`, RCA & perbaikan bug HTTP `400 Invalid Room Type` (`@IsEnum(RoomType)` → `@IsIn()`), gerbang `501 PRODUCT_INQUIRY`, migrasi event `suborder.*`, divergensi `ChatMediaController` vs `MessageController`, dan asal-usul injeksi `OrderPrismaService` (`docs/migration-plans/plan-chat.md`, `chat-service/01..04`, `docs/fix-plans/chat-400-bug/*`). | Resolved *(backlog `OrderPrismaService` & hapus `ChatMediaController`)* | [Arsitektur](../00-overview/architecture.md), [ADR-0001](../90-decisions/ADR-0001-transaction-only-mvp-and-7day-guarantee-window.md), [ADR-0006](../90-decisions/ADR-0006-order-prisma-direct-injection-tech-debt.md) |
| [2026-websocket-delivery-optimistic-ui-and-unread-sync-rca.md](./2026-websocket-delivery-optimistic-ui-and-unread-sync-rca.md) | 2026-10-01 s.d. 2026-10-17 | RCA & perbaikan total Fastify `SocketIoAdapter` `404`, konflik `PaymentGateway` pada namespace `/`, penghapusan key `event` di `WsAck`, HTTP guard `ResponseInterceptor`, pengayaan `senderInfo`, pembalikan urutan `DESC`, sinkronisasi *unread badge* 2-lapis + *passive socket reconnect* (`docs/chat-fixes/01..03`, `docs/fix-plans/chat-fix/file.md`). | Resolved *(backlog P0-3 CSWSH & P2-1 presence)* | [WebSocket Gateway](../30-api-reference/websocket-gateway.md), [ADR-0002](../90-decisions/ADR-0002-shared-socketio-namespace-and-fastify-adapter.md), [ADR-0003](../90-decisions/ADR-0003-ws-ack-envelope-and-client-message-id-idempotency.md), [B2C Chat UI](../60-frontend-integration/b2c-storefront-chat-ui.md) |
| [2026-chat-security-and-cross-module-audit.md](./2026-chat-security-and-cross-module-audit.md) | 2026-11-27 | Audit menyeluruh kode sumber `src/modules/chat/` (23 file), B2C Storefront, B2B Remote Vendor, dan Mobile App: penemuan **24 temuan P0–P3 (`4 P0`, `9 P1`, `9 P2`, `2 P3`)** serta 9 rekonsiliasi lintas-modul yang menuntaskan dokumentasi 9/9 modul di `docs-project/`. | Open Backlog (Tracked) | [Kontrol Keamanan & Backlog 24 Temuan](../40-security/security-controls.md), [Panduan Mengamankan Endpoint & WS](../50-guides/protecting-chat-endpoints-and-ws.md), [MIGRATION-MAP.md](../MIGRATION-MAP.md) |

---

## Dokumen Terkait

- [Index Chat Module](../README.md)
- [Peta Konsolidasi Dokumen Legacy (MIGRATION-MAP)](../MIGRATION-MAP.md)
- [Architectural Decision Records (ADR)](../90-decisions/README.md)
