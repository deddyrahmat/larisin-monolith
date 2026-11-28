---
title: Roadmap Integrasi Chat & Real-Time di Mobile App (React Native / Expo)
module: chat-module
doc_type: how-to
status: stable
owner: "@team-chat"
last_reviewed: 2026-11-27
source_of_truth:
  - src/modules/chat/controller/room.controller.ts
  - src/modules/chat/controller/message.controller.ts
  - src/modules/chat/gateway/chat.gateway.ts
  - src/modules/auth/session/socket-auth.service.ts
  - src/core/adapters/socket-io.adapter.ts
  - src/core/ws/ws-ack.ts
---

# Roadmap Integrasi Chat & Real-Time di Mobile App (React Native / Expo)

Dokumen ini mencatat **kondisi aktual (*code-verified*)** integrasi Chat pada aplikasi mobile pembeli (`mobile-larisin-code`, React Native + Expo Router) serta menyediakan *blueprint* implementasi *end-to-end* yang 100% kompatibel dengan kontrak `larisin-monolith`.

> [!WARNING] Implementation Note: Status Fitur Chat di Mobile Saat Ini (Placeholder Stub)
> Per **27 November 2026**, fitur Chat di `mobile-larisin-code` **belum terhubung ke backend sama sekali**. Seluruh layar chat masih berupa komponen placeholder `EmptyState`, dan pabrik koneksi Socket.IO (`src/core/realtime/socket.ts`) belum pernah diimpor di layar mana pun serta mengandung dokumentasi namespace yang keliru.

---

## 1. Inventaris Kondisi Aktual `mobile-larisin-code`

| File di `mobile-larisin-code/` | Status Aktual | Temuan Penting |
| --- | :---: | --- |
| `src/app/chat/index.tsx` | Stub | Rute Expo Router yang langsung merender `ChatRoomListScreen`. |
| `src/app/chat/[roomId].tsx` | Stub | Rute Expo Router dinamis yang merender `ChatRoomScreen`. |
| `src/features/catalog/screens/HomeScreen.tsx:108` | Aktif (Navigasi) | Ikon/tombol pesan di layar beranda sudah menavigasi ke `/chat`, tetapi mendarat pada layar `EmptyState`. |
| `src/features/chat/screens/ChatRoomListScreen.tsx` | Stub | Hanya menampilkan `Header` + `EmptyState` *"Percakapan Anda dengan penjual toko di Larisin."* (0 panggilan API). |
| `src/features/chat/screens/ChatRoomScreen.tsx` | Stub | Hanya menampilkan `Badge` berisi `roomId` + `EmptyState` *"Kirim pesan dan tanyakan stok produk langsung ke penjual."* (catatan: salinan teks masih menyiratkan tanya stok/pra-pembelian, padahal Fase 1 monolith hanya mendukung `TRANSACTION`). |
| `src/core/realtime/socket.ts` | Unused & Mismatch | Tidak dipakai di mana pun. Terdapat **2 ketidaksesuaian kritis** dengan monolith aktual (lihat Bagian 2). |

---

## 2. Dua Ketidaksesuaian Kritis di `src/core/realtime/socket.ts`

Hasil inspeksi `mobile-larisin-code/src/core/realtime/socket.ts:6-40`:

1. **JSDoc Namespace Keliru (`L8`)**: Komentar menulis `(misal namespace '/chat' atau '/payment')`. Faktanya, di `larisin-monolith`, baik `ChatGateway` maupun `PaymentGateway` **sama-sama berjalan di default namespace `'/'`** pada path `/socket.io/`. Jika mobile memanggil `createSocketConnection('/chat')`, koneksi akan ditolak dengan error *Invalid namespace*.
2. **Tidak Mengirim `auth.clientApp` & `path: '/socket.io/'` (`L26-39`)**: `createSocketConnection` hanya mengirim `auth: token ? { token } : undefined` dan menaruh `x-client-app` di `extraHeaders` (yang sering kali tidak diteruskan secara konsisten pada *React Native WebSocket handshake* tergantung transport). `SocketAuthService` di backend memeriksa `handshake.auth.clientApp` secara eksplisit untuk memvalidasi audiens `larisin:storefront`.

### Perbaikan Wajib `createSocketConnection` (Target Implementation)

```ts
// mobile-larisin-code/src/core/realtime/socket.ts (rekomendasi perbaikan)
import { io, Socket } from 'socket.io-client';
import { env } from '../config/env';
import { deviceInfo } from '../device/device-info';
import { secureStorage } from '../storage/secure-storage';

/**
 * Socket.IO Factory untuk koneksi realtime ke larisin-monolith.
 * PENTING: ChatGateway & PaymentGateway berjalan pada default namespace '/'
 * dengan path '/socket.io/'. Jangan meneruskan namespace '/chat' atau '/payment'.
 */
export async function createChatSocketConnection(): Promise<Socket> {
  const [token, deviceId] = await Promise.all([
    secureStorage.getAccessToken(),
    deviceInfo.getOrCreateDeviceId(),
  ]);

  return io(env.WS_URL, {
    path: '/socket.io/',
    transports: ['websocket'],
    autoConnect: false,
    reconnection: true,
    reconnectionAttempts: 10,
    reconnectionDelay: 1000,
    reconnectionDelayMax: 10000,
    auth: {
      ...(token ? { token } : {}),
      clientApp: 'b2c-storefront',
    },
    extraHeaders: {
      'x-client-type': 'mobile',
      'x-client-app': 'b2c-storefront',
      ...(deviceId ? { 'x-device-id': deviceId } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
  });
}
```

---

## 3. Arsitektur Target Implementasi Mobile Chat (4 Fase)

```mermaid
flowchart LR
    F1["Fase 1: REST API Client<br/>(chat.api.ts + Types)"] --> F2["Fase 2: Socket.IO Lifecycle<br/>(Namespace / + Heartbeat 20s + AppState)"]
    F2 --> F3["Fase 3: Optimistic Chat UI<br/>(FlatList Inverted + clientMessageId + Media)"]
    F3 --> F4["Fase 4: Hardening & Push<br/>(Safe URL Linking + Push Notification Deep-Link)"]
```

### Fase 1 — REST API Layer (`src/features/chat/api/chat.api.ts`)

Gunakan klien HTTP mobile yang sudah menyisipkan `Authorization: Bearer <accessToken>` dan header `X-Client-App: b2c-storefront`:

| Method Mobile | Endpoint Monolith | Catatan Integrasi Penting |
| --- | --- | --- |
| `getRooms(page, limit)` | `GET /api/v1/chat/rooms` | Terapkan *response normalizer* karena backend saat ini melakukan *early-return* manual (**P2-5**). |
| `createOrGetTransactionRoom(orderId, shopId)` | `POST /api/v1/chat/rooms` | Hanya kirim `type: 'TRANSACTION'`. Jangan pernah mengirim `PRODUCT_INQUIRY` di Fase 1 (akan ditolak `501 FEATURE_NOT_AVAILABLE`). |
| `getRoomDetail(roomId)` | `GET /api/v1/chat/rooms/:roomId` | Muat `orderInfo`, `shopInfo`, dan `status` (`ACTIVE` vs `CLOSED`). |
| `getMessageHistory(roomId, cursor, limit)` | `GET /api/v1/chat/rooms/:roomId/messages` | Backend mengembalikan urutan `createdAt DESC` — cocok langsung untuk `<FlatList inverted />` di React Native **tanpa perlu `.reverse()`**! |
| `getUnreadSummary()` | `GET /api/v1/chat/unread-summary` | Panggil saat *app foreground* (`AppState === 'active'`) untuk memperbarui badge ikon pesan di `HomeScreen`. |
| `uploadAttachment(roomId, file)` | `POST /api/v1/chat/rooms/:roomId/upload` | Jangan pernah memanggil rute legacy `/api/v1/chats/:chatId/media/attachment` (**P0-2**). |

### Fase 2 — Manajemen Socket.IO & Siklus `AppState`

Di lingkungan mobile, sistem operasi (iOS/Android) akan membekukan koneksi TCP saat aplikasi masuk ke *background*:

1. **Gunakan Default Namespace `/`**: Panggil `createChatSocketConnection()` dengan `auth: { token, clientApp: 'b2c-storefront' }`.
2. **Refresh Token Saat `connect_error`**: Bila backend mengembalikan `UNAUTHORIZED` atau `TOKEN_EXPIRED`, jalankan alur refresh token dari `secureStorage`, perbarui `socket.auth.token`, lalu panggil `socket.connect()`. Hentikan *reconnect loop* bila refresh gagal.
3. **Sinkronisasi `AppState`**:
   - Saat aplikasi berpindah ke `background` / `inactive`: hentikan timer `heartbeat` (20 detik) dan putus socket secara hemat baterai (`socket.disconnect()`).
   - Saat kembali ke `active`: sambungkan ulang socket, panggil `join_room` ulang bila sedang berada di `ChatRoomScreen`, dan lakukan *gap-fill* pesan terbaru via `GET /api/v1/chat/rooms/:roomId/messages`.
4. **Tanpa SSE di Mobile**: Mobile cukup mengandalkan Socket.IO `unread_update` saat *foreground* dan `GET /api/v1/chat/unread-summary` saat *resume*, serta Push Notification (FCM/APNs) untuk notifikasi saat *background*.

### Fase 3 — Optimistic UI (`clientMessageId`) & Unggah Media React Native

- **Inverted FlatList**: Karena `GET /messages` mengembalikan pesan terbaru di indeks `0`, gunakan `<FlatList inverted data={messages} />` dan tambahkan pesan optimis baru di awal array (`[optimisticMsg, ...prev]`).
- **Idempotensi `clientMessageId`**: Hasilkan UUID (mis. via `expo-crypto` `Crypto.randomUUID()`) sebelum `socket.emit('send_message', payload, ack)`. Perlakukan amplop ACK `WsAck` (`{ success: true, data }` / `{ success: false, error }`) sama persis dengan B2C/B2B Web.
- **Unggah Media Multipart (`FormData`)**:

```ts
// Contoh upload lampiran React Native ke endpoint kanonik monolith
export async function uploadChatMedia(
  roomId: string,
  asset: { uri: string; name: string; mimeType: string; fileSize?: number },
  accessToken: string,
) {
  const formData = new FormData();
  formData.append('file', {
    uri: asset.uri,
    name: asset.name,
    type: asset.mimeType,
  } as unknown as Blob);

  const res = await fetch(
    `${env.API_URL}/api/v1/chat/rooms/${roomId}/upload`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'X-Client-App': 'b2c-storefront',
        'X-Client-Type': 'mobile',
        // Jangan set Content-Type manual agar React Native menyertakan boundary multipart
      },
      body: formData,
    },
  );

  if (!res.ok) {
    throw new Error(`Upload gagal dengan status ${res.status}`);
  }
  return res.json();
}
```

- **Validasi Ukuran & MIME Lokal**: Terapkan batas yang identik dengan backend (`image <= 10 MB`, `application/pdf <= 20 MB`, `video <= 50 MB` termasuk `video/quicktime` untuk kamera iOS `.mov`).

### Fase 4 — Keamanan Tautan Media di Mobile (Anti-XSS / Scheme Injection)

Jangan pernah memanggil `Linking.openURL(message.content)` secara membabi buta pada pesan bertipe `DOCUMENT`/`IMAGE`/`VIDEO`, karena skema berbahaya (`tel:`, `file:`, *custom deep-link scheme*) dapat dieksploitasi untuk *intent hijacking*:

```ts
import { Linking } from 'react-native';

export async function openSafeChatAttachment(rawUrl: string): Promise<boolean> {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') {
      return false;
    }
    const supported = await Linking.canOpenURL(parsed.toString());
    if (!supported) return false;
    await Linking.openURL(parsed.toString());
    return true;
  } catch {
    return false;
  }
}
```

---

## 4. Checklist Kesiapan Pra-Pengembangan Mobile

- [ ] Perbarui copywriting `ChatRoomScreen.tsx` agar merefleksikan **Transaction Chat** (terkait pesanan), bukan tanya stok pra-pembelian.
- [ ] Tambahkan tombol *"Chat Penjual"* pada layar Detail Pesanan mobile yang memanggil `POST /api/v1/chat/rooms` dengan `type: 'TRANSACTION'`.
- [ ] Perbaiki `src/core/realtime/socket.ts` (hapus rujukan namespace `/chat` dan `/payment`, tambahkan `path: '/socket.io/'` dan `auth.clientApp: 'b2c-storefront'`).
- [ ] Uji skenario *background/foreground* pada perangkat fisik iOS & Android untuk memastikan tidak terjadi duplikasi pesan (`clientMessageId`) dan tidak ada kebocoran koneksi socket.

---

## 5. Referensi Silang

- [Integrasi Chat UI di B2C Storefront](./b2c-storefront-chat-ui.md)
- [Autentikasi WebSocket & Koeksistensi Namespace](../20-business-flows/websocket-auth-and-namespace-coexistence.md)
- [Referensi WebSocket Gateway](../30-api-reference/websocket-gateway.md)
- [Referensi API Media Upload & SSE](../30-api-reference/media-upload-and-sse.md)
- [ADR-0002: Shared Socket.IO Namespace & Fastify Adapter](../90-decisions/ADR-0002-shared-socketio-namespace-and-fastify-adapter.md)
