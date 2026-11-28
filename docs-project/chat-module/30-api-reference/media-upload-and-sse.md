---
title: Referensi REST & SSE — Media Upload, Chunked Video & Unread Stream
module: chat-module
doc_type: reference
status: stable
owner: "@team-chat"
last_reviewed: 2026-11-27
source_of_truth:
  - src/modules/chat/controller/message.controller.ts
  - src/modules/chat/controller/chat-media.controller.ts
  - src/modules/chat/controller/sse.controller.ts
  - src/core/infrastructure/file-gateway/file-uploader.service.ts
  - src/core/infrastructure/file-gateway/file-gateway.adapter.ts
  - src/core/infrastructure/file-gateway/media-upload.policy.ts
  - src/core/infrastructure/file-gateway/media-upload-rate-limiter.service.ts
  - src/main.ts
---

# Referensi REST & SSE — Media Upload, Chunked Video & Unread Stream

Dokumen ini mencakup seluruh kontrak **6 endpoint upload media** (1 kanonik, 4 *chunked video multipart*, 1 *legacy* berisiko P0) serta **1 endpoint Server-Sent Events (SSE)** untuk sinkronisasi badge unread secara *real-time*.

Semua upload media diteruskan ke layanan **File Gateway** (`FILE_GATEWAY_BASE_URL`) menggunakan token terisolasi `CHAT_FILE_GATEWAY_TOKEN` yang didaftarkan melalui `FileGatewayModule.register('CHAT_FILE_GATEWAY_TOKEN')` (`chat.module.ts:32`). Batas ukuran payload multipart global di Fastify adalah **50 MB** (`src/main.ts:26–30`).

## 1. Upload Lampiran Chat Kanonik (Single / Auto-Chunk Video)

Endpoint resmi yang dipakai oleh frontend B2C & B2B untuk mengunggah gambar, video, atau PDF sebelum mengirimkan URL hasilnya lewat event WebSocket `send_message`.

- **Method & Path**: `POST /api/v1/chat/rooms/:roomId/upload`
- **Controller**: `MessageController.uploadFile` (`src/modules/chat/controller/message.controller.ts:71–154`)
- **Guard**: `JwtAuthGuard` + `roomService.validateRoomAccess(roomId, userId)`
- **Content-Type**: `multipart/form-data`
- **Target Folder File Gateway**: `chats/{roomId}/attachments`
- **Rate Limit**: `mutation` (`90 req / 60s` per IP via `ApiRateLimitGuard`)

### Daftar 10 MIME Type & Batas Ukuran

| Kategori | `type` Respons | MIME Type yang Diizinkan | Batas Ukuran | Perilaku Upload ke File Gateway |
| --- | --- | --- | --- | --- |
| Gambar | `IMAGE` | `image/jpeg`, `image/png`, `image/webp`, `image/gif` | **10 MB** | Single upload (`POST /files/upload`, timeout 60s) |
| Dokumen | `DOCUMENT` | `application/pdf` | **20 MB** | Single upload (`POST /files/upload`, timeout 60s) |
| Video | `VIDEO` | `video/mp4`, `video/webm`, `video/quicktime`, `video/x-msvideo`, `video/x-matroska` | **50 MB** | ≤ 10 MB: single upload; **> 10 MB**: otomatis di-chunk per **5 MB** (`uploadVideoThroughMultipart`, `file-uploader.service.ts:255–327`) |

> [!WARNING] Implementation Note — Celah Keamanan Upload (P1-5)
> `MessageController.uploadFile` hanya memeriksa header `data.mimetype` dari klien tanpa memanggil `verifyFileMagicBytes()` (`src/core/infrastructure/file-gateway/media-upload.policy.ts`) dan **belum menginjeksi `MediaUploadRateLimiter`** (batas per-user 15 upload / 60 detik). Selain itu, tidak ada *malware scanner* (ClamAV tidak digunakan di monolith). Lihat perbaikan konkret di [Protecting Chat Endpoints & WS](../50-guides/protecting-chat-endpoints-and-ws.md).

### Contoh Request (`curl`)

```bash
curl -X POST "http://localhost:8010/api/v1/chat/rooms/550e8400-e29b-41d4-a716-446655440000/upload" \
  -H "Authorization: Bearer <ACCESS_TOKEN>" \
  -F "file=@./bukti-paket.jpg;type=image/jpeg"
```

### Contoh Respons Sukses (`201 Created`)

```json
{
  "success": true,
  "statusCode": 201,
  "message": "File berhasil diunggah",
  "data": {
    "url": "https://files.larisin.com/chats/550e8400-e29b-41d4-a716-446655440000/attachments/bukti-paket.jpg",
    "type": "IMAGE",
    "metadata": {
      "filename": "bukti-paket.jpg",
      "size": 245120,
      "mimeType": "image/jpeg",
      "fileId": "fg_file_98765"
    }
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-27T10:30:00.000Z",
    "path": "/api/v1/chat/rooms/550e8400-e29b-41d4-a716-446655440000/upload",
    "requestId": "req-upload-01",
    "durationMs": 410
  }
}
```

## 2. Alur Chunked Video Upload (4 Endpoint — 0 Pemanggil Frontend)

Untuk video berdurasi panjang dengan *progress bar* per bagian 5 MB, `MessageController` menyediakan 4 endpoint *client-driven multipart upload* yang menyimpan state sesi di Redis `chat_video_session:{sessionId}` selama **24 jam (`86400` detik)** pada folder `chats/{roomId}/videos`.

> [!NOTE] Status Adopsi Frontend (P3-1)
> Berdasarkan audit lintas repositori (`b2c-workspace`, `b2b-workspace`, `mobile-larisin-code`), **0 frontend client** saat ini memanggil 4 endpoint *chunked video* ini — semua klien menggunakan endpoint tunggal `POST /api/v1/chat/rooms/:roomId/upload` (yang sudah memiliki *server-side auto-chunking* untuk video > 10 MB).

### 2.1 Initiate Video Upload

- **Method & Path**: `POST /api/v1/chat/rooms/:roomId/upload/video/initiate`
- **Controller**: `MessageController.initiateVideoUpload` (`message.controller.ts:160–231`)
- **Validasi**: `validateRoomAccess`, `fileName`, `mimeType` (`video/*`), `fileSize` ≤ 50 MB.

```json
{
  "fileName": "unboxing-produk.mp4",
  "mimeType": "video/mp4",
  "fileSize": 26214400
}
```

Respons (`201 Created`):

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Success",
  "data": {
    "sessionId": "f47ac10b-58cc-4372-a567-0e02b2c3d479",
    "uploadId": "fg_multipart_123",
    "filePath": "chats/550e8400-e29b-41d4-a716-446655440000/videos/unboxing-produk.mp4",
    "parts": [
      { "partNumber": 1, "uploadUrl": "https://files.larisin.com/..." }
    ],
    "totalParts": 5,
    "expiresAt": "2026-11-28T10:30:00.000Z"
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-27T10:30:00.000Z",
    "path": "/api/v1/chat/rooms/550e8400-e29b-41d4-a716-446655440000/upload/video/initiate",
    "requestId": "req-vid-1",
    "durationMs": 85
  }
}
```

### 2.2 Upload Video Part

- **Method & Path**: `POST /api/v1/chat/rooms/:roomId/upload/video/part`
- **Controller**: `MessageController.uploadVideoPart` (`message.controller.ts:237–297`)
- **Content-Type**: `multipart/form-data` dengan *field*: `sessionId` (text), `partNumber` (text/int ≥ 1), dan `file` (chunk binary 5 MB).
- **Validasi Sesi**: Memastikan `chat_video_session:{sessionId}` ada di Redis dan `session.roomId === roomId && session.userId === userId`.
- **Respons `data`**: `{ "partNumber": 1, "etag": "\"abc123etag\"" }`.

### 2.3 Complete Video Upload

- **Method & Path**: `POST /api/v1/chat/rooms/:roomId/upload/video/complete`
- **Controller**: `MessageController.completeVideoUpload` (`message.controller.ts:303–362`)
- **Request Body**:

```json
{
  "sessionId": "f47ac10b-58cc-4372-a567-0e02b2c3d479",
  "parts": [
    { "partNumber": 1, "etag": "\"abc123etag\"" },
    { "partNumber": 2, "etag": "\"def456etag\"" }
  ]
}
```

- **Side Effect**: Menggabungkan seluruh part di File Gateway, menghapus key Redis `chat_video_session:{sessionId}`, dan mengembalikan objek `{ url, type: "VIDEO", metadata: { filename, size, mimeType, fileId } }`.

### 2.4 Abort Video Upload

- **Method & Path**: `POST /api/v1/chat/rooms/:roomId/upload/video/abort`
- **Controller**: `MessageController.abortVideoUpload` (`message.controller.ts:368–392`)
- **Request Body**: `{ "sessionId": "f47ac10b-58cc-4372-a567-0e02b2c3d479" }`
- **Side Effect**: Jika sesi milik `(roomId, userId)` ditemukan di Redis, memanggil `abortVideoUpload` ke File Gateway (best-effort) lalu menghapus key Redis. Selalu mengembalikan `{ success: true, message: "Sesi upload video berhasil dibatalkan" }`.

## 3. Legacy Upload Endpoint — DEPRECATED & P0 Security Risk

- **Method & Path**: `POST /api/v1/chats/:chatId/media/attachment`
- **Controller**: `ChatMediaController.uploadAttachment` (`src/modules/chat/controller/chat-media.controller.ts:12–43`)
- **Guard**: Hanya `JwtAuthGuard`

> [!CAUTION] P0-2 Security Vulnerability — JANGAN DIGUNAKAN!
> Endpoint ini masih terdaftar aktif di `ChatModule` (`chat.module.ts:35`), namun memiliki cacat keamanan kritis:
> 1. **Tanpa `validateRoomAccess`**: User mana pun dapat mengunggah file ke folder `chats/{chatId}/attachments` milik percakapan orang lain.
> 2. **Tanpa MIME whitelist & magic-byte check**: Memanggil `uploadGenericFileFromRequest(req, folder)` tanpa parameter `allowedMimeTypes`, sehingga menerima hampir semua tipe file hingga batas 50 MB Fastify.
> 3. **Tanpa `MediaUploadRateLimiter`**: Rentan terhadap *storage flooding*.
>
> Gunakan selalu endpoint kanonik `POST /api/v1/chat/rooms/:roomId/upload` dan jadwalkan penghapusan `ChatMediaController` sesuai [Protecting Chat Endpoints & WS](../50-guides/protecting-chat-endpoints-and-ws.md).

## 4. Server-Sent Events (SSE) — Real-Time Unread Stream

Endpoint *streaming* searah (`text/event-stream`) untuk mendorong angka total pesan belum dibaca (`totalUnread`) ke navbar/header aplikasi tanpa perlu membuka koneksi WebSocket penuh atau melakukan *HTTP polling* berkala.

- **Method & Path**: `GET /api/v1/chat/sse/unread`
- **Controller**: `SseController.streamUnreadCount` (`src/modules/chat/controller/sse.controller.ts:23–77`)
- **Guard**: `JwtAuthGuard`
- **Interceptor**: Otomatis di-bypass oleh `ResponseInterceptor` (`ResponseInterceptor.ts:68–77`) karena memiliki metadata `@Sse()`.

### Siklus Hidup Stream SSE

```mermaid
sequenceDiagram
  participant Client as "Browser / EventSource"
  participant SSE as "SseController (/chat/sse/unread)"
  participant Redis as "Redis (unread_rooms:{userId})"
  participant EE as "EventEmitter2 (in-process)"
  participant GW as "ChatGateway"

  Client->>SSE: "GET /api/v1/chat/sse/unread (Cookie / Bearer)"
  SSE->>Redis: "HVALS unread_rooms:{userId}"
  Redis-->>SSE: "totalUnread (mis. 3)"
  SSE-->>Client: "data: {\"totalUnread\":3}\n\n"
  SSE->>EE: "on('chat.unread.{userId}', listener)"
  loop "Setiap 30 detik"
    SSE-->>Client: ": ping\n\n"
  end
  GW->>EE: "emit('chat.unread.{userId}', { totalUnread: 4 })"
  EE-->>SSE: "callback({ totalUnread: 4 })"
  SSE-->>Client: "data: {\"totalUnread\":4}\n\n"
  Client--xSSE: "Close tab / disconnect"
  SSE->>EE: "removeListener + clearInterval"
```

### Format Frame SSE

```text
data: {"totalUnread":3}

: ping

data: {"totalUnread":4}
```

### Contoh Koneksi (`curl`)

```bash
curl -N -H "Authorization: Bearer <ACCESS_TOKEN>" \
  -H "Accept: text/event-stream" \
  "http://localhost:8010/api/v1/chat/sse/unread"
```

> [!WARNING] Implementation Note — Keterbatasan SSE di Browser B2B & Multi-Instance
> 1. **Keterbatasan `EventSource` untuk B2B Portal**: Native browser `EventSource` tidak mendukung custom header `X-Client-App: b2b-portal` atau `Authorization: Bearer ...`. Karena `resolveClientApp()` default ke `b2c-storefront` (`client-app.ts:10`), cookie B2B (`lrs_b2b_access`) akan ditolak oleh `JwtAuthGuard` pada native `EventSource` kecuali klien menggunakan `fetch()` streaming dengan header `X-Client-App: b2b-portal` atau mengandalkan WebSocket event `unread_update`.
> 2. **In-Process `EventEmitter2` (P2-2)**: Push SSE hanya terjadi pada instance Node.js yang sama dengan `ChatGateway` penerima pesan. Untuk deployment multi-instance, diperlukan migrasi ke Redis Pub/Sub (lihat [Refactoring OrderPrisma & Scaling WS](../50-guides/refactoring-order-prisma-and-scaling-ws.md)).
> 3. **`MaxListenersExceededWarning`**: Jika satu user membuka > 10 tab browser sekaligus, `eventEmitter.on('chat.unread.{userId}', ...)` melebihi batas default 10 listener Node.js `EventEmitter`.

## Dokumen Terkait

- [Indeks Referensi API](./README.md)
- [Alur Media Attachments & Chunked Video](../20-business-flows/media-attachments-and-chunked-video.md)
- [Runbook Operasional & Triage File Gateway](../40-security/data-privacy-and-operations.md)
- [Panduan Mengamankan Endpoint & WS](../50-guides/protecting-chat-endpoints-and-ws.md)
