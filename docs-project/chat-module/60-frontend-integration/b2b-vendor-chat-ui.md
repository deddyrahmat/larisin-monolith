---
title: Integrasi Chat UI di B2B Vendor Portal (Microfrontend Remote Vendor)
module: chat-module
doc_type: how-to
status: stable
owner: "@team-chat"
last_reviewed: 2026-11-27
source_of_truth:
  - src/modules/chat/controller/room.controller.ts
  - src/modules/chat/controller/message.controller.ts
  - src/modules/chat/controller/sse.controller.ts
  - src/modules/chat/gateway/chat.gateway.ts
  - src/modules/chat/service/room.service.ts
  - src/core/adapters/socket-io.adapter.ts
  - src/core/ws/ws-ack.ts
  - src/modules/auth/session/socket-auth.service.ts
---

# Integrasi Chat UI di B2B Vendor Portal (Microfrontend Remote Vendor)

Panduan ini mendokumentasikan implementasi **Chat Module** pada portal penjual **B2B Seller Center** (`b2b-workspace/apps/remote-vendor`, React + Rspack Module Federation, port lokal `4002`), termasuk siklus hidup koneksi WebSocket yang terisolasi pada rute `/chat`, integrasi tombol **"Chat Pembeli"** di halaman detail pesanan, gerbang RBAC `chat:read`, serta **5 bug & ketidaksesuaian aktual** yang terverifikasi di kode sumber.

> [!NOTE] Cakupan Workspace B2B
> Di dalam repositori `b2b-workspace`, **seluruh kode dan antarmuka Chat hanya berada di `apps/remote-vendor`**. Tiga paket/aplikasi lainnya — `packages/shared-api`, `apps/remote-admin` (Super Admin), dan `apps/host-app` — saat ini memiliki **0 kode dan 0 antarmuka Chat**. Akibatnya, Super Admin belum memiliki antarmuka UI untuk mediasi chat sengketa (selaras dengan temuan backend **P1-4**).

---

## 1. Peta Arsitektur File B2B Remote Vendor

Berbeda dari B2C Storefront yang membuka koneksi WebSocket sejak halaman beranda untuk *unread badge* navbar, B2B Remote Vendor menerapkan **Scoped WebSocket Lifecycle** agar halaman operasional berat lainnya (`/`, `/products`, `/orders`, `/wallet`, `/reports`) bebas dari *overhead* koneksi socket dan *heartbeat*.

```mermaid
flowchart TD
    subgraph Entry ["Titik Masuk Navigasi Vendor"]
        SIDEBAR["VendorSidebar.tsx:24<br/>Menu /chat (Gate: chat:read)"]
        ORDER["OrderDetailPage.tsx:354-385<br/>Tombol 'Chat Pembeli'"]
    end

    subgraph ChatPages ["Halaman & Komponen Chat (apps/remote-vendor)"]
        CHATPAGE["pages/chat/ChatPage.tsx<br/>(Mount: socket.connect / Unmount: destroySocket)"]
        ROOMPAGE["pages/chat/ChatRoomPage.tsx<br/>(Upload Media + Input + Header Order)"]
        BUBBLE["components/ChatMessageBubble.tsx"]
        DIVIDER["components/ChatDateDivider.tsx"]
    end

    subgraph HooksTransport ["Hooks & Transport Layer"]
        ROOM_HOOK["hooks/useChatRoom.ts + chatMessages.reducer.ts"]
        SOCK_HOOK["hooks/useChatSocket.ts"]
        SVC["services/chat.service.ts"]
        SOCK["lib/socket.ts<br/>(APP_API_URL + auth.clientApp=b2b-portal)"]
    end

    subgraph Backend ["larisin-monolith"]
        REST["REST /api/v1/chat/*<br/>(Cookie lrs_b2b_at + Header X-Client-App)"]
        WS["ChatGateway<br/>(Namespace / via /socket.io/)"]
    end

    SIDEBAR --> CHATPAGE
    ORDER -->|"POST /api/v1/chat/rooms"| SVC
    ORDER -->|"Navigate /chat/:roomId"| CHATPAGE
    CHATPAGE --> ROOMPAGE
    CHATPAGE --> SOCK
    ROOMPAGE --> ROOM_HOOK
    ROOMPAGE --> BUBBLE
    ROOMPAGE --> DIVIDER
    ROOM_HOOK --> SOCK_HOOK
    ROOM_HOOK --> SVC
    SOCK_HOOK --> SOCK
    SVC --> REST
    SOCK -->|"WSS /socket.io/ + auth.clientApp=b2b-portal"| WS
```

| Komponen | Path File di `b2b-workspace/apps/remote-vendor/` | Tanggung Jawab Utama |
| --- | --- | --- |
| **Menu Sidebar** | `src/components/layout/VendorSidebar.tsx:24` | Menampilkan menu `Pesan (Chat)` (`/chat`) hanya jika akun vendor/staf memiliki izin `chat:read`. |
| **Aksi dari Order** | `src/pages/orders/OrderDetailPage.tsx:354-385` | Tombol *"Chat Pembeli"* memanggil `POST /api/v1/chat/rooms` (`type: 'TRANSACTION'`, `orderId`, `shopId`) lalu mengarahkan penjual ke `/chat/:roomId`. |
| **Transport Socket** | `src/lib/socket.ts` | Singleton Socket.IO ke `APP_API_URL` (fallback `http://localhost:8000`), `path: '/socket.io/'`, `withCredentials: true`, `auth: { clientApp: 'b2b-portal' }`, *session refresh* via `@larisin-b2b/shared-api`, dan `destroySocket()`. |
| **REST Client** | `src/services/chat.service.ts` | Klien HTTP untuk daftar room (`GET /api/v1/chat/rooms` dengan header konteks toko), detail room, riwayat pesan, buat room, unggah lampiran ke `POST /api/v1/chat/rooms/:roomId/upload`, dan tutup room. |
| **Inbox & Lifecycle** | `src/pages/chat/ChatPage.tsx` | Memuat daftar percakapan pembeli, mengaktifkan koneksi socket saat halaman `/chat` di-*mount*, memutus koneksi via `destroySocket()` saat *unmount*, dan melakukan *0ms optimistic clear* pada badge room saat diklik. |
| **Ruang Obrolan** | `src/pages/chat/ChatRoomPage.tsx` | Menampilkan konteks pesanan pembeli, daftar pesan, form balas, dan *upload handler* (`image <= 10MB`, `video <= 50MB`, `doc <= 20MB`). |
| **Komponen Pesan** | `src/pages/chat/components/ChatMessageBubble.tsx`, `ChatDateDivider.tsx` | Merender teks, gambar, video, dokumen, status kirim, serta pemisah tanggal bahasa Indonesia. |
| **Hooks & Reducer** | `src/hooks/useChatRoom.ts`, `src/hooks/useChatSocket.ts`, `src/features/chat/chatMessages.reducer.ts`, `chatErrors.ts` | Memuat detail room + 50 pesan terakhir (`.reverse()`), bergabung ke room saat `connect`/reconnect, menangani `WsAck` dan rekonsiliasi pesan optimis. |

---

## 2. Konfigurasi WebSocket, Autentikasi Portal & Scoped Lifecycle

### Konfigurasi `lib/socket.ts`

```ts
// Ringkasan konfigurasi di b2b-workspace/apps/remote-vendor/src/lib/socket.ts
const wsUrl = resolveChatWsUrl(); // process.env.APP_API_URL || 'http://localhost:8000'
const socket = io(wsUrl, {
  path: '/socket.io/',
  withCredentials: true,
  transports: ['websocket', 'polling'],
  autoConnect: false,
  auth: {
    clientApp: 'b2b-portal',
  },
});
```

- **Audience & Cookie Terisolasi**: Mengirim `auth.clientApp = 'b2b-portal'` membuat `SocketAuthService` di monolith hanya mengekstrak cookie HttpOnly `lrs_b2b_at` dan memverifikasi klaim `aud = 'larisin:portal'`.
- **Lifecycle Terbatas pada `/chat`**:
  1. Saat vendor berada di Dashboard, Produk, atau Pesanan, `socket` tetap `null` (`disconnected`).
  2. Ketika vendor membuka rute `/chat`, `ChatPage.tsx` memanggil `getSocket().connect()`.
  3. Saat vendor meninggalkan `/chat`, fungsi cleanup `useEffect` memanggil `destroySocket()` sehingga tidak ada *heartbeat* atau koneksi *idle* yang membebani monolith.
- **Konsekuensi Desain**: Karena tidak ada koneksi WebSocket global di luar `/chat`, sidebar portal vendor belum menampilkan *real-time unread badge* secara otomatis.

### Mengapa Native `EventSource` (SSE) Tidak Bisa Langsung Dipakai di B2B

Portal B2B berjalan dengan mekanisme identifikasi klien melalui header HTTP `X-Client-App: b2b-portal` (dan cookie `lrs_b2b_at`) untuk membedakan audiens JWT pada `JwtAuthGuard`. Browser native `window.EventSource` **tidak mendukung *custom HTTP request headers*** seperti `X-Client-App` maupun `Authorization`. Oleh karena itu:

1. Jika B2B ingin menambahkan *unread badge* pada `VendorSidebar.tsx` melalui SSE `GET /api/v1/chat/sse/unread`, klien **tidak bisa** memakai `new EventSource(...)` polos kecuali backend menerima query/cookie otomatis dari `lrs_b2b_at` atau klien menggunakan pustaka streaming berbasis `fetch()` (`@microsoft/fetch-event-source`) yang mampu menyertakan header `X-Client-App: b2b-portal`.
2. Alternatif paling ringan tanpa *custom header* SSE adalah panggilan REST `GET /api/v1/chat/unread-summary` saat transisi rute di `VendorSidebar` (atau memperluas `JwtAuthGuard` agar mendeteksi cookie `lrs_b2b_at` secara aman pada rute SSE khusus portal).

---

## 3. Alur Tombol "Chat Pembeli" di Halaman Pesanan

Pada `b2b-workspace/apps/remote-vendor/src/pages/orders/OrderDetailPage.tsx:354-385`:

1. Penjual mengklik tombol **"Chat Pembeli"** pada detail sebuah `SubOrder`.
2. Klien memanggil `chatService.createOrGetRoom({ type: 'TRANSACTION', orderId: subOrder.id, shopId: subOrder.shopId })`.
3. Backend (`RoomService.createOrGetRoom`) memverifikasi bahwa `order.shopId === dto.shopId`, memvalidasi pemilik toko atau staf berizin (`chat:read` / `order:read`), serta memeriksa apakah pesanan masih dalam fase aktif, sengketa, atau **jendela garansi 7 hari pasca-`COMPLETED`**.
4. Jika room sudah ada (termasuk jika sebelumnya `CLOSED` namun pesanan masuk sengketa), backend mengembalikan room yang sama (atau membukanya kembali) dengan `isExisting: true`, lalu UI menavigasikan penjual ke `/chat/:roomId`.

---

## 4. Lima Bug & Ketidaksesuaian Aktual B2B (Code-Verified 2026)

> [!WARNING] Implementation Note: 5 Temuan Klien B2B yang Perlu Diperbaiki
> Sama seperti B2C, audit terhadap `b2b-workspace/apps/remote-vendor` menemukan **5 bug & celah aktif**, termasuk **1 kerentanan P0 Stored XSS** dan ketidakcocokan daftar putih file unggahan.

| # | Severitas | Lokasi File & Baris (di `b2b-workspace/apps/remote-vendor/`) | Masalah Aktual | Dampak ke Pengguna / Keamanan | Solusi Konkret |
| --- | :---: | --- | --- | --- | --- |
| **1** | **P0** | `src/pages/chat/components/ChatMessageBubble.tsx:59,64-66` | Merender pesan dokumen/lampiran dengan `<a href={message.content}>` dan membuka pratinjau lewat `window.open(message.content, '_blank')` tanpa validasi skema URL. | **Stored XSS & Open Redirect**: Pembeli jahat dapat mengirim URL `javascript:...` atau tautan phishing melalui pesan `IMAGE`/`VIDEO`/`DOCUMENT` (memanfaatkan temuan backend **P0-4**), membahayakan akun penjual/staf portal B2B. | Terapkan utilitas `getSafeMediaUrl(url)` yang mewajibkan protokol `https:` (dan allowlist host File Gateway/CDN) sebelum memasukkan ke `href` atau `window.open(..., '_blank', 'noopener,noreferrer')`. |
| **2** | **P1** | `src/pages/chat/ChatRoomPage.tsx:67,267` | Validasi klien menerima dokumen Word (`file.type.includes('word') \|\| file.type.includes('document')`, yakni `.doc`/`.docx`), sedangkan backend `MessageController.uploadFile` (`src/modules/chat/controller/message.controller.ts:81-92`) hanya mengizinkan `application/pdf` untuk dokumen. | Penjual dapat memilih file `.doc`/`.docx` dari dialog browser, file terunggah penuh ke jaringan, lalu selalu ditolak oleh backend dengan `400 Bad Request` (`INVALID_FILE_TYPE`). | Batasi atribut `accept` dan pengecekan `isDoc` di `ChatRoomPage.tsx` hanya ke `application/pdf` (`.pdf`), serta sinkronkan daftar video dengan 5 MIME video backend (`mp4`, `webm`, `mov`, `avi`, `mkv`). |
| **3** | **P2** | `src/pages/chat/ChatPage.tsx:63-94` | Daftar percakapan di sidebar `/chat` hanya menerima event `new_message` untuk room yang sedang aktif di-*join*. Room lain yang belum dibuka tidak ikut ter-*join* di Socket.IO. | Ketika penjual sedang membalas Pembeli A dan Pembeli B mengirim pesan baru, daftar sidebar Pembeli B tidak menerima pembaruan *lastMessage* atau urutan baru secara *real-time* tanpa muat ulang. | Perluas event backend ke personal room `user:${userId}` (mis. `inbox_update` berisi `{ roomId, lastMessage, unreadCount }`) dan tangkap di `ChatPage.tsx` untuk memperbarui daftar room secara *immutable*. |
| **4** | **P2** | `src/hooks/useChatRoom.ts:37` | Memanggil `chatService.getMessages(roomId, { limit: 50 })` sekali saat mount tanpa menyimpan `nextCursor` maupun fungsi `loadOlderMessages`. | Percakapan transaksi panjang (> 50 pesan, misalnya saat mediasi retur atau bukti pengemasan berulang) terpotong dan pesan lama tidak bisa digulir ke atas oleh penjual. | Simpan `nextCursor` dan `hasMore` dari respons `GET /api/v1/chat/rooms/:roomId/messages`, tambahkan tombol/scroll *"Muat pesan sebelumnya"* seperti `useChatRoom.ts` di B2C Storefront. |
| **5** | **P2** | `src/pages/chat/ChatRoomPage.tsx` & `src/components/layout/VendorSidebar.tsx:24` | Sidebar memeriksa `chat:read`, tetapi `ChatRoomPage.tsx` tidak memeriksa izin `chat:reply` untuk menonaktifkan kotak input & tombol upload bagi staf *read-only*. Selain itu, `VendorSidebar.tsx` tidak menampilkan *badge* jumlah pesan belum terbaca. | Staf dengan peran *read-only* tetap melihat form balas aktif (dan saat ini juga belum ditolak backend — **P1-4**); penjual tidak sadar ada pesan pembeli baru saat berada di menu lain. | Cek `hasPermission('chat:reply')` untuk menyembunyikan/menonaktifkan input balasan dan tampilkan banner *Read-Only*; tambahkan indikator *unread* di `VendorSidebar` menggunakan `GET /api/v1/chat/unread-summary` saat navigasi rute atau `@microsoft/fetch-event-source` ke SSE. |

---

## 5. Checklist Verifikasi Lokal B2B ↔ B2C

```bash
# 1. Pastikan monolith berjalan di port 8000 (atau samakan APP_API_URL dengan PORT monolith)
# 2. Jalankan type-check di b2b-workspace
pnpm --filter remote-vendor type-check
```

Skenario uji manual minimum sebelum rilis:

1. Login sebagai **Vendor Owner** di portal B2B (`:4002`), buka menu **Pesanan Masuk** → detail pesanan → klik **"Chat Pembeli"**, pastikan masuk ke `/chat/:roomId` tanpa error `400`/`403`.
2. Kirim pesan teks dan gambar JPG/PNG dari B2B, pastikan muncul secara *real-time* di B2C Storefront (`:3000`) beserta `senderInfo` nama toko yang akurat.
3. Pindah dari `/chat` ke `/orders` di portal B2B dan verifikasi di DevTools Network tab bahwa koneksi WebSocket `/socket.io/` ditutup bersih oleh `destroySocket()`.

---

## 6. Referensi Silang

- [Integrasi Chat UI di B2C Storefront](./b2c-storefront-chat-ui.md)
- [Roadmap Chat Mobile (React Native / Expo)](./mobile-chat-and-realtime-roadmap.md)
- [Katalog Permission & Guard RBAC](../40-security/permission-catalog.md)
- [Kontrol Keamanan & Backlog 24 Temuan](../40-security/security-controls.md)
- [Panduan Mengamankan Endpoint & WS](../50-guides/protecting-chat-endpoints-and-ws.md)
