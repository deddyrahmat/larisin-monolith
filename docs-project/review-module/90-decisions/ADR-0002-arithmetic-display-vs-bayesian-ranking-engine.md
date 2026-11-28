---
title: "ADR-0002: Pemisahan Arithmetic Mean (Tampilan) vs Bayesian Score (Ranking)"
module: review-module
doc_type: adr
status: accepted
owner: "@team-review"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/review/service/review.service.ts
  - src/modules/product-catalog/service/product-event.listener.ts
  - src/prisma/review/schema.prisma
  - src/core/interceptors/ResponseInterceptor.ts
---

# ADR-0002: Pemisahan Arithmetic Mean (Tampilan) vs Bayesian Score (Ranking)

## Context and Problem Statement

Pada implementasi awal sistem ulasan Larisin, fungsi agregasi menghitung **Bayesian Average** lalu menyimpannya langsung ke kolom `averageRating` dan menyinkronkannya ke `Product.rating`. Akibatnya, produk baru yang memiliki tepat 1 ulasan bintang 5 justru tampil di halaman produk dengan angka **4.3★** (tertarik ke prior global `4.2`), bukan **5.0★**. Hal ini bertentangan dengan ekspektasi pembeli di marketplace modern (Shopee, Tokopedia, Amazon) serta menimbulkan komplain dari penjual karena angka bintang tidak cocok dengan daftar ulasan aktual.

Sebaliknya, apabila sistem hanya mengandalkan rata-rata aritmetika murni untuk seluruh kebutuhan—termasuk *sorting* "Rating Tertinggi" di halaman pencarian—produk baru dengan 1 ulasan bintang 5 (5.0) akan selalu mengalahkan produk unggulan dengan 1.000 ulasan bintang 4.9 (4.9). Bagaimana arsitektur *Rating Engine* memisahkan kebutuhan transparansi tampilan pengguna dari keadilan algoritma peringkat katalog?

---

## Decision Drivers

- **Transparansi & Kepercayaan Pembeli**: Angka bintang yang tampil di kartu produk dan halaman detail produk harus 100% cocok secara matematis dengan rata-rata ulasan `PUBLISHED` yang terlihat.
- **Keadilan Ranking Pencarian**: Algoritma *sorting* produk tidak boleh mudah dimanipulasi oleh produk dengan 1–2 ulasan bintang 5.
- **Idempotensi & Akurasi Agregat**: Perhitungan agregat harus dapat direkonstruksi langsung dari tabel `reviews` (`GROUP BY rating`), bukan sekadar increment/decrement inkremental yang rawan *drift*.
- **Sinkronisasi Katalog Produk**: `product-catalog` membutuhkan kedua metrik sekaligus (`rating` dan `ratingScore`) agar halaman pencarian dapat mengurutkan produk secara cepat tanpa query lintas-database.

---

## Considered Options

- **Opsi 1**: Hanya menyimpan dan menggunakan **Arithmetic Mean** untuk tampilan sekaligus ranking.
- **Opsi 2**: Hanya menyimpan dan menggunakan **Bayesian Average** untuk tampilan sekaligus ranking.
- **Opsi 3 (Terpilih)**: **Dual-Metric Rating Engine** — memisahkan `averageRating` (Arithmetic Mean untuk tampilan UI) dan `bayesianScore` (Bayesian Average untuk ranking/sorting internal) dalam `ProductRatingAggregate` dan disinkronkan ke `Product`.

---

## Decision Outcome

Opsi terpilih: **Opsi 3**, karena memenuhi prinsip *Separation of Concerns* antara lapisan presentasi (jujur secara matematis) dan lapisan pencarian/ranking (tahan terhadap bias sampel kecil).

Rumus yang diterapkan di `ReviewService.recalculateProductAggregate()` (`src/modules/review/service/review.service.ts`):

1. Agregasi langsung dari sumber: `prisma.review.groupBy({ where: { productId, status: 'PUBLISHED' }, by: ['rating'], _count: true })`.
2. **Arithmetic Mean (`averageRating`)**:
   - `arithmeticAverage = totalReviews > 0 ? totalScore / totalReviews : 0`
   - Disimpan ke `ProductRatingAggregate.averageRating` dan disinkronkan ke `Product.rating` via event `review.rating.updated`.
3. **Bayesian Score (`bayesianScore`)**:
   - Konstanta saat ini: `C = 10` (bobot kepercayaan / minimum prior review) dan `m = 4.2` (prior rata-rata global).
   - `bayesianScore = (C * m + totalReviews * arithmeticAverage) / (C + totalReviews)`
   - Disimpan ke `ProductRatingAggregate.bayesianScore` dan disinkronkan ke `Product.ratingScore` via event `review.rating.updated`.
4. **On-the-Fly Self-Heal Read**: Apabila `GET /api/v1/reviews?productId=...` menemukan `total > 0` namun baris `ProductRatingAggregate` belum tersedia, `getProductReviews()` menghitung kedua metrik secara langsung dan melakukan `upsert` di latar belakang.

### Positive Consequences

- **UX Jujur & Konsisten**: 1 ulasan bintang 5 tampil `5.0` di kartu produk maupun histogram ulasan (`meta.aggregate.averageRating`), menghilangkan kebingungan pembeli dan keluhan penjual.
- **Ranking Katalog Stabil**: Produk dengan 1 ulasan 5★ mendapat `bayesianScore = (10 × 4.2 + 1 × 5.0) / 11 = 4.27`, sementara produk dengan 500 ulasan 4.8★ mendapat `(10 × 4.2 + 500 × 4.8) / 510 = 4.79`, sehingga produk tepercaya tetap unggul di ranking.
- **Tahan Drift Inkremental**: Menggunakan `groupBy` dari baris `PUBLISHED` menjamin hitungan selalu akurat untuk operasi create maupun edit rating.

### Negative Consequences

- **Event Di-emit Sebelum Commit Transaksi**: Saat ini `recalculateProductAggregate()` memanggil `this.eventEmitter.emit('review.rating.updated', ...)` di dalam callback `prisma.$transaction(...)`. Jika transaksi batal/rollback setelah emit, `ProductEventListener` berisiko menerima event "hantu". Mitigasi target: pindahkan `emit()` tepat setelah `await this.prisma.$transaction(...)` selesai commit.
- **Belum Ada Advisory Lock per Produk**: Pada lonjakan *concurrency* tinggi untuk produk yang sama, dua transaksi `groupBy` + `upsert` paralel masih berpotensi saling menimpa dengan snapshot lama. Mitigasi target: tambahkan `pg_advisory_xact_lock(hashtext(productId))` di awal rekalkulasi.
- **Konstanta `C = 10` dan `m = 4.2` Masih Hardcoded**: Belum dihitung dinamis harian dari rata-rata global seluruh produk.
- **Celah Moderasi Admin**: `AdminReviewController.updateStatus()` saat ini belum memanggil `recalculateProductAggregate()` saat menyembunyikan/menghapus ulasan (tercatat di [Audit Keamanan & RBAC](../99-history/2026-review-security-and-rbac-gap-audit.md)).
- **Revisit Trigger**: Ketika satu produk populer melampaui > 50.000 ulasan sehingga `groupBy` sinkron dalam transaksi menambah latensi tulis, pindahkan rekalkulasi ke *debounced queue* (mis. BullMQ) atau materialized incremental counter dengan advisory lock.

---

## Pros and Cons of the Options

### Opsi 1: Arithmetic Mean Tunggal

- **Good**, karena sangat sederhana dan transparan di UI.
- **Bad**, karena hasil sorting "Rating Tertinggi" di katalog didominasi produk baru dengan 1 ulasan bintang 5, menurunkan konversi pencarian.

### Opsi 2: Bayesian Average Tunggal

- **Good**, karena melindungi ranking dari sampel kecil dan hanya butuh 1 kolom rating.
- **Bad**, karena merusak kepercayaan pembeli dan penjual di halaman produk (1 ulasan 5★ tampil 4.27★ / 4.3★).

### Opsi 3: Dual-Metric (`averageRating` + `bayesianScore`)

- **Good**, karena memenuhi standar industri e-commerce (Shopee/Tokopedia/Amazon) untuk akurasi UI sekaligus kualitas ranking.
- **Bad**, karena membutuhkan 2 kolom pada `ProductRatingAggregate` & `Product` serta disiplin frontend agar selalu menampilkan `averageRating` dan tidak pernah menampilkan `bayesianScore`.
