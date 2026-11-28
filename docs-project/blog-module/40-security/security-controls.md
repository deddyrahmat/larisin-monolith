---
title: "Kontrol Keamanan & Audit Tech Debt Backlog (Security Controls)"
module: blog-module
doc_type: reference
status: stable
owner: "@team-blog"
last_reviewed: 2026-11-24
source_of_truth:
  - src/main.ts
  - src/app.module.ts
  - src/app.controller.ts
  - src/core/security/api-rate-limit.guard.ts
  - src/core/http/client-ip.util.ts
  - src/core/guards/permissions.guard.ts
  - src/core/infrastructure/file-gateway/file-gateway.module.ts
  - src/core/infrastructure/file-gateway/file-uploader.service.ts
  - src/core/infrastructure/file-gateway/media-upload.policy.ts
  - src/core/infrastructure/file-gateway/media-upload-rate-limiter.service.ts
  - src/core/validators/safe-storage-url.validator.ts
  - src/modules/auth/jwt-auth.guard.ts
  - src/modules/auth/auth.module.ts
  - src/modules/auth/session/auth-claims.service.ts
  - src/modules/blog/blog.module.ts
  - src/modules/blog/controller/blog.controller.ts
  - src/modules/blog/controller/blog-media.controller.ts
  - src/modules/blog/controller/categories.controller.ts
  - src/modules/blog/controller/tags.controller.ts
  - src/modules/blog/service/blog.service.ts
  - src/modules/blog/service/categories.service.ts
  - src/modules/blog/service/tags.service.ts
  - src/modules/blog/dto/create-article.dto.ts
  - src/modules/blog/dto/update-article.dto.ts
  - src/modules/blog/dto/create-category.dto.ts
  - src/modules/blog/dto/update-category.dto.ts
  - src/prisma/blog/schema.prisma
  - scripts/seed/seed-blog.ts
---

# Kontrol Keamanan & Audit Tech Debt Backlog (`blog-module`)

Dokumen ini memetakan arsitektur keamanan berlapis (*Defense-in-Depth*) yang melindungi `blog-module` di dalam Larisin Monolith, menganalisis secara transparan celah keamanan aktif di kode produksi, serta menyajikan daftar lengkap **24 temuan audit terverifikasi (P0–P3)** sebagai backlog remediasi teknik.

## 1. Arsitektur Defense-in-Depth

```mermaid
flowchart LR
    U["Client (Browser / Mobile / Bot)"] --> L1["Layer 1: Cloudflare WAF & Edge DDoS"]
    L1 --> L2["Layer 2: Next.js Edge Middleware & CSP"]
    L2 --> L3["Layer 3: Fastify CORS + ApiRateLimitGuard (Redis / In-Memory)"]
    L3 --> L4["Layer 4: JwtAuthGuard (HS256 Lokal) & PermissionsGuard (RBAC)"]
    L4 --> L5["Layer 5: ValidationPipe (whitelist: true) & Sanitasi Input"]
    L5 --> L6["Layer 6: BlogPrismaService (Pool Isolasi) & FileGatewayAdapter"]
```

### 1.1 Verifikasi JWT Lokal HS256 (Zero gRPC)

Berbeda dari arsitektur microservice lama, verifikasi Access Token di Larisin Monolith dijalankan **100% secara lokal di memori proses** oleh `JwtAuthGuard` (`src/modules/auth/jwt-auth.guard.ts`) tanpa panggilan jaringan antar-layanan:

- **Ekstraksi Token**: Prioritas header `Authorization: Bearer <token>`, fallback ke cookie `HttpOnly` bertanda tangan sesuai aplikasi (`lrs_b2c_*` atau `lrs_b2b_*`) melalui `AuthCookieService.readAccess()`.
- **Algoritma & Secret**: Verifikasi simetris `HS256` menggunakan `JWT_SECRET` (`JwtModule.registerAsync` pada `src/modules/auth/auth.module.ts:27-37` dan `jwt-auth.guard.ts:46-48`).
- **Validasi Klaim Wajib**:
  - `typ`: wajib bernilai `'access'` (menolak Refresh Token yang disalahgunakan sebagai Access Token → `401 INVALID_TOKEN`).
  - `aud`: dicocokkan terhadap `CLIENT_APPS[app].aud` berdasarkan header `X-Client-App` (`larisin:storefront` atau `larisin:portal` → mismatch ditolak `401 SESSION_AUDIENCE_MISMATCH`).
- **Injeksi Konteks Request**: Menempelkan `{ ...payload, id: payload.sub, userId: payload.sub }` ke `request.user`.

> [!WARNING] Implementation Note
> Jika environment variable `JWT_SECRET` tidak diisi, `JwtAuthGuard` (`jwt-auth.guard.ts:47-48`) dan `AuthModule` (`auth.module.ts:30-31`) jatuh ke nilai fallback hardcoded `'larisin-default-jwt-secret-2026'`. Di environment Staging dan Production, `JWT_SECRET` **wajib** disetel dengan nilai acak kriptografis minimal 32 byte dan tidak boleh menggunakan nilai default.

### 1.2 Pembatasan Laju 3 Lapis (*3-Layer Rate Limiting*)

| Lapisan | Komponen | Cakupan & Kuota Default | Mekanisme & Fail-Safe |
| :--- | :--- | :--- | :--- |
| **Layer 1 — Edge WAF** | Cloudflare WAF | Proteksi volumetric DDoS, bot scraping, blokir pola abuse `/blogs/*/media/*` | Managed Ruleset + Custom Rate Limiting Rules sebelum menyentuh origin |
| **Layer 2 — Frontend Edge** | Next.js Edge Middleware & ISR Cache | Menyerap lonjakan trafik pembaca publik (Server-First ISR) sebelum mengenai API backend | Caching respons halaman artikel publik + proteksi CSRF/cookie session |
| **Layer 3 — Backend Guard** | `ApiRateLimitGuard` (`APP_GUARD`) | `public_read`: **240 req / 60s** (`GET /blog/*`, `GET /admin/blog/*`)<br>`mutation`: **90 req / 60s** (`POST`, `PUT`, `PATCH`, `DELETE` termasuk `PATCH /blog/articles/:slug/views` dan upload) | Primary: Redis atomic `INCR`/`EXPIRE` (`ratelimit:api:{tier}:ip:{ip}`). Fallback: bounded FIFO in-memory map (`FALLBACK_MAX_KEYS = 20_000`) — **never fails open**. IP klien diselesaikan secara aman via `resolveTrustedClientIp()` (`cf-connecting-ip` → `x-real-ip` → rightmost `x-forwarded-for` hop). |

Header respons standar yang diekspos CORS (`src/main.ts:86-93`):

- `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset`
- `Retry-After` (sesuai RFC 9110 saat HTTP `429 RATE_LIMIT_EXCEEDED`)

### 1.3 Isolasi Token `BLOG_FILE_GATEWAY_TOKEN`

`BlogModule` mendaftarkan integrasi penyimpanan media melalui `FileGatewayModule.register('BLOG_FILE_GATEWAY_TOKEN')` (`src/modules/blog/blog.module.ts:16`). Tujuannya adalah memisahkan kuota, jejak audit, dan hak tulis direktori `blogs/*` dari modul lain (`PRODUCT`, `USER`, `VENDOR`, `CHAT`, `REVIEW`, `ORDER`).

> [!WARNING] Implementation Note
> **Silent Cross-Module Token Fallback (`src/core/infrastructure/file-gateway/file-gateway.module.ts:22-25`):**
> Implementasi factory provider saat ini melakukan fallback diam-diam ke token modul lain jika `BLOG_FILE_GATEWAY_TOKEN` kosong:
>
> ```typescript
> const token =
>   configService.get<string>(tokenEnvKey) ||
>   configService.get<string>('CHAT_FILE_GATEWAY_TOKEN') ||
>   configService.get<string>('PRODUCT_FILE_GATEWAY_TOKEN');
> ```
>
> Konsekuensinya, kesalahan konfigurasi `.env` pada `BLOG_FILE_GATEWAY_TOKEN` tidak gagal cepat (*fail-fast*) saat startup, melainkan diam-diam meminjam kredensial `CHAT` atau `PRODUCT`. Untuk produksi, hapus fallback lintas-modul ini agar prinsip *least privilege* terjaga ketat.

### 1.4 Validasi DTO & Pembatasan Payload

`src/main.ts:97` mengaktifkan `new ValidationPipe({ whitelist: true, transform: true })` secara global. Property liar di luar DTO otomatis di-strip (`whitelist: true`). Namun `forbidNonWhitelisted` tidak diaktifkan, dan DTO pada `src/modules/blog/dto/*.dto.ts` belum memasang batas panjang (`@MaxLength`), validasi regex slug, maupun `@IsSafeStorageUrl()`.

## 2. Analisis Mendalam 4 Kerentanan Kritis (P0)

### 2.1 Unguarded Media Upload Endpoints (`SEC-01`)

Ketiga endpoint di `src/modules/blog/controller/blog-media.controller.ts` (baris 8–34) tidak memiliki guard otentikasi maupun otorisasi:

- `POST /api/v1/blogs/:blogId/media/cover`
- `POST /api/v1/blogs/:blogId/media/inline`
- `POST /api/v1/admin/blog/upload`

**Dampak:** Penyerang anonim dapat memanfaatkan server Larisin sebagai *free image hosting* atau melakukan serangan *storage exhaustion* (hingga 90 request × 50 MB = 4,5 GB per menit per IP) yang membebani bandwidth File Gateway dan biaya object storage.

### 2.2 Stored XSS pada `articles.content` & URL Injection pada `thumbnailUrl` (`SEC-02`)

- Kolom `articles.content` (`@db.Text`) menerima string HTML/MDX mentah dari `CreateArticleDto.content` dan `UpdateArticleDto.content` tanpa sanitasi server-side. Jika editor B2B atau akun admin terkompromi menyisipkan `<script>`, `<img src=x onerror=...>`, atau `<iframe src="javascript:...">`, payload tersimpan permanen di database dan berpotensi dieksekusi di browser pembaca B2C (pencurian sesi/cookie non-HttpOnly atau defacement).
- Kolom `articles.thumbnailUrl` hanya divalidasi `@IsString() @IsNotEmpty()`. Nilai seperti `javascript:alert(1)` atau `data:image/svg+xml,<svg onload=alert(1)>` lolos masuk ke database.

### 2.3 Bypass Magic Bytes & Decompression Bomb via `uploadImageFromRequest()` (`SEC-03`)

`BlogMediaController` masih memanggil metode legacy `FileUploaderService.uploadImageFromRequest()` (`src/core/infrastructure/file-gateway/file-uploader.service.ts:160-210`) alih-alih metode modern `uploadWithPolicy()` (`file-uploader.service.ts:33-155`):

- Hanya memeriksa `data.mimetype.startsWith('image/')` yang berasal dari header HTTP klien (mudah dipalsukan).
- **Menerima `image/svg+xml`** yang dapat memuat JavaScript aktif (Stored XSS jika disajikan dari origin yang sama atau dibuka langsung di tab baru).
- Tidak memanggil `verifyFileMagicBytes()` (`media-upload.policy.ts:178-216`) maupun `parseImageDimensions()` (`media-upload.policy.ts:222-294`) sehingga rentan terhadap *polyglot file* dan *decompression bomb* (pixel flood).
- Tidak membatasi ukuran file per endpoint (mewarisi batas global `50 MB` dari `@fastify/multipart` pada `src/main.ts:28`) dan tidak memanggil `MediaUploadRateLimiter` (`15 req / 60s`).

### 2.4 Path Traversal pada Parameter `:blogId` (`SEC-04`)

Pada `blog-media.controller.ts:10-14` dan `20-24`:

```typescript
const safeBlogId = blogId || 'temp';
return this.uploaderService.uploadImageFromRequest(
  req,
  `blogs/${safeBlogId}/cover`,
);
```

Parameter `:blogId` tidak divalidasi dengan regex whitelist (`/^[a-zA-Z0-9_-]{1,64}$/`). Nilai ter-encode seperti `..%2F..%2Fvendors%2Fkyc` didekode oleh Fastify router menjadi `../../vendors/kyc`, menghasilkan `target_folder` berbahaya yang mencoba keluar dari direktori `blogs/` pada File Gateway.

## 3. Prioritized Security & Tech Debt Backlog (24 Temuan Terverifikasi)

Tabel berikut merangkum seluruh **24 temuan keamanan, privasi, bug fungsional, performa, dan operational debt** yang terverifikasi 100% terhadap kode sumber aktual.

| ID | Prioritas | Kategori | Deskripsi Temuan | File & Baris Sumber | Rekomendasi Remediasi |
| :--- | :---: | :--- | :--- | :--- | :--- |
| `SEC-01` | **P0** | AuthN/AuthZ | Seluruh 3 route di `BlogMediaController` tidak memiliki `JwtAuthGuard`, `PermissionsGuard`, maupun `@RequirePermissions`. | `src/modules/blog/controller/blog-media.controller.ts:8-34` | Pasang `@UseGuards(JwtAuthGuard, PermissionsGuard)` dan `@RequirePermissions({ action: 'blog:create' }, { action: 'blog:update' }, { action: 'blog:manage' })`. |
| `SEC-02` | **P0** | Injection / XSS | `articles.content` tidak disanitasi di server (Stored XSS) dan `thumbnailUrl` menerima skema `javascript:` / `data:`. | `src/modules/blog/dto/create-article.dto.ts:8-9`, `update-article.dto.ts:8-9`, `service/blog.service.ts:105,119` | Sanitasi HTML via `sanitize-html` di `BlogService` dan pasang `@IsSafeStorageUrl()` atau `@IsUrl({ protocols: ['https'] })` pada `thumbnailUrl`. |
| `SEC-03` | **P0** | File Upload | `BlogMediaController` memakai `uploadImageFromRequest()` legacy: menerima `image/svg+xml`, tanpa cek magic bytes, tanpa batas dimensi piksel, tanpa limit ukuran (50 MB), dan tanpa `MediaUploadRateLimiter`. | `src/modules/blog/controller/blog-media.controller.ts:11-33`, `src/core/infrastructure/file-gateway/file-uploader.service.ts:160-210` | Migrasi ke `uploadWithPolicy()` (`jpeg/png/webp`, max `5 MB`, max `4096px`) + `MediaUploadRateLimiter.enforce(userId)`. |
| `SEC-04` | **P0** | Path Traversal | Parameter `:blogId` langsung diinterpolasi ke `blogs/${safeBlogId}/cover` dan `inline` tanpa validasi regex. | `src/modules/blog/controller/blog-media.controller.ts:9-14,18-24` | Validasi ketat `/^[a-zA-Z0-9_-]{1,64}$/` dan tolak dengan `400 BAD_REQUEST` jika tidak cocok. |
| `PRI-01` | **P1** | Privacy (UU PDP) | Kebocoran email admin internal ke publik via `articles.authorName`: `AuthClaimsService` tidak menyertakan `name`/`username` di JWT sehingga `BlogController.create()` selalu fallback ke `req.user.email`. | `src/modules/blog/controller/blog.controller.ts:49-53`, `src/modules/auth/session/auth-claims.service.ts:172-178` | Resolve nama tampilan melalui `USER_CONTRACT.getUser(userId)` dengan fallback aman `'Tim Editorial Larisin'` (jangan pernah fallback ke email). |
| `BUG-01` | **P1** | Query Logic | `findAllPublic()` menggabungkan filter `category` dan `search` ke array `whereClause.OR` yang sama, mengubah `(category AND search)` menjadi `(category OR search)`. | `src/modules/blog/service/blog.service.ts:27,29` | Komposisi klausa memakai `whereClause.AND = [...]` seperti pola yang sudah benar di `findAllAdmin()`. |
| `DOS-01` | **P1** | Availability / DoS | Parameter `page` & `limit` tidak di-clamp (`?limit=999999` atau `?page=-1` memicu Prisma 500 / OOM), dan query daftar artikel memuat seluruh `@db.Text content`. | `src/modules/blog/controller/blog.controller.ts:13-14,16,23-24`, `tags.controller.ts:7`, `service/blog.service.ts:23-24,31,48,85-86,132`, `tags.service.ts:9` | Clamp `page = Math.max(1, page)` dan `limit = Math.min(Math.max(1, limit), 50)`; gunakan `select` tanpa `content` pada endpoint list. |
| `SEC-05` | **P1** | Secret Isolation | `FileGatewayModule.register('BLOG_FILE_GATEWAY_TOKEN')` diam-diam fallback ke `CHAT_FILE_GATEWAY_TOKEN` (lihat [Media Attachments & Chunked Video Chat Module](../../chat-module/20-business-flows/media-attachments-and-chunked-video.md)) atau `PRODUCT_FILE_GATEWAY_TOKEN` bila token blog kosong. | `src/core/infrastructure/file-gateway/file-gateway.module.ts:22-25` | Hapus fallback lintas modul di `FileGatewayModule` agar gagal cepat (*fail-fast*) saat bootstrap. |
| `BUG-02` | **P1** | Input Validation | `@Query('status') status?: any` pada `findAllAdmin()` tidak memvalidasi enum `ArticleStatus`, sehingga input invalid memicu Prisma Error `500`. | `src/modules/blog/controller/blog.controller.ts:26`, `service/blog.service.ts:62-64` | Gunakan `new ParseEnumPipe(ArticleStatus, { optional: true })` agar mengembalikan `400 VALIDATION_ERROR`. |
| `SEC-06` | **P1** | Abuse / Perf | `PATCH /api/v1/blog/articles/:slug/views` publik tanpa deduplikasi IP/fingerprint di Redis dan melakukan 2 query berurutan (`findFirst` + `update`) pada pool 2 koneksi. | `src/modules/blog/controller/blog.controller.ts:17`, `service/blog.service.ts:52-58` | Tambahkan Redis dedup key `blog:view:{slug}:{ipHash}` (TTL 30 menit) dan pertimbangkan `updateMany` atau Redis write-behind counter. |
| `SEC-07` | **P2** | DTO Hardening | DTO artikel dan kategori belum memiliki `@MaxLength`, regex slug, `@Min(1)`/`@Max(120)` pada `readingTime`, maupun `@ArrayMaxSize` pada `tags` dan `productEmbeds`. | `src/modules/blog/dto/create-article.dto.ts:4-18`, `update-article.dto.ts:4-18`, `create-category.dto.ts:3-7`, `update-category.dto.ts:3-7` | Tambahkan dekorator batas ukuran dan format pada keempat DTO. |
| `BUG-03` | **P2** | Lifecycle State | `BlogService.update()` menghapus `publishedAt` menjadi `null` saat status diubah `PUBLISHED` → `ARCHIVED`, dan tidak pernah memancarkan event `article.published` saat `DRAFT` → `PUBLISHED`. | `src/modules/blog/service/blog.service.ts:118-120` | Pertahankan `publishedAt` saat `ARCHIVED`; emit `article.published` ketika `dto.status === ArticleStatus.PUBLISHED && article.status !== ArticleStatus.PUBLISHED`. |
| `BUG-04` | **P2** | Information Leak | `TagsService.findPopular()` menghitung seluruh artikel termasuk `DRAFT` dan `ARCHIVED` pada endpoint publik `GET /api/v1/blog/tags`. | `src/modules/blog/service/tags.service.ts:9` | Filter hitungan `_count` hanya untuk `{ where: { article: { status: ArticleStatus.PUBLISHED } } }`. |
| `SEC-08` | **P2** | RBAC Hardening | `PermissionsGuard.checkPermission()` melakukan fallback ke `tenant_permissions` pada route non-tenant global. | `src/core/guards/permissions.guard.ts:108-110` | Batasi fallback tenant hanya jika route memang mendukung konteks tenant, atau blokir permission prefix `blog:*` pada API custom role tenant. |
| `PERF-01` | **P2** | Pool & Crash | `resolveTagIds()` mengeksekusi `upsert` berurutan dalam loop `for...of` tanpa deduplikasi slug; tag berbeda kapitalisasi (`"Gadget"`, `"gadget"`) memicu error unik `P2002` pada `article_tags`. | `src/modules/blog/service/blog.service.ts:14-16,133` | Deduplikasi tag berdasarkan `slugify(name)` sebelum upsert dan batasi jumlah tag per artikel. |
| `PERF-02` | **P2** | DB Performance | Pencarian publik `contains` (`mode: 'insensitive'`) pada `title`, `excerpt`, dan `content` (`@db.Text`) memicu full sequential scan PostgreSQL tanpa indeks `pg_trgm` / `tsvector`. | `src/modules/blog/service/blog.service.ts:29`, `src/prisma/blog/schema.prisma:41-42,69-71` | Tambahkan GIN index `pg_trgm` atau kolom `tsvector` + indeks GIN, serta hindari scan `content` bila belum terindeks. |
| `DATA-01` | **P2** | Data Integrity | Duplikasi ID di `productEmbeds` tidak di-deduplikasi (memicu `P2002` `500`), dan `productId` tidak divalidasi eksistensinya ke `PRODUCT_CONTRACT`. | `src/modules/blog/service/blog.service.ts:105,117`, `src/prisma/blog/schema.prisma:85-93` | Deduplikasi `Array.from(new Set(dto.productEmbeds))` dan validasi opsional via `PRODUCT_CONTRACT`. |
| `DATA-02` | **P2** | Lifecycle / Orphan | `BlogService.delete()` melakukan hard delete tanpa menghapus aset media terkait di File Gateway (orphaned files) dan tanpa audit log; `CategoriesController` tidak menyediakan route `DELETE`. | `src/modules/blog/service/blog.service.ts:124-130`, `controller/categories.controller.ts:10-19`, `schema.prisma:59` | Pertimbangkan soft-delete / job pembersihan media yatim, audit log penghapusan, dan route `DELETE` kategori dengan penanganan `Restrict`. |
| `OPS-01` | **P2** | Quality / Ops | Terdapat **0 file unit test (`*.spec.ts`)** di `src/modules/blog/`, dan aplikasi belum memiliki endpoint *health check* khusus (`/api/v1/health`) untuk probe liveness/readiness. | `src/modules/blog/`, `src/app.controller.ts:4-12` | Tambahkan suite unit test `*.spec.ts` (lihat [Panduan Testing](../50-guides/testing.md)) serta endpoint liveness/readiness yang mengecek konektivitas `BlogPrismaService`. |
| `DX-01` | **P3** | Config Hygiene | `JwtAuthGuard` dan `AuthModule` menyediakan fallback hardcoded `'larisin-default-jwt-secret-2026'` dan variabel `JWT_SECRET` belum terdokumentasi di `.env.example`. | `src/modules/auth/jwt-auth.guard.ts:47-48`, `src/modules/auth/auth.module.ts:30-31` | Wajibkan `JWT_SECRET` di `.env.example` dan lempar error saat bootstrap jika `NODE_ENV=production` tanpa secret eksplisit. |
| `DX-02` | **P3** | Concurrency | Cek duplikasi `slug`/`name` manual (*check-then-act*) di `BlogService` dan `CategoriesService` tidak menangkap error Prisma `P2002` saat request paralel (*TOCTOU race*), menghasilkan `500` alih-alih `409`. | `src/modules/blog/service/blog.service.ts:102,114`, `service/categories.service.ts:24,32` | Tangkap `PrismaClientKnownRequestError` kode `P2002` dan petakan ke `ConflictAppException` (`409 CONFLICT`). |
| `OBS-01` | **P3** | Observability | 5 event domain (`article.created`, `article.published`, `article.updated`, `article.deleted`, `article.viewed`) dipancarkan via `EventEmitter2` namun belum memiliki subscriber aktif di modul mana pun. | `src/modules/blog/service/blog.service.ts:56,106-107,120,128` | Daftarkan listener untuk revalidasi ISR cache, audit log editorial, atau sinkronisasi indeks pencarian. |
| `DATA-03` | **P3** | Seed Consistency | Di `seed-blog.ts`: (a) `art_001` mereferensikan tag `btag_review` yang tidak ada di `DEV_BLOG_TAGS` sehingga diam-diam dilewati; (b) 23/25 artikel memakai `authorId` `usr_vendor_*`; (c) semua 25 artikel punya `publishedAt` identik `2026-08-01`. | `scripts/seed/seed-blog.ts:72-99,729,747,758-775` | Tambahkan `btag_review` ke `DEV_BLOG_TAGS`, gunakan tanggal `publishedAt` bertingkat, dan dokumentasikan pemetaan author demo. |
| `DX-03` | **P3** | API Consistency | `BlogService.create()` tidak auto-generate `slug` dari `title` atau auto-hitung `readingTime` (default `1`), dan response `BlogMediaController` masih memakai bentuk legacy `{ data: uploadResult }` alih-alih canonical `UploadedMediaResult`. | `src/modules/blog/service/blog.service.ts:105`, `controller/blog-media.controller.ts:11-33`, `file-uploader.service.ts:146-154,209` | Seragamkan response media melalui `uploadWithPolicy()` dan pertimbangkan helper `calculateReadingTime(content)` di backend. |

## Referensi Terkait

- [Katalog Izin & Matriks 17 Route](./permission-catalog.md)
- [Privasi Data (UU PDP), Observabilitas & Runbook Produksi](./data-privacy-and-operations.md)
- [Resep Hardening Endpoint & Sanitasi](../50-guides/protecting-a-blog-endpoint.md)
- [12 Kesalahan Fatal yang Harus Dihindari](../50-guides/common-pitfalls.md)
- [Audit Baseline Keamanan & Query 2026](../99-history/2026-blog-security-and-query-audit-baseline.md)
