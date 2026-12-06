import {
  Injectable,
  Inject,
  Optional,
  Logger,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ReviewPrismaService } from '../repository/review-prisma.service.js';
import { USER_CONTRACT } from '../../user/contract/user.contract.js';
import type { IUserContract } from '../../user/contract/user.contract.js';
import { ORDER_CONTRACT } from '../../order/contract/order.contract.js';
import type { IOrderContract } from '../../order/contract/order.contract.js';
import {
  BadRequestAppException,
  ForbiddenAppException,
  NotFoundAppException,
} from '../../../core/exceptions/app.exception.js';
import { ErrorCode } from '../../../core/exceptions/error-codes.js';

const MAX_PRODUCT_REVIEWS_LIMIT = 50;
const DEFAULT_PRODUCT_REVIEWS_LIMIT = 10;

function resolveSafeReviewPagination(page: number, limit: number) {
  const safePage = Number.isFinite(page) && page >= 1 ? Math.floor(page) : 1;
  const requestedLimit =
    Number.isFinite(limit) && limit >= 1
      ? Math.floor(limit)
      : DEFAULT_PRODUCT_REVIEWS_LIMIT;

  return {
    safePage,
    safeLimit: Math.min(requestedLimit, MAX_PRODUCT_REVIEWS_LIMIT),
  };
}

@Injectable()
export class ReviewService {
  private readonly logger = new Logger(ReviewService.name);

  private readonly C = 10;
  private readonly m = 4.2;

  constructor(
    private readonly prisma: ReviewPrismaService,
    private readonly eventEmitter: EventEmitter2,
    @Inject(USER_CONTRACT) private readonly userContract: IUserContract,
    @Optional() @Inject(ORDER_CONTRACT) private readonly orderContract?: IOrderContract,
  ) {}

  /**
   * Self-healing: Pastikan setiap SubOrder milik user yang sudah COMPLETED dalam 30 hari terakhir
   * memiliki entri ReviewEligibility (tahan terhadap data seeding atau event yang sempat tertunda).
   */
  private async syncCompletedOrderEligibilities(
    userId: string,
    subOrderId?: string,
  ): Promise<void> {
    if (!this.orderContract || !userId) return;
    try {
      const completedItems =
        await this.orderContract.getCompletedSubOrderItemsForUser(
          userId,
          subOrderId,
        );
      if (!completedItems || completedItems.length === 0) return;

      const existing = await this.prisma.reviewEligibility.findMany({
        where: {
          userId,
          ...(subOrderId ? { subOrderId } : {}),
        },
        select: { subOrderId: true, productId: true },
      });

      const existingKeys = new Set(
        existing.map((e) => `${e.subOrderId}:${e.productId}`),
      );

      const missingItems = completedItems.filter(
        (item) =>
          item.productId &&
          !existingKeys.has(`${item.subOrderId}:${item.productId}`),
      );

      for (const item of missingItems) {
        const expiresAt = new Date(
          item.completedAt.getTime() + 30 * 24 * 60 * 60 * 1000,
        );
        if (expiresAt.getTime() <= Date.now()) continue;

        await this.prisma.reviewEligibility.upsert({
          where: {
            userId_subOrderId_productId: {
              userId,
              subOrderId: item.subOrderId,
              productId: item.productId,
            },
          },
          create: {
            userId,
            subOrderId: item.subOrderId,
            shopId: item.shopId,
            productId: item.productId,
            productName: item.productName || 'Produk',
            productImageUrl: item.productImageUrl || null,
            expiresAt,
          },
          update: {},
        });
      }
    } catch (err: any) {
      this.logger.warn(
        `[Self-Heal Eligibility] Failed syncing completed orders for user ${userId}: ${err?.message || err}`,
      );
    }
  }

  async getReviewEligibilities(
    userId: string,
    subOrderId?: string,
    status?: string,
  ) {
    await this.syncCompletedOrderEligibilities(userId, subOrderId);

    const where: any = {
      userId,
    };
    if (subOrderId) {
      where.subOrderId = subOrderId;
    }
    if (status) {
      where.status = status;
      if (status === 'PENDING') {
        where.expiresAt = { gt: new Date() };
      }
    } else {
      where.OR = [
        { status: 'PENDING', expiresAt: { gt: new Date() } },
        { status: 'REVIEWED' },
      ];
    }

    const items = await this.prisma.reviewEligibility.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      include: {
        review: {
          select: {
            id: true,
            rating: true,
            title: true,
            isEdited: true,
            editCount: true,
            editableUntil: true,
            createdAt: true,
          },
        },
      },
    });

    const now = Date.now();
    return items.map((item) => {
      const expiresAtTime = item.expiresAt.getTime();
      const diffMs = expiresAtTime - now;
      const daysRemaining = Math.max(
        0,
        Math.ceil(diffMs / (1000 * 60 * 60 * 24)),
      );
      const isReviewed = item.status === 'REVIEWED' || !!item.review;
      const canEdit = Boolean(
        item.review &&
          !item.review.isEdited &&
          (item.review.editCount ?? 0) < 1 &&
          item.review.editableUntil &&
          item.review.editableUntil.getTime() > now,
      );

      return {
        id: item.id,
        productId: item.productId,
        productName: item.productName || 'Produk',
        productImageUrl: item.productImageUrl || null,
        subOrderId: item.subOrderId,
        shopId: item.shopId,
        userId: item.userId,
        status: item.status,
        isReviewed,
        reviewId: item.review?.id || null,
        review: item.review
          ? {
              id: item.review.id,
              rating: item.review.rating,
              title: item.review.title,
              isEdited: item.review.isEdited,
              editCount: item.review.editCount ?? 0,
              editableUntil: item.review.editableUntil
                ? item.review.editableUntil.toISOString()
                : null,
              canEdit,
              createdAt: item.review.createdAt.toISOString(),
            }
          : null,
        canEdit,
        editableUntil: item.review?.editableUntil
          ? item.review.editableUntil.toISOString()
          : null,
        expiresAt: item.expiresAt.toISOString(),
        createdAt: item.createdAt.toISOString(),
        daysRemaining,
      };
    });
  }

  async createReview(userId: string, data: any) {
    const { eligibilityId, rating, isAnonymous } = data;
    const reviewText = (data.content || data.body || '').trim();
    const mediaList = (data.media || data.mediaUrls || []).map((m: any) => ({
      type: m.type || 'IMAGE',
      url: m.url,
      thumbnail: m.thumbnail || null,
    }));

    let eligibility: any = null;
    if (eligibilityId) {
      eligibility = await this.prisma.reviewEligibility.findUnique({
        where: { id: eligibilityId },
      });
    }

    if (!eligibility && data.subOrderId && data.productId) {
      eligibility = await this.prisma.reviewEligibility.findFirst({
        where: {
          userId,
          subOrderId: data.subOrderId,
          productId: data.productId,
        },
      });
    }

    // Zero-Trust Authoritative Self-Healing: Jika eligibility belum ada di DB tetapi subOrder sah berstatus COMPLETED
    if (!eligibility && data.subOrderId && this.orderContract) {
      const verified = await this.orderContract.verifyCompletedSubOrderItem(
        userId,
        data.subOrderId,
        data.productId || '',
      );
      if (verified) {
        const expiresAt = new Date(
          Math.max(
            Date.now() + 24 * 60 * 60 * 1000,
            verified.completedAt.getTime() + 30 * 24 * 60 * 60 * 1000,
          ),
        );
        eligibility = await this.prisma.reviewEligibility.upsert({
          where: {
            userId_subOrderId_productId: {
              userId,
              subOrderId: verified.subOrderId,
              productId: verified.productId,
            },
          },
          create: {
            userId,
            subOrderId: verified.subOrderId,
            shopId: verified.shopId,
            productId: verified.productId,
            productName: verified.productName,
            productImageUrl: verified.productImageUrl,
            expiresAt,
          },
          update: {},
        });
      }
    }

    if (!eligibility || eligibility.userId !== userId) {
      throw new ForbiddenAppException(
        'Anda tidak memiliki hak untuk memberikan ulasan pada produk ini (transaksi belum selesai atau tidak ditemukan).',
        ErrorCode.FORBIDDEN,
        { eligibilityId, userId, subOrderId: data.subOrderId, productId: data.productId },
      );
    }

    if (eligibility.status !== 'PENDING') {
      throw new BadRequestAppException(
        'Ulasan sudah pernah dikirimkan sebelumnya.',
        ErrorCode.BAD_REQUEST,
        { eligibilityId: eligibility.id, status: eligibility.status },
      );
    }

    if (eligibility.expiresAt < new Date()) {
      await this.prisma.reviewEligibility.update({
        where: { id: eligibility.id },
        data: { status: 'EXPIRED' },
      });
      throw new BadRequestAppException(
        'Masa pengisian ulasan telah berakhir.',
        ErrorCode.BAD_REQUEST,
        { eligibilityId: eligibility.id, expiresAt: eligibility.expiresAt },
      );
    }

    const review = await this.prisma.$transaction(async (prisma) => {
      const newReview = await prisma.review.create({
        data: {
          eligibilityId: eligibility.id,
          userId,
          productId: eligibility.productId,
          shopId: eligibility.shopId,
          rating: Number(rating) || 5,
          title: data.title ? String(data.title).trim() : null,
          content: reviewText,
          isAnonymous: Boolean(isAnonymous),
          editableUntil: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
          isEdited: false,
          status: 'PUBLISHED',
          media: {
            create: mediaList.map((m: any) => ({
              type: m.type,
              url: m.url,
              fileId: m.fileId || null,
              thumbnail: m.thumbnail,
            })),
          },
        },
        include: { media: true },
      });

      await prisma.reviewEligibility.update({
        where: { id: eligibility.id },
        data: { status: 'REVIEWED' },
      });

      await this.recalculateProductAggregate(
        prisma,
        eligibility.productId,
      );

      return newReview;
    });

    this.eventEmitter.emit('review.created', {
      reviewId: review.id,
      productId: review.productId,
      userId,
      shopId: review.shopId,
      rating: Number(rating) || 5,
      timestamp: new Date().toISOString(),
    });

    return review;
  }

  private async recalculateProductAggregate(
    prisma: any,
    productId: string,
  ) {
    const starCounts = await prisma.review.groupBy({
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

    starCounts.forEach((row: any) => {
      const count = row._count;
      totalReviews += count;
      totalScore += row.rating * count;
      (distribution as any)[`rating${row.rating}Count`] = count;
    });

    const arithmeticAverage = totalReviews > 0 ? totalScore / totalReviews : 0;
    const bayesianScore =
      (this.C * this.m + totalReviews * arithmeticAverage) /
      (this.C + totalReviews);

    const updated = await prisma.productRatingAggregate.upsert({
      where: { productId },
      create: {
        productId,
        totalReviews,
        averageRating: arithmeticAverage,
        bayesianScore: bayesianScore,
        ...distribution,
      },
      update: {
        totalReviews,
        averageRating: arithmeticAverage,
        bayesianScore: bayesianScore,
        ...distribution,
      },
    });

    this.eventEmitter.emit('review.rating.updated', {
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
    });
  }

  async toggleHelpfulVote(reviewId: string, userId: string) {
    const existing = await this.prisma.reviewVote.findUnique({
      where: {
        reviewId_userId: { reviewId, userId },
      },
    });

    if (existing) {
      await this.prisma.$transaction([
        this.prisma.reviewVote.delete({ where: { id: existing.id } }),
        this.prisma.review.update({
          where: { id: reviewId },
          data: { helpfulVotes: { decrement: 1 } },
        }),
      ]);
      return { helpful: false };
    }

    await this.prisma.$transaction([
      this.prisma.reviewVote.create({
        data: { reviewId, userId },
      }),
      this.prisma.review.update({
        where: { id: reviewId },
        data: { helpfulVotes: { increment: 1 } },
      }),
    ]);
    return { helpful: true };
  }

  async getReviewById(reviewId: string, userId?: string) {
    const review = await this.prisma.review.findUnique({
      where: { id: reviewId },
      include: {
        media: true,
        eligibility: true,
      },
    });

    if (!review) {
      throw new NotFoundAppException(
        'Ulasan tidak ditemukan.',
        ErrorCode.REVIEW_NOT_FOUND,
        { reviewId },
      );
    }

    const now = Date.now();
    const canEdit = Boolean(
      userId &&
      review.userId === userId &&
      !review.isEdited &&
      (review.editCount ?? 0) < 1 &&
      review.editableUntil &&
      review.editableUntil.getTime() > now,
    );

    const daysRemainingToEdit = review.editableUntil
      ? Math.max(
          0,
          Math.ceil(
            (review.editableUntil.getTime() - now) / (1000 * 60 * 60 * 24),
          ),
        )
      : 0;

    return {
      id: review.id,
      productId: review.productId,
      productName: review.eligibility?.productName || 'Produk',
      productImageUrl: review.eligibility?.productImageUrl || null,
      subOrderId: review.eligibility?.subOrderId,
      shopId: review.shopId,
      userId: review.userId,
      rating: review.rating,
      title: review.title,
      content: review.content,
      body: review.content,
      isAnonymous: review.isAnonymous,
      isEdited: review.isEdited,
      editCount: review.editCount ?? 0,
      editableUntil: review.editableUntil
        ? review.editableUntil.toISOString()
        : null,
      lastEditedAt: review.lastEditedAt
        ? review.lastEditedAt.toISOString()
        : null,
      canEdit,
      daysRemainingToEdit,
      media: (review.media || []).map((m: any) => ({
        ...m,
        thumbnail: m.thumbnail || null,
        thumbnailUrl: m.thumbnail || (m as any).thumbnailUrl || null,
        duration: (m as any).duration ?? null,
      })),
      createdAt: review.createdAt.toISOString(),
      updatedAt: review.updatedAt.toISOString(),
    };
  }

  async updateReview(userId: string, reviewId: string, data: any) {
    const review = await this.prisma.review.findUnique({
      where: { id: reviewId },
      include: { media: true, eligibility: true },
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
        'Anda tidak memiliki hak untuk mengubah ulasan ini.',
        ErrorCode.FORBIDDEN,
        { reviewId, userId },
      );
    }

    const now = new Date();
    if (review.editableUntil && review.editableUntil < now) {
      throw new BadRequestAppException(
        'Batas waktu perubahan ulasan telah berakhir (30 hari sejak ulasan dibuat).',
        ErrorCode.BAD_REQUEST,
        { reviewId, editableUntil: review.editableUntil },
      );
    }

    if (review.editCount >= 1) {
      throw new BadRequestAppException(
        'Batas maksimal perubahan ulasan telah tercapai (1 kali).',
        ErrorCode.BAD_REQUEST,
        { reviewId, editCount: review.editCount },
      );
    }

    const oldRating = review.rating;
    const newRating =
      data.rating !== undefined
        ? Math.min(5, Math.max(1, Number(data.rating)))
        : oldRating;
    const ratingChanged = newRating !== oldRating;

    const newContent =
      data.content !== undefined
        ? String(data.content).trim()
        : data.body !== undefined
          ? String(data.body).trim()
          : review.content;

    const newTitle =
      data.title !== undefined
        ? data.title
          ? String(data.title).trim()
          : null
        : review.title;
    const newIsAnonymous =
      data.isAnonymous !== undefined
        ? Boolean(data.isAnonymous)
        : review.isAnonymous;

    const mediaToAdd = data.mediaToAdd || [];
    const mediaToRemove = data.mediaToRemove || [];

    const updated = await this.prisma.$transaction(async (prisma) => {
      // Remove media
      if (mediaToRemove.length > 0) {
        await prisma.reviewMedia.deleteMany({
          where: {
            reviewId,
            url: { in: mediaToRemove },
          },
        });
      }

      // Add new media
      if (mediaToAdd.length > 0) {
        await prisma.reviewMedia.createMany({
          data: mediaToAdd.map((url: string) => ({
            reviewId,
            type: url.match(/\.(mp4|mov|webm)$/i) ? 'VIDEO' : 'IMAGE',
            url,
            fileId: 'N/A', // Assuming handled by media uploader
          })),
        });
      }

      const updatedReview = await prisma.review.update({
        where: { id: reviewId },
        data: {
          rating: newRating,
          title: newTitle,
          content: newContent,
          isAnonymous: newIsAnonymous,
          isEdited: true,
          editCount: { increment: 1 },
          lastEditedAt: now,
        },
        include: { media: true, eligibility: true },
      });

      if (ratingChanged) {
        await this.recalculateProductAggregate(
          prisma,
          review.productId,
        );
      }

      return updatedReview;
    });

    return {
      id: updated.id,
      productId: updated.productId,
      productName: updated.eligibility?.productName || 'Produk',
      productImageUrl: updated.eligibility?.productImageUrl || null,
      subOrderId: updated.eligibility?.subOrderId,
      rating: updated.rating,
      title: updated.title,
      content: updated.content,
      body: updated.content,
      isAnonymous: updated.isAnonymous,
      isEdited: updated.isEdited,
      editCount: updated.editCount ?? 1,
      canEdit: false,
      editableUntil: updated.editableUntil
        ? updated.editableUntil.toISOString()
        : null,
      lastEditedAt: updated.lastEditedAt
        ? updated.lastEditedAt.toISOString()
        : null,
      media: updated.media,
      createdAt: updated.createdAt.toISOString(),
      updatedAt: updated.updatedAt.toISOString(),
    };
  }

  async getProductReviews(
    productId: string,
    filters: {
      rating?: number;
      withMedia?: boolean;
      sortBy?: 'latest' | 'helpful';
    },
    page = 1,
    limit = 10,
  ) {
    const { safePage, safeLimit } = resolveSafeReviewPagination(page, limit);
    const where: any = {
      productId,
      status: 'PUBLISHED',
    };

    if (filters.rating) {
      where.rating = filters.rating;
    }

    if (filters.withMedia) {
      where.media = { some: {} };
    }

    const orderBy: any =
      filters.sortBy === 'helpful'
        ? { helpfulVotes: 'desc' }
        : { createdAt: 'desc' };

    const [reviews, total, aggregate] = await Promise.all([
      this.prisma.review.findMany({
        where,
        orderBy,
        skip: (safePage - 1) * safeLimit,
        take: safeLimit,
        include: {
          media: true,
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
        },
      }),
      this.prisma.review.count({ where }),
      this.prisma.productRatingAggregate.findUnique({
        where: { productId },
      }),
    ]);

    const mapped = await Promise.all(
      reviews.map(async (r) => {
        let userName = undefined;
        let userAvatar = undefined;

        if (!r.isAnonymous) {
          try {
            const user = await this.userContract.getUser(r.userId);
            if (user) {
              userName = user.name;
              userAvatar = user.avatar;
            }
          } catch (err) {
            this.logger.warn(`Failed to fetch user data for ${r.userId}`);
          }
        }

        return {
          ...r,
          media: (r.media || []).map((m: any) => ({
            ...m,
            thumbnail: m.thumbnail || null,
            thumbnailUrl: m.thumbnail || (m as any).thumbnailUrl || null,
            duration: (m as any).duration ?? null,
          })),
          userId: r.isAnonymous ? '***' : r.userId,
          userName,
          userAvatar,
        };
      })
    );

    let activeAggregate: any = aggregate;
    if (!activeAggregate && total > 0) {
      try {
        const starCounts = await this.prisma.review.groupBy({
          where: { productId, status: 'PUBLISHED' },
          by: ['rating'],
          _count: true,
        });

        let calculatedTotal = 0;
        let totalScore = 0;
        const distributionMap = {
          rating1Count: 0,
          rating2Count: 0,
          rating3Count: 0,
          rating4Count: 0,
          rating5Count: 0,
        };

        starCounts.forEach((row: any) => {
          const count = row._count;
          calculatedTotal += count;
          totalScore += row.rating * count;
          (distributionMap as any)[`rating${row.rating}Count`] = count;
        });

        const arithmeticAverage = calculatedTotal > 0 ? totalScore / calculatedTotal : 0;
        const bayesianScore =
          (this.C * this.m + calculatedTotal * arithmeticAverage) /
          (this.C + calculatedTotal);

        activeAggregate = {
          productId,
          totalReviews: calculatedTotal,
          averageRating: arithmeticAverage,
          bayesianScore,
          totalSold: 0,
          updatedAt: new Date(),
          ...distributionMap,
        };

        // Self-heal: persist in background for fast reads
        this.prisma.productRatingAggregate.upsert({
          where: { productId },
          create: {
            productId,
            totalReviews: calculatedTotal,
            averageRating: arithmeticAverage,
            bayesianScore,
            ...distributionMap,
          },
          update: {
            totalReviews: calculatedTotal,
            averageRating: arithmeticAverage,
            bayesianScore,
            ...distributionMap,
          },
        }).catch((err: any) => {
          this.logger.warn(`Failed to auto-upsert aggregate for ${productId}: ${err?.message}`);
        });
      } catch (err: any) {
        this.logger.warn(`Failed to on-the-fly calculate aggregate for ${productId}: ${err?.message}`);
      }
    }

    const totalReviews = activeAggregate?.totalReviews || total;
    const formattedAggregate = activeAggregate
      ? {
          averageRating: activeAggregate.averageRating,
          bayesianRating: activeAggregate.bayesianScore ?? activeAggregate.averageRating,
          totalReviews: activeAggregate.totalReviews,
          distribution: {
            star5: {
              count: activeAggregate.rating5Count ?? 0,
              percentage:
                totalReviews > 0
                  ? Math.round(((activeAggregate.rating5Count ?? 0) / totalReviews) * 100)
                  : 0,
            },
            star4: {
              count: activeAggregate.rating4Count ?? 0,
              percentage:
                totalReviews > 0
                  ? Math.round(((activeAggregate.rating4Count ?? 0) / totalReviews) * 100)
                  : 0,
            },
            star3: {
              count: activeAggregate.rating3Count ?? 0,
              percentage:
                totalReviews > 0
                  ? Math.round(((activeAggregate.rating3Count ?? 0) / totalReviews) * 100)
                  : 0,
            },
            star2: {
              count: activeAggregate.rating2Count ?? 0,
              percentage:
                totalReviews > 0
                  ? Math.round(((activeAggregate.rating2Count ?? 0) / totalReviews) * 100)
                  : 0,
            },
            star1: {
              count: activeAggregate.rating1Count ?? 0,
              percentage:
                totalReviews > 0
                  ? Math.round(((activeAggregate.rating1Count ?? 0) / totalReviews) * 100)
                  : 0,
            },
          },
          ratingDistribution: {
            1: activeAggregate.rating1Count ?? 0,
            2: activeAggregate.rating2Count ?? 0,
            3: activeAggregate.rating3Count ?? 0,
            4: activeAggregate.rating4Count ?? 0,
            5: activeAggregate.rating5Count ?? 0,
          },
        }
      : undefined;

    return {
      aggregate: formattedAggregate,
      reviews: mapped,
      data: mapped,
      meta: {
        total,
        page: safePage,
        limit: safeLimit,
        totalPages: Math.ceil(total / safeLimit),
      },
    };
  }
}
