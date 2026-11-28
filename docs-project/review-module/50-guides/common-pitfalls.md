---
title: "Common Pitfalls & Anti-Patterns (review-module)"
module: review-module
doc_type: how-to
status: stable
owner: "@team-review"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/review/controller/review.controller.ts
  - src/modules/review/controller/admin.review.controller.ts
  - src/modules/review/controller/comment.controller.ts
  - src/modules/review/controller/review-media.controller.ts
  - src/modules/review/service/review.service.ts
  - src/modules/review/service/comment.service.ts
  - src/modules/auth/session/auth-claims.service.ts
  - src/core/auth/portal-policy.ts
  - src/core/infrastructure/file-gateway/file-uploader.service.ts
---

# Common Pitfalls & Anti-Patterns

Dokumen ini merangkum **12 kesalahan fatal (*pitfalls*)** yang ditemukan pada implementasi atau pengembangan `review-module` beserta perbandingan kode **SALAH (Bad)** vs **BENAR (Good)** agar tim engineering tidak mengulangi bug keamanan, integritas data, dan performa di produksi.

---

## Pitfall 1: Menggunakan `@Body() body: any` & `Number(rating) || 5`

**Mengapa fatal:** Global `ValidationPipe` (`src/main.ts:97`) dilewati sepenuhnya jika parameter bertipe `any`. Ekspresi `Number(rating) || 5` diam-diam mengubah `rating: 0` atau `"abc"` menjadi bintang 5, sementara `rating: 999` atau `-1` lolos masuk ke PostgreSQL dan merusak agregasi bintang (`review.controller.ts:56`, `review.service.ts:295`).

**SALAH (Bad):**

```typescript
@Post()
async createReview(@Body() body: any, @Req() req: any) {
  // ValidationPipe tidak bekerja; rating=0 -> 5, rating=99 -> masuk DB!
  const rating = Number(body.rating) || 5;
  return this.reviewService.createReview(req.user.userId, { ...body, rating });
}
```

**BENAR (Good):**

```typescript
import { IsInt, Min, Max, IsOptional, IsString, MaxLength, IsBoolean } from 'class-validator';

export class CreateReviewDto {
  @IsOptional() @IsString() eligibilityId?: string;
  @IsOptional() @IsString() subOrderId?: string;
  @IsOptional() @IsString() productId?: string;

  @IsInt() @Min(1) @Max(5)
  rating!: number;

  @IsOptional() @IsString() @MaxLength(150)
  title?: string;

  @IsOptional() @IsString() @MaxLength(1000)
  content?: string;

  @IsOptional() @IsBoolean()
  isAnonymous?: boolean;
}

@Post()
async createReview(@Body() dto: CreateReviewDto, @Req() req: any) {
  return this.reviewService.createReview(req.user.userId, dto);
}
```

---

## Pitfall 2: Memeriksa `req.user.primaryRole !== 'ADMIN'` (Mengunci `SUPER_ADMIN`)

**Mengapa fatal:** Semua akun admin yang di-seed di `scripts/seed/seed-user.ts` memiliki `primaryRole: 'SUPER_ADMIN'` (bukan `'ADMIN'`). Perbandingan string kaku langsung mengunci seluruh Super Admin dengan `403 Forbidden` (`admin.review.controller.ts:33,69`).

**SALAH (Bad):**

```typescript
if (req.user.primaryRole !== 'ADMIN') {
  throw new ForbiddenAppException('Akses ditolak: Hanya admin yang diizinkan', ErrorCode.FORBIDDEN);
}
```

**BENAR (Good):**

```typescript
import { isPlatformAdminOrStaff } from '../../../core/auth/portal-policy.js';

// Gunakan PermissionsGuard + @RequirePermissions({ action: 'review:moderate', isTenantSpecific: false })
// dan helper terpusat Strict Portal Segregation:
if (!isPlatformAdminOrStaff(req.user?.primaryRole, req.user?.global_permissions)) {
  throw new ForbiddenAppException('Akses ditolak: Hanya Admin/Staf Platform.', ErrorCode.FORBIDDEN);
}
```

---

## Pitfall 3: Membaca `req.user.role` (Selalu `undefined` di JWT `SessionClaims`)

**Mengapa fatal:** `AuthClaimsService.buildFromUser()` (`src/modules/auth/session/auth-claims.service.ts:172-178`) hanya menerbitkan `sub`, `email`, `primaryRole`, `global_permissions`, dan `tenant_permissions`. Properti `req.user.role` **tidak pernah ada**, sehingga moderasi hapus komentar oleh admin selalu gagal (`comment.controller.ts:46`).

**SALAH (Bad):**

```typescript
@Delete(':commentId')
async deleteComment(@Param('commentId') commentId: string, @Req() req: any) {
  const role = req.user.role; // SELALU undefined!
  await this.commentService.deleteComment(commentId, req.user.userId, role);
}
```

**BENAR (Good):**

```typescript
@Delete(':commentId')
async deleteComment(@Param('commentId') commentId: string, @Req() req: any) {
  const isAdmin = isPlatformAdminOrStaff(
    req.user?.primaryRole,
    req.user?.global_permissions,
  );
  await this.commentService.deleteComment(commentId, req.user.userId, isAdmin);
}
```

---

## Pitfall 4: Memakai `uploadImageFromRequest()` Legacy (Celah SVG Stored XSS)

**Mengapa fatal:** `FileUploaderService.uploadImageFromRequest()` (`file-uploader.service.ts:160-210`) hanya mengecek `mimetype.startsWith('image/')` tanpa magic bytes dan tanpa batas dimensi/ukuran — memungkinkan unggahan `image/svg+xml` bermuatan `<script>` atau decompression bomb 50 MB (`review-media.controller.ts:42-45`).

**SALAH (Bad):**

```typescript
const uploadResult = await this.uploaderService.uploadImageFromRequest(
  req,
  `reviews/${reviewId}/photos`,
);
```

**BENAR (Good):**

```typescript
await this.uploadRateLimiter.enforce(req.user.userId); // 15 upload/60s per user
const uploaded = await this.uploaderService.uploadWithPolicy(
  req,
  `reviews/${reviewId}/photos`,
  {
    context: 'review-photo',
    allowedMimeTypes: ['image/jpeg', 'image/png', 'image/webp'],
    maxFileSizeBytes: 5 * 1024 * 1024,
    maxDimensionPx: 4096,
    tokenEnvKey: 'USER_FILE_GATEWAY_TOKEN',
  },
);
```

---

## Pitfall 5: Mengubah `review.status` Langsung via Prisma Tanpa Menghitung Ulang Aggregate

**Mengapa fatal:** `AdminReviewController.updateStatus()` (`admin.review.controller.ts:85-88`) melakukan `prisma.review.update({ data: { status } })` secara langsung tanpa memanggil `recalculateProductAggregate()` dan tanpa memancarkan `review.rating.updated`, membuat rating di `larisin_reviews` dan `larisin_products` permanen drift.

**SALAH (Bad):**

```typescript
const updated = await this.prisma.review.update({
  where: { id },
  data: { status },
});
return updated; // ProductRatingAggregate & Product.rating tidak pernah diperbarui!
```

**BENAR (Good):**

```typescript
// Delegasikan ke ReviewService dalam $transaction + emit event pasca-commit:
const { updated, ratingEvent } = await this.prisma.$transaction(async (tx) => {
  const row = await tx.review.update({ where: { id }, data: { status } });
  const evt = await this.recalculateProductAggregateInTx(tx, row.productId);
  return { updated: row, ratingEvent: evt };
});
this.eventEmitter.emit('review.rating.updated', ratingEvent);
return updated;
```

---

## Pitfall 6: Memancarkan `review.rating.updated` di Dalam `$transaction` Sebelum Commit

**Mengapa fatal:** `EventEmitter2` berjalan sinkron/segera di dalam proses Node.js. Jika `eventEmitter.emit('review.rating.updated', ...)` dipanggil di dalam `prisma.$transaction(...)` (`review.service.ts:388-401`) lalu transaksi rollback karena error pada langkah berikutnya, `ProductEventListener` sudah terlanjur menulis data rating hantu ke `larisin_products`.

**SALAH (Bad):**

```typescript
await this.prisma.$transaction(async (tx) => {
  await tx.review.create({ ... });
  await this.recalculateProductAggregate(tx, productId); // memanggil this.eventEmitter.emit() di dalam tx!
  // Jika langkah setelah ini throw error -> transaksi rollback, tapi larisin_products terlanjur terubah!
});
```

**BENAR (Good):**

```typescript
const { review, ratingEvent } = await this.prisma.$transaction(async (tx) => {
  const created = await tx.review.create({ ... });
  const evt = await this.recalculateProductAggregateInTx(tx, productId); // return payload, JANGAN emit
  return { review: created, ratingEvent: evt };
});

// Emit HANYA setelah transaksi commit sukses
this.eventEmitter.emit('review.rating.updated', ratingEvent);
```

---

## Pitfall 7: Lupa Filter `parentId: null` pada Query Komentar (Balasan Tampil Ganda)

**Mengapa fatal:** Tanpa `parentId: null` di relasi `comments` (`review.service.ts:680-683`), setiap balasan muncul **dua kali** dalam respons JSON: sekali sebagai item root di `review.comments[]` dan sekali lagi di dalam `parentComment.replies[]`.

**SALAH (Bad):**

```typescript
include: {
  comments: {
    where: { isDeleted: false }, // Balasan (parentId != null) ikut masuk ke root!
    include: { replies: { where: { isDeleted: false } } },
  },
}
```

**BENAR (Good):**

```typescript
include: {
  comments: {
    where: { isDeleted: false, parentId: null },
    orderBy: { createdAt: 'asc' },
    include: {
      replies: {
        where: { isDeleted: false },
        orderBy: { createdAt: 'asc' },
      },
    },
  },
}
```

---

## Pitfall 8: Loop N+1 `userContract.getUser()` Tanpa Batas Maksimum `limit`

**Mengapa fatal:** Klien dapat mengirim `?limit=5000` (`review.controller.ts:90,121`), lalu `Promise.all(reviews.map(r => userContract.getUser(r.userId)))` (`review.service.ts:692-722`) menembakkan ribuan query paralel ke `larisin_users` yang hanya memiliki `DB_POOL_MAX_USER=3` — memicu timeout sistemik pada login dan profil pengguna.

**SALAH (Bad):**

```typescript
const mapped = await Promise.all(
  reviews.map(async (r) => {
    const user = !r.isAnonymous ? await this.userContract.getUser(r.userId) : null;
    return { ...r, userName: user?.name };
  }),
);
```

**BENAR (Good):**

```typescript
const safeLimit = Math.min(Math.max(1, limit), 50);
// Ambil semua profil non-anonim sekaligus dalam 1 query WHERE id IN (...)
const userIds = reviews.filter((r) => !r.isAnonymous).map((r) => r.userId);
const profileMap = await this.userContract.getPublicProfilesByIds(userIds);
const mapped = reviews.map((r) => {
  const profile = !r.isAnonymous ? profileMap.get(r.userId) : undefined;
  return { ...r, userName: profile?.name, userAvatar: profile?.avatar };
});
```

---

## Pitfall 9: Membocorkan `userId` & `subOrderId` pada `GET /reviews/:id` untuk Ulasan Anonim

**Mengapa fatal:** Meskipun endpoint list (`getProductReviews`) sudah menyamarkan `userId: '***'`, endpoint detail `GET /api/v1/reviews/:id` (`review.service.ts:470-477`) mengembalikan `userId` dan `subOrderId` mentah kepada setiap pengguna login lain — melanggar privasi anonimitas dan UU PDP (Temuan **P1-01**).

**SALAH (Bad):**

```typescript
return {
  id: review.id,
  subOrderId: review.eligibility?.subOrderId, // Bocor ke user lain!
  userId: review.userId,                      // Bocor meski isAnonymous = true!
  isAnonymous: review.isAnonymous,
};
```

**BENAR (Good):**

```typescript
const isOwner = Boolean(viewerUserId && review.userId === viewerUserId);
const hideIdentity = review.isAnonymous && !isOwner;

return {
  id: review.id,
  subOrderId: isOwner ? review.eligibility?.subOrderId : undefined,
  userId: hideIdentity ? '***' : review.userId,
  isAnonymous: review.isAnonymous,
};
```

---

## Pitfall 10: Mengecek `editCount` di Luar `$transaction` (TOCTOU Double-Edit)

**Mengapa fatal:** Membaca `review.editCount` di luar transaksi lalu memanggil `editCount: { increment: 1 }` di dalam transaksi (`review.service.ts:505-541,594-606`) membuka celah *Time-of-Check to Time-of-Use* (TOCTOU): dua request `PATCH` paralel keduanya membaca `editCount === 0` dan keduanya berhasil memodifikasi ulasan (Temuan **P1-03**).

**SALAH (Bad):**

```typescript
const review = await this.prisma.review.findUnique({ where: { id: reviewId } });
if (review.editCount >= 1) throw new BadRequestAppException('Maksimal 1 kali');

await this.prisma.$transaction(async (tx) => {
  await tx.review.update({
    where: { id: reviewId }, // Tidak memverifikasi editCount: 0 secara atomik!
    data: { content: newContent, editCount: { increment: 1 } },
  });
});
```

**BENAR (Good):**

```typescript
await this.prisma.$transaction(async (tx) => {
  const claimed = await tx.review.updateMany({
    where: { id: reviewId, userId, editCount: 0, editableUntil: { gt: now } },
    data: { content: newContent, isEdited: true, editCount: { increment: 1 }, lastEditedAt: now },
  });
  if (claimed.count === 0) {
    throw new BadRequestAppException('Batas edit (1x / 30 hari) telah terlampaui.', ErrorCode.BAD_REQUEST);
  }
});
```

---

## Pitfall 11: Menampilkan `bayesianScore` Alih-alih `averageRating` di UI Pembeli

**Mengapa fatal:** Formula Bayesian (`C=10, m=4.2`) sengaja menarik produk dengan 1 ulasan bintang 5 turun ke `4.27` agar adil dalam *ranking/sorting*. Jika UI menampilkan `bayesianScore` (`bayesianRating`) pada kartu produk atau ringkasan ulasan, pembeli dan penjual akan kebingungan mengapa 1 ulasan bintang 5 ditampilkan sebagai `4.3` bintang.

**SALAH (Bad):**

```typescript
// Di komponen Rating Summary Storefront:
const displayStars = aggregate.bayesianRating.toFixed(1); // Menampilkan 4.3 padahal satu-satunya ulasan bintang 5!
```

**BENAR (Good):**

```typescript
// Tampilkan Arithmetic Mean (averageRating) kepada pengguna;
// gunakan bayesianScore (Product.ratingScore) HANYA untuk ORDER BY sorting di backend.
const displayStars = aggregate.averageRating.toFixed(1); // Menampilkan 5.0 secara akurat
```

---

## Pitfall 12: Menghapus Record `ReviewMedia` di DB Tanpa Menghapus File Fisik di File Gateway

**Mengapa fatal:** Menghapus baris di `review_media` tanpa memanggil `fileStorage.deleteFile(media.fileId)` (`review-media.controller.ts:407-411`) meninggalkan file yatim (*orphaned object*) di storage dan menyebabkan foto yang berpotensi memuat PII sensitif (seperti alamat pada label resi) tetap bisa diakses publik lewat URL lama — melanggar UU PDP (Temuan **P1-06**).

**SALAH (Bad):**

```typescript
// Hanya menghapus metadata DB, file fisik tetap hidup selamanya di CDN/File Gateway!
await this.prisma.reviewMedia.delete({ where: { id: media.id } });
```

**BENAR (Good):**

```typescript
await this.prisma.reviewMedia.delete({ where: { id: media.id } });
if (media.fileId && media.fileId !== 'N/A' && !media.fileId.startsWith('http')) {
  await this.fileStorage.deleteFile(media.fileId).catch((err) => {
    this.logger.warn(`Failed deleting file ${media.fileId} from File Gateway: ${err?.message}`);
  });
}
```

---

## Dokumen Terkait

- [Security Controls & Backlog P0–P3](../40-security/security-controls.md)
- [Protecting a Review Endpoint](./protecting-a-review-endpoint.md)
- [Integrating Review Media & Events](./integrating-review-media-and-events.md)
- [Testing Guide & QA Acceptance Matrix](./testing.md)
