---
title: "ADR-0005: Lampiran Media via File Gateway & Sesi Video Chunked di Redis"
module: chat-module
doc_type: adr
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
---

# ADR-0005: Lampiran Media via External File Gateway & Sesi Video Chunked di Redis

- **Status**: `accepted`
- **Tanggal**: 2026-11-27
- **Pemilik**: `@team-chat`
- **Modul Terdampak**: `ChatModule`, `FileGatewayModule` (`Core Infrastructure`)

---

## 1. Context and Problem Statement

Dalam percakapan transaksi dan mediasi retur/sengketa e-commerce, pembeli dan penjual wajib dapat saling mengirim bukti foto produk, dokumen PDF (faktur/resi), serta video *unboxing* berdurasi panjang (hingga `50 MB`). Jika file biner disimpan langsung di disk lokal monolith atau di PostgreSQL `larisin_chats`:

1. **Disk & Backup Membengkak**: Penyimpanan biner lokal tidak *stateless* dan merusak waktu backup database `larisin_chats`.
2. **Transmisi Video Besar**: Video > 10 MB rentan *timeout* jika dikirim sebagai satu unggahan tunggal ke layanan penyimpanan jarak jauh.
3. **Divergensi Jalur Upload Pasca-Migrasi**: Pasca-migrasi dari microservice lama, terdapat dua controller upload yang hidup berdampingan: `MessageController` (rute kanonik `/api/v1/chat/rooms/:roomId/upload` + 4 rute video *chunked*) dan `ChatMediaController` (rute warisan `/api/v1/chats/:chatId/media/attachment`).

Bagaimana strategi penyimpanan lampiran media dan video besar yang aman, terisolasi per modul, dan konsisten dengan standar monolith Larisin?

---

## 2. Decision Drivers

- Menjaga `larisin-monolith` tetap *stateless* terhadap penyimpanan file biner dengan mendelegasikan seluruh media ke **External File Gateway** menggunakan token terisolasi `CHAT_FILE_GATEWAY_TOKEN`.
- Membatasi jenis file secara ketat hanya pada 10 MIME aman (4 gambar, 5 video, 1 PDF) dan batas ukuran per kategori (`10 MB` gambar, `20 MB` PDF, `50 MB` video).
- Mendukung unggahan video besar (> 10 MB) secara otomatis via *auto-chunk* di server maupun lewat 4 endpoint *chunked video* eksplisit dengan pelacakan sesi sementara di Redis (`chat_video_session:*`, TTL 24 jam).
- Mengonsolidasikan keamanan unggah media bersama infrastruktur core (`uploadWithPolicy`, `verifyFileMagicBytes`, `MediaUploadRateLimiter`).

---

## 3. Considered Options

- **Opsi 1 (Dipilih)**: **External File Gateway (`CHAT_FILE_GATEWAY_TOKEN`) + Endpoint Kanonik `POST /api/v1/chat/rooms/:roomId/upload` (10 MIME + Auto-Chunk > 10 MB) + 4 Endpoint Chunked Video (`chat_video_session:*` 24h Redis)**.
- **Opsi 2**: Menyimpan file secara lokal di filesystem monolith atau langsung sebagai `BYTEA` di PostgreSQL `larisin_chats`.
- **Opsi 3**: Membiarkan klien mengunggah langsung ke S3/Object Storage via *presigned URL* tanpa perantara File Gateway.

---

## 4. Decision Outcome

Dipilih **Opsi 1**:

1. **Delegasi ke External File Gateway (`FileGatewayModule`)**:
   - Seluruh lampiran diunggah ke layanan File Gateway eksternal menggunakan token khusus domain `CHAT_FILE_GATEWAY_TOKEN` melalui `FileUploaderService` (`src/core/infrastructure/file-gateway/file-uploader.service.ts`).
   - Backend hanya menyimpan URL hasil unggahan (`content`) dan metadata ringan (`fileName`, `fileSize`, `mimeType`) di tabel `messages` PostgreSQL.
2. **Endpoint Kanonik (`MessageController.uploadFile`, `src/modules/chat/controller/message.controller.ts:71-154`)**:
   - Memverifikasi keanggotaan room terlebih dahulu via `roomService.validateRoomAccess(roomId, userId)`.
   - Menerapkan daftar putih **10 MIME types**: `image/jpeg`, `image/png`, `image/webp`, `image/gif` (maks `10 MB`), `application/pdf` (maks `20 MB`), serta `video/mp4`, `video/webm`, `video/quicktime`, `video/x-msvideo`, `video/x-matroska` (maks `50 MB`).
   - Untuk video berukuran `> 10 MB`, controller secara otomatis memecahnya menjadi *chunk* `5 MB` saat mengirim ke File Gateway (`uploadVideoChunked`).
3. **4 Endpoint Video Chunked Eksplisit (`message.controller.ts:160-392`)**:
   - `POST .../upload/video/init`, `POST .../upload/video/:uploadId/part`, `POST .../upload/video/:uploadId/complete`, dan `DELETE .../upload/video/:uploadId/abort`.
   - Status sesi disimpan di Redis pada kunci `chat_video_session:{uploadId}` dengan TTL **24 jam** (`86400` detik) guna melacak `roomId`, `userId`, dan nomor *part* yang telah diunggah.
4. **Penghentian Rute Warisan `ChatMediaController`**:
   - Rute lama `POST /api/v1/chats/:chatId/media/attachment` (`src/modules/chat/controller/chat-media.controller.ts`) dinyatakan **deprecated** dan dijadwalkan untuk dihapus (0 pemanggil frontend aktif).

### Positive Consequences

- Monolith tetap *stateless* tanpa penyimpanan disk lokal maupun beban biner di `larisin_chats`.
- Klien B2C dan B2B cukup mengunggah file via satu endpoint kanonik `/upload`, sementara video > 10 MB tetap stabil berkat *server-side auto-chunking*.
- Token `CHAT_FILE_GATEWAY_TOKEN` memisahkan jejak audit dan kuota storage Chat dari modul Review, Product, dan Order.

### Negative Consequences

- Membaca seluruh file hingga 50 MB ke dalam buffer RAM Fastify (`file.toBuffer()`) sebelum dikirim ke File Gateway meningkatkan konsumsi memori sesaat per request paralel.
- Empat endpoint video *chunked* eksplisit saat ini belum memiliki pemanggil di B2C, B2B, maupun Mobile (**P3-1**), namun tetap memperluas *attack surface* yang harus dirawat.

> [!WARNING] Implementation Note: Celah Keamanan Upload Aktual (Temuan P0-2, P0-4, P1-5, P2-8, P3-1)
> 1. **P0-2 (Critical — Legacy IDOR)**: `ChatMediaController` (`POST /api/v1/chats/:chatId/media/attachment`) masih terdaftar aktif di `ChatModule.controllers` (`chat.module.ts:35`) tanpa `validateRoomAccess`, tanpa filter MIME, dan tanpa *rate limiter*. **Wajib segera dihapus.**
> 2. **P1-5 (High — Missing Magic Bytes & Upload Limiter)**: `MessageController.uploadFile` hanya mengecek `file.mimetype` dari header HTTP (mudah di-*spoof*) dan **belum memanggil `uploadWithPolicy()` / `verifyFileMagicBytes()`** (`media-upload.policy.ts`) maupun **`MediaUploadRateLimiter`** (`15 req/60s` per user, `media-upload-rate-limiter.service.ts`). Tidak ada pemindaian antivirus/ClamAV di monolith.
> 3. **P0-4 (Critical — Unvalidated Media URL)**: Setelah upload, URL dikirim balik melalui WS `send_message`; karena `ChatMessagingService` tidak memverifikasi bahwa `content` berasal dari origin `FILE_GATEWAY_BASE_URL`, penyerang dapat melewati upload dan mengirim tautan berbahaya.
> 4. **P2-8**: `uploadVideoPart` (`message.controller.ts:238-297`) belum membatasi ukuran maksimum per chunk (seharusnya <= 6 MB), dan `abortVideoUpload` perlu verifikasi kepemilikan sesi/room yang ketat.

### Revisit Triggers

- **Segera (Pra-Produksi)**: Hapus `ChatMediaController` (**P0-2**), integrasikan `verifyFileMagicBytes` (diperluas untuk GIF & 5 format video) + `MediaUploadRateLimiter` (**P1-5**), serta validasi origin URL media di `ChatMessagingService` (**P0-4**).
- **Evaluasi Q1 2027**: Tentukan apakah 4 endpoint `/upload/video/*` akan dipakai oleh klien Mobile/Web atau dihapus demi menyederhanakan *attack surface* (**P3-1**).

---

## 5. Pros and Cons of the Options

| Opsi | Pro | Kontra |
| --- | --- | --- |
| **Opsi 1: External File Gateway + Kanonik `/upload` + Chunked Session (Dipilih)** | Konsisten dengan `ReviewModule` & `OrderModule`; *stateless*; mendukung auto-chunk video > 10 MB. | Buffer sementara di RAM Fastify; membutuhkan disiplin memakai `uploadWithPolicy` & magic bytes. |
| **Opsi 2: Disk Lokal / PostgreSQL `BYTEA`** | Tidak butuh layanan eksternal. | Merusak portabilitas kontainer/multi-pod dan memperlambat PostgreSQL `larisin_chats`. |
| **Opsi 3: Direct Client Presigned URL ke S3** | Nol beban bandwidth & RAM di monolith. | Menambah kompleksitas CORS S3, kredensial multi-bucket, dan sulit melakukan inspeksi magic bytes & kontrol kuota terpusat di backend. |

---

## 6. Referensi Silang

- [Alur Bisnis: Lampiran Media & Video Chunked](../20-business-flows/media-attachments-and-chunked-video.md)
- [Referensi API Media Upload & SSE](../30-api-reference/media-upload-and-sse.md)
- [Review Module ADR-0005: Review-First Multipart Video & File Gateway](../../review-module/90-decisions/ADR-0005-review-first-multipart-video-and-file-gateway.md)
- [Kontrol Keamanan & Backlog 24 Temuan (P0-2, P0-4, P1-5, P2-8, P3-1)](../40-security/security-controls.md)
- [Panduan Mengamankan Endpoint & WS](../50-guides/protecting-chat-endpoints-and-ws.md)
