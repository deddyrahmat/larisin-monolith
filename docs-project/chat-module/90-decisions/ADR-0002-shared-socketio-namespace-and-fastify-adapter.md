---
title: "ADR-0002: Shared Socket.IO Namespace '/' & Custom Fastify SocketIoAdapter"
module: chat-module
doc_type: adr
status: stable
owner: "@team-chat"
last_reviewed: 2026-11-27
source_of_truth:
  - src/core/adapters/socket-io.adapter.ts
  - src/main.ts
  - src/modules/chat/gateway/chat.gateway.ts
  - src/modules/payment/controller/payment.gateway.ts
  - src/modules/auth/session/socket-auth.service.ts
---

# ADR-0002: Shared Socket.IO Namespace `/` & Custom Fastify `SocketIoAdapter`

- **Status**: `accepted`
- **Tanggal**: 2026-11-27
- **Pemilik**: `@team-chat`
- **Modul Terdampak**: `Core` (`SocketIoAdapter`), `ChatModule` (`ChatGateway`), `PaymentModule` (`PaymentGateway`), `AuthModule` (`SocketAuthService`)

---

## 1. Context and Problem Statement

Saat mengonsolidasikan `chat-service` dan `payment-service` ke dalam **Larisin Monolith** yang memakai **NestJS 12 + FastifyAdapter**, muncul dua tantangan teknis mendasar:

1. **Inkompatibilitas Fastify dengan `IoAdapter` Bawaan**: `IoAdapter` standar dari `@nestjs/platform-socket.io` memanggil `app.getHttpAdapter().getInstance()` dan mengasumsikan hasilnya adalah Node.js `http.Server` (perilaku Express). Pada Fastify, `getInstance()` mengembalikan objek *Fastify instance*, sehingga Socket.IO gagal melekat ke HTTP server dan seluruh handshake `GET /socket.io/?EIO=4` berakhir dengan `404 Not Found`.
2. **Dua Gateway pada Port Tunggal**: Baik `ChatGateway` maupun `PaymentGateway` beroperasi pada port HTTP monolith yang sama (`PORT=8010`, fallback `8000`) dan path `/socket.io/`. Tanpa `serverCache` di adapter dan tanpa isolasi `handleConnection`, kedua gateway bentrok — bahkan `PaymentGateway` sebelumnya memutus paksa seluruh socket chat (`socket.disconnect(true)`) karena gagal memvalidasi format token lama.

Bagaimana cara melampirkan Socket.IO secara stabil ke Fastify sekaligus menjaga koeksistensi `ChatGateway` dan `PaymentGateway` tanpa mematahkan klien frontend yang sudah ada?

---

## 2. Decision Drivers

- Kompatibilitas penuh dengan `FastifyAdapter` di NestJS 12 pada satu port HTTP/WS tunggal.
- Nol *breaking change* pada URL koneksi klien B2C Storefront dan B2B Remote Vendor (`/socket.io/` di default namespace `/`).
- Isolasi penuh antara sesi WebSocket `ChatGateway` (autentikasi 4-tier via `SocketAuthService`) dan `PaymentGateway` (khusus pelacakan status pembayaran via `?orderId`).
- Kesederhanaan operasional pada fase *single-instance monolith* sebelum kebutuhan *horizontal scaling*.

---

## 3. Considered Options

- **Opsi 1 (Dipilih)**: **Custom `SocketIoAdapter` (ekstrak `fastify.server` + `serverCache`) + Shared Default Namespace `/` dengan `?orderId` Handshake Guard antara `ChatGateway` & `PaymentGateway`**.
- **Opsi 2**: Memisahkan namespace eksplisit (`/chat` dan `/payment`) pada Socket.IO.
- **Opsi 3**: Memisahkan server WebSocket pada port/proses Node.js tersendiri atau beralih dari Fastify ke Express.

---

## 4. Decision Outcome

Dipilih **Opsi 1**:

1. **Custom `SocketIoAdapter` (`src/core/adapters/socket-io.adapter.ts`)**:
   - Didaftarkan secara global di `src/main.ts` melalui `app.useWebSocketAdapter(new SocketIoAdapter(app))`.
   - Mengekstrak native Node.js `http.Server` melalui `fastifyInstance?.server ?? fastifyInstance` (`L44-45`).
   - Menyimpan instance `Server` Socket.IO pada `Map<string, Server>` (`serverCache`, kunci `httpServer:${path}`) (`L21,34-41`) agar `ChatGateway` dan `PaymentGateway` berbagi satu *Engine.IO server* yang sama tanpa konflik *upgrade listener*.
2. **Koeksistensi Namespace `/` via `?orderId` Bypass**:
   - Kedua gateway menggunakan default namespace `/` pada `path: '/socket.io/'`.
   - `PaymentGateway.handleConnection` langsung `return` apabila `socket.handshake.query?.orderId` tidak ada (sehingga tidak pernah menyentuh atau memutus koneksi chat).
   - `ChatGateway` menggunakan *handshake middleware* `afterInit` (`server.use(...)`) yang melewati validasi chat bila `?orderId` terdeteksi (menyerahkannya ke `PaymentGateway`), dan memvalidasi seluruh koneksi lainnya melalui `SocketAuthService` (`src/modules/auth/session/socket-auth.service.ts`) dengan dukungan *4-tier credential extraction* + isolasi audiens `clientApp`.
3. **Single-Instance In-Memory Adapter**:
   - Belum memasang `@socket.io/redis-adapter`; seluruh manajemen room Socket.IO (`room:${roomId}`, `user:${userId}`) disimpan di memori proses Node.js tunggal.

### Positive Consequences

- Mengatasi total bug `404 Not Found` Fastify + Socket.IO dan konflik `socket.disconnect(true)` antar gateway.
- Klien B2C dan B2B cukup memakai satu endpoint standar `io(WS_URL, { path: '/socket.io/' })` tanpa kompleksitas routing namespace tambahan.
- Tidak memerlukan penambahan port baru, proxy tambahan, maupun penurunan performa HTTP dari Fastify ke Express.

### Negative Consequences

- **Batas Single-Instance**: Tanpa `@socket.io/redis-adapter`, deployment > 1 replika pod akan menyebabkan broadcast pesan gagal menjangkau klien yang terhubung ke pod lain (**P2-2**).
- **Coupling Handshake**: Karena berbagi namespace `/`, setiap gateway baru di masa depan wajib berhati-hati agar tidak mengganggu middleware `server.use` maupun `handleConnection` milik `ChatGateway` dan `PaymentGateway`.
- **Kerentanan CSWSH Akibat CORS Override (P0-3)**: Konfigurasi decorator gateway saat ini membuka celah keamanan kritis (lihat peringatan di bawah).

> [!WARNING] Implementation Note: Kerentanan P0-3 CSWSH & Ketiadaan Redis Adapter (P2-2)
> 1. **P0-3 (Critical — CSWSH)**: Meskipun `SocketIoAdapter` (`src/core/adapters/socket-io.adapter.ts:47-102`) telah mendefinisikan `allowedOrigins`, baik `ChatGateway` (`src/modules/chat/gateway/chat.gateway.ts:26`) maupun `PaymentGateway` (`src/modules/payment/controller/payment.gateway.ts:22`) mendeklarasikan `cors: { origin: true, credentials: true }`. Baris `L94` & `L105-107` pada `SocketIoAdapter` membiarkan opsi gateway menimpa *allowlist*, sehingga situs pihak ketiga dapat membuka koneksi WebSocket dengan cookie HttpOnly korban. **Remediasi wajib**: hapus blok `cors` dari kedua decorator gateway dan hapus bypass `origin === true` di `SocketIoAdapter`.
> 2. **P2-2 (Single-Instance Only)**: `@socket.io/redis-adapter` belum terpasang; *horizontal scaling* dilarang sebelum adapter Redis diaktifkan.

### Revisit Triggers

- **Segera (Pra-Produksi)**: Perbaikan P0-3 CSWSH pada `SocketIoAdapter`, `ChatGateway`, dan `PaymentGateway`.
- **Saat Scaling > 1 Replica / Pod**: Migrasi `SocketIoAdapter` ke `@socket.io/redis-adapter` dengan *pub/sub* Redis terpisah (lihat [Panduan Scaling WebSocket](../50-guides/refactoring-order-prisma-and-scaling-ws.md)).
- **Saat Gateway WebSocket ke-3 Ditambahkan**: Pertimbangkan pemisahan namespace eksplisit (`/chat`, `/payment`, dll.) agar tidak lagi bergantung pada konvensi query `?orderId`.

---

## 5. Pros and Cons of the Options

| Opsi | Pro | Kontra |
| --- | --- | --- |
| **Opsi 1: Custom Adapter + Shared `/` + `?orderId` Guard (Dipilih)** | Kompatibel dengan Fastify dan klien eksisting; satu koneksi Engine.IO; implementasi cepat. | Terikat konvensi `?orderId`; rawan *middleware bleed* jika ditambah gateway baru; belum multi-instance. |
| **Opsi 2: Namespace Terpisah (`/chat`, `/payment`)** | Isolasi middleware dan auth yang jauh lebih bersih secara alami. | Memerlukan pembaruan serentak di B2C, B2B, dan konfigurasi proxy/klien eksisting (risiko regresi saat fase stabilisasi). |
| **Opsi 3: Pindah ke Express atau Proses WS Terpisah** | `IoAdapter` bawaan bekerja tanpa kode kustom. | Kehilangan keunggulan throughput Fastify atau memecah kembali arsitektur modular monolith. |

---

## 6. Referensi Silang

- [Alur Bisnis: Autentikasi WebSocket & Koeksistensi Namespace](../20-business-flows/websocket-auth-and-namespace-coexistence.md)
- [Panduan Refactor OrderPrisma & Scaling WS Multi-Instance](../50-guides/refactoring-order-prisma-and-scaling-ws.md)
- [Payment Module ADR-0006: Isolasi EventEmitter2 & WebSocket dari Chat](../../payment-module/90-decisions/ADR-0006-eventemitter2-websocket-isolation-from-chat.md)
- [Notification Module ADR-0006: Polling & On-Demand Inbox vs Real-Time Gateway](../../notification-module/90-decisions/ADR-0006-polling-and-on-demand-inbox-vs-realtime-gateway.md)
- [RCA Delivery, Optimistic UI & Unread Sync 2026](../99-history/2026-websocket-delivery-optimistic-ui-and-unread-sync-rca.md)
