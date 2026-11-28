---
title: "ADR-0004: Jendela Edit 30 Hari, Kuota 1x Edit & Kebijakan Media Terbuka"
module: review-module
doc_type: adr
status: accepted
owner: "@team-review"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/review/service/review.service.ts
  - src/modules/review/controller/review.controller.ts
  - src/modules/review/controller/review-media.controller.ts
  - src/modules/review/dto/update-review.dto.ts
  - src/prisma/review/schema.prisma
---

# ADR-0004: Jendela Edit 30 Hari, Kuota 1× Edit & Kebijakan Media Terbuka

## Context and Problem Statement

Pada implementasi sebelumnya, kebijakan perubahan ulasan di Larisin mengalami 3 inkonsistensi serius:

1. **Inkonsistensi Durasi Edit**: Dokumentasi lama pernah menyebut jendela edit 72 jam, sementara kode backend `ReviewService.createReview()` menetapkan `editableUntil = createdAt + 30 hari`.
2. **Edit Tanpa Batas Kuota**: Pembeli awalnya dapat mengedit ulasan berkali-kali selama 30 hari, membuka celah penyalahgunaan (*abuse* bolak-balik bintang 1 ↔ bintang 5 untuk menekan penjual).
3. **Kontradiksi Kebijakan Media**: Frontend `EditReviewModal.tsx` sempat menampilkan pesan hardcode *"Media tidak dapat diubah untuk menjaga keaslian ulasan"*, padahal backend `ReviewMediaController` tetap mengizinkan penambahan dan penghapusan media selama jendela 30 hari. Mengunci media juga melanggar kebutuhan privasi nyata (pembeli tidak sengaja mengunggah foto label resi berisi alamat/nomor HP — relevan dengan UU PDP No. 27/2022) serta menghalangi pembeli memperbarui foto setelah pemakaian beberapa minggu atau pasca-penggantian barang garansi.

Kebijakan tunggal apa yang harus diterapkan di seluruh lapisan Backend dan Frontend untuk pengeditan teks, rating, dan media ulasan?

---

## Decision Drivers

- **Kepatuhan Privasi (UU PDP No. 27/2022)**: Pembeli harus dapat menghapus foto/video ulasan yang tidak sengaja memuat data pribadi (PII) seperti resi pengiriman atau wajah.
- **Standar UX E-Commerce Indonesia 2026**: Selaras dengan Shopee (kuota 1× edit, media dapat diubah) dan Tokopedia (jendela 30 hari, media dapat diubah).
- **Anti-Abuse & Anti-Pemerasan**: Membatasi jumlah perubahan agar ulasan tidak dijadikan alat tawar-menawar berulang terhadap penjual.
- **Transparansi Publik**: Pembaca ulasan berhak mengetahui bahwa sebuah ulasan pernah diperbarui.

---

## Considered Options

- **Opsi 1**: Jendela edit singkat (72 jam) + media terkunci permanen setelah submit pertama.
- **Opsi 2**: Jendela edit 30 hari tanpa batas jumlah edit + media terbuka.
- **Opsi 3 (Terpilih)**: Jendela edit **30 hari sejak ulasan dibuat** (`editableUntil`), kuota ketat **maksimal 1 kali edit** (`editCount < 1`), **kebijakan media terbuka** (tambah/hapus foto & video dengan batas UI 5 foto + 1 video), serta **label publik `(Diubah)`** dengan `lastEditedAt`.

---

## Decision Outcome

Opsi terpilih: **Opsi 3**, karena menyeimbangkan perlindungan privasi pembeli, relevansi ulasan pasca-pemakaian, transparansi publik, dan pencegahan penyalahgunaan.

Aturan yang diimplementasikan pada `src/modules/review/service/review.service.ts` dan `src/prisma/review/schema.prisma`:

1. **Jendela 30 Hari**: Saat `createReview()`, backend mengisi `editableUntil = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)`, `isEdited = false`, dan `editCount = 0`.
2. **Kuota 1× Edit**: Pada `updateReview()`, backend memverifikasi `review.editableUntil >= now` dan `review.editCount < 1`, lalu di dalam transaksi atomik menetapkan `isEdited: true`, `editCount: { increment: 1 }`, dan `lastEditedAt: now`.
3. **Unlocked Media Policy**:
   - Pembeli dapat menghapus media eksisting melalui `DELETE /api/v1/reviews/:reviewId/media/:mediaId` maupun field `mediaToRemove` di `PATCH /api/v1/reviews/:id`, serta mengunggah foto/video baru melalui `ReviewMediaController` (atau `mediaToAdd`).
   - Pada UI `EditReviewModal.tsx`, unggahan media baru dieksekusi **sebelum** `PATCH /api/v1/reviews/:id` (*Atomic Edit Quota Protection*) agar kegagalan jaringan saat upload media tidak menghanguskan kuota 1× edit.
4. **Transparansi UI**: `GET /api/v1/reviews` mengembalikan `isEdited`, `editCount`, dan `lastEditedAt` sehingga Storefront menampilkan penanda `(Diubah)`.
5. **Sinkronisasi Rating**: Jika `newRating !== oldRating`, transaksi langsung menjalankan `recalculateProductAggregate()` dan memancarkan `review.rating.updated`.

### Positive Consequences

- **Kepatuhan Privasi & Pengalaman Pemakaian Nyata**: Pembeli dapat menghapus foto yang mengandung PII atau memperbarui ulasan setelah 2–3 minggu pemakaian produk.
- **Satu Sumber Kebenaran (`canEdit`)**: Backend menghitung `canEdit` secara konsisten pada `getReviewEligibilities()` dan `getReviewById()` sehingga UI tidak perlu menebak aturan edit secara terpisah.
- **Anti-Spam Edit**: Kuota 1× mencegah perubahan rating bolak-balik yang mengganggu stabilitas agregat produk.

### Negative Consequences

- **Belum Ada Tabel `ReviewRevision` Immutable**: Versi teks/rating/media sebelum diedit langsung ditimpa pada tabel `reviews`; belum ada audit snapshot revisi untuk keperluan sengketa.
- **Penghapusan File Fisik Belum Dipanggil di File Gateway**: Baik `ReviewMediaController.deleteMedia()` maupun `updateReview()` (`mediaToRemove`) baru menghapus baris `ReviewMedia` di PostgreSQL tanpa memanggil `FileGatewayAdapter.deleteFile(fileId)` (berpotensi meninggalkan *orphan object* di MinIO).
- **Celah Penegakan Kuota & Window pada `ReviewMediaController`**: `POST /reviews/:reviewId/media/photo` dan `POST /reviews/:reviewId/media/video/initiate` belum memeriksa `review.editableUntil`, `review.editCount`, maupun batas 5 foto / 1 video di sisi server.
- **Revisit Trigger**: Ketika fitur sengketa ulasan (*review dispute*) dan otomasi *orphan storage cleanup* masuk roadmap, tambahkan tabel `ReviewRevision`, pindahkan file terhapus ke arsip privat 90 hari, dan satukan validasi kuota media di domain policy backend.

---

## Pros and Cons of the Options

### Opsi 1: Edit 72 Jam + Media Terkunci

- **Good**, karena sangat meminimalkan perubahan data setelah ulasan terbit.
- **Bad**, karena 72 jam terlalu singkat untuk mendeteksi cacat pemakaian produk, serta mengunci media melanggar prinsip koreksi data pribadi (UU PDP) dan mengecewakan pembeli yang salah unggah foto.

### Opsi 2: Edit 30 Hari Tanpa Batas Kuota

- **Good**, karena sangat fleksibel bagi pembeli.
- **Bad**, karena rentan dimanfaatkan untuk menekan penjual dengan ancaman perubahan rating berulang-ulang dan memicu rekalkulasi agregat berkali-kali.

### Opsi 3: Edit 30 Hari + Kuota 1× + Media Terbuka + Badge `(Diubah)`

- **Good**, karena memberikan ruang koreksi yang manusiawi dan sesuai standar Shopee/Tokopedia sambil menjaga keaslian dan ketahanan terhadap penyalahgunaan.
- **Bad**, karena menuntut koordinasi ketat di frontend (*Atomic Edit Quota Protection*) dan penyempurnaan validasi kuota media serta cleanup File Gateway di backend.
