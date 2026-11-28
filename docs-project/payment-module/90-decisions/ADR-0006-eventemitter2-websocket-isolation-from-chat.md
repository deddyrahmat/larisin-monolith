---
title: "ADR-0006: Penggantian Redis Pub/Sub dengan EventEmitter2 & Isolasi PaymentGateway pada Shared Namespace"
module: payment-module
doc_type: adr
status: accepted
owner: "@team-payment"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/payment/controller/payment.gateway.ts
  - src/modules/payment/service/payment-reconciliation.service.ts
  - src/modules/auth/session/socket-auth.service.ts
  - src/core/adapters/socket-io.adapter.ts
  - src/core/ws/ws-ack.ts
---

# ADR-0006: Penggantian Redis Pub/Sub dengan `EventEmitter2` & Isolasi `PaymentGateway` pada Shared Namespace `/`

## Context and Problem Statement

Saat `payment-service` masih beroperasi sebagai microservice terpisah, `PaymentGateway` berlangganan (*subscribe*) ke channel Redis Pub/Sub `payment_updates` agar pembaruan status dari proses webhook dapat diteruskan ke koneksi WebSocket browser.

Setelah migrasi ke **Larisin Modular Monolith**, muncul dua persoalan teknis:

1. **Overhead Koneksi Redis Pub/Sub yang Tidak Diperlukan di Single Monolith**: Webhook, Order, dan WebSocket kini berjalan dalam satu proses Node.js. Mempertahankan koneksi subscriber Redis khusus (`payment_updates`) menambah hop jaringan TCP/IP, risiko *desync* koneksi subscriber, dan kompleksitas infrastruktur.
2. **Konflik Koneksi di Shared Namespace `/` dengan `ChatGateway`**: Baik `PaymentGateway` maupun `ChatGateway` menggunakan `@WebSocketGateway` pada namespace default `/` dan path `/socket.io/`. Pada implementasi awal pasca-migrasi, `PaymentGateway.handleConnection` memverifikasi setiap socket baru memakai cookie `RS256` lama (`access_token`) dan langsung memanggil `socket.disconnect(true)` bila gagal — sehingga **seluruh koneksi `ChatGateway` ikut diputus seketika**.

---

## Decision Drivers

- **Efisiensi Transport In-Process**: Menghilangkan hop Redis Pub/Sub yang tidak perlu pada arsitektur monolith proses tunggal.
- **Zero Interference dengan `ChatGateway`**: Koneksi WebSocket chat di namespace `/` tidak boleh pernah diintervensi atau diputus oleh `PaymentGateway`.
- **Anti-IDOR & Autentikasi Terpadu**: Seluruh langganan room `order:{orderId}` dan `user:{userId}` wajib melewati `SocketAuthService` (memvalidasi cookie `lrs_b2c_at`/`lrs_b2b_at` & klaim `aud`) serta validasi kepemilikan order/user.
- **Backward Compatibility Klien**: Klien B2C tetap dapat terhubung ke path `/socket.io/` tanpa merombak konfigurasi proxy reverse atau banyak namespace.

---

## Considered Options

- **Opsi 1 — Mempertahankan Redis Pub/Sub `payment_updates` + Memindah `PaymentGateway` ke Namespace `/payment`**: Menjaga arsitektur lama microservice dan mengubah URL socket di seluruh klien.
- **Opsi 2 — Menggunakan `@OnEvent` (`EventEmitter2`) + Isolasi Guard pada Shared Namespace `/` (`if (!orderId) return`)**: Mengganti Redis Pub/Sub dengan listener `EventEmitter2` in-process, menyatukan autentikasi ke `SocketAuthService`, dan membatasi `handleConnection` agar hanya memproses koneksi yang membawa `handshake.query.orderId`, sementara halaman non-checkout memakai event eksplisit `subscribeToOrder`/`subscribeToUser` berbalas `WsAck`.

---

## Decision Outcome

Opsi terpilih: **Opsi 2 — Menggunakan `@OnEvent` (`EventEmitter2`) + Isolasi Guard pada Shared Namespace `/`**.

Mekanisme yang berjalan pada `src/modules/payment/controller/payment.gateway.ts`:

1. **Event-Driven In-Process (Zero Redis Pub/Sub)**: `PaymentGateway` mendengarkan 5 event `EventEmitter2`:
   - `@OnEvent('payment.status_updated')` → emit `payment_status:${orderId}`, `payment_status`, dan `order_updated` (`type: 'PAYMENT'`).
   - `@OnEvent('payment.success')` → emit `payment_status:${orderId}`, `payment_status`, dan `order_updated` (`type: 'PAYMENT_SUCCESS'`).
   - `@OnEvent('suborder.shipped')`, `@OnEvent('suborder.completed')`, `@OnEvent('suborder.cancelled')` → emit `order_updated` ke room `user:{userId}`.
2. **Isolasi `handleConnection` terhadap `ChatGateway`**:
   - Baris awal `handleConnection` memeriksa `const orderId = (socket.handshake.query?.orderId as string | undefined)?.trim(); if (!orderId) return;`.
   - Koneksi milik `ChatGateway` (yang tidak mengirim `query.orderId`) dilewati secara aman tanpa disentuh maupun di-disconnect.
3. **Autentikasi Terpadu & Anti-IDOR**:
   - Memakai `SocketAuthService.authenticate(socket.handshake)` (HS256 + audience check + app-specific cookie) menggantikan verifikasi RS256 lama.
   - Akses ke `order:{orderId}` wajib lolos `paymentService.canAccessOrderPayment(orderId, principal.userId, isAdmin)` (dengan fallback cek `ORDER_CONTRACT.getOrderById` bila baris `Payment` belum dibuat).
   - Akses ke `user:{userId}` via `subscribeToUser` menolak cross-user IDOR (`!isAdmin && requestedUserId !== principal.userId` → `wsFail('FORBIDDEN', ...)`).

### Positive Consequences

- Memulihkan stabilitas penuh fitur chat B2C ↔ B2B yang berbagi server Socket.IO dengan `PaymentGateway`.
- Menghilangkan ketergantungan koneksi subscriber Redis khusus untuk notifikasi pembayaran *real-time* (mengurangi latensi broadcast ke < 1 ms in-process).
- Menyatukan standar respons ACK WebSocket melalui `wsOk`/`wsFail` (`WsAck<T>`) dan menutup celah IDOR room pembayaran.

### Negative Consequences

> [!WARNING] Implementation Note
> Keputusan ini memiliki **tiga konsekuensi negatif dan temuan aktual di kode berjalan** yang wajib diantisipasi:
>
> 1. **Keterbatasan Skalabilitas Horizontal (Single-Instance Only)**: Karena menggunakan `EventEmitter2` in-memory tanpa `@socket.io/redis-adapter`, jika `larisin-monolith` dijalankan pada lebih dari 1 replika container di belakang load balancer, webhook Midtrans yang mendarat di Instance A tidak akan membroadcast ke browser pembeli yang terhubung via WebSocket di Instance B. **Revisit Trigger**: Sebelum mengaktifkan *horizontal autoscaling* (> 1 replika), pasang `@socket.io/redis-adapter` di `SocketIoAdapter`.
> 2. **CORS Wildcard Override pada Shared `/socket.io/`**: Dekorator `@WebSocketGateway({ cors: { origin: true, credentials: true }, path: '/socket.io/' })` dideklarasikan pada **kedua gateway** — `PaymentGateway` (baris 22) **dan** `ChatGateway` (baris 26) — sehingga menimpa whitelist `allowedOrigins` di `SocketIoAdapter` karena adapter memprioritaskan `(options?.cors as any)?.origin === true` serta men-spread `...options.cors` pada instance Socket.IO tunggal yang dipakai bersama. Di produksi, deklarasi `cors: { origin: true, credentials: true }` wajib dihapus dari **kedua** `PaymentGateway` dan `ChatGateway` agar whitelist ketat `SocketIoAdapter` berlaku penuh (lihat [ADR-0002 Chat Module](../../chat-module/90-decisions/ADR-0002-shared-socketio-namespace-and-fastify-adapter.md) & [Chat WebSocket Gateway](../../chat-module/30-api-reference/websocket-gateway.md)).
> 3. **Double Broadcast pada Status `PAID`**: Saat transaksi menjadi `PAID`, `PaymentReconciliationService` memancarkan baik `payment.status_updated` (`status: 'PAID'`) maupun `payment.success`. Karena `PaymentGateway` memasang handler pada kedua event tersebut dan keduanya meng-emit `payment_status:${orderId}`, `payment_status`, dan `order_updated`, klien menerima duplikat event untuk setiap pelunasan. Frontend wajib menerapkan deduplikasi idempoten (lihat [b2c-midtrans-snap-and-websocket-ux.md](../60-frontend-integration/b2c-midtrans-snap-and-websocket-ux.md)).

---

## Pros and Cons of the Options

### Opsi 1: Mempertahankan Redis Pub/Sub `payment_updates` + Memindah `PaymentGateway` ke Namespace `/payment`

- **Good**, karena sejak awal siap multi-instance dan isolasi namespace benar-benar terpisah secara fisik dari `ChatGateway`.
- **Bad**, karena mengharuskan modifikasi URL socket di klien B2C/B2B, mempertahankan *overhead* koneksi subscriber Redis saat monolith masih berjalan 1 replika, dan tidak otomatis menyederhanakan langganan `order_updated` yang juga berasal dari `OrderModule`.

### Opsi 2: Menggunakan `@OnEvent` (`EventEmitter2`) + Isolasi Guard pada Shared Namespace `/`

- **Good**, karena langsung menyatu dengan event bus monolith (`OrderModule` + `PaymentModule`), nol *breaking change* URL klien, dan segera memulihkan koneksi chat yang terputus.
- **Bad**, karena membutuhkan penambahan Redis Adapter saat scaling horizontal dan disiplin agar opsi `@WebSocketGateway` tidak menimpa kebijakan CORS global `SocketIoAdapter`.
