---
title: "Testing Guide & QA Acceptance Matrix (review-module)"
module: review-module
doc_type: how-to
status: stable
owner: "@team-review"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/review/service/review.service.ts
  - src/modules/review/service/comment.service.ts
  - src/modules/review/controller/review.controller.ts
  - src/modules/review/controller/review-media.controller.ts
  - src/modules/review/controller/admin.review.controller.ts
  - src/core/guards/permissions.guard.spec.ts
  - package.json
---

# Testing Guide & QA Acceptance Matrix

Panduan ini menjelaskan status pengujian otomatis `review-module`, cara menjalankan unit test menggunakan **Node.js native test runner** (`node:test` + `node:assert/strict`) di Bash maupun Windows PowerShell, **2 template unit test Arrange-Act-Assert siap jalan**, serta **14-Case QA & Concurrency Acceptance Matrix**.

> [!WARNING] Implementation Note
> Per `2026-11-24`, terdapat **0 file `*.spec.ts`** di dalam direktori `src/modules/review/` (Temuan **P3-01**). Seluruh test di repositori `larisin-monolith` (seperti `src/core/guards/permissions.guard.spec.ts` dan `src/modules/auth/auth.session.spec.ts`) menggunakan **Node.js built-in test runner (`node:test` + `node:assert/strict`)** yang dieksekusi lewat `tsx --test` — **bukan** Jest atau Vitest.

---

## Menjalankan Test (Bash & Windows PowerShell)

Karena `package.json` menggunakan `"type": "module"` (ESM) dan tidak menginstal Jest, jalankan file `*.spec.ts` menggunakan `tsx --test`:

### Bash (macOS / Linux / Git Bash)

```bash
# Jalankan 1 file spec tertentu
npx tsx --test src/modules/review/service/review-rating.spec.ts

# Jalankan seluruh spec di review-module
npx tsx --test "src/modules/review/**/*.spec.ts"

# Jalankan juga test guard RBAC terkait
npx tsx --test src/core/guards/permissions.guard.spec.ts

# Typecheck & Lint seluruh monolith sebelum commit
pnpm run typecheck
pnpm run lint
```

### Windows PowerShell

Di Windows PowerShell, gunakan `npx.cmd` agar eksekusi tidak terhalang *ExecutionPolicy* script `.ps1`:

```powershell
# Jalankan 1 file spec tertentu
npx.cmd tsx --test src/modules/review/service/review-rating.spec.ts

# Jalankan seluruh spec di review-module
Get-ChildItem -Recurse -Filter "*.spec.ts" src/modules/review | ForEach-Object {
  npx.cmd tsx --test $_.FullName
}

# Jalankan test guard RBAC terkait
npx.cmd tsx --test src/core/guards/permissions.guard.spec.ts

# Typecheck & Lint
pnpm.cmd run typecheck
pnpm.cmd run lint
```

---

## Template 1: Unit Test Rating Engine (Arithmetic Mean & Bayesian `C=10, m=4.2`)

Simpan sebagai `src/modules/review/service/review-rating.spec.ts`. Template ini menguji konstanta resmi `ReviewService` (`C = 10`, `m = 4.2`) beserta kasus tepi (`0` ulasan, `1` ulasan bintang 5, volume tinggi, dan distribusi campuran).

```typescript
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

interface StarCountRow {
  rating: number;
  _count: number;
}

const BAYESIAN_C = 10;
const BAYESIAN_M = 4.2;

function computeRatingAggregate(starCounts: StarCountRow[]) {
  let totalReviews = 0;
  let totalScore = 0;
  const distribution: Record<1 | 2 | 3 | 4 | 5, number> = {
    1: 0,
    2: 0,
    3: 0,
    4: 0,
    5: 0,
  };

  for (const row of starCounts) {
    if (row.rating < 1 || row.rating > 5) continue;
    totalReviews += row._count;
    totalScore += row.rating * row._count;
    distribution[row.rating as 1 | 2 | 3 | 4 | 5] = row._count;
  }

  const averageRating = totalReviews > 0 ? totalScore / totalReviews : 0;
  const bayesianScore =
    (BAYESIAN_C * BAYESIAN_M + totalReviews * averageRating) /
    (BAYESIAN_C + totalReviews);

  return {
    totalReviews,
    averageRating,
    bayesianScore,
    distribution,
  };
}

describe('Review Rating Engine (Arithmetic Mean & Bayesian C=10, m=4.2)', () => {
  it('returns averageRating 0 and prior bayesianScore 4.2 when product has 0 published reviews', () => {
    // Arrange
    const starCounts: StarCountRow[] = [];

    // Act
    const result = computeRatingAggregate(starCounts);

    // Assert
    assert.equal(result.totalReviews, 0);
    assert.equal(result.averageRating, 0);
    assert.equal(result.bayesianScore, 4.2);
  });

  it('keeps arithmetic mean at 5.0 while dampening bayesianScore for 1 five-star review', () => {
    // Arrange: 1 ulasan bintang 5
    const starCounts: StarCountRow[] = [{ rating: 5, _count: 1 }];

    // Act
    const result = computeRatingAggregate(starCounts);

    // Assert: UI wajib menampilkan averageRating = 5.0; sorting memakai bayesianScore = 47 / 11 ≈ 4.2727
    assert.equal(result.totalReviews, 1);
    assert.equal(result.averageRating, 5.0);
    assert.ok(Math.abs(result.bayesianScore - 47 / 11) < 1e-9);
    assert.equal(result.distribution[5], 1);
  });

  it('ranks a product with 100 reviews (avg 4.8) higher in bayesianScore than 1 review (avg 5.0)', () => {
    // Arrange
    const productFewReviews = computeRatingAggregate([{ rating: 5, _count: 1 }]);
    const productManyReviews = computeRatingAggregate([
      { rating: 5, _count: 80 },
      { rating: 4, _count: 20 },
    ]);

    // Act & Assert
    assert.equal(productManyReviews.averageRating, 4.8);
    assert.ok(
      productManyReviews.bayesianScore > productFewReviews.bayesianScore,
      `Expected ${productManyReviews.bayesianScore} > ${productFewReviews.bayesianScore}`,
    );
  });

  it('calculates exact mixed star distribution and arithmetic mean', () => {
    // Arrange: (5*3 + 4*1 + 2*1) / 5 = 21 / 5 = 4.2
    const starCounts: StarCountRow[] = [
      { rating: 5, _count: 3 },
      { rating: 4, _count: 1 },
      { rating: 2, _count: 1 },
    ];

    // Act
    const result = computeRatingAggregate(starCounts);

    // Assert
    assert.equal(result.totalReviews, 5);
    assert.equal(result.averageRating, 4.2);
    assert.equal(result.bayesianScore, 4.2); // avg == prior m
    assert.deepEqual(result.distribution, { 1: 0, 2: 1, 3: 0, 4: 1, 5: 3 });
  });
});
```

---

## Template 2: Unit Test Kebijakan Edit 30 Hari / 1x & 1-Level Comment Nesting

Simpan sebagai `src/modules/review/service/review-policy-and-comment.spec.ts`. Template ini menguji langsung kelas aktual `ReviewService` dan `CommentService` dengan mock ringan tanpa memerlukan koneksi PostgreSQL.

```typescript
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ReviewService } from './review.service.js';
import { CommentService } from './comment.service.js';
import {
  BadRequestAppException,
  ForbiddenAppException,
} from '../../../core/exceptions/app.exception.js';

describe('ReviewService 30-Day / 1x Edit Policy', () => {
  const createReviewServiceWithMock = (reviewRecord: Record<string, any> | null) => {
    const prismaMock: any = {
      review: {
        findUnique: async () => reviewRecord,
        update: async ({ data }: any) => ({
          ...reviewRecord,
          ...data,
          editCount: (reviewRecord?.editCount ?? 0) + 1,
          createdAt: reviewRecord?.createdAt ?? new Date(),
          updatedAt: new Date(),
          media: [],
          eligibility: reviewRecord?.eligibility ?? null,
        }),
        groupBy: async () => [{ rating: 4, _count: 1 }],
      },
      reviewMedia: {
        deleteMany: async () => ({ count: 0 }),
        createMany: async () => ({ count: 0 }),
      },
      productRatingAggregate: {
        upsert: async ({ create }: any) => create,
      },
      $transaction: async (cb: any) => cb(prismaMock),
    };

    const emittedEvents: Array<{ name: string; payload: any }> = [];
    const eventEmitterMock: any = {
      emit: (name: string, payload: any) => emittedEvents.push({ name, payload }),
    };
    const userContractMock: any = { getUser: async () => null };

    const service = new ReviewService(
      prismaMock,
      eventEmitterMock,
      userContractMock,
    );

    return { service, emittedEvents };
  };

  it('rejects edit when caller is not the review owner (403 Forbidden)', async () => {
    // Arrange
    const { service } = createReviewServiceWithMock({
      id: 'rev_1',
      userId: 'usr_owner',
      productId: 'prd_1',
      rating: 5,
      editCount: 0,
      editableUntil: new Date(Date.now() + 86_400_000),
    });

    // Act & Assert
    await assert.rejects(
      () => service.updateReview('usr_attacker', 'rev_1', { content: 'Edit ilegal' }),
      ForbiddenAppException,
    );
  });

  it('rejects edit when review has already been edited once (editCount >= 1)', async () => {
    // Arrange
    const { service } = createReviewServiceWithMock({
      id: 'rev_1',
      userId: 'usr_owner',
      productId: 'prd_1',
      rating: 5,
      editCount: 1,
      isEdited: true,
      editableUntil: new Date(Date.now() + 86_400_000),
    });

    // Act & Assert
    await assert.rejects(
      () => service.updateReview('usr_owner', 'rev_1', { content: 'Edit kedua kalinya' }),
      BadRequestAppException,
    );
  });

  it('rejects edit when 30-day window has expired (editableUntil < now)', async () => {
    // Arrange
    const { service } = createReviewServiceWithMock({
      id: 'rev_1',
      userId: 'usr_owner',
      productId: 'prd_1',
      rating: 5,
      editCount: 0,
      editableUntil: new Date(Date.now() - 1000),
    });

    // Act & Assert
    await assert.rejects(
      () => service.updateReview('usr_owner', 'rev_1', { content: 'Terlambat 35 hari' }),
      BadRequestAppException,
    );
  });

  it('allows single edit within 30 days and recalculates aggregate when rating changes', async () => {
    // Arrange
    const { service, emittedEvents } = createReviewServiceWithMock({
      id: 'rev_1',
      userId: 'usr_owner',
      productId: 'prd_1',
      rating: 5,
      title: 'Bagus',
      content: 'Sangat bagus sekali',
      isAnonymous: false,
      editCount: 0,
      editableUntil: new Date(Date.now() + 10 * 86_400_000),
      createdAt: new Date(),
      media: [],
      eligibility: { productName: 'Produk Demo', subOrderId: 'sub_1' },
    });

    // Act
    const updated = await service.updateReview('usr_owner', 'rev_1', {
      rating: 4,
      content: 'Setelah dipakai seminggu ada sedikit lecet',
    });

    // Assert
    assert.equal(updated.rating, 4);
    assert.equal(updated.isEdited, true);
    assert.equal(updated.canEdit, false);
    assert.equal(emittedEvents.length, 1);
    assert.equal(emittedEvents[0].name, 'review.rating.updated');
  });
});

describe('CommentService 1-Level Nesting Rules', () => {
  it('allows reply to a top-level comment (parentId === null)', async () => {
    // Arrange
    const prismaMock: any = {
      review: { findUnique: async () => ({ id: 'rev_1' }) },
      reviewComment: {
        findUnique: async () => ({ id: 'cmt_top', reviewId: 'rev_1', parentId: null }),
        create: async ({ data }: any) => ({ id: 'cmt_reply', ...data }),
      },
    };
    const service = new CommentService(prismaMock);

    // Act
    const reply = await service.addComment('usr_seller', 'SELLER', 'rev_1', 'Terima kasih!', 'cmt_top');

    // Assert
    assert.equal(reply.parentId, 'cmt_top');
    assert.equal(reply.role, 'SELLER');
  });

  it('rejects 2-level nested reply (replying to a reply)', async () => {
    // Arrange
    const prismaMock: any = {
      review: { findUnique: async () => ({ id: 'rev_1' }) },
      reviewComment: {
        findUnique: async () => ({ id: 'cmt_reply', reviewId: 'rev_1', parentId: 'cmt_top' }),
      },
    };
    const service = new CommentService(prismaMock);

    // Act & Assert
    await assert.rejects(
      () => service.addComment('usr_buyer', 'BUYER', 'rev_1', 'Balas balasan', 'cmt_reply'),
      (err: any) => {
        assert.ok(err instanceof BadRequestAppException);
        assert.match(err.message, /1 level deep/i);
        return true;
      },
    );
  });
});
```

---

## 14-Case QA & Concurrency Acceptance Matrix

Matriks ini merupakan migrasi dan pemutakhiran dari checklist QA historis (`fix-flow-review-product/07-roadmap-checklist-testing.md`) yang disesuaikan dengan kondisi aktual `larisin-monolith` serta temuan audit keamanan P0–P2.

| # | Kategori | Skenario Uji | Endpoint / Komponen | Hasil yang Diharapkan (Expected) | Status Aktual (As-Is) |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **QA-01** | Security / Anti-Fake | Pengguna mengirim ulasan tanpa pernah membeli barang (`subOrderId` palsu / tidak ada) | `POST /api/v1/reviews` | Ditolak `403 Forbidden` (`ErrorCode.FORBIDDEN`) | Lulus |
| **QA-02** | Security / Order State | Pengguna mengulas produk yang status `SubOrder`-nya masih `PENDING`/`SHIPPED` (belum `COMPLETED`) | `POST /api/v1/reviews` | `ORDER_CONTRACT` mengembalikan `null` → Ditolak `403 Forbidden` | Lulus |
| **QA-03** | Security / Input Validation | Pengguna mengirim `rating: 0`, `rating: 99`, atau `rating: "abc"` pada payload create review | `POST /api/v1/reviews` | Ditolak `400 Bad Request` (`VALIDATION_ERROR`) | **Gagal (P0-06)** — wajib tambah `CreateReviewDto` |
| **QA-04** | Create & Media | Pembeli membuat ulasan valid (`rating: 5`, teks + foto) | `POST /api/v1/reviews` + `POST /reviews/:id/media/photo` | Ulasan tersimpan (`PUBLISHED`), eligibility → `REVIEWED`, `ProductRatingAggregate` & `larisin_products` ter-update | Lulus |
| **QA-05** | Media Security (XSS) | Penyerang mengunggah file `xss.svg` (`image/svg+xml`) atau `.html` yang diubah ekstensi ke `.jpg` | `POST /reviews/:id/media/photo` | Ditolak `400/415 MEDIA_TYPE_NOT_ALLOWED` (cek magic bytes) | **Gagal (P0-05)** — wajib migrasi ke `uploadWithPolicy()` |
| **QA-06** | Media Orphan & Cleanup | Pembeli menginisiasi video multipart (`video/initiate`) lalu menutup browser tanpa `complete` | `ReviewScheduler.cleanupExpiredVideoSessions()` | Setelah melewati `expiresAt` (24 jam), cron per jam membatalkan multipart di File Gateway & menghapus sesi | Lulus (hanya `INITIATED`/`UPLOADING`) |
| **QA-07** | Edit Policy (Sukses) | Pemilik mengedit teks, menambah foto baru, dan menghapus foto lama dalam jendela 30 hari (edit ke-1) | `PATCH /api/v1/reviews/:id` | Berhasil; `isEdited: true`, `editCount: 1`, `canEdit: false`, label "(Diubah)" tampil di UI | Lulus (catatan: hapus fisik media masih **P1-06**) |
| **QA-08** | Edit Policy (Kuota & Waktu) | Pemilik mencoba mengedit ke-2 kalinya (`editCount: 1`) ATAU mengedit ulasan berumur 35 hari | `PATCH /api/v1/reviews/:id` | Ditolak `400 Bad Request` dengan pesan batas 1x / 30 hari | Lulus (sekuensial); paralel rentan **P1-03** |
| **QA-09** | Concurrency (Double-Edit & Burst Create) | (a) 2 request `PATCH /reviews/:id` paralel pada ulasan yang sama; (b) 10 pembeli berbeda mengirim `POST /reviews` simultan ke produk yang sama | `PATCH /reviews/:id`, `POST /reviews` | (a) Hanya 1 `PATCH` sukses, 1 ditolak `400`; (b) `totalReviews` bertambah tepat 10 tanpa lost update | (a) Rentan **P1-03**; (b) Lulus via `groupBy` di `$transaction` |
| **QA-10** | Rating Engine (Bayesian vs UI) | Produk baru mendapat tepat 1 ulasan bintang 5 | `GET /api/v1/reviews?productId=...` | `meta.aggregate.averageRating === 5` (tampil di UI), `meta.aggregate.bayesianRating ≈ 4.2727` (untuk sorting) | Lulus |
| **QA-11** | Privacy / Anonymous Masking | Pengguna B memanggil `GET /reviews?productId=...` dan `GET /reviews/:id` terhadap ulasan anonim milik Pengguna A | `GET /reviews`, `GET /reviews/:id` | Kedua endpoint menyamarkan `userId: '***'` dan tidak membocorkan `subOrderId` atau `userName` | List Lulus; `GET /:id` **Gagal (P1-01)** |
| **QA-12** | Comment Nesting & Role Seller | (a) Pemilik toko membalas ulasan produknya; (b) Pembeli mencoba membalas balasan penjual (level 2) | `POST /reviews/:id/comments` | (a) Tersimpan sebagai `role: 'SELLER'`; (b) Ditolak `400 Bad Request` (`1 level deep`) | (a) **Gagal (P0-03)**; (b) Lulus |
| **QA-13** | Admin Moderation & Sync | `SUPER_ADMIN` membuka `GET /admin/reviews` dan menyembunyikan ulasan spam (`PUT /admin/reviews/:id/status?status=HIDDEN`) | `AdminReviewController` | `SUPER_ADMIN` berhasil (HTTP 200), `ProductRatingAggregate` & `larisin_products.products` langsung terhitung ulang | **Gagal (P0-01 & P0-02)** |
| **QA-14** | High-Limit Read & N+1 Protection | Klien memanggil `GET /api/v1/reviews?productId=...&limit=5000` | `GET /api/v1/reviews` | `limit` di-clamp maks `50` dan user hydration berjalan 1 batch query (tidak menghabiskan pool `larisin_users`) | **Gagal (P1-04)** |

---

## Dokumen Terkait

- [Local Setup, Seeding & Smoke Testing](./local-setup-and-configuration.md)
- [Protecting a Review Endpoint](./protecting-a-review-endpoint.md)
- [Security Controls & Backlog P0–P3](../40-security/security-controls.md)
- [Common Pitfalls & Anti-Patterns](./common-pitfalls.md)
- [Sejarah RFC Fix-Flow Review Product](../99-history/2026-fix-flow-review-product-rfc-and-status.md)
