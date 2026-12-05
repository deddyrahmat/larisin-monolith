---
title: Alur Unggah Media Produk & Banner via File Gateway
module: product-catalog-module
doc_type: explanation
status: stable
owner: "@team-catalog"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/product-catalog/controller/product-media.controller.ts
  - src/modules/product-catalog/controller/banner.controller.ts
  - src/modules/product-catalog/product-catalog.module.ts
  - src/modules/product-catalog/dto/product.dto.ts
  - src/modules/product-catalog/dto/banner.dto.ts
  - src/core/infrastructure/file-gateway/file-gateway.module.ts
  - src/core/infrastructure/file-gateway/file-uploader.service.ts
  - src/core/infrastructure/file-gateway/file-gateway.adapter.ts
  - src/core/infrastructure/file-gateway/media-upload-rate-limiter.service.ts
  - src/main.ts
---

# Alur Unggah Media Produk & Banner via File Gateway

## 1. Ringkasan, Aktor & Prasyarat

Alur ini menerapkan pola **Decoupled JSON Media Pipeline** (Standar Clean Architecture 2026): klien mengunggah berkas biner (gambar produk, video produk multipart, serta gambar banner desktop/mobile) lebih dulu melalui endpoint media terpisah yang meneruskan berkas ke layanan eksternal **File Gateway** (`FILE_GATEWAY_BASE_URL`, default port `:8001` dengan backend MinIO/WebP optimization). Setelah menerima `public_url`, klien mengirimkan payload JSON murni berisi URL gambar ke endpoint pembuatan/pembaruan produk atau banner.

- **Tujuan Bisnis**: Memisahkan transfer *binary payload* berukuran besar dari transaksi metadata katalog di PostgreSQL agar endpoint `POST/PATCH /products` dan `POST/PATCH /admin/banners` tetap ringan, cepat, dan mudah divalidasi oleh `ValidationPipe`.
- **Aktor Terlibat**:
  - **Vendor Owner / Staff**: Mengunggah foto dan video produk melalui `ProductMediaController`, lalu menyertakan URL hasil unggah di `images[]` pada `POST/PATCH /api/v1/products`.
  - **Platform Admin (`promotion:manage`)**: Mengunggah aset gambar banner Desktop (`16:6`) atau Mobile (`2:1`) melalui `POST /api/v1/admin/banners/media?target=desktop|mobile`, lalu menyimpannya ke `imageUrl` / `mobileImageUrl`.
  - **File Gateway (`:8001`)**: Layanan penyimpanan terpusat yang memproses optimasi gambar, penyimpanan objek, dan penggabungan *multipart video*.
- **Prasyarat**:
  - Variabel lingkungan `FILE_GATEWAY_BASE_URL` dan `PRODUCT_FILE_GATEWAY_TOKEN` terkonfigurasi dengan benar (didaftarkan melalui `FileGatewayModule.register('PRODUCT_FILE_GATEWAY_TOKEN')` di `ProductCatalogModule`).
  - Plugin `@fastify/multipart` terdaftar global di `src/main.ts` dengan batas global `fileSize: 50 * 1024 * 1024` (50 MB).
  - Untuk unggah media banner, aktor harus memiliki JWT valid dan izin `promotion:manage`.

---

## 2. Diagram Alur (Sequence Diagram)

Diagram berikut menggambarkan tiga alur media utama: unggah gambar produk, unggah video produk multipart, serta unggah media banner desktop/mobile yang dilanjutkan dengan penyimpanan JSON.

```mermaid
sequenceDiagram
    autonumber
    actor Client as "Seller Center / Admin Panel"
    participant MediaCtrl as "ProductMediaController / BannersController"
    participant Uploader as "FileUploaderService"
    participant Adapter as "FileGatewayAdapter (PRODUCT_FILE_GATEWAY_TOKEN)"
    participant FG as "File Gateway (:8001 / MinIO)"
    participant CatalogAPI as "Products / Admin Banners JSON API"

    rect rgb(235, 245, 255)
        note over Client,CatalogAPI: "Alur 1: Unggah Gambar Produk + Simpan JSON Produk"
        Client->>MediaCtrl: "POST /api/v1/products/:productId/media/image (multipart/form-data)"
        MediaCtrl->>Uploader: "uploadImageFromRequest(req, 'products/{productId}/images')"
        Uploader->>Uploader: "Cek isMultipart() & data.mimetype.startsWith('image/') -> data.toBuffer()"
        Uploader->>Adapter: "uploadFile(filePayload, targetFolder)"
        Adapter->>FG: "POST {FILE_GATEWAY_BASE_URL}/files/upload (Bearer PRODUCT_FILE_GATEWAY_TOKEN)"
        FG-->>Adapter: "{ success: true, data: { file_id, public_url, ... } }"
        Adapter-->>Client: "201 Created { data: uploadResult }"
        Client->>CatalogAPI: "POST /api/v1/products (JSON dengan images: [public_url])"
        CatalogAPI-->>Client: "201 Created (ProductImage tersimpan dengan url & publicId=url)"
    end

    rect rgb(245, 250, 235)
        note over Client,FG: "Alur 2: Inisiasi & Penyelesaian Multipart Video Produk"
        Client->>MediaCtrl: "POST /api/v1/products/:productId/media/video/initiate { fileName, mimeType, fileSize }"
        MediaCtrl->>Uploader: "initiateVideoUpload(..., 'products/{productId}/videos')"
        Uploader->>Adapter: "initiateMultipartUpload(...)"
        Adapter->>FG: "POST /files/video/multipart/initiate"
        FG-->>Client: "201 Created { uploadId, filePath, ... }"
        note over Client,FG: "GAP: Tidak ada route /video/part maupun /video/abort di ProductMediaController"
        Client->>MediaCtrl: "POST /api/v1/products/:productId/media/video/complete { uploadId, filePath, parts, ... }"
        MediaCtrl->>Uploader: "completeVideoUpload(...)"
        Uploader->>Adapter: "completeMultipartUpload(...)"
        Adapter->>FG: "POST /files/video/multipart/complete"
        FG-->>Client: "201 Created { public_url, ... }"
    end

    rect rgb(255, 245, 235)
        note over Client,CatalogAPI: "Alur 3: Unggah Banner Desktop / Mobile + Simpan JSON Banner"
        Client->>MediaCtrl: "POST /api/v1/admin/banners/media?target=desktop|mobile (JWT + multipart)"
        MediaCtrl->>MediaCtrl: "JwtAuthGuard -> PermissionsGuard (promotion:manage)"
        MediaCtrl->>Uploader: "uploadImageFromRequest(req, 'banners/{target}', { 4 MIME, max 5MB })"
        Uploader->>Adapter: "uploadFile(filePayload, 'banners/desktop|mobile')"
        Adapter->>FG: "POST /files/upload (Bearer PRODUCT_FILE_GATEWAY_TOKEN)"
        FG-->>MediaCtrl: "uploadResult"
        MediaCtrl-->>Client: "201 Created { ...result.data, target, recommendedAspectRatio }"
        Client->>CatalogAPI: "POST /api/v1/admin/banners (JSON dengan imageUrl & mobileImageUrl)"
        CatalogAPI-->>Client: "201 Created"
    end
```

---

## 3. Langkah-Langkah Detail & Alur Eksekusi

### 3.1 Wiring Modul File Gateway

1. `ProductCatalogModule` mendaftarkan `FileGatewayModule.register('PRODUCT_FILE_GATEWAY_TOKEN')`.
2. `FileGatewayModule` membaca `FILE_GATEWAY_BASE_URL` dan token `PRODUCT_FILE_GATEWAY_TOKEN` (dengan *fallback* ke `CHAT_FILE_GATEWAY_TOKEN` bila tidak terisi — melempar error saat *bootstrap* jika keduanya kosong).
3. Modul mengekspor `FILE_STORAGE_PORT` (`FileGatewayAdapter`), `FileUploaderService`, dan `MediaUploadRateLimiter`.

### 3.2 Unggah Media Produk (`ProductMediaController`)

Base path: `/api/v1/products/:productId/media`

1. **Unggah Gambar (`POST /image`)**:
   - Menyusun `targetFolder = "products/${productId}/images"`.
   - Memanggil `FileUploaderService.uploadImageFromRequest(req, targetFolder)` **tanpa parameter `options`**.
   - `FileUploaderService` memverifikasi `req.isMultipart()`, membaca file via `req.file()`, memastikan header `data.mimetype.startsWith('image/')`, membaca seluruh stream ke RAM (`await data.toBuffer()`), lalu meneruskannya ke `POST ${FILE_GATEWAY_BASE_URL}/files/upload` (timeout 60 detik).
2. **Inisiasi Video Multipart (`POST /video/initiate`)**:
   - Memvalidasi keberadaan `fileName`, `mimeType`, dan `fileSize` (jika salah satu kosong → `400 BAD_REQUEST`).
   - `initiateVideoUpload()` memeriksa `mimeType.startsWith('video/')` lalu meneruskan ke `POST ${FILE_GATEWAY_BASE_URL}/files/video/multipart/initiate` dengan `target_folder: "products/${productId}/videos"` (timeout 60 detik).
3. **Penyelesaian Video Multipart (`POST /video/complete`)**:
   - Meneruskan `{ uploadId, filePath, originalName, size, mimeType, parts }` ke `POST ${FILE_GATEWAY_BASE_URL}/files/video/multipart/complete` (timeout 120 detik).

### 3.3 Unggah Media Banner (`BannersController.uploadMedia`)

Endpoint: `POST /api/v1/admin/banners/media?target=desktop|mobile` (alias `POST /api/v1/api/admin/banners/media`).

1. Melakukan autentikasi dan otorisasi `JwtAuthGuard` + `PermissionsGuard` (`promotion:manage`).
2. Menormalisasi query `target`: hanya `'mobile'` yang menghasilkan `normalizedTarget = 'mobile'`, selain itu selalu default `'desktop'`.
3. Menentukan `folder = "banners/${normalizedTarget}"`.
4. Memanggil `FileUploaderService.uploadImageFromRequest(req, folder, { allowedMimeTypes: ['image/jpeg', 'image/png', 'image/webp', 'image/avif'], maxFileSizeBytes: 5 * 1024 * 1024 })`.
5. Mengembalikan `{ ...result.data, target: normalizedTarget, recommendedAspectRatio: normalizedTarget === 'mobile' ? '2:1' : '16:6' }`.

---

## 4. Aturan Bisnis & Validasi

### 4.1 Perbandingan Kebijakan Validasi Media Aktual

| Aspek Validasi | Produk Image (`/products/:id/media/image`) | Produk Video (`/products/:id/media/video/*`) | Banner Image (`/admin/banners/media`) |
|---|---|---|---|
| Autentikasi & Guard | `JwtAuthGuard` + `PermissionsGuard` (`product:update`/`product:create`, `isTenantSpecific: true`) + DB ownership check | `JwtAuthGuard` + `PermissionsGuard` (`product:update`/`product:create`, `isTenantSpecific: true`) + DB ownership check | `JwtAuthGuard` + `PermissionsGuard` (`promotion:manage`, `isGlobalOnly: true`) |
| Batas Ukuran File | **5 MB** (`PRODUCT_CATALOG_MEDIA_POLICIES.productImage`) | **50 MB** (`InitiateProductVideoUploadDto`) | **5 MB** (`bannerDesktop` / `bannerMobile`) |
| Format MIME Diizinkan | `image/jpeg`, `image/png`, `image/webp`, `image/avif` (SVG ditolak) | `video/*` (tervalidasi DTO) | `image/jpeg`, `image/png`, `image/webp`, `image/avif` |
| Verifikasi *Magic Bytes* | **Ya** (`uploadWithPolicy()`) | Validasi ekstensi & prefix `products/{productId}/videos/` | **Ya** (`uploadWithPolicy()`) |
| Validasi Dimensi Piksel | **Ya** (maks `4096×4096px`, anti-decompression bomb) | — | **Ya** (maks `4096×4096px` + hint `recommendedAspectRatio`) |
| Rate Limiter Khusus Upload | **Ya** (`MediaUploadRateLimiter`, scope `product-catalog`, default **30 req/60s**, env `MEDIA_UPLOAD_RATE_LIMIT_PRODUCT_MAX`) | **Ya** (`MediaUploadRateLimiter`, scope `product-catalog`, default **30 req/60s**) | **Ya** (`MediaUploadRateLimiter`, scope `default`, default **15 req/60s**, env `MEDIA_UPLOAD_RATE_LIMIT_MAX`) |
| Folder Tujuan MinIO | `products/{productId}/images` (tervalidasi `SAFE_PRODUCT_ID_REGEX`) | `products/{productId}/videos` (tervalidasi `SAFE_PRODUCT_ID_REGEX`) | `banners/desktop` atau `banners/mobile` |

---

## 5. Edge Cases & Error Handling

### 5.1 Matriks Penanganan Error

| Skenario / Edge Case | Perilaku Sistem | HTTP Status & `error.code` | Dampak / Rollback |
|---|---|---|---|
| Request bukan `multipart/form-data` atau tidak ada file | `FileUploaderService` melempar `BadRequestException` | `400 VALIDATION_ERROR` | Tidak ada panggilan File Gateway |
| MIME bukan `image/*` (atau di luar 4 tipe banner) | `FileUploaderService` menolak | `400 VALIDATION_ERROR` | Tidak ada panggilan File Gateway |
| Ukuran banner `> 5 MB` | Ditolak setelah `data.toBuffer()` selesai membaca stream | `400 VALIDATION_ERROR` | Buffer dilepas GC; tidak terkirim ke File Gateway |
| File `> 50 MB` (batas `@fastify/multipart`) | Fastify memutus stream upload | `413` / `500` | Tidak terkirim ke File Gateway |
| `video/initiate` tanpa `fileName`/`mimeType`/`fileSize` | Controller melempar `BadRequestAppException` | `400 BAD_REQUEST` | Tidak ada panggilan File Gateway |
| File Gateway `:8001` tidak dapat dijangkau / timeout 60s–120s | `FileGatewayAdapter.handleError()` melempar `InternalServerErrorException` | `500 INTERNAL_SERVER_ERROR` | Tidak ada entri DB katalog |
| Klien gagal menyimpan JSON produk setelah gambar terunggah | Gambar tetap tersimpan di MinIO tanpa referensi DB | `4xx`/`5xx` dari endpoint JSON | File menjadi *orphan object* di storage |

### 5.2 Concurrency & Resource Exhaustion

- **Tekanan Memori Heap (OOM Risk)**: Karena `uploadImageFromRequest()` tidak melewati `limits.fileSize` ke `req.file()` dan langsung memanggil `await data.toBuffer()`, 10 unggahan serentak berukuran 40–50 MB pada endpoint publik `ProductMediaController` dapat mengalokasikan ~500 MB RAM Node.js secara bersamaan dan memicu *Out-Of-Memory crash*.

---

## 6. Catatan Implementasi Aktual (Implementation Notes)

> [!NOTE] Status Remediasi Keamanan (2026-12-05)
> Seluruh temuan keamanan kritis pada pipeline media katalog telah **DIPERBAIKI (P0-1, P0-2, P1-3, P3-3 FIXED)**:
> 1. **✅ `ProductMediaController` Guard & Ownership**: Diproteksi `JwtAuthGuard` + `PermissionsGuard` (`product:update` / `product:create`, `isTenantSpecific: true`), sanitasi `SAFE_PRODUCT_ID_REGEX`, dan cek kepemilikan `product.shopId` di DB.
> 2. **✅ Pipeline `uploadWithPolicy()`**: Baik `ProductMediaController.uploadImage()` maupun `BannersController.uploadMedia()` sudah bermigrasi ke `uploadWithPolicy()` (`PRODUCT_CATALOG_MEDIA_POLICIES` — magic bytes `jpeg/png/webp/avif`, maks `5 MB`, batas dimensi `4096×4096px`, SVG ditolak).
> 3. **✅ `MediaUploadRateLimiter` Aktif & Konfigurabel**: Terpasang di seluruh 3 rute `ProductMediaController` (`scope = 'product-catalog'`, default `30 req/60s` via `MEDIA_UPLOAD_RATE_LIMIT_PRODUCT_MAX`) dan `BannersController.uploadMedia()` (`scope = 'default'`, default `15 req/60s` via `MEDIA_UPLOAD_RATE_LIMIT_MAX`).
> 4. **✅ DTO Video & Validasi URL**: `InitiateProductVideoUploadDto` / `CompleteProductVideoUploadDto` aktif (validasi prefix `filePath` & batas 50 MB), serta `@IsSafeStorageUrl()` + `SAFE_BANNER_CLICK_URL_REGEX` aktif di DTO produk & banner.
> 5. **Backlog Tersisa (Non-Security)**: Rute `/video/part` & `/video/abort` serta *orphan storage garbage collection* (`ProductImage.publicId` → `file_id`) tetap dicatat untuk iterasi optimasi storage berikutnya.

---

## 7. Observability, Domain Events & Referensi Silang

### 7.1 Observability & Sinyal Monitoring

- **Domain Events**: Endpoint media tidak memancarkan *domain event* maupun entri `ShopAuditPublisher`.
- **Sinyal Monitoring yang Disarankan**:
  - Trafik pada `/api/v1/products/*/media/*` dari request tanpa header `Authorization` (indikasi eksploitasi P0).
  - Error `FileGatewayAdapter`: `Gagal mengunggah file ke File Gateway` atau timeout 60s/120s pada `:8001`.
  - Penggunaan memori heap Node.js dan pertumbuhan ukuran bucket MinIO (*orphan media files*).

### 7.2 Referensi Silang

- Kontrak API Media Uploads: [media-uploads.md](../30-api-reference/media-uploads.md)
- Panduan Melindungi Endpoint Katalog: [protecting-a-catalog-endpoint.md](../50-guides/protecting-a-catalog-endpoint.md)
- Kontrol Keamanan & Remediasi P0: [security-controls.md](../40-security/security-controls.md)
- Siklus Hidup Produk & Simpan `images[]`: [product-lifecycle-and-audit.md](./product-lifecycle-and-audit.md)
- Manajemen Banner & Rasio Desktop/Mobile: [banner-management-and-ordering.md](./banner-management-and-ordering.md)
- Konfigurasi Lingkungan File Gateway: [local-setup-and-configuration.md](../50-guides/local-setup-and-configuration.md)
