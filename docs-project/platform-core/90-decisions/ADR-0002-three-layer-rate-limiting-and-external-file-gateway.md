---
title: "ADR-0002: Pertahanan Rate Limiting 3 Lapis (ApiRateLimitGuard) dan Pemisahan Unggah Media ke External File Gateway"
module: platform-core
doc_type: adr
status: accepted
owner: "@platform-eng"
last_reviewed: 2026-11-28
source_of_truth:
  - src/main.ts
  - src/app.module.ts
  - src/core/security/api-rate-limit.guard.ts
  - src/core/http/client-ip.util.ts
  - src/core/infrastructure/file-gateway/file-gateway.module.ts
  - src/core/infrastructure/file-gateway/file-uploader.service.ts
  - src/core/infrastructure/file-gateway/media-upload-rate-limiter.service.ts
  - src/core/validators/safe-storage-url.validator.ts
  - src/core/exceptions/GlobalExceptionFilter.ts
---

# ADR-0002: Pertahanan Rate Limiting 3 Lapis (`ApiRateLimitGuard`) dan Pemisahan Unggah Media ke External File Gateway

## Context and Problem Statement

Dengan berhentinya penggunaan API Gateway eksternal lama dan penyatuan layanan ke dalam `larisin-monolith`, aplikasi backend menghadapi dua risiko arsitektural utama:

1. **Ancaman Penyalahgunaan Trafik L7**: Tanpa mekanisme pembatasan trafik yang tangguh dan anti-spoofing, endpoint autentikasi (`/auth/login`, `/auth/send-otp`), transaksi (`/orders`, `/vouchers`, `/payments`), serta katalog publik rentan terhadap *credential stuffing*, *voucher farming*, *AI scraper*, dan *DDoS L7*.
2. **Beban Pemrosesan Biner & Bentrokan Multipart**: Pada desain lama, unggah media dicampur langsung ke form bisnis `multipart/form-data` dan/atau disimpan di filesystem lokal server aplikasi. Hal ini menyumbat event loop Fastify saat kompresi gambar/video besar, merusak validasi DTO `class-validator`, dan menyulitkan penskalaan stateless.

Bagaimana Larisin melindungi ketersediaan API di seluruh lapisan jaringan sekaligus menangani unggah media biner hingga `50 MB` secara aman dan stateless?

---

## Decision Drivers

- **Defense-in-Depth Anti-Bypass**: Proteksi harus tetap bekerja meski satu lapisan terganggu (misalnya Redis restart tidak boleh membuat backend *fail-open*), dan resolusi IP harus kebal terhadap pemalsuan header `X-Forwarded-For` maupun `True-Client-IP`.
- **Stateless Monolith & Zero Event-Loop Blocking**: Pemrosesan berat aset biner (konversi WebP, resize, penyimpanan S3/MinIO, multipart video chunking) harus didelegasikan keluar dari runtime bisnis utama.
- **Kontrak Error & Media Standar Industri**: Respons `429` wajib mematuhi RFC 9110 (`Retry-After`, `X-RateLimit-*`) dan penyimpanan URL media di database wajib kebal terhadap SSRF/XSS (`@IsSafeStorageUrl()`).

---

## Considered Options

- **Opsi 1: Rate Limiting In-Memory Tunggal (`@nestjs/throttler`) + Penyimpanan File di Disk Lokal Monolith** — Sederhana untuk satu VPS, tanpa ketergantungan File Gateway eksternal.
- **Opsi 2: Pertahanan Rate Limiting 3 Lapis (Cloudflare WAF + Next.js Edge Middleware + `ApiRateLimitGuard` Redis/FIFO) + External MinIO File Gateway (`FileGatewayModule`)** — Memisahkan keamanan edge, middleware B2C, dan backend terdistribusi, serta memisahkan unggah biner ke layanan File Gateway eksternal melalui pola *decoupled upload*.
- **Opsi 3: Presigned URL S3 Langsung dari Browser Tanpa Proxy Validasi Backend** — Klien meminta presigned URL lalu mengunggah langsung ke S3/MinIO tanpa melewati validasi magic-bytes di monolith.

---

## Decision Outcome

Opsi terpilih: **Opsi 2 — Pertahanan Rate Limiting 3 Lapis + External MinIO File Gateway (`FileGatewayModule`)**.

Komponen inti yang ditetapkan di `src/core/`:

1. **Global `ApiRateLimitGuard`** (`src/app.module.ts:47-50` & `src/core/security/api-rate-limit.guard.ts`):
   - Klasifikasi otomatis 5 tier (`skip`, `auth_sensitive` `25/60s`, `transactional_write` `30/60s`, `mutation` `90/60s`, `public_read` `240/60s`) dengan override decorator `@RateLimitTier` dan `@SkipRateLimit`.
   - Penyimpanan utama berbasis Redis atomic `INCR`/`EXPIRE` dengan fallback in-memory **bounded FIFO (`20.000` key, evict 10% tertua — tanpa `.clear()`)**.
   - Resolusi IP anti-spoofing via `resolveTrustedClientIp()` (`cf-connecting-ip` → `true-client-ip` opt-in → `x-real-ip` → rightmost `x-forwarded-for` via `TRUSTED_PROXY_HOPS` → `request.ip`).
   - Standar RFC 9110 `Retry-After` dan `X-RateLimit-*` yang diekspos pada CORS `exposedHeaders` (`src/main.ts:86-93`) dan ditangani oleh `@larisin/api-client` dengan `retryable: false`.
2. **Decoupled Media Pipeline (`FileGatewayModule` + `FileUploaderService` + `MediaUploadRateLimiter`)**:
   - Modul domain mendaftar melalui `FileGatewayModule.register('<MOD>_FILE_GATEWAY_TOKEN')` yang mengabstraksi komunikasi HTTP ke layanan File Gateway eksternal (`FILE_GATEWAY_BASE_URL`) lewat port `FILE_STORAGE_PORT`.
   - Unggah media baru wajib melalui `uploadWithPolicy()` (stream limit Fastify, validasi magic-bytes, cek dimensi gambar, sanitasi filename) dan dibatasi `MediaUploadRateLimiter` (`15 req / 60s / userId`).
   - DTO bisnis hanya menerima URL storage tervalidasi `@IsSafeStorageUrl()`.

### Positive Consequences

- **Anti Fail-Open & Anti Key-Flooding**: Jika Redis sedang restart, monolith tetap membatasi trafik via bounded FIFO fallback tanpa bisa di-reset oleh serangan flooding.
- **Stateless Backend & Validasi DTO Bersih**: Aplikasi monolith tidak menyimpan file di disk lokal sehingga siap direplikasi horizontal, dan form bisnis menerima JSON bersih tervalidasi `class-validator`.
- **Keamanan Unggah Biner Berlapis**: `uploadWithPolicy()` menolak file spoofing (EXE/SVG XSS berkedok JPEG) sebelum menyentuh File Gateway, sementara aset publik dilayani langsung dari MinIO/CDN tanpa membebani Fastify.

### Negative Consequences

- **Utang Teknis `APP_GUARD` Execution Order (P1)**: Karena `ApiRateLimitGuard` terdaftar sebagai global `APP_GUARD`, ia dieksekusi **sebelum** route-level `JwtAuthGuard`. Properti `request.user` selalu `undefined` sehingga branch key per-user (`u:${userId}:${ip}`) menjadi *dead code* dan seluruh request HTTP saat ini terikat ke key IP murni (`ip:${clientIp}`).
- **Utang Teknis Silent Token Fallback & Legacy Upload Methods (P1)**: `FileGatewayModule.register()` (`file-gateway.module.ts:22-25`) diam-diam fallback ke `CHAT_FILE_GATEWAY_TOKEN` lalu `PRODUCT_FILE_GATEWAY_TOKEN` jika token modul kosong; dan dua method legacy (`uploadImageFromRequest`, `uploadGenericFileFromRequest`) masih ada tanpa validasi magic-bytes.
- **Header Keamanan HTTP & Kompresi Belum Terpasang (P1)**: `src/main.ts` belum mendaftarkan `@fastify/helmet` maupun `@fastify/compress`, sehingga perlindungan header keamanan HTTP saat ini masih sangat bergantung pada lapisan edge Cloudflare/Nginx.
- **Ketergantungan Layanan Eksternal untuk Upload**: Jika proses External File Gateway mati, unggah media baru gagal (meski pembacaan aset eksisting dari CDN/MinIO tetap berjalan normal).

### Revisit Triggers

Keputusan ini perlu ditinjau ulang apabila:

1. Volume unggah video/media berkapasitas besar (`> 50 MB`) menjenuhkan bandwidth proxy Fastify → pertimbangkan perpindahan ke direct-to-S3 presigned upload untuk video (dengan tetap mempertahankan verifikasi pasca-upload).
2. Keluhan false-positive `429` dari pengguna terautentikasi di jaringan NAT/kantor bersama meningkat → wajib memisahkan pre-auth IP guard dan post-auth per-user guard.
3. Kebutuhan aturan rate limiting yang sangat dinamis per tenant/partner (seperti quota API B2B/affiliate) membutuhkan *sliding-window Lua script* terpusat di Redis.

---

## Pros and Cons of the Options

### Opsi 1: Throttler In-Memory + Disk Lokal Monolith

- **Good**, karena nol ketergantungan jaringan tambahan untuk unggah file dan setup awal sangat singkat.
- **Bad**, karena merusak sifat stateless monolith (tidak bisa horizontal scaling), membebani CPU/RAM Node.js untuk kompresi gambar, dan kuota rate limit tidak sinkron antar replica.

### Opsi 2: 3-Layer Rate Limiting + External File Gateway

- **Good**, karena memberikan pertahanan berlapis anti-bypass, fallback FIFO aman, isolasi beban pemrosesan media, dan validasi magic-bytes sebelum storage.
- **Bad**, karena menambah satu hop jaringan internal ke File Gateway serta memerlukan disiplin penutupan celah konfigurasi (`APP_GUARD` order, token fallback, `@fastify/helmet`).

### Opsi 3: Direct Browser Presigned URL Tanpa Proxy Validasi

- **Good**, karena beban bandwidth file biner nol di backend monolith.
- **Bad**, karena lebih sulit melakukan inspeksi magic-bytes sinkron sebelum objek masuk ke bucket publik dan memerlukan pipeline *async malware/MIME quarantine* yang lebih kompleks.

---

## Dokumen Terkait

- [Rate Limiting & Cyber Defense](../40-security/rate-limiting-and-cyber-defense.md)
- [Platform Security Controls & Tech Debt Backlog](../40-security/security-controls.md)
- [Media Upload & File Gateway Pipeline](../20-business-flows/media-upload-and-file-gateway-pipeline.md)
- [External File Gateway API](../30-api-reference/external-file-gateway-api.md)
- [Universal Media & API Client Standards](../60-frontend-integration/universal-media-and-api-client-standards.md)
