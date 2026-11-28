---
title: Stateless Media Upload API (POST /api/v1/media/upload/:context)
module: platform-core
doc_type: reference
status: stable
owner: "@platform-eng"
last_reviewed: 2026-11-28
source_of_truth:
  - src/modules/media/media.controller.ts
  - src/modules/media/media.module.ts
  - src/core/infrastructure/file-gateway/media-upload.policy.ts
  - src/core/infrastructure/file-gateway/file-uploader.service.ts
  - src/core/infrastructure/file-gateway/media-upload-rate-limiter.service.ts
  - src/core/auth/portal-policy.ts
---

# Stateless Media Upload API (`POST /api/v1/media/upload/:context`)

Endpoint ini merupakan gerbang unggah media terpusat (*stateless*) yang menggantikan pola lama pengiriman file biner langsung di dalam endpoint bisnis. Klien mengunggah berkas terlebih dahulu untuk memperoleh `public_url`, lalu mengirimkan `public_url` tersebut dalam payload JSON ke endpoint modul terkait (profil user, onboarding toko, dsb.).

---

## 1. Spesifikasi Endpoint

- **Method & Path**: `POST /api/v1/media/upload/:context`
- **Autentikasi**: Wajib **Bearer JWT** (`@UseGuards(JwtAuthGuard)` pada `MediaController`)
- **Content-Type**: `multipart/form-data` (tepat `1` berkas per permintaan; `limits.files: 1`)
- **Rate Limit Khusus**: `MediaUploadRateLimiter` — **`15` request / `60` detik per `userId`** (Redis `ratelimit:media-upload:<userId>` dengan fallback FIFO in-memory 10.000 key), ditambah Global `ApiRateLimitGuard` tier `mutation` (`90` req / `60` detik per IP).
- **Portal Segregation**: Konteks dengan `blockPlatformStaff: true` menolak akun Admin/Staf Platform (`isPlatformAdminOrStaff()`) dengan `403 SELLER_CENTER_NOT_ELIGIBLE`.

---

## 2. Matriks 5 Konteks `MEDIA_UPLOAD_POLICIES`

Definisi resmi pada `src/core/infrastructure/file-gateway/media-upload.policy.ts:27-74`:

| `:context` | MIME Diizinkan (Magic-Byte Verified) | Maks Ukuran | Maks Dimensi | PII Audit Log | Blokir Staf Platform | Env Token Target | Folder Tujuan di MinIO |
|---|---|---:|---:|:---:|:---:|---|---|
| `profile-avatar` | `image/jpeg`, `image/png`, `image/webp` | **5 MB** | `4096×4096 px` | Tidak | Tidak | `USER_FILE_GATEWAY_TOKEN` | `users/{userId}/avatar` |
| `vendor-onboarding-ktp` | `image/jpeg`, `image/png`, `image/webp`, `application/pdf` | **5 MB** | `4096×4096 px` | **Ya** | **Ya** | `VENDOR_FILE_GATEWAY_TOKEN` | `vendors/pending/{userId}/ktp` |
| `vendor-onboarding-npwp` | `image/jpeg`, `image/png`, `image/webp`, `application/pdf` | **5 MB** | `4096×4096 px` | **Ya** | **Ya** | `VENDOR_FILE_GATEWAY_TOKEN` | `vendors/pending/{userId}/npwp` |
| `vendor-onboarding-logo` | `image/jpeg`, `image/png`, `image/webp` | **2 MB** | `4096×4096 px` | Tidak | **Ya** | `VENDOR_FILE_GATEWAY_TOKEN` | `vendors/pending/{userId}/logo` |
| `vendor-onboarding-banner` | `image/jpeg`, `image/png`, `image/webp` | **5 MB** | `4096×4096 px` | Tidak | **Ya** | `VENDOR_FILE_GATEWAY_TOKEN` | `vendors/pending/{userId}/banner` |

---

## 3. Referensi 5 Kebijakan `VENDOR_SHOP_MEDIA_POLICIES` (Internal `VendorModule`)

Selain 5 konteks stateless di atas, `media-upload.policy.ts:76-118` juga mengekspor `VENDOR_SHOP_MEDIA_POLICIES` yang dipakai langsung oleh endpoint media toko di [`vendor-module`](../../vendor-module/README.md) setelah toko terbentuk (`shopId` tersedia):

| Key Policy | `context` Internal | MIME Diizinkan | Maks Ukuran | Maks Dimensi | PII | Env Token |
|---|---|---|---:|---:|:---:|---|
| `ktp` | `vendor-shop-ktp` | JPEG, PNG, WEBP, PDF | **5 MB** | `4096×4096 px` | Ya | `VENDOR_FILE_GATEWAY_TOKEN` |
| `npwp` | `vendor-shop-npwp` | JPEG, PNG, WEBP, PDF | **5 MB** | `4096×4096 px` | Ya | `VENDOR_FILE_GATEWAY_TOKEN` |
| `document` | `vendor-shop-document` | JPEG, PNG, WEBP, PDF | **5 MB** | `4096×4096 px` | Ya | `VENDOR_FILE_GATEWAY_TOKEN` |
| `logo` | `vendor-shop-logo` | JPEG, PNG, WEBP | **2 MB** | `4096×4096 px` | Tidak | `VENDOR_FILE_GATEWAY_TOKEN` |
| `banner` | `vendor-shop-banner` | JPEG, PNG, WEBP | **5 MB** | `4096×4096 px` | Tidak | `VENDOR_FILE_GATEWAY_TOKEN` |

---

## 4. Contoh Request & Respons

### 4.1 Contoh Request (`cURL`)

```bash
curl -X POST http://localhost:8010/api/v1/media/upload/vendor-onboarding-logo \
  -H "Authorization: Bearer <ACCESS_TOKEN>" \
  -F "file=@./logo-toko.png;type=image/png"
```

### 4.2 Contoh Respons Sukses (`201 Created`)

`MediaController` mengembalikan `{ success: true, message: 'File berhasil diunggah', data: result }`, yang dibungkus oleh `ResponseInterceptor` menjadi:

```json
{
  "success": true,
  "statusCode": 201,
  "message": "File berhasil diunggah",
  "data": {
    "fileId": "019e19b8-0b5e-7a3b-a8c2-19f8e5c4d2a9",
    "url": "http://127.0.0.1:9000/larisin-vendor/vendors/pending/usr_buyer_001/logo/2026/11/28/logo-toko.webp",
    "public_url": "http://127.0.0.1:9000/larisin-vendor/vendors/pending/usr_buyer_001/logo/2026/11/28/logo-toko.webp",
    "originalName": "logo-toko.png",
    "mimeType": "image/webp",
    "size": 48210,
    "isOptimized": true
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-28T09:15:00.000Z",
    "path": "/api/v1/media/upload/vendor-onboarding-logo",
    "requestId": "req-91",
    "durationMs": 143
  }
}
```

> [!TIP] Gunakan `data.url` atau `data.public_url`
> Keduanya bernilai identik (`uploadResult.public_url`). Field `public_url` dipertahankan untuk *backward compatibility* klien lama, sedangkan `url` adalah konvensi camelCase baru.

---

## 5. Katalog Respons Error

| HTTP Status | `error.code` | Penyebab | Contoh `error.details` |
|---:|---|---|---|
| `400` | `BAD_REQUEST` | `:context` tidak valid, bukan `multipart/form-data`, file tidak ada, atau file kosong (`0` byte) | `{ "context": "unknown-ctx" }` |
| `400` | `MEDIA_TYPE_NOT_ALLOWED` | MIME header tidak diizinkan, *magic bytes* biner rusak/palsu, atau *polyglot* image-vs-PDF terdeteksi | `{ "declaredMime": "image/jpeg", "detectedMime": "application/pdf" }` |
| `401` | `UNAUTHORIZED` | Token JWT tidak ada atau kedaluwarsa | `null` |
| `403` | `SELLER_CENTER_NOT_ELIGIBLE` | Admin/Staf Platform mencoba mengunggah pada konteks `vendor-onboarding-*` | `null` |
| `413` | `MEDIA_TOO_LARGE` | Ukuran berkas melebihi batas kebijakan konteks (`2 MB` untuk logo, `5 MB` untuk lainnya) | `{ "maxFileSizeBytes": 2097152 }` |
| `415` | `MEDIA_TYPE_NOT_ALLOWED` | Dimensi gambar melebihi `4096×4096 px` (proteksi *decompression bomb*) | `{ "width": 8000, "height": 6000, "maxDimensionPx": 4096 }` |
| `429` | `RATE_LIMIT_EXCEEDED` | Melebihi 15 upload per 60 detik (sertakan header `Retry-After`) | `{ "retryAfterSeconds": 38 }` |

### Contoh Respons Error (`413 Payload Too Large`)

```json
{
  "success": false,
  "statusCode": 413,
  "message": "Ukuran file melebihi batas maksimal 2 MB",
  "data": null,
  "error": {
    "code": "MEDIA_TOO_LARGE",
    "details": {
      "maxFileSizeBytes": 2097152
    }
  },
  "meta": {
    "timestamp": "2026-11-28T09:16:00.000Z",
    "path": "/api/v1/media/upload/vendor-onboarding-logo",
    "requestId": "req-92"
  }
}
```

---

## 6. Catatan Implementasi

> [!WARNING] Implementation Note — Fallback Token pada `MediaController.resolveStorageAdapter()`
> Pada `src/modules/media/media.controller.ts:48-52`, resolusi Bearer token File Gateway berjalan dengan urutan fallback:
> `policy.tokenEnvKey` → `USER_FILE_GATEWAY_TOKEN` → `CHAT_FILE_GATEWAY_TOKEN` → `PRODUCT_FILE_GATEWAY_TOKEN`.
>
> Jika `VENDOR_FILE_GATEWAY_TOKEN` tidak terisi di `.env`, dokumen PII (`vendor-onboarding-ktp`, `vendor-onboarding-npwp`) akan tetap diunggah menggunakan token/bucket milik modul lain alih-alih gagal cepat (*fail-fast*). Selalu validasi bahwa `USER_FILE_GATEWAY_TOKEN` dan `VENDOR_FILE_GATEWAY_TOKEN` terisi unik di setiap environment.

---

## Referensi Silang

- [Alur Pipeline Media Upload & File Gateway](../20-business-flows/media-upload-and-file-gateway-pipeline.md)
- [External File Gateway API (MinIO)](./external-file-gateway-api.md)
- [Standar Integrasi Frontend (B2C & B2B)](../60-frontend-integration/universal-media-and-api-client-standards.md)
