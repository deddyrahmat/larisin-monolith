---
title: Alur Push Status Pembayaran Realtime via WebSocket
module: payment-module
doc_type: explanation
status: stable
owner: "@team-payment"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/payment/controller/payment.gateway.ts
  - src/modules/payment/service/payment.service.ts
  - src/core/adapters/socket-io.adapter.ts
  - src/modules/auth/session/socket-auth.service.ts
  - src/modules/auth/session/client-app.ts
  - src/core/auth/portal-policy.ts
  - src/core/ws/ws-ack.ts
---

# Alur Push Status Pembayaran Realtime via WebSocket

## 1. Konteks, Aktor & Prakondisi

- **Tujuan Bisnis**: Mendorong pembaruan status pembayaran (`PAID`, `FAILED`, `EXPIRED`) dan status pengiriman pesanan (`SHIPPED`, `COMPLETED`, `CANCELLED`) secara *real-time* ke browser pembeli (misalnya di halaman `/checkout/waiting` atau daftar pesanan) menggunakan **Socket.IO** dan **`EventEmitter2` in-process** (tanpa Redis Pub/Sub), sehingga antarmuka bereaksi seketika tanpa *short-polling* intensif ke server.
- **Aktor Terlibat**:
  - **Storefront Client (`b2c-storefront`) / Admin Portal (`b2b-portal`)**: Membuka koneksi Socket.IO pada path `/socket.io/`, melakukan subscribe ke room `order:{orderId}` dan/atau `user:{userId}`, serta mendengarkan event push.
  - **SocketIoAdapter**: Adapter kustom yang menempelkan server Socket.IO ke underlying Node.js `http.Server` milik Fastify serta men-cache instance server per path agar dapat dipakai bersama oleh `PaymentGateway` dan `ChatGateway`.
  - **PaymentGateway**: Gateway WebSocket pada namespace default `/` yang mengelola otorisasi room dan meneruskan 5 event `EventEmitter2` ke room klien.
  - **SocketAuthService**: Memverifikasi JWT handshake dari 4 sumber token dengan isolasi ketat antara sesi `b2c-storefront` dan `b2b-portal`.
- **Prakondisi**:
  - Aplikasi monolith berjalan dengan `SocketIoAdapter` pada path `/socket.io/`.
  - Klien memiliki JWT Access Token valid (`typ === 'access'`) dengan audience sesuai aplikasi (`larisin:storefront` untuk `b2c-storefront`, atau `larisin:portal` untuk `b2b-portal`).

---

## 2. Diagram Alur (Sequence Diagram)

```mermaid
sequenceDiagram
    autonumber
    actor Client as Browser (socket.io-client)
    participant Adapter as SocketIoAdapter (Fastify http.Server)
    participant GW as PaymentGateway (Namespace /)
    participant Auth as SocketAuthService
    participant PaySvc as PaymentService & ORDER_CONTRACT
    participant Bus as EventEmitter2 (In-Process)

    rect rgb(240, 248, 255)
        Note over Client,PaySvc: Fase 1 — Handshake & Shared Namespace Routing (/socket.io/)
        Client->>Adapter: Connect /socket.io/?orderId=ord_123 (auth.token / cookie / Bearer)
        Adapter->>GW: handleConnection(socket)
        alt Query orderId Kosong (mis. Koneksi ChatGateway)
            GW-->>GW: return segera (abaikan agar socket chat tidak diputus!)
        else Query orderId Ada
            GW->>Auth: authenticate(socket.handshake)
            Auth-->>GW: SocketPrincipal (userId, role, clientApp)
            GW->>PaySvc: canAccessOrderPayment(orderId, userId, isPlatformAdminOrStaff)
            PaySvc-->>GW: true (cek Payment -> fallback ORDER_CONTRACT)
            GW->>GW: socket.join("order:ord_123") & socket.join("user:usr_1")
        end
    end

    rect rgb(245, 255, 245)
        Note over Client,PaySvc: Fase 2 — Explicit Subscription dengan WsAck
        Client->>GW: emit("subscribeToOrder", { orderId: "ord_123" })
        GW->>PaySvc: canAccessOrderPayment(orderId, userId, isAdmin)
        alt Diizinkan
            GW->>GW: socket.join("order:ord_123")
            GW-->>Client: WsAck { success: true, data: { orderId: "ord_123" } }
        else IDOR Ditolak
            GW-->>Client: WsAck { success: false, error: { code: "FORBIDDEN", ... } }
        end
    end

    rect rgb(255, 250, 240)
        Note over Client,Bus: Fase 3 — Realtime Push via EventEmitter2 (Tanpa Redis Pub/Sub)
        Bus->>GW: @OnEvent('payment.status_updated' / 'payment.success' / 'suborder.*')
        GW-->>Client: emit("payment_status:ord_123") & emit("payment_status") -> room order:ord_123
        GW-->>Client: emit("payment_status") & emit("order_updated") -> room user:usr_1
    end
```

---

## 3. Tahapan Eksekusi & Aturan Bisnis

### 3.1 Berbagi Namespace `/` & Path `/socket.io/` dengan `ChatGateway`

- **Kompatibilitas Fastify (`SocketIoAdapter`)**: `IoAdapter` bawaan NestJS gagal pada Fastify karena `app.getHttpAdapter().getInstance()` mengembalikan instance Fastify (bukan `http.Server`). `SocketIoAdapter` mengambil `fastifyInstance.server` dan men-cache satu instance `Server` per `httpServer:${path}` (`serverCache`).
- **Isolasi Koneksi di `handleConnection`**: Karena `PaymentGateway` dan `ChatGateway` berbagi namespace default `/` pada `/socket.io/`, baris pertama `PaymentGateway.handleConnection()` memeriksa:

```ts
const orderId = (socket.handshake.query?.orderId as string | undefined)?.trim();
if (!orderId) return;
```

Jika `orderId` tidak dikirim pada query handshake, `PaymentGateway` langsung berhenti tanpa memutus koneksi agar socket milik `ChatGateway` tetap berjalan normal.

### 3.2 Autentikasi Handshake 4-Sumber (`SocketAuthService`)

1. **Resolusi `clientApp`**: Jika `handshake.auth?.clientApp === 'b2b-portal'` → `b2b-portal` (`aud: 'larisin:portal'`, prefix cookie `lrs_b2b`), selain itu otomatis `b2c-storefront` (`aud: 'larisin:storefront'`, prefix cookie `lrs_b2c`).
2. **Prioritas Ekstraksi Token (4 Sumber)**:
   1. `handshake.auth.token` (in-memory token — paling disarankan karena tidak muncul di URL/access log).
   2. `handshake.query.token` (query string).
   3. `handshake.headers.authorization` (header `Bearer <token>`).
   4. `handshake.headers.cookie` — **strict app-scoped cookie**: hanya membaca nama access cookie milik `clientApp` tersebut tanpa *cross-app fallback*.
3. **Validasi Token**: Verifikasi JWT dengan `JWT_SECRET`, menolak token kedaluwarsa (`TOKEN_EXPIRED`), menolak `payload.typ !== 'access'` (`INVALID_TOKEN`), dan menolak ketidakcocokan audience (`SESSION_AUDIENCE_MISMATCH`).
4. **Caching Principal**: Hasil `SocketPrincipal` (`{ userId, role, clientApp }`) disimpan di `socket.data.user` agar event subscription berikutnya (`resolveSocketPrincipal`) tidak perlu memverifikasi JWT berulang kali.

### 3.3 Anti-IDOR Room Authorization & Format `WsAck`

- **Akses Room `order:{orderId}` (`PaymentService.canAccessOrderPayment`)**:
  1. Jika `!orderId || !userId` → `false`.
  2. Jika `isAdmin` (`isPlatformAdminOrStaff(principal.role)`) → `true`.
  3. Cek `prisma.payment.findUnique({ where: { orderId }, select: { userId: true } })`: jika ada, kembalikan `payment.userId === userId`.
  4. **Pre-Payment Fallback**: Jika baris `Payment` belum tercipta (klien membuka halaman tunggu sesaat sebelum `/payments/charge` selesai commit), lakukan fallback ke `ORDER_CONTRACT.getOrderById(orderId)` dan kembalikan `Boolean(order && order.userId === userId)`.
- **Handler Subscription Eksplisit & `WsAck`**:
  - `subscribeToOrder` dan alias `join_order_room`: memverifikasi `canAccessOrderPayment`, lalu `socket.join('order:' + orderId)` dan mengembalikan `wsOk({ orderId })` atau `wsFail('VALIDATION_ERROR' | 'UNAUTHORIZED' | 'FORBIDDEN', ...)`.
  - `subscribeToUser`: jika `requestedUserId` kosong, otomatis memakai `principal.userId`. Jika `!isAdmin && requestedUserId !== principal.userId` → `wsFail('FORBIDDEN', ...)`.

### 3.4 Matriks 5 Event `EventEmitter2` (Zero Redis Pub/Sub)

Seluruh broadcast di `PaymentGateway` didorong murni oleh `@OnEvent(...)` dari `EventEmitter2` in-process (tidak ada langganan Redis Pub/Sub `payment_updates`):

| Event `EventEmitter2` | Room Tujuan | Event Socket.IO yang Di-Emit | Bentuk Payload |
|---|---|---|---|
| `payment.status_updated` | `order:{orderId}` | `payment_status:{orderId}` dan `payment_status` | `{ orderId, status }` |
| `payment.status_updated` | `user:{userId}` | `payment_status` dan `order_updated` | `{ orderId, status }` / `{ orderId, status, type: 'PAYMENT' }` |
| `payment.success` | `order:{orderId}` | `payment_status:{orderId}` dan `payment_status` | `{ orderId, status: 'PAID' }` |
| `payment.success` | `user:{userId}` | `payment_status` dan `order_updated` | `{ orderId, status: 'PAID' }` / `{ orderId, status: 'PAID', type: 'PAYMENT_SUCCESS' }` |
| `suborder.shipped` | `user:{userId}` | `order_updated` | `{ orderId, status: 'SHIPPED', trackingNumber, type: 'SHIPPING' }` |
| `suborder.completed` | `user:{userId}` | `order_updated` | `{ orderId, status: 'COMPLETED', type: 'COMPLETION' }` |
| `suborder.cancelled` | `user:{userId}` | `order_updated` | `{ orderId, status: 'CANCELLED', type: 'CANCELLATION' }` |

### 3.5 Contoh Integrasi Klien TypeScript (`socket.io-client`)

```ts
import { io } from 'socket.io-client';

const orderId = 'ord_parent_20261124_01';
let isPaidHandled = false;

const socket = io('http://localhost:8010', {
  path: '/socket.io/',
  transports: ['websocket', 'polling'],
  withCredentials: true,
  query: { orderId },
  auth: {
    clientApp: 'b2c-storefront',
    token: accessToken,
  },
});

socket.on('connect', () => {
  socket.emit('subscribeToOrder', { orderId }, (ack: { success: boolean; error?: { code: string; message: string } }) => {
    if (!ack?.success) {
      console.warn('Gagal subscribe room order:', ack?.error);
    }
  });
});

// Wajib idempoten karena server dapat mengirim broadcast PAID lebih dari 1 kali
socket.on(`payment_status:${orderId}`, (payload: { orderId: string; status: string }) => {
  if (payload.status === 'PAID' && !isPaidHandled) {
    isPaidHandled = true;
    window.location.href = `/payment/success?orderId=${encodeURIComponent(orderId)}`;
  }
});
```

> [!WARNING] Implementation Note
> Terdapat 4 temuan teknis aktual pada implementasi WebSocket yang wajib diwaspadai:
>
> 1. **Double (Hingga Triple) Broadcast saat Pembayaran Lunas**: Saat `PaymentReconciliationService` mengubah status ke `PAID`, ia memancarkan `payment.status_updated` (broadcast #1) dan `payment.success` (broadcast #2). Selanjutnya `OrderEventHandler` memanggil `ParentOrderService.markParentOrderAsPaid()` yang kembali memancarkan `payment.success` kedua (broadcast #3). Klien **WAJIB** menerapkan guard idempotensi (mis. flag `isPaidHandled`) agar tidak menjalankan redirect atau notifikasi UI berulang kali.
> 2. **CORS Wildcard Override `origin: true` pada Shared Socket.IO Server**: Dekorator `@WebSocketGateway({ cors: { origin: true, credentials: true }, path: '/socket.io/' })` dideklarasikan pada **KEDUA gateway**: `PaymentGateway` (baris 22) **DAN** `ChatGateway` (baris 26). Hal ini menyebabkan `SocketIoAdapter` (baris 94 dan 105–107) menyebarkan `...options.cors` yang **menimpa daftar whitelist `allowedOrigins` menjadi `origin: true` dengan `credentials: true`**. Karena server `/socket.io/` di-cache dan dipakai bersama, *hardening* anti-CSWSH di produksi wajib menghapus `cors: { origin: true, credentials: true }` dari **kedua gateway** sekaligus (lihat [WebSocket Auth & Namespace Coexistence](../../chat-module/20-business-flows/websocket-auth-and-namespace-coexistence.md) dan [Chat Security Controls](../../chat-module/40-security/security-controls.md)).
> 3. **Bypass RBAC Granular oleh `isPlatformAdminOrStaff`**: `PaymentGateway` (baris 163, 236, 267) hanya memeriksa `isPlatformAdminOrStaff(principal.role)` — seluruh peran internal non-customer/vendor (seperti `MARKETING`, `CS`, atau `STAFF_PROMO`) otomatis diizinkan subscribe ke room `order:{orderId}` dan `user:{userId}` tanpa memeriksa permission `payment:read`.
> 4. **Keterbatasan Single-Process `EventEmitter2`**: Karena tidak menggunakan `@socket.io/redis-adapter` maupun Redis Pub/Sub, arsitektur push saat ini hanya efektif pada deployment single-instance monolith. Jika backend di-scale ke beberapa replica/pod, webhook yang masuk ke instance A tidak akan sampai ke browser yang terhubung ke instance B; klien harus tetap mengandalkan fallback [Buyer Active Reconciliation](./payin-webhook-and-active-reconciliation.md) (`GET /api/v1/payments/:orderId/status`).

---

## 4. Matriks Edge Cases, Kegagalan & Rollback

| Skenario / Edge Case | Perilaku Sistem | Respons / Aksi Socket | Dampak / Rollback |
|---|---|---|---|
| Klien connect ke `/socket.io/` tanpa `query.orderId` | `PaymentGateway.handleConnection` langsung `return` | Koneksi tidak diputus (diteruskan ke `ChatGateway` atau menunggu `subscribeToOrder`) | Mencegah konflik dengan fitur Chat |
| Handshake membawa `query.orderId` tetapi JWT tidak ada / expired / audience salah | `SocketAuthService.authenticate` melempar `SocketAuthError` | `socket.disconnect(true)` + log warning | Tidak diizinkan masuk room mana pun |
| Handshake membawa `query.orderId` milik pengguna lain (IDOR) | `canAccessOrderPayment` mengembalikan `false` | `socket.disconnect(true)` + log `[PaymentWS] Blocked unauthorized room join` | Privasi transaksi terjaga |
| Klien connect sebelum baris `Payment` selesai ditulis DB | `canAccessOrderPayment` fallback ke `ORDER_CONTRACT.getOrderById(orderId)` | Diizinkan join `order:{orderId}` jika `order.userId === principal.userId` | Menghilangkan race condition di halaman tunggu |
| `subscribeToOrder` / `join_order_room` tanpa `orderId` | Ditolak sebelum cek autentikasi | `WsAck` `VALIDATION_ERROR` | Tidak ada perubahan room |
| `subscribeToOrder` atau `subscribeToUser` oleh user tak terautentikasi | `resolveSocketPrincipal` mengembalikan `null` | `WsAck` `UNAUTHORIZED` | Tidak join room |
| `subscribeToUser` dengan `userId` milik user lain (non-admin) | Ditolak cek `!isAdmin && requestedUserId !== principal.userId` | `WsAck` `FORBIDDEN` | Log warning cross-user room IDOR |
| Klien terputus (offline) tepat saat webhook `settlement` masuk | Broadcast tidak tersimpan (*fire-and-forget*) | Saat reconnect, klien wajib memanggil `GET /api/v1/payments/:orderId/status` | Sinkronisasi pulih via Active Reconciliation |

---

## 5. Concurrency & Race Conditions

- **Multi-Tab Browser pada Pengguna yang Sama**: Socket.IO mendukung banyak `socket.id` di dalam satu room `order:{orderId}` dan `user:{userId}`. Ketika `payment.success` tiba, seluruh tab terbuka milik pembeli menerima event secara paralel.
- **Race antara Pembukaan Waiting Room dan Pembuatan Row `Payment`**: Diselesaikan oleh mekanisme fallback `ORDER_CONTRACT.getOrderById(orderId)` di `PaymentService.canAccessOrderPayment()` sehingga klien tidak mengalami false-positive `disconnect` walaupun `POST /payments/charge` masih diproses.
- **Duplicate Push Events**: Seperti dijelaskan pada *Implementation Note #1*, kombinasi `payment.status_updated` + 2x `payment.success` membuat klien hampir selalu menerima beberapa frame `PAID` secara berdekatan.

---

## 6. Observability, Audit & Domain Events

- **Audit Log**: Aksi koneksi/room tidak ditulis ke PostgreSQL; seluruh insiden otorisasi dicatat pada log aplikasi dengan prefiks `[PaymentWS]` (`Blocked unauthorized room join`, `Blocked cross-user room IDOR`, `Blocked order room IDOR`).
- **Domain Events**: `PaymentGateway` adalah murni *consumer* (tidak memancarkan event `EventEmitter2` baru). Ia mendengarkan 5 event: `payment.status_updated`, `payment.success`, `suborder.shipped`, `suborder.completed`, dan `suborder.cancelled`.
- **Sinyal Monitoring Produksi**:
  - Pantau lonjakan `[PaymentWS] Connection authentication failed` (indikasi ketidakcocokan `clientApp` / `SESSION_AUDIENCE_MISMATCH` atau token expired di frontend).
  - Pantau log `[PaymentWS] Blocked ... IDOR` sebagai indikator percobaan enumerasi `orderId` / `userId`.
  - Pantau metrik jumlah koneksi aktif Socket.IO pada path `/socket.io/` (dibagi bersama `ChatGateway`).

---

## 7. Referensi Silang

- Pemicu utama event `payment.status_updated` & `payment.success`: [Webhook Pay-In & Rekonsiliasi Aktif](./payin-webhook-and-active-reconciliation.md)
- Alur checkout sebelum masuk halaman tunggu: [Checkout Midtrans Snap & Idempotent Charge](./snap-checkout-and-idempotent-charge.md)
- Pemicu event `suborder.shipped`, `suborder.completed`, `suborder.cancelled`: [Order State Machine & Fulfillment](../../order-module/20-business-flows/order-state-machine-and-fulfillment.md)
- Kontrak API & kode error: [API Reference](../30-api-reference/README.md) dan [Error Codes](../30-api-reference/error-codes.md)
