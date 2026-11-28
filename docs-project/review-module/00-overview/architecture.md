---
title: Arsitektur Review Module (Verified Purchase & Dual Rating Engine)
module: review-module
doc_type: explanation
status: stable
owner: "@team-review"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/review/review.module.ts
  - src/modules/review/service/review.service.ts
  - src/modules/review/service/comment.service.ts
  - src/modules/review/service/review.listener.ts
  - src/modules/review/service/review.scheduler.ts
  - src/modules/review/controller/review.controller.ts
  - src/modules/review/controller/review-media.controller.ts
  - src/modules/review/controller/comment.controller.ts
  - src/modules/review/controller/admin.review.controller.ts
  - src/core/interceptors/ResponseInterceptor.ts
---

# Arsitektur Review Module (Verified Purchase & Dual Rating Engine)

Dokumen ini menjelaskan **gambaran besar (*mental model*)**, struktur komponen internal, pipeline HTTP, matriks komunikasi lintas modul, serta batas ketahanan kegagalan (*failure-mode boundaries*) dari `ReviewModule` agar mudah dipahami oleh *junior developer* maupun *senior engineer*.

---

## 1. Mental Model untuk Junior Developer

Bayangkan **Review Module** sebagai **"Sistem Reputasi & Bukti Belanja Terverifikasi"** pada marketplace multi-toko. Lima prinsip inti berikut menjelaskan cara kerjanya:

1. **Hanya Pembeli Terverifikasi (*Verified Purchase*) + *Self-Healing***: Pembeli tidak bisa asal mengirim ulasan produk. Ketika pesanan selesai (`suborder.completed`), `ReviewListener` membuat baris `ReviewEligibility` berlaku **30 hari**. Jika event sempat terlewat, `ReviewService` otomatis melakukan *self-healing* dengan menanyakan langsung ke `OrderModule` melalui `ORDER_CONTRACT`.
2. **Dua Metrik Rating — Jujur di UI, Adil di Ranking**:
   - **`averageRating` (Arithmetic Mean)**: Rata-rata murni untuk ditampilkan ke pengguna agar 100% sesuai perhitungan manual mata pembeli.
   - **`bayesianScore` (`C=10, m=4.2`)**: Skor berbobot untuk pengurutan/peringkat internal agar produk dengan 1 ulasan 5★ tidak langsung mengalahkan produk dengan 200 ulasan 4.9★.
   - Sistem **tidak pernah** memberi *auto-5-star rating* jika pembeli tidak mengulas; jumlah terjual (`totalSold`) selalu dipisahkan dari jumlah ulasan (`reviewCount`).
3. **Alur Media *Review-First* via File Gateway**: Pada implementasi monolith saat ini, frontend membuat ulasan dulu (`POST /reviews`) untuk memperoleh `reviewId`, lalu mengunggah foto dan video multipart 4-langkah ke `POST /reviews/:reviewId/media/*` yang diteruskan melalui `FileUploaderService` (`REVIEW_FILE_GATEWAY_TOKEN`) ke File Gateway (:8001).
4. **Zero Redis Caching di Monolith**: Tidak seperti rancangan era microservice lama, `ReviewModule` **tidak memakai Redis** untuk menyimpan cache rating atau ulasan (sengaja dihapus saat migrasi monolith). Seluruh pembacaan `GET /reviews` langsung mengakses PostgreSQL `larisin_reviews` dan mengambil nama/avatar pengulas dari `USER_CONTRACT`.
5. **Sinkronisasi Event In-Process & 3 `@Cron` Scheduler**: Pembaruan skor dipropagasikan secara aktif ke `ProductCatalogModule` melalui `EventEmitter2` (`review.rating.updated`). Sementara itu, `ReviewScheduler` mengelola pembersihan sesi video, kedaluwarsa kelayakan, dan `sendReviewReminders` (D+3/D+14/D+25) yang saat ini **hanya memancarkan event `review.reminder`** `[Orphan — Belum Ada Listener]` — sehingga pembeli **belum menerima notifikasi email/push pengingat** hari ini hingga `NotificationListener` disambungkan.

---

## 2. C4 Container Diagram

```mermaid
flowchart TB
    BUYER["Pembeli (B2C Storefront)"] -->|"HTTPS /api/v1/reviews*"| APP
    B2B["Penjual & Admin (Portal B2B)"] -->|"HTTPS /api/v1/reviews* & /admin/reviews*"| APP

    subgraph APP ["Larisin Monolith (NestJS 12 Fastify, @fastify/multipart 50MB, PORT=8010)"]
        REV["ReviewModule<br/>(12 files, 4 controllers, 18 routes, 3 crons)"]
        ORD["OrderModule<br/>(ORDER_CONTRACT)"]
        USR["UserModule<br/>(USER_CONTRACT)"]
        CAT["ProductCatalogModule<br/>(ProductEventListener)"]
        NOTIF["NotificationModule<br/>(Belum ada listener review)"]
        AUTH["AuthModule<br/>(JwtAuthGuard)"]
    end

    ORD -->|"Event: suborder.completed"| REV
    REV -->|"Sync: ORDER_CONTRACT (Self-Healing)"| ORD
    REV -->|"Sync: USER_CONTRACT.getUser"| USR
    REV -->|"Event: review.rating.updated"| CAT
    REV -.->|"Orphan Events: review.created, review.reminder"| NOTIF
    REV -->|"Auth"| AUTH
    REV -->|"Prisma 7 (@prisma/adapter-pg)"| PG[("PostgreSQL 16<br/>DB: larisin_reviews")]
    REV -->|"REVIEW_FILE_GATEWAY_TOKEN"| FG["File Gateway :8001<br/>(MinIO & WebP Engine)"]
    APP -->|"Shared ApiRateLimitGuard"| REDIS[("Redis DB 0<br/>Rate Limiter Only")]
```

---

## 3. C4 Component Diagram (`src/modules/review/`)

```mermaid
flowchart LR
    subgraph Inbound ["Inbound Controllers & Contract"]
        RC["ReviewController<br/>(8 routes: Buyer & Public)"]
        RMC["ReviewMediaController<br/>(6 routes: Photo & Video Multipart)"]
        CC["CommentController<br/>(2 routes: Add & Soft-Delete)"]
        ARC["AdminReviewController<br/>(2 routes: List & Update Status)"]
        RCI["ReviewContractImpl<br/>(REVIEW_CONTRACT — 0 callers)"]
    end

    subgraph Core ["Services, Listener & Scheduler"]
        RS["ReviewService<br/>(Eligibility, CRUD, Vote, Rating Engine)"]
        CS["CommentService<br/>(1-Level Threading & Soft-Delete)"]
        RL["ReviewListener<br/>(@OnEvent suborder.completed)"]
        SCH["ReviewScheduler<br/>(3 @Cron Jobs)"]
    end

    subgraph Infra ["Persistence, Contracts & Gateway"]
        PRISMA["ReviewPrismaService<br/>(larisin_reviews)"]
        FUS["FileUploaderService<br/>(REVIEW_FILE_GATEWAY_TOKEN)"]
        EE["EventEmitter2"]
        OC["@Optional() ORDER_CONTRACT"]
        UC["USER_CONTRACT"]
    end

    RC --> RS
    RMC --> PRISMA
    RMC --> FUS
    CC --> CS
    ARC --> PRISMA
    RCI --> PRISMA

    RS --> PRISMA
    RS --> OC
    RS --> UC
    RS --> EE
    CS --> PRISMA
    RL --> PRISMA
    SCH --> PRISMA
    SCH --> FUS
    SCH --> EE
```

> [!WARNING] Implementation Note
> Perhatikan dua pelanggaran *Separation of Concerns* pada kode aktual di atas:
> 1. **`AdminReviewController`** langsung menyuntik `ReviewPrismaService` (`this.prisma.review.update(...)`) melewati `ReviewService`, sehingga perubahan status `HIDDEN`/`DELETED` **tidak pernah** memanggil `recalculateProductAggregate()` maupun memancarkan `review.rating.updated`.
> 2. **`ReviewMediaController`** juga langsung menyuntik `ReviewPrismaService` untuk validasi kepemilikan dan pencatatan `ReviewMedia`/`VideoUploadSession` tanpa melalui lapisan service domain terpisah.

---

## 4. Siklus Hidup Request (HTTP Pipeline)

1. **Fastify Multipart & Global Prefix**: `src/main.ts` mendaftarkan `@fastify/multipart` dengan batas global **50 MB** (`50 * 1024 * 1024` bytes) dan prefix `/api/v1`.
2. **Global Rate Limiting (`ApiRateLimitGuard`)**: Berjalan di level `APP_GUARD` *sebelum* `JwtAuthGuard` sehingga berbasis IP (`ratelimit:api:{tier}:ip:{clientIp}`):
   - Operasi tulis (`POST`/`PATCH`/`PUT`/`DELETE` pada `/reviews*` & `/admin/reviews*`) masuk tier **`mutation`** (**90 req / 60 detik**).
   - Operasi baca (`GET`) masuk tier **`public_read`** (**240 req / 60 detik**).
   - `MediaUploadRateLimiter` (15 req/menit/user) **belum terpasang** pada `ReviewMediaController`.
3. **Authentication & ValidationPipe**:
   - Endpoint publik: hanya `GET /api/v1/reviews` dan `GET /api/v1/reviews/product/:productId`.
   - 16 endpoint sisanya memakai `JwtAuthGuard` (dengan cek kepemilikan `review.userId === req.user.userId` atau cek inline `req.user.primaryRole !== 'ADMIN'` pada admin).
   - `ValidationPipe({ whitelist: true, transform: true })` hanya efektif pada `PATCH /reviews/:id` (`UpdateReviewDto`), karena `POST /reviews`, `CommentController`, dan `ReviewMediaController` saat ini memakai `@Body() body: any` atau tipe inline tanpa kelas DTO.
4. **Standardized Response Envelope (`ResponseInterceptor` & `GlobalExceptionFilter`)**:
   - Khusus respons paginasi `getProductReviews()`, `ResponseInterceptor.ts` (baris 118–138) mendeteksi properti `aggregate` dan meneruskannya ke `meta.aggregate` sekaligus membuang kunci duplikat `reviews`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": [ /* daftar ulasan */ ],
  "error": null,
  "meta": {
    "total": 45,
    "page": 1,
    "limit": 10,
    "totalPages": 5,
    "aggregate": {
      "averageRating": 4.9,
      "bayesianRating": 4.77,
      "totalReviews": 45,
      "distribution": { "1": 0, "2": 0, "3": 0, "4": 3, "5": 42 }
    },
    "timestamp": "2026-11-24T10:00:00.000Z",
    "path": "/api/v1/reviews?productId=prd_v1_001",
    "requestId": "req-uuid",
    "durationMs": 28
  }
}
```

---

## 5. Matriks Komunikasi Lintas Modul

| Arah | Mekanisme | Simbol / Nama | Pemanggil / Tujuan | Status Aktual |
|---|---|---|---|---|
| **Exported Sync** | In-Process Contract | `REVIEW_CONTRACT.getProductRatingAggregate(productId)` | — | **Unused (0 callers)** |
| **Consumed Sync** | In-Process Contract | `USER_CONTRACT.getUser(userId)` | `ReviewService.getProductReviews()` | **Aktif** (N+1 per ulasan) |
| **Consumed Sync** | In-Process Contract | `@Optional() ORDER_CONTRACT` (`getCompletedSubOrderItemsForUser`, `verifyCompletedSubOrderItem`) | `ReviewService` (Self-Healing Eligibility) | **Aktif** |
| **Emitted Async** | `EventEmitter2` | `review.rating.updated` | `ProductCatalogModule` (`ProductEventListener`) | **Aktif** (memperbarui `Product.{ rating, ratingScore, reviewCount }`) |
| **Emitted Async** | `EventEmitter2` | `review.created` | — | **Orphan (0 listeners)** |
| **Emitted Async** | `EventEmitter2` | `review.reminder` | — | **Orphan (0 listeners)** |
| **Listened Async** | `EventEmitter2` | `suborder.completed` | Dari `OrderModule` (`ParentOrderService`) → `ReviewListener` | **Aktif** |
| **External HTTP** | `FileGatewayAdapter` | `POST /files/upload`, `/files/video/multipart/*` | File Gateway (`:8001`, token `REVIEW_FILE_GATEWAY_TOKEN`) | **Aktif** |

---

## 6. Batas Kegagalan & Resiliensi (*Failure-Mode Boundaries*)

| Skenario Gangguan | Perilaku Aktual Sistem | Mitigasi Operasional |
|---|---|---|
| **Event `suborder.completed` Terlewat** | Baris `ReviewEligibility` tidak terbuat saat pesanan selesai. | `GET /reviews/eligibility` dan `POST /reviews` menjalankan *Self-Healing* via `ORDER_CONTRACT` secara otomatis. |
| **File Gateway Timeout / Gagal Saat Unggah Media** | Ulasan teks tetap tersimpan (karena alur *review-first*); unggah media gagal dan melempar raw `BadRequestException` / `InternalServerErrorException`. | Frontend menerapkan *Non-Destructive Post-Submit Recovery* (tombol *"Coba Unggah Ulang Media"* tanpa membuat ulasan ganda). |
| **MinIO Memblokir Header CORS `ETag` pada Direct PUT** | Browser gagal membaca `ETag` saat unggah chunk video langsung ke presigned URL. | Frontend fallback ke proxy monolith `POST /reviews/:reviewId/media/video/part`. |
| **Rollback `$transaction` Setelah `recalculateProductAggregate`** | Karena `eventEmitter.emit('review.rating.updated')` dipanggil *di dalam* `$transaction` sebelum commit, `ProductCatalogModule` berisiko menerima skor hantu (*phantom event*). | Jalankan [Runbook Pemulihan Drift Rating](../40-security/data-privacy-and-operations.md) jika skor katalog menyimpang. |
| **Lonjakan Traffic `GET /reviews?limit=500`** | Tanpa batas `limit`, setiap ulasan menembak 1 query ke `larisin_users` (N+1) yang hanya memiliki pool kecil (`DB_POOL_MAX_USER=3`). | Terapkan rate limit di Cloudflare/Edge & ikuti [Runbook Mitigasi N+1](../40-security/data-privacy-and-operations.md). |
