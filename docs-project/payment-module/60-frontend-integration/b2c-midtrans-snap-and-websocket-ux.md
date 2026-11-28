---
title: Integrasi Frontend B2C — Midtrans Snap Drop-in & WebSocket Realtime
module: payment-module
doc_type: how-to
status: stable
owner: "@team-payment"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/payment/controller/payment.controller.ts
  - src/modules/payment/controller/payment.gateway.ts
  - src/modules/payment/service/payment.service.ts
  - src/modules/payment/service/midtrans.service.ts
  - src/modules/payment/service/payment-reconciliation.service.ts
  - src/modules/payment/dto/payment.dto.ts
  - src/modules/auth/session/auth-cookie.service.ts
  - src/modules/auth/session/socket-auth.service.ts
  - src/core/ws/ws-ack.ts
  - src/core/adapters/socket-io.adapter.ts
  - src/main.ts
---

# Integrasi Frontend B2C — Midtrans Snap Drop-in & WebSocket Realtime

Panduan ini menjelaskan standar integrasi pembayaran sisi pembeli (*B2C Storefront*, Next.js) ke **Payment Module** di `larisin-monolith` untuk alur checkout, peluncuran modal Midtrans Snap secara aman (*In-Page Drop-in UI*), kelangsungan sesi cookie pasca-redirect, serta pembaruan status pembayaran secara *real-time* melalui Socket.IO tanpa *background polling*.

---

## 1. Alur End-to-End Checkout hingga Settlement

Diagram berikut menggambarkan orkestrasi lengkap mulai dari tombol **Bayar Sekarang** ditekan di halaman checkout hingga status pesanan berubah menjadi `PAID` secara *real-time*.

```mermaid
sequenceDiagram
    autonumber
    actor Buyer as "Pembeli (Browser B2C)"
    participant UI as "Checkout Page (Next.js)"
    participant API as "PaymentController (/api/v1/payments)"
    participant Redis as "Redis Idempotency"
    participant Midtrans as "Midtrans Snap API"
    participant WS as "PaymentGateway (/socket.io/)"

    Buyer->>UI: Klik "Bayar Sekarang"
    UI->>API: POST /api/v1/payments/charge (Header: Idempotency-Key UUID)
    API->>Redis: Cek idemp:payment:res:{userId}:{orderId}:{key} (TTL 300s)
    alt Cache Hit atau Pending Payment Aktif
        API-->>UI: 201 Created (snapToken & redirectUrl yang sama)
    else Sesi Baru
        API->>API: Validasi ownership & totalAmount via ORDER_CONTRACT
        API->>Midtrans: Snap.createTransaction(gross_amount = orderData.totalAmount)
        Midtrans-->>API: { token, redirect_url }
        API-->>UI: 201 Created { data: { snapToken, redirectUrl, expiresAt } }
    end

    UI->>UI: await waitForSnap(1500) (Static Import)
    alt window.snap Siap
        UI->>Buyer: window.snap.pay(snapToken, callbacks)
        Buyer->>Midtrans: Selesaikan pembayaran di Drop-in Modal
        Midtrans-->>UI: Callback onSuccess()
        UI->>Buyer: Redirect ke /payment/success?orderId=...
    else Ad-Blocker / Snap Timeout > 1.5s
        UI->>Buyer: Same-tab fallback: window.location.href = redirectUrl
        Midtrans-->>Buyer: Top-level GET redirect (Cookie SameSite=Lax tetap terkirim)
    end

    par Webhook Settlement & Realtime Push
        Midtrans->>API: POST /api/v1/payments/webhook (SHA-512)
        API->>WS: Emit EventEmitter2 (payment.status_updated & payment.success)
        WS-->>UI: Emit payment_status / order_updated ke room order & user
    and Active Reconciliation
        UI->>API: GET /api/v1/payments/:orderId/status
        API-->>UI: 200 OK (Status tersinkronisasi PAID)
    end
```

---

## 2. Inisiasi Pembayaran Idempoten (`POST /api/v1/payments/charge`)

### 2.1 Aturan Wajib Frontend saat Memanggil Charge

1. **WAJIB Static Import Utilitas Snap**: Impor `waitForSnap` di baris paling atas berkas komponen (`import { waitForSnap } from '../../utils/midtrans'`). **DILARANG** memakai `await import(...)` dinamis di dalam *click handler* karena memecah chunk terpisah yang rentan menimbulkan `ChunkLoadError` saat jaringan seluler tidak stabil.
2. **WAJIB Menyertakan Header `Idempotency-Key`**: Bangkitkan satu UUID v4 (`crypto.randomUUID()`) per upaya pembayaran pesanan dan simpan di ref/state selama upaya tersebut berlangsung. `PaymentController.chargePayment` membaca header `x-idempotency-key` terlebih dahulu lalu jatuh balik ke `idempotency-key` (keduanya sudah masuk daftar `allowedHeaders` CORS di `src/main.ts`).
3. **Nominal Otoritatif di Server**: Meskipun `CreatePaymentDto` masih menerima field opsional `amount`, backend **mengabaikan `dto.amount`** sepenuhnya dan menimpanya dengan `orderData.totalAmount` yang diambil langsung dari `ORDER_CONTRACT.getOrderById(orderId)`.

> [!WARNING] Implementation Note
> Terdapat dua perilaku kode aktual pada endpoint `POST /api/v1/payments/charge` yang wajib diketahui developer frontend:
>
> 1. **Field `paymentMethod` Diabaikan oleh Midtrans Snap**: `CreatePaymentDto.paymentMethod` hanya menerima 13 nilai enum (`PaymentMethodEnum`) dan disimpan ke kolom `Payment.paymentMethod` di database, tetapi `PaymentService.createPayment` **tidak meneruskan `enabled_payments`** ke `midtransService.createTransaction`. Oleh karena itu, modal Snap akan selalu menampilkan seluruh kanal pembayaran yang aktif di Dashboard Midtrans.
> 2. **Batas Waktu Tunggu Lock Lintas Replika (350 ms)**: Mekanisme idempotensi menggunakan cache Redis `idemp:payment:res:{userId}:{orderId}:{key}` (TTL **300 detik**) dan kunci `idemp:payment:lock:{userId}:{orderId}:{key}` (TTL **15 detik**) ditambah `inFlightCharges` Map in-process. Jika dua request paralel dengan key yang sama mendarat pada replika berbeda dan replika pertama membutuhkan > 350 ms untuk memanggil Midtrans, replika kedua dapat lolos *sleep* 350 ms dan tetap mengeksekusi `createPayment` (yang kemudian diredam oleh *upsert* unik `orderId`). Frontend tetap wajib mendisable tombol **Bayar Sekarang** selama `isSubmitting === true`.

### 2.2 Kontrak Request & Response `POST /api/v1/payments/charge`

**Request:**

```http
POST /api/v1/payments/charge HTTP/1.1
Content-Type: application/json
Idempotency-Key: 9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d
Cookie: lrs_b2c_at=<jwt_access_token>
```

```json
{
  "orderId": "cm2xordparent001",
  "amount": 30470000,
  "customerName": "Deddy Pratama",
  "customerEmail": "deddy@example.com"
}
```

**Response (`201 Created` — Amplop `ResponseInterceptor`):**

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Success",
  "data": {
    "id": "cm2xpay000001",
    "orderId": "cm2xordparent001",
    "userId": "usr_buyer_001",
    "amount": 30470000,
    "paymentMethod": "bank_transfer",
    "status": "PENDING",
    "transactionId": "a1b2c3d4-snap-token-xyz",
    "transactionToken": "a1b2c3d4-snap-token-xyz",
    "transactionStatus": null,
    "vaNumber": null,
    "bankCode": null,
    "maskedCard": null,
    "cardType": null,
    "expiresAt": "2026-11-25T07:45:00.000Z",
    "paidAt": null,
    "createdAt": "2026-11-24T07:45:00.000Z",
    "updatedAt": "2026-11-24T07:45:00.000Z",
    "snapToken": "a1b2c3d4-snap-token-xyz",
    "redirectUrl": "https://app.sandbox.midtrans.com/snap/v2/vtweb/a1b2c3d4-snap-token-xyz",
    "qrCodeUrl": null,
    "deeplinkUrl": null
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T07:45:00.128Z",
    "path": "/api/v1/payments/charge",
    "requestId": "req-7c2f9e1a",
    "durationMs": 412
  }
}
```

---

## 3. Standar Peluncuran Midtrans Snap & Fallback Anti-Popup-Blocker

### 3.1 Larangan Keras Spekulatif `window.open`

**DILARANG KERAS** membuka jendela baru kosong (`const win = window.open('', '_blank')`) sebelum request jaringan `POST /api/v1/payments/charge` selesai. Anti-pattern ini menyebabkan tiga masalah serius di browser modern (Safari iOS, Chrome Mobile, Firefox):

- Memicu *popup blocker* bawaan browser sehingga pengguna gagal diarahkan ke pembayaran.
- Meninggalkan tab kosong `about:blank` apabila API gagal atau validasi ditolak.
- Memisahkan konteks `sessionStorage` dan memutus state UI checkout.

### 3.2 Implementasi Utilitas `waitForSnap` & Handler Checkout (Siap Pakai)

Gunakan **In-Page Drop-in Modal** (`window.snap.pay`) sebagai jalur utama dengan *timeout* tunggu 1.500 ms (`waitForSnap(1500)`). Jika skrip `snap.js` terblokir *ad-blocker* atau belum siap, lakukan *fallback* di **tab yang sama** (`window.location.href = redirectUrl`).

```ts
// apps/storefront/src/utils/midtrans.ts
declare global {
  interface Window {
    snap?: {
      pay: (
        snapToken: string,
        options?: {
          onSuccess?: (result: unknown) => void;
          onPending?: (result: unknown) => void;
          onError?: (result: unknown) => void;
          onClose?: () => void;
        },
      ) => void;
    };
  }
}

/**
 * Menunggu global window.snap tersedia maksimal `timeoutMs` (default 1500 ms).
 * Mengembalikan false jika skrip terblokir ad-blocker atau gagal termuat.
 */
export async function waitForSnap(timeoutMs = 1500): Promise<boolean> {
  if (typeof window === 'undefined') return false;
  if (window.snap?.pay) return true;

  const startedAt = Date.now();
  return new Promise((resolve) => {
    const timer = window.setInterval(() => {
      if (window.snap?.pay) {
        window.clearInterval(timer);
        resolve(true);
        return;
      }
      if (Date.now() - startedAt >= timeoutMs) {
        window.clearInterval(timer);
        resolve(false);
      }
    }, 50);
  });
}
```

```tsx
// apps/storefront/src/app/checkout/useCheckoutPayment.ts
'use client';

import { useRef, useState } from 'react';
import { waitForSnap } from '../../utils/midtrans'; // WAJIB static import (bukan dynamic import)

interface ChargeResponse {
  success: boolean;
  data: {
    orderId: string;
    snapToken: string | null;
    redirectUrl: string | null;
  };
}

export function useCheckoutPayment(apiBaseUrl: string) {
  const [isPaying, setIsPaying] = useState(false);
  const idempotencyKeyRef = useRef<string | null>(null);

  const launchPayment = async (params: {
    orderId: string;
    customerName: string;
    customerEmail: string;
  }) => {
    if (isPaying) return;
    setIsPaying(true);

    try {
      // Gunakan kunci idempotensi yang sama selama upaya bayar orderId ini aktif
      if (!idempotencyKeyRef.current) {
        idempotencyKeyRef.current = crypto.randomUUID();
      }

      const response = await fetch(`${apiBaseUrl}/api/v1/payments/charge`, {
        method: 'POST',
        credentials: 'include', // Sertakan HttpOnly cookie lrs_b2c_at
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': idempotencyKeyRef.current,
          'X-Client-App': 'b2c-storefront',
        },
        body: JSON.stringify({
          orderId: params.orderId,
          customerName: params.customerName,
          customerEmail: params.customerEmail,
        }),
      });

      if (!response.ok) {
        const errBody = await response.json().catch(() => null);
        throw new Error(errBody?.message || 'Gagal membuat sesi pembayaran.');
      }

      const envelope: ChargeResponse = await response.json();
      const { snapToken, redirectUrl } = envelope.data;

      // Jalur Utama: In-Page Drop-in Modal (timeout tunggu 1.5 detik)
      const isSnapReady = await waitForSnap(1500);
      if (isSnapReady && window.snap && snapToken) {
        setIsPaying(false);
        window.snap.pay(snapToken, {
          onSuccess: () => {
            window.location.href = `/payment/success?orderId=${encodeURIComponent(params.orderId)}`;
          },
          onPending: () => {
            window.location.href = `/checkout/waiting?orderId=${encodeURIComponent(params.orderId)}`;
          },
          onError: () => {
            window.location.href = `/checkout/waiting?orderId=${encodeURIComponent(params.orderId)}`;
          },
          onClose: () => {
            window.location.href = `/checkout/waiting?orderId=${encodeURIComponent(params.orderId)}`;
          },
        });
        return;
      }

      // Jalur Fallback: Same-tab redirect ke vtweb atau halaman tunggu
      window.location.href =
        redirectUrl || `/checkout/waiting?orderId=${encodeURIComponent(params.orderId)}`;
    } finally {
      setIsPaying(false);
    }
  };

  return { launchPayment, isPaying };
}
```

---

## 4. Callback Routing & Ketahanan Cookie `SameSite=Lax`

### 4.1 Pemetaan Rute Callback (`MidtransService.buildSnapCallbacks`)

Backend otomatis mengirimkan tiga URL callback ke Midtrans Snap dari variabel environment (`PAYMENT_SUCCESS_URL`, `PAYMENT_FAILURE_URL`, `PAYMENT_PENDING_URL`) dengan *fallback* ke `FRONTEND_URL` dan menyisipkan query `?orderId={orderId}`:

| Callback Snap | Rute Default B2C | Aksi Wajib Halaman Tujuan |
|---|---|---|
| `finish` / `onSuccess` | `/payment/success?orderId=...` | Panggil `GET /api/v1/payments/:orderId/status` (*Active Reconciliation*) untuk menyinkronkan status `PAID` secara langsung bila webhook Midtrans belum tiba, lalu tampilkan ringkasan pembayaran dan tautan ke `/account/orders`. |
| `pending` / `onPending` / `onClose` | `/checkout/waiting?orderId=...` | Buka koneksi Socket.IO (room `order:{orderId}`), tampilkan instruksi transfer VA/QRIS atau tombol "Cek Status Pembayaran" (`MidtransReconcileModal`). |
| `error` / `onError` | `/payment/failed?orderId=...` atau `/checkout/waiting?orderId=...` | Tampilkan pesan ramah non-teknis dengan opsi mencoba bayar ulang menggunakan `POST /api/v1/payments/charge` (idempoten). |

### 4.2 Mengapa Sesi Login Bertahan Saat Redirect dari Midtrans (`SameSite=Lax`)

Saat pembeli dialihkan lewat *fallback* ke domain eksternal `app.midtrans.com` (atau `app.sandbox.midtrans.com`) lalu diarahkan kembali ke `/payment/success?orderId=...` melalui *top-level cross-site GET navigation*, sesi login B2C tetap utuh karena `AuthCookieService` (`src/modules/auth/session/auth-cookie.service.ts`) menerbitkan seluruh cookie B2C dengan atribut `sameSite: 'lax'` dan `httpOnly: true`:

- **Development**: `lrs_b2c_at` (15 menit, `Path=/`), `lrs_b2c_rt` (30 hari, `Path=/api/v1/auth`), `lrs_b2c_sid` (30 hari, `Path=/`).
- **Production**: `__Host-lrs_b2c_at`, `__Secure-lrs_b2c_rt`, `__Host-lrs_b2c_sid` (semua `Secure` + `SameSite=Lax`).

Karena `SameSite=Lax` mengizinkan browser mengirimkan cookie pada navigasi *top-level GET* lintas situs (berbeda dari `SameSite=Strict` yang membuang cookie), halaman `/payment/success` tetap memiliki sesi terautentikasi untuk langsung memanggil `GET /api/v1/payments/:orderId/status` atau me-refresh token otomatis bila `lrs_b2c_at` sudah melewati 15 menit (berkat kehadiran `lrs_b2c_sid` dan `lrs_b2c_rt`).

---

## 5. Integrasi Socket.IO Client (`PaymentGateway`)

### 5.1 Konfigurasi Koneksi, Autentikasi, dan `WsAck`

`PaymentGateway` (`src/modules/payment/controller/payment.gateway.ts`) beroperasi pada namespace default `/` dengan `path: '/socket.io/'` dan `transports: ['polling', 'websocket']` (berbagi server Socket.IO dengan `ChatGateway`).

Aturan koneksi untuk klien B2C:

1. **Identitas Aplikasi Wajib**: Selalu sertakan `auth: { clientApp: 'b2c-storefront' }` (plus `token` in-memory jika tersedia sebagai cadangan bila cookie cross-origin diblokir). `SocketAuthService` memvalidasi klaim `aud === 'larisin:storefront'` dan membaca cookie `lrs_b2c_at` (atau `__Host-lrs_b2c_at` di produksi) tanpa *cross-app fallback* ke cookie B2B.
2. **Dua Cara Bergabung ke Room**:
   - **Auto-Join via Handshake Query**: Kirim `query: { orderId }` saat `io(...)` dipanggil di halaman `/checkout/waiting`. `PaymentGateway.handleConnection` akan memverifikasi autentikasi + kepemilikan order via `canAccessOrderPayment` dan otomatis memasukkan socket ke room `order:{orderId}` dan `user:{userId}`.
   - **Subscribe Eksplisit via Event + `WsAck`**: Pada halaman `/account/orders` (tanpa query `orderId`), panggil `socket.emit('subscribeToUser', { userId }, ack)` atau `socket.emit('subscribeToOrder', { orderId }, ack)` (alias: `join_order_room`) setelah event `connect` aktif.
3. **Format Balasan `WsAck<T>` (`src/core/ws/ws-ack.ts`)**:
   - Sukses: `{ "success": true, "data": { "orderId": "..." } }` atau `{ "success": true, "data": { "userId": "..." } }`.
   - Gagal: `{ "success": false, "error": { "code": "UNAUTHORIZED" | "VALIDATION_ERROR" | "FORBIDDEN", "message": "..." } }`.

### 5.2 Daftar Event Server → Client yang Wajib Ditangani

| Nama Event | Room Target | Contoh Payload | Pemicu di Backend |
|---|---|---|---|
| `payment_status:${orderId}` | `order:{orderId}` | `{ "orderId": "po_1", "status": "PAID" }` | `payment.status_updated`, `payment.success` |
| `payment_status` | `order:{orderId}` & `user:{userId}` | `{ "orderId": "po_1", "status": "PAID" }` | `payment.status_updated`, `payment.success` |
| `order_updated` | `user:{userId}` | `{ "orderId": "po_1", "status": "PAID", "type": "PAYMENT_SUCCESS" }` | `payment.status_updated` (`type: 'PAYMENT'`), `payment.success` (`type: 'PAYMENT_SUCCESS'`), `suborder.shipped` (`type: 'SHIPPING'`, + `trackingNumber`), `suborder.completed` (`type: 'COMPLETION'`), `suborder.cancelled` (`type: 'CANCELLATION'`) |

> [!WARNING] Implementation Note
> Terdapat dua hal penting pada implementasi `PaymentGateway` saat ini yang wajib diantisipasi frontend dan diketahui tim keamanan:
>
> 1. **Double WebSocket Broadcast pada Status `PAID`**: Saat transaksi berubah ke `PAID`, `PaymentReconciliationService.reconcilePaymentStatus` memancarkan dua event EventEmitter2 berurutan: `payment.status_updated` (`status: 'PAID'`) dan `payment.success`. Karena `PaymentGateway` mendengarkan keduanya, setiap klien di room `order:{orderId}` dan `user:{userId}` akan menerima event `payment_status:${orderId}`, `payment_status`, dan `order_updated` **dua kali** dalam milidetik yang sama. Klien **WAJIB** menerapkan deduplikasi idempoten agar toast, redirect, atau invalidasi TanStack Query hanya dieksekusi sekali.
> 2. **CORS Wildcard Override pada Shared `/socket.io/`**: Dekorator `@WebSocketGateway({ cors: { origin: true, credentials: true } })` di `PaymentGateway` melonggarkan daftar whitelist `allowedOrigins` di `SocketIoAdapter` karena opsi gateway `origin: true` menimpa callback origin. Pembatasan keamanan akses data saat ini bertumpu pada autentikasi JWT/cookie (`SocketAuthService`) dan pemeriksaan kepemilikan IDOR (`canAccessOrderPayment` & `requestedUserId !== principal.userId`).

### 5.3 Contoh Hook Socket.IO dengan Deduplikasi Idempoten (Siap Pakai)

```ts
// apps/storefront/src/hooks/usePaymentRealtime.ts
'use client';

import { useEffect, useRef } from 'react';
import { io, type Socket } from 'socket.io-client';

export type WsAck<T> =
  | { success: true; data: T }
  | { success: false; error: { code: string; message: string } };

interface PaymentStatusPayload {
  orderId: string;
  status: string;
}

interface UsePaymentRealtimeOptions {
  wsBaseUrl: string; // contoh: process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8010'
  orderId?: string;
  userId?: string;
  accessToken?: string;
  onStatusChange: (payload: PaymentStatusPayload) => void;
}

export function usePaymentRealtime({
  wsBaseUrl,
  orderId,
  userId,
  accessToken,
  onStatusChange,
}: UsePaymentRealtimeOptions) {
  // Deduplikasi double broadcast (payment.status_updated + payment.success)
  const seenTransitionsRef = useRef<Set<string>>(new Set());
  const latestHandlerRef = useRef(onStatusChange);
  latestHandlerRef.current = onStatusChange;

  useEffect(() => {
    if (!orderId && !userId) return;

    const socket: Socket = io(wsBaseUrl, {
      path: '/socket.io/',
      transports: ['polling', 'websocket'],
      withCredentials: true,
      auth: {
        clientApp: 'b2c-storefront',
        ...(accessToken ? { token: accessToken } : {}),
      },
      // Hanya kirim query.orderId jika memantau satu order spesifik (auto-join)
      ...(orderId ? { query: { orderId } } : {}),
      reconnection: true,
      reconnectionAttempts: 10,
      reconnectionDelay: 1000,
    });

    const handleIncomingStatus = (payload: PaymentStatusPayload) => {
      if (!payload?.orderId || !payload?.status) return;
      const dedupeKey = `${payload.orderId}:${payload.status.toUpperCase()}`;
      if (seenTransitionsRef.current.has(dedupeKey)) {
        return; // Abaikan duplikat dari double broadcast backend
      }
      seenTransitionsRef.current.add(dedupeKey);
      latestHandlerRef.current(payload);
    };

    const resubscribeRooms = () => {
      if (orderId) {
        socket.emit('subscribeToOrder', { orderId }, (ack: WsAck<{ orderId: string }>) => {
          if (!ack?.success) {
            console.warn('[PaymentWS] subscribeToOrder ditolak:', ack?.error?.code, ack?.error?.message);
          }
        });
      }
      if (userId) {
        socket.emit('subscribeToUser', { userId }, (ack: WsAck<{ userId: string }>) => {
          if (!ack?.success) {
            console.warn('[PaymentWS] subscribeToUser ditolak:', ack?.error?.code, ack?.error?.message);
          }
        });
      }
    };

    socket.on('connect', resubscribeRooms);
    socket.on('payment_status', handleIncomingStatus);
    if (orderId) {
      socket.on(`payment_status:${orderId}`, handleIncomingStatus);
    }

    return () => {
      socket.off('connect', resubscribeRooms);
      socket.off('payment_status', handleIncomingStatus);
      if (orderId) {
        socket.off(`payment_status:${orderId}`, handleIncomingStatus);
      }
      socket.disconnect();
    };
  }, [wsBaseUrl, orderId, userId, accessToken]);
}
```

---

## 6. Referensi Terkait

- Panduan B2C Reconcile & Refund Drawer: [b2c-reconcile-and-refund-drawer-ux.md](./b2c-reconcile-and-refund-drawer-ux.md)
- Keputusan Arsitektur WebSocket & EventEmitter2: [ADR-0006](../90-decisions/ADR-0006-eventemitter2-websocket-isolation-from-chat.md)
- Keputusan Arsitektur Nominal Otoritatif Checkout: [ADR-0001](../90-decisions/ADR-0001-authoritative-amount-via-order-contract.md)
- Riwayat RCA Isolasi Socket Chat vs Payment: [2026-payment-gateway-chat-socket-disconnect-rca.md](../99-history/2026-payment-gateway-chat-socket-disconnect-rca.md)
