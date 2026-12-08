import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateVoucherEligibility,
  type VoucherEligibilitySubject,
} from './voucher-eligibility.policy.js';

const NOW = new Date('2026-12-08T10:00:00.000Z');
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
    minPurchaseBasis: 'ELIGIBLE_ITEMS',
    scopeType: 'ALL_PRODUCTS',
    targetCategoryIds: [],
    quota: 100,
    usedCount: 0,
    isActive: true,
    startsAt: new Date(NOW.getTime() - DAY),
    expiresAt: new Date(NOW.getTime() + 10 * DAY),
    endedAt: null,
    ...overrides,
  };
}

void describe('Voucher Eligibility Pure Domain Policy (2026)', () => {
  void it('rejects voucher with VOUCHER_QUOTA_EXHAUSTED when usedCount >= quota (First-Pay First-Served)', () => {
    const voucher = makeSubject({ quota: 10, usedCount: 10 });
    const res = evaluateVoucherEligibility({
      voucher,
      items: [{ productId: 'p1', quantity: 1, unitPrice: 500000 }],
      resolvedAllowedCategoryIds: new Set(),
      targetCategoryNames: [],
      now: NOW,
    });
    assert.equal(res.eligible, false);
    assert.equal(res.errorCode, 'VOUCHER_QUOTA_EXHAUSTED');
    assert.equal(res.discountAmount.toNumber(), 0);
  });

  void it('computes PERCENTAGE discount with floor rounding and maxDiscountAmount cap', () => {
    const voucher = makeSubject({
      discountPercent: 15,
      maxDiscountAmount: 75000,
      minPurchase: 250000,
    });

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

  void it('supports minPurchaseBasis = ELIGIBLE_ITEMS vs CART_TOTAL while capping discount to qualifyingSubtotal', () => {
    const allowedCats = new Set(['cat_electronics', 'cat_sub_audio']);
    const mixedItems = [
      { productId: 'p_usb', quantity: 1, unitPrice: 15000, categoryId: 'cat_sub_audio' },
      { productId: 'p_shirt', quantity: 1, unitPrice: 90000, categoryId: 'cat_fashion' },
    ];

    // Case 1: ELIGIBLE_ITEMS (default) -> qualifying 15k < 100k -> INELIGIBLE (shortfall 85k)
    const eligibleBasisRes = evaluateVoucherEligibility({
      voucher: makeSubject({
        code: 'TECHNO',
        discountType: 'FIXED_AMOUNT',
        discountAmount: 25000,
        discountPercent: null,
        maxDiscountAmount: null,
        minPurchase: 100000,
        minPurchaseBasis: 'ELIGIBLE_ITEMS',
        scopeType: 'CATEGORY',
        targetCategoryIds: ['cat_electronics'],
      }),
      items: mixedItems,
      resolvedAllowedCategoryIds: allowedCats,
      targetCategoryNames: ['Elektronik & Gadget'],
      now: NOW,
    });
    assert.equal(eligibleBasisRes.eligible, false);
    assert.equal(eligibleBasisRes.shortfallAmount.toNumber(), 85000);

    // Case 2: CART_TOTAL -> cartSubtotal 105k >= 100k & has 1 eligible item -> ELIGIBLE,
    // BUT discount is STRICTLY CAPPED to qualifyingSubtotal (15k, NOT 25k!)
    const cartBasisRes = evaluateVoucherEligibility({
      voucher: makeSubject({
        code: 'TECHNO',
        discountType: 'FIXED_AMOUNT',
        discountAmount: 25000,
        discountPercent: null,
        maxDiscountAmount: null,
        minPurchase: 100000,
        minPurchaseBasis: 'CART_TOTAL',
        scopeType: 'CATEGORY',
        targetCategoryIds: ['cat_electronics'],
      }),
      items: mixedItems,
      resolvedAllowedCategoryIds: allowedCats,
      targetCategoryNames: ['Elektronik & Gadget'],
      now: NOW,
    });
    assert.equal(cartBasisRes.eligible, true);
    assert.equal(cartBasisRes.cartSubtotal.toNumber(), 105000);
    assert.equal(cartBasisRes.qualifyingSubtotal.toNumber(), 15000);
    assert.equal(cartBasisRes.discountAmount.toNumber(), 15000);
    assert.deepEqual(cartBasisRes.matchedItemIndices, [0]);

    // Case 3: CART_TOTAL with ZERO target-category items MUST still be REJECTED
    const noMatchRes = evaluateVoucherEligibility({
      voucher: makeSubject({
        code: 'TECHNO',
        discountType: 'FIXED_AMOUNT',
        discountAmount: 25000,
        discountPercent: null,
        maxDiscountAmount: null,
        minPurchase: 100000,
        minPurchaseBasis: 'CART_TOTAL',
        scopeType: 'CATEGORY',
        targetCategoryIds: ['cat_electronics'],
      }),
      items: [{ productId: 'p_shirt', quantity: 2, unitPrice: 90000, categoryId: 'cat_fashion' }],
      resolvedAllowedCategoryIds: allowedCats,
      targetCategoryNames: ['Elektronik & Gadget'],
      now: NOW,
    });
    assert.equal(noMatchRes.eligible, false);
    assert.equal(noMatchRes.errorCode, 'VOUCHER_NOT_ELIGIBLE');
  });

  void it('enforces strict relational CATEGORY scope and prevents sibling leaks', () => {
    const audioVoucher = makeSubject({
      code: 'AUDIO20PCT',
      discountPercent: 20,
      maxDiscountAmount: 100000,
      minPurchase: 300000,
      scopeType: 'CATEGORY',
      targetCategoryIds: ['cat_sub_audio'],
    });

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
  });

  void it('caps FIXED_AMOUNT discount at qualifyingSubtotal when item price is lower', () => {
    const fixedVoucher = makeSubject({
      code: 'HEMAT20K',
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

  void it('fails closed with Rp 0 discount when PERCENTAGE voucher lacks positive maxDiscountAmount', () => {
    const res = evaluateVoucherEligibility({
      voucher: makeSubject({
        discountPercent: 15,
        maxDiscountAmount: null,
        minPurchase: 100000,
      }),
      items: [{ productId: 'p1', quantity: 1, unitPrice: 200000 }],
      resolvedAllowedCategoryIds: new Set(),
      targetCategoryNames: [],
      now: NOW,
    });
    assert.equal(res.eligible, true);
    assert.equal(res.discountAmount.toNumber(), 0);
  });
});
