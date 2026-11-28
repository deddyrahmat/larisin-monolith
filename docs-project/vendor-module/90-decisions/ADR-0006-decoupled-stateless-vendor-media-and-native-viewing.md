---
title: "ADR-0006: Decoupled Stateless Vendor Media Upload, Magic-Bytes Policy & Native Browser Document Viewing"
module: vendor-module
doc_type: adr
status: accepted
owner: "@team-vendor"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/media/media.controller.ts
  - src/modules/vendor/controller/vendor-media.controller.ts
  - src/core/infrastructure/file-gateway/media-upload.policy.ts
  - src/core/infrastructure/file-gateway/file-uploader.service.ts
  - src/core/infrastructure/file-gateway/media-upload-rate-limiter.service.ts
  - src/core/validators/safe-storage-url.validator.ts
---

# ADR-0006: Decoupled Stateless Vendor Media Upload, Magic-Bytes Policy & Native Browser Document Viewing

---

## Context and Problem Statement

Pada implementasi awal, unggahan media toko (KTP, NPWP, logo, banner) memiliki tiga masalah serius di backend maupun frontend:

1. **Coupled Multipart & Unauthenticated Abuse**: Mencampur unggahan berkas biner di dalam payload `multipart/form-data` pendaftaran toko membenturkan parser Fastify Multipart dengan validasi DTO NestJS (`class-validator`), sementara endpoint media vendor lama (`POST /vendors/:vendorId/media/*`) sempat dibuka tanpa autentikasi dengan folder berbasis `tempId` dari klien (temuan keamanan `S-04`).
2. **Kerentanan Konten File & DoS Storage**: Mengandalkan header `Content-Type` atau ekstensi nama file saja rentan *MIME spoofing*, file *polyglot* (gambar menyamar sebagai PDF atau sebaliknya), *decompression bomb* berdimensi raksasa, serta serangan banjir penyimpanan (*storage flood*).
3. **CORS Network Error saat Pratinjau Dokumen**: Di portal Admin dan Vendor, pengambilan dokumen KTP/NPWP dari Object Storage (MinIO/CDN) menggunakan `axios` (`b2bApi.get(url, { responseType: 'blob' })`) gagal dengan *CORS Network Error* karena `b2bApi` selalu menyertakan `withCredentials: true`.

---

## Decision Drivers

- **Pemisahan payload biner dan JSON (*Decoupled Upload*)**: Unggahan paralel di latar belakang, *orphan-safe retry* pada submit JSON, dan validasi DTO yang ketat.
- **Keamanan berkas berbasis konten biner (*Defense-in-Depth*)**: Verifikasi *magic bytes*, batas dimensi piksel, batas ukuran stream, validasi asal URL (`@IsSafeStorageUrl()`), dan rate limiting persisten.
- **Zero-CORS Document Viewing**: Admin reviewer dan penjual harus selalu dapat membuka KTP/NPWP (gambar maupun PDF) tanpa kegagalan CORS.
- **Keandalan UI terhadap Hydration & Offline Fallback**: Tidak boleh ada gambar macet di skeleton atau memicu *infinite error loop* ke domain eksternal.

---

## Considered Options

- **Opsi 1**: Mengembalikan upload `multipart/form-data` tergabung di `POST /api/v1/vendors/register` dan mem-proxy unduhan dokumen KTP melalui controller NestJS.
- **Opsi 2**: Menggunakan *presigned S3/MinIO PUT URL* langsung dari browser untuk semua jenis media vendor.
- **Opsi 3**: **Decoupled Stateless Upload melalui `POST /api/v1/media/upload/vendor-onboarding-*` (dan alias domain `/vendors/.../media/:kind`)**, **Policy-Driven Pipeline (`FileUploaderService.uploadWithPolicy` + magic bytes + batas dimensi `4096×4096` + `MediaUploadRateLimiter` 15 req/menit/user)**, **Validasi `@IsSafeStorageUrl()`**, dan **Native Browser Document Viewing**.

---

## Decision Outcome

Opsi terpilih: **Opsi 3 — Decoupled Stateless Media Pipeline + Magic-Bytes/Dimension Policy + `@IsSafeStorageUrl()` + Native Viewing**.

### Detail Implementasi Berjalan

1. **Unified Stateless Upload Endpoints**:
   - Endpoint kanonik pra-registrasi: `POST /api/v1/media/upload/vendor-onboarding-{ktp,npwp,logo,banner}` (`MediaController`) dengan folder otomatis `vendors/pending/{userId}/{kind}` (tidak pernah mempercayai `tempId` dari klien).
   - Alias backward-compatible: `POST /api/v1/vendors/onboarding/media/:kind` dan endpoint toko eksisting `POST /api/v1/vendors/:shopId/media/:kind` (dilindungi `ShopOwnershipGuard`) pada `VendorMediaController`.
   - Seluruh endpoint menggunakan `VENDOR_FILE_GATEWAY_TOKEN` untuk meneruskan berkas ke File Gateway Service (`:8001`).
2. **Policy, Magic-Bytes & Anti-DoS (`media-upload.policy.ts`, `file-uploader.service.ts`)**:
   - Batas ukuran ketat di level stream Fastify: **2 MB** untuk `logo`, **5 MB** untuk `ktp`, `npwp`, `banner`, `document` (melebihi batas → `413 MEDIA_TOO_LARGE`).
   - `verifyFileMagicBytes()` memeriksa *signature byte* biner asli (JPEG `FF D8 FF`, PNG `89 50 4E 47`, WEBP `RIFF....WEBP`, PDF `%PDF-`) serta mencegah *image-vs-PDF polyglot mismatch* (`400 MEDIA_TYPE_NOT_ALLOWED`).
   - `parseImageDimensions()` mem-parsing header PNG IHDR / JPEG SOF / WEBP VP8/VP8L/VP8X dan menolak gambar di atas **`4096×4096px`** (`415 MEDIA_TYPE_NOT_ALLOWED`) sebelum dikirim ke File Gateway.
   - `MediaUploadRateLimiter` membatasi **15 request/menit/user** di Redis (`ratelimit:media-upload:{userId}`) dengan fallback *in-memory* terbatas 10.000 key FIFO agar tidak pernah *fail-open* saat Redis terganggu (`429 RATE_LIMIT_EXCEEDED`).
   - Log audit `[PII_MEDIA_UPLOAD]` otomatis dicatat untuk konteks `isSensitivePii: true` (`ktp`, `npwp`, `document`).
3. **Validasi URL Aman & Native Document Viewing**:
   - `RegisterShopDto` dan `SubmitVerificationDto` menerapkan `@IsSafeStorageUrl()` (`src/core/validators/safe-storage-url.validator.ts`) yang menolak skema berbahaya (`javascript:`, `data:`, `file:`), *path traversal* (`..`), domain tak dikenal di luar `ALLOWED_STORAGE_ORIGINS`, serta menolak persistensi UUID mentah ke kolom URL (`pickSafeStorageUrl`).
   - Frontend wajib membuka dokumen KTP/NPWP lewat elemen native `<a href={url} target="_blank" rel="noopener noreferrer">` / `window.open` dan dilarang keras memakai `axios` dengan `responseType: 'blob'`.

### Positive Consequences

- Payload JSON pendaftaran dan pembaruan toko tetap kecil, cepat, dan tervalidasi penuh oleh `class-validator`, sekaligus mendukung *orphan-safe retry* tanpa upload ulang.
- Perlindungan berlapis terhadap *MIME spoofing*, *decompression bomb*, *XSS URL injection*, dan *storage flood*.
- Pratinjau gambar & PDF dokumen KYC berjalan stabil lintas browser tanpa hambatan CORS.
- `MediaController` dan `media-upload.policy.ts` sudah memiliki cakupan unit test otomatis (`media.controller.spec.ts` dan `media-upload.policy.spec.ts`).

### Negative Consequences

- Berkas yang terunggah saat pra-registrasi (`vendors/pending/{userId}/...`) dapat menjadi *orphan object* di storage apabila pengguna menutup halaman sebelum klik *Daftar* (dimitigasi di klien lewat *Crop-First Modal* dan memerlukan kebijakan lifecycle cleanup di storage).
- Dokumen KTP/NPWP saat ini masih tersimpan sebagai URL storage yang dapat diakses langsung jika URL diketahui (*public URL* pada File Gateway), bukan *short-lived signed URL* pada bucket privat.

> [!WARNING] Implementation Note
> Sesuai temuan keamanan `S-05` pada arsip hardening, pemindahan dokumen PII (`ktp`, `npwp`) ke *private bucket* dengan *signed URL* ber-TTL 5 menit belum diaktifkan pada File Gateway saat ini; URL yang tersimpan pada `Shop.documentKtpUrl` dan `Shop.documentNpwpUrl` masih berupa `public_url` dari File Gateway. Hal ini tercatat dalam backlog hardening UU PDP di [Data Privacy & Operations](../40-security/data-privacy-and-operations.md).

---

## Pros and Cons of the Options

### Opsi 1: Coupled Multipart + Backend Proxy Streaming untuk Dokumen

- **Pro**: Semua validasi dan transaksi terjadi dalam satu HTTP request.
- **Kontra**: Membebani memori/thread Node.js saat trafik upload/view tinggi; gagal submit form memaksa pengguna mengunggah ulang seluruh file biner; rawan konflik parser Fastify Multipart dengan NestJS DTO.

### Opsi 2: Direct Presigned PUT URL dari Browser ke MinIO/S3

- **Pro**: Nol trafik biner melalui backend monolith.
- **Kontra**: Backend kehilangan kemampuan inspeksi *magic bytes*, deteksi *decompression bomb*, dan audit PII sinkron sebelum file masuk ke bucket; konfigurasi CORS PUT di MinIO lebih kompleks.

### Opsi 3: Decoupled Stateless Upload via Monolith Policy Engine + Native Viewing (Terpilih)

- **Pro**: Kontrol keamanan konten penuh di backend (*magic bytes*, dimensi, rate limit, PII audit), kontrak respons kanonik seragam, *orphan-safe retry*, dan bebas error CORS saat viewing.
- **Kontra**: Trafik biner masih melewati monolith (dimitigasi dengan stream limit 2–5 MB) dan memerlukan pembersihan berkala objek `pending` yang ditinggalkan.
