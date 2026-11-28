---
title: "Histori 2026: RCA WebSocket Delivery, Optimistic UI & Real-Time Unread Sync"
module: chat-module
doc_type: history
status: stable
owner: "@team-chat"
last_reviewed: 2026-11-27
source_of_truth:
  - src/core/adapters/socket-io.adapter.ts
  - src/core/ws/ws-ack.ts
  - src/core/interceptors/ResponseInterceptor.ts
  - src/modules/chat/gateway/chat.gateway.ts
  - src/modules/chat/controller/sse.controller.ts
  - src/modules/chat/service/message.service.ts
  - src/modules/chat/service/room.service.ts
  - src/modules/payment/controller/payment.gateway.ts
  - src/modules/auth/session/socket-auth.service.ts
---

# Histori 2026: RCA WebSocket Delivery, Optimistic UI & Real-Time Unread Sync

- **Periode**: 1 Oktober – 17 Oktober 2026
- **Status**: `Resolved` *(dengan backlog lanjutan P0-3 CSWSH CORS override & P2-1 offline presence)*
- **Dokumen Legacy yang Dikonsolidasikan**: `docs/chat-fixes/01-troubleshooting-resolution-2026.md`, `02-chat-delivery-and-optimistic-ui-fix-2026.md`, `03-chat-unread-badge-realtime-sync-2026.md`, dan `docs/fix-plans/chat-fix/file.md`

---

## 1. Gejala Insiden di Produksi / QA Lokal

Pada awal Oktober 2026, komunikasi chat dua arah antara B2C Storefront (`:3000`) dan B2B Remote Vendor (`:4002`) terhadap `larisin-monolith` (`:8000`) mengalami kegagalan beruntun:

1. Handshake WebSocket `/socket.io/` terus menghasilkan `404 Not Found` atau langsung terputus dalam 1 detik setelah tersambung.
2. Pesan yang dikirim pengguna hilang dari kotak obrolan (tidak pernah muncul di UI pengirim maupun penerima) atau callback ACK selalu mengalami *timeout*.
3. Urutan pesan di B2C Storefront terbalik, nama pengirim di pesan *real-time* kosong, dan sidebar B2B menampilkan UUID mentah alih-alih nama pembeli.
4. *Unread badge* di Navbar B2C tidak berkurang ketika pengguna membuka room chat (baru hilang setelah refresh F5), sementara sesi anonim memicu *infinite reconnect storm* ke monolith.

---

## 2. Diagram Rantai Kegagalan (*Failure Chain*)

```mermaid
flowchart TD
    F1["FastifyAdapter + Standard IoAdapter"] -->|"GET /socket.io -> 404"| E1["Handshake WS Gagal Total"]
    F2["B2C Env CHAT_WS_URL tanpa NEXT_PUBLIC_"] -->|"Fallback ke :3000 Next.js Rewrite"| E1
    F3["PaymentGateway & ChatGateway berbagi '/'"] -->|"PaymentGateway memvalidasi RS256 -> disconnect(true)"| E2["Socket Chat Diputus Seketika"]
    F4["Return { event, data } di @SubscribeMessage"] -->|"NestJS membajak return jadi emit"| E3["Callback ACK Timeout & Optimistic UI Gagal"]
    F5["ResponseInterceptor tanpa HTTP Context Guard"] -->|"Akses Fastify req/res di WS"| E3
    F6["Tidak ada emit unread_update saat join/read"] -->|"State Navbar B2C terisolasi di useState"| E4["Badge Unread Macet Sampai F5"]
```

---

## 3. Delapan Akar Masalah & Resolusi yang Diterapkan

| # | Akar Masalah (*Root Cause*) | Resolusi Permanen | File Terkait |
| --- | --- | --- | --- |
| **1** | **Fastify vs Standard `IoAdapter` (`404`)**: `app.getHttpAdapter().getInstance()` mengembalikan Fastify instance, bukan Node `http.Server`; port B2B lama masih hardcoded ke `:3010` dan B2C memakai `CHAT_WS_URL` tanpa prefix `NEXT_PUBLIC_`. | Membuat `SocketIoAdapter` kustom yang mengekstrak `fastifyInstance.server` + `serverCache`, menyamakan `path: '/socket.io/'`, dan menyelaraskan URL klien B2C (`NEXT_PUBLIC_CHAT_WS_URL`) & B2B (`APP_API_URL`). | `src/core/adapters/socket-io.adapter.ts`, `src/main.ts` |
| **2** | **Fatal Disconnect oleh `PaymentGateway`**: Kedua gateway berbagi namespace default `/`; `PaymentGateway.handleConnection` memutus paksa koneksi chat (`socket.disconnect(true)`) karena gagal memvalidasi format token lama. | Menambahkan guard `if (!socket.handshake.query?.orderId) return;` di `PaymentGateway.handleConnection`, memindahkan autentikasi chat ke *handshake middleware* `afterInit` (`SocketAuthService` HS256 + isolasi cookie `lrs_b2c_at`/`lrs_b2b_at`). | `src/modules/payment/controller/payment.gateway.ts`, `src/modules/chat/gateway/chat.gateway.ts`, `src/modules/auth/session/socket-auth.service.ts` |
| **3** | **ACK Callback Tidak Pernah Terpanggil (`event` Key Hijack)**: Handler `@SubscribeMessage` sebelumnya mengembalikan objek berisi properti *top-level* `event`, sehingga `@nestjs/platform-socket.io` memperlakukannya sebagai event emission alih-alih memanggil ACK callback klien. | Menstandardisasi `src/core/ws/ws-ack.ts` (`wsOk(data)` & `wsFail(code, message)`) **tanpa properti `event`**, selaras di `ChatGateway` dan `PaymentGateway`. | `src/core/ws/ws-ack.ts`, `src/modules/chat/gateway/chat.gateway.ts` |
| **4** | **Crash `ResponseInterceptor` di Konteks WebSocket**: Global interceptor mencoba mengakses properti HTTP Fastify saat mengeksekusi handler WS. | Menambahkan guard `if (context.getType() !== 'http') return next.handle();` di `ResponseInterceptor`. | `src/core/interceptors/ResponseInterceptor.ts` |
| **5** | **Race Condition `join_room` & Payload `new_message` Tanpa `senderInfo`**: Klien mengirim `join_room` sebelum handshake auth selesai, dan `new_message` tidak menyertakan `senderInfo` (sedangkan REST history menyertakannya). | Klien B2C & B2B menunggu event `connect` untuk `join_room` dan rejoin saat reconnect; backend memperkaya `new_message` dengan `senderInfo: { name, avatar }` serta `findRoomsByUserId` diperkaya dengan nama peserta via `USER_CONTRACT`. | `src/modules/chat/gateway/chat.gateway.ts`, `src/modules/chat/service/message.service.ts`, `src/modules/chat/service/room.service.ts` |
| **6** | **Urutan Kronologis Terbalik (`DESC` vs `ASC`) di B2C**: Backend mengembalikan `GET /messages` urut `createdAt DESC` untuk efisiensi cursor, tetapi B2C tidak membalik hasil tersebut sebelum render. | B2C `useChatRoom.ts` membalik setiap halaman hasil (`[...raw].reverse()`) termasuk saat `loadOlderMessages`, seragam dengan B2B. | `b2c-workspace/apps/storefront/src/hooks/useChatRoom.ts` |
| **7** | **Badge Unread Macet Sampai F5**: `join_room` & `mark_as_read` mereset Redis tanpa mendorong event balik; Navbar B2C memakai `useState` terisolasi dan SSE polling 15 detik. | Mengimplementasikan **Dual-Layer Unread Sync**: personal room `user:${userId}`, event WS `unread_update`, `EventEmitter2` `chat.unread.${userId}` untuk SSE *event-driven* (30s keepalive), Zustand `chatUnreadStore`, 0ms *optimistic* `CustomEvent('larisin:chat-read')`, dan 5s SSE fallback di B2C. | `src/modules/chat/gateway/chat.gateway.ts`, `src/modules/chat/controller/sse.controller.ts` |
| **8** | **Reconnect Storm & Idle Socket di Portal B2B**: Sesi kedaluwarsa memicu loop reconnect tanpa akhir; halaman non-chat di B2B tidak memerlukan beban socket. | Menerapkan *passive socket lifecycle*: jika `refreshSession()` gagal saat `UNAUTHORIZED`/`TOKEN_EXPIRED`, klien wajib memanggil `socket.disconnect()`. Di B2B, koneksi socket diisolasi hanya saat rute `/chat` aktif (`destroySocket()` saat unmount). | `b2c-workspace/apps/storefront/src/lib/socket.ts`, `b2b-workspace/apps/remote-vendor/src/lib/socket.ts` |

---

## 4. Verifikasi Pasca-Perbaikan

- Backend `npm run build`, B2C `pnpm --filter storefront type-check`, dan B2B `pnpm --filter remote-vendor type-check` lulus dengan exit code `0`.
- Uji *end-to-end* dua arah (Monolith `:8000` ↔ B2C `:3000` ↔ B2B `:4002`) memverifikasi pengiriman pesan optimis `SENDING` → `SENT`, unggah gambar, reconnect otomatis dengan rejoin room, dan penurunan instan *unread badge* ke `0` tanpa refresh browser.

---

## 5. Referensi Silang

- [Payment Module RCA: Konflik PaymentGateway & Chat Socket Disconnect](../../payment-module/99-history/2026-payment-gateway-chat-socket-disconnect-rca.md)
- [User Module Histori: Perbaikan Auth Flow & Isolasi Cookie Per-App](../../user-module/99-history/2026-fix-auth-flow.md)
- [ADR-0002: Shared Socket.IO Namespace & Fastify Adapter](../90-decisions/ADR-0002-shared-socketio-namespace-and-fastify-adapter.md)
- [ADR-0003: Amplop WsAck & Idempotensi clientMessageId](../90-decisions/ADR-0003-ws-ack-envelope-and-client-message-id-idempotency.md)
- [ADR-0004: Event-Driven SSE Unread & Redis Presence](../90-decisions/ADR-0004-event-driven-sse-unread-and-redis-presence.md)
