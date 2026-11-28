---
title: Unggah Lampiran Media & Sesi Video Multipart (File Gateway)
module: chat-module
doc_type: explanation
status: stable
owner: "@team-chat"
last_reviewed: 2026-11-27
source_of_truth:
  - src/modules/chat/controller/message.controller.ts
  - src/modules/chat/controller/chat-media.controller.ts
  - src/modules/chat/chat.module.ts
  - src/core/infrastructure/file-gateway/file-gateway.module.ts
  - src/core/infrastructure/file-gateway/file-uploader.service.ts
  - src/core/infrastructure/file-gateway/media-upload.policy.ts
  - src/core/infrastructure/file-gateway/media-upload-rate-limiter.service.ts
  - src/main.ts
---

# Unggah Lampiran Media & Sesi Video Multipart (File Gateway)

## 1. Konteks, Aktor & Prakondisi

- **Tujuan Bisnis**: Memungkinkan pembeli dan penjual melampirkan bukti foto produk, dokumen PDF (misalnya invoice/resi), serta video unboxing/komplain hingga 50MB di dalam percakapan transaksi dengan menyimpan biner file ke **External File Gateway** (`FILE_GATEWAY_BASE_URL`), sehingga database `larisin_chats` dan koneksi WebSocket hanya membawa URL publik dan metadata ringan.
- **Aktor Terlibat**:
  - **Pembeli (`BUYER`) & Penjual/Staf (`VENDOR`)**: Mengunggah file via HTTP `multipart/form-data`, menerima URL + metadata, lalu mengirim pesan bertipe `IMAGE`, `VIDEO`, atau `DOCUMENT` via WebSocket `send_message`.
  - **MessageController**: Menyediakan 1 rute unggah kanonik (`POST /api/v1/chat/rooms/:roomId/upload`) dan 4 rute unggah video *chunked* (`/upload/video/{initiate,part,complete,abort}`).
  - **ChatMediaController (Legacy P0)**: Rute lama `POST /api/v1/chats/:chatId/media/attachment` yang masih aktif terdaftar di `ChatModule`.
  - **FileUploaderService & FileGatewayModule**: Meneruskan payload ke File Gateway memakai `CHAT_FILE_GATEWAY_TOKEN` (termasuk auto-multipart untuk video > 10MB).
  - **RedisService**: Menyimpan state sesi video *multipart* (`chat_video_session:{sessionId}`) selama 24 jam.
- **Prakondisi**:
  - `@fastify/multipart` terdaftar secara global di `src/main.ts` dengan batas maksimal `fileSize: 50 * 1024 * 1024` (50MB).
  - Variabel `FILE_GATEWAY_BASE_URL` dan `CHAT_FILE_GATEWAY_TOKEN` terkonfigurasi di lingkungan runtime.

---

## 2. Diagram Alur (Sequence Diagram)

```mermaid
sequenceDiagram
    autonumber
    actor Client as B2C / B2B Client
    participant MC as MessageController
    participant RS as RoomService
    participant RDS as RedisService
    participant FUS as FileUploaderService
    participant FGW as External File Gateway
    participant GW as ChatGateway (WS)

    rect rgb(240, 248, 255)
        Note over Client,GW: Jalur Kanonik — POST /api/v1/chat/rooms/:roomId/upload (Digunakan Frontend)
        Client->>MC: POST /api/v1/chat/rooms/:roomId/upload (multipart/form-data)
        MC->>RS: validateRoomAccess(roomId, req.user.sub)
        MC->>MC: Cek 10 allowedMimes + data.toBuffer() (RAM) + batas 10MB/20MB/50MB
        MC->>FUS: uploadFilePayload(filePayload, "chats/{roomId}/attachments")
        alt Video > 10MB
            FUS->>FGW: initiateMultipart -> loop uploadPart (5MB chunk) -> completeMultipart
        else Image / PDF / Video <= 10MB
            FUS->>FGW: uploadFile(filePayload, targetFolder)
        end
        FGW-->>FUS: { public_url, file_id, original_name, size, mime_type }
        FUS-->>MC: uploadResult
        MC-->>Client: 200/201 { url, type: IMAGE|VIDEO|DOCUMENT, metadata }
        Client->>GW: emit("send_message", { roomId, type, content: url, metadata, clientMessageId })
    end

    rect rgb(255, 250, 240)
        Note over Client,FGW: Jalur Multipart Video Eksplisit (4 Rute /upload/video/* — 0 Caller Frontend Saat Ini)
        Client->>MC: POST /upload/video/initiate { fileName, mimeType, fileSize <= 50MB }
        MC->>FGW: initiateMultipartUpload(..., "chats/{roomId}/videos")
        MC->>RDS: SET chat_video_session:{sessionId} JSON EX 86400
        MC-->>Client: { sessionId, uploadId, filePath, parts, totalParts, expiresAt }
        loop Untuk Setiap Chunk (partNumber = 1..N)
            Client->>MC: POST /upload/video/part (multipart: sessionId, partNumber, file)
            MC->>RDS: GET chat_video_session:{sessionId} + verifikasi roomId & userId
            MC->>FGW: uploadMultipartPart(...) -> { partNumber, etag }
        end
        Client->>MC: POST /upload/video/complete { sessionId, parts }
        MC->>FGW: completeMultipartUpload(...) -> { public_url, file_id }
        MC->>RDS: DEL chat_video_session:{sessionId}
        MC-->>Client: { url, type: "VIDEO", metadata }
    end
```

---

## 3. Tahapan Eksekusi & Aturan Bisnis

### 3.1 Jalur Kanonik: `POST /api/v1/chat/rooms/:roomId/upload` (`MessageController:71-154`)

1. **Verifikasi Akses Room**: Memanggil `roomService.validateRoomAccess(roomId, userId)`; jika `false` → `403 ACCESS_DENIED`.
2. **Validasi MIME Type (10 Tipe Diizinkan)**:
   - **Gambar (4 MIME, maks 10MB)**: `image/jpeg`, `image/png`, `image/webp`, `image/gif` → dipetakan ke `type: 'IMAGE'`.
   - **Video (5 MIME, maks 50MB)**: `video/mp4`, `video/webm`, `video/quicktime`, `video/x-msvideo`, `video/x-matroska` → dipetakan ke `type: 'VIDEO'`.
   - **Dokumen (1 MIME, maks 20MB)**: `application/pdf` → dipetakan ke `type: 'DOCUMENT'`.
3. **Buffering & Validasi Ukuran (`L110-124`)**: Membaca seluruh stream ke memori Node.js dengan `await data.toBuffer()`, lalu memeriksa `buffer.length` terhadap batas 10MB / 20MB / 50MB.
4. **Auto-Chunk Video > 10MB (`FileUploaderService.uploadFilePayload`, `L255-327`)**:
   - Jika `mimetype.startsWith('video/')` dan `buffer.length > 10MB`, server secara otomatis memotong buffer di RAM menjadi potongan **5MB** (`CHUNK_SIZE = 5 * 1024 * 1024`), memanggil `initiateMultipartUpload`, mengunggah part 1..N secara sekuensial ke File Gateway, lalu memanggil `completeMultipartUpload` (atau `abortMultipartUpload` bila gagal di tengah jalan).
   - Folder tujuan di File Gateway: `chats/${roomId}/attachments`.
5. **Pengiriman Pesan Terpisah**: Endpoint upload **tidak membuat record `Message`** di PostgreSQL. Klien bertanggung jawab mengirimkan `url` dan `metadata` hasil respons sebagai `content` dan `metadata` pada event WebSocket `send_message`.

### 3.2 Jalur Video Chunked Eksplisit (4 Rute `/upload/video/*`)

Disediakan di `MessageController` (`L160-392`) untuk skenario unggah video besar *resumable* dari sisi klien:

1. `POST /upload/video/initiate`: Cek akses room, validasi `fileName`/`mimeType`/`fileSize <= 50MB`, inisiasi ke File Gateway (folder `chats/${roomId}/videos`), buat `sessionId` (`crypto.randomUUID()`), simpan JSON sesi di Redis `chat_video_session:{sessionId}` selama **86.400 detik (24 jam)**.
2. `POST /upload/video/part`: Cek akses room, baca stream multipart (`sessionId`, `partNumber`, `chunkBuffer`), validasi kecocokan `session.roomId === roomId && session.userId === userId`, lalu teruskan chunk ke File Gateway.
3. `POST /upload/video/complete`: Cek akses room dan kepemilikan sesi, gabungkan `parts` (`part_number`, `etag`) di File Gateway, hapus key Redis sesi, dan kembalikan `{ url, type: 'VIDEO', metadata }`.
4. `POST /upload/video/abort`: Cek kepemilikan sesi (`session.roomId === roomId && session.userId === userId`), batalkan di File Gateway, dan hapus key Redis sesi.

> [!NOTE] Status Adopsi Frontend
> Audit terhadap repositori frontend menunjukkan bahwa seluruh 4 endpoint `/upload/video/{initiate,part,complete,abort}` saat ini memiliki **0 pemanggil frontend**; baik B2C Storefront maupun B2B Seller Center hanya menggunakan endpoint tunggal `POST /api/v1/chat/rooms/:roomId/upload` (yang sudah mendukung *auto-chunk* > 10MB di sisi backend).

### 3.3 Jalur Warisan P0: `POST /api/v1/chats/:chatId/media/attachment` (`ChatMediaController`)

`src/modules/chat/controller/chat-media.controller.ts` masih aktif terdaftar di `ChatModule.controllers[]` (`chat.module.ts:35`) dan langsung memanggil `uploaderService.uploadGenericFileFromRequest(req, 'chats/' + chatId + '/attachments')` **tanpa argumen `allowedMimeTypes`**.

---

## 4. Kontrak Data & Efek Samping (Database, Redis, Events)

- **Database `larisin_chats`**: **0 operasi tulis** pada tahap upload (pesan baru ditulis ketika klien memanggil WS `send_message`). Risiko *orphan file* terjadi jika klien mengunggah file tetapi batal mengirim pesan chat.
- **Redis**: Menulis/menghapus `chat_video_session:{sessionId}` (TTL 24 jam) khusus untuk jalur `/upload/video/*`.
- **External File Gateway**: Menyimpan berkas di bawah namespace folder `chats/{roomId}/attachments` atau `chats/{roomId}/videos` menggunakan token dari `FileGatewayModule.register('CHAT_FILE_GATEWAY_TOKEN')`.

---

## 5. Penanganan Error & Edge Cases

| Kasus | HTTP Status | Pesan / Perilaku |
|---|---|---|
| Request bukan `multipart/form-data` atau field file kosong | `400 Bad Request` | Ditolak sebelum membaca buffer. |
| MIME tidak masuk 10 daftar putih di `POST /upload` | `400 Bad Request` | `Tipe file tidak didukung (...)`. |
| Ukuran > 10MB (gambar) / > 20MB (PDF) / > 50MB (video) | `400 Bad Request` (atau error Fastify > 50MB) | Ditolak setelah `toBuffer()` di `MessageController` atau oleh limit global `@fastify/multipart`. |
| `sessionId` tidak ditemukan / kedaluwarsa (> 24 jam) | `400 Bad Request` | `Sesi upload video tidak valid atau kadaluarsa`. |
| `session.roomId !== roomId` atau `session.userId !== userId` | `403 Forbidden` | `Akses sesi tidak valid`. |
| File Gateway down / 5xx | `500 / 502` (propagasi error adapter) | Pada auto-chunk, `catch` mencoba memanggil `abortMultipartUpload` agar tidak menyisakan part menggantung. |

---

## 6. Batasan Keamanan, Performa & Implementation Notes

> [!WARNING] Implementation Note: 4 Temuan Keamanan & Performa Kritis pada Media Upload
>
> 1. **P0 Unrestricted Media Upload IDOR (`ChatMediaController`, `chat-media.controller.ts:17-42`)**:
>    - **Tidak memanggil `validateRoomAccess(chatId, userId)`**: Pengguna terautentikasi mana pun dapat mengunggah file ke folder `chats/{chatId}/attachments` milik orang lain (bahkan `chatId` acak/path traversal jika tidak disanitasi).
>    - **Tidak ada whitelist MIME dan tidak ada validasi ukuran per tipe**: Memanggil `uploadGenericFileFromRequest` tanpa `allowedMimeTypes`, sehingga berkas berbahaya (HTML, SVG bermuatan JS, executable, arsip hingga 50MB) dapat diunggah ke File Gateway! Rute ini wajib segera dihapus atau dilindungi penuh.
> 2. **P0 Ketiadaan Magic-Byte Verification & Upload Rate Limiting (`MessageController`)**:
>    - Berbeda dengan pipeline standar `FileUploaderService.uploadWithPolicy()` (yang sudah dilengkapi `verifyFileMagicBytes()` di `media-upload.policy.ts` serta `MediaUploadRateLimiter`), `MessageController` masih memvalidasi **hanya berdasarkan header `data.mimetype`** buatan klien (mudah di-*spoof*) dan **tidak menyuntikkan `MediaUploadRateLimiter`**.
>    - **Tidak ada pemindaian antivirus/malware** di monolith.
> 3. **Risiko Memori Node.js (Full RAM `toBuffer()` hingga 50MB/request)**:
>    - `MessageController:110` memuat seluruh berkas ke buffer RAM (`await data.toBuffer()`) sebelum mengecek ukuran per tipe. 10 unggahan video 50MB bersamaan langsung mengonsumsi ~500MB heap/external memory (ditambah alokasi chunk di `uploadVideoThroughMultipart`) yang berisiko memicu OOM crash pada container monolith.
> 4. **P0 Risiko Fallback Token Global di `FileGatewayModule` (`file-gateway.module.ts:22-25`)**:
>    - Implementasi `FileGatewayModule.register(tokenEnvKey)` jatuh ke `CHAT_FILE_GATEWAY_TOKEN` lalu `PRODUCT_FILE_GATEWAY_TOKEN` apabila token modul spesifik kosong. Akibatnya, jika `CHAT_FILE_GATEWAY_TOKEN` bocor atau dicabut, dampaknya dapat merembet ke modul lain yang tidak mengisi token spesifiknya (dan sebaliknya).
> 5. **Ketiadaan `validateRoomAccess` di `abortVideoUpload` (Temuan P1)**: Handler `POST /upload/video/abort` (`L369-392`) tidak memanggil `validateRoomAccess` (meski mengecek `session.userId === userId`) dan selalu mengembalikan `success: true` bahkan bila sesi tidak ada.

---

## 7. Referensi Lintas-Dokumen

- [Media Upload & SSE API Reference](../30-api-reference/media-upload-and-sse.md)
- [ADR-0005: File Gateway Attachments & Chunked Video Sessions](../90-decisions/ADR-0005-file-gateway-attachments-and-chunked-video-sessions.md)
- [Security Controls & 24 Temuan Audit](../40-security/security-controls.md)
- [Panduan Hardening Endpoints & WebSocket](../50-guides/protecting-chat-endpoints-and-ws.md)
- [Realtime Messaging & Idempotency](./realtime-messaging-and-idempotency.md)
