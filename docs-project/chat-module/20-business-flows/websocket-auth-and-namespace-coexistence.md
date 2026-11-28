---
title: Autentikasi WebSocket & Koeksistensi Namespace Bersama PaymentGateway
module: chat-module
doc_type: explanation
status: stable
owner: "@team-chat"
last_reviewed: 2026-11-27
source_of_truth:
  - src/main.ts
  - src/core/adapters/socket-io.adapter.ts
  - src/modules/auth/session/socket-auth.service.ts
  - src/modules/auth/session/client-app.ts
  - src/modules/chat/gateway/chat.gateway.ts
  - src/modules/chat/gateway/ws-jwt.guard.ts
  - src/modules/chat/gateway/socket-with-user.interface.ts
  - src/modules/payment/controller/payment.gateway.ts
  - src/core/exceptions/GlobalExceptionFilter.ts
---

# Autentikasi WebSocket & Koeksistensi Namespace Bersama PaymentGateway

## 1. Konteks, Aktor & Prakondisi

- **Tujuan Bisnis**: Menyediakan saluran WebSocket Socket.IO yang aman, bebas *race condition* autentikasi, dan terisolasi antar aplikasi (`b2c-storefront` vs `b2b-portal`) di atas server HTTP **Fastify** tunggal, sambil berbagi path `/socket.io/` dan namespace default `/` secara harmonis antara **ChatGateway** (`ChatModule`) dan **PaymentGateway** (`PaymentModule`).
- **Aktor Terlibat**:
  - **B2C Storefront Client (`clientApp: 'b2c-storefront'`)**: Terautentikasi menggunakan JWT ber-audience `larisin:storefront` (in-memory token atau cookie `lrs_b2c_at`).
  - **B2B Seller Center Client (`clientApp: 'b2b-portal'`)**: Terautentikasi menggunakan JWT ber-audience `larisin:portal` (in-memory token atau cookie `lrs_b2b_at`).
  - **Payment Waiting Room Client**: Membuka koneksi `/socket.io/?orderId=<id>` menuju `PaymentGateway`.
  - **SocketIoAdapter, ChatGateway, PaymentGateway, SocketAuthService & WsJwtGuard**: Mengelola inisialisasi server Socket.IO, pemilahan handshake, verifikasi JWT, dan proteksi per event.
- **Prakondisi**:
  - `src/main.ts:101` mendaftarkan `app.useWebSocketAdapter(new SocketIoAdapter(app))`.
  - Klien menggunakan `socket.io-client` v4 (kompatibel dengan `socket.io` `4.8.3` dan `allowEIO3: true`).

---

## 2. Diagram Alur (Sequence Diagram)

```mermaid
sequenceDiagram
    autonumber
    actor Client as Client (socket.io-client)
    participant Adapter as SocketIoAdapter (Fastify http.Server + serverCache)
    participant MW as ChatGateway.afterInit (server.use Middleware)
    participant Auth as SocketAuthService
    participant CGW as ChatGateway
    participant PGW as PaymentGateway

    Note over Adapter: Bootstrap: ChatGateway & PaymentGateway berbagi 1 Server via serverCache["httpServer:/socket.io/"]

    Client->>Adapter: Handshake /socket.io/ (auth: { token?, clientApp }, query: { orderId?, token? }, headers)
    Adapter->>Adapter: Evaluasi CORS (WARNING: origin: true override dari Gateway!)
    Adapter->>MW: Jalankan server.use(socket, next)

    alt Handshake Membawa query.orderId (Koneksi Payment)
        MW-->>PGW: next() (Bypass Auth Chat!)
        PGW->>Auth: PaymentGateway.handleConnection() autentikasi & cek canAccessOrderPayment
        CGW->>CGW: ChatGateway.handleConnection() -> !socket.userId -> return segera
    else Handshake Tanpa query.orderId (Koneksi Chat)
        MW->>Auth: authenticate(socket.handshake)
        Auth->>Auth: Resolve clientApp (b2b-portal vs b2c-storefront)
        Auth->>Auth: 4-Tier Token Extract: auth.token -> query.token -> Bearer -> app-scoped cookie
        Auth->>Auth: jwtService.verifyAsync(token, { secret: JWT_SECRET || fallback })
        Auth->>Auth: Cek typ === 'access' dan aud === CLIENT_APPS[clientApp].aud
        alt Token Valid
            Auth-->>MW: SocketPrincipal { userId, role, clientApp }
            MW->>MW: Pasang socket.userId, socket.userRole, socket.data.*
            MW-->>CGW: next() -> handleConnection() -> Redis online + join("user:{userId}")
            PGW->>PGW: PaymentGateway.handleConnection() -> !orderId -> return segera
        else Token Gagal / Expired / Audience Mismatch
            Auth-->>MW: SocketAuthError (UNAUTHORIZED / TOKEN_EXPIRED / SESSION_AUDIENCE_MISMATCH / INVALID_TOKEN)
            MW-->>Client: next(err) dengan err.data = { code, message } -> event "connect_error"
        end
    end
```

---

## 3. Tahapan Eksekusi & Aturan Bisnis

### 3.1 `SocketIoAdapter`: Jembatan NestJS + Fastify & `serverCache`

1. `IoAdapter` bawaan `@nestjs/platform-socket.io` tidak kompatibel langsung dengan `FastifyAdapter` karena `app.getHttpAdapter().getInstance()` mengembalikan instance Fastify, bukan Node.js `http.Server`.
2. `SocketIoAdapter.createIOServer()` (`src/core/adapters/socket-io.adapter.ts:28-120`) mengambil `fastifyInstance?.server ?? fastifyInstance` lalu memasang `new Server(httpServer, optionsWithCors)`.
3. Karena baik `ChatGateway` maupun `PaymentGateway` menggunakan `port` default (`0`/kosong) dan `path: '/socket.io/'`, `SocketIoAdapter` menyimpan instance `Server` pertama di `this.serverCache.set('httpServer:/socket.io/', io)` (`L115`). Ketika gateway kedua memanggil `createIOServer()`, adapter mengembalikan instance yang sama (`L35-41`) alih-alih membuat dua server bentrok di port yang sama.

### 3.2 Pemilahan Koneksi pada Namespace `/` Bersama

1. **Sisi `ChatGateway.afterInit()` (`chat.gateway.ts:53-75`)**:
   - Memasang middleware `server.use(...)` yang dieksekusi **sebelum** event `connect` dikirim ke klien, sehingga menghilangkan *race condition* ketika klien langsung mengirim `join_room` sesaat setelah terhubung.
   - Jika `socket.handshake.query?.orderId` bernilai *truthy*, middleware langsung memanggil `next()` agar handshake tidak diblokir dan diteruskan ke `PaymentGateway`.
   - Pada `handleConnection()`, baris pertama mengecek `if (!socket.userId) return;` (`L81`) sehingga socket milik `PaymentGateway` tidak didaftarkan sebagai online chat.
2. **Sisi `PaymentGateway.handleConnection()`**:
   - Baris pertama memeriksa keberadaan `query?.orderId`; jika kosong, langsung berhenti tanpa memutus koneksi chat.

### 3.3 Ekstraksi Token 4-Lapis & Isolasi `clientApp` (`SocketAuthService`)

`src/modules/auth/session/socket-auth.service.ts` memvalidasi koneksi chat secara ketat per aplikasi:

1. **Resolusi `clientApp` (`L60-61`)**:
   - Jika `handshake.auth?.clientApp === 'b2b-portal'` → `b2b-portal` (`aud: 'larisin:portal'`, cookie `lrs_b2b_at`).
   - Selain itu (termasuk kosong) → default `b2c-storefront` (`aud: 'larisin:storefront'`, cookie `lrs_b2c_at`).
2. **Prioritas Ekstraksi Token 4-Lapis (`L119-162`)**:
   1. `handshake.auth.token` (prioritas tertinggi; paling aman karena tidak masuk URL/access log).
   2. `handshake.query.token` (query string — tidak disarankan di produksi karena rentan tercatat di log proxy).
   3. `handshake.headers.authorization` (format `Bearer <token>`).
   4. `handshake.headers.cookie` — **Strict App-Scoped Cookie**: hanya membaca nama access cookie milik `clientApp` terkait (`lrs_b2c_at` atau `lrs_b2b_at`) **tanpa cross-app fallback**.
3. **Verifikasi JWT & Klaim (`L72-116`)**:
   - Memverifikasi tanda tangan HMAC simetris via `jwtService.verifyAsync(token, { secret })` (bukan asimetris).
   - Menolak token kedaluwarsa dengan kode `TOKEN_EXPIRED`.
   - Jika klaim `typ` ada dan `typ !== 'access'` → tolak dengan `INVALID_TOKEN` (mencegah pemakaian refresh token).
   - Jika klaim `aud` ada dan `aud !== expectedAud` → tolak dengan `SESSION_AUDIENCE_MISMATCH` (mencegah sesi B2C dipakai di portal B2B atau sebaliknya).
   - Menetapkan `userId = payload.sub || payload.userId || ''` dan `role = payload.primaryRole || payload.role || 'CUSTOMER'`.

### 3.4 Perlindungan Event dengan `WsJwtGuard`

- `WsJwtGuard` (`src/modules/chat/gateway/ws-jwt.guard.ts`) memeriksa `if (!socket.userId) throw new WsException({ code: 'UNAUTHORIZED', ... })`.
- Dipasang pada **6 dari 7** handler `@SubscribeMessage`: `join_room`, `leave_room`, `send_message`, `typing_start`, `typing_stop`, `mark_as_read`.
- Handler **`heartbeat` (`L227-233`) sengaja tidak memakai `@UseGuards(WsJwtGuard)`** dan hanya memeriksa `if (socket.userId)` secara internal sebelum memanggil `refreshOnlineStatus()`, sehingga socket `PaymentGateway` atau socket anonim tetap menerima `wsOk({ ok: true })` tanpa melempar error.

---

## 4. Kontrak Data & Efek Samping (Database, Redis, Events)

- **Error Handshake (`connect_error`)**: Klien `socket.io-client` menerima objek `err` dengan `err.message` dan `err.data = { code: 'UNAUTHORIZED' | 'TOKEN_EXPIRED' | 'SESSION_AUDIENCE_MISMATCH' | 'INVALID_TOKEN', message: string }`.
- **Properti Terpasang pada Socket**: `socket.userId`, `socket.userRole`, `socket.data.userId`, `socket.data.userRole`, `socket.data.clientApp`.
- **Efek Samping `handleConnection`**: Menulis `online:{userId}` (EX 30s), `HSET online_map {userId} {socketId}`, dan `socket.join('user:' + socket.userId)`.

---

## 5. Penanganan Error & Edge Cases

| Skenario | Kode Error | Dampak ke Klien |
|---|---|---|
| Token tidak ditemukan di 4 sumber | `UNAUTHORIZED` | Koneksi ditolak di tahap handshake (`connect_error`); klien harus login ulang. |
| Access token sudah kedaluwarsa | `TOKEN_EXPIRED` | Klien memicu refresh token REST lalu melakukan reconnect Socket.IO dengan token baru. |
| Token B2C dikirim dengan `clientApp: 'b2b-portal'` (atau sebaliknya) | `SESSION_AUDIENCE_MISMATCH` | Koneksi ditolak; memastikan isolasi sesi antar portal. |
| Klien mengirim event chat (mis. `join_room`) memakai koneksi `?orderId=...` (socket payment tanpa `socket.userId`) | `WsException` (`UNAUTHORIZED`) | `WsJwtGuard` memblokir panggilan! `GlobalExceptionFilter` mengirim `{ success: false, error: { code: 'UNAUTHORIZED', ... } }` ke ACK callback & event `exception`. |

---

## 6. Batasan Keamanan, Performa & Implementation Notes

> [!WARNING] Implementation Note: 4 Temuan Keamanan Kritis pada Lapisan WebSocket Auth
>
> 1. **P0 Cross-Site WebSocket Hijacking (CSWSH) — Wildcard CORS Override**:
>    - `SocketIoAdapter` (`L47-108`) sebenarnya telah menyiapkan daftar putih `allowedOrigins` dari env (`CORS_ORIGINS`, `FRONTEND_URL`, `B2B_FRONTEND_URL`, dll.).
>    - **Namun**, baik `ChatGateway` (`chat.gateway.ts:26`) maupun `PaymentGateway` (`payment.gateway.ts:22`) memasang dekorator `@WebSocketGateway({ cors: { origin: true, credentials: true } })`.
>    - Di `SocketIoAdapter:94` (`(options?.cors as any)?.origin === true`) dan spread `...options.cors` (`L105-107`), konfigurasi gateway **menimpa allowlist di produksi**, sehingga domain berbahaya mana pun dapat membuka koneksi WebSocket terautentikasi menggunakan *cookie* HttpOnly korban!
> 2. **P1 Hardcoded Fallback `JWT_SECRET` (`socket-auth.service.ts:72-74`)**:
>    - Kode menggunakan `configService.get<string>('JWT_SECRET') || 'larisin-default-jwt-secret-2026'`. Terlebih lagi, `.env.example` belum mencantumkan `JWT_SECRET` secara eksplisit. Jika environment produksi lupa menyetel `JWT_SECRET`, penyerang dapat memalsukan token WebSocket dengan secret default tersebut.
> 3. **Ketiadaan Pemutusan Otomatis Saat Token Kedaluwarsa Selama Sesi Aktif**:
>    - JWT hanya diverifikasi sekali pada saat *handshake* (`afterInit`). `WsJwtGuard` hanya mengecek keberadaan `socket.userId` di memori socket, bukan masa berlaku token (`exp`). Socket yang tetap terhubung terus-menerus dapat bertahan setelah access token berdurasi 15 menit kedaluwarsa hingga koneksi diputus.
> 4. **Bypass Middleware Handshake via `?orderId=anything`**:
>    - Siapa pun dapat melewati `ChatGateway.afterInit` hanya dengan menambahkan `?orderId=1` pada URL koneksi. Meski `PaymentGateway` kemudian mengautentikasi dan memutus socket tak valid (serta `WsJwtGuard` menolak event chat), mekanisme bypass berbasis query string ini rapuh; ke depan sebaiknya dipisahkan ke dedicated namespace `/chat` dan `/payment`.

---

## 7. Referensi Lintas-Dokumen

- [Payment Module — Realtime WebSocket Payment Push](../../payment-module/20-business-flows/realtime-websocket-payment-push.md)
- [Payment Module — ADR-0006: EventEmitter2 & WebSocket Isolation from Chat](../../payment-module/90-decisions/ADR-0006-eventemitter2-websocket-isolation-from-chat.md)
- [ADR-0002: Shared Socket.IO Namespace & Fastify Adapter](../90-decisions/ADR-0002-shared-socketio-namespace-and-fastify-adapter.md)
- [WebSocket Gateway API Reference](../30-api-reference/websocket-gateway.md)
- [Panduan Hardening Chat Endpoints & WebSocket](../50-guides/protecting-chat-endpoints-and-ws.md)
