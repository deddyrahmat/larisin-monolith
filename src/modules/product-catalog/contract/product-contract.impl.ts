import { Injectable, Logger, Optional } from '@nestjs/common';
import type {
  CategorySummaryWithDescendants,
  IProductContract,
  StockReservationFailure,
  StockReservationItem,
  StockReservationResult,
} from './product.contract.js';
import { ProductPrismaService } from '../repository/product-prisma.service.js';
import { toPublicProduct } from '../presenter/product.presenter.js';
import { ProductCatalogService } from '../service/product-catalog.service.js';

class StockReservationRollbackError extends Error {
  constructor(public readonly failure: StockReservationFailure) {
    super(`Stock reservation rollback for product=${failure.productId}`);
  }
}

/**
 * Aggregates duplicate product/variant rows and sorts deterministically by
 * `(productId, variantId)` to prevent PostgreSQL deadlocks under concurrent checkouts.
 */
function normalizeAndSortStockItems(
  items: readonly StockReservationItem[],
): StockReservationItem[] {
  const aggregated = new Map<string, StockReservationItem>();

  for (const item of items) {
    if (!item?.productId || !Number.isFinite(item.quantity) || item.quantity <= 0) {
      continue;
    }
    const qty = Math.floor(item.quantity);
    const variantKey = item.variantId?.trim() || '';
    const compositeKey = `${item.productId}::${variantKey}`;
    const existing = aggregated.get(compositeKey);
    if (existing) {
      existing.quantity += qty;
    } else {
      aggregated.set(compositeKey, {
        productId: item.productId,
        ...(variantKey ? { variantId: variantKey } : {}),
        quantity: qty,
      });
    }
  }

  return Array.from(aggregated.values()).sort((a, b) => {
    const byProd = a.productId.localeCompare(b.productId);
    if (byProd !== 0) return byProd;
    return (a.variantId || '').localeCompare(b.variantId || '');
  });
}

@Injectable()
export class ProductContractImpl implements IProductContract {
  private readonly logger = new Logger(ProductContractImpl.name);

  constructor(
    private readonly prisma: ProductPrismaService,
    @Optional() private readonly productCatalogService?: ProductCatalogService,
  ) {}

  async getProductById(productId: string): Promise<any> {
    return this.prisma.product.findUnique({
      where: { id: productId },
      include: {
        images: { orderBy: { createdAt: 'asc' } },
        variants: true,
        category: {
          include: { parent: true },
        },
      },
    });
  }

  async getProductsBatch(productIds: string[]): Promise<Map<string, any>> {
    const uniqueProductIds = Array.from(new Set(productIds ?? []));
    if (uniqueProductIds.length === 0) return new Map();
    const products = await this.prisma.product.findMany({
      where: { id: { in: uniqueProductIds } },
      include: {
        images: { orderBy: { createdAt: 'asc' } },
        variants: true,
        category: {
          include: { parent: true },
        },
      },
    });
    return new Map(products.map((product) => [product.id, product]));
  }

  async getPublicProductsBatch(productIds: string[]): Promise<Map<string, any>> {
    if (productIds.length === 0) return new Map();
    const products = await this.prisma.product.findMany({
      where: { id: { in: productIds } },
      include: { images: true, category: true, variants: true },
    });
    return new Map(products.map((product) => [product.id, toPublicProduct(product)]));
  }

  async checkStockAvailability(
    productId: string,
    quantity: number,
    variantId?: string,
  ): Promise<boolean> {
    if (!Number.isFinite(quantity) || quantity <= 0) {
      return false;
    }
    const product = await this.prisma.product.findUnique({
      where: { id: productId },
      select: {
        stock: true,
        isActive: true,
        deletedAt: true,
        ...(variantId
          ? {
              variants: {
                where: { id: variantId },
                select: { id: true, stock: true },
              },
            }
          : {}),
      },
    });

    if (!product || !product.isActive || product.deletedAt || product.stock < quantity) {
      return false;
    }

    if (variantId) {
      const matchedVariant = Array.isArray((product as any).variants)
        ? (product as any).variants[0]
        : undefined;
      return Boolean(matchedVariant && matchedVariant.stock >= quantity);
    }

    return true;
  }

  async reserveStockAtomic(
    items: StockReservationItem[],
    reason = 'checkout',
  ): Promise<StockReservationResult> {
    const normalized = normalizeAndSortStockItems(items);
    if (normalized.length === 0) {
      return { reserved: true };
    }

    try {
      await this.prisma.$transaction(async (tx) => {
        for (const item of normalized) {
          if (item.variantId) {
            const variantUpdated = await tx.productVariant.updateMany({
              where: {
                id: item.variantId,
                productId: item.productId,
                stock: { gte: item.quantity },
                product: { isActive: true, deletedAt: null },
              },
              data: { stock: { decrement: item.quantity } },
            });

            if (variantUpdated.count === 0) {
              throw new StockReservationRollbackError({
                productId: item.productId,
                variantId: item.variantId,
                requestedQuantity: item.quantity,
                reason: 'VARIANT_INSUFFICIENT_STOCK',
              });
            }
          }

          const productUpdated = await tx.product.updateMany({
            where: {
              id: item.productId,
              isActive: true,
              deletedAt: null,
              stock: { gte: item.quantity },
            },
            data: { stock: { decrement: item.quantity } },
          });

          if (productUpdated.count === 0) {
            const existsActive = await tx.product.findFirst({
              where: { id: item.productId, isActive: true, deletedAt: null },
              select: { id: true },
            });
            throw new StockReservationRollbackError({
              productId: item.productId,
              variantId: item.variantId,
              requestedQuantity: item.quantity,
              reason: existsActive ? 'INSUFFICIENT_STOCK' : 'PRODUCT_UNAVAILABLE',
            });
          }
        }
      });

      this.productCatalogService?.invalidateCatalogCache();
      this.logger.log(
        `[STOCK_RESERVED] reason=${reason} items=${normalized.length}`,
      );
      return { reserved: true };
    } catch (error) {
      if (error instanceof StockReservationRollbackError) {
        this.logger.warn(
          `[STOCK_RESERVATION_REJECTED] reason=${reason} product=${error.failure.productId} variant=${error.failure.variantId || '-'} code=${error.failure.reason}`,
        );
        return {
          reserved: false,
          failedItem: error.failure,
        };
      }
      throw error;
    }
  }

  async releaseStockAtomic(
    items: StockReservationItem[],
    reason = 'release',
  ): Promise<void> {
    const normalized = normalizeAndSortStockItems(items);
    if (normalized.length === 0) {
      return;
    }

    await this.prisma.$transaction(async (tx) => {
      for (const item of normalized) {
        await tx.product.updateMany({
          where: { id: item.productId },
          data: { stock: { increment: item.quantity } },
        });

        if (item.variantId) {
          await tx.productVariant.updateMany({
            where: { id: item.variantId, productId: item.productId },
            data: { stock: { increment: item.quantity } },
          });
        }
      }
    });

    this.productCatalogService?.invalidateCatalogCache();
    this.logger.log(`[STOCK_RELEASED] reason=${reason} items=${normalized.length}`);
  }

  async updateProductStock(
    productId: string,
    quantityDelta: number,
    _reason: string,
  ): Promise<void> {
    if (quantityDelta < 0) {
      const absQty = Math.abs(quantityDelta);
      await this.prisma.product.updateMany({
        where: { id: productId, stock: { gte: absQty } },
        data: { stock: { decrement: absQty } },
      });
    } else if (quantityDelta > 0) {
      await this.prisma.product.update({
        where: { id: productId },
        data: {
          stock: {
            increment: quantityDelta,
          },
        },
      });
    }
    this.productCatalogService?.invalidateCatalogCache();
  }

  async countProductsByVendor(vendorId: string): Promise<number> {
    return this.prisma.product.count({
      where: { shopId: vendorId, deletedAt: null },
    });
  }

  async getProductIdsByVendorAndCategory(
    shopId: string,
    categoryId?: string,
  ): Promise<string[]> {
    const where: any = {
      shopId,
      deletedAt: null,
    };

    if (categoryId) {
      const level2 = await this.prisma.category.findMany({
        where: { parentId: categoryId },
        select: { id: true },
      });
      const level2Ids = level2.map((c) => c.id);
      const level3 =
        level2Ids.length > 0
          ? await this.prisma.category.findMany({
              where: { parentId: { in: level2Ids } },
              select: { id: true },
            })
          : [];
      const categoryIds = Array.from(
        new Set([categoryId, ...level2Ids, ...level3.map((c) => c.id)]),
      );
      where.categoryId = { in: categoryIds };
    }

    const products = await this.prisma.product.findMany({
      where,
      select: { id: true },
    });

    return products.map((p) => p.id);
  }

  async getVendorCategories(
    shopId: string,
  ): Promise<Array<{ id: string; name: string; slug: string; productCount: number }>> {
    const products = await this.prisma.product.findMany({
      where: {
        shopId,
        deletedAt: null,
      },
      select: {
        categoryId: true,
        category: {
          select: { id: true, name: true, slug: true },
        },
      },
    });

    const categoryMap = new Map<
      string,
      { id: string; name: string; slug: string; productCount: number }
    >();

    for (const p of products) {
      if (p.category) {
        const existing = categoryMap.get(p.category.id);
        if (existing) {
          existing.productCount += 1;
        } else {
          categoryMap.set(p.category.id, {
            id: p.category.id,
            name: p.category.name,
            slug: p.category.slug,
            productCount: 1,
          });
        }
      }
    }

    return Array.from(categoryMap.values()).sort(
      (a, b) => b.productCount - a.productCount,
    );
  }

  async getCategoriesByIds(
    categoryIds: string[],
  ): Promise<Map<string, CategorySummaryWithDescendants>> {
    const uniqueIds = Array.from(
      new Set(
        (categoryIds || [])
          .map((id) => (typeof id === 'string' ? id.trim() : ''))
          .filter(Boolean),
      ),
    );
    const result = new Map<string, CategorySummaryWithDescendants>();
    if (uniqueIds.length === 0) {
      return result;
    }

    // Single query expanding full 3-level hierarchy (L1 -> L2 -> L3) without N+1
    const categories = await this.prisma.category.findMany({
      where: { id: { in: uniqueIds } },
      select: {
        id: true,
        name: true,
        slug: true,
        parentId: true,
        children: {
          select: {
            id: true,
            children: {
              select: { id: true },
            },
          },
        },
      },
    });

    for (const cat of categories) {
      const descendants = new Set<string>();
      for (const child of cat.children || []) {
        descendants.add(child.id);
        for (const grandChild of child.children || []) {
          descendants.add(grandChild.id);
        }
      }

      result.set(cat.id, {
        id: cat.id,
        name: cat.name,
        slug: cat.slug,
        parentId: cat.parentId,
        descendantIds: Array.from(descendants),
      });
    }

    return result;
  }
}
