---
title: "ADR-0003: Kebijakan Anti Auto-5-Star & Larangan Self-Delete oleh Pembeli"
module: review-module
doc_type: adr
status: accepted
owner: "@team-review"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/review/controller/review.controller.ts
  - src/modules/review/controller/admin.review.controller.ts
  - src/modules/review/service/review.scheduler.ts
  - src/modules/product-catalog/service/product-event.listener.ts
  - src/prisma/review/schema.prisma
---

# ADR-0003: Kebijakan Anti Auto-5-Star & Larangan Self-Delete oleh Pembeli

## Context and Problem Statement

Dua dilema produk yang paling sering muncul pada desain sistem ulasan marketplace adalah:

1. **Pesanan selesai yang tidak diulas pembeli**: Mayoritas pembeli (sering kali 70–85%) tidak menuliskan ulasan setelah barang diterima. Beberapa sistem lama atau toko ingin memberikan *auto-rating* bintang 5 otomatis setelah masa ulasan 30 hari habis agar produk terlihat memiliki rating tinggi.
2. **Permintaan penghapusan ulasan oleh pembeli**: Setelah memberikan ulasan negatif (bintang 1–2), pembeli kadang mendapat tekanan/bujukan dari penjual (misalnya iming-iming voucher atau *harassment* di chat) agar menghapus ulasan tersebut, atau pembeli ingin menghapus ulasannya sendiri secara sepihak.

Bagaimana kebijakan domain `review-module` menjaga integritas jangka panjang ekosistem ulasan Larisin terhadap kedua kasus tersebut?

---

## Decision Drivers

- **Kredibilitas Rating Produk**: Rating produk harus mencerminkan opini autentik pembeli aktif, bukan inflasi buatan sistem.
- **Perlindungan Pembeli dari Koersi Penjual**: Sistem tidak boleh memfasilitasi mekanisme penghapusan ulasan jujur di bawah tekanan penjual.
- **Audit Trail & Kepatuhan Hukum**: Seluruh ulasan yang pernah terbit harus tetap memiliki jejak data di database untuk penanganan sengketa, investigasi fraud, maupun moderasi pelanggaran konten.
- **Konversi Produk Baru yang Laku**: Produk yang sudah terjual banyak tetapi belum punya ulasan tetap harus tampak kredibel bagi calon pembeli.

---

## Considered Options

- **Opsi 1**: Memberikan auto-rating bintang 5 setelah 30 hari tidak diulas + mengizinkan endpoint `DELETE /api/v1/reviews/:id` oleh pembeli.
- **Opsi 2**: Tidak ada auto-rating, tetapi mengizinkan pembeli menghapus ulasan sendiri (*hard/soft delete*) tanpa batas waktu.
- **Opsi 3 (Terpilih)**: **Anti Auto-5-Star** (diganti strategi 3 pilar: pemisahan `totalSold`, Bayesian ranking, dan reminder D+3/D+14/D+25) + **No User Self-Delete** (penghapusan/penyembunyian hanya melalui moderasi Admin dengan status `HIDDEN`/`DELETED` sebagai *soft-delete*).

---

## Decision Outcome

Opsi terpilih: **Opsi 3**, selaras dengan praktik *marketplace* Tier-1 (Shopee & Amazon) untuk menjaga keaslian ulasan.

Implementasi pada codebase:

1. **Anti Auto-5-Star**:
   - `ReviewScheduler.markExpiredEligibilities()` (`@Cron(CronExpression.EVERY_DAY_AT_1AM)`) hanya menandai `ReviewEligibility.status = 'EXPIRED'` ketika `expiresAt < now()` — **tidak pernah** membuat record `Review` otomatis.
   - `ProductEventListener.handleSuborderCompleted()` menambah `Product.totalSold` secara terpisah dari `Product.reviewCount`, sehingga Storefront menampilkan `"Belum ada ulasan · Terjual 45"` alih-alih angka palsu `5.0` atau `0.0★`.
   - `ReviewScheduler.sendReviewReminders()` (`@Cron(CronExpression.EVERY_DAY_AT_MIDNIGHT)`) memancarkan event `review.reminder` pada D+3, D+14, dan D+25 untuk mendorong pembeli mengulas secara organik.
2. **No User Self-Delete**:
   - `ReviewController` **tidak mengekspos** endpoint `DELETE /api/v1/reviews/:id` bagi pembeli.
   - Apabila pembeli salah mengunggah foto sensitif atau berubah pikiran setelah solusi garansi penjual, pembeli difasilitasi melalui **Edit Review** (maks 1× dalam 30 hari, termasuk penghapusan media — lihat [ADR-0004](./ADR-0004-thirty-day-edit-window-and-unlocked-media-policy.md)).
   - Penyembunyian (`HIDDEN`) atau penghapusan logis (`DELETED`) hanya dapat dilakukan melalui moderasi platform pada `AdminReviewController` (`PUT /api/v1/admin/reviews/:id/status`), dan baris tetap dipertahankan di PostgreSQL untuk *audit trail*.

### Positive Consequences

- **Anti Inflasi Rating**: Produk berkualitas rendah tidak bisa meraih bintang 5.0 hanya karena pembeli malas menulis ulasan.
- **Anti Koersi Penjual**: Penjual tidak dapat memaksa pembeli "menghapus" ulasan bintang 1; jika penjual benar-benar menyelesaikan masalah (retur/penggantian barang), pembeli dapat secara jujur memperbarui ulasan 1× disertai badge `(Diubah)`.
- **Audit Trail Utuh**: Seluruh riwayat ulasan yang dimoderasi (`HIDDEN`/`DELETED`) tetap tersimpan di `reviews` untuk keperluan investigasi dan kepatuhan.

### Negative Consequences

- **Volume Ulasan Awal Lebih Lambat**: Tanpa auto-5★, produk baru membutuhkan waktu lebih lama untuk mengumpulkan ulasan pertama. Mitigasi: tampilan `totalSold` terpisah dan pengingat berkala D+3/D+14/D+25.
- **Ketergantungan pada Tim CS/Admin untuk Penghapusan Khusus**: Jika pembeli melewati batas edit 30 hari dan mengajukan permintaan penghapusan data pribadi (UU PDP), permohonan harus diproses oleh Admin via moderasi.
- **Gap Konsumen Event Reminder**: Saat ini `NotificationListener` (`src/modules/notification/service/notification.listener.ts`) belum memiliki handler `@OnEvent('review.reminder')`, sehingga pilar *nudge notification* D+3/D+14/D+25 belum sampai ke email/push pembeli sampai listener ditambahkan.
- **Revisit Trigger**: Apabila regulasi privasi mengharuskan tombol *right-to-erasure* mandiri pasca-30 hari, tambahkan fitur **"Anonimkan Ulasan Saya"** (`isAnonymous = true` + hapus media) alih-alih menghapus rating dari agregat produk.

---

## Pros and Cons of the Options

### Opsi 1: Auto-5-Star + User Self-Delete

- **Good**, karena jumlah ulasan terlihat tinggi dengan cepat dan tiket CS terkait permintaan hapus ulasan berkurang.
- **Bad**, karena menghancurkan kepercayaan pembeli terhadap rating Larisin dan membuka celah besar pemaksaan penghapusan ulasan oleh penjual nakal.

### Opsi 2: Tanpa Auto-5-Star, dengan User Self-Delete

- **Good**, karena bebas dari inflasi auto-rating.
- **Bad**, karena ulasan negatif yang valid tetap rentan hilang akibat tekanan penjual atau *review manipulation*, serta merusak konsistensi agregat historis.

### Opsi 3: Anti Auto-5-Star + No User Self-Delete (Admin Moderation Only)

- **Good**, karena memaksimalkan integritas data ulasan, melindungi pembeli, dan tetap memberi jalur koreksi wajar via kuota edit 1× (30 hari).
- **Bad**, karena memerlukan disiplin UI untuk menampilkan `totalSold` secara terpisah dan membutuhkan proses moderasi Admin yang responsif (serta perbaikan P0 blocker RBAC Admin).
