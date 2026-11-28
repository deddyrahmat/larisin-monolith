---
title: API Unggah Media Blog
module: blog-module
doc_type: reference
status: stable
owner: "@team-blog"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/blog/controller/blog-media.controller.ts
  - src/modules/blog/blog.module.ts
  - src/core/infrastructure/file-gateway/file-gateway.module.ts
  - src/core/infrastructure/file-gateway/file-uploader.service.ts
  - src/core/infrastructure/file-gateway/file-gateway.adapter.ts
  - src/core/infrastructure/file-gateway/media-upload-rate-limiter.service.ts
  - src/core/infrastructure/file-gateway/media-upload.policy.ts
  - src/core/ports/file-storage.port.ts
  - src/main.ts
  - .env.example
---

# API Unggah Media Blog (`/api/v1/blogs/:blogId/media/*` & `/api/v1/admin/blog/upload`)

Dokumen ini mendokumentasikan seluruh **3 endpoint unggah gambar** yang dikelola oleh **`BlogMediaController`** (`src/modules/blog/controller/blog-media.controller.ts`) untuk mengunggah gambar sampul (*cover thumbnail*) dan gambar *inline* editor WYSIWYG (TipTap) melalui layanan eksternal **File Gateway**.

Lihat juga: [Alur Unggah Media & CDN](../20-business-flows/blog-media-upload-and-cdn.md), [Kontrol Keamanan](../40-security/security-controls.md), dan [Panduan Melindungi Endpoint Blog](../50-guides/protecting-a-blog-endpoint.md).

> [!WARNING] Implementation Note
> **TEMUAN KEAMANAN KRITIS (P0) — WAJIB DIPERBAIKI SEBELUM PRODUKSI**:
>
> Berdasarkan verifikasi langsung pada `src/modules/blog/controller/blog-media.controller.ts` dan `src/core/infrastructure/file-gateway/file-uploader.service.ts`, ketiga endpoint unggah media blog memiliki **lima celah/risiko aktual** berikut:
>
> 1. **Seluruh 3 Route Tanpa Guard Autentikasi maupun RBAC (P0)**: Tidak satu pun handler di `BlogMediaController` — termasuk `POST /api/v1/admin/blog/upload` — memasang `@UseGuards(JwtAuthGuard, PermissionsGuard)` atau `@RequirePermissions(...)`. Klien anonim dari internet publik dapat mengunggah file langsung ke File Gateway/storage Larisin menggunakan `BLOG_FILE_GATEWAY_TOKEN` milik server.
> 2. **Stored XSS (`image/svg+xml`) & MIME Spoofing Hingga 50 MB (P0)**: Ketiga handler memanggil method *legacy* `FileUploaderService.uploadImageFromRequest(req, folder)` **tanpa** argumen `options` (`allowedMimeTypes`, `maxFileSizeBytes`) dan **tidak** memakai pipeline terverifikasi `uploadWithPolicy()` (`verifyFileMagicBytes()` + `parseImageDimensions()`). Karena `uploadImageFromRequest()` hanya mengecek `data.mimetype.startsWith('image/')` dari header klien:
>    - File `image/svg+xml` yang berisi `<script>` lolos validasi (berisiko **Stored XSS** jika disajikan *inline*).
>    - Payload biner atau HTML apa pun dengan header `Content-Type: image/png` palsu lolos hingga batas global `@fastify/multipart` sebesar **50 MB**.
> 3. **Risiko Path Traversal via Parameter `:blogId` (P1)**: Handler `uploadCover` dan `uploadInlineImage` melakukan interpolasi mentah `` `blogs/${blogId || 'temp'}/cover` `` tanpa sanitasi karakter `..`, `/`, atau karakter kontrol pada `:blogId`.
> 4. **`MediaUploadRateLimiter` Tidak Digunakan (P1)**: Meskipun `FileGatewayModule` mengekspor `MediaUploadRateLimiter` (`15 req / 60 detik` per user), `BlogMediaController` tidak menginjeksinya. Ketiga endpoint hanya terkena global `ApiRateLimitGuard` tier `mutation` (`90 req / 60 detik` per IP) — secara teoretis memungkinkan *storage flood* hingga `90 × 50 MB = 4,5 GB/menit` per IP.
> 5. **Field `target_folder` Diabaikan oleh Upstream File Gateway**: `FileGatewayAdapter.uploadFile()` melampirkan `target_folder` (`blogs/:blogId/cover`, `blogs/:blogId/inline`, `blogs/uploads`) ke `FormData`, namun layanan upstream File Gateway saat ini mengabaikan field tersebut sehingga penempatan direktori fisik di storage tidak dijamin mengikuti `target_folder`.

---

## Arsitektur & Konfigurasi Upstream File Gateway

`BlogModule` (`src/modules/blog/blog.module.ts`) mendaftarkan adapter penyimpanan melalui `FileGatewayModule.register('BLOG_FILE_GATEWAY_TOKEN')`:

| Parameter Konfigurasi | Nilai Default (`.env.example`) | Keterangan |
|---|---|---|
| `FILE_GATEWAY_BASE_URL` | `http://127.0.0.1:8001/api/v1` | URL dasar layanan eksternal File Gateway (wajib disetel; aplikasi gagal *boot* jika kosong) |
| `BLOG_FILE_GATEWAY_TOKEN` | `"replace-me"` | Bearer token khusus modul blog. Jika kosong, `FileGatewayModule` fallback ke `CHAT_FILE_GATEWAY_TOKEN`, lalu `PRODUCT_FILE_GATEWAY_TOKEN` |
| **Upstream Endpoint** | `POST ${FILE_GATEWAY_BASE_URL}/files/upload` | Menerima `multipart/form-data` dengan field `file` dan `target_folder` |
| **HTTP Timeout** | `60.000 ms` (`60 detik`) | Dikonfigurasi di `FileGatewayAdapter.uploadFile()` (`src/core/infrastructure/file-gateway/file-gateway.adapter.ts` baris 45) |
| **Global Multipart Cap** | `50 MB` (`52.428.800 bytes`) | Dikonfigurasi pada `@fastify/multipart` di `src/main.ts` baris 28 |

---

## Kontrak Request Multipart & Bentuk Response (`FileGatewayUploadResult`)

### Persyaratan Request

- Header `Content-Type` wajib `multipart/form-data` (dicek oleh `req.isMultipart()`).
- Mengirim **1 file** dalam form-data (Fastify `await req.file()` membaca bagian file pertama apa pun nama field-nya; konvensi frontend menggunakan field `file`).
- Header `mimetype` pada bagian file harus diawali `image/` (mis. `image/jpeg`, `image/png`, `image/webp`).

### Schema `data` (`FileGatewayUploadResult` — snake_case)

`FileUploaderService.uploadImageFromRequest()` mengembalikan `{ data: uploadResult }` (`src/core/infrastructure/file-gateway/file-uploader.service.ts` baris 209), yang kemudian dinormalkan oleh `ResponseInterceptor` sehingga properti `data` di JSON response langsung berisi objek **`FileGatewayUploadResult`** (tanpa pembungkusan ganda `data.data`):

| Field (`data.*`) | Tipe | Keterangan |
|---|---|---|
| `file_id` | `string` | ID unik file dari File Gateway |
| `public_url` | `string` | URL publik/CDN untuk disimpan pada `Article.thumbnailUrl` atau disisipkan di `<img src="...">` |
| `original_name` | `string` | Nama file asli saat diunggah |
| `mime_type` | `string` | Tipe MIME hasil pencatatan File Gateway |
| `size` | `number` | Ukuran file dalam bytes |
| `is_optimized` | `boolean` | Menandakan apakah File Gateway telah mengoptimasi/mengompresi gambar |

> [!NOTE]
> Perhatikan perbedaan konvensi penamaan: properti di dalam `data` dari ketiga endpoint `BlogMediaController` menggunakan **`snake_case`** (`file_id`, `public_url`, `original_name`, `mime_type`, `size`, `is_optimized`) mengikuti interface `FileGatewayUploadResult` (`src/core/ports/file-storage.port.ts` baris 10–17), berbeda dengan endpoint yang memakai `uploadWithPolicy()` di modul lain (`fileId`, `url`, `public_url`, `originalName`, `mimeType`).

---

## 1. `POST /api/v1/blogs/:blogId/media/cover`

Mengunggah gambar sampul (*cover thumbnail*) untuk sebuah artikel blog.

- **Autentikasi**: **Tidak ada guard (P0 — seharusnya `JwtAuthGuard` + `PermissionsGuard`)**
- **Guards**: Global `ApiRateLimitGuard` saja
- **Rate Limit Tier**: `mutation` (`90 req / 60 detik` per IP)
- **Target Folder Dikirim**: `blogs/${blogId || 'temp'}/cover` *(diabaikan oleh upstream File Gateway saat ini)*
- **Idempotency & Side Effects**: Non-idempoten; setiap unggahan membuat objek file baru di File Gateway tanpa mencatat relasi ke database `larisin_blogs`.

### Path Parameters

| Parameter | Tipe | Wajib | Keterangan |
|---|---|:---:|---|
| `blogId` | `string` | Ya | ID artikel (atau `"temp"` untuk draf yang belum tersimpan). **Belum disanitasi dari path traversal.** |

### Contoh Permintaan (`cURL`)

```bash
curl -X POST "http://localhost:8010/api/v1/blogs/art_001/media/cover" \
  -F "file=@./cover-ultraphone.webp;type=image/webp"
```

### Response Sukses (`201 Created`)

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Success",
  "data": {
    "file_id": "fg_blog_01j9abc123",
    "public_url": "http://127.0.0.1:8001/uploads/fg_blog_01j9abc123.webp",
    "original_name": "cover-ultraphone.webp",
    "mime_type": "image/webp",
    "size": 184320,
    "is_optimized": true
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T11:05:00.000Z",
    "path": "/api/v1/blogs/art_001/media/cover",
    "requestId": "req-media-cover-01",
    "durationMs": 245
  }
}
```

---

## 2. `POST /api/v1/blogs/:blogId/media/inline`

Mengunggah gambar *inline* yang disisipkan ke dalam badan konten artikel (editor WYSIWYG TipTap).

- **Autentikasi**: **Tidak ada guard (P0 — seharusnya `JwtAuthGuard` + `PermissionsGuard`)**
- **Guards**: Global `ApiRateLimitGuard` saja
- **Rate Limit Tier**: `mutation` (`90 req / 60 detik` per IP)
- **Target Folder Dikirim**: `blogs/${blogId || 'temp'}/inline` *(diabaikan oleh upstream File Gateway saat ini)*
- **Idempotency & Side Effects**: Non-idempoten; membuat file baru di File Gateway tanpa pencatatan DB di `larisin_blogs`.

### Path Parameters

| Parameter | Tipe | Wajib | Keterangan |
|---|---|:---:|---|
| `blogId` | `string` | Ya | ID artikel (atau `"temp"` untuk draf baru). **Belum disanitasi dari path traversal.** |

### Contoh Permintaan (`cURL`)

```bash
curl -X POST "http://localhost:8010/api/v1/blogs/art_001/media/inline" \
  -F "file=@./benchmark-chart.png;type=image/png"
```

### Response Sukses (`201 Created`)

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Success",
  "data": {
    "file_id": "fg_blog_01j9def456",
    "public_url": "http://127.0.0.1:8001/uploads/fg_blog_01j9def456.webp",
    "original_name": "benchmark-chart.png",
    "mime_type": "image/webp",
    "size": 92410,
    "is_optimized": true
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T11:06:00.000Z",
    "path": "/api/v1/blogs/art_001/media/inline",
    "requestId": "req-media-inline-01",
    "durationMs": 198
  }
}
```

---

## 3. `POST /api/v1/admin/blog/upload`

Endpoint unggah gambar generik untuk CMS admin (sering digunakan saat artikel belum memiliki `blogId`).

- **Autentikasi**: **Tidak ada guard (P0 — meskipun path diawali `/admin/blog/`, route ini 100% terbuka untuk publik!)**
- **Guards**: Global `ApiRateLimitGuard` saja
- **Rate Limit Tier**: `mutation` (`90 req / 60 detik` per IP)
- **Target Folder Dikirim**: `blogs/uploads` *(diabaikan oleh upstream File Gateway saat ini)*
- **Idempotency & Side Effects**: Non-idempoten; membuat file baru di File Gateway.

### Contoh Permintaan (`cURL`)

```bash
curl -X POST "http://localhost:8010/api/v1/admin/blog/upload" \
  -F "file=@./banner-artikel.jpg;type=image/jpeg"
```

### Response Sukses (`201 Created`)

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Success",
  "data": {
    "file_id": "fg_blog_01j9ghi789",
    "public_url": "http://127.0.0.1:8001/uploads/fg_blog_01j9ghi789.webp",
    "original_name": "banner-artikel.jpg",
    "mime_type": "image/webp",
    "size": 141200,
    "is_optimized": true
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T11:07:00.000Z",
    "path": "/api/v1/admin/blog/upload",
    "requestId": "req-media-gen-01",
    "durationMs": 210
  }
}
```

---

## Response Kesalahan (Berlaku untuk Ketiga Endpoint Media)

| HTTP Status | `error.code` Aktual | Sumber Exception | Pesan / Skenario Pemicu |
|---|---|---|---|
| `400 Bad Request` | `"Bad Request"` | `FileUploaderService` (`BadRequestException`) | `"Request harus berupa multipart/form-data"` |
| `400 Bad Request` | `"Bad Request"` | `FileUploaderService` (`BadRequestException`) | `"File tidak ditemukan dalam form-data"` |
| `400 Bad Request` | `"Bad Request"` | `FileUploaderService` (`BadRequestException`) | `"Hanya file gambar yang diperbolehkan"` (`mimetype` tidak diawali `image/`) |
| `400 Bad Request` | `"Bad Request"` | `FileGatewayAdapter` (`BadRequestException`) | File Gateway merespons `success: false` (mis. format ditolak upstream) |
| `413 Payload Too Large` | `"Payload Too Large"` / `INTERNAL_SERVER_ERROR` | `@fastify/multipart` | Ukuran file melampaui batas global `50 MB` (`FST_REQ_FILE_TOO_LARGE`) |
| `429 Too Many Requests` | `RATE_LIMIT_EXCEEDED` | `ApiRateLimitGuard` | Melebihi 90 req/60 detik per IP |
| `500 Internal Server Error` | `"Internal Server Error"` | `FileGatewayAdapter` (`InternalServerErrorException`) | `"Gagal mengunggah file ke File Gateway"` (upstream `:8001` mati, timeout > 60 detik, atau token ditolak dengan 5xx/network error) |

Contoh *error envelope* ketika klien mengirim file PDF (`application/pdf`):

```json
{
  "success": false,
  "statusCode": 400,
  "message": "Hanya file gambar yang diperbolehkan",
  "data": null,
  "error": {
    "code": "Bad Request",
    "details": null
  },
  "meta": {
    "timestamp": "2026-11-24T11:08:00.000Z",
    "path": "/api/v1/admin/blog/upload",
    "requestId": "req-media-err-400"
  }
}
```

---

## Navigasi Terkait

- [Kembali ke Indeks Referensi API](./README.md)
- [API Admin Artikel & Kategori](./admin-articles-and-categories.md)
- [Katalog Kode Error & Internal Events](./error-codes-and-events.md)
- [Alur Unggah Media & CDN](../20-business-flows/blog-media-upload-and-cdn.md)
- [Panduan Melindungi Endpoint Blog](../50-guides/protecting-a-blog-endpoint.md)
