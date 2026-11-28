---
title: Integrasi Frontend — Upload Media Toko, Dokumen KYC & Native Document Viewing
module: vendor-module
doc_type: how-to
status: stable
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

# Integrasi Frontend — Upload Media Toko, Dokumen KYC & Native Document Viewing

Larisin Monolith menerapkan **Unified Stateless Media Engine (Decoupled Upload)** di mana pengunggahan berkas biner dipisahkan sepenuhnya dari pengiriman data JSON registrasi/pembaruan toko. Panduan ini berlaku untuk seluruh klien frontend (**B2C Storefront**, **`remote-vendor`**, dan **`remote-admin`**).

---

## 1. Peta Endpoint & Batas Policy (Code-Verified)

Seluruh endpoint di bawah diproteksi `JwtAuthGuard`, verifikasi *magic bytes* biner (anti-MIME spoofing & polyglot image/PDF), pemeriksaan dimensi header gambar maks **`4096×4096px`** (anti-*decompression bomb*), dan *shared rate limiter* **`15 req/menit/user`** (`MediaUploadRateLimiter`, Redis key `ratelimit:media-upload:{userId}` dengan fallback *in-memory* 10.000 key FIFO).

| Jenis Berkas | Endpoint Kanonik (Pra-Registrasi) | Alias Pra-Registrasi | Endpoint Toko Eksisting (`ShopOwnershipGuard`) | MIME Diizinkan | Batas Ukuran | Perlakuan Frontend Wajib |
|---|---|---|---|---|---:|---|
| **KTP Pemilik** | `POST /api/v1/media/upload/vendor-onboarding-ktp` | `POST /api/v1/vendors/onboarding/media/ktp` | `POST /api/v1/vendors/:shopId/media/ktp` | `image/jpeg`, `image/png`, `image/webp`, `application/pdf` | **5 MB** | Non-crop; gambar di-resize maks `2048×2048px` ke WebP + hapus EXIF/GPS; PDF utuh |
| **NPWP Toko** | `POST /api/v1/media/upload/vendor-onboarding-npwp` | `POST /api/v1/vendors/onboarding/media/npwp` | `POST /api/v1/vendors/:shopId/media/npwp` | `image/jpeg`, `image/png`, `image/webp`, `application/pdf` | **5 MB** | Non-crop; gambar di-resize maks `2048×2048px` ke WebP + hapus EXIF/GPS; PDF utuh |
| **Logo Toko** | `POST /api/v1/media/upload/vendor-onboarding-logo` | `POST /api/v1/vendors/onboarding/media/logo` | `POST /api/v1/vendors/:shopId/media/logo` | `image/jpeg`, `image/png`, `image/webp` | **2 MB** | **Crop-First Modal 1:1** sebelum upload; fallback latar putih jika diekspor JPEG |
| **Banner Toko** | `POST /api/v1/media/upload/vendor-onboarding-banner` | `POST /api/v1/vendors/onboarding/media/banner` | `POST /api/v1/vendors/:shopId/media/banner` | `image/jpeg`, `image/png`, `image/webp` | **5 MB** | **Crop-First Modal 16:6** sebelum upload |
| **Dokumen Lain** | *(gunakan `vendor-onboarding-ktp`)* | `POST /api/v1/vendors/onboarding/media/document` | `POST /api/v1/vendors/:shopId/media/document` | `image/jpeg`, `image/png`, `image/webp`, `application/pdf` | **5 MB** | Sama dengan KTP/NPWP (`isSensitivePii: true`) |

> [!IMPORTANT] Segregasi Portal & Audit PII
> Akun Platform Admin/Staf akan langsung ditolak dengan `403 SELLER_CENTER_NOT_ELIGIBLE` pada konteks `vendor-onboarding-*` dan `403 SHOP_ACCESS_DENIED` pada `/:shopId/media/:kind`. Seluruh unggahan `ktp`, `npwp`, dan `document` mencatat jejak audit `[PII_MEDIA_UPLOAD]` di log server.

---

## 2. Kontrak Response Upload & Validasi `@IsSafeStorageUrl()`

Setiap upload sukses mengembalikan payload kanonik berikut di dalam envelope standar `ResponseInterceptor`:

```json
{
  "success": true,
  "statusCode": 201,
  "message": "File berhasil diunggah",
  "data": {
    "fileId": "f47ac10b-58cc-4372-a567-0e02b2c3d479",
    "url": "https://cdn.larisin.com/vendors/pending/usr_123/ktp/ktp_1732412000.webp",
    "public_url": "https://cdn.larisin.com/vendors/pending/usr_123/ktp/ktp_1732412000.webp",
    "originalName": "ktp-pemilik.webp",
    "mimeType": "image/webp",
    "size": 184320,
    "isOptimized": true
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T01:40:00.000Z",
    "path": "/api/v1/media/upload/vendor-onboarding-ktp",
    "requestId": "req-up-01",
    "durationMs": 215
  }
}
```

Aturan ekstraksi wajib di frontend:

1. Selalu baca `const resolvedUrl = res.data?.data?.url || res.data?.data?.public_url;` dan **lempar error eksplisit** jika kosong (mencegah terulangnya bug `RC-03` ketika field URL tidak terbaca).
2. Kirim URL sah ke field **`ktpUrl`**, **`logoUrl`**, **`bannerUrl`**, atau **`npwpUrl`** pada endpoint JSON (`POST /api/v1/vendors/register`, `POST /api/v1/vendors/me/verification`, `PATCH /api/v1/vendors/:shopId`). Backend memvalidasi dengan `@IsSafeStorageUrl()` dan menolak protokol berbahaya (`javascript:`, `data:`, `file:`) maupun raw UUID pada kolom URL.

---

## 3. Alur Pra-Proses Klien: Crop-First Modal & EXIF/GPS Stripping

### 3.1 Crop-First Modal untuk Logo (1:1) & Banner (16:6)

Prinsip **Crop-First** mewajibkan proses pemotongan gambar terjadi **di browser sebelum HTTP POST dikirim**. Tujuannya adalah **zero orphan object** di MinIO (tidak mengunggah file mentah yang batal dipakai) dan memastikan rasio visual seragam di seluruh etalase.

- **Logo (`1:1`)**: Output kanvas disarankan `512×512px` (`image/webp` kualitas `0.85`, batas server `2 MB`). Jika browser tidak mendukung `toBlob('image/webp')`, fallback ke `image/jpeg` dengan isian latar `#FFFFFF` agar PNG transparan tidak menghitam.
- **Banner (`16:6`)**: Output kanvas disarankan `1600×600px` (`image/webp` kualitas `0.85`, batas server `5 MB`).

### 3.2 Kompresi WebP & EXIF/GPS Stripping untuk KTP/NPWP (PDF Utuh)

Foto KTP/NPWP dari kamera ponsel sering membawa metadata sensitif **EXIF (koordinat GPS, model perangkat, waktu foto)** dan berukuran > 5 MB. Menggambar ulang gambar ke HTML5 `<canvas>` secara otomatis menghapus seluruh metadata EXIF/GPS sekaligus mengecilkan ukuran file:

```ts
export async function prepareKycFileForUpload(file: File): Promise<File> {
  // 1. PDF dibiarkan utuh tanpa sentuhan canvas
  if (file.type === 'application/pdf') {
    if (file.size > 5 * 1024 * 1024) {
      throw new Error('Ukuran file PDF maksimal 5 MB.');
    }
    return file;
  }

  // 2. Gambar JPG/PNG/WEBP: resize proporsional maks 2048x2048 + strip EXIF/GPS via Canvas
  const bitmap = await createImageBitmap(file);
  const maxDim = 2048;
  const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
  const width = Math.round(bitmap.width * scale);
  const height = Math.round(bitmap.height * scale);

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Browser tidak mendukung pemrosesan kanvas gambar.');

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();

  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, 'image/webp', 0.85),
  );
  if (!blob) throw new Error('Gagal mengompresi dokumen gambar.');

  const baseName = file.name.replace(/\.[^.]+$/, '');
  return new File([blob], `${baseName}.webp`, { type: 'image/webp' });
}
```

---

## 4. Single-Flight Lock & Pola Orphan-Safe Retry

Kombinasi **single-flight lock** dan **orphan-safe retry** mencegah duplikasi upload biner dan menghemat kuota rate-limit `15 req/menit/user`:

```mermaid
sequenceDiagram
    autonumber
    actor User as Penjual
    participant UI as Upload Hook (Single-Flight)
    participant Media as POST /api/v1/media/upload/:context
    participant Vendor as POST /api/v1/vendors/register atau PATCH /vendors/:shopId

    User->>UI: Pilih & konfirmasi file (Crop-First / WebP Strip EXIF)
    UI->>UI: Kunci inFlightRef = true (cegah klik ganda)
    UI->>Media: Multipart FormData (field: file)
    Media-->>UI: 201 { fileId, url, public_url }
    UI->>UI: Simpan uploadedUrl di state form, lepas lock

    User->>UI: Klik "Simpan / Daftar"
    UI->>Vendor: JSON { ktpUrl: uploadedUrl, ... }
    alt Koneksi terputus / 503 VENDOR_ROLE_SYNC_FAILED
        Vendor-->>UI: Error (5xx / network)
        Note over UI: uploadedUrl TETAP dipertahankan di state!
        User->>UI: Klik "Coba Lagi"
        UI->>Vendor: Ulangi HANYA JSON request (ZERO re-upload biner)
        Vendor-->>UI: 200 / 201 Sukses
        UI->>UI: Panggil URL.revokeObjectURL() & reset state preview
    end
```

### Penanganan Error Rate Limit & Validasi Media

| HTTP Status | `error.code` | Penanganan UI |
|---|---|---|
| `400` | `MEDIA_TYPE_NOT_ALLOWED` | Tampilkan pesan: *"Format file tidak valid atau rusak. Gunakan JPG/PNG/WEBP (atau PDF untuk KYC)."* |
| `413` | `MEDIA_TOO_LARGE` | Tampilkan batas ukuran konteks (`2 MB` untuk logo, `5 MB` untuk KTP/NPWP/banner) |
| `415` | `MEDIA_TYPE_NOT_ALLOWED` | Dimensi gambar melebihi `4096×4096px` — sarankan kompresi ulang |
| `429` | `RATE_LIMIT_EXCEEDED` | Baca header `Retry-After` (atau `error.details.retryAfterSeconds`), nonaktifkan tombol upload dengan hitung mundur, dan **jangan auto-retry** |

---

## 5. Aturan Wajib Native Document Viewing (Larangan Axios Blob)

Aset yang sudah diunggah disajikan langsung dari Object Storage (MinIO/S3/CDN). Instance Axios proyek (`b2cApiClient` / `b2bApi`) selalu memasang `withCredentials: true`, sehingga permintaan XHR/Fetch ke domain penyimpanan publik akan **diblokir CORS browser** walaupun server merespons `200 OK`.

```tsx
// BENAR: Native browser navigation — 100% bebas CORS & mendukung viewer PDF bawaan browser
export function KycDocumentLink({ url, label }: { url?: string | null; label: string }) {
  if (!url) return <span className="text-slate-500">Belum diunggah</span>;

  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex items-center gap-1.5 font-medium text-blue-700 underline hover:text-blue-900"
    >
      {label}
    </a>
  );
}

// DILARANG KERAS: Akan memicu CORS Network Error karena withCredentials: true
// const res = await b2bApi.get(url, { responseType: 'blob' });
```

Gunakan pola `window.open(url, '_blank', 'noopener,noreferrer')` jika aksi dipicu dari handler klik tombol non-anchor.

---

## 6. Pencegahan Race Condition Hydration (`node.complete`) & Zero-Network SVG Fallback

Pada lingkungan SSR/Hydration (Next.js / Rspack React 19), gambar yang sudah berada di browser cache atau MinIO lokal sering selesai diunduh (`< 5ms`) **sebelum** React memasang listener `onLoad`. Sesuai spesifikasi DOM, browser tidak memicu `onLoad` kedua kalinya sehingga skeleton loading dapat macet selamanya.

### 6.1 Standar Komponen `SafeShopImage`

1. **Periksa `node.complete` lewat callback `ref`** untuk segera mematikan status loading bila gambar sudah siap.
2. **Dilarang memakai *destructive timeout fallback*** (mis. `setTimeout` 7 detik yang menimpa `src` menjadi placeholder saat koneksi lambat).
3. **Wajib Inline Data-URI SVG Fallback**: Dilarang menggunakan placeholder dari domain pihak ketiga (`placehold.co`, `unsplash.com`) karena memicu *infinite error loop* saat offline atau diblokir CORS.

```tsx
import { useCallback, useState } from 'react';

const DEFAULT_SHOP_LOGO_SVG =
  'data:image/svg+xml;utf8,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"><rect width="128" height="128" rx="16" fill="#e2e8f0"/><path d="M32 52l8-16h48l8 16v40H32V52z" fill="#94a3b8"/></svg>',
  );

const DEFAULT_SHOP_BANNER_SVG =
  'data:image/svg+xml;utf8,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 450"><rect width="1200" height="450" fill="#e2e8f0"/></svg>',
  );

export function SafeShopImage({
  src,
  alt,
  variant = 'logo',
  className,
}: {
  src?: string | null;
  alt: string;
  variant?: 'logo' | 'banner';
  className?: string;
}) {
  const fallback = variant === 'banner' ? DEFAULT_SHOP_BANNER_SVG : DEFAULT_SHOP_LOGO_SVG;
  const [currentSrc, setCurrentSrc] = useState(src || fallback);
  const [isLoading, setIsLoading] = useState(Boolean(src));

  const checkComplete = useCallback(
    (node: HTMLImageElement | null) => {
      if (!node || !node.complete) return;
      if (node.naturalWidth > 0) {
        setIsLoading(false);
      } else if (!node.src.startsWith('data:')) {
        setCurrentSrc(fallback);
        setIsLoading(false);
      }
    },
    [fallback],
  );

  return (
    <img
      ref={checkComplete}
      src={currentSrc}
      alt={alt}
      onLoad={() => setIsLoading(false)}
      onError={() => {
        if (currentSrc !== fallback) {
          setCurrentSrc(fallback);
        }
        setIsLoading(false);
      }}
      className={`${className ?? ''} ${isLoading ? 'animate-pulse bg-slate-200' : ''}`}
    />
  );
}
```

### 6.2 Normalisasi Path Media (`resolveImageUrl`)

Jika backend mengembalikan URL absolut (`http://127.0.0.1:9000/...` atau `https://cdn.larisin.com/...`), gunakan apa adanya. Jika mengembalikan path relatif (`/files/...`, `/uploads/...`, `/storage/...`), gabungkan dengan base URL API lingkungan aktif (`NEXT_PUBLIC_API_URL` / `APP_API_URL`, fallback `http://localhost:8010`).

---

## 7. Referensi Terkait

- [API Vendor Media](../30-api-reference/vendor-media.md)
- [Alur Profil Toko, Media & Kurir](../20-business-flows/store-profile-media-and-couriers.md)
- [ADR-0006: Decoupled Stateless Vendor Media & Native Viewing](../90-decisions/ADR-0006-decoupled-stateless-vendor-media-and-native-viewing.md)
- [Integrasi Frontend B2C — Seller Onboarding](./b2c-seller-onboarding-ux.md)
