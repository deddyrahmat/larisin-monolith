import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildVoucherTermsSummary,
  computeMaxSubsidyExposure,
  computeVoucherDerivedStatus,
  evaluateVoucherDeletePolicy,
  evaluateVoucherUpdatePolicy,
  isVoucherCoreFieldsLocked,
  validateVoucherFinancialGuardrails,
  validateVoucherSchedule,
  type ExistingVoucherForEdit,
} from './voucher-lifecycle.policy.js';

const NOW = new Date('2026-12-08T10:00:00.000Z');
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

function makeExistingVoucher(
  overrides: Partial<ExistingVoucherForEdit> = {},
): ExistingVoucherForEdit {
  return {
    id: 'vch_01',
    name: 'Flash Diskon 15%',
    code: 'FLASH15PCT',
    description: '',
    discountType: 'PERCENTAGE',
    discountAmount: 0,
    discountPercent: 15,
    maxDiscountAmount: 75000,
    minPurchase: 250000,
    minPurchaseBasis: 'ELIGIBLE_ITEMS',
    quota: 100,
    claimQuota: null,
    claimedCount: 0,
    usedCount: 0,
    maxUsagePerUser: 1,
    visibility: 'PUBLIC',
    scopeType: 'ALL_PRODUCTS',
    targetCategoryIds: [],
    isActive: true,
    startsAt: new Date(NOW.getTime() + DAY),
    expiresAt: new Date(NOW.getTime() + 10 * DAY),
    endedAt: null,
    ...overrides,
  };
}

void describe('Voucher Lifecycle Pure Domain Policy (First-Pay First-Served 2026)', () => {
  void it('derives all 6 canonical statuses with EXHAUSTED strictly driven by usedCount >= quota', () => {
    // 1. ENDED overrides everything
    assert.equal(
      computeVoucherDerivedStatus(
        makeExistingVoucher({
          startsAt: new Date(NOW.getTime() - DAY),
          endedAt: new Date(NOW.getTime() - HOUR),
        }),
        NOW,
      ),
      'ENDED',
    );

    // 2. EXPIRED overrides PAUSED/ACTIVE/EXHAUSTED
    assert.equal(
      computeVoucherDerivedStatus(
        makeExistingVoucher({
          isActive: false,
          startsAt: new Date(NOW.getTime() - 2 * DAY),
          expiresAt: new Date(NOW.getTime() - HOUR),
        }),
        NOW,
      ),
      'EXPIRED',
    );

    // 3. PAUSED when isActive=false and unexpired
    assert.equal(
      computeVoucherDerivedStatus(
        makeExistingVoucher({ isActive: false, startsAt: new Date(NOW.getTime() - HOUR) }),
        NOW,
      ),
      'PAUSED',
    );

    // 4. UPCOMING when startsAt > now
    assert.equal(computeVoucherDerivedStatus(makeExistingVoucher(), NOW), 'UPCOMING');

    // 5. ACTIVE even when claimedCount >> quota (First-Pay, First-Served!) as long as usedCount < quota
    assert.equal(
      computeVoucherDerivedStatus(
        makeExistingVoucher({
          startsAt: new Date(NOW.getTime() - HOUR),
          quota: 10,
          claimedCount: 500,
          usedCount: 9,
        }),
        NOW,
      ),
      'ACTIVE',
    );

    // 6. EXHAUSTED only when active & usedCount >= quota
    assert.equal(
      computeVoucherDerivedStatus(
        makeExistingVoucher({
          startsAt: new Date(NOW.getTime() - HOUR),
          quota: 10,
          claimedCount: 50,
          usedCount: 10,
        }),
        NOW,
      ),
      'EXHAUSTED',
    );
  });

  void it('builds deterministic termsSummary & headlines eliminating Trust Gap', () => {
    const fixed = buildVoucherTermsSummary({
      discountType: 'FIXED_AMOUNT',
      discountAmount: 25000,
      discountPercent: null,
      maxDiscountAmount: null,
      minPurchase: 100000,
    });
    assert.equal(fixed.discountHeadline, 'Potongan Rp 25.000');
    assert.equal(fixed.discountSubHeadline, null);
    assert.equal(fixed.termsSummary, 'Potongan Rp 25.000 · Min. belanja Rp 100.000');

    const pct = buildVoucherTermsSummary({
      discountType: 'PERCENTAGE',
      discountAmount: 0,
      discountPercent: 15,
      maxDiscountAmount: 75000,
      minPurchase: 250000,
    });
    assert.equal(pct.discountHeadline, 'Diskon 15%');
    assert.equal(pct.discountSubHeadline, 'Maks. Rp 75.000');
    assert.equal(pct.termsSummary, 'Diskon 15% s/d Rp 75.000 · Min. belanja Rp 250.000');

    const noMin = buildVoucherTermsSummary({
      discountType: 'FIXED_AMOUNT',
      discountAmount: 10000,
      discountPercent: null,
      maxDiscountAmount: null,
      minPurchase: 0,
    });
    assert.equal(noMin.termsSummary, 'Potongan Rp 10.000 · Tanpa min. belanja');
  });

  void it('computes max subsidy exposure based strictly on redeem quota', () => {
    assert.equal(
      computeMaxSubsidyExposure({
        discountType: 'FIXED_AMOUNT',
        discountAmount: 25000,
        maxDiscountAmount: null,
        quota: 10,
      }),
      250_000,
    );
    assert.equal(
      computeMaxSubsidyExposure({
        discountType: 'PERCENTAGE',
        discountAmount: 0,
        maxDiscountAmount: 75000,
        quota: 500,
      }),
      37_500_000,
    );
  });

  void it('validates schedule constraints (duration >= 1m and unexpired on CREATE)', () => {
    const pastEnd = validateVoucherSchedule(
      new Date(NOW.getTime() - 2 * DAY),
      new Date(NOW.getTime() - DAY),
      NOW,
      'CREATE',
    );
    assert.equal(pastEnd.allowed, false);
    assert.equal(pastEnd.errorCode, 'VOUCHER_INVALID_SCHEDULE');

    const tooShort = validateVoucherSchedule(
      new Date(NOW.getTime() + HOUR),
      new Date(NOW.getTime() + HOUR + 30_000),
      NOW,
      'CREATE',
    );
    assert.equal(tooShort.allowed, false);

    const valid = validateVoucherSchedule(
      new Date(NOW.getTime() + HOUR),
      new Date(NOW.getTime() + 2 * HOUR),
      NOW,
      'CREATE',
    );
    assert.equal(valid.allowed, true);
  });

  void it('enforces financial guardrails including optional claimQuota >= quota', () => {
    // claimQuota < quota rejected
    const claimBelowRedeem = validateVoucherFinancialGuardrails({
      discountType: 'FIXED_AMOUNT',
      discountAmount: 25000,
      discountPercent: null,
      maxDiscountAmount: null,
      minPurchase: 100000,
      quota: 50,
      claimQuota: 30,
      scopeType: 'ALL_PRODUCTS',
      targetCategoryIds: [],
    });
    assert.equal(claimBelowRedeem.allowed, false);
    assert.equal(claimBelowRedeem.errorCode, 'VOUCHER_CLAIM_QUOTA_BELOW_REDEEM');

    // claimQuota = null (unlimited) allowed
    const unlimitedClaim = validateVoucherFinancialGuardrails({
      discountType: 'FIXED_AMOUNT',
      discountAmount: 25000,
      discountPercent: null,
      maxDiscountAmount: null,
      minPurchase: 100000,
      quota: 50,
      claimQuota: null,
      scopeType: 'ALL_PRODUCTS',
      targetCategoryIds: [],
    });
    assert.equal(unlimitedClaim.allowed, true);

    // PERCENTAGE without maxDiscountAmount rejected
    const missingCap = validateVoucherFinancialGuardrails({
      discountType: 'PERCENTAGE',
      discountAmount: 0,
      discountPercent: 15,
      maxDiscountAmount: null,
      minPurchase: 200000,
      quota: 100,
      scopeType: 'ALL_PRODUCTS',
      targetCategoryIds: [],
    });
    assert.equal(missingCap.allowed, false);
    assert.equal(missingCap.errorCode, 'VOUCHER_INVALID_DISCOUNT_CONFIG');

    // CATEGORY with empty targetCategoryIds rejected
    const emptyCats = validateVoucherFinancialGuardrails({
      discountType: 'FIXED_AMOUNT',
      discountAmount: 20000,
      discountPercent: null,
      maxDiscountAmount: null,
      minPurchase: 100000,
      quota: 50,
      scopeType: 'CATEGORY',
      targetCategoryIds: [],
    });
    assert.equal(emptyCats.allowed, false);
    assert.equal(emptyCats.errorCode, 'VOUCHER_INVALID_CATEGORIES');
  });

  void it('uses DYNAMIC field locking: ACTIVE with 0 claims is UNLOCKED, locks only once claimedCount > 0 or usedCount > 0', () => {
    // ACTIVE with 0 claims & 0 used -> UNLOCKED so admin can fix typos!
    const activeZeroClaims = makeExistingVoucher({
      startsAt: new Date(NOW.getTime() - HOUR),
      claimedCount: 0,
      usedCount: 0,
      quota: 100,
    });
    assert.equal(computeVoucherDerivedStatus(activeZeroClaims, NOW), 'ACTIVE');
    assert.equal(isVoucherCoreFieldsLocked(activeZeroClaims, NOW), false);

    const fixTypo = evaluateVoucherUpdatePolicy(
      activeZeroClaims,
      { code: 'TECHNO2', discountType: 'FIXED_AMOUNT', discountAmount: 25000, quota: 20 },
      NOW,
    );
    assert.equal(fixTypo.allowed, true);

    // ACTIVE with claims > 0 -> core fields LOCKED (including minPurchaseBasis)
    const activeClaimed = makeExistingVoucher({
      startsAt: new Date(NOW.getTime() - DAY),
      claimedCount: 25,
      usedCount: 8,
      quota: 100,
      claimQuota: 200,
      scopeType: 'CATEGORY',
      targetCategoryIds: ['cat_electronics'],
      minPurchaseBasis: 'ELIGIBLE_ITEMS',
    });
    assert.equal(isVoucherCoreFieldsLocked(activeClaimed, NOW), true);

    const mutateBasis = evaluateVoucherUpdatePolicy(
      activeClaimed,
      { minPurchaseBasis: 'CART_TOTAL' },
      NOW,
    );
    assert.equal(mutateBasis.allowed, false);
    assert.equal(mutateBasis.errorCode, 'VOUCHER_FIELD_LOCKED');

    // Lowering redeem quota below usedCount -> VOUCHER_QUOTA_BELOW_USED
    const shrinkBelowUsed = evaluateVoucherUpdatePolicy(activeClaimed, { quota: 5 }, NOW);
    assert.equal(shrinkBelowUsed.allowed, false);
    assert.equal(shrinkBelowUsed.errorCode, 'VOUCHER_QUOTA_BELOW_USED');

    // Lowering claimQuota below claimedCount -> VOUCHER_QUOTA_BELOW_CLAIMED
    const shrinkClaimBelowClaimed = evaluateVoucherUpdatePolicy(
      activeClaimed,
      { claimQuota: 20 },
      NOW,
    );
    assert.equal(shrinkClaimBelowClaimed.allowed, false);
    assert.equal(shrinkClaimBelowClaimed.errorCode, 'VOUCHER_QUOTA_BELOW_CLAIMED');

    // Adjusting redeem quota >= usedCount & switching claimQuota to unlimited (null) -> ALLOWED
    const validUpdate = evaluateVoucherUpdatePolicy(
      activeClaimed,
      { quota: 50, claimQuota: null, name: 'Promo Updated' },
      NOW,
    );
    assert.equal(validUpdate.allowed, true);

    // ENDED: strictly read-only
    const ended = makeExistingVoucher({ endedAt: new Date(NOW.getTime() - HOUR) });
    assert.equal(isVoucherCoreFieldsLocked(ended, NOW), true);
    const editEnded = evaluateVoucherUpdatePolicy(ended, { name: 'Attempt' }, NOW);
    assert.equal(editEnded.allowed, false);
    assert.equal(editEnded.errorCode, 'VOUCHER_ALREADY_ENDED');
  });

  void it('blocks hard-delete whenever claimedCount > 0 or usedCount > 0', () => {
    assert.equal(evaluateVoucherDeletePolicy({ claimedCount: 0, usedCount: 0 }).allowed, true);
    const blocked = evaluateVoucherDeletePolicy({ claimedCount: 1, usedCount: 0 });
    assert.equal(blocked.allowed, false);
    assert.equal(blocked.errorCode, 'VOUCHER_CANNOT_DELETE_CLAIMED');
  });
});
