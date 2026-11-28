---
title: Pembuatan & Penyuntingan Ulasan (Create & Edit Review)
module: review-module
doc_type: explanation
status: stable
owner: "@team-review"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/review/controller/review.controller.ts
  - src/modules/review/service/review.service.ts
  - src/modules/review/dto/update-review.dto.ts
  - src/prisma/review/schema.prisma
  - src/core/interceptors/ResponseInterceptor.ts
---

# Pembuatan & Penyuntingan Ulasan (Create & Edit Review)

Dokumen ini menjelaskan siklus pembuatan ulasan baru (`POST /api/v1/reviews`) dengan pola **review-first** serta kebijakan penyuntingan ulasan industri e-commerce 2026 (`PATCH /api/v1/reviews/:id`) yang memberikan jendela edit 30 hari, kuota maksimal 1 kali edit, dukungan perubahan bintang/teks/media, dan penanda publik `isEdited` (`"Diubah"`), beserta catatan jujur atas seluruh *implementation gap* pada kode produksi saat ini.

---

## 1. Konteks, Aktor & Prakondisi

- **Tujuan Bisnis**: Memungkinkan pembeli terverifikasi membagikan penilaian (bintang 1–5), judul, teks pengalaman, opsi anonim, dan lampiran media secara transparan, serta memberi kesempatan satu kali perbaikan dalam 30 hari (misalnya setelah kendala produk diselesaikan penjual atau untuk melengkapi ulasan pemakaian jangka menengah) tanpa membuka celah manipulasi berulang.
- **Aktor Terlibat**:
  - **Customer (Pembeli Terautentikasi)**: Membuat ulasan baru untuk pesanan selesai dan menyunting ulasannya sendiri maksimal 1 kali dalam 30 hari.
  - **`ReviewController` & `ReviewService`**: Memvalidasi hak ulas, menyimpan ulasan beserta media inline, mengunci kuota edit, menghitung ulang agregat produk, dan memancarkan domain event.
  - **`ORDER_CONTRACT` (`OrderContractImpl`)**: Dipanggil sebagai *fallback self-healing* saat pembuatan ulasan jika baris `ReviewEligibility` belum ada di database.
  - **`ProductEventListener`**: Mendengarkan event `review.rating.updated` untuk menyinkronkan rating ke `ProductCatalogModule`.
- **Prakondisi**:
  - Pengguna terautentikasi via `JwtAuthGuard` (`req.user.userId`).
  - **Untuk Create (`POST /api/v1/reviews`)**: Memiliki `ReviewEligibility` berstatus `PENDING` dan `expiresAt >= now` (atau `SubOrder` sah berstatus `COMPLETED` yang dapat dipulihkan via `ORDER_CONTRACT`).
  - **Untuk Edit (`PATCH /api/v1/reviews/:id`)**: Ulasan eksisting dimiliki oleh `req.user.userId`, berada dalam jendela 30 hari (`editableUntil >= now`), dan belum pernah disunting (`editCount < 1`).

---

## 2. Diagram Alur (Sequence Diagram)

```mermaid
sequenceDiagram
    autonumber
    actor Buyer as Customer (Storefront B2C)
    participant Ctrl as ReviewController (JwtAuthGuard)
    participant Svc as ReviewService
    participant DB as ReviewPrismaService (PostgreSQL)
    participant Event as EventEmitter2

    Note over Buyer,Event: Fase 1 — Pembuatan Ulasan Baru (POST /api/v1/reviews, Review-First)
    Buyer->>Ctrl: POST /api/v1/reviews { eligibilityId/subOrderId, productId, rating, title?, content/body, isAnonymous?, media? }
    Ctrl->>Svc: createReview(req.user.userId, body)
    Svc->>DB: Validasi / Self-Heal ReviewEligibility (PENDING & belum expired)
    Svc->>DB: $transaction: review.create(+ media inline) → eligibility.update(REVIEWED)
    Svc->>DB: $transaction: recalculateProductAggregate(productId)
    Svc->>Event: emit("review.rating.updated") [di dalam $transaction]
    DB-->>Svc: Commit transaksi → newReview
    Svc->>Event: emit("review.created") [Orphan — Belum Ada Listener, setelah commit]
    Svc-->>Ctrl: newReview (include media)
    Ctrl-->>Buyer: 201 Created (review.id dipakai untuk upload foto/video susulan)

    Note over Buyer,Event: Fase 2 — Penyuntingan Ulasan (PATCH /api/v1/reviews/:id, 1x dalam 30 Hari)
    Buyer->>Ctrl: PATCH /api/v1/reviews/:id (UpdateReviewDto)
    Ctrl->>Svc: updateReview(req.user.userId, reviewId, dto)
    Svc->>DB: review.findUnique({ where: { id }, include: { media, eligibility } })
    Svc->>Svc: Cek ownership, editableUntil >= now, editCount < 1
    Svc->>DB: $transaction: deleteMany(mediaToRemove) → createMany(mediaToAdd)
    Svc->>DB: $transaction: review.update(isEdited: true, editCount + 1, lastEditedAt: now)
    opt ratingChanged === true
        Svc->>DB: $transaction: recalculateProductAggregate(productId)
        Svc->>Event: emit("review.rating.updated") [di dalam $transaction]
    end
    DB-->>Svc: Commit transaksi → updatedReview
    Svc-->>Ctrl: Mapped Review (canEdit: false, isEdited: true, editCount: 1)
    Ctrl-->>Buyer: 200 OK (ResponseInterceptor Envelope)
```

---

## 3. Tahapan Eksekusi & Aturan Bisnis

### 3.1 Pembuatan Ulasan (`POST /api/v1/reviews`)

1. **Ekstraksi Field Input**:
   - `ReviewController.createReview()` menerima `@Body() body: any` dan meneruskannya ke `ReviewService.createReview(userId, body)`.
   - Teks ulasan diambil dari `(data.content || data.body || '').trim()`.
   - Media inline opsional diambil dari `data.media || data.mediaUrls || []` dengan default `type: 'IMAGE'` dan `thumbnail: null`.
2. **Verifikasi & Self-Healing Hak Ulas**:
   - Lookup `ReviewEligibility` lewat `eligibilityId`, lalu fallback `(userId, subOrderId, productId)`, lalu fallback `ORDER_CONTRACT.verifyCompletedSubOrderItem()` (detail di [Hak Ulas & Self-Healing](./eligibility-and-self-healing.md)).
   - Menolak jika bukan milik `userId` (`403 FORBIDDEN`), `status !== 'PENDING'` (`400 BAD_REQUEST`), atau `expiresAt < now` (update *lazy* ke `EXPIRED` + `400 BAD_REQUEST`).
3. **Mutasi Atomik dalam `$transaction`**:
   - Membuat baris `Review` dengan `status: 'PUBLISHED'`, `isEdited: false`, `editCount: 0` (default DB), `editableUntil: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)`, serta `media.create` untuk media inline (bila dikirim).
   - Memperbarui `ReviewEligibility.status` dari `PENDING` menjadi `REVIEWED`.
   - Memanggil `recalculateProductAggregate(prisma, eligibility.productId)` untuk menyegarkan tabel `product_rating_aggregates` (dan memancarkan `review.rating.updated`).
4. **Emit Event Pasca-Transaksi**:
   - Memancarkan `review.created` `[Orphan — Belum Ada Listener]` dengan payload `{ reviewId, productId, userId, shopId, rating, timestamp }`.
5. **Pola Review-First vs Target Upload-First RFC**:
   - Saat ini, alur unggah foto/video (`POST /api/v1/reviews/:reviewId/media/photo` dan `video/*`) mewajibkan `reviewId` eksisting. Artinya, frontend **harus** membuat baris `Review` lebih dulu (`POST /api/v1/reviews`), baru mengunggah foto/video secara terpisah memakai `review.id` yang dikembalikan.
   - Rancangan perbaikan target (*Upload-First RFC* di [2026 Fix Flow Review Product RFC](../99-history/2026-fix-flow-review-product-rfc-and-status.md)) merencanakan upload media pra-submit atau staging agar kegagalan unggah media tidak meninggalkan ulasan tanpa lampiran yang sudah mengonsumsi kuota tiket `REVIEWED`.

### 3.2 Penyuntingan Ulasan (`PATCH /api/v1/reviews/:id`) — Kebijakan Industri 2026

Endpoint `PATCH /api/v1/reviews/:id` menggunakan `UpdateReviewDto` (divalidasi oleh `ValidationPipe` global dengan `whitelist: true, transform: true`) dan menerapkan 4 pilar kebijakan edit ulasan 2026:

| Kebijakan | Aturan Implementasi | Pesan Penolakan |
|---|---|---|
| **Anti-IDOR Ownership** | `review.userId === userId` | `403 FORBIDDEN`: *"Anda tidak memiliki hak untuk mengubah ulasan ini."* |
| **Jendela Waktu 30 Hari** | `if (review.editableUntil && review.editableUntil < now)` | `400 BAD_REQUEST`: *"Batas waktu perubahan ulasan telah berakhir (30 hari sejak ulasan dibuat)."* |
| **Kuota Edit Maksimal 1×** | `if (review.editCount >= 1)` | `400 BAD_REQUEST`: *"Batas maksimal perubahan ulasan telah tercapai (1 kali)."* |
| **Transparansi Publik** | Set `isEdited: true`, `editCount: { increment: 1 }`, `lastEditedAt: now`, respons `canEdit: false` | Frontend menampilkan lencana `"Diubah"` berdasarkan flag `isEdited: true`. |

Tahapan mutasi di dalam `prisma.$transaction()` pada `updateReview()`:

1. **Penghapusan Media (`mediaToRemove`)**: Jika array URL `mediaToRemove` tidak kosong, jalankan `reviewMedia.deleteMany({ where: { reviewId, url: { in: mediaToRemove } } })`.
2. **Penambahan Media (`mediaToAdd`)**: Jika array URL `mediaToAdd` tidak kosong, jalankan `reviewMedia.createMany(...)` dengan deteksi tipe berbasis ekstensi URL (`/\.(mp4|mov|webm)$/i` → `VIDEO`, selain itu `IMAGE`).
3. **Pembaruan Baris `Review`**: Memperbarui `rating` (di-clamp ke rentang `[1, 5]`), `title`, `content`, `isAnonymous`, `isEdited: true`, `editCount: { increment: 1 }`, `lastEditedAt: now`.
4. **Rekalkulasi Kondisional**: Jika `newRating !== oldRating` (`ratingChanged === true`), jalankan `recalculateProductAggregate(prisma, review.productId)`.

> [!WARNING] Implementation Note
> Berikut adalah seluruh bug dan celah validasi aktual yang ditemukan pada kode `ReviewController`, `ReviewService`, dan `UpdateReviewDto`:
>
> 1. **Tidak Ada `CreateReviewDto` (`@Body() body: any`)**: `ReviewController.createReview()` menerima `@Body() body: any`, sehingga `ValidationPipe` global tidak memvalidasi `rating`, panjang `title` (batas DB `VarChar(150)`), panjang `content`, format URL `media`, maupun tipe data field apa pun pada `POST /api/v1/reviews`.
> 2. **Quirk `Number(rating) || 5` dan Crash Rating Out-of-Range**: Di `createReview()` baris 295 (`rating: Number(rating) || 5`), nilai falsy seperti `rating: 0`, `rating: null`, `rating: ""`, atau `rating: "abc"` (`NaN`) diam-diam berubah menjadi **bintang 5 (`5`)**! Lebih parah lagi, jika klien mengirim angka di luar rentang 1–5 seperti `rating: 6` atau `rating: -1`, `review.create()` tetap menyimpannya ke DB, lalu `recalculateProductAggregate()` mencoba menulis properti dinamis `distribution['rating6Count']` ke `productRatingAggregate.upsert()`, yang langsung meledak dengan **HTTP 500** (`PrismaClientValidationError` — unknown argument `rating6Count`) dan me-rollback seluruh transaksi.
> 3. **TOCTOU Double-Edit Race Condition**: Pada `updateReview()`, pengecekan `review.editCount >= 1` dan `review.editableUntil < now` dilakukan *sebelum* `this.prisma.$transaction()`, sementara mutasi di dalam transaksi hanya memakai `where: { id: reviewId }` (bukan `updateMany` bersyarat `where: { id: reviewId, editCount: 0 }`) dan `editCount: { increment: 1 }`. Dua request `PATCH` paralel pada milidetik yang sama dapat sama-sama lolos cek `editCount === 0`, mengeksekusi dua kali edit, dan menjadikan `editCount = 2`.
> 4. **Bypass Validasi Panjang Teks via `UpdateReviewDto.content`**: Di `src/modules/review/dto/update-review.dto.ts`, dekorator `@MinLength(10)` dan `@MaxLength(1000)` hanya dipasang pada properti `body`, sedangkan properti alias `content` hanya memiliki `@IsOptional() @IsString()`. Karena `ReviewService.updateReview()` memprioritaskan `data.content` sebelum `data.body`, klien yang mengirim `{ "content": "a" }` (1 karakter) atau string ratusan KB akan lolos `ValidationPipe` sepenuhnya!
> 5. **`mediaToAdd` Melakukan Hardcode `fileId: 'N/A'`**: Di `updateReview()` baris 589, setiap URL pada `mediaToAdd` disimpan ke `review_media` dengan `fileId: 'N/A'` dan tanpa validasi whitelist domain (rentan injeksi URL eksternal/tracking pixel), serta tidak bisa dihapus fisiknya di File Gateway di masa depan.
> 6. **Tidak Ada Pengecekan `review.status === 'PUBLISHED'`**: `updateReview()` tidak memeriksa apakah ulasan sudah disembunyikan (`HIDDEN`) atau dihapus (`DELETED`) oleh Admin moderasi. Pembeli masih bisa menyunting ulasan yang telah dimoderasi. Selain itu, jika `review.editableUntil === null` (misalnya data lama hasil `seed-review.ts` yang tidak mengisi `editableUntil`), kondisi `if (review.editableUntil && review.editableUntil < now)` dilewati sehingga ulasan tersebut tidak memiliki batas waktu edit.
> 7. **Tidak Ada Penghapusan Fisik pada `mediaToRemove`**: `reviewMedia.deleteMany()` hanya menghapus baris metadata di PostgreSQL tanpa memanggil `FileGatewayAdapter.deleteFile()`, meninggalkan *orphan object* di MinIO/File Gateway.
> 8. **Tidak Ada Event `review.updated`**: Berbeda dengan `createReview()` yang memancarkan `review.created`, `updateReview()` tidak memancarkan event `review.updated` (hanya memancarkan `review.rating.updated` jika nilai `rating` berubah).

---

## 4. Matriks Edge Cases, Kegagalan & Rollback

| Skenario / Edge Case | Perilaku Sistem | HTTP Status & `error.code` | Dampak / Rollback |
|---|---|---|---|
| `POST /reviews` mengirim `rating: 0` atau `rating: "invalid"` | Dievaluasi `Number(rating) || 5` → tersimpan sebagai bintang 5 | `201 Created` | Data rating tidak mencerminkan niat input (Implementation Gap #2). |
| `POST /reviews` mengirim `rating: 7` atau `rating: -2` | Lolos insert `Review`, gagal saat `productRatingAggregate.upsert()` karena kolom `rating7Count` tidak ada | `500 INTERNAL_SERVER_ERROR` | Transaksi Prisma di-rollback otomatis; `Review` dan `REVIEWED` tidak tersimpan. |
| `POST /reviews` dengan `title` > 150 karakter | Tidak ada DTO; gagal pada constraint `VarChar(150)` PostgreSQL | `500 INTERNAL_SERVER_ERROR` | Transaksi di-rollback otomatis. |
| `PATCH /reviews/:id` oleh user bukan pemilik | `review.userId !== userId` melempar `ForbiddenAppException` | `403 FORBIDDEN` | Tidak ada perubahan state. |
| `PATCH /reviews/:id` melewati 30 hari (`editableUntil < now`) | Melempar `BadRequestAppException` | `400 BAD_REQUEST` | Tidak ada perubahan state. |
| `PATCH /reviews/:id` untuk kedua kalinya (`editCount >= 1`) | Melempar `BadRequestAppException` | `400 BAD_REQUEST` | Tidak ada perubahan state. |
| `PATCH /reviews/:id` dengan `body` < 10 karakter | Ditolak oleh `ValidationPipe` (`UpdateReviewDto.body`) | `400 VALIDATION_ERROR` | Tidak masuk ke `ReviewService`. |
| `PATCH /reviews/:id` dengan `content` < 10 karakter | Lolos `ValidationPipe` karena `content` tidak memiliki `@MinLength(10)` | `200 OK` | Teks pendek tetap tersimpan (Implementation Gap #4). |
| `PATCH /reviews/:id` untuk ulasan yang tidak ada | Melempar `NotFoundAppException` | `404 REVIEW_NOT_FOUND` | Tidak ada perubahan state. |
| Transaksi `createReview` gagal di langkah terakhir setelah `recalculateProductAggregate` | Prisma me-rollback DB, tetapi event `review.rating.updated` sudah telanjur dipancarkan ke `ProductEventListener` | `500 INTERNAL_SERVER_ERROR` | Risiko *phantom rating update* di `ProductCatalogModule` (lihat [Rating Engine & Sinkronisasi Produk](./rating-engine-and-product-sync.md)). |

---

## 5. Concurrency & Race Conditions

1. **Double Submit `POST /api/v1/reviews`**:
   - Terproteksi pada level database oleh `Review.eligibilityId @unique`. Permintaan paralel kedua akan gagal pada `review.create()` dan me-rollback seluruh transaksinya.
2. **TOCTOU Double Edit `PATCH /api/v1/reviews/:id`**:
   - **Rentan** karena pemeriksaan `editCount >= 1` berada di luar `$transaction` dan query update menggunakan `where: { id: reviewId }` tanpa predikat `editCount: 0`.
   - **Rekomendasi Perbaikan**: Gunakan `updateMany({ where: { id: reviewId, userId, status: 'PUBLISHED', editCount: 0, editableUntil: { gt: now } }, data: { ... } })` di dalam transaksi dan periksa `count === 1` sebelum melanjutkan rekalkulasi agregat.
3. **Upload Media Setelah Edit Selesai**:
   - Karena `ReviewMediaController` tidak memeriksa `editCount` atau `editableUntil` saat `POST photo` / `POST video/initiate`, pembeli dapat menyiasati kuota 1× edit dengan terus mengunggah foto/video tambahan meskipun `editCount === 1` (lihat [Pipeline Unggah Media Ulasan](./media-upload-pipeline.md)).

---

## 6. Observability, Audit & Domain Events

- **Audit Log**: Perubahan ulasan dicatat secara minimal pada kolom tabel `reviews` itu sendiri (`isEdited`, `editCount`, `lastEditedAt`, `updatedAt`). Versi teks/rating sebelum edit **tidak** diarsipkan ke tabel riwayat terpisah.
- **Domain Events**:
  - `review.created` `[Orphan — Belum Ada Listener]` — dipancarkan oleh `ReviewService.createReview()` pasca-commit transaksi. Payload: `{ reviewId, productId, userId, shopId, rating, timestamp }`.
  - `review.rating.updated` — dipancarkan dari dalam `recalculateProductAggregate()` baik pada `createReview()` maupun `updateReview()` (khusus jika `ratingChanged === true`). Pendengar aktif: `ProductEventListener.handleReviewRatingUpdated()`.
- **Sinyal Monitoring**:
  - Pantau error `500 INTERNAL_SERVER_ERROR` pada `POST /api/v1/reviews` (indikasi input `rating` di luar rentang 1–5 atau `title` > 150 karakter).
  - Audit baris `reviews` dengan `editCount > 1` di PostgreSQL untuk mendeteksi kejadian *TOCTOU double-edit race*.

---

## 7. Referensi Silang

- Prasyarat hak ulas: [Hak Ulas & Self-Healing](./eligibility-and-self-healing.md)
- Alur unggah foto & video susulan: [Pipeline Unggah Media Ulasan](./media-upload-pipeline.md)
- Dampak ke skor rating produk: [Rating Engine & Sinkronisasi Produk](./rating-engine-and-product-sync.md)
- Referensi API Create/Edit Review: [Reviews & Eligibility API](../30-api-reference/reviews-and-eligibility.md)
- Daftar kode error: [Error Codes](../30-api-reference/error-codes.md)
- Integrasi Wizard Storefront: [B2C Order-Review Sync & Wizard](../60-frontend-integration/b2c-order-review-sync-and-wizard.md)
- Riwayat RFC Upload-First: [2026 Fix Flow Review Product RFC](../99-history/2026-fix-flow-review-product-rfc-and-status.md)
