import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeMaxSubsidyExposure,
  computeVoucherDerivedStatus,
  evaluateVoucherDeletePolicy,
  evaluateVoucherUpdatePolicy,
  isVoucherCoreFieldsLocked,
  validateVoucherFinancialGuardrails,
  validateVoucherSchedule,
  type ExistingVoucherForEdit,
} from './voucher-lifecycle.policy.js';

const NOW = new Date('2026-12-05T10:00:00.000Z');
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

function makeExistingVoucher(overrides: Partial<ExistingVoucherForEdit> = {}): ExistingVoucherForEdit {
  return {
    id: 'vch_01',
    name: 'Flash Diskon 15%',
    code: 'FLASH15PCT',
    description: 'Diskon 15% maks Rp 75.000',
    discountType: 'PERCENTAGE',
    discountAmount: 0,
    discountPercent: 15,
    maxDiscountAmount: 75000,
    minPurchase: 250000,
    quota: 100,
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

void describe('Voucher Lifecycle Pure Domain Policy', () => {
  void it('derives all 6 canonical statuses in strict priority order', () => {
    // 1. ENDED overrides everything (even if active and unexpired)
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

    // 5. EXHAUSTED when active & claimedCount >= quota
    assert.equal(
      computeVoucherDerivedStatus(
        makeExistingVoucher({
          startsAt: new Date(NOW.getTime() - HOUR),
          quota: 50,
          claimedCount: 50,
        }),
        NOW,
      ),
      'EXHAUSTED',
    );

    // 6. ACTIVE default
    assert.equal(
      computeVoucherDerivedStatus(
        makeExistingVoucher({
          startsAt: new Date(NOW.getTime() - HOUR),
          quota: 50,
          claimedCount: 10,
        }),
        NOW,
      ),
      'ACTIVE',
    );
  });

  void it('computes max subsidy exposure for FIXED_AMOUNT and PERCENTAGE', () => {
    assert.equal(
      computeMaxSubsidyExposure({
        discountType: 'FIXED_AMOUNT',
        discountAmount: 50000,
        maxDiscountAmount: null,
        quota: 200,
      }),
      10_000_000,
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

  void it('enforces financial guardrails for FIXED_AMOUNT, PERCENTAGE, and CATEGORY scope', () => {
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

    // PERCENTAGE > 90% rejected
    const overPercent = validateVoucherFinancialGuardrails({
      discountType: 'PERCENTAGE',
      discountAmount: 0,
      discountPercent: 95,
      maxDiscountAmount: 50000,
      minPurchase: 200000,
      quota: 100,
      scopeType: 'ALL_PRODUCTS',
      targetCategoryIds: [],
    });
    assert.equal(overPercent.allowed, false);

    // FIXED_AMOUNT > minPurchase rejected (when minPurchase > 0)
    const exceedsMin = validateVoucherFinancialGuardrails({
      discountType: 'FIXED_AMOUNT',
      discountAmount: 150000,
      discountPercent: null,
      maxDiscountAmount: null,
      minPurchase: 100000,
      quota: 50,
      scopeType: 'ALL_PRODUCTS',
      targetCategoryIds: [],
    });
    assert.equal(exceedsMin.allowed, false);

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

  void it('enforces edit immutability when ACTIVE or claimedCount > 0, while allowing quota increase & expiry extension', () => {
    // UPCOMING with 0 claims: core fields unlocked
    const upcoming = makeExistingVoucher();
    assert.equal(isVoucherCoreFieldsLocked(upcoming, NOW), false);
    const editUpcoming = evaluateVoucherUpdatePolicy(
      upcoming,
      { code: 'NEWCODE2026', discountPercent: 20 },
      NOW,
    );
    assert.equal(editUpcoming.allowed, true);

    // ACTIVE with claims: core fields locked
    const active = makeExistingVoucher({
      startsAt: new Date(NOW.getTime() - DAY),
      claimedCount: 25,
      quota: 100,
    });
    assert.equal(isVoucherCoreFieldsLocked(active, NOW), true);

    const mutateCode = evaluateVoucherUpdatePolicy(active, { code: 'HACKED' }, NOW);
    assert.equal(mutateCode.allowed, false);
    assert.equal(mutateCode.errorCode, 'VOUCHER_FIELD_LOCKED');

    const shrinkQuota = evaluateVoucherUpdatePolicy(active, { quota: 80 }, NOW);
    assert.equal(shrinkQuota.allowed, false);
    assert.equal(shrinkQuota.errorCode, 'VOUCHER_QUOTA_BELOW_CLAIMED');

    const raiseQuota = evaluateVoucherUpdatePolicy(
      active,
      { quota: 200, name: 'Flash Diskon 15% Extended', visibility: 'PRIVATE' },
      NOW,
    );
    assert.equal(raiseQuota.allowed, true);

    // ENDED: strictly read-only
    const ended = makeExistingVoucher({ endedAt: new Date(NOW.getTime() - HOUR) });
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
