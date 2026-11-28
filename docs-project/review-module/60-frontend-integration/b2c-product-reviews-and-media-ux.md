---
title: "Integrasi B2C: Halaman Ulasan Produk & Standar Rendering Media"
module: review-module
doc_type: how-to
status: stable
owner: "@team-review"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/review/controller/review.controller.ts
  - src/modules/review/service/review.service.ts
  - src/modules/product-catalog/service/product-event.listener.ts
  - src/core/interceptors/ResponseInterceptor.ts
  - src/prisma/review/schema.prisma
---

# Integrasi B2C: Halaman Ulasan Produk & Standar Rendering Media

Panduan ini mengatur standar implementasi komponen `ProductReviews.tsx`, kartu produk (*product card*), serta aturan universal rendering gambar dan video pada Storefront B2C (`b2c-workspace/apps/storefront`).

---

## 1. Aturan Tampilan Rating Kondisional (Anti-0 Bintang & Anti-Fake 5.0)

Larisin **tidak menerapkan auto-rating bintang 5** untuk pesanan yang tidak diulas (lihat [ADR-0003](../90-decisions/ADR-0003-anti-auto-five-star-and-no-user-self-delete.md)). Nilai yang tampil ke pembeli **wajib** berupa `averageRating` (rata-rata aritmetika ulasan `PUBLISHED`), bukan `bayesianScore` yang hanya dipakai untuk *ranking* internal.

### 1.1 Pola Render Wajib pada Kartu Produk & Header PDP

- Jangan pernah menampilkan bintang `0.0` atau bintang `5.0` palsu saat `reviewCount === 0`.
- Tampilkan `totalSold` (total terjual dari `suborder.completed`) secara **terpisah** dari jumlah ulasan (`reviewCount`), sehingga produk laku tanpa ulasan tetap kredibel.

```tsx
<div className="flex items-center gap-2 text-sm text-slate-600">
  {product.reviewCount > 0 ? (
    <>
      <StarRating value={product.rating} readonly />
      <span className="font-semibold text-slate-900">
        {Number(product.rating).toFixed(1)}
      </span>
      <span>({product.reviewCount.toLocaleString('id-ID')} ulasan)</span>
    </>
  ) : (
    <span className="text-slate-400">Belum ada ulasan</span>
  )}

  {product.totalSold > 0 && (
    <>
      <span aria-hidden="true">·</span>
      <span>Terjual {product.totalSold.toLocaleString('id-ID')}</span>
    </>
  )}
</div>
```

---

## 2. Mapping Envelope `ResponseInterceptor` pada `ProductReviews.tsx`

Endpoint publik `GET /api/v1/reviews?productId={id}&page=1&limit=10` (atau alias `GET /api/v1/reviews/product/:productId`) dibungkus oleh `ResponseInterceptor` (`src/core/interceptors/ResponseInterceptor.ts`).

Karena `ReviewService.getProductReviews()` mengembalikan `{ aggregate, reviews, data, meta }`, `ResponseInterceptor` memindahkan `aggregate` ke dalam **`meta.aggregate`** dan menempatkan array ulasan pada **`data`**:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": [
    {
      "id": "clx_rev_001",
      "productId": "prd_v1_001",
      "userId": "usr_buyer_001",
      "userName": "Budi Santoso",
      "userAvatar": "http://127.0.0.1:9000/larisin/avatars/budi.webp",
      "rating": 5,
      "title": "Kualitas sangat memuaskan",
      "content": "Barang original, layar 120Hz mulus dan pengiriman cepat.",
      "isAnonymous": false,
      "helpfulVotes": 12,
      "isEdited": true,
      "editCount": 1,
      "lastEditedAt": "2026-11-20T08:15:00.000Z",
      "status": "PUBLISHED",
      "media": [
        {
          "id": "clx_med_001",
          "type": "IMAGE",
          "url": "http://127.0.0.1:9000/larisin/reviews/clx_rev_001/photos/img1.webp",
          "thumbnail": null,
          "thumbnailUrl": null,
          "duration": null
        }
      ],
      "comments": [],
      "createdAt": "2026-11-18T12:00:00.000Z"
    }
  ],
  "error": null,
  "meta": {
    "total": 12,
    "page": 1,
    "limit": 10,
    "totalPages": 2,
    "aggregate": {
      "averageRating": 4.83,
      "bayesianRating": 4.54,
      "totalReviews": 12,
      "distribution": {
        "star5": { "count": 10, "percentage": 83 },
        "star4": { "count": 2, "percentage": 17 },
        "star3": { "count": 0, "percentage": 0 },
        "star2": { "count": 0, "percentage": 0 },
        "star1": { "count": 0, "percentage": 0 }
      },
      "ratingDistribution": { "1": 0, "2": 0, "3": 0, "4": 2, "5": 10 }
    },
    "timestamp": "2026-11-24T10:10:00.000Z",
    "path": "/api/v1/reviews?productId=prd_v1_001&page=1&limit=10",
    "requestId": "req-xyz-789",
    "durationMs": 22
  }
}
```

### 2.1 Aturan Ekstraksi Data di `reviewService.ts`

Jangan pernah membuang properti `meta` ketika *unwrapping* Axios response! Gunakan pola ekstraksi yang mempertahankan `items`, `pagination`, dan `aggregate`:

```typescript
export interface PaginatedProductReviews {
  items: ReviewItem[];
  aggregate: ReviewAggregate | null;
  meta: {
    total: number;
    page: number;
    limit: number;
    totalPages: number;
  };
}

export function mapReviewsEnvelope(envelope: any): PaginatedProductReviews {
  const items = Array.isArray(envelope?.data) ? envelope.data : [];
  const meta = envelope?.meta ?? {};
  const aggregate = meta?.aggregate ?? envelope?.aggregate ?? null;

  return {
    items,
    aggregate,
    meta: {
      total: Number(meta.total ?? items.length),
      page: Number(meta.page ?? 1),
      limit: Number(meta.limit ?? 10),
      totalPages: Number(meta.totalPages ?? 1),
    },
  };
}
```

---

## 3. Filter Pills, Sorting & Catatan Kejujuran Kontrak Backend

`ProductReviews.tsx` menyediakan filter pill berikut untuk pemanggilan `GET /api/v1/reviews`:

| Kontrol UI | Parameter Query | Perilaku Aktual di Backend (`review.controller.ts` & `review.service.ts`) |
| --- | --- | --- |
| Semua | *(tanpa `rating`/`withMedia`)* | Menampilkan seluruh ulasan `status = 'PUBLISHED'` |
| Bintang 5..1 | `rating=5` .. `rating=1` | Filter `where.rating = Number(rating)` |
| Ada Foto/Video | `withMedia=true` atau `hasMedia=true` | Filter `where.media = { some: {} }` |
| Sort: Terbaru | `sortBy=latest` atau `sort=recent` | `orderBy: { createdAt: 'desc' }` |
| Sort: Paling Membantu | `sortBy=helpful` atau `sort=helpful` | `orderBy: { helpfulVotes: 'desc' }` |
| Sort: Rating Tertinggi / Terendah | `sort=highest` / `sort=lowest` | **Jatuh ke `latest`!** (lihat peringatan di bawah) |

> [!WARNING] Implementation Note
> 1. **Fallback `sort=highest` dan `sort=lowest`**: Di `ReviewController.getReviews()` (`src/modules/review/controller/review.controller.ts` baris 106), pemetaan parameter adalah `sortBy: (sortBy || (sort === 'helpful' ? 'helpful' : 'latest'))`. Artinya nilai `sort=highest` dan `sort=lowest` saat ini **diam-diam diperlakukan sebagai `latest` (`createdAt DESC`)**. Jangan tampilkan opsi "Rating Tertinggi" / "Rating Terendah" pada dropdown B2C sampai backend menambahkan `orderBy: { rating: 'desc' | 'asc' }`, atau gunakan filter pill bintang (`rating=5`, `rating=1`).
> 2. **Duplikasi balasan komentar pada `review.comments[]`**: Pada `ReviewService.getProductReviews()` (`src/modules/review/service/review.service.ts` baris 680–683), query memakai `comments: { where: { isDeleted: false }, include: { replies: { where: { isDeleted: false } } } }` **tanpa filter `parentId: null`** di level atas. Akibatnya, komentar balasan (level 2) muncul **dua kali**: sekali di dalam `comment.replies[]` dan sekali lagi di root `review.comments[]`. Frontend **wajib** menyaring `const topLevelComments = (review.comments || []).filter((c) => !c.parentId)` sebelum merender thread agar komentar tidak tampil ganda!
> 3. **Helpful-Only Vote tanpa flag `userVote`**: Endpoint `POST /api/v1/reviews/:id/vote` hanya mendukung toggle *helpful* (`{ helpful: true | false }`) yang memperbarui kolom `helpfulVotes`. Tidak ada dukungan *not helpful* dan respons `GET /api/v1/reviews` belum mengembalikan flag `hasVoted` / `userVote` per user saat ini. Simpan state toggle sementara pada state lokal/cache klien dan tampilkan hanya tombol **"Membantu ({review.helpfulVotes})"** (jangan render tombol "Tidak Membantu").

---

## 4. Anatomi Kartu Ulasan (`ReviewCard`)

Setiap kartu ulasan di `ProductReviews.tsx` wajib merender elemen berikut secara konsisten:

1. **Identitas Penulis & Masking Anonim**:
   - Jika `review.isAnonymous === true`, backend mengganti `userId` menjadi `'***'` dan mengosongkan `userName`/`userAvatar`. UI merender nama `"Pembeli Anonim"` dengan avatar inline SVG default.
   - Jika `review.isAnonymous === false`, backend mengambil `userName` & `userAvatar` via `USER_CONTRACT`. Untuk privasi tampilan publik, UI dapat menampilkan nama ter-masking ringan (misal `"Budi S."`) atau `review.userName` sesuai konfigurasi storefront.
2. **Badge Keaslian & Transparansi Edit**:
   - **Badge `"Pembelian Terverifikasi"`**: Selalu tampil karena seluruh ulasan publik di Larisin terikat ke `ReviewEligibility` dari `SubOrder COMPLETED`.
   - **Badge `"(Diubah)"`**: Wajib tampil bila `review.isEdited === true`:

```tsx
{review.isEdited && (
  <span className="ml-2 text-xs italic text-slate-400">
    {review.lastEditedAt
      ? `(Diubah pada ${formatDateId(review.lastEditedAt)})`
      : '(Diubah)'}
  </span>
)}
```

3. **Konten Ulasan**:
   - Tampilkan rating bintang 1–5, `review.title` (jika ada), dan `review.content` dengan mekanisme expand *"Baca selengkapnya"* bila panjang teks melebihi 3 baris.
4. **Galeri Media (Foto & Video)**:
   - Grid thumbnail foto (`type === 'IMAGE'`): klik membuka **Photo Lightbox** fullscreen dengan navigasi kiri/kanan dan tombol tutup `ESC`.
   - Thumbnail video (`type === 'VIDEO'`): klik membuka **HTML5 `<video controls playsInline>`** modal/inline player.
5. **Balasan Penjual & Thread Komentar**:
   - Filter root komentar dengan `!c.parentId` (mitigasi bug duplikasi backend).
   - Pisahkan tampilan visual komentar dengan `role === 'SELLER'` menggunakan latar sorotan ringan + badge `"Balasan Penjual"`.
6. **Tombol Helpful Vote**:
   - Memanggil `POST /api/v1/reviews/:id/vote` (jika user belum login, arahkan ke modal/halaman login B2C).
   - Lakukan *optimistic increment/decrement* pada `helpfulVotes`, lalu sinkronkan berdasarkan respons `{ helpful: boolean }`.

---

## 5. Aturan Universal Rendering Media (Wajib B2C & B2B)

Karena aset media ulasan disajikan langsung dari Object Storage (MinIO/S3) melalui File Gateway terpisah, seluruh komponen gambar dan video **wajib** mematuhi 5 aturan berikut:

### 5.1 Gunakan `<img />` / `<video />` Native — Dilarang Axios Blob Fetch

```tsx
// BENAR: Elemen HTML native bebas dari restriksi CORS XHR withCredentials
<img src={resolvedUrl} alt="Foto ulasan produk" loading="lazy" />

// SALAH: Memicu CORS Network Error di MinIO karena Axios membawa withCredentials: true
// const res = await apiClient.get(url, { responseType: 'blob' }); // DILARANG KERAS
```

### 5.2 Hydration Race Condition Guard (`node.complete`)

Pada Next.js / React 19, gambar dari cache browser atau MinIO lokal (`127.0.0.1:9000`) sering selesai diunduh dalam `< 5ms` sebelum React memasang handler `onLoad`. Sesuai spesifikasi W3C DOM, event `load` tidak akan ditembakkan ulang. Selalu gunakan callback ref `node.complete` di `SafeImage`:

```tsx
const checkComplete = useCallback(
  (node: HTMLImageElement | null) => {
    if (!node) return;
    if (node.complete) {
      if (node.naturalWidth > 0) {
        setIsLoading(false);
        setHasError(false);
      } else if (node.naturalWidth === 0 && node.src && !node.src.startsWith('data:')) {
        setHasError(true);
        setCurrentSrc(DEFAULT_PRODUCT_SVG);
      }
    }
  },
  [],
);

return (
  <img
    ref={checkComplete}
    src={currentSrc}
    onLoad={() => setIsLoading(false)}
    onError={handleError}
    alt={alt}
  />
);
```

### 5.3 Larangan Destructive Timeout Fallback

Dilarang memasang `setTimeout` (misal 7 detik) yang menimpa `src` menjadi placeholder SVG tanpa memeriksa `node.complete && node.naturalWidth > 0`. Timeout default untuk komponen gambar wajib `0` (nonaktif).

### 5.4 Normalisasi URL via `resolveImageUrl()`

Backend dapat mengembalikan URL absolut (`http://127.0.0.1:9000/...`, `https://...`) maupun path relatif gateway (`/files/...`, `/storage/...`, `/uploads/...`). Selalu lewatkan URL melalui helper `resolveImageUrl(url)` dengan urutan resolusi base URL:

1. `window.__API_URL__` / `window.API_URL`
2. `process.env.APP_API_URL` / `process.env.NEXT_PUBLIC_API_URL` / `process.env.RSPACK_APP_API_URL`
3. `import.meta.env.VITE_API_URL`
4. Fallback default: `http://localhost:8000`

### 5.5 Fallback Zero-Network Inline SVG

Jika gambar gagal dimuat (`onError`), gunakan **Data URI Inline SVG** (`DEFAULT_PRODUCT_SVG`, `DEFAULT_AVATAR_SVG`) dari package UI internal. Dilarang menggunakan domain pihak ketiga (seperti `placehold.co` atau URL eksternal) sebagai fallback error karena dapat memicu *infinite error loop* saat offline.

---

## 6. Referensi Lanjutan

- Alur pembuatan & edit ulasan B2C: [B2C Order-Review Sync & Wizard](./b2c-order-review-sync-and-wizard.md)
- Integrasi panel ulasan B2B: [B2B Vendor & Admin Review UI](./b2b-vendor-and-admin-review-ui.md)
- Kontrak API publik: [API Ulasan & Eligibility](../30-api-reference/reviews-and-eligibility.md)
- Keputusan Rating Engine: [ADR-0002: Arithmetic Display vs Bayesian Ranking](../90-decisions/ADR-0002-arithmetic-display-vs-bayesian-ranking-engine.md)
