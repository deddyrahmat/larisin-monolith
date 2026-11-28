---
title: "Integrating Review Media, Domain Events & Batch User Hydration"
module: review-module
doc_type: how-to
status: stable
owner: "@team-review"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/review/review.module.ts
  - src/modules/review/controller/review-media.controller.ts
  - src/modules/review/service/review.service.ts
  - src/modules/review/service/review.scheduler.ts
  - src/modules/product-catalog/service/product-event.listener.ts
  - src/modules/notification/service/notification.listener.ts
  - src/prisma/notification/schema.prisma
  - src/modules/user/contract/user.contract.ts
  - src/modules/user/contract/user-contract.impl.ts
  - src/core/infrastructure/file-gateway/file-gateway.module.ts
  - src/core/infrastructure/file-gateway/file-uploader.service.ts
  - src/core/ports/file-storage.port.ts
---

# Integrating Review Media, Domain Events & Batch User Hydration

Panduan teknis ini menjelaskan 4 pola integrasi lintas-modul yang krusial pada `review-module`:

1. Integrasi `FileUploaderService` (`REVIEW_FILE_GATEWAY_TOKEN`) untuk foto & 4-step multipart video serta penghapusan file fisik.
2. Emisi event `review.rating.updated` pasca-commit transaksi dan konsumsinya di `ProductEventListener`.
3. Penyambungan `NotificationListener` untuk event `review.created` & `review.reminder` yang saat ini belum memiliki consumer (*orphan events*).
4. Penggantian loop N+1 `USER_CONTRACT.getUser()` menjadi *batch hydration*.

---

## 1. Menggunakan `FileUploaderService` untuk Foto & 4-Step Multipart Video

`ReviewModule` mendaftarkan `FileGatewayModule.register('REVIEW_FILE_GATEWAY_TOKEN')` (`src/modules/review/review.module.ts:25`), yang menyediakan 3 provider: `FILE_STORAGE_PORT`, `FileUploaderService`, dan `MediaUploadRateLimiter`.

### Alur 4-Step Multipart Video Upload

```mermaid
sequenceDiagram
    participant Client as Frontend (B2C)
    participant RMC as ReviewMediaController
    participant DB as larisin_reviews DB
    participant FG as File Gateway (REVIEW_FILE_GATEWAY_TOKEN)

    Client->>RMC: "1. POST /reviews/:reviewId/media/video/initiate"
    RMC->>FG: "initiateMultipartUpload(fileName, mimeType, fileSize, folder)"
    FG-->>RMC: "{ upload_id, file_path, parts }"
    RMC->>DB: "Create VideoUploadSession (status=INITIATED, expiresAt=+24h)"
    RMC-->>Client: "{ sessionId, uploadId, filePath, parts, totalParts }"

    loop Setiap chunk 5 MB (partNumber = 1..totalParts)
        Client->>RMC: "2. POST /reviews/:reviewId/media/video/part (multipart)"
        RMC->>DB: "Update status INITIATED -> UPLOADING"
        RMC->>FG: "uploadMultipartPart(uploadId, filePath, partNumber, chunk)"
        FG-->>RMC: "{ part_number, etag }"
        RMC-->>Client: "{ partNumber, etag }"
    end

    alt Upload selesai
        Client->>RMC: "3A. POST /reviews/:reviewId/media/video/complete"
        RMC->>DB: "Update status -> COMPLETING"
        RMC->>FG: "completeMultipartUpload(uploadId, filePath, ..., mappedParts)"
        FG-->>RMC: "{ file_id, public_url }"
        RMC->>DB: "$transaction: Create ReviewMedia + Update session COMPLETED"
        RMC-->>Client: "{ id, url, thumbnailUrl, fileId, sessionId }"
    else Dibatalkan pengguna
        Client->>RMC: "3B. POST /reviews/:reviewId/media/video/abort"
        RMC->>FG: "abortMultipartUpload(uploadId, filePath)"
        RMC->>DB: "Update status -> ABORTED"
    end
```

### Menghapus File Fisik Saat Media Dihapus (Menutup P1-06)

Saat ini `ReviewMediaController.deleteMedia()` (`lines 407-411`) hanya menghapus baris `ReviewMedia` di PostgreSQL. Untuk menghapus file fisik secara bersih dari File Gateway, injeksikan `FILE_STORAGE_PORT`:

```typescript
import { Inject, Logger } from '@nestjs/common';
import { FILE_STORAGE_PORT } from '../../../core/ports/file-storage.port.js';
import type { IFileStoragePort } from '../../../core/ports/file-storage.port.js';

// Di dalam constructor ReviewMediaController:
// @Inject(FILE_STORAGE_PORT) private readonly fileStorage: IFileStoragePort

async deletePhysicalMediaSafely(fileId: string | null): Promise<void> {
  if (!fileId || fileId === 'N/A' || fileId.startsWith('http')) {
    return; // Lewati data seed/legacy yang tidak punya file_id valid
  }
  try {
    await this.fileStorage.deleteFile(fileId);
  } catch (err: any) {
    // Log untuk rekonsiliasi File Gateway agar penghapusan record DB tetap idempoten
    this.logger.warn(
      `Gagal menghapus file fisik ${fileId} di File Gateway: ${err?.message}`,
    );
  }
}
```

---

## 2. Memancarkan `review.rating.updated` Pasca-Commit & Konsumsi di `ProductEventListener`

> [!WARNING] Implementation Note
> Di kode saat ini (`src/modules/review/service/review.service.ts:319-322,388-401`), `this.eventEmitter.emit('review.rating.updated', ...)` dipanggil **di dalam** `recalculateProductAggregate()` yang dieksekusi di dalam `this.prisma.$transaction(...)`. Jika transaksi gagal/rollback pada langkah berikutnya, `ProductEventListener` sudah terlanjur menulis rating baru ke database `larisin_products` (Temuan **P1-07**).

### Pola yang Benar: Compute Inside Transaction, Emit After Commit

```typescript
export interface RatingUpdatedEvent {
  productId: string;
  newAverageRating: number;
  newBayesianScore: number;
  totalReviews: number;
  ratingDistribution: Record<1 | 2 | 3 | 4 | 5, number>;
  timestamp: string;
}

// 1. Helper di dalam ReviewService: HANYA hitung & upsert, JANGAN emit di dalam tx
private async recalculateProductAggregateInTx(
  tx: any,
  productId: string,
): Promise<RatingUpdatedEvent> {
  const starCounts = await tx.review.groupBy({
    where: { productId, status: 'PUBLISHED' },
    by: ['rating'],
    _count: true,
  });

  let totalReviews = 0;
  let totalScore = 0;
  const distribution = {
    rating1Count: 0,
    rating2Count: 0,
    rating3Count: 0,
    rating4Count: 0,
    rating5Count: 0,
  };

  for (const row of starCounts) {
    const count = row._count;
    totalReviews += count;
    totalScore += row.rating * count;
    if (row.rating >= 1 && row.rating <= 5) {
      (distribution as Record<string, number>)[`rating${row.rating}Count`] = count;
    }
  }

  const arithmeticAverage = totalReviews > 0 ? totalScore / totalReviews : 0;
  const bayesianScore =
    (this.C * this.m + totalReviews * arithmeticAverage) /
    (this.C + totalReviews);

  const updated = await tx.productRatingAggregate.upsert({
    where: { productId },
    create: {
      productId,
      totalReviews,
      averageRating: arithmeticAverage,
      bayesianScore,
      ...distribution,
    },
    update: {
      totalReviews,
      averageRating: arithmeticAverage,
      bayesianScore,
      ...distribution,
    },
  });

  return {
    productId,
    newAverageRating: arithmeticAverage,
    newBayesianScore: bayesianScore,
    totalReviews: updated.totalReviews,
    ratingDistribution: {
      1: updated.rating1Count,
      2: updated.rating2Count,
      3: updated.rating3Count,
      4: updated.rating4Count,
      5: updated.rating5Count,
    },
    timestamp: new Date().toISOString(),
  };
}

// 2. Pemanggil (createReview / updateReview / moderateReviewStatus):
const { review, ratingEvent } = await this.prisma.$transaction(async (tx) => {
  // ... mutasi Review & ReviewEligibility ...
  const eventPayload = await this.recalculateProductAggregateInTx(tx, productId);
  return { review: savedReview, ratingEvent: eventPayload };
});

// Emit SETELAH commit PostgreSQL sukses 100%
this.eventEmitter.emit('review.rating.updated', ratingEvent);
```

### Konsumsi di `ProductEventListener` (Sudah Aktif)

`src/modules/product-catalog/service/product-event.listener.ts:11-31` sudah mendengarkan `review.rating.updated` dan memetakan ketiga metrik ke tabel `products`:

```typescript
@OnEvent('review.rating.updated')
async handleReviewRatingUpdated(payload: {
  productId: string;
  newAverageRating: number;
  newBayesianScore: number;
  totalReviews: number;
}) {
  await this.prisma.product.update({
    where: { id: payload.productId },
    data: {
      rating: payload.newAverageRating,      // Ditampilkan ke pembeli di kartu produk
      ratingScore: payload.newBayesianScore, // Digunakan untuk sorting "Rating Tertinggi"
      reviewCount: payload.totalReviews,
    },
  });
}
```

---

## 3. Menyambungkan `NotificationListener` untuk Orphan Events (`review.created` & `review.reminder`)

> [!WARNING] Implementation Note
> Saat ini `ReviewService.createReview()` (`lines 327-334`) memancarkan `review.created` dan `ReviewScheduler.sendReviewReminders()` (`lines 53-58`) memancarkan `review.reminder`, tetapi **`NotificationListener` (`src/modules/notification/service/notification.listener.ts`) tidak memiliki handler `@OnEvent` untuk keduanya**. Padahal enum `REVIEW_RECEIVED`, `REVIEW_REMINDER_D3`, `REVIEW_REMINDER_D14`, `REVIEW_REMINDER_D25`, dan `REVIEW_REPLY_RECEIVED` **sudah tersedia** di `src/prisma/notification/schema.prisma:33-37`!

### Langkah 3A: Perkaya Payload Event dengan `productName`

Di `ReviewService.createReview()`:

```typescript
this.eventEmitter.emit('review.created', {
  reviewId: review.id,
  productId: review.productId,
  productName: eligibility.productName || 'Produk',
  userId,
  shopId: review.shopId,
  rating: review.rating,
  timestamp: new Date().toISOString(),
});
```

Di `ReviewScheduler.sendReviewReminders()`:

```typescript
this.eventEmitter.emit('review.reminder', {
  eligibilityId: el.id,
  userId: el.userId,
  subOrderId: el.subOrderId,
  productId: el.productId,
  productName: el.productName || 'Produk',
  reminderType, // 'D3' | 'D14' | 'D25'
  timestamp: new Date().toISOString(),
});
```

### Langkah 3B: Tambahkan Handler di `NotificationListener`

Tambahkan dua handler berikut ke `src/modules/notification/service/notification.listener.ts`:

```typescript
@OnEvent('review.created')
handleReviewCreated(event: {
  reviewId: string;
  productId: string;
  productName?: string;
  userId: string;
  shopId: string;
  rating: number;
  timestamp?: string;
}) {
  return this.notify(
    { ...event, userId: event.shopId, actionUrl: `/seller/reviews/${event.reviewId}` },
    NotificationType.REVIEW_RECEIVED,
    NotificationCategory.TRANSACTIONAL,
    [NotificationChannel.IN_APP, NotificationChannel.EMAIL],
    `REVIEW_RECEIVED:${event.reviewId}`,
    `Ulasan Baru (${event.rating}★) untuk ${event.productName || 'Produk Anda'}`,
    `Pembeli baru saja memberikan rating ${event.rating} bintang pada produk ${event.productName || event.productId}. Segera balas ulasan untuk meningkatkan kepercayaan toko!`,
    'review-service',
    'REVIEW',
    event.reviewId,
  );
}

@OnEvent('review.reminder')
handleReviewReminder(event: {
  eligibilityId?: string;
  userId: string;
  subOrderId: string;
  productId?: string;
  productName?: string;
  reminderType: 'D3' | 'D14' | 'D25';
  timestamp?: string;
}) {
  const typeMap = {
    D3: NotificationType.REVIEW_REMINDER_D3,
    D14: NotificationType.REVIEW_REMINDER_D14,
    D25: NotificationType.REVIEW_REMINDER_D25,
  } as const;

  const daysLeftText =
    event.reminderType === 'D25'
      ? 'Sisa 5 hari lagi sebelum masa ulasan berakhir!'
      : 'Bagikan pengalaman belanja Anda agar membantu pembeli lain.';

  return this.notify(
    { ...event, actionUrl: `/orders/${event.subOrderId}/review` },
    typeMap[event.reminderType],
    NotificationCategory.REMINDER,
    [NotificationChannel.IN_APP, NotificationChannel.PUSH, NotificationChannel.EMAIL],
    `REVIEW_REMINDER:${event.eligibilityId || event.subOrderId}:${event.reminderType}`,
    `Yuk, Beri Ulasan untuk ${event.productName || 'Pesanan Anda'}!`,
    `Pesanan #${event.subOrderId} sudah selesai. ${daysLeftText}`,
    'review-service',
    'REVIEW_ELIGIBILITY',
    event.eligibilityId || event.subOrderId,
  );
}
```

---

## 4. Mengganti N+1 `USER_CONTRACT.getUser()` dengan Batch Hydration

**Masalah yang diselesaikan:** Temuan **P1-04** (`src/modules/review/service/review.service.ts:692-722`). Untuk halaman ulasan dengan `limit=20`, implementasi saat ini membuka hingga **20 query paralel** ke `larisin_users` (yang hanya memiliki `DB_POOL_MAX_USER=3` di `.env.example`).

### Langkah 4A: Tambah Method Batch di `IUserContract` & `UserContractImpl`

Di `src/modules/user/contract/user.contract.ts`:

```typescript
export interface PublicReviewerProfile {
  userId: string;
  name: string;
  avatar: string;
}

// Tambahkan pada interface IUserContract:
getPublicProfilesByIds(userIds: string[]): Promise<Map<string, PublicReviewerProfile>>;
```

Di `src/modules/user/contract/user-contract.impl.ts`:

```typescript
async getPublicProfilesByIds(
  userIds: string[],
): Promise<Map<string, { userId: string; name: string; avatar: string }>> {
  const uniqueIds = Array.from(new Set(userIds.filter(Boolean)));
  const result = new Map<string, { userId: string; name: string; avatar: string }>();
  if (uniqueIds.length === 0) return result;

  const users = await this.prisma.user.findMany({
    where: { id: { in: uniqueIds }, deletedAt: null },
    select: {
      id: true,
      name: true,
      profile: { select: { profileImage: true } },
    },
  });

  for (const u of users) {
    result.set(u.id, {
      userId: u.id,
      name: u.name,
      avatar: u.profile?.profileImage || '',
    });
  }
  return result;
}
```

### Langkah 4B: Konsumsi Batch Map di `ReviewService.getProductReviews()`

```typescript
const safeLimit = Math.min(Math.max(1, limit), 50);

// ... setelah query reviews (dengan comments where: { isDeleted: false, parentId: null }) ...

const nonAnonymousUserIds = reviews
  .filter((r) => !r.isAnonymous)
  .map((r) => r.userId);

const profileMap = await this.userContract
  .getPublicProfilesByIds(nonAnonymousUserIds)
  .catch((err) => {
    this.logger.warn(`Batch user hydration failed: ${err?.message}`);
    return new Map();
  });

const mapped = reviews.map((r) => {
  const profile = !r.isAnonymous ? profileMap.get(r.userId) : undefined;
  return {
    ...r,
    userId: r.isAnonymous ? '***' : r.userId,
    userName: profile?.name,
    userAvatar: profile?.avatar,
  };
});
```

Dengan pola ini, **20–50 ulasan hanya membutuhkan 1 query `WHERE id IN (...)`** ke `larisin_users` alih-alih 20–50 query paralel.

---

## Dokumen Terkait

- [Alur Media Upload Pipeline](../20-business-flows/media-upload-pipeline.md)
- [Alur Rating Engine & Product Sync](../20-business-flows/rating-engine-and-product-sync.md)
- [Internal Contract & Domain Events](../30-api-reference/internal-contract-and-events.md)
- [Security Controls & Backlog P0–P3](../40-security/security-controls.md)
- [Common Pitfalls & Anti-Patterns](./common-pitfalls.md)
