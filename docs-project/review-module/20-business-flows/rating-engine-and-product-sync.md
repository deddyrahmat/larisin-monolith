---
title: Mesin Rating Dual-Metric & Sinkronisasi Katalog Produk (Rating Engine & Product Sync)
module: review-module
doc_type: explanation
status: stable
owner: "@team-review"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/review/service/review.service.ts
  - src/modules/review/controller/admin.review.controller.ts
  - src/modules/review/contract/review.contract.ts
  - src/modules/review/contract/review-contract.impl.ts
  - src/modules/product-catalog/service/product-event.listener.ts
  - src/prisma/review/schema.prisma
  - scripts/seed/seed-review.ts
---

# Mesin Rating Dual-Metric & Sinkronisasi Katalog Produk (Rating Engine & Product Sync)

Dokumen ini menjelaskan filosofi **Anti-Auto-5★** pada ekosistem Larisin, arsitektur **Dual-Metric Rating Engine** yang memisahkan *Arithmetic Mean* (`averageRating`) untuk tampilan antarmuka pengguna dan *Bayesian Average* (`bayesianScore` dengan parameter `C = 10, m = 4.2`) untuk pemeringkatan internal katalog, mekanisme rekalkulasi agregat `recalculateProductAggregate()` berbasis Prisma `groupBy`, serta sinkronisasi lintas modul menuju `ProductCatalogModule` melalui event `review.rating.updated`.

---

## 1. Konteks, Aktor & Prakondisi

- **Tujuan Bisnis**:
  - **Anti-Auto-5★**: Produk baru atau produk yang sudah terjual (`totalSold > 0`) tetapi belum memiliki ulasan (`reviewCount === 0`) **tidak pernah** diberi rating 5.0 otomatis dan tidak boleh ditampilkan sebagai "0★" yang menipu; metrik penjualan (`totalSold`) dipisahkan secara tegas dari metrik ulasan (`reviewCount`).
  - **Fair Ranking via Dual-Metric**: Mencegah produk baru yang hanya memiliki 1 ulasan bintang 5 mengalahkan produk teruji dengan ratusan ulasan bintang 4.9 di hasil pencarian/rekomendasi, sambil tetap menampilkan rata-rata aritmetika jujur di halaman detail produk (PDP).
- **Aktor Terlibat**:
  - **`ReviewService`**: Menghitung ulang distribusi bintang 1–5, `averageRating`, dan `bayesianScore` pada tabel `product_rating_aggregates`, lalu memancarkan `review.rating.updated`.
  - **`ProductEventListener` (`ProductCatalogModule`)**: Mendengarkan `review.rating.updated` untuk menyalin metrik rating ke kolom denormalisasi `Product.{ rating, ratingScore, reviewCount }`, serta mendengarkan `suborder.completed` untuk menambah `Product.totalSold`.
  - **`ReviewContractImpl` (`REVIEW_CONTRACT`)**: Menyediakan pembacaan *in-process* `getProductRatingAggregate(productId)` bagi modul lain.
  - **Storefront B2C**: Membaca `meta.aggregate` dari `GET /api/v1/reviews` atau `GET /api/v1/reviews/product/:productId` untuk merender histogram distribusi bintang.
- **Prakondisi**:
  - Perubahan ulasan terjadi melalui `ReviewService.createReview()` atau `ReviewService.updateReview()` (dengan `ratingChanged === true`).
  - `EventEmitter2` aktif dalam proses monolith yang sama antara `ReviewModule` dan `ProductCatalogModule`.

---

## 2. Diagram Alur (Sequence Diagram)

```mermaid
sequenceDiagram
    autonumber
    participant Svc as ReviewService
    participant RevDB as ReviewPrismaService (larisin_reviews)
    participant Bus as EventEmitter2 (In-Process)
    participant ProdL as ProductEventListener (ProductCatalog)
    participant ProdDB as ProductPrismaService (larisin_products)

    Note over Svc,ProdDB: Fase 1 — Rekalkulasi Agregat pada Create / Edit Rating
    Svc->>RevDB: [di dalam $transaction] review.groupBy({ where: { productId, status: "PUBLISHED" }, by: ["rating"], _count: true })
    RevDB-->>Svc: Daftar jumlah ulasan per bintang (1..5)
    Svc->>Svc: Hitung totalReviews, arithmeticAverage, dan bayesianScore (C=10, m=4.2)
    Svc->>RevDB: [di dalam $transaction] productRatingAggregate.upsert({ productId, totalReviews, averageRating, bayesianScore, rating1..5Count })
    RevDB-->>Svc: updated ProductRatingAggregate
    Svc->>Bus: emit("review.rating.updated", { productId, newAverageRating, newBayesianScore, totalReviews, ratingDistribution })
    Note right of Svc: Event dipancarkan SEBELUM $transaction commit!
    Bus->>ProdL: handleReviewRatingUpdated(payload)
    ProdL->>ProdDB: product.update({ where: { id: productId }, data: { rating, ratingScore, reviewCount } })
    ProdDB-->>ProdL: Product diperbarui

    Note over Svc,ProdDB: Fase 2 — Lazy Self-Heal Agregat Saat Baca (GET /reviews?productId=...)
    Svc->>RevDB: productRatingAggregate.findUnique({ where: { productId } })
    alt Baris aggregate null tetapi total ulasan PUBLISHED > 0
        Svc->>RevDB: review.groupBy({ where: { productId, status: "PUBLISHED" }, by: ["rating"], _count: true })
        Svc->>Svc: Hitung averageRating & bayesianScore on-the-fly
        Svc-->>RevDB: Fire-and-forget productRatingAggregate.upsert(...)
    end
```

---

## 3. Tahapan Eksekusi & Aturan Bisnis

### 3.1 Filosofi Anti-Auto-5 Bintang

1. **Pemisahan `totalSold` vs `reviewCount`**: Jumlah unit terjual (`Product.totalSold`) diperbarui oleh `ProductEventListener.handleSuborderCompleted()` setiap kali pesanan selesai, terlepas dari apakah pembeli memberikan ulasan atau tidak.
2. **Tanpa Rating Palsu**: Jika produk belum memiliki ulasan (`totalReviews === 0`), `averageRating` bernilai `0` (bukan 5.0). Di antarmuka Storefront, nilai `totalReviews === 0` harus dirender sebagai *"Belum ada ulasan"* (bukan bintang 0 maupun bintang 5 otomatis).

### 3.2 Formula Dual-Metric Rating Engine

Konstanta pada `ReviewService` (`src/modules/review/service/review.service.ts` baris 24–25):

- **`C = 10`** (*Confidence Weight / Minimum Review Threshold*): Bobot prior setara 10 ulasan awal.
- **`m = 4.2`** (*Global Prior Mean*): Rata-rata prior konservatif katalog.

Formula yang dieksekusi di `recalculateProductAggregate()`:

```text
totalReviews      = sum(count_r untuk r = 1..5 pada status = 'PUBLISHED')
totalScore        = sum(r × count_r untuk r = 1..5)
averageRating     = totalReviews > 0 ? totalScore / totalReviews : 0
bayesianScore     = (C × m + totalReviews × averageRating) / (C + totalReviews)
                  = (42 + totalReviews × averageRating) / (10 + totalReviews)
```

Contoh perbandingan perilaku kedua metrik:

| Skenario Produk | `totalReviews` | `averageRating` (Tampilan UI PDP) | `bayesianScore` (Ranking Internal) | Interpretasi |
|---|---|---|---|---|
| Produk A (baru, 1 ulasan 5★) | 1 | `5.00` | `4.27` | Tampilan jujur 5.0, tetapi tidak langsung mendominasi ranking pencarian. |
| Produk B (mapan, 50 ulasan rata-rata 4.8★) | 50 | `4.80` | `4.70` | Ranking jauh lebih tinggi dari Produk A karena bukti statistik lebih kuat. |
| Produk C (mapan, 100 ulasan rata-rata 4.9★) | 100 | `4.90` | `4.84` | Mendekati `averageRating` seiring `totalReviews >> C`. |
| Produk D (belum ada ulasan) | 0 | `0.00` | `4.20` | UI menyembunyikan bintang jika `totalReviews === 0`; skor prior netral 4.20. |

### 3.3 Rekalkulasi & Sinkronisasi ke `ProductCatalogModule`

1. **Agregasi Exact via `groupBy`**: `recalculateProductAggregate(prisma, productId)` tidak memakai inkremen delta yang rawan *drift*, melainkan selalu menghitung ulang penuh dengan `prisma.review.groupBy({ where: { productId, status: 'PUBLISHED' }, by: ['rating'], _count: true })`.
2. **Upsert Tabel Agregat**: Menyimpan `totalReviews`, `averageRating`, `bayesianScore`, dan `rating1Count..rating5Count` ke `product_rating_aggregates`.
3. **Sinkronisasi Event-Driven ke Produk**:
   - Memancarkan `review.rating.updated` dengan payload `{ productId, newAverageRating, newBayesianScore, totalReviews, ratingDistribution, timestamp }`.
   - `ProductEventListener.handleReviewRatingUpdated()` memperbarui `Product` di database katalog (`larisin_products`):
     - `Product.rating ← payload.newAverageRating`
     - `Product.ratingScore ← payload.newBayesianScore`
     - `Product.reviewCount ← payload.totalReviews`
4. **Lazy Self-Heal pada Read Path**: Pada `ReviewService.getProductReviews()`, apabila tabel `product_rating_aggregates` belum memiliki baris untuk `productId` padahal terdapat ulasan `PUBLISHED` (`!activeAggregate && total > 0`), service menghitung agregat *on-the-fly* dan melakukan *fire-and-forget* `upsert` di latar belakang untuk mempercepat pembacaan berikutnya.

> [!WARNING] Implementation Note
> Terdapat 5 celah implementasi penting pada mekanisme agregasi dan sinkronisasi rating saat ini:
>
> 1. **Event Dipancarkan *di Dalam* `$transaction` (Risiko Phantom Event pada Rollback)**: `recalculateProductAggregate()` memanggil `this.eventEmitter.emit('review.rating.updated', ...)` **sebelum** callback `this.prisma.$transaction(...)` selesai dan melakukan `COMMIT`. Apabila transaksi kemudian gagal saat `COMMIT` (atau gagal di operasi sesudahnya), PostgreSQL `larisin_reviews` akan di-rollback, tetapi `ProductEventListener` sudah telanjur menerima event dan menulis `rating`/`reviewCount` yang tidak pernah ada ke `larisin_products`. Event seharusnya dipancarkan *setelah* `await this.prisma.$transaction(...)` berhasil commit.
> 2. **Tidak Ada Advisory Lock atau Antrean untuk Konkurensi**: Tidak ada `pg_advisory_xact_lock`, *optimistic versioning*, maupun job queue (BullMQ/Redis) saat beberapa pembeli mengirim ulasan untuk produk populer secara bersamaan. Dua transaksi paralel dapat membaca snapshot `groupBy` yang saling mendahului dan memancarkan dua event `review.rating.updated` yang tiba di luar urutan (*out-of-order*), menyebabkan nilai `Product.rating` dan `ProductRatingAggregate` sementara tidak konsisten (*stale overwrite*).
> 3. **Moderasi Admin (`PUT /api/v1/admin/reviews/:id/status`) Tidak Pernah Menghitung Ulang Agregat**: `AdminReviewController.updateStatus()` langsung memanggil `this.prisma.review.update({ where: { id }, data: { status } })` tanpa memanggil `ReviewService.recalculateProductAggregate()` dan tanpa memancarkan `review.rating.updated`. Akibatnya, ulasan spam bintang 1 atau bintang 5 palsu yang diubah Admin menjadi `HIDDEN` atau `DELETED` **tetap dihitung** pada `averageRating`, `bayesianScore`, dan `Product.rating` sampai ada pembeli lain yang kebetulan mengirim/mengedit ulasan baru pada produk yang sama!
> 4. **`scripts/seed/seed-review.ts` Membiarkan `bayesianScore: 0`**: Script seeding menulis `averageRating: 4.9`, `totalReviews: 45`, `totalSold: 320`, tetapi **tidak mengisi `bayesianScore`**, sehingga seluruh 30 produk hasil seed memiliki `bayesianScore = 0` di database lokal/demo hingga ulasan baru memicu rekalkulasi.
> 5. **`ProductRatingAggregate.totalSold` Tidak Pernah Diperbarui di Runtime**: Kolom `totalSold` ada pada skema `product_rating_aggregates` dan diisi oleh `seed-review.ts`, tetapi tidak ada listener atau kode runtime di `ReviewModule` yang pernah menambah/memperbarui kolom tersebut. Sumber kebenaran `totalSold` di runtime berada sepenuhnya pada tabel `Product` di `ProductCatalogModule`.

---

## 4. Matriks Edge Cases, Kegagalan & Rollback

| Skenario / Edge Case | Perilaku Sistem | HTTP Status & `error.code` | Dampak / Rollback |
|---|---|---|---|
| Produk tidak ditemukan di `larisin_products` saat `ProductEventListener` berjalan | Error Prisma `P2025` ditangkap oleh `try/catch` di `ProductEventListener` dan dicatat `logger.error` | N/A (Event internal) | Transaksi `ReviewService` tetap sukses; `larisin_reviews` tetap akurat. |
| Ulasan diedit tanpa mengubah bintang (`ratingChanged === false`) | `updateReview()` melewati `recalculateProductAggregate()` | `200 OK` | Hemat query agregasi; tidak ada event `review.rating.updated` yang dipancarkan. |
| Semua ulasan suatu produk di-`HIDDEN`/`DELETED` oleh Admin | `AdminReviewController` tidak merekalkulasi agregat | `200 OK` | **Drift**: `ProductRatingAggregate` & `Product.rating` masih menampilkan skor lama (Implementation Gap #3). |
| Produk belum punya baris `ProductRatingAggregate` tetapi punya ulasan `PUBLISHED` | `getProductReviews()` menghitung *on-the-fly* dan melakukan *fire-and-forget* `upsert` | `200 OK` | Respons tetap lengkap; baris agregat otomatis dipulihkan, namun tidak memancarkan `review.rating.updated` ke `ProductCatalogModule`. |
| `ReviewService.createReview()` menerima rating di luar 1–5 (misal `rating: 6`) | `recalculateProductAggregate()` menyusun key dinamis `rating6Count` yang tidak ada di skema Prisma | `500 INTERNAL_SERVER_ERROR` | Transaksi di-rollback; agregat tidak berubah. |

---

## 5. Concurrency & Race Conditions

1. **Lost Update / Out-of-Order Sync pada Produk Flash Sale**:
   - Pada produk populer dengan puluhan ulasan per detik, Transaksi A dan Transaksi B sama-sama menjalankan `groupBy` sebelum masing-masing melakukan `COMMIT`. Pada isolasi default PostgreSQL (`READ COMMITTED`), keduanya tidak melihat baris baru satu sama lain hingga commit. Transaksi yang terakhir melakukan `upsert` dan memancarkan `review.rating.updated` dapat menimpa data dengan `totalReviews` yang lebih kecil.
   - **Mitigasi Rekomendasi**: Gunakan `SELECT pg_advisory_xact_lock(hashtext($productId))` di awal `recalculateProductAggregate()` atau alihkan rekalkulasi ke *debounced background worker* per `productId`, serta pindahkan `eventEmitter.emit('review.rating.updated', ...)` keluar dari blok `$transaction`.
2. **Lazy Self-Heal Paralel di `getProductReviews()`**:
   - Beberapa pengunjung yang membuka PDP secara bersamaan saat baris `product_rating_aggregates` kosong dapat memicu beberapa *fire-and-forget* `upsert` paralel. Jika salah satunya terkena `P2002`, error sudah aman ditangani `.catch()` dengan `logger.warn`.

---

## 6. Observability, Audit & Domain Events

- **Audit Log**: `ProductRatingAggregate` menyimpan `updatedAt` terakhir kali agregat dihitung ulang.
- **Domain Events**:
  - **Dipancarkan**: `review.rating.updated` → dikonsumsi oleh `ProductEventListener.handleReviewRatingUpdated()` (`src/modules/product-catalog/service/product-event.listener.ts`).
  - **Payload Event**:
    - `productId`: string
    - `newAverageRating`: number
    - `newBayesianScore`: number
    - `totalReviews`: number
    - `ratingDistribution`: `{ 1, 2, 3, 4, 5 }`
    - `timestamp`: ISO-8601 string
- **Sinyal Monitoring**:
  - Log `Failed to update product rating: ...` dari `ProductEventListener` menandakan ketidaksinkronan antara `larisin_reviews` dan `larisin_products`.
  - Bandingkan secara berkala `Product.reviewCount` vs `COUNT(reviews WHERE status = 'PUBLISHED')` untuk mendeteksi *drift* akibat moderasi Admin atau *concurrent race*.

---

## 7. Referensi Silang

- Pemicu rekalkulasi: [Pembuatan & Penyuntingan Ulasan](./create-and-edit-review.md)
- Moderasi Admin yang belum memicu rekalkulasi: [Komentar, Vote Helpful & Moderasi Admin](./comments-votes-and-moderation.md)
- Kontrak `REVIEW_CONTRACT` & Payload Event: [Internal Contract & Events](../30-api-reference/internal-contract-and-events.md)
- Skema `ProductRatingAggregate`: [ERD & Data Dictionary](../10-data-model/erd-and-data-dictionary.md)
- Tampilan Histogram Bintang di PDP: [B2C Product Reviews & Media UX](../60-frontend-integration/b2c-product-reviews-and-media-ux.md)
- Pitfall Umum Rating & Seeding: [Common Pitfalls](../50-guides/common-pitfalls.md)
