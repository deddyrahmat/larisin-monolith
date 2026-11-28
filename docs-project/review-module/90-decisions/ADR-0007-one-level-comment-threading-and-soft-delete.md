---
title: "ADR-0007: Thread Komentar Maksimal 1 Level & Soft-Delete Audit Trail"
module: review-module
doc_type: adr
status: accepted
owner: "@team-review"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/review/controller/comment.controller.ts
  - src/modules/review/service/comment.service.ts
  - src/modules/review/service/review.service.ts
  - src/prisma/review/schema.prisma
---

# ADR-0007: Thread Komentar Maksimal 1 Level & Soft-Delete Audit Trail

## Context and Problem Statement

Fitur diskusi di bawah sebuah ulasan produk dibutuhkan agar penjual dapat merespons keluhan atau ucapan terima kasih pembeli, dan agar pengguna lain dapat menanyakan detail pemakaian produk. Namun, struktur komentar yang tidak dibatasi kedalamannya (*unlimited nested threading* seperti forum Reddit) menciptakan tiga masalah di layar mobile e-commerce:

1. **Degradasi UI Mobile**: Indentasi berulang menyempitkan lebar teks di layar smartphone.
2. **Kompleksitas Query Database**: Membutuhkan *recursive CTE* di PostgreSQL atau banyak query bertingkat untuk merender satu halaman ulasan.
3. **Hilangnya Jejak Moderasi**: Jika komentar bermasalah dihapus fisik (*hard delete*), rantai balasan di bawahnya bisa putus dan bukti audit sengketa hilang.

Bagaimana struktur relasi data dan kebijakan penghapusan komentar ulasan yang optimal bagi `review-module`?

---

## Decision Drivers

- **Keterbacaan Mobile-First**: Diskusi ulasan di halaman produk harus ringkas dan mudah dipindai pembeli pada layar 360px–430px.
- **Efisiensi Query ORM**: Seluruh komentar dan balasannya harus dapat dimuat dalam satu Prisma `include` terprediksi tanpa *recursive SQL*.
- **Audit Trail & Integritas Relasional**: Komentar yang dihapus tidak boleh memutus integritas historis atau menghilangkan bukti pelanggaran.

---

## Considered Options

- **Opsi 1**: *Flat comments* tanpa relasi balasan (`parentId`), diurutkan kronologis saja.
- **Opsi 2**: *Unlimited nested threading* (kedalaman tak terbatas) dengan *hard delete* cascade.
- **Opsi 3 (Terpilih)**: **Struktur 2 Lapisan (Root Comment + Maksimal 1 Level Reply)** melalui self-relation `parentId` pada `ReviewComment`, dikombinasikan dengan **Soft-Delete (`isDeleted = true`)**.

---

## Decision Outcome

Opsi terpilih: **Opsi 3**, sebagaimana diimplementasikan di `src/prisma/review/schema.prisma` dan `src/modules/review/service/comment.service.ts`.

Mekanisme yang diberlakukan:

1. **Pembatasan 1 Level Bersarang**:
   - Model `ReviewComment` memiliki self-relation opsional `parentId` (`onDelete: SetNull`) dan `replies ReviewComment[]`.
   - Di `CommentService.addComment()`, jika `parentId` dikirim:
     - Memastikan `parentComment` eksis dan `parentComment.reviewId === reviewId`.
     - Memastikan `!parentComment.parentId`; jika `parentComment` sendiri sudah merupakan balasan, backend menolak dengan HTTP `400 Bad Request` (`"Nested replies are limited to 1 level deep (Reply to top level only)"`).
2. **Soft-Delete (`isDeleted = true`)**:
   - `CommentService.deleteComment()` memperbarui kolom `isDeleted: true` alih-alih menghapus baris dari `review_comments`.
   - `ReviewService.getProductReviews()` menyaring komentar aktif dengan `where: { isDeleted: false }` baik pada komentar utama maupun `replies`.

### Positive Consequences

- **Query Tunggal & Cepat**: Prisma cukup melakukan 1 tingkat `include: { replies: { where: { isDeleted: false } } }` tanpa *recursive CTE*.
- **UI Mobile Rapi**: Maksimal hanya ada 1 tingkat indentasi di bawah komentar utama (ideal untuk pola *Balasan Penjual* dan *Tanya-Jawab Pembeli*).
- **Jejak Audit Terjaga**: Baris komentar yang dihapus tetap ada di database `larisin_reviews` untuk audit moderasi maupun penyelidikan sengketa.

### Negative Consequences

- **Bug Duplikasi Reply pada `getProductReviews()` (Perlu Perbaikan)**: Query pada `src/modules/review/service/review.service.ts` baris 680–683 memakai `comments: { where: { isDeleted: false }, include: { replies: { where: { isDeleted: false } } } }` **tanpa** `parentId: null` pada klausa `where` luar. Akibatnya, komentar balasan ikut dikembalikan di root `comments[]` sekaligus di dalam `parent.replies[]`. Mitigasi sementara: Frontend wajib menyaring `!c.parentId` pada root list (lihat [B2C Product Reviews & Media UX](../60-frontend-integration/b2c-product-reviews-and-media-ux.md)).
- **Celah Role & Otorisasi pada `CommentController` (P0 Blocker)**:
  - `addComment()` mengecek `primaryRole === 'VENDOR'` alih-alih `VENDOR_OWNER`/`VENDOR_STAFF` dan tidak mengecek `SUPER_ADMIN` atau kepemilikan `review.shopId`.
  - `deleteComment()` membaca `req.user.role` (selalu `undefined`) sehingga Admin/Super Admin tidak dapat menghapus komentar milik user lain, dan melempar `BadRequestAppException` (400) dengan `ErrorCode.FORBIDDEN` alih-alih `ForbiddenAppException` (403).
- **Placeholder Teks Terhapus Tidak Ditampilkan di Publik**: Karena query menyaring `isDeleted: false`, komentar root yang dihapus beserta relasi visual ke `replies`-nya langsung hilang dari tampilan root (tidak tampil sebagai `"[Komentar telah dihapus]"`).
- **Revisit Trigger**: Jika suatu saat produk memerlukan fitur forum diskusi komunitas mendalam, pisahkan fitur tersebut menjadi modul Q&A Produk (*Product Q&A*) tersendiri alih-alih memperdalam nested comment di `review-module`.

---

## Pros and Cons of the Options

### Opsi 1: Flat Comments Tanpa `parentId`

- **Good**, karena skema dan query paling sederhana.
- **Bad**, karena sulit mengaitkan balasan penjual atau tanggapan pembeli ke komentar spesifik ketika diskusi sudah ramai.

### Opsi 2: Unlimited Nested Threading + Hard Delete

- **Good**, karena sangat ekspresif seperti forum diskusi.
- **Bad**, karena merusak tata letak mobile, berat di query rekursif, dan *hard delete* menghilangkan bukti moderasi/audit.

### Opsi 3: Maksimal 1 Level Reply + Soft-Delete (`isDeleted`)

- **Good**, karena pas untuk kebutuhan e-commerce (Seller Reply + 1 tingkat balasan), ramah mobile, cepat di-query, dan menyimpan audit trail.
- **Bad**, karena memerlukan filter `parentId: null` pada query root agar reply tidak terduplikasi dan memerlukan perbaikan mapping role di `CommentController`.
