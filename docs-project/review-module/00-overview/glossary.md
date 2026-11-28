---
title: Glosarium Review Module, Rating Engine & Media Pipeline
module: review-module
doc_type: reference
status: stable
owner: "@team-review"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/review/service/review.service.ts
  - src/modules/review/service/comment.service.ts
  - src/modules/review/service/review.listener.ts
  - src/modules/review/service/review.scheduler.ts
  - src/modules/review/controller/review-media.controller.ts
  - src/prisma/review/schema.prisma
---

# Glosarium Review Module, Rating Engine & Media Pipeline

Kamus ini menjelaskan **25 istilah kunci** pada `review-module` dengan bahasa sederhana serta tautan ke kode sumber aktual agar *junior developer* dapat memahami domain ulasan, perhitungan rating, unggah media, dan sinkronisasi frontend dengan cepat.

---

## 1. Istilah Kelayakan & Siklus Ulasan

| Istilah | Penjelasan Sederhana | Lokasi di Kode Sumber |
|---|---|---|
| **Verified Purchase Eligibility** | Tiket hak mengulas (`ReviewEligibility`) yang hanya tercipta bagi pembeli dengan `SubOrder` berstatus `COMPLETED`, mencegah ulasan palsu (*fake reviews*) dari akun yang belum pernah membeli produk tersebut. | `src/prisma/review/schema.prisma` (`ReviewEligibility`), `src/modules/review/service/review.listener.ts` |
| **Self-Healing Eligibility** | Mekanisme pemulihan otomatis saat event `suborder.completed` terlewat: `ReviewService` menanyakan langsung ke `OrderModule` melalui `ORDER_CONTRACT` (`getCompletedSubOrderItemsForUser` / `verifyCompletedSubOrderItem`) lalu membuatkan tiket kelayakan secara instan. | `src/modules/review/service/review.service.ts` (`syncCompletedOrderEligibilities`, `createReview`) |
| **30-Day Create & Edit Window** | Jendela waktu resmi 2026: pembeli memiliki **30 hari** setelah pesanan selesai untuk menulis ulasan, dan **30 hari** sejak ulasan diterbitkan (`editableUntil`) untuk melakukan penyuntingan. | `src/modules/review/service/review.listener.ts`, `review.service.ts` (`createReview`, `updateReview`) |
| **1x Edit Quota (`editCount`)** | Batas maksimal **1 kali perubahan** per ulasan (`editCount < 1`). Setelah diubah satu kali, ulasan mendapat penanda publik `isEdited: true` (`"(Diubah)"`) dan tombol ubah dihilangkan. | `src/modules/review/service/review.service.ts` (`updateReview`) |
| **Unlocked Media Edit Policy** | Kebijakan modern 2026 (selaras UU PDP & standar Shopee/Tokopedia) yang membolehkan pembeli menghapus foto/video salah unggah (`mediaToRemove`) dan menambahkan media baru (`mediaToAdd`) saat mengedit ulasan. | `src/modules/review/dto/update-review.dto.ts`, `review.service.ts` (`updateReview`) |
| **No User Self-Delete** | Kebijakan integritas marketplace di mana pembeli **tidak dapat menghapus ulasan secara mandiri** (hanya boleh mengedit 1x dalam 30 hari); penyembunyian/penghapusan hanya boleh dilakukan melalui moderasi admin (`HIDDEN`/`DELETED`) guna mencegah pemerasan skor oleh penjual. | `src/modules/review/controller/admin.review.controller.ts` |
| **Anonymous Reviewer Masking** | Opsi privasi (`isAnonymous: true`) yang menyamarkan identitas pengulas menjadi `"***"` pada daftar ulasan publik `GET /reviews` *(dengan catatan perbaikan P1 untuk kebocoran di `GET /reviews/:id`)*. | `src/modules/review/service/review.service.ts` (`getProductReviews`) |

---

## 2. Istilah Mesin Rating (*Dual Rating Engine*)

| Istilah | Penjelasan Sederhana | Lokasi di Kode Sumber |
|---|---|---|
| **Anti-Auto-5-Star Policy** | Prinsip transparansi Larisin: sistem **tidak pernah** memberikan rating bintang 5 otomatis ketika pembeli tidak menulis ulasan; jumlah penjualan (`totalSold`) selalu ditampilkan terpisah dari jumlah ulasan (`totalReviews`). | `src/modules/review/service/review.service.ts` (`recalculateProductAggregate`) |
| **Arithmetic Mean (`averageRating`)** | Rata-rata bintang murni (total bintang ÷ jumlah ulasan `PUBLISHED`). Dipakai sebagai angka utama yang **ditampilkan ke mata pengguna** di UI agar jujur dan mudah diverifikasi manual. | `src/modules/review/service/review.service.ts` (`recalculateProductAggregate`) |
| **Bayesian Average (`bayesianScore`)** | Skor berbobot dengan rumus `(C × m + sumRatings) / (C + totalReviews)` memakai konstanta aktual **`C = 10`** (bobot prior) dan **`m = 4.2`** (rata-rata prior). Dipakai untuk **peringkat/sorting internal** agar produk baru dengan 1 ulasan 5★ tidak langsung menyalip produk bereputasi 200 ulasan 4.9★. | `src/modules/review/service/review.service.ts` (`recalculateProductAggregate`) |
| **Product Catalog Denormalization** | Penyalinan hasil agregasi (`newAverageRating` → `Product.rating`, `newBayesianScore` → `Product.ratingScore`, `totalReviews` → `Product.reviewCount`) ke database katalog secara asinkron lewat event `review.rating.updated` agar halaman katalog cepat tanpa *cross-database JOIN*. | `src/modules/product-catalog/service/product-event.listener.ts` |
| **`meta.aggregate` Pass-Through** | Fitur khusus di `ResponseInterceptor` yang memindahkan ringkasan rating (`averageRating`, `bayesianRating`, `totalReviews`, `distribution`) ke dalam objek `meta.aggregate` tanpa menghapus paginasi standar. | `src/core/interceptors/ResponseInterceptor.ts` |

---

## 3. Istilah Unggah Media & File Gateway

| Istilah | Penjelasan Sederhana | Lokasi di Kode Sumber |
|---|---|---|
| **Review-First Media Upload** | Urutan unggah aktual monolith: frontend memanggil `POST /api/v1/reviews` dulu untuk mendapatkan `reviewId`, baru kemudian mengunggah foto/video ke `POST /api/v1/reviews/:reviewId/media/*`. | `src/modules/review/controller/review-media.controller.ts` |
| **File Gateway WebP Pipeline** | Layanan eksternal penyimpanan media (`FILE_GATEWAY_BASE_URL`, token `REVIEW_FILE_GATEWAY_TOKEN`) yang secara otomatis mengonversi foto ulasan ke format WebP (maksimal 1920×1080) di folder `reviews/{reviewId}/photos`. | `src/core/infrastructure/file-gateway/file-gateway.adapter.ts` |
| **4-Step Multipart Video Upload** | Alur unggah video berkapasitas besar (hingga 50 MB, dipecah per chunk **5 MB**) yang terdiri dari `video/initiate` → unggah chunk (`PUT` langsung atau `video/part`) → `video/complete` (atau `video/abort` saat batal), dilacak lewat tabel `VideoUploadSession` (kedaluwarsa 24 jam). | `src/modules/review/controller/review-media.controller.ts` |
| **Direct PUT vs Monolith `/part` Proxy** | Saat browser gagal membaca header `ETag` dari presigned URL MinIO akibat kebijakan CORS, frontend secara otomatis beralih mengirim potongan video melalui endpoint proxy backend `POST /reviews/:reviewId/media/video/part`. | `src/modules/review/controller/review-media.controller.ts` (`uploadVideoPart`) |
| **Non-Destructive Post-Submit Recovery** | Pola UX frontend: jika pembuatan ulasan teks sukses tetapi unggah foto/video gagal, modal tetap terbuka menyimpan `submittedReviewId` sehingga pembeli cukup menekan *"Coba Unggah Ulang Media"* tanpa membuat ulasan ganda. | Lihat [B2C Order-Review Sync & Wizard](../60-frontend-integration/b2c-order-review-sync-and-wizard.md) |
| **Atomic Edit Quota Protection** | Pola UX frontend saat mengedit ulasan: media baru diunggah lebih dulu sebelum menembak `PATCH /reviews/:id` agar kegagalan jaringan saat upload tidak membakar kuota 1x edit. | Lihat [B2C Order-Review Sync & Wizard](../60-frontend-integration/b2c-order-review-sync-and-wizard.md) |

---

## 4. Istilah Diskusi, Vote, Scheduler & Sinkronisasi

| Istilah | Penjelasan Sederhana | Lokasi di Kode Sumber |
|---|---|---|
| **1-Level Comment Nesting** | Batasan struktur diskusi pada ulasan: komentar induk (`parentId: null`) hanya boleh dibalas 1 tingkat (`parentComment.parentId === null`) agar tampilan balasan tidak menjorok terlalu dalam di layar ponsel. | `src/modules/review/service/comment.service.ts` (`addComment`) |
| **Soft Delete Comment** | Penghapusan komentar tidak membuang baris dari database, melainkan mengubah `isDeleted = true` agar struktur balasan di bawahnya tidak putus. | `src/modules/review/service/comment.service.ts` (`deleteComment`) |
| **Helpful-Only Vote Toggle** | Mekanisme suara terbantu tunggal (`ReviewVote` dengan constraint unik `(reviewId, userId)`): klik pertama menambah `helpfulVotes` (`{ helpful: true }`), klik kedua membatalkannya (`{ helpful: false }`), tanpa tombol *Not Helpful*. | `src/modules/review/service/review.service.ts` (`toggleHelpfulVote`) |
| **4-Tier Zero-Polling Reactive Sync** | Arsitektur sinkronisasi UI B2C tanpa polling & tanpa tombol Refresh manual: (1) Optimistic TanStack Query mutation `0ms`, (2) `refetchOnWindowFocus`/`visibilitychange`, (3) sinkronisasi antar-tab `BroadcastChannel('larisin-order-review-sync')`, dan (4) revalidasi WebSocket. | Lihat [B2C Order-Review Sync & Wizard](../60-frontend-integration/b2c-order-review-sync-and-wizard.md) |
| **D+3 / D+14 / D+25 Review Nudge** | Jadwal pengingat bertahap dari `ReviewScheduler` (`00:00` setiap hari) bagi kelayakan `PENDING` yang belum diulas, memancarkan event `review.reminder` (`D3`, `D14`, `D25`) `[Orphan — Belum Ada Listener di NotificationModule]` (saat ini belum mengirim email/push notifikasi ke pembeli). | `src/modules/review/service/review.scheduler.ts` (`sendReviewReminders`) |
| **Orphan Domain Events** | Event `EventEmitter2` yang sudah dipancarkan oleh `ReviewModule` (`review.created` dan `review.reminder`) tetapi saat ini belum memiliki handler `@OnEvent(...)` di `NotificationModule` atau modul lain. | `src/modules/review/service/review.service.ts`, `review.scheduler.ts` |
| **Video Session GC (`cleanupExpiredVideoSessions`)** | Cron job tiap jam (`EVERY_HOUR`) yang membatalkan sesi unggah multipart kedaluwarsa (`INITIATED`/`UPLOADING`) di File Gateway dan menghapus barisnya dari `video_upload_sessions`. | `src/modules/review/service/review.scheduler.ts` (`cleanupExpiredVideoSessions`) |
