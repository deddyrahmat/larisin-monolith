---
title: "ADR-0003: Amplop WsAck (Tanpa Key event), HTTP Guard ResponseInterceptor & Idempotensi clientMessageId"
module: chat-module
doc_type: adr
status: stable
owner: "@team-chat"
last_reviewed: 2026-11-27
source_of_truth:
  - src/core/ws/ws-ack.ts
  - src/core/interceptors/ResponseInterceptor.ts
  - src/modules/chat/gateway/chat.gateway.ts
  - src/modules/chat/service/chat-messaging.service.ts
  - src/modules/chat/repository/message.repository.ts
  - src/prisma/chat/schema.prisma
---

# ADR-0003: Amplop `WsAck` (Tanpa Key `event`), HTTP Guard `ResponseInterceptor` & Idempotensi `clientMessageId`

- **Status**: `accepted`
- **Tanggal**: 2026-11-27
- **Pemilik**: `@team-chat`
- **Modul Terdampak**: `Core` (`WsAck`, `ResponseInterceptor`), `ChatModule`, `PaymentModule`

---

## 1. Context and Problem Statement

Pada implementasi *Optimistic UI* modern (seperti Shopee/Tokopedia), klien menampilkan *chat bubble* seketika (`SENDING`) lalu mengonfirmasi statusnya menjadi `SENT` atau `FAILED` berdasarkan **Socket.IO Acknowledgment (ACK) callback**. Namun, saat migrasi ke NestJS Monolith ditemukan tiga masalah kritis yang menyebabkan pesan gagal terkonfirmasi atau terduplikasi:

1. **Perilaku Khusus `@nestjs/platform-socket.io` terhadap Properti `event`**: Ketika handler `@SubscribeMessage` mengembalikan objek yang memiliki properti *top-level* `event` (mis. `{ event: 'message_sent', data: ... }`), NestJS **tidak memanggil callback ACK Socket.IO**, melainkan membajak nilai balik tersebut dan memancarkannya sebagai event baru (`socket.emit(result.event, result.data)`). Akibatnya, callback ACK di frontend tidak pernah terpanggil dan mengalami *timeout*.
2. **Crash `ResponseInterceptor` pada Konteks WebSocket**: `ResponseInterceptor` terdaftar secara global untuk membungkus respons REST. Tanpa guard `context.getType() === 'http'`, interceptor mencoba membaca properti Fastify HTTP (`request.url`, `reply.statusCode`) saat menangani `@SubscribeMessage`, memicu crash `WsExceptionsHandler`.
3. **Risiko Pesan Ganda saat Retry / Reconnect**: Ketika koneksi seluler/Wi-Fi tidak stabil, ACK dari server bisa hilang di jaringan padahal pesan sudah tersimpan di PostgreSQL. Jika pengguna menekan tombol *"Kirim Ulang"*, server berisiko menyimpan pesan yang sama dua kali.

---

## 2. Decision Drivers

- Menjamin callback ACK Socket.IO pada B2C, B2B, dan Mobile selalu terpanggil secara deterministik dengan kontrak seragam (`{ success, data }` / `{ success, error }`).
- Memisahkan eksekusi *global HTTP interceptor* agar tidak merusak pipeline *WebSocket execution context*.
- Menjamin **idempotensi tingkat database** sehingga pengiriman ulang pesan yang sama tidak pernah menciptakan baris ganda.

---

## 3. Considered Options

- **Opsi 1 (Dipilih)**: **Helper `WsAck` (`wsOk`/`wsFail`) tanpa properti `event` + Guard `context.getType() === 'http'` pada `ResponseInterceptor` + PostgreSQL Composite Unique Constraint `(senderId, clientMessageId)`**.
- **Opsi 2**: Tidak menggunakan ACK callback dan mengandalkan event terpisah (`message_sent` / `message_error`).
- **Opsi 3**: Deduplikasi pesan hanya di memori/Redis dengan TTL singkat tanpa *unique constraint* di PostgreSQL.

---

## 4. Decision Outcome

Dipilih **Opsi 1**:

1. **Standar Amplop `WsAck` (`src/core/ws/ws-ack.ts`)**:
   - Sukses: `wsOk(data)` menghasilkan `{ success: true, data }`.
   - Gagal: `wsFail(code, message, details?)` menghasilkan `{ success: false, error: { code, message, details? } }`.
   - **Aturan Keras**: **Dilarang keras menambahkan properti *top-level* `event`** pada nilai balik handler `@SubscribeMessage`. Dengan demikian, `@nestjs/platform-socket.io` langsung meneruskan objek `WsAck` ke fungsi callback ACK klien.
2. **HTTP Context Guard pada `ResponseInterceptor` (`src/core/interceptors/ResponseInterceptor.ts`)**:
   - `ResponseInterceptor` memeriksa `if (context.getType() !== 'http') return next.handle();` di awal `intercept()`, sehingga seluruh handler WebSocket dan RPC bebas dari akses objek HTTP Fastify.
3. **Idempotensi Berbasis `(senderId, clientMessageId)` di PostgreSQL (`src/prisma/chat/schema.prisma`)**:
   - Tabel `messages` memiliki kolom opsional `clientMessageId String? @map("client_message_id")` dengan *composite unique index* `@@unique([senderId, clientMessageId])`.
   - Di `ChatMessagingService.sendMessage` (`src/modules/chat/service/chat-messaging.service.ts`), sebelum/saat menyimpan pesan (serta saat menangkap Prisma error `P2002`), backend mengecek `findByClientMessageId(senderId, clientMessageId)`. Jika sudah ada, backend mengembalikan pesan eksisting tersebut dalam `wsOk(...)` tanpa membuat baris baru dan tanpa memicu duplikasi notifikasi.

### Positive Consequences

- Callback ACK pada B2C, B2B, dan Mobile selalu terpanggil secara andal; *optimistic UI* dapat bertransisi `SENDING` → `SENT`/`FAILED` secara instan.
- Kontrak error WebSocket (`{ success: false, error: { code, message } }`) selaras secara konseptual dengan `GlobalExceptionFilter` REST sehingga helper `chatErrors.ts` di frontend dapat dipakai ulang untuk HTTP maupun WS.
- Pengiriman ulang (*retry*) akibat jaringan putus 100% aman dari duplikasi data di PostgreSQL.

### Negative Consequences

- Developer baru yang tidak mengetahui perilaku internal NestJS Socket.IO bisa secara tidak sengaja mengembalikan `{ event, data }` pada handler baru dan mematahkan ACK.
- Idempotensi tidak berlaku jika klien lupa menyertakan `clientMessageId` (karena kolom bersifat *nullable* dan di PostgreSQL beberapa nilai `NULL` tidak melanggar `UNIQUE`).

> [!WARNING] Implementation Note: Celah Validasi DTO WebSocket (Temuan P1-2 & P0-4)
> Meskipun amplop `WsAck` dan idempotensi `clientMessageId` sudah solid, `ChatGateway` **belum memasang `@UsePipes(ValidationPipe)`** (**P1-2**). Akibatnya, decorator validasi pada `WsSendMessageDto` (seperti `@MaxLength(64)` pada `clientMessageId` dan pembatasan tipe pesan) tidak ditegakkan di runtime. Hal ini juga berkontribusi pada **P0-4** (*spoofing* `MessageType.SYSTEM` dan URL media tak tervalidasi). Pasang `ValidationPipe` khusus WS dengan `exceptionFactory` yang mengembalikan `WsException` atau `wsFail`.

### Revisit Triggers

- Saat pemasangan `WsValidationPipe` dan `WsRateLimitGuard` (**P1-2**, **P1-6**).
- Jika di masa depan dibutuhkan *event ordering* lintas multi-perangkat dengan *sequence number* monotonik per room.

---

## 5. Pros and Cons of the Options

| Opsi | Pro | Kontra |
| --- | --- | --- |
| **Opsi 1: `WsAck` + HTTP Guard + DB Unique `(senderId, clientMessageId)` (Dipilih)** | Korelasi request-response 1:1 di WS; tahan *retry* & *race condition* permanen di DB; nol crash interceptor. | Memerlukan disiplin ketat untuk tidak mengembalikan key `event`; klien wajib mengirim `clientMessageId`. |
| **Opsi 2: Event Terpisah (`message_sent` / `message_error`)** | Tidak terpengaruh perilaku properti `event` NestJS. | Sulit melakukan *per-request timeout* dan korelasi error di klien; menambah jumlah event yang harus dikelola. |
| **Opsi 3: Deduplikasi Hanya di Redis TTL** | Sedikit lebih cepat di jalur baca. | Jika Redis restart atau TTL kedaluwarsa sebelum *retry* pengguna, pesan tetap terduplikasi di PostgreSQL. |

---

## 6. Referensi Silang

- [Alur Bisnis: Pengiriman Pesan Real-Time & Idempotensi](../20-business-flows/realtime-messaging-and-idempotency.md)
- [Referensi WebSocket Gateway](../30-api-reference/websocket-gateway.md)
- [Model Data & ERD (`messages` & `clientMessageId`)](../10-data-model/erd-and-data-dictionary.md)
- [RCA Delivery, Optimistic UI & Unread Sync 2026](../99-history/2026-websocket-delivery-optimistic-ui-and-unread-sync-rca.md)
