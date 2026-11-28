---
title: Media Uploads API Reference
module: product-catalog-module
doc_type: reference
status: stable
owner: "@team-catalog"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/product-catalog/controller/product-media.controller.ts
  - src/modules/product-catalog/controller/banner.controller.ts
  - src/modules/product-catalog/product-catalog.module.ts
  - src/core/infrastructure/file-gateway/file-uploader.service.ts
  - src/core/infrastructure/file-gateway/file-gateway.adapter.ts
  - src/core/infrastructure/file-gateway/file-gateway.module.ts
  - src/core/infrastructure/file-gateway/media-upload-rate-limiter.service.ts
  - src/core/ports/file-storage.port.ts
  - src/main.ts
  - .env.example
---

# Media Uploads API Reference

Dokumen ini merinci seluruh **4 endpoint upload media** yang diekspos oleh `product-catalog-module`: **3 endpoint** pada `ProductMediaController` (`/api/v1/products/:productId/media/*`) untuk gambar dan video produk, serta **1 endpoint** pada `BannersController` (`/api/v1/admin/banners/media`) untuk gambar hero banner Desktop dan Mobile.

## Arsitektur Upstream File Gateway

`ProductCatalogModule` mendaftarkan koneksi ke layanan eksternal File Gateway melalui `FileGatewayModule.register('PRODUCT_FILE_GATEWAY_TOKEN')` pada `src/modules/product-catalog/product-catalog.module.ts`.

| Konfigurasi | Nilai Default (`.env.example`) | Sumber & Catatan |
| --- | --- | --- |
| `FILE_GATEWAY_BASE_URL` | `http://127.0.0.1:8001/api/v1` | URL dasar layanan File Gateway (wajib ada saat bootstrap; gagal start bila kosong) |
| `PRODUCT_FILE_GATEWAY_TOKEN` | `"replace-me"` | Bearer token autentikasi service-to-service ke File Gateway (`FileGatewayModule` fallback ke `CHAT_FILE_GATEWAY_TOKEN` lalu `PRODUCT_FILE_GATEWAY_TOKEN` bila key utama kosong) |
| Batas Multipart Global | `50 * 1024 * 1024` bytes (50 MB) | `@fastify/multipart` pada `src/main.ts` |
| Timeout Upload Gambar | `60_000 ms` (60 detik) | `FileGatewayAdapter.uploadFile()` → `POST ${FILE_GATEWAY_BASE_URL}/files/upload` |
| Timeout Video Initiate | `60_000 ms` (60 detik) | `FileGatewayAdapter.initiateMultipartUpload()` → `POST ${FILE_GATEWAY_BASE_URL}/files/video/multipart/initiate` |
| Timeout Video Complete | `120_000 ms` (120 detik) | `FileGatewayAdapter.completeMultipartUpload()` → `POST ${FILE_GATEWAY_BASE_URL}/files/video/multipart/complete` |

### Bentuk Data `FileGatewayUploadResult` (`snake_case`)

Berbeda dengan endpoint upload baru yang memakai `FileUploaderService.uploadWithPolicy()` (format camelCase `UploadedMediaResult`), seluruh endpoint media di `product-catalog-module` saat ini memanggil metode legacy `FileUploaderService.uploadImageFromRequest()` sehingga mengembalikan properti **`snake_case`** mentah dari `FileGatewayUploadResult` (`src/core/ports/file-storage.port.ts`):

```typescript
export interface FileGatewayUploadResult {
  file_id: string;
  public_url: string;
  original_name: string;
  mime_type: string;
  size: number;
  is_optimized: boolean;
}
```

> [!NOTE]
> `FileUploaderService.uploadImageFromRequest()` mengembalikan `{ data: uploadResult }`, sedangkan `initiateVideoUpload()` dan `completeVideoUpload()` mengembalikan `{ success: true, message: '...', data: result }`. Karena `ResponseInterceptor` mendeteksi properti `'data' in data` (`src/core/interceptors/ResponseInterceptor.ts` baris 118), interceptor **tidak** membuat nested `data.data` — respons akhir tetap berbentuk standar `{ success, statusCode, message, data: FileGatewayUploadResult, error: null, meta }`.

## Endpoint `ProductMediaController`

### `POST /api/v1/products/:productId/media/image`

Mengunggah satu file gambar produk melalui `multipart/form-data` ke sub-folder `products/:productId/images` pada File Gateway.

- **Auth & Permission**: **Tidak ada guard** (lihat P0 Implementation Note di bawah!)
- **Rate Limit**: Hanya `ApiRateLimitGuard` global tier `mutation` (`90 req / 60s`); belum memakai `MediaUploadRateLimiter`
- **Request Content-Type**: `multipart/form-data` (kirim 1 file pada field form apa saja, lazimnya `file`)
- **Validasi Aktual**:
  - `req.isMultipart()` harus bernilai `true` (`400 Bad Request`)
  - File wajib ada (`400 Bad Request`)
  - `data.mimetype.startsWith('image/')` (`400 Bad Request`) — **tanpa whitelist ekstensi/MIME dan tanpa batas ukuran selain 50 MB global**

```bash
curl -X POST "http://localhost:8010/api/v1/products/clxprod0001/media/image" \
  -H "Authorization: Bearer <VENDOR_ACCESS_TOKEN>" \
  -F "file=@./product-hero.webp;type=image/webp"
```

**Response (`201 Created`):**

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Success",
  "data": {
    "file_id": "fg_img_91827364",
    "public_url": "https://cdn.larisin.local/products/clxprod0001/images/product-hero.webp",
    "original_name": "product-hero.webp",
    "mime_type": "image/webp",
    "size": 248320,
    "is_optimized": true
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T12:20:00.000Z",
    "path": "/api/v1/products/clxprod0001/media/image",
    "requestId": "req-med-01",
    "durationMs": 312
  }
}
```

### `POST /api/v1/products/:productId/media/video/initiate`

Menginisiasi sesi multipart upload video produk ke sub-folder `products/:productId/videos` pada File Gateway.

- **Auth & Permission**: **Tidak ada guard** (lihat P0 Implementation Note)
- **Rate Limit**: `mutation` (`90 req / 60s`)
- **Request Content-Type**: `application/json`

| Field | Tipe | Wajib | Validasi Aktual |
| --- | --- | --- | --- |
| `fileName` | `string` | Ya | Truthy check manual di controller (`400 BAD_REQUEST` jika kosong) |
| `mimeType` | `string` | Ya | Truthy check + `mimeType.startsWith('video/')` di `FileUploaderService` (`400 Bad Request` bila bukan `video/*`) |
| `fileSize` | `number` | Ya | Truthy check manual di controller (dalam bytes; tidak ada batas maksimum di controller) |

```bash
curl -X POST "http://localhost:8010/api/v1/products/clxprod0001/media/video/initiate" \
  -H "Content-Type: application/json" \
  -d '{
    "fileName": "demo-unboxing.mp4",
    "mimeType": "video/mp4",
    "fileSize": 18874368
  }'
```

**Response (`201 Created`):**

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Multipart upload untuk video diinisiasi",
  "data": {
    "upload_id": "mpu_88219a0c",
    "file_path": "products/clxprod0001/videos/demo-unboxing.mp4"
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T12:22:00.000Z",
    "path": "/api/v1/products/clxprod0001/media/video/initiate",
    "requestId": "req-med-02",
    "durationMs": 85
  }
}
```

### `POST /api/v1/products/:productId/media/video/complete`

Menyelesaikan dan menggabungkan seluruh chunk/part multipart upload video pada File Gateway.

- **Auth & Permission**: **Tidak ada guard** (lihat P0 Implementation Note)
- **Rate Limit**: `mutation` (`90 req / 60s`)
- **Request Content-Type**: `application/json`

| Field | Tipe | Wajib | Keterangan |
| --- | --- | --- | --- |
| `uploadId` | `string` | Ya | ID sesi multipart dari respons `video/initiate` (diteruskan sebagai `upload_id`) |
| `filePath` | `string` | Ya | Path file target dari respons `video/initiate` (diteruskan sebagai `file_path`) |
| `originalName` | `string` | Ya | Nama file asli (diteruskan sebagai `original_name`) |
| `size` | `number` | Ya | Total ukuran file dalam bytes |
| `mimeType` | `string` | Ya | MIME type video (diteruskan sebagai `mime_type`) |
| `parts` | `Array<{ part_number: number; etag: string }>` | Ya | Daftar nomor part dan ETag hasil unggahan tiap chunk |

```bash
curl -X POST "http://localhost:8010/api/v1/products/clxprod0001/media/video/complete" \
  -H "Content-Type: application/json" \
  -d '{
    "uploadId": "mpu_88219a0c",
    "filePath": "products/clxprod0001/videos/demo-unboxing.mp4",
    "originalName": "demo-unboxing.mp4",
    "size": 18874368,
    "mimeType": "video/mp4",
    "parts": [
      { "part_number": 1, "etag": "\"e1a2b3c4\"" },
      { "part_number": 2, "etag": "\"d5e6f7a8\"" }
    ]
  }'
```

**Response (`201 Created`):**

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Video berhasil diunggah dan digabungkan",
  "data": {
    "file_id": "fg_vid_441209",
    "public_url": "https://cdn.larisin.local/products/clxprod0001/videos/demo-unboxing.mp4",
    "original_name": "demo-unboxing.mp4",
    "mime_type": "video/mp4",
    "size": 18874368,
    "is_optimized": false
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T12:25:00.000Z",
    "path": "/api/v1/products/clxprod0001/media/video/complete",
    "requestId": "req-med-03",
    "durationMs": 420
  }
}
```

## Endpoint Media `BannersController`

### `POST /api/v1/admin/banners/media`

Mengunggah aset gambar banner promo secara terpisah untuk varian Desktop atau Mobile (Standar Smart Aspect-Aware Hero 2026) sebelum mengirim URL hasil unggahan ke `POST /api/v1/admin/banners` atau `PATCH /api/v1/admin/banners/:id`.

- **Alias**: `POST /api/v1/api/admin/banners/media`
- **Auth & Permission**: `JwtAuthGuard`, `PermissionsGuard`, `@RequirePermissions({ action: 'promotion:manage' })`
- **Rate Limit**: `mutation` (`90 req / 60s`) — belum memakai `MediaUploadRateLimiter`
- **Request Content-Type**: `multipart/form-data`
- **Target Folder Upstream**: `banners/desktop` (default) atau `banners/mobile`
- **Validasi Aktual (`uploadImageFromRequest` options)**:
  - `allowedMimeTypes`: `['image/jpeg', 'image/png', 'image/webp', 'image/avif']`
  - `maxFileSizeBytes`: `5 * 1024 * 1024` (5 MB)

| Query Param | Nilai Valid | Default | `recommendedAspectRatio` pada Respons |
| --- | --- | --- | --- |
| `target` | `'desktop' \| 'mobile'` | `'desktop'` (nilai selain `'mobile'` otomatis dinormalisasi ke `'desktop'`) | `'16:6'` untuk `desktop`, `'2:1'` untuk `mobile` |

```bash
curl -X POST "http://localhost:8010/api/v1/admin/banners/media?target=desktop" \
  -H "Authorization: Bearer <ADMIN_ACCESS_TOKEN>" \
  -F "file=@./hero-banner-16x6.webp;type=image/webp"
```

**Response (`201 Created`):**

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Success",
  "data": {
    "file_id": "fg_ban_77310",
    "public_url": "https://cdn.larisin.local/banners/desktop/hero-banner-16x6.webp",
    "original_name": "hero-banner-16x6.webp",
    "mime_type": "image/webp",
    "size": 412900,
    "is_optimized": true,
    "target": "desktop",
    "recommendedAspectRatio": "16:6"
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T12:28:00.000Z",
    "path": "/api/v1/admin/banners/media?target=desktop",
    "requestId": "req-med-04",
    "durationMs": 265
  }
}
```

## Catatan Implementasi dan Kerentanan Kritis (P0)

> [!WARNING] Implementation Note
> Audit keamanan pada `ProductMediaController` (`src/modules/product-catalog/controller/product-media.controller.ts`) dan `BannersController.uploadMedia()` (`src/modules/product-catalog/controller/banner.controller.ts`) menemukan beberapa celah **P0 (Critical)** yang wajib segera dimitigasi sebelum traffic produksi penuh:
>
> 1. **[P0 — Seluruh 3 Route `ProductMediaController` Tanpa Autentikasi & Tanpa Ownership Check]**: `ProductMediaController` **tidak memiliki** `@UseGuards(JwtAuthGuard, PermissionsGuard)`, tidak mensyaratkan izin `product:create`/`product:update`, dan tidak pernah mengecek ke database apakah `:productId` eksis atau dimiliki oleh toko vendor pemanggil. Pelaku anonim dapat menyalahgunakan endpoint ini sebagai free public file hosting menggunakan token internal `PRODUCT_FILE_GATEWAY_TOKEN`.
> 2. **[P0 — Stored XSS via `image/svg+xml`, Tanpa Magic Bytes, Batas 50 MB, dan `:productId` Path Traversal]**:
>    - `POST /products/:productId/media/image` memanggil metode legacy `FileUploaderService.uploadImageFromRequest(req, targetFolder)` tanpa `options`. Validasi hanya mengecek `data.mimetype.startsWith('image/')` pada header multipart yang dikontrol klien — memungkinkan upload file **`image/svg+xml` berisi skrip `<script>` (Stored XSS)** maupun file non-gambar yang MIME-nya dipalsukan.
>    - Tidak ada batas ukuran khusus gambar, sehingga mewarisi limit global `@fastify/multipart` **50 MB** (`src/main.ts` baris 28) dan memuat seluruh file ke RAM via `await data.toBuffer()` (risiko OOM/DoS).
>    - Parameter `:productId` langsung disisipkan ke `products/${productId}/images` dan `products/${productId}/videos` tanpa sanitasi atau validasi format ID → rentan **Path Traversal** (mis. `productId = "..%2F..%2Fusers"`).
> 3. **[Incomplete API — Tidak Ada Route `video/part` dan `video/abort`]**: Meskipun `FileUploaderService` sudah mengimplementasikan `uploadVideoPart()` dan `abortVideoUpload()`, `ProductMediaController` tidak mendaftarkan route HTTP untuk keduanya. Klien tidak memiliki jalur resmi di monolith untuk mengirim chunk part video maupun membersihkan multipart upload yang gagal. Selain itu, `POST /products/:productId/media/video/complete` menerima tipe inline tanpa DTO `class-validator`, sehingga `ValidationPipe({ whitelist: true })` tidak memvalidasi field body dan tidak memeriksa apakah `:productId` cocok dengan `filePath`.
> 4. **[Missing Defense — Tidak Menggunakan `MediaUploadRateLimiter`]**: `FileGatewayModule.register()` menyediakan `MediaUploadRateLimiter` (`15 req / 60s` per `userId` dengan Redis + fallback in-memory, dipakai oleh `UserMediaController`, `VendorMediaController`, dan `MediaController`), namun baik `ProductMediaController` maupun `BannersController.uploadMedia()` belum menginjeksi maupun memanggil `rateLimiter.enforce()`.
> 5. **[P1 — Banner Media Masih Memakai Pipeline Legacy Unverified + Terdampak P0 Vendor Takeover]**: Meskipun `POST /admin/banners/media` membatasi MIME (`jpeg`, `png`, `webp`, `avif`) dan ukuran `5 MB`, endpoint ini tetap memanggil legacy `uploadImageFromRequest()` alih-alih `uploadWithPolicy()` — sehingga **tidak memverifikasi magic bytes** (`verifyFileMagicBytes`), **tidak memeriksa dimensi gambar** (`parseImageDimensions` terhadap decompression bomb), dan baru mengecek batas `5 MB` *setelah* seluruh buffer (hingga 50 MB) dibaca ke RAM! Selain itu, endpoint ini terkena celah P0 Vendor Banner Takeover melalui izin `promotion:manage`.

## Dokumen Terkait

- [API Reference Overview](./README.md)
- [Banners & Promos API Reference](./banners-and-promos.md)
- [Error Codes Reference](./error-codes.md)
- [Product & Banner Media Flow](../20-business-flows/product-and-banner-media.md)
- [Security Controls](../40-security/security-controls.md)
- [Protecting a Catalog Endpoint Guide](../50-guides/protecting-a-catalog-endpoint.md)
