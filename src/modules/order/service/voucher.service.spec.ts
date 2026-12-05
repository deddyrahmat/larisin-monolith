import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Decimal } from 'decimal.js';
import type { ActorContext } from '../../../core/decorators/current-actor.decorator.js';
import {
  ConflictAppException,
  NotFoundAppException,
} from '../../../core/exceptions/app.exception.js';
import { VoucherService } from './voucher.service.js';

const NOW = new Date();
const DAY = 24 * 3_600_000;

function makeAdminActor(): ActorContext {
  return {
    userId: 'usr_admin_01',
    name: 'Super Admin',
    email: 'admin@larisin.com',
    roleName: 'SUPER_ADMIN',
  };
}

function makeDbVoucher(overrides: Record<string, any> = {}) {
  return {
    id: 'vch_01',
    name: 'Flash Diskon 15%',
    code: 'FLASH15PCT',
    description: 'Diskon 15% maks Rp 75.000',
    discountType: 'PERCENTAGE',
    discountAmount: new Decimal(0),
    discountPercent: 15,
    maxDiscountAmount: new Decimal(75000),
    minPurchase: new Decimal(250000),
    quota: 100,
    claimedCount: 10,
    usedCount: 3,
    maxUsagePerUser: 1,
    visibility: 'PUBLIC',
    scopeType: 'ALL_PRODUCTS',
    targetCategoryIds: [],
    isActive: true,
    startsAt: new Date(NOW.getTime() - DAY),
    expiresAt: new Date(NOW.getTime() + 10 * DAY),
    endedAt: null,
    endedByUserId: null,
    deletedAt: null,
    deletedByUserId: null,
    createdByUserId: 'usr_admin_01',
    createdByName: 'Super Admin',
    updatedByUserId: 'usr_admin_01',
    updatedByName: 'Super Admin',
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

void describe('VoucherService — Security, Concurrency & Zero-Trust Logic', () => {
  void it('RC-03 & RC-06: getPublicVouchers enforces PUBLIC/active filter and NEVER returns phantom RAM vouchers when empty', async () => {
    let capturedWhere: any;
    const service = new VoucherService(
      {
        voucher: {
          findMany: async ({ where }: any) => {
            capturedWhere = where;
            return [];
          },
          count: async () => 0,
        },
      } as any,
      { getCategoriesByIds: async () => new Map() } as any,
    );

    const res = await service.getPublicVouchers({ page: 1, limit: 20, status: 'active' });
    assert.deepEqual(res.data, []);
    assert.equal(res.meta.total, 0);
    assert.equal(capturedWhere.visibility, 'PUBLIC');
    assert.equal(capturedWhere.isActive, true);
    assert.equal(capturedWhere.endedAt, null);
    assert.equal(capturedWhere.deletedAt, null);
  });

  void it('AUDIT-03 & AUDIT-06: validateVoucherForCart blocks anonymous PRIVATE probing (404) and overrides tampered client prices with catalog DB price', async () => {
    const privateVoucher = makeDbVoucher({
      id: 'vch_priv',
      code: 'VIPEXTRA50K',
      visibility: 'PRIVATE',
      discountType: 'FIXED_AMOUNT',
      discountAmount: new Decimal(50000),
      discountPercent: null,
      maxDiscountAmount: null,
      minPurchase: new Decimal(500000),
    });

    const service = new VoucherService(
      {
        voucher: {
          findFirst: async ({ where }: any) =>
            where.id === 'vch_priv' ? privateVoucher : makeDbVoucher(),
        },
        userVoucher: {
          findUnique: async () => null,
        },
      } as any,
      {
        getCategoriesByIds: async () => new Map(),
        getProductsBatch: async () =>
          new Map([
            [
              'prod_1',
              {
                id: 'prod_1',
                price: 200000,
                discountPercent: 0,
                isActive: true,
                deletedAt: null,
                categoryId: 'cat_sub_audio',
              },
            ],
          ]),
      } as any,
    );

    // Anonymous caller probing PRIVATE voucher -> 404 VOUCHER_NOT_FOUND
    await assert.rejects(
      () => service.validateVoucherForCart({ voucherId: 'vch_priv' }, undefined),
      NotFoundAppException,
    );

    // Attacker sends tampered price=9999999 for a 200.000 item against minPurchase=250.000
    const res = await service.validateVoucherForCart(
      {
        voucherId: 'vch_01',
        items: [{ productId: 'prod_1', price: 9999999, quantity: 1 }],
      },
      'usr_buyer_01',
    );
    assert.equal(res.isEligible, false);
    assert.equal(res.qualifyingSubtotal, 200000);
    assert.equal(res.shortfallAmount, 50000);
  });

  void it('RC-07 & RC-09: claimVoucherByCode locks row FOR UPDATE, returns alreadyClaimed=true if unused, and throws 409 if already used', async () => {
    const dbVoucher = makeDbVoucher({ code: 'VIPEXTRA50K', visibility: 'PRIVATE' });

    // Case 1: Already claimed and unused -> returns alreadyClaimed: true (no false error!)
    const idempotentService = new VoucherService(
      {
        $transaction: async (cb: (tx: any) => Promise<any>) =>
          cb({
            $queryRaw: async () => [dbVoucher],
            userVoucher: {
              findUnique: async () => ({
                id: 'uv_1',
                userId: 'usr_1',
                voucherId: dbVoucher.id,
                isUsed: false,
                createdAt: NOW,
                usedAt: null,
              }),
            },
          }),
      } as any,
      { getCategoriesByIds: async () => new Map() } as any,
    );

    const claimedRes = await idempotentService.claimVoucherByCode('usr_1', 'vipextra50k');
    assert.equal(claimedRes.alreadyClaimed, true);
    assert.equal(claimedRes.voucher.code, 'VIPEXTRA50K');

    // Case 2: Already used -> throws ConflictAppException (VOUCHER_ALREADY_USED)
    const usedService = new VoucherService(
      {
        $transaction: async (cb: (tx: any) => Promise<any>) =>
          cb({
            $queryRaw: async () => [dbVoucher],
            userVoucher: {
              findUnique: async () => ({
                id: 'uv_1',
                userId: 'usr_1',
                voucherId: dbVoucher.id,
                isUsed: true,
                createdAt: NOW,
                usedAt: NOW,
              }),
            },
          }),
      } as any,
      { getCategoriesByIds: async () => new Map() } as any,
    );

    await assert.rejects(
      () => usedService.claimVoucherByCode('usr_1', 'VIPEXTRA50K'),
      ConflictAppException,
    );
  });

  void it('RC-08 & RC-14: createVoucher persists audit actor and deleteVoucher blocks when claimedCount > 0', async () => {
    let createdData: any;
    const service = new VoucherService(
      {
        voucher: {
          create: async ({ data }: any) => {
            createdData = data;
            return makeDbVoucher({ ...data, claimedCount: 0, usedCount: 0 });
          },
          findFirst: async () => makeDbVoucher({ claimedCount: 5, usedCount: 1 }),
        },
        userVoucher: {
          count: async () => 5,
        },
      } as any,
      { getCategoriesByIds: async () => new Map() } as any,
    );

    await service.createVoucher(
      {
        name: 'Promo Baru',
        code: 'baru2026',
        discountType: 'FIXED_AMOUNT',
        discountAmount: 25000,
        minPurchase: 100000,
        quota: 50,
        startsAt: new Date(NOW.getTime() + 60_000).toISOString(),
        expiresAt: new Date(NOW.getTime() + 5 * DAY).toISOString(),
      },
      makeAdminActor(),
    );

    assert.equal(createdData.code, 'BARU2026');
    assert.equal(createdData.createdByUserId, 'usr_admin_01');
    assert.equal(createdData.createdByName, 'Super Admin');

    await assert.rejects(() => service.deleteVoucher('vch_01'), ConflictAppException);
  });

  void it('AUDIT-04: restoreVoucherOnCancelInTx resets isUsed/usedAt and decrements usedCount safely', async () => {
    let rawExecuted = false;
    const service = new VoucherService({} as any, {} as any);

    const restored = await service.restoreVoucherOnCancelInTx(
      {
        userVoucher: {
          updateMany: async ({ data }: any) => {
            assert.equal(data.isUsed, false);
            assert.equal(data.usedAt, null);
            return { count: 1 };
          },
        },
        $executeRaw: async () => {
          rawExecuted = true;
          return 1;
        },
      } as any,
      'usr_1',
      'vch_01',
    );

    assert.equal(restored, true);
    assert.equal(rawExecuted, true);
  });
});
