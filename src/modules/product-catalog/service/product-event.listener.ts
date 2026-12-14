import { Injectable, Logger, Optional } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { ProductPrismaService } from '../repository/product-prisma.service.js';
import { ProductCatalogService } from './product-catalog.service.js';
import { StockReservationService } from './stock-reservation.service.js';

@Injectable()
export class ProductEventListener {
  private readonly logger = new Logger(ProductEventListener.name);

  constructor(
    private readonly prisma: ProductPrismaService,
    private readonly productCatalogService: ProductCatalogService,
    @Optional() private readonly stockReservationService?: StockReservationService,
  ) {}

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
      this.productCatalogService.invalidateCatalogCache();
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
      this.productCatalogService.invalidateCatalogCache();
    } catch (error) {
      this.logger.error(`Failed to update product totalSold: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  @OnEvent('parent_order.created')
  async handleParentOrderCreated(payload: {
    parentOrderId: string;
    /** Set `true` when checkout already executed synchronous `reserveStockAtomic()` (P0-5) */
    stockReserved?: boolean;
    subOrders: Array<{
      subOrderId: string;
      items: Array<{ productId: string; variantId?: string; quantity: number }>;
    }>;
  }) {
    this.logger.log(`Handling parent_order.created for ParentOrder ${payload.parentOrderId}`);
    // P0-5 Anti Double-Decrement: when synchronous reservation already succeeded during checkout,
    // skip async decrement and only refresh catalog cache.
    if (payload.stockReserved) {
      this.productCatalogService.invalidateCatalogCache();
      return;
    }

    try {
      for (const sub of payload.subOrders) {
        for (const item of sub.items) {
          if (!Number.isFinite(item.quantity) || item.quantity <= 0) {
            continue;
          }

          // Conditional atomic decrement prevents negative stock for legacy emitters
          const updated = await this.prisma.product.updateMany({
            where: { id: item.productId, stock: { gte: item.quantity } },
            data: { stock: { decrement: item.quantity } },
          });

          if (updated.count === 0) {
            this.logger.warn(
              `Skipped negative-stock decrement for Product ${item.productId} (qty=${item.quantity}, parentOrder=${payload.parentOrderId})`,
            );
          }

          if (item.variantId) {
            const variantUpdated = await this.prisma.productVariant.updateMany({
              where: {
                id: item.variantId,
                productId: item.productId,
                stock: { gte: item.quantity },
              },
              data: { stock: { decrement: item.quantity } },
            });
            if (variantUpdated.count === 0) {
              this.logger.warn(
                `Skipped negative-stock decrement for Variant ${item.variantId} (product=${item.productId}, qty=${item.quantity})`,
              );
            }
          }
        }
      }
      this.productCatalogService.invalidateCatalogCache();
    } catch (error) {
      this.logger.error(`Failed to decrement product stock: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  @OnEvent('suborder.cancelled')
  async handleSuborderCancelled(payload: {
    subOrderId: string;
    parentOrderId?: string;
    isPaid?: boolean;
    stockReleased?: boolean;
    reason?: string;
    items: Array<{ productId: string; variantId?: string; quantity: number }>;
  }) {
    this.logger.log(`Handling suborder.cancelled for SubOrder ${payload.subOrderId}`);
    // Anti double-restock guard: when OrderModule already released stock synchronously
    // via PRODUCT_CONTRACT, skip duplicate restock and only refresh catalog cache.
    if (payload.stockReleased) {
      this.productCatalogService.invalidateCatalogCache();
      return;
    }

    try {
      if (payload.parentOrderId && this.stockReservationService) {
        await this.stockReservationService.releaseSubOrderStock({
          orderId: payload.parentOrderId,
          subOrderId: payload.subOrderId,
          isPaid: Boolean(payload.isPaid),
          reason: payload.reason || 'suborder_cancelled_event',
          fallbackItems: payload.items,
        });
        return;
      }

      if (payload.items && this.stockReservationService) {
        await this.stockReservationService.releaseStockAtomic(
          payload.items,
          payload.reason || 'suborder_cancelled_legacy_event',
        );
        return;
      }

      if (payload.items) {
        for (const item of payload.items) {
          if (!Number.isFinite(item.quantity) || item.quantity <= 0) {
            continue;
          }

          await this.prisma.product.updateMany({
            where: { id: item.productId },
            data: { stock: { increment: item.quantity } },
          });

          if (item.variantId) {
            await this.prisma.productVariant.updateMany({
              where: { id: item.variantId, productId: item.productId },
              data: { stock: { increment: item.quantity } },
            });
          }
        }
      }
      this.productCatalogService.invalidateCatalogCache();
    } catch (error) {
      this.logger.error(`Failed to restore product stock: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /**
   * P2-7: Synchronizes denormalized `Product.shopName` when a vendor renames their shop.
   */
  @OnEvent('vendor.shop.updated')
  async handleVendorShopUpdated(payload: {
    shopId?: string;
    shopName?: string;
  }) {
    const shopId = payload?.shopId?.trim();
    const shopName = payload?.shopName?.trim();
    if (!shopId || !shopName) {
      return;
    }

    this.logger.log(`Handling vendor.shop.updated for Shop ${shopId} -> "${shopName}"`);
    try {
      await this.prisma.product.updateMany({
        where: { shopId },
        data: { shopName },
      });
      this.productCatalogService.invalidateCatalogCache();
    } catch (error) {
      this.logger.error(
        `Failed to sync denormalized shopName for Shop ${shopId}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  @OnEvent('category.created')
  handleCategoryCreated(payload: { categoryId?: string }) {
    this.invalidateAfterCategoryChange('category.created', payload?.categoryId);
  }

  @OnEvent('category.updated')
  handleCategoryUpdated(payload: { categoryId?: string }) {
    this.invalidateAfterCategoryChange('category.updated', payload?.categoryId);
  }

  @OnEvent('category.deleted')
  handleCategoryDeleted(payload: { categoryId?: string }) {
    this.invalidateAfterCategoryChange('category.deleted', payload?.categoryId);
  }

  private invalidateAfterCategoryChange(eventName: string, categoryId?: string) {
    this.logger.log(`Invalidating catalog cache after ${eventName} (${categoryId ?? 'unknown'})`);
    this.productCatalogService.invalidateCatalogCache();
  }
}
