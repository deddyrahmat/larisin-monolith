---
title: "API Reference — Dispute Media Upload"
module: order-module
doc_type: api-reference
status: active
owner: backend-order-team
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/order/controller/dispute-media.controller.ts
  - src/modules/order/order.module.ts
  - src/core/infrastructure/file-gateway/file-uploader.service.ts
  - src/main.ts
---

# API Reference — Dispute Media Upload

Dokumen ini merinci seluruh **6 endpoint** pada `DisputeMediaController` (`/api/v1/orders/suborder/:subOrderId/dispute/media`) untuk mengunggah bukti foto kendala/packing maupun video unboxing (hingga 50 MB) sebelum pembeli atau penjual mengirimkan URL bukti tersebut ke endpoint pengajuan atau sanggahan sengketa.

Seluruh upload diteruskan melalui `FileUploaderService` yang terhubung ke MinIO File Gateway menggunakan token isolasi **`ORDER_FILE_GATEWAY_TOKEN`** (`FileGatewayModule.register('ORDER_FILE_GATEWAY_TOKEN')` di `src/modules/order/order.module.ts:47`).

## Ringkasan Endpoint

Semua endpoint di bawah ini diproteksi oleh `JwtAuthGuard` dan pengecekan kepemilikan `validateAccess(subOrderId, req.user)`. Karena URL mengandung `/orders` dan menggunakan metode `POST`, seluruhnya masuk tier rate limit **`transactional_write` (30 request / menit)**.

| No | Method | Path (di bawah `/api/v1/orders/suborder/:subOrderId/dispute/media/`) | Content-Type | Tujuan | Folder MinIO Target |
| --- | --- | --- | --- | --- | --- |
| 1 | `POST` | `photo` | `multipart/form-data` | Upload 1 foto bukti (kebijakan maks 10 MB, auto-compress WebP di gateway) | `orders/disputes/:subOrderId/photos` |
| 2 | `POST` | `upload` | `multipart/form-data` | Upload foto atau video serbaguna hingga 50 MB (auto-multipart di backend jika video > 10 MB) | `orders/disputes/:subOrderId/media` |
| 3 | `POST` | `video/initiate` | `application/json` | Langkah 1: Inisiasi sesi multipart upload video unboxing (maks 50 MB, chunk 5 MB) | `orders/disputes/:subOrderId/videos` |
| 4 | `POST` | `video/part` | `multipart/form-data` | Langkah 2: Upload 1 chunk binary video dan dapatkan `etag` | (sesuai `filePath`) |
| 5 | `POST` | `video/complete` | `application/json` | Langkah 3: Gabungkan seluruh chunk berdasarkan daftar `(partNumber, etag)` | (sesuai `filePath`) |
| 6 | `POST` | `video/abort` | `application/json` | Batalkan sesi multipart & bersihkan part sementara di MinIO | (sesuai `filePath`) |

> [!WARNING] Implementation Note
> 1. **Akses Penjual Memeriksa `user?.shopId` (Bukan `tenant_permissions`)**: Method `validateAccess()` (`dispute-media.controller.ts:38`) menentukan `isSeller = subOrder.shopId === user?.shopId`. Staf toko yang memiliki `tenant_permissions[shopId]` tetapi tidak memiliki properti top-level `shopId` pada payload JWT akan menerima `403 Forbidden` saat mencoba mengunggah foto sanggahan/packing.
> 2. **Tanpa DTO `class-validator` pada Endpoint Video**: Endpoint `video/initiate`, `video/complete`, dan `video/abort` memakai inline TypeScript type pada `@Body()`, bukan kelas DTO ber-decorator. Validasi hanya dilakukan lewat pengecekan manual `if (!body.xxx)` di controller.
> 3. **Batas 10 MB Foto Belum Diteruskan Secara Eksplisit di Controller**: `uploadPhoto()` memanggil `uploadImageFromRequest(req, targetFolder)` tanpa parameter `options.maxFileSizeBytes`, sehingga pada layer Fastify batas global 50 MB yang berlaku; kebijakan 10 MB & kompresi WebP kualitas 80 bergantung pada konfigurasi upstream File Gateway.
> 4. **Potensi Ketidaksesuaian Unwrap pada `video/complete`**: `FileUploaderService.completeVideoUpload()` (`file-uploader.service.ts:397-401`) mengembalikan `{ success: true, message, data: completeResult }`, sedangkan `DisputeMediaController.completeVideoUpload()` (`dispute-media.controller.ts:274-285`) membaca `data.file_id || data.fileId` langsung pada objek pembungkus `completeRes` (bukan `completeRes.data`). Verifikasi respons aktual atau perbaiki menjadi `const data = (completeRes as any).data ?? completeRes;`.
> 5. **Anggaran Rate Limit untuk Video Multipart**: Video 50 MB yang dipecah per 5 MB membutuhkan 12 panggilan `POST` (`1 initiate + 10 part + 1 complete`), mengonsumsi 40% dari batas 30 request/menit tier `transactional_write`.

---

## 1. `POST .../dispute/media/photo`

Mengunggah satu file gambar bukti kendala (pembeli) atau bukti packing/sanggahan (penjual). `uploadImageFromRequest()` menolak file yang `mimetype`-nya tidak diawali `image/`.

### Contoh cURL

```bash
curl -X POST http://localhost:8010/api/v1/orders/suborder/so_01j9sub01/dispute/media/photo \
  -H "Authorization: Bearer <ACCESS_TOKEN>" \
  -F "file=@./bukti-retak.jpg;type=image/jpeg"
```

### Response `201 Created`

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Foto bukti berhasil diunggah ke File Gateway",
  "data": {
    "fileId": "fg_img_01j9abc",
    "url": "https://cdn.larisin.local/orders/disputes/so_01j9sub01/photos/bukti-retak.webp",
    "type": "IMAGE",
    "originalName": "bukti-retak.jpg",
    "mimeType": "image/webp",
    "size": 248120
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T07:40:00.000Z",
    "path": "/api/v1/orders/suborder/so_01j9sub01/dispute/media/photo",
    "requestId": "req-dm-1",
    "durationMs": 142
  }
}
```

---

## 2. `POST .../dispute/media/upload`

Endpoint serbaguna untuk mengunggah foto maupun video pendek hingga 50 MB dalam satu request. Jika file bertipe `video/*` berukuran > 10 MB, `FileUploaderService.uploadFilePayload()` secara otomatis memotong buffer menjadi chunk 5 MB di server dan mengunggahnya lewat multipart upload ke File Gateway.

- **MIME Type yang Diizinkan**: `image/jpeg`, `image/png`, `image/webp`, `video/mp4`, `video/webm`, `video/quicktime`.

### Contoh cURL

```bash
curl -X POST http://localhost:8010/api/v1/orders/suborder/so_01j9sub01/dispute/media/upload \
  -H "Authorization: Bearer <ACCESS_TOKEN>" \
  -F "file=@./unboxing-pendek.mp4;type=video/mp4"
```

### Response `201 Created`

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Video bukti berhasil diunggah",
  "data": {
    "fileId": "fg_vid_01j9def",
    "url": "https://cdn.larisin.local/orders/disputes/so_01j9sub01/media/unboxing-pendek.mp4",
    "type": "VIDEO",
    "originalName": "unboxing-pendek.mp4",
    "mimeType": "video/mp4",
    "size": 14680064
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T07:41:00.000Z",
    "path": "/api/v1/orders/suborder/so_01j9sub01/dispute/media/upload",
    "requestId": "req-dm-2",
    "durationMs": 815
  }
}
```

---

## 3. Alur 4-Langkah Multipart Video Unboxing (`video/*`)

Digunakan oleh frontend ketika ingin menampilkan progress bar upload per chunk 5 MB dan mendukung pembatalan (`abort`) untuk video unboxing hingga 50 MB.

```mermaid
sequenceDiagram
    participant Client as Frontend (Buyer / Seller)
    participant Ctrl as DisputeMediaController
    participant GW as File Gateway (MinIO)

    Client->>Ctrl: POST .../video/initiate (fileName, mimeType, fileSize)
    Ctrl->>GW: initiateMultipartUpload()
    GW-->>Client: uploadId, filePath, parts[], totalParts

    loop Untuk setiap part 1..totalParts (chunk 5 MB)
        Client->>Ctrl: POST .../video/part (multipart: uploadId, filePath, partNumber, file)
        Ctrl->>GW: uploadMultipartPart()
        GW-->>Client: partNumber, etag
    end

    alt Semua part sukses
        Client->>Ctrl: POST .../video/complete (uploadId, filePath, parts[])
        Ctrl->>GW: completeMultipartUpload()
        GW-->>Client: fileId, url, type=VIDEO
    else Dibatalkan atau error jaringan
        Client->>Ctrl: POST .../video/abort (uploadId, filePath)
        Ctrl->>GW: abortMultipartUpload()
        GW-->>Client: Multipart video upload dibatalkan
    end
```

### 3.1 `POST .../dispute/media/video/initiate`

Memulai sesi multipart upload dan menghitung `totalParts = Math.ceil(fileSize / (5 * 1024 * 1024))`.

- **Request Body (`application/json`)**:
  - `fileName` (`string`, wajib)
  - `mimeType` (`string`, wajib — harus diawali `video/`)
  - `fileSize` (`number`, wajib — maksimal `52428800` byte / 50 MB)

```bash
curl -X POST http://localhost:8010/api/v1/orders/suborder/so_01j9sub01/dispute/media/video/initiate \
  -H "Authorization: Bearer <ACCESS_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{
    "fileName": "unboxing-paket.mp4",
    "mimeType": "video/mp4",
    "fileSize": 12582912
  }'
```

- **Response `201 Created`**:

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Multipart video upload diinisiasi",
  "data": {
    "uploadId": "up_01j9xyz",
    "filePath": "orders/disputes/so_01j9sub01/videos/unboxing-paket.mp4",
    "parts": [
      { "partNumber": 1, "uploadUrl": "" },
      { "partNumber": 2, "uploadUrl": "" },
      { "partNumber": 3, "uploadUrl": "" }
    ],
    "totalParts": 3
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T07:42:00.000Z",
    "path": "/api/v1/orders/suborder/so_01j9sub01/dispute/media/video/initiate",
    "requestId": "req-dm-3",
    "durationMs": 22
  }
}
```

### 3.2 `POST .../dispute/media/video/part`

Mengunggah satu pecahan (chunk) binary video. Form-data menerima nama field camelCase maupun snake_case (`uploadId`/`upload_id`, `filePath`/`file_path`, `partNumber`/`part_number`, plus 1 file field).

```bash
curl -X POST http://localhost:8010/api/v1/orders/suborder/so_01j9sub01/dispute/media/video/part \
  -H "Authorization: Bearer <ACCESS_TOKEN>" \
  -F "uploadId=up_01j9xyz" \
  -F "filePath=orders/disputes/so_01j9sub01/videos/unboxing-paket.mp4" \
  -F "partNumber=1" \
  -F "file=@./chunk-1.bin;type=application/octet-stream"
```

- **Response `201 Created`**:

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Part 1 berhasil diunggah",
  "data": {
    "partNumber": 1,
    "etag": "\"9b2cf535f27731c974343645a3985328\""
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T07:42:10.000Z",
    "path": "/api/v1/orders/suborder/so_01j9sub01/dispute/media/video/part",
    "requestId": "req-dm-4",
    "durationMs": 185
  }
}
```

### 3.3 `POST .../dispute/media/video/complete`

Menggabungkan seluruh part di MinIO setelah semua chunk selesai diunggah.

- **Request Body (`application/json`)**: `uploadId`, `filePath`, `originalName`, `size`, `mimeType`, `parts: Array<{ partNumber?: number; part_number?: number; etag: string }>`.

```bash
curl -X POST http://localhost:8010/api/v1/orders/suborder/so_01j9sub01/dispute/media/video/complete \
  -H "Authorization: Bearer <ACCESS_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{
    "uploadId": "up_01j9xyz",
    "filePath": "orders/disputes/so_01j9sub01/videos/unboxing-paket.mp4",
    "originalName": "unboxing-paket.mp4",
    "size": 12582912,
    "mimeType": "video/mp4",
    "parts": [
      { "partNumber": 1, "etag": "\"etag-1\"" },
      { "partNumber": 2, "etag": "\"etag-2\"" },
      { "partNumber": 3, "etag": "\"etag-3\"" }
    ]
  }'
```

### 3.4 `POST .../dispute/media/video/abort`

Membatalkan sesi upload yang gagal atau ditutup pengguna agar part sementara di MinIO segera dibersihkan.

- **Request Body (`application/json`)**: `{ "uploadId": "up_01j9xyz", "filePath": "orders/disputes/so_01j9sub01/videos/unboxing-paket.mp4" }`.
- **Response `201 Created`**: `{ "success": true, "statusCode": 201, "message": "Multipart video upload dibatalkan", "data": null, "error": null, "meta": { ... } }`.

## Error yang Mungkin Terjadi

| HTTP Status | `error.code` | Penyebab |
| --- | --- | --- |
| `400` | `"Bad Request"` | Bukan `multipart/form-data`, file kosong, tipe file bukan gambar/video yang diizinkan, ukuran video > 50 MB, atau field wajib multipart kurang |
| `401` | `"Unauthorized"` | Token JWT tidak valid / tidak dikirim |
| `403` | `"Forbidden"` | User bukan pembeli, bukan penjual (`user?.shopId`), dan bukan admin |
| `404` | `"Not Found"` | `SubOrder tidak ditemukan` |
| `429` | `"RATE_LIMIT_EXCEEDED"` | Melebihi 30 request/menit (`transactional_write`) |
