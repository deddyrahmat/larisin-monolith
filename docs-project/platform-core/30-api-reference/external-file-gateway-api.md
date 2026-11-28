---
title: Referensi API External File Gateway (MinIO Object Storage)
module: platform-core
doc_type: reference
status: stable
owner: "@platform-eng"
last_reviewed: 2026-11-28
source_of_truth:
  - src/core/infrastructure/file-gateway/file-gateway.adapter.ts
  - src/core/infrastructure/file-gateway/file-gateway.module.ts
  - src/core/ports/file-storage.port.ts
  - src/core/infrastructure/file-gateway/file-uploader.service.ts
  - .env.example
  - docs/api-reference-file-gateway.md
---

# Referensi API External File Gateway (MinIO Object Storage)

Dokumen ini adalah referensi terverifikasi kode untuk layanan eksternal **File Gateway MinIO** yang dikonsumsi **Larisin Monolith** melalui `FileGatewayAdapter` (`src/core/infrastructure/file-gateway/file-gateway.adapter.ts`). Layanan ini bertindak sebagai *centralized storage manager* antara backend aplikasi dan MinIO S3 Object Storage.

---

## 1. Informasi Dasar, Base URL & 7 Token Per Modul

### Base URL Terverifikasi

Sesuai `.env.example:156` (mengoreksi dokumen legacy `docs/api-reference-file-gateway.md` yang menuliskan port `:8000`):

```text
FILE_GATEWAY_BASE_URL=http://127.0.0.1:8001/api/v1
```

### Autentikasi & 7 Variabel Env Token Per Modul

Setiap modul di Monolith mendaftarkan `FileGatewayModule.register('<TOKEN_ENV_KEY>')` sehingga berkas masing-masing domain terisolasi ke bucket MinIO berbeda menggunakan header `Authorization: Bearer {API_TOKEN}`:

| # | Variabel Env (`.env.example:157-163`) | Modul Pengguna |
|---:|---|---|
| 1 | `BLOG_FILE_GATEWAY_TOKEN` | `BlogModule` (thumbnail & media artikel MDX) |
| 2 | `CHAT_FILE_GATEWAY_TOKEN` | `ChatModule` (gambar, dokumen, audio, video chat) |
| 3 | `PRODUCT_FILE_GATEWAY_TOKEN` | `ProductCatalogModule` (galeri produk, kategori, banner) |
| 4 | `REVIEW_FILE_GATEWAY_TOKEN` | `ReviewModule` (foto & video ulasan produk) |
| 5 | `USER_FILE_GATEWAY_TOKEN` | `UserModule` & `MediaModule` (`profile-avatar`) |
| 6 | `VENDOR_FILE_GATEWAY_TOKEN` | `VendorModule` & `MediaModule` (`vendor-onboarding-*`, media toko) |
| 7 | `ORDER_FILE_GATEWAY_TOKEN` | `OrderModule` (bukti sengketa/dispute & lampiran pesanan) |

### Standar Respons Layanan File Gateway

```json
{
  "success": true,
  "message": "Deskripsi sukses (opsional)",
  "data": {}
}
```

```json
{
  "success": false,
  "message": "Pesan error spesifik",
  "errors": {}
}
```

---

## 2. Ringkasan 10 Endpoint File Gateway & Status Dukungan `FileGatewayAdapter`

| # | Method & Endpoint | Fungsi | Method di `FileGatewayAdapter` | Client & Timeout |
|---:|---|---|---|---|
| 1 | `POST /files/upload` | Upload tunggal (<= 10 MB, auto-optimasi gambar ke WebP max 1920×1080 q=80, dukung audio) | `uploadFile()` | Axios (`60_000 ms`) |
| 2 | `GET /files/:file_id` | Ambil metadata file berdasarkan UUID | `getFileMetadata()` | `fetch` (**tanpa timeout***) |
| 3 | `POST /files/:file_id/replace` | Ganti isi file tanpa mengubah `file_id` & `public_url` | *Belum diimplementasikan* | — |
| 4 | `DELETE /files/:file_id` | Hapus permanen 1 file dari MinIO & DB | `deleteFile()` | `fetch` (**tanpa timeout***) |
| 5 | `POST /files/batch-delete` | Hapus banyak file sekaligus (`file_ids[]`) | `deleteFiles()` | `fetch` (**tanpa timeout***) |
| 6 | `GET /buckets/:bucket_name/files` | Daftar file per bucket (paginasi, search, sort, filter MIME) | *Belum diimplementasikan* | — |
| 7 | `POST /files/video/multipart/initiate` | Inisiasi upload video chunked (<= 50 MB, part 5 MB) | `initiateMultipartUpload()` | `fetch` (`AbortSignal.timeout(60_000)`) |
| 8 | `POST /files/video/multipart/part` | Upload 1 chunk video (proxy server-side → kembalikan `etag`) | `uploadMultipartPart()` | Axios (`120_000 ms`) |
| 9 | `POST /files/video/multipart/complete` | Gabungkan seluruh part video menjadi objek utuh di MinIO | `completeMultipartUpload()` | `fetch` (`AbortSignal.timeout(120_000)`) |
| 10 | `POST /files/video/multipart/abort` | Batalkan sesi multipart & hapus part sementara di MinIO | `abortMultipartUpload()` | `fetch` (**tanpa timeout***) |

---

## 3. Spesifikasi Detail 10 Endpoint

### 3.1 `POST /files/upload` — Upload File Tunggal

- **Content-Type**: `multipart/form-data`
- **Body**: `file` (File, wajib, maks 10 MB), `target_folder` (String, opsional, mis. `products/images/`).
- **Fitur**: Optimasi gambar otomatis (kompresi kualitas 80, resize maks `1920×1080`, konversi WebP) serta dukungan audio (`mp3`, `wav`, `ogg`, `aac`, `m4a`, `webm`, `mp4`).

```bash
curl -X POST http://127.0.0.1:8001/api/v1/files/upload \
  -H "Authorization: Bearer <MODULE_TOKEN>" \
  -F "file=@./dokumen.pdf" \
  -F "target_folder=documents/"
```

Respons `201 Created`:

```json
{
  "success": true,
  "message": "File successfully uploaded",
  "data": {
    "file_id": "019e19b8-0b5e-7a3b-a8c2-19f8e5c4d2a9",
    "app_id": "app-uuid",
    "bucket_name": "my-app-bucket",
    "original_name": "dokumen.pdf",
    "public_url": "http://127.0.0.1:9000/my-app-bucket/documents/my-app/2026/05/13/019e19b8-0b5e.pdf",
    "mime_type": "application/pdf",
    "size": 250000,
    "is_optimized": false
  }
}
```

### 3.2 `GET /files/:file_id` — Ambil Metadata File

```bash
curl -X GET http://127.0.0.1:8001/api/v1/files/019e19b8-0b5e-7a3b-a8c2-19f8e5c4d2a9 \
  -H "Authorization: Bearer <MODULE_TOKEN>"
```

Respons `200 OK`: mengembalikan `file_id`, `app_id`, `original_name`, `public_url`, `mime_type`, `size`, `is_optimized`, dan `created_at`.

### 3.3 `POST /files/:file_id/replace` — Ganti Konten File (ID & URL Tetap)

- **Content-Type**: `multipart/form-data` (`file` wajib, maks 10 MB).
- Mempertahankan `file_id` dan `public_url` lama sehingga tautan yang sudah terdistribusi tetap valid.

```bash
curl -X POST http://127.0.0.1:8001/api/v1/files/019e19b8-0b5e-7a3b-a8c2-19f8e5c4d2a9/replace \
  -H "Authorization: Bearer <MODULE_TOKEN>" \
  -F "file=@./dokumen-revisi.pdf"
```

### 3.4 `DELETE /files/:file_id` — Hapus File Tunggal

```bash
curl -X DELETE http://127.0.0.1:8001/api/v1/files/019e19b8-0b5e-7a3b-a8c2-19f8e5c4d2a9 \
  -H "Authorization: Bearer <MODULE_TOKEN>"
```

Respons `200 OK`: `{ "success": true, "message": "File successfully deleted" }`.

### 3.5 `POST /files/batch-delete` — Hapus Banyak File Sekaligus

- **Body JSON**: `{ "file_ids": ["uuid-1", "uuid-2", "uuid-3"] }`.
- Respons `200 OK`: `{ "success": true, "message": "Deleted 3 files successfully", "deleted_count": 3, "failed_count": 0 }`.

### 3.6 `GET /buckets/:bucket_name/files` — Daftar File dalam Bucket

- **Query Params**: `page` (default `1`), `per_page` (default `15`, maks `100`), `search` (`original_name`), `sort_by` (`size`, `created_at`, `mime_type`, `original_name`), `sort_dir` (`asc`/`desc`), `type` (`image`, `video`, `audio`, `application`).

```bash
curl -X GET "http://127.0.0.1:8001/api/v1/buckets/my-app-bucket/files?page=1&per_page=10&search=logo" \
  -H "Authorization: Bearer <MODULE_TOKEN>"
```

### 3.7 `POST /files/video/multipart/initiate` — Inisiasi Multipart Video

- **Body JSON**: `file_name` (String, wajib), `file_size` (Integer byte, wajib, maks `52.428.800` = 50 MB), `mime_type` (`video/mp4`, `video/webm`, `video/quicktime`, `video/x-msvideo`, `video/x-matroska`), `target_folder` (opsional).
- **Respons `200 OK`**: mengembalikan `upload_id`, `file_path`, `bucket_name`, dan array `parts[]` (`part_number`, `upload_url`).

### 3.8 `POST /files/video/multipart/part` — Upload Chunk Video (Proxy)

- **Content-Type**: `multipart/form-data` — field `upload_id`, `file_path`, `part_number` (mulai `1`), dan `file` (chunk biner, minimal 5 MB kecuali part terakhir).
- **Respons `200 OK`**: `{ "success": true, "message": "Part 1 uploaded successfully", "data": { "part_number": 1, "etag": "\"b10a8db164e0754105b7a99be72e3fe5\"" } }`.

### 3.9 `POST /files/video/multipart/complete` — Gabungkan Multipart Video

- **Body JSON**: `upload_id`, `file_path`, `original_name`, `size`, `mime_type`, `parts: [{ part_number, etag }]`.
- **Respons `201 Created`**: mengembalikan `file_id`, `original_name`, `public_url`, `processing_status: "pending"`, dan `size`.

### 3.10 `POST /files/video/multipart/abort` — Batalkan Multipart Video

- **Body JSON**: `{ "upload_id": "...", "file_path": "..." }`.
- **Respons `200 OK`**: `{ "success": true, "message": "Multipart upload aborted and temporary parts cleared" }`.

---

## 4. Matriks Status Error File Gateway

| HTTP Status | Kondisi | Penanganan |
|---:|---|---|
| `400` | Input salah, file kosong, atau melebihi batas 10 MB (upload tunggal) | Periksa field `errors`; gunakan jalur multipart untuk video > 10 MB |
| `401` | Token kosong, invalid, atau aplikasi non-aktif di Dashboard File Gateway | Periksa `*_FILE_GATEWAY_TOKEN` di `.env` |
| `403` | Akses lintas-bucket atau IP server belum di-whitelist | Daftarkan IP server monolith pada Admin Dashboard File Gateway |
| `404` | `file_id` atau `bucket_name` tidak ditemukan | Validasi ID sebelum menghapus/mengambil metadata |
| `413` | Payload melebihi batas web server (Nginx/PHP) File Gateway | Pastikan chunk <= 5 MB dan upload tunggal <= 10 MB |
| `500` | Infrastruktur File Gateway / MinIO bermasalah | `FileGatewayAdapter` memetakan ke `500 InternalServerErrorException` |

---

## 5. Best Practice Konsumsi & Catatan Implementasi

1. **Simpan `public_url` di Database Modul**: Backend Monolith tidak menyediakan endpoint proxy download berbasis `file_id`. Simpan `public_url` (dan opsional `file_id` untuk kebutuhan delete/cleanup).
2. **Akses Media Langsung via Native HTML**: Render gambar dengan `<img src={public_url}>` dan tautan unduhan dokumen dengan `<a href={public_url} target="_blank" rel="noopener noreferrer">`. Hindari `fetch`/`axios` langsung ke URL MinIO dari browser karena kebijakan CORS.

> [!WARNING] Implementation Note — Audit `FileGatewayAdapter` (`file-gateway.adapter.ts`)
> 1. **Campuran Axios & Native `fetch` + 4 Method Tanpa Timeout**: `uploadFile` (Axios `60s`), `uploadMultipartPart` (Axios `120s`), `initiateMultipartUpload` (`fetch` + `AbortSignal.timeout(60_000)`), dan `completeMultipartUpload` (`fetch` + `AbortSignal.timeout(120_000)`) sudah memiliki batas waktu. Namun **4 panggilan `fetch` lainnya — `getFileMetadata` (`L68`), `deleteFile` (`L86`), `deleteFiles` (`L115`), dan `abortMultipartUpload` (`L260`) — TIDAK memiliki `AbortSignal.timeout()`** sehingga berisiko menggantung jika File Gateway mengalami network stall!
> 2. **2 Endpoint Belum Di-wrap di `IFileStoragePort`**: `POST /files/:id/replace` dan `GET /buckets/:bucket/files` didukung oleh layanan eksternal File Gateway, tetapi belum memiliki method di `src/core/ports/file-storage.port.ts` maupun `FileGatewayAdapter`.
> 3. **Koreksi Base URL Legacy**: Dokumen lama `docs/api-reference-file-gateway.md` menuliskan `http://127.0.0.1:8000/api/v1` (bentrok dengan fallback port Monolith `8000`). Nilai kanonis sesuai `.env.example:156` adalah `http://127.0.0.1:8001/api/v1`.

---

## Referensi Silang

- [Stateless Media Upload API](./stateless-media-upload-api.md)
- [Alur Pipeline Media Upload & File Gateway](../20-business-flows/media-upload-and-file-gateway-pipeline.md)
- [ADR-0002: Three-Layer Rate Limiting & External File Gateway](../90-decisions/ADR-0002-three-layer-rate-limiting-and-external-file-gateway.md)
