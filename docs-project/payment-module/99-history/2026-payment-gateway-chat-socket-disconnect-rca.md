---
title: "Record Histori: RCA & Perbaikan PaymentGateway Memutus Koneksi Socket ChatGateway"
module: payment-module
doc_type: history
status: resolved
owner: "@team-payment"
incident_date: 2026-10-18
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/payment/controller/payment.gateway.ts
  - src/modules/auth/session/socket-auth.service.ts
  - src/core/adapters/socket-io.adapter.ts
  - src/core/ws/ws-ack.ts
supersedes:
  - docs/fix-plans/chat-fix/file.md
---

# Record Histori: RCA & Perbaikan `PaymentGateway` Memutus Koneksi Socket `ChatGateway`

## 1. Ringkasan Eksekutif & Kronologi

- **Tanggal Insiden**: Oktober 2026
- **Status**: Selesai (*Resolved*) — dengan 2 catatan hardening lanjutan di backlog (CORS wildcard & double emit)
- **Ringkasan**: Fitur obrolan dua arah B2C ↔ B2B (*Chat Module*) mengalami kegagalan total di mana setiap koneksi Socket.IO baru langsung terputus seketika (*immediate disconnect*) dan pesan tidak pernah terkirim maupun tampil di layar. Investigasi forensik mengungkap bahwa **`PaymentGateway`** — yang berbagi namespace default `/` dan path `/socket.io/` dengan `ChatGateway` — mencegat seluruh handshake masuk, mencoba memvalidasi cookie `access_token` bergaya `RS256` lama, lalu mengeksekusi `socket.disconnect(true)` pada semua koneksi chat yang membawa cookie `HS256` (`lrs_b2c_at` / `lrs_b2b_at`).

---

## 2. Analisis Akar Masalah (Root Cause Analysis)

Diagram berikut merangkum rantai kegagalan lintas-modul yang ditemukan dalam audit (`docs/fix-plans/chat-fix/file.md`):

```mermaid
flowchart TD
    Client["Browser B2C / B2B Chat (Cookie lrs_b2c_at / lrs_b2b_at HS256)"] --> SharedNS["Socket.IO Shared Namespace '/' (/socket.io/)"]
    SharedNS --> ChatGW["ChatGateway.handleConnection()"]
    SharedNS --> PayGW["PaymentGateway.handleConnection() (Lama)"]
    PayGW --> CheckOld["Cek cookie 'access_token' & verify RS256"]
    CheckOld -- "Tidak Ditemukan / Algoritma Tidak Cocok" --> Kill["socket.disconnect(true)"]
    Kill --> Impact["Koneksi Chat B2C & B2B Putus Seketika!"]
```

Tiga akar masalah di sisi `PaymentGateway`:

1. **Shared Namespace Tanpa Filter Koneksi**: `PaymentGateway` dan `ChatGateway` sama-sama terdaftar pada namespace default `/` di atas satu instance `Socket.IO` yang dikelola `SocketIoAdapter`. NestJS memanggil `handleConnection(socket)` pada **semua** gateway yang terikat pada namespace `/` untuk setiap koneksi masuk.
2. **Ketidakcocokan Skema Autentikasi Lama (`RS256` `access_token`) vs Baru (`HS256` `lrs_b2c_at`/`lrs_b2b_at`)**: `PaymentGateway` masih memakai logika verifikasi JWT lama dari era microservice (`access_token` dengan `RS256`), sedangkan sistem sesi monolith baru menerbitkan cookie terisolasi per aplikasi (`lrs_b2c_at` untuk `b2c-storefront` dan `lrs_b2b_at` untuk `b2b-portal`) yang ditandatangani dengan `HS256` (`JWT_SECRET`).
3. **Terminasi Destruktif Global**: Begitu verifikasi gagal pada koneksi yang sebenarnya ditujukan untuk chat, `PaymentGateway` langsung memanggil `socket.disconnect(true)` sehingga mematikan transport TCP/WebSocket yang dipakai bersama oleh `ChatGateway`.

---

## 3. Solusi yang Diterapkan

1. **Guard Isolasi Koneksi pada `PaymentGateway.handleConnection`**:
   - Menambahkan penjagaan eksplisit di baris awal `handleConnection` (`src/modules/payment/controller/payment.gateway.ts`):

     ```ts
     const orderId = (socket.handshake.query?.orderId as string | undefined)?.trim();
     if (!orderId) return;
     ```

   - Koneksi yang tidak membawa query `orderId` (termasuk seluruh koneksi `ChatGateway` dan koneksi lazy-subscribe) dibiarkan lewat tanpa pernah di-disconnect oleh `PaymentGateway`.
2. **Migrasi Autentikasi ke `SocketAuthService` Terpadu**:
   - Mengganti verifikasi manual `RS256` dengan `SocketAuthService.authenticate(socket.handshake)` yang mendukung `auth.token`, `query.token`, header `Authorization: Bearer`, serta ekstraksi cookie ketat per `clientApp` (`lrs_b2c_at` / `lrs_b2b_at` dan varian `__Host-*` di produksi) beserta validasi `typ === 'access'` dan `aud`.
3. **Penambahan Anti-IDOR & Standar `WsAck` pada Subscribe Eksplisit**:
   - Untuk halaman tanpa `query.orderId` (seperti `/account/orders`), klien memanggil `subscribeToOrder`, `join_order_room`, atau `subscribeToUser` yang mengautentikasi socket secara *on-demand* (`resolveSocketPrincipal`), memverifikasi kepemilikan via `paymentService.canAccessOrderPayment` atau pencocokan `principal.userId`, dan membalas dengan amplop standar `WsAck` (`wsOk` / `wsFail`).

> [!WARNING] Implementation Note
> Dua *residual technical debt* di `PaymentGateway` masih tersisa di kode aktual pasca-perbaikan insiden ini:
>
> 1. **CORS Wildcard Override**: `@WebSocketGateway({ cors: { origin: true, credentials: true }, path: '/socket.io/' })` dideklarasikan pada **kedua gateway** — `PaymentGateway` (L22) **dan** `ChatGateway` (L26) — sehingga menyebabkan `SocketIoAdapter` mengizinkan semua origin di path `/socket.io/`. Hardening lanjutan diperlukan untuk menghapus `cors: { origin: true, credentials: true }` dari **keduanya** agar whitelist ketat `SocketIoAdapter` aktif di produksi (lihat [Chat WebSocket Gateway](../../chat-module/30-api-reference/websocket-gateway.md)).
> 2. **Double Broadcast pada Pelunasan**: Karena `PaymentGateway` mendengarkan `payment.status_updated` sekaligus `payment.success`, event `PAID` dipancarkan dua kali ke klien.

---

## 4. Tautan Dokumen Spesifikasi yang Berlaku

- Referensi WebSocket Gateway: [../30-api-reference/websocket-gateway.md](../30-api-reference/websocket-gateway.md)
- Panduan Integrasi B2C Snap & WebSocket: [../60-frontend-integration/b2c-midtrans-snap-and-websocket-ux.md](../60-frontend-integration/b2c-midtrans-snap-and-websocket-ux.md)
- Keputusan Arsitektur EventEmitter2 & Isolasi WebSocket: [../90-decisions/ADR-0006-eventemitter2-websocket-isolation-from-chat.md](../90-decisions/ADR-0006-eventemitter2-websocket-isolation-from-chat.md)
