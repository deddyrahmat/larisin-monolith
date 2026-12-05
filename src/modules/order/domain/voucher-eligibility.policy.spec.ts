import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateVoucherEligibility,
  type VoucherEligibilitySubject,
} from './voucher-eligibility.policy.js';

const NOW = new Date('2026-12-05T10:00:00.000Z');
const DAY = 24 * 3_600_000;

function makeSubject(
  overrides: Partial<VoucherEligibilitySubject> = {},
): VoucherEligibilitySubject {
  return {
    id: 'vch_01',
    code: 'FLASH15PCT',
    discountType: 'PERCENTAGE',
    discountAmount: 0,
    discountPercent: 15,
    maxDiscountAmount: 75000,
    minPurchase: 300000,
    scopeType: 'ALL_PRODUCTS',
    targetCategoryIds: [],
    isActive: true,
    startsAt: new Date(NOW.getTime() - DAY),
    expiresAt: new Date(NOW.getTime() + 10 * DAY),
    endedAt: null,
    ...overrides,
  };
}

void describe('Voucher Eligibility Pure Domain Policy', () => {
  void it('computes PERCENTAGE discount with floor rounding and maxDiscountAmount cap', () => {
    const voucher = makeSubject({
      discountPercent: 15,
      maxDiscountAmount: 75000,
      minPurchase: 250000,
    });

    // 15% of 400.000 = 60.000 (below 75.000 cap)
    const underCap = evaluateVoucherEligibility({
      voucher,
      items: [{ productId: 'p1', quantity: 2, unitPrice: 200000, categoryId: 'cat_sub_audio' }],
      resolvedAllowedCategoryIds: new Set(),
      targetCategoryNames: [],
      now: NOW,
    });
    assert.equal(underCap.eligible, true);
    assert.equal(underCap.discountAmount.toNumber(), 60000);
    assert.equal(underCap.shortfallAmount.toNumber(), 0);

    // 15% of 2.000.000 = 300.000 -> capped at 75.000
    const capped = evaluateVoucherEligibility({
      voucher,
      items: [{ productId: 'p1', quantity: 1, unitPrice: 2000000, categoryId: 'cat_sub_laptops' }],
      resolvedAllowedCategoryIds: new Set(),
      targetCategoryNames: [],
      now: NOW,
    });
    assert.equal(capped.eligible, true);
    assert.equal(capped.discountAmount.toNumber(), 75000);
  });

  void it('computes exact shortfallAmount instead of full minPurchase (RC-15 regression)', () => {
    const voucher = makeSubject({ minPurchase: 300000 });
    const res = evaluateVoucherEligibility({
      voucher,
      items: [{ productId: 'p1', quantity: 1, unitPrice: 220000, categoryId: 'cat_sub_audio' }],
      resolvedAllowedCategoryIds: new Set(),
      targetCategoryNames: [],
      now: NOW,
    });

    assert.equal(res.eligible, false);
    assert.equal(res.errorCode, 'VOUCHER_NOT_ELIGIBLE');
    assert.equal(res.qualifyingSubtotal.toNumber(), 220000);
    assert.equal(res.shortfallAmount.toNumber(), 80000);
  });

  void it('enforces strict relational CATEGORY scope and fixes RC-05 sibling leak (Audio vs Laptop under Electronics)', () => {
    const audioVoucher = makeSubject({
      code: 'AUDIO20PCT',
      discountPercent: 20,
      maxDiscountAmount: 100000,
      minPurchase: 300000,
      scopeType: 'CATEGORY',
      targetCategoryIds: ['cat_sub_audio'],
    });

    // Laptop under cat_electronics must NOT match voucher scoped to cat_sub_audio
    const laptopAttempt = evaluateVoucherEligibility({
      voucher: audioVoucher,
      items: [
        {
          productId: 'p_laptop',
          quantity: 1,
          unitPrice: 25000000,
          categoryId: 'cat_sub_laptops',
          parentCategoryId: 'cat_electronics',
        },
      ],
      resolvedAllowedCategoryIds: new Set(['cat_sub_audio', 'cat_leaf_tws']),
      targetCategoryNames: ['Audio & Earphone'],
      now: NOW,
    });
    assert.equal(laptopAttempt.eligible, false);
    assert.equal(laptopAttempt.errorCode, 'VOUCHER_NOT_ELIGIBLE');
    assert.match(laptopAttempt.message, /Audio & Earphone/);

    // Level 3 leaf product under cat_sub_audio MUST match
    const twsAttempt = evaluateVoucherEligibility({
      voucher: audioVoucher,
      items: [
        {
          productId: 'p_tws',
          quantity: 1,
          unitPrice: 400000,
          categoryId: 'cat_leaf_tws',
          parentCategoryId: 'cat_sub_audio',
        },
      ],
      resolvedAllowedCategoryIds: new Set(['cat_sub_audio', 'cat_leaf_tws']),
      targetCategoryNames: ['Audio & Earphone'],
      now: NOW,
    });
    assert.equal(twsAttempt.eligible, true);
    assert.equal(twsAttempt.discountAmount.toNumber(), 80000);
  });

  void it('caps FIXED_AMOUNT discount at qualifyingSubtotal when item price is lower', () => {
    const fixedVoucher = makeSubject({
      code: 'FREE20K',
      discountType: 'FIXED_AMOUNT',
      discountAmount: 20000,
      discountPercent: null,
      maxDiscountAmount: null,
      minPurchase: 0,
    });
    const res = evaluateVoucherEligibility({
      voucher: fixedVoucher,
      items: [{ productId: 'p1', quantity: 1, unitPrice: 12000 }],
      resolvedAllowedCategoryIds: new Set(),
      targetCategoryNames: [],
      now: NOW,
    });
    assert.equal(res.eligible, true);
    assert.equal(res.discountAmount.toNumber(), 12000);
  });
});
