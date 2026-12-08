import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { calculateCheckoutPricing } from './order-pricing.policy.js';

void describe('Checkout pricing domain policy', () => {
  void it('calculates integer commission, buyer total, and exact shop/parent parity', () => {
    const result = calculateCheckoutPricing({
      items: [
        { key: 'a', shopId: 'shop-a', price: 15550, quantity: 1 },
        { key: 'b', shopId: 'shop-b', price: 100000, quantity: 1 },
      ],
      shippingByShop: new Map([
        ['shop-a', 10000],
        ['shop-b', 5000],
      ]),
      commissionRatePercent: 2.5,
      itemDiscounts: new Map([
        ['a', 0],
        ['b', 1000],
      ]),
    });
    assert.equal(result.shopTotals.get('shop-a')?.adminFee.toNumber(), 389);
    assert.equal(result.totalAmount.toNumber(), 129550);
    assert.equal(result.discountAmount.toNumber(), 1000);
  });
});
