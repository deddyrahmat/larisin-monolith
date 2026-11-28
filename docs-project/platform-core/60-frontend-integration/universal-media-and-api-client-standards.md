---
title: Standar Integrasi Frontend — Universal Media Rendering dan API Client Resilience
module: platform-core
doc_type: how-to
status: stable
owner: "@platform-eng"
last_reviewed: 2026-11-28
source_of_truth:
  - src/core/infrastructure/file-gateway/file-uploader.service.ts
  - src/core/infrastructure/file-gateway/media-upload.policy.ts
  - src/core/validators/safe-storage-url.validator.ts
  - src/core/security/api-rate-limit.guard.ts
  - src/core/exceptions/GlobalExceptionFilter.ts
  - src/main.ts
  - docs/MIGRASI_MEDIA_UPLOAD_FRONTEND.md
  - docs/SECURITY_RATE_LIMITING_2026.md
---

# Standar Integrasi Frontend — Universal Media Rendering dan API Client Resilience

Dokumen ini merupakan panduan integrasi lintas aplikasi frontend Larisin (**B2C Storefront**, **B2C Blog**, **B2B Seller Center**, dan **Admin Panel**) terhadap **Larisin Modular Monolith** untuk dua area paling krusial: **Arsitektur Decoupled Media Rendering (9 Aturan Universal)** dan **Resiliensi Rate Limit `429` pada `@larisin/api-client`**.

---

## 1. Alur Decoupled Upload Media (Upload Biner → Submit JSON)

Dalam arsitektur monolith 2026, unggah file biner (`multipart/form-data`) dipisahkan dari pengiriman payload bisnis (`application/json`) agar form teks dan validasi DTO (`@IsSafeStorageUrl()`) bersih dari bentrokan multipart parser:

```mermaid
sequenceDiagram
    participant UI as "Frontend App (B2C / B2B)"
    participant API as "Larisin Monolith (/api/v1/*)"
    participant FG as "External File Gateway (MinIO)"

    UI->>API: 1. POST /api/v1/media/upload/:context (multipart/form-data)
    API->>API: Validasi JWT + MediaUploadRateLimiter + Magic Bytes
    API->>FG: Relay stream file ke MinIO + optimasi WebP
    FG-->>API: { file_id, public_url, mime_type, size }
    API-->>UI: 200 OK { data: { fileId, url, public_url, ... } }
    UI->>API: 2. POST/PATCH endpoint bisnis (JSON berisi url/public_url)
    API->>API: Validasi @IsSafeStorageUrl() & simpan ke PostgreSQL
    API-->>UI: 200 OK (Data tersimpan)
```

Ringkasan konteks unggah utama yang tersedia di monolith:

| Modul | Endpoint Unggah Media | Endpoint Submit JSON |
| :--- | :--- | :--- |
| **Vendor Onboarding** | `POST /api/v1/media/upload/vendor-onboarding-{ktp\|npwp\|logo\|banner}` (alias: `/vendors/onboarding/media/:kind`) | `POST /api/v1/vendors/register` (`ktpUrl`, `logoUrl`, `bannerUrl` + `Idempotency-Key`) |
| **User Profile** | `POST /api/v1/media/upload/profile-avatar` (alias: `/users/:userId/media/avatar`) | `PATCH /api/v1/profile/me` (`profileImage`) |
| **Product & Banner** | `POST /api/v1/products/:productId/media/image` dan `POST /api/v1/admin/banners/media?target=desktop\|mobile` | `PATCH /api/v1/products/:productId` dan `POST /api/v1/admin/banners` |
| **Review** | `POST /api/v1/reviews/:reviewId/media/photo` dan multipart video (`initiate` → chunk → `complete`) | Endpoint submit review |
| **Blog** | `POST /api/v1/blogs/:blogId/media/cover` dan `/media/inline` | Endpoint create/update artikel blog |
| **Chat** | `POST /api/v1/chats/:chatId/media/attachment` | Socket event `sendMessage` (`{ attachmentUrl }`) |
| **Order & Dispute** | `POST /api/v1/orders/suborder/:subOrderId/dispute/media/photo` dan multipart video (`initiate`/`part`/`complete`) | `POST /api/v1/orders/suborder/:subOrderId/dispute` dan `/dispute/respond` |

Rincian penuh kebijakan MIME, ukuran maksimum, dan dimensi tiap konteks tersedia di [Stateless Media Upload API](../30-api-reference/stateless-media-upload-api.md).

---

## 2. 9 Aturan Universal Frontend Media Rendering

Karena aset statis disajikan langsung dari Object Storage (MinIO/S3/CDN) di luar domain API monolith, seluruh aplikasi frontend **wajib** mematuhi **9 aturan berikut**:

### Aturan 1: Gunakan Elemen Native `<img>` dan `<a>` Tanpa Auth Headers

Untuk menampilkan gambar, selalu gunakan `<img src={url} />` (atau wrapper `SafeImage` / `<Image />`). Untuk fitur *"Lihat Dokumen"* atau *"Unduh"* (misalnya KTP/NPWP pada panel admin), gunakan tag `<a>` murni agar navigasi browser tidak terkena restriksi AJAX CORS:

```tsx
// BENAR: Native browser navigation tanpa header Authorization / XHR CORS
<a href={url} target="_blank" rel="noopener noreferrer">
  Lihat Dokumen KTP
</a>
```

### Aturan 2: Dilarang Keras Menggunakan Axios / XHR Blob Fetch untuk Media Publik

```tsx
// SALAH BESAR: Memicu CORS "Network Error" karena membawa withCredentials: true
const res = await b2bApi.get(url, { responseType: 'blob' });
```

Client HTTP internal seperti `b2bApi` memasang `withCredentials: true`. Ketika Object Storage publik (MinIO/CDN) tidak mengirim header `Access-Control-Allow-Origin` spesifik untuk origin frontend, browser akan memblokir respons secara keras meskipun server membalas `200 OK` atau `304`.

### Aturan 3: Ekstraksi Kanonik `data.url || data.public_url` (Bukan Raw `fileId`)

`FileUploaderService.uploadWithPolicy()` (`src/core/infrastructure/file-gateway/file-uploader.service.ts:146-154`) mengembalikan struktur respons kanonik:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "File berhasil diunggah",
  "data": {
    "fileId": "550e8400-e29b-41d4-a716-446655440000",
    "url": "https://cdn.projectsdeddy.my.id/profiles/avatar.webp",
    "public_url": "https://cdn.projectsdeddy.my.id/profiles/avatar.webp",
    "originalName": "avatar.webp",
    "mimeType": "image/webp",
    "size": 48210,
    "isOptimized": true
  }
}
```

Frontend **wajib** mengekstrak `const mediaUrl = res.data?.url || res.data?.public_url;` dan melempar error eksplisit jika hasilnya kosong. Jangan pernah menyimpan UUID `fileId` mentah ke kolom URL karena backend menolak UUID mentah pada validasi `@IsSafeStorageUrl()`. Terapkan pula *orphan-safe retry*: bila upload biner sudah sukses tetapi `PATCH` profil gagal, tombol *Coba Lagi* cukup mengulang request JSON menggunakan `mediaUrl` yang sudah tersimpan di state.

### Aturan 4: Pencegahan Hydration Race Condition (`node.complete`)

Pada SSR/Client Hydration (React 19 / Next.js / Rspack), gambar yang sudah berada di browser cache atau MinIO lokal sering selesai diunduh (`< 5 ms`) **sebelum** React memasang listener `onLoad`. Sesuai spesifikasi W3C DOM, browser tidak menembakkan event `load` kedua kalinya.

Setiap komponen gambar (`SafeImage`, `SafeNextImage`, `Avatar`) wajib memeriksa `node.complete` dan `node.naturalWidth` melalui callback `ref`:

```tsx
const checkComplete = useCallback(
  (node: HTMLImageElement | null) => {
    if (!node) return;
    if (node.complete) {
      if (node.naturalWidth > 0) {
        setIsLoading(false);
        setHasError(false);
      } else if (node.src && !node.src.startsWith('data:')) {
        setHasError(true);
        setCurrentSrc(defaultFallback);
      }
    }
  },
  [defaultFallback],
);

return (
  <img
    ref={checkComplete}
    onLoad={() => setIsLoading(false)}
    onError={handleError}
    src={currentSrc}
    alt={alt}
  />
);
```

### Aturan 5: Larangan Destructive Timeout Fallback Anti-Pattern

Dilarang memasang timer fallback (misalnya `setTimeout` 7 detik) yang menimpa `currentSrc` menjadi placeholder SVG tanpa memeriksa `node.complete && node.naturalWidth > 0`. Anti-pattern ini menyebabkan gambar pada jaringan lambat atau yang mengalami hydration race condition tiba-tiba menghilang menjadi ikon rusak. Nilai default timeout rendering media wajib **`0` (dinonaktifkan)**.

### Aturan 6: 4-Tier `resolveImageUrl` Environment Priority

Backend dapat mengembalikan URL absolut (`http://127.0.0.1:9000/...`, `https://cdn...`) maupun path relatif gateway (`/files/...`, `/storage/...`, `/uploads/...`). Untuk path relatif, utility `resolveImageUrl(url, type)` wajib menyelesaikan base URL API berdasarkan urutan prioritas 4 tingkat berikut:

1. **Runtime Injection**: `window.__API_URL__` / `window.API_URL`
2. **Bundler Node / Env**: `process.env.APP_API_URL` / `process.env.NEXT_PUBLIC_API_URL` / `process.env.RSPACK_APP_API_URL`
3. **Vite Env**: `import.meta.env.VITE_API_URL`
4. **Fallback Default**: `http://localhost:8000`

### Aturan 7: Zero-Network Inline SVG Fallbacks

Dilarang keras menggunakan domain pihak ketiga (`placehold.co`, `images.unsplash.com`, dll.) sebagai fallback `onError` di produksi karena dapat memicu *infinite error loop* saat klien offline atau terkena blokir CORS/rate-limit.

Gunakan data URI Inline SVG ter-bundle dari paket UI bersama (`@larisin/ui` dan `@larisin-b2b/shared-ui`):

- `DEFAULT_PRODUCT_SVG`
- `DEFAULT_ARTICLE_SVG`
- `DEFAULT_AVATAR_SVG`
- `DEFAULT_BANNER_SVG` (menggunakan `viewBox="0 0 1200 450"` agar tepat `16:6`)

### Aturan 8: Smart Aspect-Aware Hero Banner (`16:6` Desktop & `2:1` Mobile)

Kontainer Hero Slider B2C Storefront dan pratinjau Admin Panel mengunci rasio `aspect-[2/1]` (mobile `< 768px`, target `800×400 px`) dan `md:aspect-[16/6]` (desktop `>= 768px`, target `1600×600 px`) di atas latar netral `#e2e8f0` (`bg-slate-200`) untuk menjamin *Zero CLS*:

- Selisih rasio natural gambar terhadap viewport `<= 10%` → render **`object-cover object-center`** (Strict Full-Fill 100%).
- Selisih rasio natural gambar `> 10%` (misalnya aset `16:9` atau gambar kecil) → render otomatis **`object-contain object-center`** dengan *ambient soft-blur backdrop* di atas `bg-slate-200` agar teks/logo/CTA di tepi gambar tidak terpotong.

### Aturan 9: Dual-Format Open Graph (`.webp` untuk UI vs `/api/og-image` `image/jpeg`)

File Gateway mengoptimalkan gambar ke `.webp` untuk kecepatan LCP di browser, namun banyak *social crawler* dan pratinjau desktop (WhatsApp Desktop, Telegram, LinkedIn, Meta) mewajibkan `image/jpeg`:

- **Komponen UI Web (`SafeImage`)**: Tetap memuat `.webp` langsung dari MinIO/CDN (`NEXT_PUBLIC_STORAGE_URL`).
- **Meta Tag Open Graph (`og:image` & `twitter:image`)**: Wajib melalui helper `resolvePublicOgImageDescriptor()` (`@larisin/utils`) yang mengarahkan ke endpoint BFF Storefront `/api/og-image?src=...&variant=product|article` (transcode ke Progressive JPEG via `sharp` dengan *SSRF allowlist* + cache Cloudflare Edge) atau fallback statis `/og-image.jpg` (`/blog/og-image.jpg`). Dilarang memasukkan `data:image/svg+xml` ke tag `og:image`.

---

## 3. Resiliensi Rate Limit `429` pada `@larisin/api-client`

Monolith mengekspor header `Retry-After`, `X-RateLimit-Limit`, `X-RateLimit-Remaining`, dan `X-RateLimit-Reset` pada CORS `exposedHeaders` (`src/main.ts:86-93`). Lapisan klien HTTP (`@larisin/api-client` pada repositori frontend) menerapkan kontrak resiliensi berikut agar lonjakan trafik tidak berubah menjadi *retry storm*:

1. **Parsing Header `Retry-After` (RFC 9110)**:
   - Mendukung baik format **detik bulat** (`Retry-After: 42`) maupun format **HTTP-date** (`Retry-After: Sat, 28 Nov 2026 03:05:00 GMT`), lalu menormalkannya ke properti `apiError.retryAfterSeconds` (atau membaca fallback dari `error.details.retryAfterSeconds` di body JSON).
2. **Larangan Auto-Retry (`retryable: false`)**:
   - Pada status HTTP `429`, `@larisin/api-client` **wajib** menyetel **`apiError.retryable = false`**.
   - Konfigurasi TanStack Query di `Providers.tsx` membaca flag ini agar tidak mengulang request secara agresif yang justru memperpanjang blokir rate limiter.
3. **Lokalisasi Pesan & Client Backoff UI**:
   - Memetakan pesan teknis Bahasa Inggris (`Too Many Requests`) ke pesan Bahasa Indonesia yang ramah dengan hitungan mundur berdasarkan `retryAfterSeconds`.
   - Menonaktifkan tombol submit/aksi sementara (*cooldown button*) selama `retryAfterSeconds` detik pada aksi sensitif (login, kirim OTP, klaim voucher, checkout).

---

## 4. Halaman HTML Fallback `429` yang CSP-Safe (Layer 2 Next.js)

Ketika Next.js Edge Middleware (`b2c-workspace/packages/utils/src/rate-limit.ts`) menolak request halaman HTML langsung dengan status `429`, respons HTML recovery **wajib memenuhi syarat keamanan & stabilitas berikut**:

- **Tanpa `<meta http-equiv="refresh">`**: Mencegah browser melakukan reload otomatis serentak dari puluhan tab (*thundering herd*).
- **Tanpa Inline `<script>` atau Handler `onclick="..."`**: Mematuhi kebijakan *Strict Content-Security-Policy (CSP)* tanpa memerlukan `'unsafe-inline'`.
- **Tombol Aksi Navigasi Murni**: Menggunakan tautan `<a href="...">` atau instruksi muat ulang manual bagi pengguna, disertai informasi perkiraan waktu tunggu dari header `Retry-After`.

---

## Dokumen Terkait

- [Rate Limiting & Cyber Defense](../40-security/rate-limiting-and-cyber-defense.md)
- [Media Upload & File Gateway Pipeline](../20-business-flows/media-upload-and-file-gateway-pipeline.md)
- [Stateless Media Upload API](../30-api-reference/stateless-media-upload-api.md)
- [ADR-0002: Three-Layer Rate Limiting & External File Gateway](../90-decisions/ADR-0002-three-layer-rate-limiting-and-external-file-gateway.md)
