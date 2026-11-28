---
title: "Security Controls & Technical Debt Backlog (review-module)"
module: review-module
doc_type: reference
status: stable
owner: "@team-review"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/review/review.module.ts
  - src/modules/review/controller/review.controller.ts
  - src/modules/review/controller/review-media.controller.ts
  - src/modules/review/controller/comment.controller.ts
  - src/modules/review/controller/admin.review.controller.ts
  - src/modules/review/service/review.service.ts
  - src/modules/review/service/comment.service.ts
  - src/modules/review/service/review.scheduler.ts
  - src/modules/order/contract/order-contract.impl.ts
  - src/core/security/api-rate-limit.guard.ts
  - src/core/infrastructure/file-gateway/file-gateway.module.ts
  - src/core/infrastructure/file-gateway/file-uploader.service.ts
  - src/core/infrastructure/file-gateway/media-upload.policy.ts
  - src/core/infrastructure/file-gateway/media-upload-rate-limiter.service.ts
  - src/prisma/review/schema.prisma
  - src/main.ts
---

# Security Controls & Technical Debt Backlog

Dokumen ini memetakan lapisan kontrol keamanan (*Defense-in-Depth*) yang saat ini melindungi `review-module`, celah keamanan yang terverifikasi langsung dari kode sumber, serta **Backlog Keamanan & Technical Debt Terprioritas (P0–P3 — seluruh 22 temuan terverifikasi)**.

---

## Arsitektur Defense-in-Depth (As-Is vs Target)

```mermaid
flowchart LR
    Client["Client Request (B2C / Seller / Admin)"] --> RL["Layer 1: Global ApiRateLimitGuard (Redis / In-Memory)"]
    RL --> Auth["Layer 2: JwtAuthGuard (Bearer / HttpOnly Cookie + Audience)"]
    Auth --> RBAC["Layer 3: Ownership & Role Check (Target: PermissionsGuard)"]
    RBAC --> Input["Layer 4: ValidationPipe (DTO) & Magic Bytes Check"]
    Input --> Domain["Layer 5: Verified-Purchase ORDER_CONTRACT & Tx Lock"]
    Domain --> Storage["Layer 6: FileGatewayModule (REVIEW_FILE_GATEWAY_TOKEN)"]
```

---

## Lapisan Kontrol Keamanan Utama

### 1. Verified-Purchase Eligibility via `ORDER_CONTRACT` (Anti-Fake Review)

Ulasan palsu (*review bombing* dan *brushing*) dicegah dengan mewajibkan bukti transaksi selesai sebelum `Review` boleh dibuat:

- **Jalur utama (Event-driven):** Saat `suborder.completed` dipancarkan oleh `order-module`, `ReviewListener` membuat entri `ReviewEligibility` (`status: PENDING`, `expiresAt: +30 hari`) dengan unique key `@@unique([userId, subOrderId, productId])` (`src/prisma/review/schema.prisma:30`).
- **Jalur Zero-Trust Self-Healing:** Jika event sempat tertunda atau data berasal dari seeding, `ReviewService.createReview()` (`src/modules/review/service/review.service.ts:224-258`) memanggil `this.orderContract.verifyCompletedSubOrderItem(userId, subOrderId, productId)`.
- **Verifikasi otoritatif di `OrderContractImpl`** (`src/modules/order/contract/order-contract.impl.ts:41-76`):
  1. Memeriksa bahwa `subOrder` benar-benar ada di database `larisin_orders`.
  2. Memastikan `subOrder.userId === userId || subOrder.parentOrder?.userId === userId`.
  3. Memastikan `subOrder.status === 'COMPLETED'`.
  4. Memastikan `productId` benar-benar termasuk dalam `subOrder.items`.
- **Fail-closed:** Jika `eligibility` tetap tidak ditemukan atau `eligibility.userId !== userId`, server melempar `ForbiddenAppException` (HTTP `403`, `ErrorCode.FORBIDDEN`). Unique constraint `Review.eligibilityId @unique` mencegah pengiriman ulasan ganda untuk item pesanan yang sama.

### 2. Rate Limiting (`ApiRateLimitGuard` vs `MediaUploadRateLimiter`)

`ApiRateLimitGuard` (`src/core/security/api-rate-limit.guard.ts`) terdaftar global melalui `APP_GUARD` di `src/app.module.ts:47-50` dengan penyimpanan utama Redis (`INCR` + `EXPIRE`) dan fallback in-memory terbatas (`FALLBACK_MAX_KEYS = 20_000`, FIFO eviction — tidak pernah *fail-open* saat Redis restart).

| Tier Rate Limit | Klasifikasi Endpoint `review-module` | Default Quota | Env Override | Header Respons |
| :--- | :--- | :--- | :--- | :--- |
| `mutation` | Seluruh `POST`, `PATCH`, `PUT`, `DELETE` pada `/api/v1/reviews/*` dan `/api/v1/admin/reviews/*` | **90 req / 60 detik** | `API_RATE_LIMIT_MUTATION_MAX`, `API_RATE_LIMIT_WINDOW_SEC` | `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset`, `Retry-After` (saat `429`) |
| `public_read` | Seluruh `GET` pada `/api/v1/reviews/*` dan `/api/v1/admin/reviews` | **240 req / 60 detik** | `API_RATE_LIMIT_PUBLIC_READ_MAX`, `API_RATE_LIMIT_WINDOW_SEC` | `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset`, `Retry-After` (saat `429`) |
| `MediaUploadRateLimiter` | **BELUM TERPASANG di `ReviewMediaController`** (target: semua endpoint upload foto & video) | **15 upload / 60 detik per `userId`** (`ratelimit:media-upload:<userId>`) | Hardcoded di `media-upload-rate-limiter.service.ts:6-7` | `429 RATE_LIMIT_EXCEEDED` + `Retry-After` |

> [!WARNING] Implementation Note
> Karena `ApiRateLimitGuard` berjalan sebagai global `APP_GUARD` **sebelum** route-level `JwtAuthGuard`, `request.user` belum terisi saat `ApiRateLimitGuard` dieksekusi (`src/core/security/api-rate-limit.guard.ts:180-186`). Akibatnya, kuota `mutation` dan `public_read` diikat ke **IP klien terpercaya** (`ratelimit:api:<tier>:ip:<clientIp>`), bukan `userId`. Tanpa `MediaUploadRateLimiter` di dalam controller, penyerang di belakang rotasi IP atau pengguna dengan akun terautentikasi dapat membanjiri storage File Gateway hingga 90 upload/menit per IP.

### 3. Isolasi Kredensial File Gateway (`REVIEW_FILE_GATEWAY_TOKEN`) & Caveat Fallback

`ReviewModule` mendaftarkan koneksi File Gateway melalui:

```typescript
// src/modules/review/review.module.ts:25
FileGatewayModule.register('REVIEW_FILE_GATEWAY_TOKEN')
```

Namun, inspeksi terhadap `src/core/infrastructure/file-gateway/file-gateway.module.ts:22-25` mengungkap perilaku *silent cross-module fallback*:

```typescript
const token =
  configService.get<string>(tokenEnvKey) ||
  configService.get<string>('CHAT_FILE_GATEWAY_TOKEN') ||
  configService.get<string>('PRODUCT_FILE_GATEWAY_TOKEN');
```

> [!WARNING] Implementation Note
> Jika `REVIEW_FILE_GATEWAY_TOKEN` lupa diisi di `.env` (atau bernilai string kosong), `FileGatewayModule` **tidak akan melempar error saat startup**, melainkan diam-diam meminjam `CHAT_FILE_GATEWAY_TOKEN` atau `PRODUCT_FILE_GATEWAY_TOKEN`. Di lingkungan produksi, ini merusak isolasi bucket/audit-trail dan memperluas *blast radius* jika token modul lain dicabut atau dirotasi. Pastikan `REVIEW_FILE_GATEWAY_TOKEN` selalu diisi dengan token unik khusus `review-module`.

### 4. Celah Keamanan Upload Media (SVG Stored XSS & Tanpa Magic Bytes)

Perbandingan antara jalur upload legacy yang saat ini dipakai `ReviewMediaController` dengan jalur modern yang sudah tersedia di `FileUploaderService`:

| Aspek Keamanan | Aktual: `uploadImageFromRequest()` (`review-media.controller.ts:42`) | Target: `uploadWithPolicy()` (`file-uploader.service.ts:33`) |
| :--- | :--- | :--- |
| Validasi MIME Header | Hanya `data.mimetype.startsWith('image/')` — **mengizinkan `image/svg+xml`** (Stored XSS) | Whitelist ketat `['image/jpeg', 'image/png', 'image/webp']` |
| Verifikasi Magic Bytes | **Tidak ada** (file HTML/JS dapat menyamar sebagai `.jpg`) | `verifyFileMagicBytes()` memeriksa header biner (JPEG `FF D8 FF`, PNG `89 50 4E 47`, WEBP `RIFF..WEBP`) |
| Batas Ukuran File | **Tidak ditentukan** → jatuh ke batas global Fastify **50 MB** (`src/main.ts:28`) | Stream limit Fastify eksplisit (misal `5 MB`) + error `413 MEDIA_TOO_LARGE` |
| Anti-Decompression Bomb | **Tidak ada** | `parseImageDimensions()` menolak dimensi `> 4096x4096 px` |
| Sanitasi Nama File | Raw `data.filename` dikirim langsung ke File Gateway | Sanitasi regex `[^\w.-]+` + batas 120 karakter |
| Rate Limit per User | **Tidak ada** (`MediaUploadRateLimiter` belum diinjeksi) | `mediaUploadRateLimiter.enforce(req.user.userId)` (15 req/60s) |

### 5. Ketiadaan `CreateReviewDto` & Bypass `ValidationPipe`

`src/main.ts:97` sudah memasang global `ValidationPipe({ whitelist: true, transform: true })`. Namun, `ReviewController.createReview()` (`src/modules/review/controller/review.controller.ts:56`) mendeklarasikan `@Body() body: any` sehingga NestJS `ValidationPipe` sama sekali tidak memvalidasi payload. Dampaknya diperburuk oleh `ReviewService.createReview()` baris 295:

```typescript
rating: Number(rating) || 5, // rating=0 atau "abc" -> 5; rating=999 atau -10 -> lolos ke DB!
```

Hal serupa juga terjadi pada `CommentController.addComment()` (`comment.controller.ts:23`) dan 3 endpoint video di `ReviewMediaController` (`review-media.controller.ts:76,219,252`) yang memakai tipe inline TypeScript (hilang saat kompilasi ke JavaScript).

---

## Backlog Keamanan & Technical Debt Terprioritas (P0–P3 — 22 Temuan Terverifikasi)

Seluruh 22 temuan di bawah ini diverifikasi langsung terhadap kode sumber `larisin-monolith` pada `2026-11-24`.

| ID | Prioritas | Kategori | Ringkasan Temuan | Lokasi Kode (File & Baris) | Rekomendasi Remediasi |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **P0-01** | **P0** | AuthZ / Lockout | `AdminReviewController` mengecek `req.user.primaryRole !== 'ADMIN'`, mengunci seluruh 5 akun `SUPER_ADMIN` yang di-seed (`403 Forbidden`). | `src/modules/review/controller/admin.review.controller.ts:33,69` | Ganti pengecekan inline dengan `PermissionsGuard` + `@RequirePermissions({ action: 'review:read' })` / `review:moderate` atau helper `isPlatformAdminOrStaff()`. |
| **P0-02** | **P0** | Data Integrity | `AdminReviewController.updateStatus()` mengubah `review.status` langsung via Prisma tanpa memanggil `recalculateProductAggregate()` & tanpa emit `review.rating.updated`, menyebabkan drift rating di `larisin_products`. | `src/modules/review/controller/admin.review.controller.ts:85-88` | Pindahkan logika moderasi ke `ReviewService.moderateReviewStatus()` dalam `$transaction`, hitung ulang aggregate, lalu emit `review.rating.updated` pasca-commit. |
| **P0-03** | **P0** | AuthZ / Spoofing | `CommentController.addComment()` mengecek `primaryRole === 'VENDOR'` (padahal JWT berisi `VENDOR_OWNER`/`VENDOR_STAFF`) sehingga balasan penjual tercatat sebagai `BUYER`, serta tidak memverifikasi kepemilikan `review.shopId`. | `src/modules/review/controller/comment.controller.ts:27-32` | Verifikasi `req.user.tenant_permissions?.[review.shopId]` untuk menetapkan role `SELLER`, dan gunakan `isPlatformAdminOrStaff()` untuk role `ADMIN`. |
| **P0-04** | **P0** | AuthZ / Lockout | `CommentController.deleteComment()` meneruskan `req.user.role` (selalu `undefined` di `SessionClaims`) sehingga admin selalu gagal menghapus komentar melanggar; `CommentService` juga melempar HTTP 400 (`BadRequestAppException`) dengan `ErrorCode.FORBIDDEN`. | `src/modules/review/controller/comment.controller.ts:46`; `src/modules/review/service/comment.service.ts:76-82` | Teruskan `isPlatformAdminOrStaff(req.user.primaryRole, req.user.global_permissions)` ke `CommentService`, dan ganti menjadi `ForbiddenAppException` (HTTP 403). |
| **P0-05** | **P0** | Security / XSS | `uploadPhoto()` memakai `uploadImageFromRequest()` legacy yang menerima `image/svg+xml` (Stored XSS), tanpa cek magic bytes, tanpa batas dimensi, dan membolehkan file hingga 50 MB. | `src/modules/review/controller/review-media.controller.ts:42-45`; `src/core/infrastructure/file-gateway/file-uploader.service.ts:160-210` | Migrasi ke `uploaderService.uploadWithPolicy()` dengan whitelist `['image/jpeg', 'image/png', 'image/webp']`, `maxFileSizeBytes: 5 * 1024 * 1024`, `maxDimensionPx: 4096`. |
| **P0-06** | **P0** | Input Validation | Tidak ada `CreateReviewDto` (`@Body() body: any`) dan `rating: Number(rating) || 5` menerima rating ilegal (`-5`, `999`, `3.7`, `0` → `5`) tanpa error `400`. | `src/modules/review/controller/review.controller.ts:56`; `src/modules/review/service/review.service.ts:295` | Buat `CreateReviewDto` dengan `@IsInt()`, `@Min(1)`, `@Max(5)`, `@MaxLength(150)` (`title`), `@MaxLength(1000)` (`content`), dan validasi array `media`. |
| **P1-01** | **P1** | Privacy / UU PDP | `GET /api/v1/reviews/:id` mengembalikan `userId` dan `subOrderId` secara mentah untuk ulasan `isAnonymous: true` kepada pengguna mana pun yang login, dan tetap menampilkan ulasan berstatus `HIDDEN`/`DELETED`. | `src/modules/review/service/review.service.ts:434-502` | Samarkan `userId: '***'` dan hapus `subOrderId` jika `review.isAnonymous && review.userId !== userId`; tolak akses `404` untuk status non-`PUBLISHED` kecuali pemilik/admin. |
| **P1-02** | **P1** | Abuse / DoS | `ReviewMediaController` tidak menginjeksi `MediaUploadRateLimiter` (15 req/60s per user), tidak membatasi jumlah foto/video per ulasan, dan tidak membatasi `fileSize` video pada `initiateVideoUpload`. | `src/modules/review/controller/review-media.controller.ts:22-25,74-105` | Injeksi `MediaUploadRateLimiter.enforce(req.user.userId)`, batasi maks 5 foto + 1 video per ulasan, dan validasi `fileSize <= 50 * 1024 * 1024`. |
| **P1-03** | **P1** | Concurrency | TOCTOU race condition di `updateReview()`: `editCount >= 1` dicek di luar `$transaction`, memungkinkan double-edit lewat 2 request `PATCH` paralel. | `src/modules/review/service/review.service.ts:505-541,594-606` | Pindahkan pengecekan ke dalam `$transaction` menggunakan conditional `updateMany({ where: { id, userId, editCount: 0, editableUntil: { gt: now } } })` dan cek `count === 1`. |
| **P1-04** | **P1** | Availability / DoS | `GET /reviews` dan `GET /reviews/product/:productId` tidak memberi batas atas `limit` dan menjalankan N+1 `userContract.getUser()` via `Promise.all()`, berisiko menghabiskan pool `larisin_users` (`DB_POOL_MAX_USER=3`). | `src/modules/review/controller/review.controller.ts:90,121`; `src/modules/review/service/review.service.ts:692-722` | Clamp `limit = Math.min(Math.max(1, limit), 50)` dan tambahkan batch method `getUsersByIds(ids)` pada `IUserContract`. |
| **P1-05** | **P1** | Governance / RBAC | 0 permission `review:*` di `scripts/seed/seed-user.ts`; `PermissionsGuard` belum diterapkan di controller mana pun pada `review-module`. | `scripts/seed/seed-user.ts:1899-1961`; `src/modules/review/controller/*.ts` | Seed `review:read`, `review:moderate` (Global) dan `review:read`, `review:reply` (Tenant) lalu pasang `PermissionsGuard`. |
| **P1-06** | **P1** | Privacy / Storage | `DELETE /reviews/:reviewId/media/:mediaId` dan `updateReview(mediaToRemove)` hanya menghapus baris DB tanpa memanggil `fileStorage.deleteFile(fileId)` di File Gateway. | `src/modules/review/controller/review-media.controller.ts:407-411`; `src/modules/review/service/review.service.ts:573-580` | Panggil `fileStorage.deleteFile(media.fileId)` (dengan proteksi error/retry queue) saat media dihapus oleh user atau moderasi. |
| **P1-07** | **P1** | Data Integrity | `recalculateProductAggregate()` memancarkan event `review.rating.updated` di dalam blok `$transaction` sebelum commit. Rollback transaksi akan meninggalkan data rating hantu di `larisin_products`. | `src/modules/review/service/review.service.ts:319-322,388-401,608-613` | Kembalikan hasil kalkulasi aggregate dari `$transaction` dan panggil `eventEmitter.emit('review.rating.updated', ...)` **setelah** `$transaction` selesai commit. |
| **P2-01** | **P2** | Logic Bug | `getProductReviews()` mengambil `comments` tanpa filter `parentId: null`, sehingga balasan muncul ganda (di root `comments[]` dan di dalam `replies[]`). | `src/modules/review/service/review.service.ts:680-683` | Tambahkan `parentId: null` pada `where` relasi `comments` (`where: { isDeleted: false, parentId: null }`). |
| **P2-02** | **P2** | Event Drift | Event `review.created` dan `review.reminder` dipancarkan tetapi tidak memiliki listener di `NotificationListener`, meski `NotificationType` (`REVIEW_RECEIVED`, `REVIEW_REMINDER_D3/D14/D25`) sudah ada di schema. | `src/modules/review/service/review.service.ts:327-334`; `src/modules/review/service/review.scheduler.ts:53-58`; `src/modules/notification/service/notification.listener.ts` | Tambahkan handler `@OnEvent('review.created')` dan `@OnEvent('review.reminder')` di `NotificationListener` serta lengkapi payload dengan `productName`. |
| **P2-03** | **P2** | Secret Isolation | `FileGatewayModule.register()` diam-diam fallback ke `CHAT_FILE_GATEWAY_TOKEN` lalu `PRODUCT_FILE_GATEWAY_TOKEN` jika `REVIEW_FILE_GATEWAY_TOKEN` kosong. | `src/core/infrastructure/file-gateway/file-gateway.module.ts:22-25` | Enforce strict fail-fast di `NODE_ENV=production` agar modul tidak pernah meminjam token modul lain secara diam-diam. |
| **P2-04** | **P2** | Input Security | `updateReview()` menerima URL eksternal arbitrary di `mediaToAdd` dan mengisi `fileId: 'N/A'`, membuka celah hotlinking konten berbahaya/tracking pixel dan menyulitkan penghapusan fisik. | `src/modules/review/service/review.service.ts:583-592` | Hapus penyisipan URL mentah atau validasi host URL harus cocok dengan origin `FILE_GATEWAY_BASE_URL` / referensi `ReviewMedia` yang valid. |
| **P2-05** | **P2** | Input Validation | `AdminReviewController.getReviews()` tidak memvalidasi query `status` terhadap enum `ReviewStatus` (menyebabkan Prisma 500 error) dan tidak membatasi `limit`. | `src/modules/review/controller/admin.review.controller.ts:27-45` | Validasi `status` dengan enum `ReviewStatus` (`PUBLISHED`, `HIDDEN`, `DELETED`) dan clamp `limit` maks `100`. |
| **P2-06** | **P2** | Input Validation | `CommentController.addComment()` dan endpoint video di `ReviewMediaController` tidak memakai DTO class-validator (memakai inline TS type). | `src/modules/review/controller/comment.controller.ts:23`; `src/modules/review/controller/review-media.controller.ts:76,219,252` | Buat `CreateCommentDto`, `InitiateVideoDto`, `AbortVideoDto`, dan `CompleteVideoDto` dengan dekorator `class-validator`. |
| **P2-07** | **P2** | Scheduler Reliability | 3 `@Cron` job di `ReviewScheduler` tidak memakai Redis distributed lock, memuat semua record tanpa batching, dan memakai perbandingan kaku `daysSince === 3` (melewatkan reminder jika server downtime melewati tengah malam). | `src/modules/review/service/review.scheduler.ts:18-151` | Gunakan Redis `SET NX EX` lock per job, proses dalam batch (`take: 200`), dan ubah kondisi reminder menjadi `daysSince >= 3 && el.remindersSent === 0` (serta `>= 14`, `>= 25`). |
| **P3-01** | **P3** | Quality / Testing | Terdapat **0 file `*.spec.ts`** di `src/modules/review/`, sehingga regresi pada formula Bayesian, kebijakan edit, atau authZ tidak terdeteksi otomatis. | `src/modules/review/**` | Tambahkan unit test `node:test` minimal untuk rating engine, edit policy, comment nesting, dan authZ guard (lihat [Panduan Testing](../50-guides/testing.md)). |
| **P3-02** | **P3** | Schema & Code Hygiene | Kolom redundan `helpfulCount`/`notHelpfulCount`/`totalSold` tidak terpakai; `toggleHelpfulVote()` tidak memverifikasi eksistensi review atau mencegah self-vote; `sort=highest/lowest` diabaikan; seed menulis `comment.userId = shopId` & `bayesianScore = 0`; error admin membocorkan `{ role: undefined }`. | `src/prisma/review/schema.prisma:48-49,116`; `src/modules/review/service/review.service.ts:404-432`; `src/modules/review/controller/review.controller.ts:95,106-107`; `scripts/seed/seed-review.ts:211,226-249` | Bersihkan kolom mati via migrasi, validasi eksistensi & anti-self-vote di `toggleHelpfulVote()`, dukung sort `highest`/`lowest`, dan hitung `bayesianScore` pada `seed-review.ts`. |

---

## Dokumen Terkait

- [Permission Catalog & Authorization Audit](./permission-catalog.md)
- [Data Privacy (UU PDP) & Operations Runbooks](./data-privacy-and-operations.md)
- [Panduan Memproteksi Endpoint Review](../50-guides/protecting-a-review-endpoint.md)
- [Common Pitfalls & Anti-Patterns](../50-guides/common-pitfalls.md)
- [API Reference: Error Codes](../30-api-reference/error-codes.md)
