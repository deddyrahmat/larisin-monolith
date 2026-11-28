---
title: "WebSocket Gateway Reference — PaymentGateway"
module: payment-module
doc_type: api-reference
status: active
owner: backend-payment-team
last_reviewed: 2026-11-24
source_of_truth:
  - src/main.ts
  - src/core/adapters/socket-io.adapter.ts
  - src/core/ws/ws-ack.ts
  - src/core/exceptions/GlobalExceptionFilter.ts
  - src/modules/auth/session/socket-auth.service.ts
  - src/modules/auth/session/client-app.ts
  - src/modules/auth/session/auth-cookie.service.ts
  - src/modules/payment/controller/payment.gateway.ts
  - src/modules/payment/service/payment.service.ts
---

# WebSocket Gateway Reference — PaymentGateway

`PaymentGateway` (`src/modules/payment/controller/payment.gateway.ts`) menyediakan kanal real-time berbasis **Socket.IO** agar storefront dan portal dapat menerima perubahan status pembayaran maupun status pengiriman pesanan secara instan tanpa polling agresif.

Gateway ini **tidak menggunakan Redis Pub/Sub**; seluruh siaran berasal dari internal **NestJS `EventEmitter2`** (`@OnEvent(...)`) yang berjalan di dalam proses Larisin Monolith.

## Konfigurasi Koneksi Socket.IO

| Properti | Nilai Aktual di Kode | Sumber |
| --- | --- | --- |
| Endpoint Path | `/socket.io/` | `@WebSocketGateway({ path: '/socket.io/' })` |
| Namespace | `/` (default namespace — berbagi server Socket.IO dengan `ChatGateway` melalui `SocketIoAdapter.serverCache`) | `src/core/adapters/socket-io.adapter.ts` |
| Base URL (Dev) | `http://localhost:8010` (mengikuti `PORT=8010`, fallback `8000`) | `src/main.ts` |
| Transports | `['polling', 'websocket']` | `payment.gateway.ts` & `socket-io.adapter.ts` |
| Engine.IO v3 Compat | `allowEIO3: true` | `socket-io.adapter.ts` |
| CORS Gateway Decorator | `cors: { origin: true, credentials: true }` | `payment.gateway.ts` baris 22 |

> [!WARNING] Implementation Note
> `PaymentGateway` mendeklarasikan `@WebSocketGateway({ cors: { origin: true, credentials: true } })`, dan `SocketIoAdapter.createIOServer()` menggabungkan `...options.cors` di atas callback whitelist origin serta mengizinkan `(options?.cors as any)?.origin === true`. Karena `SocketIoAdapter` meng-cache instance `Server` per `httpServer:/socket.io/`, pengaturan **`origin: true` me-wildcard CORS WebSocket pada shared `/socket.io/`** untuk seluruh gateway yang berbagi path tersebut (termasuk di production) jika `PaymentGateway` diinisialisasi terlebih dahulu atau menimpa opsi server.

---

## Autentikasi Handshake (`SocketAuthService`)

Setiap koneksi atau subscribe room diautentikasi oleh `SocketAuthService.authenticate(socket.handshake)`.

### Penentuan `clientApp` & Audience

- Nilai `clientApp` diambil dari `handshake.auth?.clientApp`:
  - `'b2b-portal'` → mengharapkan JWT `aud: 'larisin:portal'`, cookie prefix `lrs_b2b` (production: `__Host-lrs_b2b_at`, non-production: `lrs_b2b_at`).
  - Selain `'b2b-portal'` (termasuk kosong) → default `'b2c-storefront'` → mengharapkan JWT `aud: 'larisin:storefront'`, cookie prefix `lrs_b2c` (production: `__Host-lrs_b2c_at`, non-production: `lrs_b2c_at`).
- Jika token memiliki claim `typ` selain `'access'` → ditolak (`INVALID_TOKEN`).
- Jika claim `aud` tidak cocok dengan `clientApp` → ditolak (`SESSION_AUDIENCE_MISMATCH`).

### 4 Sumber Ekstraksi JWT (Urutan Prioritas)

`SocketAuthService.extractToken()` mencari token secara berurutan dan mengambil sumber pertama yang ditemukan:

| Prioritas | Sumber di Handshake | Contoh |
| --- | --- | --- |
| 1 | `handshake.auth.token` (in-memory auth payload — **direkomendasikan**) | `io(url, { auth: { token, clientApp: 'b2c-storefront' } })` |
| 2 | `handshake.query.token` (query string) | `io(url, { query: { token } })` |
| 3 | `handshake.headers.authorization` (Bearer header) | `Authorization: Bearer <token>` |
| 4 | `handshake.headers.cookie` (hanya cookie akses milik `clientApp` terkait — tanpa cross-app fallback) | `lrs_b2c_at=<token>` atau `__Host-lrs_b2c_at=<token>` |

### Guard `handleConnection(socket)` (Shared Namespace Protection)

Karena `PaymentGateway` berbagi default namespace `/` dengan `ChatGateway`:

1. `handleConnection()` memeriksa `const orderId = (socket.handshake.query?.orderId as string | undefined)?.trim()`.
2. **Jika `query.orderId` tidak dikirim**, `handleConnection()` langsung `return` tanpa men-disconnect socket (agar koneksi `ChatGateway` atau client yang baru akan subscribe belakangan via `subscribeToUser` / `subscribeToOrder` tetap hidup).
3. **Jika `query.orderId` dikirim**:
   - Menjalankan `socketAuthService.authenticate(socket.handshake)`. Jika gagal → `socket.disconnect(true)`.
   - Menjalankan pengecekan otorisasi `paymentService.canAccessOrderPayment(orderId, principal.userId, isPlatformAdminOrStaff(principal.role))`:
     - Admin/staff platform → selalu `true`.
     - Jika baris `Payment` sudah ada di DB → wajib `payment.userId === principal.userId`.
     - Fallback jika user masuk halaman waiting room sebelum baris `Payment` dibuat → mengecek `ORDER_CONTRACT.getOrderById(orderId)` dan memastikan `order.userId === principal.userId`.
   - Jika tidak diizinkan → mencatat warning IDOR lalu `socket.disconnect(true)`.
   - Jika lolos → otomatis `socket.join('order:' + orderId)` dan `socket.join('user:' + principal.userId)`.

---

## Standar ACK Envelope (`WsAck`)

Seluruh `@SubscribeMessage(...)` pada `PaymentGateway` mengembalikan `WsAck<T>` dari `src/core/ws/ws-ack.ts` (di-bypass dari `ResponseInterceptor` HTTP):

```json
// Sukses (wsOk)
{
  "success": true,
  "data": { "orderId": "po_01j9abc123" }
}
```

```json
// Gagal (wsFail)
{
  "success": false,
  "error": {
    "code": "FORBIDDEN",
    "message": "Anda tidak memiliki akses ke pesanan ini"
  }
}
```

Jika terjadi unhandled exception pada handler WS, `GlobalExceptionFilter` (cabang `host.getType() === 'ws'`) memanggil ACK callback dengan format `{ success: false, error: { code, message, details? } }` dan sekaligus memancarkan event `'exception'` ke client tersebut.

---

## Client → Server Events (`@SubscribeMessage`)

| Event | Payload Input | Otorisasi & Room Target | ACK Sukses (`wsOk`) | Kemungkinan Error (`wsFail`) |
| --- | --- | --- | --- | --- |
| `subscribeToOrder` | `{ orderId: string }` atau `string` | Memvalidasi `resolveSocketPrincipal()` lalu `canAccessOrderPayment(orderId, userId, isAdmin)`. Join room `order:{orderId}` | `{ "success": true, "data": { "orderId": "po_01j9abc123" } }` | `VALIDATION_ERROR`, `UNAUTHORIZED`, `FORBIDDEN` |
| `join_order_room` | `{ orderId: string }` atau `string` | Alias identik dengan `subscribeToOrder` (memanggil helper `subscribeSocketToOrder` yang sama). Join room `order:{orderId}` | `{ "success": true, "data": { "orderId": "po_01j9abc123" } }` | `VALIDATION_ERROR`, `UNAUTHORIZED`, `FORBIDDEN` |
| `subscribeToUser` | `{ userId?: string }` atau `string` (jika kosong otomatis memakai `principal.userId`) | Memvalidasi `resolveSocketPrincipal()`. Non-admin hanya boleh subscribe `userId` miliknya sendiri (anti-IDOR). Join room `user:{userId}` | `{ "success": true, "data": { "userId": "usr_01xyz" } }` | `UNAUTHORIZED`, `VALIDATION_ERROR`, `FORBIDDEN` |

---

## Server → Client Events

### 1. `payment_status:{orderId}` dan `payment_status`

Dipancarkan saat internal event `payment.status_updated` atau `payment.success` diterima oleh `PaymentGateway`:

| Event Name | Target Room | Payload JSON | Pemicu Internal |
| --- | --- | --- | --- |
| `payment_status:{orderId}` | `order:{orderId}` | `{ "orderId": "po_01j9abc123", "status": "PAID" }` | `payment.status_updated`, `payment.success` |
| `payment_status` | `order:{orderId}` dan `user:{userId}` (jika `userId` ada) | `{ "orderId": "po_01j9abc123", "status": "PAID" }` | `payment.status_updated`, `payment.success` |

### 2. `order_updated` (5 Varian Payload)

Seluruh varian dikirim ke room `user:{userId}` (hanya jika `userId` tersedia pada payload event internal):

| # | `type` | `status` | Field Tambahan | Event Internal Pemicu |
| --- | --- | --- | --- | --- |
| 1 | `'PAYMENT'` | Nilai `PaymentStatus` (`PENDING`, `PAID`, `FAILED`, `EXPIRED`, `REFUNDED`) | — | `payment.status_updated` |
| 2 | `'PAYMENT_SUCCESS'` | `'PAID'` | — | `payment.success` |
| 3 | `'SHIPPING'` | `'SHIPPED'` | `trackingNumber?: string` | `suborder.shipped` |
| 4 | `'COMPLETION'` | `'COMPLETED'` | — | `suborder.completed` |
| 5 | `'CANCELLATION'` | `'CANCELLED'` | — | `suborder.cancelled` |

Contoh payload `order_updated` untuk varian `SHIPPING`:

```json
{
  "orderId": "so_01j9sub456",
  "status": "SHIPPED",
  "trackingNumber": "JP1234567890",
  "type": "SHIPPING"
}
```

> [!WARNING] Implementation Note
> **Double WebSocket Broadcast Saat Transaksi Menjadi `PAID`**: Saat `PaymentReconciliationService.reconcilePaymentStatus()` memfinalisasi pembayaran ke `PAID`, ia memancarkan **`payment.status_updated`** lalu segera memancarkan **`payment.success`**. `PaymentGateway` mendaftarkan listener untuk **keduanya**, sehingga client yang bergabung di `order:{orderId}` dan `user:{userId}` akan menerima:
> - `2x` event `payment_status:{orderId}` (`status: 'PAID'`),
> - hingga `4x` event `payment_status` (`2x` dari `order:{orderId}` + `2x` dari `user:{userId}`),
> - `2x` event `order_updated` (`type: 'PAYMENT'` disusul `type: 'PAYMENT_SUCCESS'`).
>
> Handler UI pada frontend **wajib idempoten** (misalnya melakukan deduplikasi state berdasarkan `orderId` + `status === 'PAID'` sebelum memicu toast atau redirect halaman).

---

## Alur Koneksi & Broadcast (Mermaid)

```mermaid
sequenceDiagram
  participant FE as "Storefront Client"
  participant GW as "PaymentGateway (/socket.io/)"
  participant Auth as "SocketAuthService"
  participant Svc as "PaymentService / Reconciliation"

  FE->>GW: "connect(auth: { token, clientApp }, query: { orderId })"
  GW->>Auth: "authenticate(handshake)"
  Auth-->>GW: "SocketPrincipal { userId, role, clientApp }"
  GW->>Svc: "canAccessOrderPayment(orderId, userId, isAdmin)"
  Svc-->>GW: "true"
  GW->>GW: "socket.join('order:' + orderId) & socket.join('user:' + userId)"

  Note over Svc: "Midtrans Webhook / Active Reconciliation -> PAID"
  Svc-->>GW: "EventEmitter2: payment.status_updated"
  GW-->>FE: "payment_status:{orderId}, payment_status, order_updated(type: PAYMENT)"
  Svc-->>GW: "EventEmitter2: payment.success"
  GW-->>FE: "payment_status:{orderId}, payment_status, order_updated(type: PAYMENT_SUCCESS)"
```

---

## Contoh Integrasi Client (`socket.io-client` TypeScript)

```ts
import { io, type Socket } from 'socket.io-client';

interface WsAck<T> {
  success: boolean;
  data?: T;
  error?: { code: string; message: string; details?: unknown };
}

interface PaymentStatusEvent {
  orderId: string;
  status: 'UNPAID' | 'PENDING' | 'PAID' | 'FAILED' | 'EXPIRED' | 'REFUNDED';
}

interface OrderUpdatedEvent {
  orderId: string;
  status: string;
  type: 'PAYMENT' | 'PAYMENT_SUCCESS' | 'SHIPPING' | 'COMPLETION' | 'CANCELLATION';
  trackingNumber?: string;
}

export function connectPaymentRealtime(params: {
  baseUrl: string;
  accessToken: string;
  orderId: string;
  clientApp?: 'b2c-storefront' | 'b2b-portal';
  onPaid: (orderId: string) => void;
}): Socket {
  let alreadyHandledPaid = false;

  const socket = io(params.baseUrl, {
    path: '/socket.io/',
    transports: ['polling', 'websocket'],
    withCredentials: true,
    auth: {
      token: params.accessToken,
      clientApp: params.clientApp ?? 'b2c-storefront',
    },
    query: {
      orderId: params.orderId,
    },
  });

  socket.on('connect', () => {
    // Opsional: pastikan bergabung ke room secara eksplisit dengan ACK verification
    socket.emit(
      'subscribeToOrder',
      { orderId: params.orderId },
      (ack: WsAck<{ orderId: string }>) => {
        if (!ack.success) {
          console.error('Gagal subscribe order:', ack.error);
        }
      },
    );

    socket.emit('subscribeToUser', {}, (ack: WsAck<{ userId: string }>) => {
      if (!ack.success) {
        console.error('Gagal subscribe user:', ack.error);
      }
    });
  });

  const handleStatus = (payload: PaymentStatusEvent) => {
    if (payload.orderId !== params.orderId) return;
    if (payload.status === 'PAID' && !alreadyHandledPaid) {
      // Guard idempoten terhadap double broadcast (payment.status_updated + payment.success)
      alreadyHandledPaid = true;
      params.onPaid(payload.orderId);
    }
  };

  socket.on(`payment_status:${params.orderId}`, handleStatus);
  socket.on('payment_status', handleStatus);

  socket.on('order_updated', (event: OrderUpdatedEvent) => {
    console.info('[Order Updated]', event.type, event.orderId, event.status);
  });

  return socket;
}
```
