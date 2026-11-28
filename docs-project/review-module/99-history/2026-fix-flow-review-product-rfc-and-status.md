---
title: "Record Histori: RFC Fix Flow Review Produk — Ringkasan 9 Isu & Status Implementasi"
module: review-module
doc_type: history
status: in-progress
owner: "@team-review"
incident_date: 2026-10-07
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/review/service/review.service.ts
  - src/modules/review/controller/review.controller.ts
  - src/modules/review/controller/review-media.controller.ts
  - src/modules/review/controller/admin.review.controller.ts
  - src/modules/review/dto/update-review.dto.ts
  - src/core/interceptors/ResponseInterceptor.ts
  - src/prisma/review/schema.prisma
supersedes:
  - docs/review-module/fix-flow-review-product/fix-flow-review-product.md
  - docs/review-module/fix-flow-review-product/01-audit-temuan.md
  - docs/review-module/fix-flow-review-product/02-kebijakan-edit-review-dan-media.md
  - docs/review-module/fix-flow-review-product/03-flow-create-update-review.md
  - docs/review-module/fix-flow-review-product/04-rating-engine.md
  - docs/review-module/fix-flow-review-product/05-schema-dan-clean-architecture.md
  - docs/review-module/fix-flow-review-product/06-rencana-frontend-uiux.md
  - docs/review-module/fix-flow-review-product/07-roadmap-checklist-testing.md
---

# Record Histori: RFC *Fix Flow Review Produk* — Ringkasan 9 Isu & Status Implementasi

## 1. Ringkasan Eksekutif & Kronologi

- **Tanggal RFC / Audit Awal**: `2026-10-07`
- **Status per 2026-11-24**: **Berjalan Sebagian (*In Progress*)** — mayoritas isu kritis B2C/Rating/Envelope sudah diselesaikan, namun beberapa item integritas DTO, konkurensi, moderasi admin, dan *staging media* masih tertunda di codebase.
- **Ringkasan**: Pada 7 Oktober 2026, tim engineering menyusun rangkaian RFC *Fix Flow Review Produk* (8 dokumen) yang memetakan **9 kategori masalah kritis** pada alur pembuatan/pengeditan ulasan, kalkulasi rating, intercepting response, kebijakan media, dan moderasi admin. Dokumen ini merangkum ke-9 isu tersebut beserta **status jujur (Sudah Diimplementasikan vs Masih Tertunda)** hasil verifikasi langsung terhadap kode sumber per `2026-11-24`.

---

## 2. Ringkasan 9 Isu Audit & Matriks Status Jujur (Implemented vs Still Pending)

| # | Kategori & Isu Awal (RFC 2026-10-07) | Status Aktual (2026-11-24) | Bukti Kode & Catatan Kejujuran |
| --- | --- | --- | --- |
| 1 | **Bypass Keamanan `createReview`**: Auto-create `ReviewEligibility` langsung dari `subOrderId`/`productId` input klien tanpa verifikasi transaksi | **Sudah Diimplementasikan (Selesai)** | `ReviewService.createReview()` kini memverifikasi otoritatif via `ORDER_CONTRACT.verifyCompletedSubOrderItem(userId, subOrderId, productId)` dan menolak `403 Forbidden` jika tidak sah. *(Catatan minor: grace period +24 jam pada write-time self-healing perlu diselaraskan ke batas ketat 30 hari).* |
| 2 | **Integritas Data `POST /reviews`**: Tidak ada DTO validation; `rating: Number(rating) \|\| 5` membuat rating invalid menjadi 5★ atau nilai > 5 tersimpan | **Masih Tertunda (Pending)** | `ReviewController.createReview()` masih menerima `@Body() body: any` tanpa `CreateReviewDto` dan `ReviewService.createReview()` baris 295 masih menulis `rating: Number(rating) \|\| 5`. Baru `PATCH /reviews/:id` yang memakai `UpdateReviewDto` + clamping `1..5`. |
| 3 | **Rating Salah Tampil (Bayesian menimpa Arithmetic)**: 1 ulasan 5★ tampil 4.3★ karena nilai Bayesian disimpan ke `averageRating` & `Product.rating` | **Sudah Diimplementasikan (Selesai)** | `ProductRatingAggregate` kini memisahkan `averageRating` (Arithmetic Mean) dan `bayesianScore` (`C=10, m=4.2`). `ProductEventListener` menyinkronkan `rating = newAverageRating` dan `ratingScore = newBayesianScore`. |
| 4 | **Agregat Hilang di `ResponseInterceptor`**: Custom field `aggregate` terpotong sehingga histogram bintang kosong di Frontend | **Sudah Diimplementasikan (Selesai)** | `src/core/interceptors/ResponseInterceptor.ts` baris 132 secara eksplisit menyertakan `...(payload?.aggregate ? { aggregate: payload.aggregate } : {})` ke dalam `meta.aggregate`, dan `getProductReviews()` memiliki *on-the-fly self-heal* agregat. |
| 5 | **Race Condition & Event Sebelum Commit**: Update agregat tanpa lock + `eventEmitter.emit('review.rating.updated')` dipanggil di dalam `prisma.$transaction()` | **Sebagian (Partially Implemented)** | *Perbaikan*: Agregasi kini menghitung ulang dari sumber via `prisma.review.groupBy(...)` (idempoten, bukan *incremental read-modify-write*). *Masih Tertunda*: Belum ada `pg_advisory_xact_lock`, `eventEmitter.emit(...)` masih berada di dalam callback `$transaction` (sebelum commit), dan `C`/`m` masih hardcode `10`/`4.2`. |
| 6 | **Moderasi Admin Tidak Menghitung Ulang Rating**: Admin hide/delete (`PUT /admin/reviews/:id/status`) tidak memperbarui `ProductRatingAggregate` atau `Product.rating` | **Masih Tertunda (Pending — P0)** | `AdminReviewController.updateStatus()` masih memanggil `this.prisma.review.update(...)` langsung tanpa `ReviewService.recalculateProductAggregate()` dan tanpa event `review.rating.updated`. |
| 7 | **Flow Media Parsial (Review-First vs Upload-First Staging)**: Review terpublikasi sebelum media diunggah | **Mitigasi di UI; Staging Backend Masih Tertunda** | Backend tetap memakai pola *Review-First* (`ReviewMediaController` + proxy `/part` + idempotent `complete`). Frontend memitigasi risiko ulasan parsial via **Non-Destructive Post-Submit Recovery**. Tabel *upload-first staging* pada RFC Fase 2 belum dibangun. |
| 8 | **Kebijakan Media Tidak Konsisten**: UI mengunci media, sementara backend membolehkan hapus & tambah tanpa batas kuota | **Sebagian (Partially Implemented)** | *Selesai*: Kebijakan 2026 membuka pengeditan media di `EditReviewModal` + `PATCH /reviews/:id` (`mediaToAdd`/`mediaToRemove`) & `DELETE /media/:mediaId`. *Masih Tertunda*: Backend belum menegakkan batas 5 foto / 1 video, belum memeriksa `editableUntil` di `POST /media/photo`, dan belum menghapus file fisik di File Gateway saat media dihapus. |
| 9 | **Edit Tanpa Batas Kuota & Inkonsistensi 72 Jam vs 30 Hari**: Tidak ada batas jumlah edit, tidak ada `ReviewRevision` | **Sebagian (Partially Implemented)** | *Selesai*: Jendela edit diseragamkan **30 hari** (`editableUntil`), kuota ketat **1× edit** (`editCount < 1`), dan field `isEdited` + `lastEditedAt` tampil sebagai badge `(Diubah)`. *Masih Tertunda*: Tabel immutable `ReviewRevision` dan konfigurasi terpusat `review.config.ts` belum dibuat. |

---

## 3. Sisa Pekerjaan Prioritas (Tracking Remediasi)

Urutan penuntasan sisa item dari RFC ini yang masih terbuka:

1. **Prioritas P0 (Blocker Produksi)**:
   - Hubungkan `AdminReviewController.updateStatus()` ke `ReviewService` agar otomatis memanggil `recalculateProductAggregate()` + emit `review.rating.updated` (bersamaan dengan perbaikan RBAC `SUPER_ADMIN` di [Audit Keamanan & RBAC](./2026-review-security-and-rbac-gap-audit.md)).
   - Tambahkan `CreateReviewDto` dengan validasi `class-validator` (`@IsInt()`, `@Min(1)`, `@Max(5)`) pada `POST /api/v1/reviews` dan hapus fallback `Number(rating) || 5`.
2. **Prioritas P1 (Integritas & Konsistensi)**:
   - Pindahkan `this.eventEmitter.emit('review.rating.updated', ...)` ke **luar** (setelah selesai) `prisma.$transaction(...)` dan tambahkan advisory lock per `productId`.
   - Tegakkan batas 5 foto, 1 video, ukuran file (10 MB / 50 MB), dan pengecekan `editableUntil` pada `ReviewMediaController` serta panggil `FileGatewayAdapter.deleteFile()` saat media dihapus.
3. **Prioritas P2 (Audit & Evolusi)**:
   - Tambahkan tabel `ReviewRevision` (immutable snapshot sebelum edit) dan `review.config.ts` untuk parameter dinamis (`REVIEW_EDIT_WINDOW_DAYS`, `REVIEW_MAX_EDITS`, prior Bayesian harian).

---

## 4. Tautan Dokumen Spesifikasi yang Berlaku

- Alur Create & Edit Terkini: [Create & Edit Review](../20-business-flows/create-and-edit-review.md)
- Rating Engine Terkini: [Rating Engine & Product Sync](../20-business-flows/rating-engine-and-product-sync.md)
- Keputusan Arsitektur Terkait: [ADR-0001](../90-decisions/ADR-0001-verified-purchase-eligibility-and-self-healing.md) · [ADR-0002](../90-decisions/ADR-0002-arithmetic-display-vs-bayesian-ranking-engine.md) · [ADR-0004](../90-decisions/ADR-0004-thirty-day-edit-window-and-unlocked-media-policy.md)
- Audit Keamanan Lanjutan: [2026 Review Security & RBAC Gap Audit](./2026-review-security-and-rbac-gap-audit.md)
