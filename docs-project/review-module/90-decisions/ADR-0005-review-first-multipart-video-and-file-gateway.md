---
title: "ADR-0005: Review-First Media Upload, Multipart Video & Monolith /part Proxy"
module: review-module
doc_type: adr
status: accepted
owner: "@team-review"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/review/controller/review-media.controller.ts
  - src/core/infrastructure/file-gateway/file-uploader.service.ts
  - src/core/infrastructure/file-gateway/file-gateway.adapter.ts
  - src/core/infrastructure/file-gateway/file-gateway.module.ts
  - src/prisma/review/schema.prisma
  - src/main.ts
---

# ADR-0005: Review-First Media Upload, Multipart Video & Monolith `/part` Proxy

## Context and Problem Statement

Pengunggahan media ulasan (hingga 5 foto @ 10 MB dan 1 video @ 50 MB) memiliki dua tantangan teknis utama di Larisin Modular Monolith:

1. **Pemisahan Payload JSON vs Biner**: Menggabungkan payload ulasan JSON dengan file biner dalam satu request `multipart/form-data` di NestJS + Fastify menyebabkan bentrokan antara parser `@fastify/multipart` dengan `ValidationPipe`, menyumbat *request pool*, dan membebani memori bila video besar gagal di tengah jalan.
2. **Kendala CORS `ETag` pada Direct Presigned PUT ke MinIO**: Pada skema multipart video klasik, browser mengunggah chunk 5 MB langsung ke Presigned URL MinIO lalu membaca header respons `ETag` untuk dikirim ke fase `complete`. Pada berbagai konfigurasi browser/reverse-proxy/MinIO lokal maupun staging, header `ETag` sering tidak terekspose (`Access-Control-Expose-Headers: ETag` tidak aktif atau File Gateway tidak mengembalikan daftar presigned `parts[]`), menyebabkan fase `complete` gagal dengan daftar `ETag` kosong.

Bagaimana arsitektur upload media ulasan menangani foto dan video besar secara terisolasi, tahan kegagalan jaringan, dan kompatibel lintas-lingkungan tanpa mengorbankan keandalan?

---

## Decision Drivers

- **Decoupled Uploads (Standar 2026)**: Memisahkan endpoint JSON ulasan dari endpoint upload biner menggunakan infrastruktur bersama `FileUploaderService` + `FileGatewayModule.register('REVIEW_FILE_GATEWAY_TOKEN')`.
- **Resiliensi Video 50 MB di Jaringan Mobile**: Mendukung chunking 5 MB, sesi terlacak (`VideoUploadSession`), pembatalan (`abort`), pembersihan otomatis sesi kadaluarsa (cron per jam), serta *idempotent completion*.
- **Ketahanan Terhadap Kendala CORS MinIO**: Upload video tetap harus berhasil 100% meskipun presigned URL tidak mengembalikan header `ETag` atau array `parts[]` kosong.
- **Isolasi Kepemilikan Folder**: Folder penyimpanan terstruktur jelas per ulasan (`reviews/{reviewId}/photos` dan `reviews/{reviewId}/videos`).

---

## Considered Options

- **Opsi 1**: Single monolithic multipart `POST /api/v1/reviews` membawa teks + seluruh foto + video dalam satu request.
- **Opsi 2**: Staging upload sebelum review dibuat (*upload-first staging table*) dengan Direct Presigned PUT MinIO saja.
- **Opsi 3 (Terpilih)**: **Review-First Decoupled Upload** melalui `ReviewMediaController` + `FileUploaderService` (`REVIEW_FILE_GATEWAY_TOKEN`), dilengkapi **Multipart Video 3 Fase** (`initiate` → Direct PUT atau **Monolith `/part` Proxy** → idempotent `complete`) serta **Deterministic Part Fallback**.

---

## Decision Outcome

Opsi terpilih: **Opsi 3**, karena memberikan jalur paling andal di seluruh lingkungan (lokal, staging, produksi) dengan struktur penyimpanan langsung terikat ke `reviewId` dan pelacakan sesi penuh di PostgreSQL.

Mekanisme kunci pada `src/modules/review/controller/review-media.controller.ts`:

1. **Review-First Linking**: `POST /api/v1/reviews` menciptakan `Review` lebih dulu untuk mendapatkan `reviewId`. Frontend kemudian mengeksekusi upload foto (`POST /reviews/:reviewId/media/photo`) dan video secara paralel (`Promise.all`), dengan *Non-Destructive Post-Submit Recovery* jika jaringan putus di tengah upload media.
2. **Foto via `FileUploaderService`**: Diteruskan ke File Gateway (`POST /files/upload`, target `reviews/${reviewId}/photos`, timeout 60s) untuk kompresi WebP otomatis, lalu disimpan ke tabel `review_media`.
3. **Multipart Video 3 Fase + Dual-Path Chunking**:
   - `POST /reviews/:reviewId/media/video/initiate`: Membuka sesi multipart di File Gateway, menyimpan `VideoUploadSession` (masa berlaku 24 jam, `totalParts = Math.ceil(fileSize / 5MB)`), dan menghasilkan **deterministic fallback `parts[]`** (`1..totalParts` dengan `uploadUrl: ''`) bila File Gateway tidak mengembalikan daftar presigned URL.
   - `POST /reviews/:reviewId/media/video/part`: **Monolith Proxy** yang menerima chunk 5 MB (`multipart/form-data`: `sessionId`, `partNumber`, `file`), meneruskannya server-to-server ke `FileGatewayAdapter.uploadMultipartPart()` (timeout 120s), dan mengembalikan `{ partNumber, etag }` tanpa terpengaruh restriksi CORS browser!
   - `POST /reviews/:reviewId/media/video/complete`: Bersifat **idempoten** (jika `session.status === 'COMPLETED' && session.publicUrl`, langsung mengembalikan record `ReviewMedia` yang sudah ada) dan menyimpan `ReviewMedia` + memperbarui sesi secara atomik.
   - `POST /reviews/:reviewId/media/video/abort` + `ReviewScheduler.cleanupExpiredVideoSessions()` (`EVERY_HOUR`): Menghentikan sesi terbengkalai di File Gateway dan menghapus baris kadaluarsa.

### Positive Consequences

- **100% Bebas Kegagalan CORS `ETag`**: Jalur fallback `/video/part` menjamin `ETag` selalu berhasil dikumpulkan di server bahkan ketika MinIO tidak mengekspos header CORS `ETag`.
- **Idempotent Recovery**: Retry jaringan pada fase `complete` tidak menciptakan baris `ReviewMedia` ganda atau error palsu.
- **Anti-Orphan Sesi Video**: Cron per jam membersihkan `VideoUploadSession` berstatus `INITIATED`/`UPLOADING` yang melewati 24 jam beserta part parsial di File Gateway.
- **Konsisten dengan Modul Lain**: Menggunakan `FileGatewayModule.register('REVIEW_FILE_GATEWAY_TOKEN')` yang identik dengan modul Order Dispute, Product, dan Chat.

### Negative Consequences

- **Risiko Review Parsial (Sementara)**: Karena review dipublikasikan sebelum upload media selesai, jika pembeli membatalkan upload di tengah jalan dan memilih "Selesaikan Tanpa Media", ulasan tetap tayang tanpa foto/video. Mitigasi: *Non-Destructive Post-Submit Recovery* di modal B2C memberi opsi retry media sebelum menutup modal.
- **Beban Bandwidth & Memori Monolith pada Jalur `/part` Proxy**: Setiap chunk 5 MB di-buffer sementara di memori Fastify (`part.toBuffer()`) saat melewati `/video/part`. Mitigasi: batas chunk dikunci 5 MB dan batas `@fastify/multipart` di `src/main.ts` dibatasi 50 MB.
- **Hardening Tertunda pada `ReviewMediaController`**: `uploadPhoto()` saat ini masih memanggil `uploadImageFromRequest()` (bukan `uploadWithPolicy()` yang memeriksa *magic bytes* & dimensi) dan belum memasang `MediaUploadRateLimiter`, batas ukuran 10 MB/50 MB eksplisit, maupun batas jumlah 5 foto / 1 video di server.
- **Revisit Trigger**: Jika trafik upload video serentak melebihi kapasitas memori Monolith (misal > 50 upload video simultan), aktifkan CORS `Access-Control-Expose-Headers: ETag` secara permanen pada S3/CDN produksi agar 99% trafik menggunakan Direct Presigned PUT dan `/video/part` hanya menjadi fallback darurat, serta pertimbangkan migrasi ke model *staging upload-first* (sesuai RFC Fase 2).

---

## Pros and Cons of the Options

### Opsi 1: Single Monolithic Multipart `POST /reviews`

- **Good**, karena secara teoretis atomic dalam satu HTTP request.
- **Bad**, karena gagal total untuk video 50 MB pada koneksi mobile (tidak bisa resume/chunk), membenturkan parser multipart dengan `ValidationPipe`, dan menyumbat worker Fastify.

### Opsi 2: Staging Upload-First + Direct Presigned PUT Saja

- **Good**, karena menghindari review parsial dan meminimalkan lalu lintas biner melalui server Monolith.
- **Bad**, karena menambah kompleksitas tabel *staging* + garbage collector tersendiri, dan rentan gagal total di browser bila konfigurasi CORS `ETag` MinIO belum sempurna.

### Opsi 3: Review-First + `FileUploaderService` + Dual-Path `/part` Proxy

- **Good**, karena cepat diintegrasikan dengan kontrak `FileGatewayModule`, deterministik terhadap kendala CORS, idempoten saat retry, dan mendukung paralelisasi foto + video.
- **Bad**, karena jalur proxy `/part` memakan memori buffer 5 MB per chunk di server dan memerlukan pola *Non-Destructive Recovery* di sisi UI.
