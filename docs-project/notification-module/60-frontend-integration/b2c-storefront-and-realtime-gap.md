---
title: Integrasi Storefront B2C, Kesenjangan Real-Time & Blueprint Notification Bell
module: notification-module
doc_type: how-to
status: stable
owner: "@team-notification"
last_reviewed: 2026-11-27
source_of_truth:
  - src/modules/notification/controller/notification.controller.ts
  - src/modules/notification/service/channels/in-app/in-app.service.ts
  - src/modules/payment/controller/payment.gateway.ts
  - src/core/adapters/socket-io.adapter.ts
---

# Integrasi Storefront B2C, Kesenjangan Real-Time & Blueprint Notification Bell

Dokumen ini memaparkan realitas implementasi notifikasi pada aplikasi **B2C Storefront** (`b2c-workspace/apps/storefront`), menjelaskan mengapa pembaruan status pesanan *real-time* saat ini berjalan independen melalui `PaymentGateway` (bukan `NotificationModule`), serta menyediakan blueprint arsitektur bersih untuk membangun **B2C Notification Bell** dan namespace WebSocket terisolasi.

---

## 1. Realitas Kode Aktual di `b2c-workspace/apps/storefront`

Berdasarkan audit langsung seluruh kode sumber `b2c-workspace/apps/storefront`:

| Aspek Notifikasi | Status Aktual di Storefront B2C | Bukti Kode (`b2c-workspace/apps/storefront/`) |
|---|---|---|
| Pemanggilan REST `/api/v1/notifications/*` | **0 pemanggilan** | Tidak ada service, hook, maupun komponen yang mengakses `GET /notifications`, `GET /notifications/unread-count`, `PATCH /:id/read`, atau `PUT /preferences`. |
| Ikon Bel Notifikasi / Halaman Inbox Pembeli | **Belum ada** | Navbar utama dan halaman `/account/*` belum menyediakan bel notifikasi maupun halaman riwayat notifikasi pembeli. |
| Browser Web Push (`PushManager`) | **Dormant / Tidak Terpakai** | File `src/hooks/usePushNotification.ts` mendefinisikan hook `usePushNotification()` berbasis `NEXT_PUBLIC_VAPID_PUBLIC_KEY` dan `navigator.serviceWorker.ready`, tetapi **tidak pernah diimpor di komponen mana pun** dan tidak pernah mengirim subscription ke `POST /api/v1/notifications/devices`. |
| Real-Time Update Pesanan & Pembayaran | **Aktif (via `PaymentGateway`, bukan `NotificationModule`)** | `src/hooks/usePaymentSocket.ts`, `src/lib/socket.ts`, dan `src/app/account/orders/page.tsx:534-554` mendengarkan event Socket.IO `payment_status`, `payment_status:${orderId}`, dan `order_updated` dari `PaymentGateway`. |

> [!WARNING] Implementation Note: Jangan Mencampur Web Push VAPID dengan FCM Token Backend
> `src/hooks/usePushNotification.ts` menggunakan standar W3C Web Push (`PushSubscription` dengan `applicationServerKey` VAPID), sedangkan `PushService` di `larisin-monolith` dirancang untuk **Firebase Cloud Messaging (FCM)** (`firebase-admin/messaging` — yang saat ini juga belum diinisialisasi via `initializeApp()`). Jika tim ingin mengaktifkan push browser di B2C, gunakan Firebase Web SDK (`getToken()` → kirim token FCM ke `POST /api/v1/notifications/devices` dengan `platform: "WEB"`), atau bangun adapter VAPID tersendiri di backend.

---

## 2. Pemisahan Tanggung Jawab: `PaymentGateway` vs `NotificationModule`

Pembeli B2C saat ini tetap melihat pembaruan status pesanan secara instan pada halaman pembayaran dan halaman **Pesanan Saya** (`/account/orders`). Namun, mekanisme tersebut **bukan** berasal dari `NotificationModule`:

```mermaid
flowchart LR
    subgraph Monolith ["larisin-monolith (PORT=8010)"]
        EE["EventEmitter2 Bus"]
        PG["PaymentGateway<br/>(Shared Namespace '/')<br/>payment_status, order_updated"]
        NL["NotificationListener"]
        NS["NotificationService"]
        IA["InAppService<br/>PUBLISH notif:live:{userId}"]
        RED[("Redis Pub/Sub<br/>(0 Subscriber)")]
        DB[("PostgreSQL<br/>notifications")]
    end

    subgraph B2C ["b2c-workspace/apps/storefront"]
        ORDERS["account/orders/page.tsx<br/>+ usePaymentSocket.ts"]
        BELL["B2C Notification Bell<br/>(BELUM ADA)"]
    end

    EE -->|"payment.success<br/>suborder.shipped/completed/cancelled"| PG
    EE -->|"23 Event Aktif"| NL
    NL --> NS
    NS --> DB
    NS --> IA
    IA --> RED

    PG ==>|"Socket.IO /socket.io/<br/>(Aktif di Produksi)"| ORDERS
    RED -.->|"Belum ada NotificationGateway"| BELL
    DB -.->|"Belum ada REST Client B2C"| BELL
```

### Mengapa Keduanya Harus Tetap Terpisah?

- **`PaymentGateway`** bertugas menyinkronkan *state domain transaksi* secara instan (misalnya memindahkan halaman checkout dari `PENDING` ke `PAID` dan memicu `queryClient.invalidateQueries` pada daftar pesanan).
- **`NotificationModule`** bertugas menyediakan **riwayat komunikasi persisten lintas domain** (pesanan, refund, promo, ulasan, peringatan keamanan) lengkap dengan status `isRead`, badge angka belum dibaca, dan preferensi per kategori.

Pelajari sejarah konflik koneksi antara `PaymentGateway` dan `ChatGateway` pada shared namespace `/` di [ADR-0006 Payment Module](../../payment-module/90-decisions/ADR-0006-eventemitter2-websocket-isolation-from-chat.md).

---

## 3. Blueprint Arsitektur: Menambahkan B2C Notification Bell & Real-Time Terisolasi

Ketika tim siap menghadirkan pusat notifikasi di Storefront B2C, terapkan secara bertahap dalam dua fase agar aman terhadap stabilitas `ChatGateway` dan `PaymentGateway`.

### Fase 1 — B2C Notification Bell Berbasis REST (Siap Langsung Dipakai)

Backend sudah menyediakan 7 endpoint aktif di `/api/v1/notifications/*` yang menerima cookie HttpOnly `lrs_b2c_at` via `JwtAuthGuard`.

#### Langkah 1: Buat Client API di `src/lib/api/notifications.ts`

```ts
import { apiClient } from '@larisin/api-client';

export interface B2cNotificationItem {
  id: string;
  type: string;
  category: 'TRANSACTIONAL' | 'SECURITY' | 'REMINDER' | 'MARKETING' | 'SYSTEM';
  title: string;
  body: string;
  actionUrl?: string | null;
  isRead: boolean;
  createdAt: string;
}

export const b2cNotificationApi = {
  getUnreadCount: async (): Promise<number> => {
    const res = await apiClient.get<{ data: { unreadCount: number } }>(
      '/api/v1/notifications/unread-count',
    );
    return res.data?.unreadCount ?? 0;
  },

  getList: async (params: { page?: number; limit?: number; category?: string }) => {
    const res = await apiClient.get<{
      data: { items: B2cNotificationItem[]; unreadCount: number };
    }>('/api/v1/notifications', { params });
    return res.data;
  },

  markAsRead: async (id: string) => {
    const res = await apiClient.patch(`/api/v1/notifications/${id}/read`);
    return res.data;
  },

  markAllAsRead: async () => {
    const res = await apiClient.patch('/api/v1/notifications/read-all');
    return res.data;
  },
};
```

#### Langkah 2: Integrasi Sinkronisasi Pintar Tanpa Beban Berlebih

1. Gunakan TanStack Query (`useQuery`) dengan `enabled: isAuthenticated` (jangan pernah memanggil `/api/v1/notifications/*` untuk tamu/guest agar tidak memicu *401 refresh loop*).
2. Aktifkan `refetchOnWindowFocus: true` dan `staleTime: 30_000`.
3. Dengarkan event `order_updated` yang sudah diterima `src/app/account/orders/page.tsx` untuk memanggil `queryClient.invalidateQueries({ queryKey: ['notifications'] })` — dengan cara ini, badge bel langsung diperbarui saat status pesanan berubah tanpa menambah koneksi socket baru!

### Fase 2 — Real-Time Push Menggunakan Namespace `/notifications` Terisolasi

> [!IMPORTANT] Aturan Isolasi Namespace WebSocket
> **JANGAN** menempelkan `NotificationGateway` ke namespace default `/` yang saat ini dipakai bersama oleh `ChatGateway` dan `PaymentGateway`. Menambah `handleConnection` baru pada namespace `/` berisiko memutus koneksi chat atau menimpa kebijakan CORS di `SocketIoAdapter` (lihat [ADR-0006 Payment Module](../../payment-module/90-decisions/ADR-0006-eventemitter2-websocket-isolation-from-chat.md)).

Gunakan namespace terdedikasi `/notifications` pada backend dan klien:

1. **Backend (`NotificationGateway` baru)**:
   - Dekorator `@WebSocketGateway({ namespace: '/notifications', path: '/socket.io/' })` *(tanpa `cors: { origin: true }` agar whitelist `SocketIoAdapter` tetap berlaku)*.
   - Autentikasi handshake via `SocketAuthService.authenticate(client.handshake)` lalu otomatis bergabung ke room `user:${principal.userId}`.
   - Dengarkan event internal (atau subscribe Redis channel `notif:live:*` saat multi-instance) lalu emit `notification:new` dan `notification:unread_count` ke room `user:${userId}`.
2. **Frontend B2C (`useNotificationSocket.ts`)**:
   - Hubungkan hanya saat `isAuthenticated === true`: `io(\`${resolveWsOrigin()}/notifications\`, { path: '/socket.io/', withCredentials: true, auth: { clientApp: 'b2c-storefront' } })`.
   - Saat menerima `notification:new`, lakukan `queryClient.setQueryData` secara idempoten (deduplikasi berdasarkan `item.id`) dan tampilkan *toast* ringkas non-intrusif untuk kategori `TRANSACTIONAL` & `SECURITY`.
3. **Aksesibilitas & Performa UI**:
   - Gunakan *popover* pada desktop dan *drawer/halaman `/account/notifications`* pada mobile web.
   - Pastikan badge menggunakan `aria-live="polite"` dan `overflowCount={99}` (`99+`).

---

## 4. Referensi Silang

- Arsitektur Redis Pub/Sub `notif:live:{userId}`: [Redis Keys & Pub/Sub](../10-data-model/redis-keys-and-pubsub.md)
- Keputusan Arsitektur Real-Time Notification: [ADR-0006 — Polling & On-Demand Inbox vs Real-Time Gateway](../90-decisions/ADR-0006-polling-and-on-demand-inbox-vs-realtime-gateway.md)
- Keputusan Isolasi `PaymentGateway` vs `ChatGateway`: [Payment ADR-0006](../../payment-module/90-decisions/ADR-0006-eventemitter2-websocket-isolation-from-chat.md)
- Kontrak API REST Notifikasi: [User Notifications & Devices API](../30-api-reference/user-notifications-and-devices.md)
