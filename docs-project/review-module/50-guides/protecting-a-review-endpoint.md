---
title: "Protecting a Review Endpoint (Security & RBAC Recipes)"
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
  - src/core/guards/permissions.guard.ts
  - src/core/guards/require-permissions.decorator.ts
  - src/core/auth/portal-policy.ts
  - src/core/infrastructure/file-gateway/file-uploader.service.ts
  - src/core/infrastructure/file-gateway/media-upload.policy.ts
  - src/core/infrastructure/file-gateway/media-upload-rate-limiter.service.ts
---

# Protecting a Review Endpoint

Panduan ini menyediakan **4 resep TypeScript siap pakai** (*copy-pasteable*) untuk memperbaiki celah otorisasi, race condition, dan keamanan upload media pada `review-module` sesuai standar arsitektur `larisin-monolith`.

> [!NOTE]
> Seluruh resep di bawah mengimpor guard, decorator, dan utility yang **sudah tersedia** di `src/core/` (`PermissionsGuard`, `@RequirePermissions`, `isPlatformAdminOrStaff`, `FileUploaderService.uploadWithPolicy`, dan `MediaUploadRateLimiter`).

---

## Resep 1: Buyer Ownership + Atomic 30-Day / 1x Edit Guard (Anti-TOCTOU)

**Masalah yang diselesaikan:** Temuan **P1-03** (`src/modules/review/service/review.service.ts:505-616`) mengecek `review.editCount >= 1` di luar `$transaction`, sehingga dua request `PATCH /api/v1/reviews/:id` bersamaan dapat lolos dan mengedit ulasan 2 kali.

**Solusi:** Lakukan validasi + pembaruan secara atomik di dalam `$transaction` menggunakan `updateMany` bersyarat (`editCount: 0` dan `editableUntil: { gt: now }`), lalu pancarkan event `review.rating.updated` **setelah** transaksi commit (juga menutup **P1-07**).

```typescript
import {
  BadRequestAppException,
  ForbiddenAppException,
  NotFoundAppException,
} from '../../../core/exceptions/app.exception.js';
import { ErrorCode } from '../../../core/exceptions/error-codes.js';
import type { UpdateReviewDto } from '../dto/update-review.dto.js';

async updateReviewAtomic(
  userId: string,
  reviewId: string,
  dto: UpdateReviewDto,
) {
  const now = new Date();

  const { updatedReview, ratingEventPayload } =
    await this.prisma.$transaction(async (tx) => {
      // 1. Cek eksistensi & kepemilikan untuk pesan error yang akurat
      const existing = await tx.review.findUnique({
        where: { id: reviewId },
        select: {
          id: true,
          userId: true,
          productId: true,
          rating: true,
          title: true,
          content: true,
          isAnonymous: true,
          editCount: true,
          editableUntil: true,
        },
      });

      if (!existing) {
        throw new NotFoundAppException(
          'Ulasan tidak ditemukan.',
          ErrorCode.REVIEW_NOT_FOUND,
          { reviewId },
        );
      }

      if (existing.userId !== userId) {
        throw new ForbiddenAppException(
          'Anda tidak memiliki hak untuk mengubah ulasan ini.',
          ErrorCode.FORBIDDEN,
          { reviewId, userId },
        );
      }

      if (existing.editableUntil && existing.editableUntil <= now) {
        throw new BadRequestAppException(
          'Batas waktu perubahan ulasan telah berakhir (30 hari sejak ulasan dibuat).',
          ErrorCode.BAD_REQUEST,
          { reviewId, editableUntil: existing.editableUntil },
        );
      }

      const newRating =
        dto.rating !== undefined ? dto.rating : existing.rating;
      const newContent =
        dto.content !== undefined
          ? dto.content.trim()
          : dto.body !== undefined
            ? dto.body.trim()
            : existing.content;
      const newTitle =
        dto.title !== undefined
          ? dto.title
            ? dto.title.trim()
            : null
          : existing.title;

      // 2. Atomic Guard: hanya 1 transaksi paralel yang dapat mengubah baris dengan editCount = 0
      const claimed = await tx.review.updateMany({
        where: {
          id: reviewId,
          userId,
          editCount: 0,
          OR: [{ editableUntil: null }, { editableUntil: { gt: now } }],
        },
        data: {
          rating: newRating,
          title: newTitle,
          content: newContent,
          isAnonymous:
            dto.isAnonymous !== undefined
              ? dto.isAnonymous
              : existing.isAnonymous,
          isEdited: true,
          editCount: { increment: 1 },
          lastEditedAt: now,
        },
      });

      if (claimed.count === 0) {
        throw new BadRequestAppException(
          'Batas maksimal perubahan ulasan telah tercapai (1 kali) atau jendela edit telah berakhir.',
          ErrorCode.BAD_REQUEST,
          { reviewId },
        );
      }

      const updated = await tx.review.findUniqueOrThrow({
        where: { id: reviewId },
        include: { media: true, eligibility: true },
      });

      const ratingEvent =
        newRating !== existing.rating
          ? await this.recalculateProductAggregateWithoutEmit(
              tx,
              existing.productId,
            )
          : null;

      return { updatedReview: updated, ratingEventPayload: ratingEvent };
    });

  // 3. Emit event HANYA setelah transaksi database berhasil commit
  if (ratingEventPayload) {
    this.eventEmitter.emit('review.rating.updated', ratingEventPayload);
  }

  return updatedReview;
}
```

---

## Resep 2: Memperbaiki `AdminReviewController` dengan `PermissionsGuard` & `isPlatformAdminOrStaff`

**Masalah yang diselesaikan:** Temuan **P0-01** (`SUPER_ADMIN` terkunci karena cek `req.user.primaryRole !== 'ADMIN'`), **P0-02** (moderasi tidak menghitung ulang aggregate), dan **P2-05** (validasi `status` & batas `limit`).

**Prasyarat:** Tambahkan `review:read` dan `review:moderate` ke array `globalPermissions` di `scripts/seed/seed-user.ts` sebelum mendeploy ke role non-Super-Admin (seperti `CS`). Untuk `SUPER_ADMIN` dan `ADMIN`, `PermissionsGuard` sudah otomatis mengizinkan via `isSuperAdminRole()` (`src/core/guards/permissions.guard.ts:92-94`).

```typescript
import {
  Controller,
  Get,
  Param,
  Put,
  UseGuards,
  Req,
  Query,
  ParseIntPipe,
  DefaultValuePipe,
} from '@nestjs/common';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../../core/guards/permissions.guard.js';
import { RequirePermissions } from '../../../core/guards/require-permissions.decorator.js';
import { isPlatformAdminOrStaff } from '../../../core/auth/portal-policy.js';
import {
  BadRequestAppException,
  ForbiddenAppException,
} from '../../../core/exceptions/app.exception.js';
import { ErrorCode } from '../../../core/exceptions/error-codes.js';
import { ReviewService } from '../service/review.service.js';

const VALID_REVIEW_STATUSES = ['PUBLISHED', 'HIDDEN', 'DELETED'] as const;
type ValidReviewStatus = (typeof VALID_REVIEW_STATUSES)[number];

@Controller('admin/reviews')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class AdminReviewController {
  constructor(private readonly reviewService: ReviewService) {}

  @Get()
  @RequirePermissions({ action: 'review:read', isTenantSpecific: false })
  async getReviews(
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
    @Query('limit', new DefaultValuePipe(10), ParseIntPipe) limit: number,
    @Req() req: any,
    @Query('status') status?: string,
  ) {
    // Defense-in-depth Strict Portal Segregation: tolak Customer & Vendor
    if (
      !isPlatformAdminOrStaff(
        req.user?.primaryRole,
        req.user?.global_permissions,
      )
    ) {
      throw new ForbiddenAppException(
        'Akses ditolak: Hanya Admin/Staf Platform yang diizinkan.',
        ErrorCode.FORBIDDEN,
      );
    }

    if (
      status &&
      !VALID_REVIEW_STATUSES.includes(status as ValidReviewStatus)
    ) {
      throw new BadRequestAppException(
        'Parameter status tidak valid.',
        ErrorCode.BAD_REQUEST,
        { status, allowed: VALID_REVIEW_STATUSES },
      );
    }

    const safePage = Math.max(1, page);
    const safeLimit = Math.min(Math.max(1, limit), 100);

    return this.reviewService.getAdminReviews({
      page: safePage,
      limit: safeLimit,
      status: status as ValidReviewStatus | undefined,
    });
  }

  @Put(':id/status')
  @RequirePermissions({ action: 'review:moderate', isTenantSpecific: false })
  async updateStatus(
    @Param('id') id: string,
    @Query('status') status: ValidReviewStatus,
    @Req() req: any,
  ) {
    if (
      !isPlatformAdminOrStaff(
        req.user?.primaryRole,
        req.user?.global_permissions,
      )
    ) {
      throw new ForbiddenAppException(
        'Akses ditolak: Hanya Admin/Staf Platform yang diizinkan.',
        ErrorCode.FORBIDDEN,
      );
    }

    if (!VALID_REVIEW_STATUSES.includes(status)) {
      throw new BadRequestAppException(
        'Status tidak valid.',
        ErrorCode.BAD_REQUEST,
        { status },
      );
    }

    // Wajib lewat ReviewService agar ProductRatingAggregate & larisin_products sinkron!
    return this.reviewService.moderateReviewStatus(id, status);
  }
}
```

---

## Resep 3: Verifikasi Kepemilikan Toko (`tenant_permissions[shopId]`) untuk Balasan Penjual & Hapus Komentar

**Masalah yang diselesaikan:** Temuan **P0-03** (role penjual selalu jatuh ke `BUYER` dan tidak memverifikasi `review.shopId`) serta **P0-04** (`req.user.role` selalu `undefined` sehingga admin gagal menghapus komentar).

```typescript
import {
  Controller,
  Post,
  Delete,
  Param,
  Body,
  UseGuards,
  Req,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { isPlatformAdminOrStaff } from '../../../core/auth/portal-policy.js';
import { CommentService } from '../service/comment.service.js';

interface AuthUser {
  userId: string;
  primaryRole?: string;
  global_permissions?: string[];
  tenant_permissions?: Record<string, string[]>;
}

@Controller('reviews/:reviewId/comments')
@UseGuards(JwtAuthGuard)
export class CommentController {
  constructor(private readonly commentService: CommentService) {}

  @Post()
  async addComment(
    @Param('reviewId') reviewId: string,
    @Body() body: { content: string; parentId?: string },
    @Req() req: { user: AuthUser },
  ) {
    // Biarkan CommentService memuat review.shopId lalu menentukan role secara otoritatif
    return this.commentService.addCommentWithAuthContext(
      req.user,
      reviewId,
      body.content,
      body.parentId,
    );
  }

  @Delete(':commentId')
  @HttpCode(HttpStatus.OK)
  async deleteComment(
    @Param('commentId') commentId: string,
    @Req() req: { user: AuthUser },
  ) {
    const isAdminModerator = isPlatformAdminOrStaff(
      req.user.primaryRole,
      req.user.global_permissions,
    );

    await this.commentService.deleteComment(
      commentId,
      req.user.userId,
      isAdminModerator,
    );
    return { message: 'Komentar berhasil dihapus' };
  }
}
```

Di dalam `CommentService`:

```typescript
import { UserRole } from '@prisma/client-review';
import { isPlatformAdminOrStaff } from '../../../core/auth/portal-policy.js';
import {
  BadRequestAppException,
  ForbiddenAppException,
  NotFoundAppException,
} from '../../../core/exceptions/app.exception.js';
import { ErrorCode } from '../../../core/exceptions/error-codes.js';

function resolveCommentRoleForReview(
  user: {
    primaryRole?: string;
    global_permissions?: string[];
    tenant_permissions?: Record<string, string[]>;
  },
  reviewShopId: string,
): UserRole {
  // 1. Strict Portal Segregation: Admin/Staf Platform selalu dicatat sebagai ADMIN
  if (isPlatformAdminOrStaff(user.primaryRole, user.global_permissions)) {
    return UserRole.ADMIN;
  }

  // 2. Penjual HANYA mendapat badge SELLER jika punya izin di tenant review.shopId
  const shopPerms = user.tenant_permissions?.[reviewShopId] ?? [];
  const canReplyAsSeller =
    shopPerms.includes('review:reply') ||
    shopPerms.includes('chat:reply') ||
    shopPerms.includes('shop:manage');

  if (canReplyAsSeller) {
    return UserRole.SELLER;
  }

  // 3. Pengguna lain (pembeli) dicatat sebagai BUYER
  return UserRole.BUYER;
}
```

Dan pada `deleteComment()`:

```typescript
if (comment.userId !== userId && !isAdminModerator) {
  throw new ForbiddenAppException(
    'Anda tidak berwenang menghapus komentar ini.',
    ErrorCode.FORBIDDEN,
    { commentId, userId },
  );
}
```

---

## Resep 4: Mengamankan Upload Foto Ulasan (`uploadWithPolicy` + `MediaUploadRateLimiter`)

**Masalah yang diselesaikan:** Temuan **P0-05** (celah Stored XSS SVG & MIME spoofing di `uploadImageFromRequest()`) dan **P1-02** (tidak ada rate limiter per-user & batas jumlah foto per ulasan).

```typescript
import { Controller, Post, Param, Req, UseGuards } from '@nestjs/common';
import { FileUploaderService } from '../../../core/infrastructure/file-gateway/file-uploader.service.js';
import { MediaUploadRateLimiter } from '../../../core/infrastructure/file-gateway/media-upload-rate-limiter.service.js';
import {
  BadRequestAppException,
  ForbiddenAppException,
  NotFoundAppException,
} from '../../../core/exceptions/app.exception.js';
import { ErrorCode } from '../../../core/exceptions/error-codes.js';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { ReviewPrismaService } from '../repository/review-prisma.service.js';

const MAX_PHOTOS_PER_REVIEW = 5;

const REVIEW_PHOTO_POLICY = {
  context: 'review-photo',
  allowedMimeTypes: ['image/jpeg', 'image/png', 'image/webp'] as const, // SVG diblokir total
  maxFileSizeBytes: 5 * 1024 * 1024, // 5 MB (stream limit Fastify)
  maxDimensionPx: 4096,              // anti decompression bomb
  tokenEnvKey: 'USER_FILE_GATEWAY_TOKEN' as const, // metadata policy; adapter tetap pakai REVIEW_FILE_GATEWAY_TOKEN dari ReviewModule
};

@Controller('reviews/:reviewId/media')
export class ReviewMediaController {
  constructor(
    private readonly uploaderService: FileUploaderService,
    private readonly uploadRateLimiter: MediaUploadRateLimiter,
    private readonly prisma: ReviewPrismaService,
  ) {}

  @UseGuards(JwtAuthGuard)
  @Post('photo')
  async uploadPhoto(@Param('reviewId') reviewId: string, @Req() req: any) {
    const userId = req.user.userId;

    // 1. Per-user distributed upload rate limit (15 upload / 60 detik via Redis)
    await this.uploadRateLimiter.enforce(userId);

    // 2. Verifikasi kepemilikan ulasan & jendela edit
    const review = await this.prisma.review.findUnique({
      where: { id: reviewId },
      include: { media: { select: { id: true, type: true } } },
    });

    if (!review) {
      throw new NotFoundAppException(
        'Ulasan tidak ditemukan.',
        ErrorCode.REVIEW_NOT_FOUND,
        { reviewId },
      );
    }

    if (review.userId !== userId) {
      throw new ForbiddenAppException(
        'Bukan pemilik ulasan.',
        ErrorCode.FORBIDDEN,
        { reviewId },
      );
    }

    const existingPhotoCount = review.media.filter(
      (m) => m.type === 'IMAGE',
    ).length;
    if (existingPhotoCount >= MAX_PHOTOS_PER_REVIEW) {
      throw new BadRequestAppException(
        `Maksimal ${MAX_PHOTOS_PER_REVIEW} foto per ulasan.`,
        ErrorCode.BAD_REQUEST,
        { reviewId, existingPhotoCount },
      );
    }

    // 3. Upload dengan magic-byte verification, dimension check, & stream size cap
    const uploaded = await this.uploaderService.uploadWithPolicy(
      req,
      `reviews/${reviewId}/photos`,
      REVIEW_PHOTO_POLICY,
    );

    const reviewMedia = await this.prisma.reviewMedia.create({
      data: {
        reviewId,
        type: 'IMAGE',
        url: uploaded.url,
        fileId: uploaded.fileId,
      },
    });

    return {
      message: 'Foto berhasil diunggah',
      data: reviewMedia,
    };
  }
}
```

> [!TIP]
> `MediaUploadRateLimiter` sudah diekspor otomatis oleh `FileGatewayModule.register('REVIEW_FILE_GATEWAY_TOKEN')` (`src/core/infrastructure/file-gateway/file-gateway.module.ts:46-47`), sehingga Anda **tidak perlu** mendaftarkannya ulang di `ReviewModule.providers` — cukup injeksikan langsung di constructor `ReviewMediaController`.

---

## Dokumen Terkait

- [Permission Catalog & Authorization Audit](../40-security/permission-catalog.md)
- [Security Controls & Backlog P0–P3](../40-security/security-controls.md)
- [Panduan Integrasi Media & Event](./integrating-review-media-and-events.md)
- [Common Pitfalls & Anti-Patterns](./common-pitfalls.md)
