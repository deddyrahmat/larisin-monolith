import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Decimal } from 'decimal.js';
import {
  allocateVoucherDiscountProrata,
  resolveSubOrderAllocatedDiscount,
} from './voucher-allocation.policy.js';

void describe('Voucher Prorata Allocation Pure Domain Policy (Zero-Drift Ledger)', () => {
  void it('splits indivisible discount using Largest Remainder Method with Rp 0 rounding drift', () => {
    // 25.000 split across 3 equal items (100.000 each) -> 8.334 + 8.333 + 8.333 = 25.000
    const res = allocateVoucherDiscountProrata({
      items: [
        { key: 'shopA:0', shopId: 'shopA', subtotal: new Decimal(100000), isEligible: true },
        { key: 'shopA:1', shopId: 'shopA', subtotal: new Decimal(100000), isEligible: true },
        { key: 'shopB:2', shopId: 'shopB', subtotal: new Decimal(100000), isEligible: true },
      ],
      totalDiscount: new Decimal(25000),
    });

    assert.equal(res.totalAllocated.toNumber(), 25000);
    assert.equal(res.itemDiscounts.get('shopA:0')?.toNumber(), 8334);
    assert.equal(res.itemDiscounts.get('shopA:1')?.toNumber(), 8333);
    assert.equal(res.itemDiscounts.get('shopB:2')?.toNumber(), 8333);
    assert.equal(res.shopDiscounts.get('shopA')?.toNumber(), 16667);
    assert.equal(res.shopDiscounts.get('shopB')?.toNumber(), 8333);
    assert.equal(
      (res.shopDiscounts.get('shopA')?.toNumber() ?? 0) +
        (res.shopDiscounts.get('shopB')?.toNumber() ?? 0),
      25000,
    );
  });

  void it('allocates strictly Rp 0 to non-eligible items and non-eligible shops (prevents category subsidy leak)', () => {
    // Shop A: Electronics (40k + 80k = 120k eligible)
    // Shop B: Fashion (100k non-eligible)
    // Voucher: Rp 25.000 for Electronics
    const res = allocateVoucherDiscountProrata({
      items: [
        { key: 'shopA:0', shopId: 'shopA', subtotal: 40000, isEligible: true },
        { key: 'shopA:1', shopId: 'shopA', subtotal: 80000, isEligible: true },
        { key: 'shopB:2', shopId: 'shopB', subtotal: 100000, isEligible: false },
      ],
      totalDiscount: 25000,
    });

    assert.equal(res.totalAllocated.toNumber(), 25000);
    // 40/120 * 25000 = 8333.333 -> 8333; 80/120 * 25000 = 16666.666 -> 16667
    assert.equal(res.itemDiscounts.get('shopA:0')?.toNumber(), 8333);
    assert.equal(res.itemDiscounts.get('shopA:1')?.toNumber(), 16667);
    assert.equal(res.itemDiscounts.get('shopB:2')?.toNumber(), 0);
    assert.equal(res.shopDiscounts.get('shopA')?.toNumber(), 25000);
    assert.equal(res.shopDiscounts.get('shopB')?.toNumber(), 0);
  });

  void it('resolveSubOrderAllocatedDiscount distinguishes explicit persisted 0 from legacy null', () => {
    // New order: non-eligible shop explicitly persisted as 0 MUST return 0 (NOT fallback!)
    const nonEligibleNewOrder = resolveSubOrderAllocatedDiscount({
      subOrderDiscountAmount: new Decimal(0),
      subOrderSubtotal: new Decimal(100000),
      parentDiscountAmount: new Decimal(25000),
      parentSubtotal: new Decimal(200000),
    });
    assert.equal(nonEligibleNewOrder, 0);

    // New order: eligible shop explicitly persisted as 25000
    const eligibleNewOrder = resolveSubOrderAllocatedDiscount({
      subOrderDiscountAmount: new Decimal(25000),
      subOrderSubtotal: new Decimal(100000),
      parentDiscountAmount: new Decimal(25000),
      parentSubtotal: new Decimal(200000),
    });
    assert.equal(eligibleNewOrder, 25000);

    // Legacy pre-migration order: subOrderDiscountAmount is null -> proportional fallback
    const legacyOrder = resolveSubOrderAllocatedDiscount({
      subOrderDiscountAmount: null,
      subOrderSubtotal: new Decimal(400000),
      parentDiscountAmount: new Decimal(100000),
      parentSubtotal: new Decimal(1000000),
    });
    assert.equal(legacyOrder, 40000);
  });
});
