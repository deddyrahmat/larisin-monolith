---
title: ERD & Kamus Data Review Module
module: review-module
doc_type: reference
status: stable
owner: "@team-review"
last_reviewed: 2026-11-24
source_of_truth:
  - src/prisma/review/schema.prisma
  - src/modules/review/repository/review-prisma.service.ts
  - scripts/seed/seed-review.ts
  - .env.example
---

# ERD & Kamus Data Review Module (`larisin_reviews`)

Dokumen ini merupakan spesifikasi skema database PostgreSQL khusus **`larisin_reviews`** yang dikelola oleh `ReviewPrismaService` (Prisma 7 dengan adapter `@prisma/adapter-pg`, output client `@prisma/client-review`), terverifikasi 100% langsung terhadap `src/prisma/review/schema.prisma`.

> [!NOTE]
> Direktori `src/prisma/review/` saat ini **tidak memiliki folder `migrations/`** — sinkronisasi skema dilakukan menggunakan `prisma db push` (melalui `scripts/push-schemas.mjs`).

---

## 1. Entity Relationship Diagram (ERD)

```mermaid
erDiagram
    ReviewEligibility ||--o| Review : "1:0..1 via Review.eligibilityId (Unique FK)"
    Review ||--o{ ReviewMedia : "1:N (FK onDelete: Cascade)"
    Review ||--o{ ReviewComment : "1:N (FK onDelete: Cascade)"
    ReviewComment ||--o{ ReviewComment : "Self 1-level replies (onDelete: SetNull)"
    Review ||--o{ ReviewVote : "1:N (FK onDelete: Cascade)"
    Review ||..o{ VideoUploadSession : "Logical link via reviewId (NO DB FK)"

    ReviewEligibility {
        String id PK "cuid()"
        String userId "Buyer User ID (indexed)"
        String subOrderId "SubOrder ID"
        String shopId "Shop ID"
        String productId "Product ID (indexed)"
        String productName "Default: empty string"
        String productImageUrl "Nullable snapshot URL"
        EligibilityStatus status "Default: PENDING"
        DateTime expiresAt "Batas 30 hari"
        Int remindersSent "Default: 0 (0..3)"
        DateTime createdAt "Default: now()"
        DateTime updatedAt "Auto-updated"
    }

    Review {
        String id PK "cuid()"
        String eligibilityId UK "Unique FK -> review_eligibilities.id"
        String userId "Buyer User ID (indexed)"
        String productId "Product ID (indexed)"
        String shopId "Shop ID (indexed)"
        Int rating "1..5 (NO DB CHECK)"
        String title "Nullable VarChar(150)"
        String content "Nullable Text"
        Boolean isAnonymous "Default: false"
        Int helpfulVotes "Active counter (Default: 0)"
        Int helpfulCount "DEAD column (Default: 0)"
        Int notHelpfulCount "DEAD column (Default: 0)"
        Boolean isEdited "Default: false"
        Int editCount "Default: 0 (max 1)"
        DateTime editableUntil "Nullable (30 hari)"
        DateTime lastEditedAt "Nullable"
        ReviewStatus status "Default: PUBLISHED"
        DateTime createdAt "Default: now()"
        DateTime updatedAt "Auto-updated"
    }

    ReviewMedia {
        String id PK "cuid()"
        String reviewId FK "-> reviews.id (Cascade, NO index)"
        MediaType type "IMAGE | VIDEO"
        String url "Public media URL"
        String fileId "Nullable File Gateway ID"
        String thumbnail "Nullable video thumbnail"
        DateTime createdAt "Default: now()"
    }

    ReviewComment {
        String id PK "cuid()"
        String reviewId FK "-> reviews.id (Cascade, NO index)"
        String userId "Author ID (seed uses shopId)"
        UserRole role "Default: BUYER"
        String content "Text"
        String parentId FK "Nullable self-FK (SetNull, NO index)"
        Boolean isDeleted "Default: false"
        DateTime createdAt "Default: now()"
        DateTime updatedAt "Auto-updated"
    }

    ReviewVote {
        String id PK "cuid()"
        String reviewId FK "-> reviews.id (Cascade)"
        String userId "Voter User ID"
        DateTime createdAt "Default: now()"
    }

    ProductRatingAggregate {
        String productId PK "Product ID"
        Float averageRating "Arithmetic Mean (Default: 0)"
        Float bayesianScore "Bayesian C=10, m=4.2 (Default: 0)"
        Int totalReviews "Default: 0"
        Int totalSold "DEAD at runtime (Default: 0)"
        Int rating1Count "Default: 0"
        Int rating2Count "Default: 0"
        Int rating3Count "Default: 0"
        Int rating4Count "Default: 0"
        Int rating5Count "Default: 0"
        DateTime updatedAt "Auto-updated"
    }

    VideoUploadSession {
        String id PK "cuid()"
        String userId "Uploader User ID (indexed)"
        String reviewId "Review ID (indexed, NO DB FK)"
        String uploadId "File Gateway multipart uploadId"
        String filePath "Storage key path"
        String fileName "Original file name"
        Int fileSize "Bytes"
        String mimeType "MIME type"
        Int totalParts "Total 5MB chunks"
        Json completedParts "Default: []"
        UploadStatus status "Default: INITIATED"
        String failReason "Nullable"
        String fileId "Nullable"
        String publicUrl "Nullable"
        DateTime expiresAt "24h session expiry"
        DateTime createdAt "Default: now()"
        DateTime updatedAt "Auto-updated"
    }
```

---

## 2. Kamus Data Per Tabel (7 Model)

### 2.1 `ReviewEligibility` (`@@map("review_eligibilities")`)

| Kolom | Tipe Prisma | Constraint / Default | Klasifikasi PII (UU PDP) | Deskripsi & Penggunaan Aktual |
|---|---|---|---|---|
| `id` | `String` | `@id @default(cuid())` | Non-PII | Primary key unik tiket kelayakan ulasan. |
| `userId` | `String` | `@@index`, bagian `@@unique` | Pseudonymous ID | ID pembeli yang berhak mengulas item pesanan. |
| `subOrderId` | `String` | Bagian `@@unique` | **PII Transaksional** | ID `SubOrder` selesai dari `OrderModule`. Wajib dijaga agar tidak bocor ke pengguna lain. |
| `shopId` | `String` | Required | Non-PII | ID toko penjual pemilik pesanan. |
| `productId` | `String` | `@@index`, bagian `@@unique` | Non-PII | ID produk yang dibeli. |
| `productName` | `String` | `@default("")` | Non-PII | Snapshot nama produk saat `suborder.completed` diterima. |
| `productImageUrl` | `String?` | Nullable | Non-PII | Snapshot URL gambar produk untuk tampilan kartu "Beri Ulasan". |
| `status` | `EligibilityStatus` | `@default(PENDING)` | Non-PII | Status tiket (`PENDING` → `REVIEWED` atau `EXPIRED`). |
| `expiresAt` | `DateTime` | Required | Non-PII | Batas akhir 30 hari sejak pesanan selesai. |
| `remindersSent` | `Int` | `@default(0)` | Non-PII | Penghitung pengingat terkirim oleh `ReviewScheduler` (`0`, `1` = D3, `2` = D14, `3` = D25). |
| `createdAt` / `updatedAt` | `DateTime` | `@default(now())` / `@updatedAt` | Non-PII | Jejak waktu pembuatan & pembaruan. |

**Constraints & Indexes**: `@@unique([userId, subOrderId, productId])`, `@@index([userId])`, `@@index([productId])`.

### 2.2 `Review` (`@@map("reviews")`)

| Kolom | Tipe Prisma | Constraint / Default | Klasifikasi PII (UU PDP) | Deskripsi & Penggunaan Aktual |
|---|---|---|---|---|
| `id` | `String` | `@id @default(cuid())` | Non-PII | Primary key unik ulasan. |
| `eligibilityId` | `String` | `@unique`, FK → `ReviewEligibility.id` | Non-PII | Menjamin tepat 1 ulasan per tiket `ReviewEligibility`. |
| `userId` | `String` | `@@index` | **PII (Sensitif jika anonim)** | ID penulis ulasan. Disamarkan (`"***"`) di `getProductReviews` bila `isAnonymous: true`, namun saat ini masih bocor di `GET /reviews/:id`. |
| `productId` | `String` | `@@index` | Non-PII | ID produk yang diulas. |
| `shopId` | `String` | `@@index` | Non-PII | ID toko terkait. |
| `rating` | `Int` | Required *(tanpa DB CHECK)* | Non-PII | Bintang 1 sampai 5. Validasi rentang belum terpasang di `POST /reviews` (lihat Implementation Note). |
| `title` | `String?` | `@db.VarChar(150)` | Konten Publik | Judul singkat ulasan (maksimal 150 karakter). |
| `content` | `String?` | `@db.Text` | Konten Publik | Isi ulasan produk. |
| `isAnonymous` | `Boolean` | `@default(false)` | Preferensi Privasi | Menandai apakah nama & avatar pengulas harus disamarkan di publik. |
| `helpfulVotes` | `Int` | `@default(0)` | Non-PII | Penghitung aktif jumlah suara membantu (*helpful*). |
| `helpfulCount` | `Int` | `@default(0)` | Non-PII | **Kolom mati (unused)** — tidak pernah dibaca atau ditulis di kode aktif. |
| `notHelpfulCount` | `Int` | `@default(0)` | Non-PII | **Kolom mati (unused)** — tidak pernah dibaca atau ditulis di kode aktif. |
| `isEdited` | `Boolean` | `@default(false)` | Non-PII | Menandai ulasan telah disunting untuk menampilkan lencana `"(Diubah)"`. |
| `editCount` | `Int` | `@default(0)` | Non-PII | Jumlah suntingan yang sudah dipakai (batas maksimal `1`). |
| `editableUntil` | `DateTime?` | Nullable | Non-PII | Batas akhir hak sunting (**30 hari** sejak pembuatan ulasan). |
| `lastEditedAt` | `DateTime?` | Nullable | Non-PII | Waktu penyuntingan terakhir. |
| `status` | `ReviewStatus` | `@default(PUBLISHED)` | Non-PII | Status visibilitas moderasi (`PUBLISHED`, `HIDDEN`, `DELETED`). |

**Indexes**: `@@index([productId])`, `@@index([userId])`, `@@index([shopId])`.

### 2.3 `ReviewMedia` (`@@map("review_media")`)

| Kolom | Tipe Prisma | Constraint / Default | Klasifikasi PII (UU PDP) | Deskripsi & Penggunaan Aktual |
|---|---|---|---|---|
| `id` | `String` | `@id @default(cuid())` | Non-PII | Primary key unik media ulasan. |
| `reviewId` | `String` | FK → `Review.id` (`onDelete: Cascade`) | Non-PII | Relasi ke ulasan induk *(belum memiliki `@@index([reviewId])`)*. |
| `type` | `MediaType` | `IMAGE` \| `VIDEO` | Non-PII | Jenis berkas media. |
| `url` | `String` | Required | **Potensi PII Visual** | URL publik foto/video di File Gateway (bisa mengandung wajah/alamat paket pembeli; wajib dapat dihapus pembeli saat edit). |
| `fileId` | `String?` | Nullable | Non-PII | ID file di File Gateway (`null` jika dibuat inline di `POST /reviews`, atau string `'N/A'` jika ditambah lewat `mediaToAdd`). |
| `thumbnail` | `String?` | Nullable | Potensi PII Visual | URL thumbnail khusus video. *(Catatan: kolom `duration` **tidak ada** di skema meski API mengembalikan `duration: null`)*. |
| `createdAt` | `DateTime` | `@default(now())` | Non-PII | Waktu penambahan media. |

### 2.4 `ReviewComment` (`@@map("review_comments")`)

| Kolom | Tipe Prisma | Constraint / Default | Klasifikasi PII (UU PDP) | Deskripsi & Penggunaan Aktual |
|---|---|---|---|---|
| `id` | `String` | `@id @default(cuid())` | Non-PII | Primary key unik komentar. |
| `reviewId` | `String` | FK → `Review.id` (`onDelete: Cascade`) | Non-PII | ID ulasan induk *(belum memiliki `@@index([reviewId])`)*. |
| `userId` | `String` | Required | Pseudonymous ID | ID pengguna pengirim komentar *(catatan: `seed-review.ts` mengisi `shopId`, sedangkan runtime mengisi `req.user.userId`)*. |
| `role` | `UserRole` | `@default(BUYER)` | Non-PII | Peran komentar (`BUYER`, `SELLER`, `ADMIN`). |
| `content` | `String` | `@db.Text` | Konten Publik | Teks balasan komentar. |
| `parentId` | `String?` | Self-FK (`onDelete: SetNull`) | Non-PII | `null` untuk komentar root, atau ID komentar root untuk balasan level 1 *(belum memiliki `@@index([parentId])`)*. |
| `isDeleted` | `Boolean` | `@default(false)` | Non-PII | Penanda *soft-delete*. |
| `createdAt` / `updatedAt` | `DateTime` | `@default(now())` / `@updatedAt` | Non-PII | Jejak waktu komentar. |

### 2.5 `ReviewVote` (`@@map("review_votes")`)

| Kolom | Tipe Prisma | Constraint / Default | Klasifikasi PII (UU PDP) | Deskripsi & Penggunaan Aktual |
|---|---|---|---|---|
| `id` | `String` | `@id @default(cuid())` | Non-PII | Primary key unik suara. |
| `reviewId` | `String` | FK → `Review.id` (`onDelete: Cascade`), bagian `@@unique` | Non-PII | ID ulasan yang diberi suara terbantu. |
| `userId` | `String` | Bagian `@@unique` | Pseudonymous ID | ID pengguna pemberi suara. **Tidak ada kolom `voteType`** (hanya toggle *helpful*). |
| `createdAt` | `DateTime` | `@default(now())` | Non-PII | Waktu pemberian suara. |

**Constraint**: `@@unique([reviewId, userId])`.

### 2.6 `ProductRatingAggregate` (`@@map("product_rating_aggregates")`)

| Kolom | Tipe Prisma | Constraint / Default | Klasifikasi PII (UU PDP) | Deskripsi & Penggunaan Aktual |
|---|---|---|---|---|
| `productId` | `String` | `@id` | Non-PII | Primary key sekaligus ID produk. |
| `averageRating` | `Float` | `@default(0)` | Non-PII | Rata-rata aritmatika (`sum / n`) untuk tampilan UI. |
| `bayesianScore` | `Float` | `@default(0)` | Non-PII | Skor Bayesian `(10 × 4.2 + sum) / (10 + n)` untuk ranking katalog. |
| `totalReviews` | `Int` | `@default(0)` | Non-PII | Jumlah total ulasan berstatus `PUBLISHED`. |
| `totalSold` | `Int` | `@default(0)` | Non-PII | **Kolom mati saat runtime** — hanya diisi oleh `seed-review.ts` (`320`), tidak pernah diperbarui saat pesanan selesai. |
| `rating1Count`..`rating5Count` | `Int` | `@default(0)` | Non-PII | Histogram jumlah ulasan per nilai bintang 1 hingga 5. |
| `updatedAt` | `DateTime` | `@updatedAt` | Non-PII | Waktu rekalkulasi terakhir. |

### 2.7 `VideoUploadSession` (`@@map("video_upload_sessions")`)

| Kolom | Tipe Prisma | Constraint / Default | Klasifikasi PII (UU PDP) | Deskripsi & Penggunaan Aktual |
|---|---|---|---|---|
| `id` | `String` | `@id @default(cuid())` | Non-PII | Primary key sesi multipart video (`sessionId`). |
| `userId` | `String` | `@@index` | Pseudonymous ID | Pemilik sesi unggah. |
| `reviewId` | `String` | `@@index` *(Tanpa FK DB)* | Non-PII | Ulasan tujuan unggah video. |
| `uploadId` | `String` | Required | Non-PII | ID sesi multipart dari File Gateway / S3-MinIO. |
| `filePath` / `fileName` | `String` | Required | Non-PII | Path objek tujuan & nama berkas asli. |
| `fileSize` / `mimeType` | `Int` / `String` | Required | Non-PII | Ukuran total (bytes) dan MIME type video. |
| `totalParts` | `Int` | Required | Non-PII | Jumlah chunk (`Math.ceil(fileSize / 5MB)`). |
| `completedParts` | `Json` | `@default("[]")` | Non-PII | Daftar part `{ partNumber, etag }` yang berhasil diunggah. |
| `status` | `UploadStatus` | `@default(INITIATED)` | Non-PII | Siklus hidup sesi (`INITIATED` → `UPLOADING` → `COMPLETING` → `COMPLETED` / `FAILED` / `ABORTED`). |
| `failReason` / `fileId` / `publicUrl` | `String?` | Nullable | Non-PII | Alasan gagal atau hasil akhir objek dari File Gateway. |
| `expiresAt` | `DateTime` | Required | Non-PII | Batas waktu sesi (24 jam sejak inisiasi), dipindai tiap jam oleh `cleanupExpiredVideoSessions`. |

**Indexes**: `@@index([userId])`, `@@index([reviewId])`.

---

## 3. Kamus Enumerasi (5 Enum)

| Enum | Nilai | Penggunaan Aktual |
|---|---|---|
| `EligibilityStatus` | `PENDING`, `REVIEWED`, `EXPIRED` | Transisi: `PENDING` → `REVIEWED` (saat `POST /reviews`) atau `EXPIRED` (oleh cron `markExpiredEligibilities` pukul 01:00). |
| `ReviewStatus` | `PUBLISHED`, `HIDDEN`, `DELETED` | Default `PUBLISHED`. Diubah oleh `AdminReviewController.updateStatus`. |
| `MediaType` | `IMAGE`, `VIDEO` | Menentukan tipe berkas pada `ReviewMedia`. |
| `UserRole` | `BUYER`, `SELLER`, `ADMIN` | Disimpan pada `ReviewComment.role`. |
| `UploadStatus` | `INITIATED`, `UPLOADING`, `COMPLETING`, `COMPLETED`, `FAILED`, `ABORTED` | Siklus hidup sesi multipart pada `VideoUploadSession`. |

---

## 4. Database Pool, Seeding & Temuan Skema

### Konfigurasi Pool (`ReviewPrismaService`)

| Parameter | Env Var | Nilai `.env.example` | Fallback Kode (`review-prisma.service.ts`) |
|---|---|---|---|
| **Database URL** | `REVIEW_DATABASE_URL` | `postgresql://.../larisin_reviews` | — |
| **Max Connections** | `DB_POOL_MAX_REVIEW` | `2` | `defaultMax: 5` (diprioritaskan: `DB_POOL_MAX_REVIEW` → `DB_POOL_MAX_DEFAULT` → `5`) |
| **Min Connections** | `DB_POOL_MIN_REVIEW` | — | `DB_POOL_MIN_DEFAULT` → `1` |
| **Slow Query Logger** | `DB_SLOW_QUERY_THRESHOLD_MS` | `150` ms | `200` ms (`prisma-client.factory.ts`) |

### Data Awal (`scripts/seed/seed-review.ts`)

Berbeda dengan `payment-module` (*Zero-Pollution*), `review-module` menyertakan script seeding demo yang dipanggil lewat `scripts/seed/run-all.ts`:

- **8 Ulasan Terkurasi** (`rev_demo_1` s/d `rev_demo_8`) lengkap dengan `ReviewEligibility` (`elg_demo_1..8`, `REVIEWED`), 1 `ReviewMedia` foto masing-masing, dan 1 balasan `ReviewComment` (`role: SELLER`).
- **30 Baseline `ProductRatingAggregate`** (`prd_v1_001` s/d `prd_v30_001`) dengan nilai `averageRating: 4.9`, `totalReviews: 45`, `totalSold: 320`, `rating5Count: 42`, `rating4Count: 3`.

> [!WARNING] Implementation Note
> 1. **Indeks yang Belum Terpasang**: `review_media(reviewId)`, `review_comments(reviewId)`, `review_comments(parentId)`, `review_eligibilities(status, expiresAt)`, `video_upload_sessions(status, expiresAt)`, serta indeks komposit `reviews(productId, status, createdAt)` belum dideklarasikan di `schema.prisma`.
> 2. **Anomali Data Seeding**: `seed-review.ts` tidak mengisi `bayesianScore` pada 30 baris agregat (sehingga bernilai `0` sampai ada ulasan baru memicu rekalkulasi) dan mengisi `ReviewComment.userId = rev.shopId` (padahal runtime mengisi `req.user.userId`).
> 3. **Kolom & Constraint**: `Review.helpfulCount`, `Review.notHelpfulCount`, dan `ProductRatingAggregate.totalSold` tidak dipakai saat runtime; `Review.rating` belum memiliki `CHECK (rating BETWEEN 1 AND 5)`; dan `VideoUploadSession.reviewId` belum memiliki DB Foreign Key ke `reviews.id`.
