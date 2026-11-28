import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { ProductPrismaService } from '../repository/product-prisma.service.js';

@Injectable()
export class ProductEventListener {
  private readonly logger = new Logger(ProductEventListener.name);

  constructor(private readonly prisma: ProductPrismaService) {}

  @OnEvent('review.rating.updated')
  async handleReviewRatingUpdated(payload: {
    productId: string;
    newAverageRating: number;
    newBayesianScore: number;
    totalReviews: number;
  }) {
    this.logger.log(`Handling review.rating.updated for Product ${payload.productId}`);
    try {
      await this.prisma.product.update({
        where: { id: payload.productId },
        data: {
          rating: payload.newAverageRating,
          ratingScore: payload.newBayesianScore,
          reviewCount: payload.totalReviews,
        },
      });
    } catch (error) {
      this.logger.error(`Failed to update product rating: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  @OnEvent('suborder.completed')
  async handleSuborderCompleted(payload: {
    subOrderId: string;
    items: Array<{ productId: string; variantId?: string; quantity: number }>;
  }) {
    this.logger.log(`Handling suborder.completed for SubOrder ${payload.subOrderId}`);
    try {
      for (const item of payload.items) {
        await this.prisma.product.update({
          where: { id: item.productId },
          data: {
            totalSold: { increment: item.quantity },
          },
        });
      }
    } catch (error) {
      this.logger.error(`Failed to update product totalSold: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  @OnEvent('parent_order.created')
  async handleParentOrderCreated(payload: {
    parentOrderId: string;
    subOrders: Array<{
      subOrderId: string;
      items: Array<{ productId: string; quantity: number }>;
    }>;
  }) {
    this.logger.log(`Handling parent_order.created for ParentOrder ${payload.parentOrderId}`);
    try {
      for (const sub of payload.subOrders) {
        for (const item of sub.items) {
          await this.prisma.product.update({
            where: { id: item.productId },
            data: { stock: { decrement: item.quantity } },
          });
        }
      }
    } catch (error) {
      this.logger.error(`Failed to decrement product stock: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  @OnEvent('suborder.cancelled')
  async handleSuborderCancelled(payload: {
    subOrderId: string;
    items: Array<{ productId: string; quantity: number }>;
  }) {
    this.logger.log(`Handling suborder.cancelled for SubOrder ${payload.subOrderId}`);
    try {
      if (payload.items) {
        for (const item of payload.items) {
          await this.prisma.product.update({
            where: { id: item.productId },
            data: { stock: { increment: item.quantity } },
          });
        }
      }
    } catch (error) {
      this.logger.error(`Failed to restore product stock: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}
