import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Prisma as OrderPrisma } from '@prisma/client-order';
import { Prisma as ProductPrisma } from '@prisma/client-product-catalog';
import {
  BadRequestAppException,
  ConflictAppException,
  NotFoundAppException,
} from '../../../core/exceptions/app.exception.js';
import { ErrorCode } from '../../../core/exceptions/error-codes.js';
import { CartService } from './cart.service.js';

const activeProduct = {
  id: 'product-1',
  name: 'Laptop',
  slug: 'laptop',
  shopId: 'shop-1',
  price: 15000,
  discountPercent: 0,
  stock: 5,
  isActive: true,
  images: [{ url: '/laptop.webp' }],
  variants: [],
};
const activeShop = { id: 'shop-1', name: 'Shop One', status: 'ACTIVE_VERIFIED' };
const timestamp = new Date('2026-01-01T00:00:00.000Z');

function getErrorCode(error: unknown): unknown {
  if (!(error instanceof BadRequestAppException)) return undefined;
  const response = error.getResponse();
  return typeof response === 'object' && response !== null && 'code' in response
    ? response.code
    : undefined;
}

void describe('CartService', () => {
  void it('ignores client price and persists catalog snapshots with an atomic unique-line upsert', async () => {
    let upsertArgs: Record<string, any> | undefined;
    let transactionOptions: Record<string, unknown> | undefined;
    const tx = {
      cart: {
        upsert: async () => ({ id: 'cart-1', userId: 'user-1' }),
      },
      cartItem: {
        findUnique: async () => null,
        count: async () => 0,
        upsert: async (args: Record<string, any>) => {
          upsertArgs = args;
          return {
            id: 'item-1',
            cartId: 'cart-1',
            productId: 'product-1',
            shopId: 'shop-1',
            variantId: null,
            variantName: null,
            quantity: args.create.quantity,
            price: args.create.price,
            ...args.create,
            createdAt: timestamp,
            updatedAt: timestamp,
          };
        },
      },
    };
    const service = new CartService(
      {
        $transaction: async (
          callback: (transaction: typeof tx) => Promise<unknown>,
          options: Record<string, unknown>,
        ) => {
          transactionOptions = options;
          return callback(tx);
        },
      } as any,
      { getProductById: async () => activeProduct } as any,
      { getShopDetails: async () => activeShop } as any,
    );

    const result = await service.addItemToCart('user-1', {
      productId: 'product-1',
      shopId: 'shop-1',
      quantity: 2,
      price: 1,
    });

    assert.equal(result.price, 15000);
    assert.equal(result.addedPrice, 15000);
    assert.equal(result.productName, 'Laptop');
    assert.equal(result.productImage, '/laptop.webp');
    assert.equal(upsertArgs?.create.price, 15000);
    assert.equal(upsertArgs?.create.productNameSnapshot, 'Laptop');
    assert.equal(upsertArgs?.where.cartId_productId_shopId_variantKey.variantKey, '');
    assert.deepEqual(transactionOptions, { isolationLevel: 'Serializable' });
  });

  void it('rejects a suspended shop before creating a cart line', async () => {
    let transactionStarted = false;
    const service = new CartService(
      { $transaction: async () => (transactionStarted = true) } as any,
      { getProductById: async () => activeProduct } as any,
      { getShopDetails: async () => ({ ...activeShop, status: 'SUSPENDED' }) } as any,
    );

    await assert.rejects(
      service.addItemToCart('user-1', {
        productId: 'product-1',
        quantity: 1,
      }),
      (error) => {
        assert.ok(error instanceof BadRequestAppException);
        assert.equal(
          (error.getResponse() as { code: string }).code,
          ErrorCode.CART_SHOP_UNAVAILABLE,
        );
        return true;
      },
    );
    assert.equal(transactionStarted, false);
  });

  void it('requires an explicit variant and checks variant stock', async () => {
    let transactionStarted = false;
    const variantProduct = {
      ...activeProduct,
      variants: [{ id: 'variant-1', name: '16 GB', stock: 1, priceOffset: 500 }],
    };
    const tx = {
      cart: { upsert: async () => ({ id: 'cart-1', userId: 'user-1' }) },
      cartItem: {
        findUnique: async () => null,
        count: async () => 0,
        upsert: async () => assert.fail('must not save insufficient quantity'),
      },
    };
    const service = new CartService(
      {
        $transaction: async (callback: (transaction: typeof tx) => Promise<unknown>) => {
          transactionStarted = true;
          return callback(tx);
        },
      } as any,
      { getProductById: async () => variantProduct } as any,
      { getShopDetails: async () => activeShop } as any,
    );

    await assert.rejects(
      service.addItemToCart('user-1', { productId: 'product-1', quantity: 1 }),
      (error) => {
        assert.equal(getErrorCode(error), ErrorCode.CART_VARIANT_REQUIRED);
        return true;
      },
    );
    assert.equal(transactionStarted, false);

    await assert.rejects(
      service.addItemToCart('user-1', {
        productId: 'product-1',
        quantity: 2,
        variantId: 'variant-1',
      }),
      (error) => {
        assert.equal(getErrorCode(error), ErrorCode.CART_INSUFFICIENT_STOCK);
        return true;
      },
    );
  });

  void it('does not allow a client to select a different canonical shop', async () => {
    const service = new CartService(
      { $transaction: async () => assert.fail('must not start transaction') } as any,
      { getProductById: async () => activeProduct } as any,
      { getShopDetails: async () => activeShop } as any,
    );
    await assert.rejects(
      service.addItemToCart('user-1', {
        productId: 'product-1',
        shopId: 'shop-other',
        quantity: 1,
      }),
      (error) => {
        assert.equal(getErrorCode(error), ErrorCode.BAD_REQUEST);
        return true;
      },
    );
  });

  void it('does not use a client-supplied shop when the catalog has no canonical shop', async () => {
    let shopLookupCalled = false;
    const service = new CartService(
      { $transaction: async () => assert.fail('must not start transaction') } as any,
      { getProductById: async () => ({ ...activeProduct, shopId: null }) } as any,
      {
        getShopDetails: async () => {
          shopLookupCalled = true;
          return activeShop;
        },
      } as any,
    );

    await assert.rejects(
      service.addItemToCart('user-1', {
        productId: 'product-1',
        shopId: 'shop-1',
        quantity: 1,
      }),
      (error) => {
        assert.equal(getErrorCode(error), ErrorCode.BAD_REQUEST);
        return true;
      },
    );
    assert.equal(shopLookupCalled, false);
  });

  void it('returns a fresh evaluated cart with batch-hydrated product and shop data', async () => {
    const service = new CartService(
      {
        cart: {
          upsert: async () => ({
            id: 'cart-1',
            userId: 'user-1',
            createdAt: timestamp,
            updatedAt: timestamp,
            items: [
              {
                id: 'item-1',
                cartId: 'cart-1',
                productId: 'product-1',
                shopId: 'shop-1',
                quantity: 1,
                price: new OrderPrisma.Decimal('14000'),
                createdAt: timestamp,
                updatedAt: timestamp,
              },
            ],
          }),
        },
      } as any,
      {
        getProductsBatch: async () =>
          new Map([
            [
              'product-1',
              { ...activeProduct, price: new ProductPrisma.Decimal('15000') },
            ],
          ]),
      } as any,
      { getShopsDetailsBatch: async () => new Map([['shop-1', activeShop]]) } as any,
    );

    const cart = await service.getCartByUserId('user-1');
    assert.equal(cart.items[0].availabilityStatus, 'AVAILABLE');
    assert.equal(cart.items[0].unitPrice, 15000);
    assert.equal(cart.items[0].addedPrice, 14000);
    assert.equal(cart.items[0].priceDirection, 'INCREASED');
    assert.equal(cart.summary.purchasableItemCount, 1);
    assert.equal(cart.summary.priceChangedCount, 1);
  });

  void it('recovers an out-of-stock item automatically after restock and preserves deleted snapshots', async () => {
    let liveStock = 0;
    const service = new CartService(
      {
        cart: {
          upsert: async () => ({
            id: 'cart-1',
            userId: 'user-1',
            createdAt: timestamp,
            updatedAt: timestamp,
            items: [
              {
                id: 'item-1',
                cartId: 'cart-1',
                productId: 'product-1',
                shopId: 'shop-1',
                quantity: 1,
                price: new OrderPrisma.Decimal('15000'),
                createdAt: timestamp,
                updatedAt: timestamp,
              },
              {
                id: 'item-2',
                cartId: 'cart-1',
                productId: 'deleted-prod',
                shopId: 'shop-1',
                quantity: 1,
                price: new OrderPrisma.Decimal('20000'),
                productNameSnapshot: 'Laptop Lama',
                productImageSnapshot: '/old.webp',
                shopNameSnapshot: 'Shop One',
                categorySlugSnapshot: 'laptop-komputer',
                createdAt: timestamp,
                updatedAt: timestamp,
              },
            ],
          }),
        },
      } as any,
      {
        getProductsBatch: async () =>
          new Map([['product-1', { ...activeProduct, stock: liveStock }]]),
      } as any,
      { getShopsDetailsBatch: async () => new Map([['shop-1', activeShop]]) } as any,
    );

    const beforeRestock = await service.getCartByUserId('user-1');
    assert.equal(beforeRestock.items[0].availabilityStatus, 'OUT_OF_STOCK');
    assert.equal(beforeRestock.items[0].section, 'UNAVAILABLE');
    assert.equal(beforeRestock.items[1].availabilityStatus, 'PRODUCT_DELETED');
    assert.equal(beforeRestock.items[1].productName, 'Laptop Lama');
    assert.equal(beforeRestock.items[1].categorySlug, 'laptop-komputer');
    assert.equal(beforeRestock.summary.activeItemCount, 0);
    assert.equal(beforeRestock.summary.unavailableItemCount, 2);

    liveStock = 3;
    const afterRestock = await service.getCartByUserId('user-1');
    assert.equal(afterRestock.items[0].availabilityStatus, 'AVAILABLE');
    assert.equal(afterRestock.items[0].isPurchasable, true);
    assert.equal(afterRestock.summary.activeItemCount, 1);
  });

  void it('updates item quantity for Option A adjustment, rejects excess quantity, and enforces ownership', async () => {
    const service = new CartService(
      {
        cartItem: {
          findFirst: async ({ where }: { where: { id: string } }) =>
            where.id === 'other-item'
              ? null
              : {
                  id: 'item-1',
                  cartId: 'cart-1',
                  productId: 'product-1',
                  shopId: 'shop-1',
                  variantId: null,
                  quantity: 3,
                  price: new OrderPrisma.Decimal('15000'),
                  createdAt: timestamp,
                  updatedAt: timestamp,
                },
          update: async ({ data }: { data: { quantity: number } }) => ({
            id: 'item-1',
            cartId: 'cart-1',
            productId: 'product-1',
            shopId: 'shop-1',
            variantId: null,
            quantity: data.quantity,
            price: new OrderPrisma.Decimal('15000'),
            createdAt: timestamp,
            updatedAt: timestamp,
          }),
        },
      } as any,
      { getProductById: async () => ({ ...activeProduct, stock: 1 }) } as any,
      { getShopDetails: async () => activeShop } as any,
    );

    await assert.rejects(
      service.updateCartItem('user-1', 'other-item', { quantity: 1 }),
      (error) => error instanceof NotFoundAppException,
    );

    await assert.rejects(
      service.updateCartItem('user-1', 'item-1', { quantity: 2 }),
      (error) => {
        assert.equal(getErrorCode(error), ErrorCode.CART_INSUFFICIENT_STOCK);
        return true;
      },
    );

    const adjusted = await service.updateCartItem('user-1', 'item-1', { quantity: 1 });
    assert.equal(adjusted.quantity, 1);
    assert.equal(adjusted.availabilityStatus, 'AVAILABLE');
    assert.equal(adjusted.isPurchasable, true);
  });

  void it('enforces unique line limit (100), retries P2002/P2034, and bulk-removes only UNAVAILABLE items in 1 hydration pass', async () => {
    let attempts = 0;
    const tx = {
      cart: { upsert: async () => ({ id: 'cart-1', userId: 'user-1' }) },
      cartItem: {
        findUnique: async () => null,
        count: async () => 100,
      },
    };
    const limitService = new CartService(
      {
        $transaction: async (cb: (t: typeof tx) => Promise<unknown>) => cb(tx),
      } as any,
      { getProductById: async () => activeProduct } as any,
      { getShopDetails: async () => activeShop } as any,
    );
    await assert.rejects(
      limitService.addItemToCart('user-1', { productId: 'product-1', quantity: 1 }),
      (error) => {
        assert.ok(error instanceof ConflictAppException);
        assert.equal((error.getResponse() as { code: string }).code, ErrorCode.CART_LIMIT_REACHED);
        return true;
      },
    );

    const retryService = new CartService(
      {
        $transaction: async () => {
          attempts += 1;
          if (attempts === 1) throw { code: 'P2034' };
          return {
            id: 'item-1',
            cartId: 'cart-1',
            productId: 'product-1',
            shopId: 'shop-1',
            quantity: 1,
            price: new OrderPrisma.Decimal('15000'),
            createdAt: timestamp,
            updatedAt: timestamp,
          };
        },
      } as any,
      { getProductById: async () => activeProduct } as any,
      { getShopDetails: async () => activeShop } as any,
    );
    const retried = await retryService.addItemToCart('user-1', {
      productId: 'product-1',
      quantity: 1,
    });
    assert.equal(attempts, 2);
    assert.equal(retried.quantity, 1);

    let batchHydrationCalls = 0;
    const bulkService = new CartService(
      {
        cart: {
          upsert: async () => ({
            id: 'cart-1',
            userId: 'user-1',
            createdAt: timestamp,
            updatedAt: timestamp,
            items: [
              {
                id: 'item-partial',
                cartId: 'cart-1',
                productId: 'product-partial',
                shopId: 'shop-1',
                quantity: 3,
                price: new OrderPrisma.Decimal('15000'),
                createdAt: timestamp,
                updatedAt: timestamp,
              },
              {
                id: 'item-oos',
                cartId: 'cart-1',
                productId: 'product-oos',
                shopId: 'shop-1',
                quantity: 1,
                price: new OrderPrisma.Decimal('15000'),
                createdAt: timestamp,
                updatedAt: timestamp,
              },
            ],
          }),
        },
        cartItem: {
          deleteMany: async () => ({ count: 1 }),
        },
      } as any,
      {
        getProductsBatch: async () => {
          batchHydrationCalls += 1;
          return new Map([
            ['product-partial', { ...activeProduct, id: 'product-partial', stock: 1 }],
            ['product-oos', { ...activeProduct, id: 'product-oos', stock: 0 }],
          ]);
        },
      } as any,
      { getShopsDetailsBatch: async () => new Map([['shop-1', activeShop]]) } as any,
    );

    const bulkResult = await bulkService.removeUnavailableItems('user-1');
    assert.equal(batchHydrationCalls, 1);
    assert.equal(bulkResult.deletedCount, 1);
    assert.deepEqual(bulkResult.deletedItemIds, ['item-oos']);
    assert.deepEqual(
      bulkResult.cart.items.map((item) => item.id),
      ['item-partial'],
    );
    assert.equal(bulkResult.cart.summary.activeItemCount, 1);
    assert.equal(bulkResult.cart.summary.unavailableItemCount, 0);
  });
});
