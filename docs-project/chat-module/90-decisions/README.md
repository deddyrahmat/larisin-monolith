---
title: Architectural Decision Records (ADR) — Chat Module
module: chat-module
doc_type: adr-index
status: stable
owner: "@team-chat"
last_reviewed: 2026-11-27
source_of_truth:
  - src/modules/chat/chat.module.ts
  - src/modules/chat/gateway/chat.gateway.ts
  - src/modules/chat/service/room.service.ts
  - src/modules/chat/service/chat-messaging.service.ts
  - src/modules/chat/service/chat.listener.ts
  - src/modules/chat/controller/message.controller.ts
  - src/modules/chat/controller/sse.controller.ts
  - src/core/adapters/socket-io.adapter.ts
  - src/core/ws/ws-ack.ts
  - src/prisma/chat/schema.prisma
---

# Architectural Decision Records (ADR) — Chat Module

Direktori ini menyimpan seluruh **Architectural Decision Records (ADR)** yang membentuk desain arsitektur **Chat Module & Real-Time Transaction Messaging Engine** di Larisin Monolith. Seluruh keputusan ditulis menggunakan format standar **MADR 4.0** (*Markdown Any Decision Records*) agar junior maupun senior developer memahami latar belakang keputusan, opsi yang ditolak, konsekuensi positif dan negatif, *technical debt* aktual di kode sumber, serta pemicu peninjauan ulang (*revisit triggers*).

---

## Siklus Hidup ADR (Lifecycle Workflow)

```mermaid
flowchart LR
    Proposed["proposed (RFC / Diskusi Tim)"] --> Accepted["accepted (Berlaku di Produksi)"]
    Proposed --> Rejected["rejected (Tidak Dipilih)"]
    Accepted --> Deprecated["deprecated (Tidak Disarankan Lagi)"]
    Accepted --> Superseded["superseded (Digantikan ADR Baru)"]
```

### Aturan Penulisan dan Pemeliharaan ADR

1. **Immutabilitas Historis**: Jangan menghapus atau mengganti nama file ADR lama. Jika keputusan berubah secara fundamental (misalnya migrasi ke `@socket.io/redis-adapter`, pemisahan namespace WebSocket, atau penghapusan injeksi `OrderPrismaService`), buat ADR baru (`ADR-0007-...`), tandai ADR lama sebagai `superseded`, dan tautkan penggantinya.
2. **Standar MADR 4.0 Lengkap**: Setiap ADR wajib memuat *Context and Problem Statement*, *Decision Drivers*, *Considered Options*, *Decision Outcome* (**Positive Consequences**, **Negative Consequences**, dan **Revisit Triggers**), serta *Pros and Cons of the Options*.
3. **Verifikasi Berbasis Kode (`source_of_truth`)**: Setiap ADR wajib mencantumkan file aktual di `larisin-monolith/src/` yang merealisasikan keputusan tersebut, disertai `> [!WARNING] Implementation Note` yang jujur apabila terdapat celah keamanan atau *technical debt* pada kode berjalan.

---

## Indeks Keputusan Arsitektur

| Nomor | Judul Keputusan | Status | Tanggal Tinjau | Pemilik |
| --- | --- | :---: | --- | --- |
| [ADR-0001](./ADR-0001-transaction-only-mvp-and-7day-guarantee-window.md) | Transaction-Only Chat MVP (501 Gate `PRODUCT_INQUIRY`), Two-Tier Help Deflection & Jendela Garansi 7 Hari | Accepted | 2026-11-27 | `@team-chat` |
| [ADR-0002](./ADR-0002-shared-socketio-namespace-and-fastify-adapter.md) | Shared Socket.IO Namespace `/` bersama `PaymentGateway` via Custom Fastify `SocketIoAdapter` | Accepted | 2026-11-27 | `@team-chat` |
| [ADR-0003](./ADR-0003-ws-ack-envelope-and-client-message-id-idempotency.md) | Amplop Standar `WsAck` (Tanpa Key `event`), HTTP Guard `ResponseInterceptor` & Idempotensi `(senderId, clientMessageId)` | Accepted | 2026-11-27 | `@team-chat` |
| [ADR-0004](./ADR-0004-event-driven-sse-unread-and-redis-presence.md) | Event-Driven SSE Unread (`EventEmitter2` + 30s Keepalive) & Redis State untuk Presence, Unread, dan Typing | Accepted | 2026-11-27 | `@team-chat` |
| [ADR-0005](./ADR-0005-file-gateway-attachments-and-chunked-video-sessions.md) | Lampiran Media via External File Gateway (`CHAT_FILE_GATEWAY_TOKEN`) & Sesi Video Chunked di Redis | Accepted | 2026-11-27 | `@team-chat` |
| [ADR-0006](./ADR-0006-order-prisma-direct-injection-tech-debt.md) | Pengecualian Sementara Injeksi Langsung `OrderPrismaService` di `RoomService` (Tech Debt Record) | Accepted (Tech Debt) | 2026-11-27 | `@team-chat` |

---

## Dokumen Terkait

- [Ringkasan Modul & Arsitektur](../00-overview/architecture.md)
- [Kontrol Keamanan & Backlog 24 Temuan](../40-security/security-controls.md)
- [Catatan Histori & RCA](../99-history/README.md)
