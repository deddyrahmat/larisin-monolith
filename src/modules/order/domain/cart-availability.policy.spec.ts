import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Prisma as OrderPrisma } from '@prisma/client-order';
import { Prisma as ProductPrisma } from '@prisma/client-product-catalog';
import {
  evaluateCartItemAvailability,
  evaluateCartPriceChange,
  normalizeMoneyInput,
  resolveCanonicalUnitPrice,
  resolveEffectiveStock,
  resolveVariantLabel,
} from './cart-availability.policy.js';

const activeShop = { status: 'ACTIVE_VERIFIED' };
const activeProduct = {
  id: 'product-1',
  name: 'Laptop',
  price: 1000,
  stock: 5,
  isActive: true,
};

void describe('cart availability policy', () => {
  void it('applies product, shop, and variant precedence before stock checks', () => {
    assert.equal(
      evaluateCartItemAvailability({
        quantity: 1,
        product: null,
        shop: null,
      }).availabilityStatus,
      'PRODUCT_DELETED',
    );
    assert.equal(
      evaluateCartItemAvailability({
        quantity: 1,
        product: { ...activeProduct, isActive: false },
        shop: { status: 'SUSPENDED' },
      }).availabilityStatus,
      'PRODUCT_INACTIVE',
    );
    assert.equal(
      evaluateCartItemAvailability({
        quantity: 1,
        product: activeProduct,
        shop: { status: 'SUSPENDED' },
      }).availabilityStatus,
      'SHOP_UNAVAILABLE',
    );
    assert.equal(
      evaluateCartItemAvailability({
        quantity: 1,
        product: { ...activeProduct, variants: [{ id: 'variant-1', stock: 2 }] },
        shop: activeShop,
      }).availabilityStatus,
      'VARIANT_UNAVAILABLE',
    );
  });

  void it('marks soft-deleted products and missing variants unavailable', () => {
    assert.equal(
      evaluateCartItemAvailability({
        quantity: 1,
        product: { ...activeProduct, deletedAt: new Date() },
        shop: activeShop,
      }).availabilityStatus,
      'PRODUCT_DELETED',
    );
    assert.equal(
      evaluateCartItemAvailability({
        quantity: 1,
        variantId: 'missing',
        product: { ...activeProduct, variants: [{ id: 'existing', stock: 3 }] },
        shop: activeShop,
      }).availabilityStatus,
      'VARIANT_UNAVAILABLE',
    );
  });

  void it('uses the limiting product or variant stock and distinguishes partial availability', () => {
    assert.equal(resolveEffectiveStock(5, { stock: 0 }), 0);
    assert.equal(resolveEffectiveStock(2, { stock: 5 }), 2);

    const result = evaluateCartItemAvailability({
      quantity: 3,
      variantId: 'variant-1',
      product: {
        ...activeProduct,
        stock: 4,
        variants: [{ id: 'variant-1', stock: 2 }],
      },
      shop: activeShop,
    });
    assert.equal(result.availabilityStatus, 'INSUFFICIENT_STOCK');
    assert.equal(result.section, 'ACTIVE');
    assert.equal(result.availableStock, 2);
    assert.equal(result.isPurchasable, false);

    const outOfStock = evaluateCartItemAvailability({
      quantity: 1,
      product: { ...activeProduct, stock: 0 },
      shop: activeShop,
    });
    assert.equal(outOfStock.availabilityStatus, 'OUT_OF_STOCK');
    assert.equal(outOfStock.section, 'UNAVAILABLE');
  });

  void it('returns a purchasable status only when requested quantity is available', () => {
    const result = evaluateCartItemAvailability({
      quantity: 5,
      product: activeProduct,
      shop: activeShop,
    });
    assert.equal(result.availabilityStatus, 'AVAILABLE');
    assert.equal(result.isPurchasable, true);
    assert.equal(result.unavailableReason, null);
  });

  void it('resolves variant labels and canonical IDR pricing', () => {
    assert.equal(
      resolveVariantLabel({ id: 'v1', stock: 1, color: 'Hitam', size: '16 GB' }),
      'Hitam, 16 GB',
    );
    assert.equal(
      resolveCanonicalUnitPrice(
        { price: 15000, discountPercent: 10 },
        { priceOffset: 111 },
      ),
      13600,
    );
  });

  void it('tracks price direction but suppresses changes when the product was deleted', () => {
    assert.deepEqual(evaluateCartPriceChange(100, 125, true), {
      unitPrice: 125,
      addedPrice: 100,
      priceDelta: 25,
      priceDirection: 'INCREASED',
      priceChanged: true,
    });
    assert.equal(evaluateCartPriceChange(100, 75, true).priceDirection, 'DECREASED');
    assert.equal(evaluateCartPriceChange(100, 75, false).priceChanged, false);
  });

  void it('accepts Prisma Decimal2 instances from both order and product-catalog clients', () => {
    const orderPrice = new OrderPrisma.Decimal('12500000');
    const productPrice = new ProductPrisma.Decimal('15000000');
    const variantOffset = new ProductPrisma.Decimal('500000');

    assert.equal(normalizeMoneyInput(orderPrice, 'cartItem.price'), '12500000');
    assert.equal(
      resolveCanonicalUnitPrice(
        { price: productPrice, discountPercent: 10 },
        { priceOffset: variantOffset },
      ),
      13950000,
    );
  });
});
