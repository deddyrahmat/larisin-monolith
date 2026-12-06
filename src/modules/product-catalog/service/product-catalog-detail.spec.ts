import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ProductCatalogService } from './product-catalog.service.js';

function createSampleProduct() {
  return {
    id: 'prod-1',
    name: 'Keyboard Mechanical',
    slug: 'keyboard-mechanical',
    description: 'Tactile',
    price: 500_000,
    stock: 10,
    discountPercent: 0,
    totalSold: 5,
    rating: 4.9,
    ratingScore: 4.9,
    reviewCount: 2,
    categoryId: 'cat-1',
    shopId: 'shop-1',
    shopName: 'Toko Tech',
    isActive: true,
    deletedAt: null,
    images: [],
    variants: [],
    category: { id: 'cat-1', name: 'Keyboard', slug: 'keyboard' },
  };
}

void describe('ProductCatalogService detail ordering', () => {
  void it('orders images and variants by createdAt asc in both findBySlug and findOne', async () => {
    const findUniqueCalls: any[] = [];
    const prismaMock = {
      product: {
        findUnique: async (args: any) => {
          findUniqueCalls.push(args);
          return createSampleProduct();
        },
      },
    };

    const service = new ProductCatalogService(
      prismaMock as any,
      { emit: () => true } as any,
      { getShopById: async () => null } as any,
      { emit: () => undefined, computeDiff: () => ({}) } as any,
    );

    await service.findBySlug('keyboard-mechanical');
    await service.findOne('prod-1');

    assert.equal(findUniqueCalls.length, 2);
    for (const call of findUniqueCalls) {
      assert.deepEqual(call.include.images.orderBy, { createdAt: 'asc' });
      assert.deepEqual(call.include.variants.orderBy, { createdAt: 'asc' });
    }
  });
});
