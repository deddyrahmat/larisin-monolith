import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { ReviewPrismaService } from '../repository/review-prisma.service.js';

@Injectable()
export class ReviewListener {
  private readonly logger = new Logger(ReviewListener.name);

  constructor(private readonly prisma: ReviewPrismaService) {}

  @OnEvent('suborder.completed')
  async handleSubOrderCompleted(payload: any) {
    this.logger.log(`Membuka hak ulasan untuk subOrder: ${payload.subOrderId}`);
    
    const expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + 30); // Hak ulas berlaku 30 hari

    if (!payload.items || !Array.isArray(payload.items)) {
        this.logger.warn(`No items found in suborder.completed payload for subOrder: ${payload.subOrderId}`);
        return;
    }

    for (const item of payload.items) {
      if (!item?.productId || !payload?.userId || !payload?.subOrderId) continue;
      try {
        await this.prisma.reviewEligibility.upsert({
          where: {
            userId_subOrderId_productId: {
              userId: payload.userId,
              subOrderId: payload.subOrderId,
              productId: item.productId,
            },
          },
          create: {
            userId: payload.userId,
            subOrderId: payload.subOrderId,
            shopId: payload.shopId,
            productId: item.productId,
            productName: item.productName || '',
            productImageUrl: item.productImageUrl || item.productImage || null,
            expiresAt,
          },
          update: {
            ...(item.productName ? { productName: item.productName } : {}),
            ...(item.productImageUrl || item.productImage
              ? { productImageUrl: item.productImageUrl || item.productImage }
              : {}),
          },
        });
      } catch (err) {
        this.logger.warn(
          `Failed to upsert review eligibility for subOrderId ${payload.subOrderId}, productId ${item.productId}`,
          err,
        );
      }
    }
  }
}
