---
title: Integrasi Chat UI di B2C Storefront (Next.js)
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

# Integrasi Chat UI di B2C Storefront (Next.js)

Panduan ini membedah secara menyeluruh arsitektur integrasi **Chat Module** pada aplikasi pembeli **B2C Storefront** (`b2c-workspace/apps/storefront`, Next.js App Router, port lokal `3000`) terhadap backend `larisin-monolith` (`PORT=8010` di `.env.example`, fallback `8000` di `src/main.ts`). Dokumen ini mencakup manajemen transportasi Socket.IO + SSE fallback, sinkronisasi *unread badge* 3-lapis, *optimistic UI reducer*, unggah media, pemisah tanggal pintar bahasa Indonesia, pengujian unit yang tersedia, serta daftar **7 bug & ketidaksesuaian aktual** yang terverifikasi di kode sumber beserta solusi konkretnya.

> [!NOTE] Lokasi Repositori Frontend
> Seluruh referensi file `b2c-workspace/apps/storefront/...` di dalam badan dokumen ini berada pada repositori frontend terpisah (`b2c-workspace`), bukan di dalam `larisin-monolith`. Kontrak backend yang mengikat tetap mengacu pada `source_of_truth` di `larisin-monolith`.

---

## 1. Peta Arsitektur File B2C Storefront

Struktur lapisan chat di `b2c-workspace/apps/storefront/src/` memisahkan secara bersih tanggung jawab transportasi, *state management*, *domain helper*, dan komponen UI:

```mermaid
flowchart TD
    subgraph UI ["Presentation Layer (App Router & Features)"]
        SHELL["ChatShell & ChatSidebar<br/>(src/features/chat/components/)"]
        ROOMPAGE["ChatRoomPage<br/>(src/app/chat/[roomId]/page.tsx)"]
        HEADER["ChatRoomHeader"]
        BUBBLE["ChatBubble & ChatDateDivider"]
        INPUT["ChatInputArea"]
    end

    subgraph State ["Hooks & Global Store Layer"]
        UNREAD_HOOK["useChatUnreadBadge.ts"]
        UNREAD_STORE["chatUnreadStore.ts (Zustand)"]
        ROOMS_HOOK["useChatRooms.ts"]
        ROOM_HOOK["useChatRoom.ts + chatMessages.reducer.ts"]
        SOCK_HOOK["useChatSocket.ts"]
    end

    subgraph Transport ["Transport & API Service Layer"]
        SVC["services/chatService.ts<br/>(b2cApi + normalizeChatRoomListResponse)"]
        SOCK["lib/socket.ts<br/>(Singleton Socket.IO + 20s Heartbeat)"]
        UPLOAD["features/chat/chatUpload.ts"]
    end

    subgraph Backend ["larisin-monolith"]
        REST["REST /api/v1/chat/*<br/>(RoomController + MessageController)"]
        SSE["SSE /api/v1/chat/sse/unread<br/>(SseController)"]
        WS["ChatGateway<br/>(Namespace / via /socket.io/)"]
    end

    SHELL --> ROOMS_HOOK
    ROOMPAGE --> ROOM_HOOK
    ROOMPAGE --> HEADER
    ROOMPAGE --> BUBBLE
    ROOMPAGE --> INPUT
    ROOM_HOOK --> SOCK_HOOK
    ROOM_HOOK --> SVC
    ROOMS_HOOK --> SVC
    INPUT --> UPLOAD
    UPLOAD --> SVC
    UNREAD_HOOK --> UNREAD_STORE
    UNREAD_HOOK --> SOCK
    UNREAD_HOOK -.->|"5s WS Failure Fallback"| SSE
    SOCK_HOOK --> SOCK
    SOCK_HOOK -->|"CustomEvent larisin:chat-read"| UNREAD_HOOK
    SVC -->|"HTTPS + HttpOnly Cookie lrs_b2c_at"| REST
    SOCK -->|"WSS /socket.io/ + auth.clientApp=b2c-storefront"| WS
```

| Lapisan | Path File di `b2c-workspace/apps/storefront/` | Tanggung Jawab Utama |
| --- | --- | --- |
| **Transport Socket** | `src/lib/socket.ts` | Singleton Socket.IO, resolusi URL dinamis (`NEXT_PUBLIC_CHAT_WS_URL`), `path: '/socket.io/'`, `withCredentials: true`, `auth: { clientApp: 'b2c-storefront' }`, *heartbeat* 20 detik, *halt reconnect* saat sesi gagal di-*refresh*. |
| **REST API Client** | `src/services/chatService.ts` | Pembungkus `b2cApi` untuk `createOrGetRoom`, `getRooms`, `getRoom`, `getMessages`, `uploadFile`, `getUnreadSummary`, `closeRoom`, serta `normalizeChatRoomListResponse`. |
| **Global Unread Store** | `src/store/chatUnreadStore.ts` | Zustand store *Single Source of Truth* (`unreadCount`, `setUnreadCount`, `decrementUnread`, `resetUnread`, `fetchUnreadCount`). |
| **Hooks** | `src/hooks/useChatUnreadBadge.ts` | Sinkronisasi *badge* navbar via 3 lapis (0ms *optimistic DOM event* + WS `unread_update` + 5s SSE fallback). *Lazy-load* `socket.io-client` hanya untuk user terautentikasi di luar halaman auth. |
| **Hooks** | `src/hooks/useChatRooms.ts` | Fetch & paginasi daftar inbox (`GET /api/v1/chat/rooms`), pencarian lokal, dan penyegaran daftar. |
| **Hooks** | `src/hooks/useChatRoom.ts` | Gabungan load metadata room + riwayat pesan (dibalik dari `DESC` ke kronologis `ASC`), `loadOlderMessages` berbasis `nextCursor`, integrasi `chatMessages.reducer.ts` dan `useChatSocket`. |
| **Hooks** | `src/hooks/useChatSocket.ts` | Join/rejoin room setelah `connect`, pengiriman pesan optimis dengan `clientMessageId`, rekonsiliasi ACK `WsAck` + timeout fallback, *typing debounce*, dan dispatch `larisin:chat-read`. |
| **Domain Helpers** | `src/features/chat/chatUpload.ts`, `chatErrors.ts`, `chatMessages.reducer.ts` | Validasi MIME/ukuran file sisi klien, pemetaan kode error backend ke pesan ramah pengguna, serta reducer status `SENDING` → `SENT` / `FAILED`. |
| **Komponen UI** | `src/features/chat/components/ChatShell.tsx`, `ChatSidebar.tsx`, `src/app/chat/[roomId]/components/{ChatRoomHeader,ChatBubble,ChatInputArea,ChatDateDivider}.tsx` | Tata letak *split-view* desktop/mobile, kartu konteks pesanan di header, gelembung pesan + status kirim, *auto-resize textarea*, dan pemisah tanggal bahasa Indonesia. |
| **Unit Tests** | `src/services/chatService.test.ts`, `src/features/chat/chatUpload.test.ts` | Pengujian normalisasi payload daftar room dan validasi ukuran/MIME unggahan file. |

---

## 2. Konfigurasi Koneksi WebSocket & Autentikasi Cookie

Di `b2c-workspace/apps/storefront/src/lib/socket.ts`, koneksi Socket.IO diarahkan **langsung ke backend monolith** (tidak melewati Next.js HTTP rewrites karena Next.js App Router tidak mendukung *WebSocket Upgrade 101*).

### Variabel Lingkungan Wajib

```bash
# b2c-workspace/apps/storefront/.env.local
# Pastikan port cocok dengan PORT monolith aktual (8000 atau 8010 sesuai .env monolith)
NEXT_PUBLIC_CHAT_WS_URL=http://localhost:8000
```

### Parameter Handshake yang Dikirim ke `ChatGateway`

```ts
// Ringkasan konfigurasi di b2c-workspace/apps/storefront/src/lib/socket.ts
const socket = io(resolveChatWsUrl(), {
  path: '/socket.io/',
  withCredentials: true,
  transports: ['websocket', 'polling'],
  autoConnect: false,
  auth: {
    clientApp: 'b2c-storefront',
  },
});
```

1. **Isolasi Cookie Per-App**: Karena `withCredentials: true` dan `auth.clientApp = 'b2c-storefront'`, browser otomatis mengirim cookie HttpOnly `lrs_b2c_at`. Di backend, `SocketAuthService` (`src/modules/auth/session/socket-auth.service.ts`) memverifikasi JWT terhadap audience `larisin:storefront` tanpa pernah membaca cookie B2B (`lrs_b2b_at`).
2. **Penyelarasan Hostname (`localhost` vs `127.0.0.1`)**: `resolveChatWsUrl()` menyelaraskan hostname target WebSocket dengan `window.location.hostname` saat pengembangan lokal agar kebijakan cookie *SameSite* tidak menggugurkan `lrs_b2c_at`.
3. **Heartbeat 20 Detik**: Setelah terhubung, klien mengirim event `heartbeat` setiap 20 detik untuk memperpanjang TTL kunci Redis `online:{userId}` (30 detik) di backend.
4. **Anti-Reconnect Storm (Passive Lifecycle)**: Jika `connect_error` mengembalikan `UNAUTHORIZED` atau `TOKEN_EXPIRED`, klien memanggil `refreshSession()` sekali; jika gagal, `socket.disconnect()` dipanggil secara eksplisit agar klien tidak membanjiri monolith dengan percobaan ulang tak terbatas.

---

## 3. Sinkronisasi Unread Badge 3-Lapis (WS Primary + 5s SSE Fallback)

`useChatUnreadBadge.ts` bekerja sama dengan `chatUnreadStore.ts` (Zustand) untuk memastikan angka *badge* di Navbar selalu sinkron tanpa *background polling*:

```mermaid
sequenceDiagram
    participant UI as Navbar / ChatRoom
    participant Store as chatUnreadStore (Zustand)
    participant WS as Socket.IO (ChatGateway)
    participant SSE as EventSource (/api/v1/chat/sse/unread)

    Note over UI,WS: Lapis 1 — 0ms Optimistic UI
    UI->>UI: useChatSocket.joinRoom() dispatch CustomEvent('larisin:chat-read')
    UI->>Store: Decrement / sync unread secara instan (0ms)

    Note over UI,WS: Lapis 2 — Primary Real-Time WebSocket
    WS-->>UI: emit('unread_update', { totalUnread })
    UI->>Store: setUnreadCount(totalUnread)

    Note over UI,SSE: Lapis 3 — Fallback SSE (Hanya jika WS gagal >= 5 detik)
    WS--xUI: connect_error berulang (timer 5000ms habis)
    UI->>SSE: new EventSource('/api/v1/chat/sse/unread', { withCredentials: true })
    SSE-->>UI: data: {"totalUnread": 3} (via EventEmitter2 chat.unread.{userId})
    UI->>Store: setUnreadCount(3)
    Note over UI,SSE: Saat WS kembali connect, EventSource langsung ditutup (Single Transport Guarantee)
```

- **Zero Overhead untuk Pengunjung Anonim**: `socket.io-client` dimuat menggunakan *dynamic `import('../lib/socket')`* hanya ketika `isAuthenticated === true` dan rute saat ini bukan halaman autentikasi (`/login`, `/register`, `/verify-otp`, `/forgot-password`, `/reset-password`).
- **Jaminan Transportasi Tunggal (*Single Transport Guarantee*)**: SSE **tidak** dibuka secara bersamaan dengan WebSocket. Timer 5 detik (`wsFailureTimer`) baru menyalakan `useSseFallback = true` jika koneksi Socket.IO gagal tersambung; begitu event `connect` diterima kembali, koneksi `EventSource` segera ditutup.

---

## 4. Alur Pesan Optimis, Paginasi Kronologis & Smart Date Divider

### A. Pengiriman Pesan Optimis (`useChatSocket.ts` & `chatMessages.reducer.ts`)

1. Saat pengguna menekan kirim, klien menghasilkan `clientMessageId` unik (UUID v4) dan segera menambahkan *bubble* ke state reducer dengan status `SENDING`.
2. Klien memanggil `socket.emit('send_message', { roomId, type, content, metadata, clientMessageId }, ackCallback)`.
3. Backend menyimpan pesan secara idempoten berdasarkan indeks unik `(senderId, clientMessageId)` di PostgreSQL dan mengembalikan amplop `WsAck` (`{ success: true, data: message }` tanpa key `event` di *top-level*).
4. Reducer menukar status pesan sementara menjadi `SENT` dan mengganti ID lokal dengan `message.id` dari server. Jika *callback* ACK mengalami *timeout* namun event broadcast `new_message` dengan `clientMessageId` yang sama tiba lebih dulu, reducer tetap melakukan rekonsiliasi secara mulus tanpa duplikasi. Jika gagal, status berubah menjadi `FAILED` dengan tombol kirim ulang (*retry*) menggunakan `clientMessageId` yang sama.

### B. Pembalikan Urutan Riwayat Pesan (`DESC` → `ASC`)

Endpoint `GET /api/v1/chat/rooms/:roomId/messages` mengembalikan pesan terurut `createdAt DESC` (terbaru di indeks `0`) agar *cursor pagination* efisien. Di `useChatRoom.ts`, seluruh halaman pesan (baik muatan awal maupun `loadOlderMessages`) **wajib dibalik (`.reverse()`)** sebelum dimasukkan ke daftar kronologis agar pesan terlama di atas dan pesan terbaru di bawah.

### C. Aturan Smart Indonesian Date Divider (`ChatDateDivider.tsx`)

Komponen pemisah tanggal menampilkan label yang mudah dibaca oleh pengguna Indonesia berdasarkan selisih hari kalender terhadap waktu lokal perangkat:

| Selisih Hari terhadap Hari Ini | Format Tampilan di UI | Contoh Output |
| --- | --- | --- |
| `0` hari (hari yang sama) | Teks statis | `Hari ini` |
| `1` hari lalu | Teks statis | `Kemarin` |
| `2` – `7` hari lalu | Nama hari bahasa Indonesia | `Senin`, `Selasa`, `Rabu`, `Kamis`, `Jumat`, `Sabtu`, `Minggu` |
| `> 7` hari (tahun yang sama atau berbeda) | Tanggal lengkap format Indonesia (`id-ID`) | `14 Nov 2026` / `14 November 2026` |

---

## 5. Pengujian Unit Eksisting di B2C Storefront

Berbeda dengan backend `src/modules/chat/` yang saat ini memiliki `0` file `.spec.ts`, B2C Storefront sudah memiliki 2 file unit test aktif:

1. `b2c-workspace/apps/storefront/src/services/chatService.test.ts` — memverifikasi `normalizeChatRoomListResponse()` agar tahan terhadap bentuk respons `GET /api/v1/chat/rooms` yang memiliki anomali amplop.
2. `b2c-workspace/apps/storefront/src/features/chat/chatUpload.test.ts` — memverifikasi `validateChatUploadFile()` terhadap batas ukuran `10 MB` (gambar), `20 MB` (PDF), dan `50 MB` (video) serta daftar putih tipe MIME.

```bash
# Jalankan unit test dan type-check dari direktori b2c-workspace
pnpm --filter storefront type-check
pnpm --filter storefront test
```

---

## 6. Tujuh Bug & Ketidaksesuaian Aktual B2C (Code-Verified 2026)

> [!WARNING] Implementation Note: 7 Temuan Klien B2C yang Perlu Diperbaiki
> Audit silang antara `b2c-workspace/apps/storefront` dan `larisin-monolith` menemukan **7 bug / ketidaksesuaian aktif** (termasuk **1 kerentanan P0 Stored XSS**). Pastikan seluruh item di bawah masuk ke sprint perbaikan sebelum rilis produksi.

| # | Severitas | Lokasi File & Baris (di `b2c-workspace/apps/storefront/`) | Masalah Aktual | Dampak ke Pengguna / Keamanan | Solusi Konkret |
| --- | :---: | --- | --- | --- | --- |
| **1** | **P0** | `src/app/chat/[roomId]/components/ChatBubble.tsx:77-80` | Pesan bertipe dokumen/tautan dirender langsung sebagai `<a href={message.content}>` tanpa memvalidasi protokol URL (`http:`/`https:`). Digabung dengan temuan backend **P0-4** (URL media tidak divalidasi di `ChatMessagingService`). | **Stored XSS**: Pengirim jahat dapat menyisipkan payload `javascript:...` pada `content`; saat penerima mengklik lampiran, skrip dieksekusi di origin Storefront. | Buat helper `getSafeMediaUrl(url)` yang hanya mengizinkan protokol `https:` (atau `http:` di lokal) dari origin File Gateway/CDN yang diizinkan; blokir protokol `javascript:`/`data:` dan tambahkan `rel="noopener noreferrer"`. |
| **2** | **P1** | `src/app/chat/[roomId]/components/ChatRoomHeader.tsx:35,55-56` | Header membaca status *online* statis dari `room.shopInfo.isOnline` alih-alih melacak state *presence* reaktif dari event WebSocket `presence_update`. | Indikator *online/offline* di dalam ruang obrolan tidak pernah berubah secara *real-time* saat penjual bergabung atau meninggalkan room. | Hubungkan state `isPeerOnline` dari `useChatSocket` (yang mendengarkan `presence_update`) ke `ChatRoomHeader` sebagai sumber kebenaran utama di dalam room. |
| **3** | **P2** | `src/features/chat/components/ChatSidebar.tsx:202` | Merender titik hijau online berdasarkan `room.shopInfo?.isOnline`, sedangkan backend `RoomService.findRoomsByUserId` (`src/modules/chat/service/room.service.ts:308`) meng-*hardcode* `isOnline: true` (**P2-1**). | Seluruh toko di daftar inbox selalu tampak sedang "Online" walaupun sedang *offline* berhari-hari, menurunkan kepercayaan pembeli. | Perbaiki backend `room.service.ts:308` agar mengecek Redis `online:{vendorId}` via `MGET`/`EXISTS`, atau sembunyikan indikator hijau di sidebar hingga backend menyajikan status aktual. |
| **4** | **P2** | `src/hooks/useChatRooms.ts` | Daftar inbox tidak mendengarkan event WebSocket untuk memperbarui preview `lastMessage`, urutan room, atau `unreadCount` untuk room yang belum sedang dibuka (*unjoined rooms*). | Saat pembeli berada di `/chat` atau di Room A dan pesan masuk di Room B, sidebar Room B tidak otomatis naik ke atas maupun memperbarui pratinjau pesan tanpa *refresh* manual. | Di backend (`ChatGateway`), pancarkan ringkasan pesan baru ke `user:${participant.userId}` (`inbox_update` atau payload minimal pada `unread_update`), lalu perbarui cache list di `useChatRooms.ts` secara reaktif. |
| **5** | **P2** | `src/features/chat/chatUpload.ts:11-19` | `CHAT_ALLOWED_MIME_TYPES` hanya mencantumkan `video/mp4` dan `video/webm`, tetapi menghilangkan `video/quicktime` (`.mov`), `video/x-msvideo` (`.avi`), dan `video/x-matroska` (`.mkv`) yang sebenarnya diizinkan backend (`message.controller.ts:81-92`). | Pengguna iPhone/iOS tidak dapat mengunggah rekaman video unboxing `.mov` karena langsung ditolak oleh validasi klien sebelum mencapai backend. | Tambahkan `'video/quicktime'`, `'video/x-msvideo'`, dan `'video/x-matroska'` ke `CHAT_ALLOWED_MIME_TYPES` serta perbarui unit test `chatUpload.test.ts`. |
| **6** | **P3** | `src/services/chatService.ts:149` | Signature `getMessages` menyediakan parameter `direction?: 'before' \| 'after'`, tetapi `MessageController.getMessageHistory` (`src/modules/chat/controller/message.controller.ts:46-54`) hanya membaca `cursor` dan `limit` (mengabaikan `direction`). | Kontrak TypeScript klien menipu developer seolah-olah paginasi dua arah didukung di server. | Hapus parameter `direction` dari signature `chatService.getMessages` agar 100% selaras dengan kontrak REST backend. |
| **7** | **P3** | `src/services/chatService.ts:135` | Tipe respons mengharapkan `{ items, meta }`, sedangkan `GET /api/v1/chat/rooms` (`room.controller.ts:71-82`) melakukan *early-return* manual yang melewatkan pembungkus `ResponseInterceptor` (**P2-5**). Saat ini dimitigasi oleh `normalizeChatRoomListResponse`. | Ketergantungan pada *defensive normalizer* di klien karena ketidakseragaman amplop REST backend. | Pertahankan `normalizeChatRoomListResponse` sampai backend **P2-5** diselesaikan dan mengembalikan amplop `ResponseInterceptor` standar `{ success, statusCode, message, data, error, meta }`. |

### Contoh Patch Keamanan untuk P0 Stored XSS (`ChatBubble.tsx`)

```ts
// Helper sanitasi URL media yang direkomendasikan di src/features/chat/chatUpload.ts
export function getSafeMediaUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}
```

---

## 7. Referensi Silang

- [Integrasi Chat UI di B2B Vendor Portal](./b2b-vendor-chat-ui.md)
- [Referensi API REST Rooms & Messages](../30-api-reference/rooms-and-messages-rest.md)
- [Referensi API Media Upload & SSE](../30-api-reference/media-upload-and-sse.md)
- [Referensi WebSocket Gateway](../30-api-reference/websocket-gateway.md)
- [Kontrol Keamanan & Backlog 24 Temuan](../40-security/security-controls.md)
- [RCA Delivery, Optimistic UI & Unread Sync 2026](../99-history/2026-websocket-delivery-optimistic-ui-and-unread-sync-rca.md)
