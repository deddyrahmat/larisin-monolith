---
title: Alur Bisnis Upload Media Blog & Distribusi CDN
module: blog-module
doc_type: explanation
status: stable
owner: "@team-blog"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/blog/blog.module.ts
  - src/modules/blog/controller/blog-media.controller.ts
  - src/core/infrastructure/file-gateway/file-gateway.module.ts
  - src/core/infrastructure/file-gateway/file-uploader.service.ts
  - src/core/infrastructure/file-gateway/file-gateway.adapter.ts
  - src/core/infrastructure/file-gateway/media-upload.policy.ts
  - src/core/infrastructure/file-gateway/media-upload-rate-limiter.service.ts
  - src/core/ports/file-storage.port.ts
  - src/main.ts
  - src/core/security/api-rate-limit.guard.ts
---

# Alur Bisnis Upload Media Blog & Distribusi CDN

Dokumen ini menjelaskan alur *decoupled media upload* pada `blog-module` yang meneruskan gambar sampul (*cover*) dan gambar konten (*inline* editor WYSIWYG TipTap) ke layanan eksternal **File Gateway** (`:8001`), termasuk temuan keamanan **P0 kritis** pada implementasi aktual yang wajib diketahui tim engineering sebelum rilis produksi.

---

## 1. Ringkasan, Aktor & Prasyarat

- **Tujuan Bisnis**: Memisahkan proses unggah aset biner berukuran besar dari payload JSON CRUD artikel (*two-phase decoupled upload*). Editor CMS mengunggah gambar terlebih dahulu untuk memperoleh URL publik teroptimasi (auto-WebP hingga 1920x1080 dari File Gateway), lalu menyematkan URL tersebut ke kolom `thumbnailUrl` atau isi HTML/MDX `content`.
- **Aktor Terlibat**:
  - **Platform Admin / Editor CMS (Seharusnya)**: Mengunggah gambar cover dan inline via B2B CMS Editor. *(Catatan P0: secara kode aktual saat ini endpoint tidak memiliki guard autentikasi sehingga aktor anonim pun dapat memanggilnya.)*
  - **Backend Monolith (`BlogMediaController` → `FileUploaderService` → `FileGatewayAdapter`)**: Menerima stream `multipart/form-data` melalui `@fastify/multipart` dan meneruskannya ke File Gateway.
  - **File Gateway Service (`FILE_GATEWAY_BASE_URL`, default lokal `http://127.0.0.1:8001/api/v1`)**: Menyimpan objek file, menjalankan optimasi gambar otomatis (konversi WebP & resize maksimal 1920x1080), dan mengembalikan `file_id` serta `public_url` CDN.
- **Prasyarat**:
  1. Variabel lingkungan `FILE_GATEWAY_BASE_URL` dan `BLOG_FILE_GATEWAY_TOKEN` terkonfigurasi di `.env` (perhatikan perilaku fallback token pada Implementation Note #5).
  2. Layanan File Gateway aktif pada port `:8001` dan mengenali token bearer modul blog.
  3. Permintaan klien dikirim dengan header `Content-Type: multipart/form-data` berisi field file gambar.

---

## 2. Diagram Alur (Sequence Diagram)

```mermaid
sequenceDiagram
    autonumber
    actor Client as "CMS Editor / Klien HTTP"
    participant Fastify as "Fastify Multipart (Limit 50MB) + ApiRateLimitGuard"
    participant Ctrl as "BlogMediaController (ZERO Auth/RBAC Guards!)"
    participant Uploader as "FileUploaderService (uploadImageFromRequest)"
    participant Adapter as "FileGatewayAdapter (Bearer BLOG_FILE_GATEWAY_TOKEN)"
    participant GW as "File Gateway (:8001, Auto WebP 1920x1080)"

    Note over Client,GW: "Fase 1: Decoupled Upload Media (3 Endpoint)"
    Client->>Fastify: "POST /api/v1/blogs/:blogId/media/cover | /inline | /admin/blog/upload (multipart)"
    Fastify->>Ctrl: "Lolos multipart <= 50MB & ApiRateLimitGuard tier mutation (90/min/IP)"
    Note right of Ctrl: "P0 GAP: Tidak ada JwtAuthGuard, PermissionsGuard, atau MediaUploadRateLimiter"
    Ctrl->>Ctrl: "Tentukan targetFolder: blogs/{blogId}/cover | inline | blogs/uploads"
    Ctrl->>Uploader: "uploadImageFromRequest(req, targetFolder) [tanpa options/policy]"
    Uploader->>Uploader: "Cek req.isMultipart(), req.file(), dan header mimetype.startsWith('image/')"
    Uploader->>Uploader: "buffer = await data.toBuffer() (tanpa magic-byte & dimension check)"
    Uploader->>Adapter: "uploadFile({ buffer, originalname, mimetype }, targetFolder)"
    Adapter->>GW: "POST {FILE_GATEWAY_BASE_URL}/files/upload (Bearer token, timeout 60s)"
    GW->>GW: "Simpan objek & optimasi gambar (auto WebP 1920x1080)"
    GW-->>Adapter: "{ success: true, data: { file_id, public_url, original_name, mime_type, size, is_optimized } }"
    Adapter-->>Uploader: "FileGatewayUploadResult"
    Uploader-->>Ctrl: "{ data: FileGatewayUploadResult }"
    Ctrl-->>Client: "201 Created (ResponseInterceptor unwrap ke data: FileGatewayUploadResult)"

    Note over Client,GW: "Fase 2: Persistensi URL ke Artikel (Terpisah)"
    Client->>Client: "Sisipkan public_url ke form thumbnailUrl / HTML TipTap content"
    Client->>Fastify: "POST / PUT /api/v1/admin/blog/articles (JWT + RBAC)"
```

---

## 3. Langkah-Langkah Detail, Aturan Bisnis & Validasi

### 3.1 Registrasi Modul & Pemetaan 3 Endpoint

`BlogModule` (`src/modules/blog/blog.module.ts:16`) mendaftarkan infrastruktur File Gateway melalui `FileGatewayModule.register('BLOG_FILE_GATEWAY_TOKEN')`, yang menyuntikkan `FileGatewayAdapter` ke token DI `FILE_STORAGE_PORT` serta mengekspor `FileUploaderService` dan `MediaUploadRateLimiter`.

`BlogMediaController` (`src/modules/blog/controller/blog-media.controller.ts`) mengekspos 3 endpoint `POST`:

| Endpoint | Kegunaan | `targetFolder` yang Dikirim ke File Gateway | Guards Terpasang |
|---|---|---|---|
| `POST /api/v1/blogs/:blogId/media/cover` | Upload gambar sampul (*thumbnail* / *hero cover*) artikel | `` `blogs/${blogId \|\| 'temp'}/cover` `` | **TIDAK ADA** (hanya global `ApiRateLimitGuard`) |
| `POST /api/v1/blogs/:blogId/media/inline` | Upload gambar di dalam badan artikel (WYSIWYG TipTap editor) | `` `blogs/${blogId \|\| 'temp'}/inline` `` | **TIDAK ADA** (hanya global `ApiRateLimitGuard`) |
| `POST /api/v1/admin/blog/upload` | Endpoint upload generik CMS admin | `'blogs/uploads'` (di-hardcode) | **TIDAK ADA** (hanya global `ApiRateLimitGuard`) |

### 3.2 Tahapan Eksekusi di `FileUploaderService.uploadImageFromRequest()`

1. **Verifikasi Multipart (`file-uploader.service.ts:168-175`)**:
   - Memastikan `req.isMultipart()` bernilai `true`; jika tidak, melempar `BadRequestException('Request harus berupa multipart/form-data')`.
   - Membaca file pertama melalui `const data = await req.file()`. Jika kosong, melempar `BadRequestException('File tidak ditemukan dalam form-data')`.
   - Batas ukuran stream bergantung sepenuhnya pada konfigurasi global `@fastify/multipart` di `src/main.ts:26-30` (`fileSize: 50 * 1024 * 1024` = **50 MB**).
2. **Validasi MIME Berbasis Header (`file-uploader.service.ts:177-179`)**:
   - Hanya memeriksa `data.mimetype.startsWith('image/')`. Karena `BlogMediaController` tidak meneruskan argumen ketiga `options` (`allowedMimeTypes` maupun `maxFileSizeBytes`), tidak ada pembatasan format spesifik maupun batas ukuran tambahan.
3. **Buffering & Penerusan ke File Gateway (`file-uploader.service.ts:191-209`)**:
   - Seluruh stream file dibaca ke memori (`const buffer = await data.toBuffer()`).
   - `FileGatewayAdapter.uploadFile()` membentuk `FormData` dengan field `file` (`Blob` + `originalname`) dan `target_folder`, lalu mengirim `POST ${FILE_GATEWAY_BASE_URL}/files/upload` menggunakan `Authorization: Bearer <token>` dengan timeout `60_000` ms (60 detik).
4. **Pemrosesan File Gateway & Format Respons**:
   - File Gateway mengoptimasi gambar (auto-WebP hingga 1920x1080) dan mengembalikan `{ success: true, data: FileGatewayUploadResult }`.
   - `uploadImageFromRequest()` mengembalikan `{ data: uploadResult }`, yang oleh `ResponseInterceptor` (baris 118-125) dibuka satu level sehingga klien menerima envelope standar berikut:

     ```json
     {
       "success": true,
       "statusCode": 201,
       "message": "Success",
       "data": {
         "file_id": "fg_01j9...",
         "public_url": "https://cdn.larisin.com/blogs/art_001/cover/hero.webp",
         "original_name": "hero.png",
         "mime_type": "image/webp",
         "size": 184320,
         "is_optimized": true
       },
       "error": null,
       "meta": {
         "timestamp": "2026-11-24T11:45:00.000Z",
         "path": "/api/v1/blogs/art_001/media/cover",
         "requestId": "req-123",
         "durationMs": 215
       }
     }
     ```

   - Perhatikan bahwa struktur field di `data` menggunakan **snake_case** (`file_id`, `public_url`, `original_name`, `mime_type`, `is_optimized`), berbeda dengan `uploadWithPolicy()` yang mengembalikan camelCase (`fileId`, `url`, `originalName`, `mimeType`, `isOptimized`).

---

## 4. Edge Cases, Error Handling & Rollback

| Skenario / Edge Case | Perilaku Sistem | HTTP Status & `error.code` | Dampak / Rollback |
|---|---|---|---|
| Request bukan `multipart/form-data` | `uploadImageFromRequest` melempar NestJS `BadRequestException` | `400 Bad Request` (`error.code: "Bad Request"`) | Tidak ada panggilan ke File Gateway |
| Form-data tidak memuat file | `uploadImageFromRequest` melempar `BadRequestException` | `400 Bad Request` (`error.code: "Bad Request"`) | Tidak ada panggilan ke File Gateway |
| Header `Content-Type` file bukan `image/*` (misal `application/pdf`) | Ditolak oleh pengecekan `data.mimetype.startsWith('image/')` | `400 Bad Request` (`error.code: "Bad Request"`) | Tidak ada panggilan ke File Gateway |
| Ukuran file melebihi batas global Fastify `50 MB` | `@fastify/multipart` memutus stream dan melempar `FST_REQ_FILE_TOO_LARGE` (bukan `HttpException`) | `500 INTERNAL_SERVER_ERROR` (atau `413` tergantung adapter Fastify) | Tidak diteruskan ke File Gateway |
| File Gateway menolak upload (`success: false` dalam payload respons) | `FileGatewayAdapter` memetakan menjadi `BadRequestException` | `400 Bad Request` (`error.code: "Bad Request"`) | Tidak ada objek tersimpan |
| File Gateway down, timeout (> 60 detik), atau token ditolak tanpa JSON `{ success: false }` | `FileGatewayAdapter.handleError()` mencatat error log & melempar `InternalServerErrorException` | `500 Internal Server Error` (`error.code: "Internal Server Error"`) | Klien CMS harus mengizinkan retry upload |
| `FILE_GATEWAY_BASE_URL` atau seluruh token fallback kosong saat startup | `FileGatewayModule.register()` melempar `Error` pada bootstrap aplikasi | Aplikasi gagal boot (*fail-fast*) | Layanan tidak menyala sampai env diperbaiki |
| Melebihi `ApiRateLimitGuard` tier `mutation` (90 req / 60s / IP) | Ditolak oleh global guard disertai `Retry-After` | `429 RATE_LIMIT_EXCEEDED` | Tidak masuk controller maupun File Gateway |
| Artikel batal disimpan atau gagal validasi setelah media sukses diunggah | File tetap tersimpan di File Gateway karena proses *decoupled* | Tidak ada rollback otomatis | Tercipta *orphan media file* di storage |

---

## 5. Concurrency, Race Conditions & Implementation Notes

### 5.1 Concurrency & Race Conditions

- **Pengunggahan Paralel pada Editor TipTap**: Saat editor menyeret (*drag-and-drop*) banyak gambar inline sekaligus, setiap gambar memicu request `POST` terpisah yang ditampung utuh di memori Node.js (`data.toBuffer()`) sebelum dikirim ke File Gateway. Dengan batas global 50MB dan tanpa pembatasan per-endpoint, beberapa upload besar bersamaan dapat memicu tekanan memori (*heap spike* / OOM) pada proses monolith.
- **Tidak Ada Idempotency Key**: Mengunggah gambar yang sama dua kali (misal akibat klik ganda atau retry jaringan) akan menghasilkan dua objek terpisah dengan `file_id` berbeda di File Gateway.

### 5.2 Catatan Implementasi Aktual (Implementation Notes — Temuan P0 Kritis)

#### 1. P0 KRITIS — Seluruh 3 Endpoint Upload di `BlogMediaController` Memiliki ZERO `@UseGuards`

> [!WARNING] Implementation Note
> **Severity: P0 (Critical Security Vulnerability)** — `BlogMediaController` (`src/modules/blog/controller/blog-media.controller.ts:4-35`) sama sekali **tidak memasang `@UseGuards(JwtAuthGuard, PermissionsGuard)` maupun `@RequirePermissions(...)`** pada level class maupun method, bahkan pada rute berprefiks `admin/blog/upload`! Dampaknya, **siapa pun di internet tanpa login** dapat mengunggah file hingga **50 MB per request** (hingga 90 request/menit/IP) langsung ke storage produksi File Gateway menggunakan kredensial `BLOG_FILE_GATEWAY_TOKEN` — memicu risiko *storage exhaustion*, lonjakan biaya bandwidth/storage, dan penyalahgunaan domain CDN Larisin untuk hosting konten ilegal. Wajib segera dilindungi dengan `@UseGuards(JwtAuthGuard, PermissionsGuard)` dan `@RequirePermissions({ action: 'blog:create' }, { action: 'blog:update' }, { action: 'blog:manage' })` (lihat [Panduan Melindungi Endpoint Blog](../50-guides/protecting-a-blog-endpoint.md)).

#### 2. P0 KRITIS — Menggunakan `uploadImageFromRequest()` Legacy Tanpa `uploadWithPolicy()` & Tanpa `MediaUploadRateLimiter`

> [!WARNING] Implementation Note
> **Severity: P0 (Critical Security Vulnerability)** — Berbeda dengan endpoint media yang telah diperkeras pada modul lain (`MediaModule`/`VendorModule`), `BlogMediaController` masih memanggil method legacy `FileUploaderService.uploadImageFromRequest()` **tanpa** `options`, **tanpa** `uploadWithPolicy()`, dan **tanpa** memanggil `MediaUploadRateLimiter.enforce()` (`15 req / 60 detik / user`):
>
> - **Risiko Stored XSS via `image/svg+xml`**: Karena hanya memeriksa `data.mimetype.startsWith('image/')`, file SVG berisi `<script>` lolos validasi dan berpotensi mengeksekusi JavaScript bila dibuka langsung dari origin File Gateway/CDN.
> - **MIME Spoofing**: Tidak ada pemanggilan `verifyFileMagicBytes()`, sehingga penyerang dapat mengunggah file HTML, JavaScript, atau biner berbahaya dengan memalsukan header `Content-Type: image/png`.
> - **Nol Cek Dimensi (*Decompression Bomb*)**: `parseImageDimensions()` tidak dijalankan, sehingga gambar berukuran piksel ekstrem (misal 65.000x65.000px) dapat melumpuhkan worker optimasi gambar di File Gateway.
> - **Nol Batas Ukuran Spesifik & Sanitasi Nama File**: Batas ukuran jatuh ke 50MB global Fastify dan `data.filename` diteruskan mentah tanpa sanitasi panjang/karakter.

#### 3. P0/P1 HIGH — Risiko Path Traversal via Parameter `:blogId` Tanpa Validasi

> [!WARNING] Implementation Note
> **Severity: P0/P1 (High Security Risk)** — Pada `uploadCover` (baris 10-13) dan `uploadInlineImage` (baris 20-23), parameter path `:blogId` langsung diinterpolasi menjadi `` `blogs/${safeBlogId}/cover` `` dan `` `blogs/${safeBlogId}/inline` `` tanpa validasi allowlist karakter (misalnya regex `/^[a-zA-Z0-9_-]{1,64}$/`). Input berkode URL seperti `..%2F..%2Fvendors%2Fktp` berisiko menembus prefiks folder `blogs/` (*path traversal*) apabila File Gateway tidak menormalisasi dan membatasi `target_folder` secara ketat.

#### 4. Parameter `target_folder` Diabaikan pada `POST /api/v1/admin/blog/upload`

> [!WARNING] Implementation Note
> `BlogMediaController.uploadGeneric()` (`src/modules/blog/controller/blog-media.controller.ts:27-34`) men-hardcode string `'blogs/uploads'` dan tidak membaca field multipart maupun query parameter `target_folder` dari klien. Klien CMS yang berharap mengatur sub-folder dinamis lewat endpoint ini akan tetap mendapati seluruh file tersimpan di direktori datar `blogs/uploads`.

#### 5. Silent Token Fallback pada `FileGatewayModule.register('BLOG_FILE_GATEWAY_TOKEN')`

> [!WARNING] Implementation Note
> Di `FileGatewayModule.register()` (`src/core/infrastructure/file-gateway/file-gateway.module.ts:22-25`), resolusi token dilakukan melalui rantai fallback diam-diam:
>
> ```typescript
> const token =
>   configService.get<string>(tokenEnvKey) ||
>   configService.get<string>('CHAT_FILE_GATEWAY_TOKEN') ||
>   configService.get<string>('PRODUCT_FILE_GATEWAY_TOKEN');
> ```
>
> Jika `BLOG_FILE_GATEWAY_TOKEN` lupa diatur di environment produksi, aplikasi **tidak gagal saat startup**, melainkan secara diam-diam meminjam `CHAT_FILE_GATEWAY_TOKEN` atau `PRODUCT_FILE_GATEWAY_TOKEN`! Ini melanggar prinsip *least privilege* dan mengacaukan atribusi kuota/audit antar-modul di File Gateway.

#### 6. Tidak Ada Penghapusan Objek di File Gateway Saat Artikel Diperbarui atau Dihapus

> [!WARNING] Implementation Note
> `BlogService.update()` (ketika `thumbnailUrl` diganti atau gambar inline dihapus dari `content`) dan `BlogService.delete()` **tidak pernah** memanggil `FileGatewayAdapter.deleteFile()` maupun `deleteFiles()`. Database `larisin_blogs` juga tidak menyimpan kolom `fileId` untuk aset cover/inline. Akibatnya, seluruh gambar lama dari artikel yang disunting, dihapus, atau draft yang dibatalkan akan menumpuk sebagai *orphan files* di penyimpanan File Gateway hingga dibersihkan lewat *lifecycle policy* eksternal.

---

## 6. Observability, Audit & Domain Events

- **Audit Log**: Tidak ada pencatatan audit (siapa mengunggah, `file_id`, ukuran, IP) di database saat upload terjadi.
- **Domain Events**: `BlogMediaController` dan `FileUploaderService` **tidak** memancarkan domain event `EventEmitter2` apa pun.
- **Sinyal Monitoring**:
  - `FileGatewayAdapter` mencatat error jaringan/5xx ke NestJS `Logger` dengan konteks `FileGatewayAdapter` (`Gagal mengunggah file ke File Gateway: ...`).
  - `ResponseInterceptor` mencatat `[SLOW REQUEST]` bila proses upload + konversi WebP di File Gateway melebihi `1000ms` (timeout adapter sendiri adalah `60_000ms`).
  - **Rekomendasi Alert Operasional Segera**: Sebelum temuan P0 #1 dan #2 ditambal, pantau ketat volume trafik `POST /api/v1/blogs/*/media/*` dan `POST /api/v1/admin/blog/upload` di reverse proxy/WAF, terutama lonjakan request anonim tanpa header `Authorization` atau payload mendekati 50MB.

---

## 7. Referensi Silang

- Kontrak API Media Upload Blog: [Blog Media Upload API](../30-api-reference/blog-media-upload.md)
- Alur Siklus Hidup Artikel: [Siklus Hidup Publikasi Artikel](./article-publishing-lifecycle.md)
- Kontrol Keamanan & Hardening Upload: [Security Controls](../40-security/security-controls.md)
- Panduan Menambah Guard & Policy: [Protecting a Blog Endpoint](../50-guides/protecting-a-blog-endpoint.md)
- Integrasi Editor CMS (TipTap Upload): [B2B Admin CMS Editor](../60-frontend-integration/b2b-admin-cms-editor.md)
- Integrasi SEO & Dual-Format OpenGraph: [SEO, OG & Social Sharing](../60-frontend-integration/seo-og-and-social-sharing.md)
- Keputusan Arsitektur Media & OG: [ADR-0003 Decoupled Blog Media & Dual-Format OG Image](../90-decisions/ADR-0003-decoupled-blog-media-and-dual-format-og-image.md)
- Baseline Audit Keamanan: [2026 Blog Security & Query Audit Baseline](../99-history/2026-blog-security-and-query-audit-baseline.md)
