---
title: API Reference — Media Onboarding & Media Toko
module: vendor-module
doc_type: api-reference
status: active
owner: Core Platform / Vendor & Seller Operations Engineering
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/vendor/controller/vendor-media.controller.ts
  - src/modules/media/media.controller.ts
  - src/core/infrastructure/file-gateway/media-upload.policy.ts
  - src/core/infrastructure/file-gateway/file-uploader.service.ts
  - src/core/infrastructure/file-gateway/media-upload-rate-limiter.service.ts
  - src/modules/vendor/guards/shop-ownership.guard.ts
---

# API Reference: Media Onboarding & Media Toko

Dokumen ini mendokumentasikan pipeline unggah berkas media untuk kebutuhan **onboarding toko** (sebelum toko terdaftar) dan **media toko aktif** (setelah `shopId` terbentuk). Seluruh jalur unggah menggunakan engine keamanan bersama `FileUploaderService.uploadWithPolicy()` yang melakukan:

1. **Stream-limited multipart parsing** (membatasi tepat `1` file dan `maxFileSizeBytes` pada level Fastify stream sebelum buffer penuh masuk memori).
2. **Inspeksi binary magic-bytes** (`detectBufferMimeType` & `verifyFileMagicBytes`) untuk mencegah MIME/extension spoofing, polyglot PDF-vs-Image, dan payload XSS.
3. **Validasi dimensi header gambar** (`parseImageDimensions` untuk PNG IHDR, JPEG SOF, WebP VP8/VP8L/VP8X) maksimal **4096x4096 px** untuk mencegah *decompression bomb*.
4. **Rate limiting per user** via `MediaUploadRateLimiter` (**15 request / 60 detik / user** di Redis `ratelimit:media-upload:{userId}` dengan fallback in-memory).
5. **Audit log PII** (`[PII_MEDIA_UPLOAD]`) untuk dokumen sensitif (KTP, NPWP, dan dokumen verifikasi).

---

## Ringkasan Jalur Endpoint

| # | Method | Path (`/api/v1/...`) | Controller | Peran | Guards |
| :--- | :--- | :--- | :--- | :--- | :--- |
| 1 | `POST` | `/media/upload/:context` | `MediaController` (bersama) | **Kanonik** untuk unggah media onboarding stateless | `JwtAuthGuard` + `blockPlatformStaff` |
| 2 | `POST` | `/vendors/onboarding/media/:kind` | `VendorMediaController` | Alias backward-compatible untuk onboarding | `JwtAuthGuard` + blokir Admin/Staf Platform |
| 3 | `POST` | `/vendors/:shopId/media/:kind` | `VendorMediaController` | Unggah media untuk toko yang sudah ada | `JwtAuthGuard`, `ShopOwnershipGuard` |

---

## Matriks Kebijakan Upload (`media-upload.policy.ts`)

### Konteks Onboarding (`MEDIA_UPLOAD_POLICIES` & Alias `:kind`)

| Konteks Kanonik (`:context`) | Alias (`:kind`) | MIME yang Diizinkan | Maks Ukuran | Maks Dimensi | PII Audit? | Token Env Gateway | Folder Penyimpanan |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `vendor-onboarding-ktp` | `ktp`, `document` | `image/jpeg`, `image/png`, `image/webp`, `application/pdf` | **5 MB** | 4096x4096 px | Ya (`isSensitivePii: true`) | `VENDOR_FILE_GATEWAY_TOKEN` | `vendors/pending/{userId}/ktp` (atau `.../document` via alias) |
| `vendor-onboarding-npwp` | `npwp` | `image/jpeg`, `image/png`, `image/webp`, `application/pdf` | **5 MB** | 4096x4096 px | Ya (`isSensitivePii: true`) | `VENDOR_FILE_GATEWAY_TOKEN` | `vendors/pending/{userId}/npwp` |
| `vendor-onboarding-logo` | `logo` | `image/jpeg`, `image/png`, `image/webp` | **2 MB** | 4096x4096 px | Tidak | `VENDOR_FILE_GATEWAY_TOKEN` | `vendors/pending/{userId}/logo` |
| `vendor-onboarding-banner` | `banner` | `image/jpeg`, `image/png`, `image/webp` | **5 MB** | 4096x4096 px | Tidak | `VENDOR_FILE_GATEWAY_TOKEN` | `vendors/pending/{userId}/banner` |

### Konteks Toko Aktif (`VENDOR_SHOP_MEDIA_POLICIES` — `/vendors/:shopId/media/:kind`)

| Nilai `:kind` (`MediaKind`) | Policy Context | MIME yang Diizinkan | Maks Ukuran | Maks Dimensi | PII Audit? | Token Env Gateway | Folder Penyimpanan |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `ktp` | `vendor-shop-ktp` | `image/jpeg`, `image/png`, `image/webp`, `application/pdf` | **5 MB** | 4096x4096 px | Ya | `VENDOR_FILE_GATEWAY_TOKEN` | `vendors/{shopId}/ktp` |
| `npwp` | `vendor-shop-npwp` | `image/jpeg`, `image/png`, `image/webp`, `application/pdf` | **5 MB** | 4096x4096 px | Ya | `VENDOR_FILE_GATEWAY_TOKEN` | `vendors/{shopId}/npwp` |
| `document` | `vendor-shop-document` | `image/jpeg`, `image/png`, `image/webp`, `application/pdf` | **5 MB** | 4096x4096 px | Ya | `VENDOR_FILE_GATEWAY_TOKEN` | `vendors/{shopId}/document` |
| `logo` | `vendor-shop-logo` | `image/jpeg`, `image/png`, `image/webp` | **2 MB** | 4096x4096 px | Tidak | `VENDOR_FILE_GATEWAY_TOKEN` | `vendors/{shopId}/logo` |
| `banner` | `vendor-shop-banner` | `image/jpeg`, `image/png`, `image/webp` | **5 MB** | 4096x4096 px | Tidak | `VENDOR_FILE_GATEWAY_TOKEN` | `vendors/{shopId}/banner` |

---

## 1. Unggah Media Onboarding Kanonik (`POST /api/v1/media/upload/:context`)

Endpoint kanonik yang direkomendasikan untuk frontend Seller Center saat mengunggah dokumen KTP, NPWP, logo, atau banner sebelum memanggil `POST /api/v1/vendors/register`.

- **Path Parameter `:context`**: Salah satu dari `vendor-onboarding-ktp`, `vendor-onboarding-npwp`, `vendor-onboarding-logo`, `vendor-onboarding-banner` (konteks `profile-avatar` juga tersedia untuk User Module).
- **Content-Type**: `multipart/form-data` dengan field berkas `file`.
- **Rate Limit**: `mutation` (90 req/menit global) + `MediaUploadRateLimiter` (15 req/menit/user).

### Contoh Request (cURL)

```bash
curl -X POST "http://localhost:8010/api/v1/media/upload/vendor-onboarding-ktp" \
  -H "Authorization: Bearer <ACCESS_TOKEN>" \
  -F "file=@./ktp-pemilik.jpg;type=image/jpeg"
```

### Respons Sukses (`201 Created`)

Handler mengembalikan `{ success: true, message: 'File berhasil diunggah', data: UploadedMediaResult }` yang dibungkus `ResponseInterceptor`:

```json
{
  "success": true,
  "statusCode": 201,
  "message": "File berhasil diunggah",
  "data": {
    "fileId": "f9a82c1e-7d4b-4e1a-9a21-5f7e2d1b0012",
    "url": "https://cdn.larisin.com/vendors/pending/usr_01/ktp/ktp-pemilik.jpg",
    "public_url": "https://cdn.larisin.com/vendors/pending/usr_01/ktp/ktp-pemilik.jpg",
    "originalName": "ktp-pemilik.jpg",
    "mimeType": "image/jpeg",
    "size": 418204,
    "isOptimized": true
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T08:35:00.000Z",
    "path": "/api/v1/media/upload/vendor-onboarding-ktp",
    "requestId": "req-media-01",
    "durationMs": 142
  }
}
```

> [!TIP] Penggunaan Hasil Upload pada Registrasi Toko
> Gunakan field `data.url` (bukan `data.fileId`) sebagai nilai `ktpUrl`, `logoUrl`, atau `bannerUrl` saat memanggil `POST /api/v1/vendors/register` atau `POST /api/v1/vendors/me/verification`, karena `VendorService` menolak UUID mentah disimpan pada kolom URL.

---

## 2. Alias Unggah Media Onboarding (`POST /api/v1/vendors/onboarding/media/:kind`)

Alias backward-compatible pada `VendorMediaController` yang meneruskan permintaan ke kebijakan `MEDIA_UPLOAD_POLICIES`, `MediaUploadRateLimiter`, dan `FileUploaderService.uploadWithPolicy()`.

- **Path Parameter `:kind`**: Validasi `ParseEnumPipe(MediaKind)` — `ktp`, `npwp`, `logo`, `banner`, `document`.
- **Perbedaan kecil terhadap jalur kanonik**: Saat `:kind = document`, policy memakai `vendor-onboarding-ktp`, namun target folder penyimpanan menjadi `vendors/pending/{userId}/document`.

### Contoh Request (cURL)

```bash
curl -X POST "http://localhost:8010/api/v1/vendors/onboarding/media/logo" \
  -H "Authorization: Bearer <ACCESS_TOKEN>" \
  -F "file=@./logo-toko.png;type=image/png"
```

Respons `201 Created` identik dengan `UploadedMediaResult` di atas.

---

## 3. Unggah Media Toko Aktif (`POST /api/v1/vendors/:shopId/media/:kind`)

Digunakan untuk mengganti logo, banner, atau mengunggah dokumen verifikasi ulang (KTP/NPWP/dokumen) bagi toko yang sudah terdaftar.

- **Auth & Guards**: `JwtAuthGuard`, `ShopOwnershipGuard`
- **Path Parameters**:
  - `shopId`: ID toko (`Shop.id`).
  - `kind`: `ktp`, `npwp`, `logo`, `banner`, atau `document` (`ParseEnumPipe(MediaKind)`).
- **Rate Limit**: `mutation` (90 req/menit) + `MediaUploadRateLimiter` (15 req/menit/user).

### Contoh Request (cURL)

```bash
curl -X POST "http://localhost:8010/api/v1/vendors/cm3abc1230001/media/banner" \
  -H "Authorization: Bearer <ACCESS_TOKEN>" \
  -F "file=@./banner-promo.webp;type=image/webp"
```

### Respons Sukses (`201 Created`)

```json
{
  "success": true,
  "statusCode": 201,
  "message": "File berhasil diunggah",
  "data": {
    "fileId": "3d21a8e4-1102-4c9b-88a1-98bc76fa2209",
    "url": "https://cdn.larisin.com/vendors/cm3abc1230001/banner/banner-promo.webp",
    "public_url": "https://cdn.larisin.com/vendors/cm3abc1230001/banner/banner-promo.webp",
    "originalName": "banner-promo.webp",
    "mimeType": "image/webp",
    "size": 842110,
    "isOptimized": true
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T08:36:00.000Z",
    "path": "/api/v1/vendors/cm3abc1230001/media/banner",
    "requestId": "req-media-02",
    "durationMs": 168
  }
}
```

> [!WARNING] Implementation Note
> `POST /api/v1/vendors/:shopId/media/:kind` melindungi akses dengan `ShopOwnershipGuard` (memastikan pemanggil adalah pemilik atau staf toko dengan `tenant_permissions[shopId]`), tetapi tidak memasang `@RequirePermissions` granular (misalnya `shop:update`). Akibatnya, staf aktif mana pun dari toko tersebut dapat mengunggah media ke folder toko. Selain itu, endpoint ini hanya mengembalikan URL hasil unggahan — klien tetap harus memanggil `PATCH /api/v1/vendors/:shopId` atau `POST /api/v1/vendors/me/verification` untuk menyimpan URL ke record `Shop`.

---

## Tabel Error Upload Media

| HTTP | `error.code` | Penyebab | Contoh Pesan |
| :--- | :--- | :--- | :--- |
| `400` | `BAD_REQUEST` | Konteks `:context` tidak valid, request bukan `multipart/form-data`, file tidak ditemukan di form-data, atau file 0 byte. | `"Request harus berupa multipart/form-data"` |
| `400` | `Bad Request` | Nilai `:kind` di luar enum `MediaKind` (`ParseEnumPipe`). | `"Validation failed (enum string is expected)"` |
| `400` | `MEDIA_TYPE_NOT_ALLOWED` | MIME deklarasi tidak diizinkan, magic-bytes tidak cocok/rusak, atau polyglot PDF vs Image. | `"Format file tidak didukung. Gunakan: image/jpeg, image/png, image/webp"` |
| `403` | `SELLER_CENTER_NOT_ELIGIBLE` | Admin/Staf Platform mencoba mengunggah berkas onboarding toko. | `"Akun Admin/Staf Platform tidak diperbolehkan mengunggah berkas onboarding toko."` |
| `403` | `SHOP_ACCESS_DENIED` | Pemanggil bukan pemilik/staf `shopId` (atau Admin/Staf Platform) pada `POST /vendors/:shopId/media/:kind`. | `"Akses ditolak: Anda bukan pemilik toko ini"` |
| `413` | `MEDIA_TOO_LARGE` | Ukuran berkas melampaui batas policy (2 MB untuk `logo`, 5 MB untuk lainnya). `details: { maxFileSizeBytes }`. | `"Ukuran file melebihi batas maksimal 2 MB"` |
| `415` | `MEDIA_TYPE_NOT_ALLOWED` | Dimensi gambar melebihi batas `4096x4096` px. `details: { width, height, maxDimensionPx }`. | `"Dimensi gambar (5000x4200px) melebihi batas maksimal 4096x4096px"` |
| `429` | `RATE_LIMIT_EXCEEDED` | Melebihi 15 unggahan per 60 detik/user (`MediaUploadRateLimiter`) atau batas `ApiRateLimitGuard`. Header `Retry-After` disertakan. | `"Terlalu banyak permintaan unggah file. Silakan tunggu beberapa saat."` |

### Contoh Envelope Error `413 Payload Too Large`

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
    "timestamp": "2026-11-24T08:37:00.000Z",
    "path": "/api/v1/media/upload/vendor-onboarding-logo",
    "requestId": "req-media-03"
  }
}
```
