import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  allocateProrataIdr,
  computeDiscountedUnitPrice,
  computePercentageVoucherDiscount,
  computePlatformCommission,
  computeRoundingAdjustment,
  toIdrInt,
} from './idr-money.policy.js';

void describe('Zero-decimal IDR policy', () => {
  void it('uses the locked rounding directions for discounts and commission', () => {
    assert.equal(computeDiscountedUnitPrice(15550, 7).toNumber(), 14461);
    assert.equal(computePlatformCommission(15550, 2.5).toNumber(), 389);
    assert.equal(computePercentageVoucherDiscount(15550, 7).toNumber(), 1088);
    assert.equal(toIdrInt('10.5', 'HALF_UP').toNumber(), 11);
  });

  void it('allocates equal-weight remainders to the last item deterministically', () => {
    const result = allocateProrataIdr({
      items: [
        { key: 'a', weight: 100000 },
        { key: 'b', weight: 100000 },
        { key: 'c', weight: 100000 },
      ],
      totalAmount: 10000,
    });
    assert.deepEqual(
      ['a', 'b', 'c'].map((key) => result.allocations.get(key)?.toNumber()),
      [3333, 3333, 3334],
    );
    assert.equal(result.totalAllocated.toNumber(), 10000);
  });

  void it('respects item caps, handles equal-weight splits, and keeps gateway variance signed', () => {
    const cappedResult = allocateProrataIdr({
      items: [
        { key: 'addon', weight: 50, maxAllocation: 5 },
        { key: 'main', weight: 50, maxAllocation: 100 },
      ],
      totalAmount: 20,
    });
    assert.equal(cappedResult.allocations.get('addon')?.toNumber(), 5);
    assert.equal(cappedResult.allocations.get('main')?.toNumber(), 15);
    assert.equal(computeRoundingAdjustment('14462.00', 14461), 1);

    const biasCheck = allocateProrataIdr({
      items: [
        { key: 'i1', weight: 100000 },
        { key: 'i2', weight: 100000 },
        { key: 'i3', weight: 100000 },
      ],
      totalAmount: 20000,
    });
    assert.deepEqual(
      ['i1', 'i2', 'i3'].map((key) => biasCheck.allocations.get(key)?.toNumber()),
      [6666, 6667, 6667],
    );
  });

  void it('preserves all 5 accounting invariants across 10,000 randomized transactions', () => {
    let seed = 20261208;
    const nextInt = (min: number, max: number) => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return min + (seed % (max - min + 1));
    };

    for (let tx = 0; tx < 10_000; tx++) {
      const shopCount = nextInt(1, 3);
      const commissionRate = (nextInt(5, 50) / 10).toFixed(1);
      const items: Array<{ key: string; shopId: string; subtotal: number; isEligible: boolean }> = [];
      let totalEligibleSubtotal = 0;

      for (let s = 0; s < shopCount; s++) {
        const shopId = `shop-${s}`;
        const itemCount = nextInt(1, 4);
        for (let i = 0; i < itemCount; i++) {
          const unitPrice = computeDiscountedUnitPrice(nextInt(5000, 500000), nextInt(0, 30)).toNumber();
          const qty = nextInt(1, 3);
          const subtotal = unitPrice * qty;
          const isEligible = nextInt(0, 4) > 0;
          if (isEligible) totalEligibleSubtotal += subtotal;
          items.push({ key: `${shopId}:${i}`, shopId, subtotal, isEligible });
        }
      }

      const voucherDiscount =
        totalEligibleSubtotal > 0
          ? Math.min(totalEligibleSubtotal, nextInt(0, Math.min(100000, totalEligibleSubtotal)))
          : 0;
      const alloc = allocateProrataIdr({
        items: items.map((item) => ({
          key: item.key,
          weight: item.isEligible ? item.subtotal : 0,
          maxAllocation: item.isEligible ? item.subtotal : 0,
        })),
        totalAmount: voucherDiscount,
      });

      assert.equal(alloc.totalAllocated.toNumber(), voucherDiscount);
      let sumItems = 0;
      let sumShopsCommission = 0;
      let sumBuyerPaid = 0;
      let sumNetPayout = 0;
      let parentSubtotal = 0;
      let parentShipping = 0;

      for (let s = 0; s < shopCount; s++) {
        const shopId = `shop-${s}`;
        const shopItems = items.filter((item) => item.shopId === shopId);
        const shopSubtotal = shopItems.reduce((acc, item) => acc + item.subtotal, 0);
        const shopDiscount = shopItems.reduce(
          (acc, item) => acc + (alloc.allocations.get(item.key)?.toNumber() ?? 0),
          0,
        );
        const shipping = nextInt(0, 30000);
        const fee = computePlatformCommission(shopSubtotal, commissionRate).toNumber();
        const buyerPaid = shopSubtotal + shipping - shopDiscount;
        const netPayout = shopSubtotal + shipping - fee;

        assert.equal(Number.isInteger(fee), true);
        assert.equal(Number.isInteger(buyerPaid), true);
        assert.equal(Number.isInteger(netPayout), true);

        sumItems += shopDiscount;
        sumShopsCommission += fee;
        sumBuyerPaid += buyerPaid;
        sumNetPayout += netPayout;
        parentSubtotal += shopSubtotal;
        parentShipping += shipping;
      }

      const parentTotalAmount = parentSubtotal + parentShipping - voucherDiscount;
      assert.equal(sumItems, voucherDiscount);
      assert.equal(sumBuyerPaid, parentTotalAmount);
      assert.equal(parentTotalAmount + voucherDiscount, sumNetPayout + sumShopsCommission);
    }
  });
});
