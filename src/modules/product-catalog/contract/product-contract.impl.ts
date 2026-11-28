import { Injectable } from '@nestjs/common';
import { IProductContract } from './product.contract.js';
import { ProductPrismaService } from '../repository/product-prisma.service.js';
import { toPublicProduct } from '../presenter/product.presenter.js';

@Injectable()
export class ProductContractImpl implements IProductContract {
  constructor(private readonly prisma: ProductPrismaService) {}

  async getProductById(productId: string): Promise<any | null> {
    return this.prisma.product.findUnique({
      where: { id: productId },
      include: {
        images: true,
        category: {
          include: { parent: true },
        },
      },
    });
  }

  async getProductsBatch(productIds: string[]): Promise<Map<string, any>> {
    const products = await this.prisma.product.findMany({
      where: { id: { in: productIds } },
      include: {
        images: true,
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
  ): Promise<boolean> {
    const product = await this.prisma.product.findUnique({
      where: { id: productId },
    });
    return product ? product.stock >= quantity : false;
  }

  async updateProductStock(
    productId: string,
    quantityDelta: number,
    reason: string,
  ): Promise<void> {
    await this.prisma.product.update({
      where: { id: productId },
      data: {
        stock: {
          increment: quantityDelta,
        },
      },
    });
  }

  async countProductsByVendor(vendorId: string): Promise<number> {
    return this.prisma.product.count({
      where: { shopId: vendorId },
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
      const categories = await this.prisma.category.findMany({
        where: {
          OR: [{ id: categoryId }, { parentId: categoryId }],
        },
        select: { id: true },
      });
      const categoryIds = categories.map((c) => c.id);
      if (!categoryIds.includes(categoryId)) {
        categoryIds.push(categoryId);
      }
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
}
