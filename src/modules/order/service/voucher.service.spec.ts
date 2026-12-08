import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Decimal } from 'decimal.js';
import type { ActorContext } from '../../../core/decorators/current-actor.decorator.js';
import {
  ConflictAppException,
  NotFoundAppException,
} from '../../../core/exceptions/app.exception.js';
import { ErrorCode } from '../../../core/exceptions/error-codes.js';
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
    description: 'Berlaku selama kuota tersedia.',
    discountType: 'PERCENTAGE',
    discountAmount: new Decimal(0),
    discountPercent: 15,
    maxDiscountAmount: new Decimal(75000),
    minPurchase: new Decimal(250000),
    minPurchaseBasis: 'ELIGIBLE_ITEMS',
    quota: 100,
    claimQuota: null,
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

void describe('VoucherService — Security, First-Pay First-Served Concurrency & Prorata', () => {
  void it('RC-03 & RC-06: getPublicVouchers enforces PUBLIC/active filter and NEVER returns phantom RAM vouchers', async () => {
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

  void it('First-Pay First-Served: allows unlimited claims when claimQuota=null even when claimedCount > quota, but blocks once usedCount >= quota', async () => {
    const popularVoucher = makeDbVoucher({
      quota: 5,
      claimQuota: null,
      claimedCount: 50,
      usedCount: 2,
    });

    const allowClaimService = new VoucherService(
      {
        $transaction: async (cb: (tx: any) => Promise<any>) =>
          cb({
            $queryRaw: async () => [popularVoucher],
            userVoucher: {
              findUnique: async () => null,
              create: async () => ({
                id: 'uv_new',
                userId: 'usr_99',
                voucherId: popularVoucher.id,
                isUsed: false,
                createdAt: NOW,
                usedAt: null,
              }),
            },
            voucher: {
              update: async () => ({
                ...popularVoucher,
                claimedCount: 51,
              }),
            },
          }),
      } as any,
      { getCategoriesByIds: async () => new Map() } as any,
    );

    const claimed = await allowClaimService.claimVoucher('usr_99', popularVoucher.id);
    assert.equal(claimed.voucher.claimedCount, 51);
    assert.equal(claimed.voucher.remainingQuota, 3); // 5 - 2 redeem quota!
    assert.equal(claimed.voucher.usagePercent, 40);

    // Once usedCount >= quota -> blocks claim with VOUCHER_QUOTA_EXHAUSTED
    const exhaustedVoucher = makeDbVoucher({ quota: 5, claimQuota: null, claimedCount: 50, usedCount: 5 });
    const exhaustedService = new VoucherService(
      {
        $transaction: async (cb: (tx: any) => Promise<any>) =>
          cb({
            $queryRaw: async () => [exhaustedVoucher],
          }),
      } as any,
      { getCategoriesByIds: async () => new Map() } as any,
    );

    await assert.rejects(
      () => exhaustedService.claimVoucher('usr_100', exhaustedVoucher.id),
      (err: unknown) =>
        err instanceof ConflictAppException &&
        (err.getResponse() as { code?: string })?.code === ErrorCode.VOUCHER_QUOTA_EXHAUSTED,
    );

    // Optional claimQuota reached while usedCount < quota -> VOUCHER_CLAIM_QUOTA_EXHAUSTED
    const claimCappedVoucher = makeDbVoucher({ quota: 5, claimQuota: 15, claimedCount: 15, usedCount: 2 });
    const claimCappedService = new VoucherService(
      {
        $transaction: async (cb: (tx: any) => Promise<any>) =>
          cb({
            $queryRaw: async () => [claimCappedVoucher],
            userVoucher: { findUnique: async () => null },
          }),
      } as any,
      { getCategoriesByIds: async () => new Map() } as any,
    );

    await assert.rejects(
      () => claimCappedService.claimVoucher('usr_101', claimCappedVoucher.id),
      (err: unknown) =>
        err instanceof ConflictAppException &&
        (err.getResponse() as { code?: string })?.code === ErrorCode.VOUCHER_CLAIM_QUOTA_EXHAUSTED,
    );
  });

  void it('markVoucherRedeemedInTx atomically rejects over-redemption when usedCount >= quota (throws VOUCHER_QUOTA_EXHAUSTED)', async () => {
    const service = new VoucherService({} as any, {} as any);

    await assert.rejects(
      () =>
        service.markVoucherRedeemedInTx(
          {
            userVoucher: {
              updateMany: async () => ({ count: 1 }),
            },
            // Simulates concurrent race where PostgreSQL conditional UPDATE matches 0 rows
            $executeRaw: async () => 0,
          } as any,
          'uv_1',
          'vch_01',
        ),
      (err: unknown) =>
        err instanceof ConflictAppException &&
        (err.getResponse() as { code?: string })?.code === ErrorCode.VOUCHER_QUOTA_EXHAUSTED,
    );
  });

  void it('prepareCheckoutVoucher computes item-level & shop-level prorata allocation strictly on eligible items', async () => {
    const categoryVoucher = makeDbVoucher({
      code: 'TECHNO',
      discountType: 'FIXED_AMOUNT',
      discountAmount: new Decimal(25000),
      discountPercent: null,
      maxDiscountAmount: null,
      minPurchase: new Decimal(100000),
      minPurchaseBasis: 'CART_TOTAL',
      scopeType: 'CATEGORY',
      targetCategoryIds: ['cat_electronics'],
      quota: 10,
      usedCount: 2,
    });

    const service = new VoucherService(
      {
        userVoucher: {
          findUnique: async () => ({
            id: 'uv_1',
            userId: 'usr_1',
            voucherId: categoryVoucher.id,
            isUsed: false,
            voucher: categoryVoucher,
          }),
        },
      } as any,
      {
        getCategoriesByIds: async () =>
          new Map([
            [
              'cat_electronics',
              {
                id: 'cat_electronics',
                name: 'Elektronik & Gadget',
                slug: 'elektronik-gadget',
                descendantIds: ['cat_sub_audio'],
              },
            ],
          ]),
      } as any,
    );

    const productMap = new Map<string, any>([
      ['p_elec_1', { id: 'p_elec_1', categoryId: 'cat_sub_audio' }],
      ['p_elec_2', { id: 'p_elec_2', categoryId: 'cat_electronics' }],
      ['p_fashion', { id: 'p_fashion', categoryId: 'cat_fashion' }],
    ]);

    const prepared = await service.prepareCheckoutVoucher({
      userId: 'usr_1',
      voucherId: categoryVoucher.id,
      items: [
        { productId: 'p_elec_1', shopId: 'shopA', price: 40000, quantity: 1 },
        { productId: 'p_elec_2', shopId: 'shopA', price: 80000, quantity: 1 },
        { productId: 'p_fashion', shopId: 'shopB', price: 100000, quantity: 1 },
      ],
      productMap,
      subtotal: new Decimal(220000),
    });

    assert.equal(prepared.discountAmount.toNumber(), 25000);
    assert.equal(prepared.itemDiscounts.get('shopA:0')?.toNumber(), 8333);
    assert.equal(prepared.itemDiscounts.get('shopA:1')?.toNumber(), 16667);
    assert.equal(prepared.itemDiscounts.get('shopB:2')?.toNumber(), 0);
    assert.equal(prepared.shopDiscounts.get('shopA')?.toNumber(), 25000);
    assert.equal(prepared.shopDiscounts.get('shopB')?.toNumber(), 0);
  });

  void it('AUDIT-03 & AUDIT-06: validateVoucherForCart blocks anonymous PRIVATE probing (404) and overrides tampered prices', async () => {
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

    await assert.rejects(
      () => service.validateVoucherForCart({ voucherId: 'vch_priv' }, undefined),
      NotFoundAppException,
    );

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
    assert.equal(res.termsSummary, 'Diskon 15% s/d Rp 75.000 · Min. belanja Rp 250.000');
  });

  void it('updateVoucher locks row FOR UPDATE and allows editing core terms when ACTIVE with 0 claims', async () => {
    const zeroClaimActive = makeDbVoucher({ claimedCount: 0, usedCount: 0, quota: 10 });
    let updatedPayload: any;

    const service = new VoucherService(
      {
        $transaction: async (cb: (tx: any) => Promise<any>) =>
          cb({
            $queryRaw: async () => [zeroClaimActive],
            voucher: {
              update: async ({ data }: any) => {
                updatedPayload = data;
                return { ...zeroClaimActive, ...data };
              },
            },
          }),
      } as any,
      { getCategoriesByIds: async () => new Map() } as any,
    );

    const res = await service.updateVoucher(
      zeroClaimActive.id,
      {
        code: 'FIXEDTYPO',
        discountType: 'FIXED_AMOUNT',
        discountAmount: 25000,
        minPurchase: 100000,
        quota: 5,
        description: '',
      },
      makeAdminActor(),
    );

    assert.equal(updatedPayload.code, 'FIXEDTYPO');
    assert.equal(res.code, 'FIXEDTYPO');
    assert.equal(res.termsSummary, 'Potongan Rp 25.000 · Min. belanja Rp 100.000');
    assert.equal(res.description, '');
    assert.equal(res.isCoreFieldsLocked, false);
  });

  void it('restoreVoucherOnCancelInTx respects requireStillValid=true (seller cancel) vs false (unpaid/expired release)', async () => {
    let rawExecutedCount = 0;
    const service = new VoucherService({} as any, {} as any);

    // 1. Unpaid release (requireStillValid=false): restores unconditionally
    const unpaidRestored = await service.restoreVoucherOnCancelInTx(
      {
        userVoucher: {
          updateMany: async ({ data }: any) => {
            assert.equal(data.isUsed, false);
            assert.equal(data.usedAt, null);
            return { count: 1 };
          },
        },
        $executeRaw: async () => {
          rawExecutedCount += 1;
          return 1;
        },
      } as any,
      'usr_1',
      'vch_01',
      { requireStillValid: false },
    );
    assert.equal(unpaidRestored, true);
    assert.equal(rawExecutedCount, 1);

    // 2. Seller cancel after voucher expired (requireStillValid=true): returns false without restoring
    const expiredSellerCancel = await service.restoreVoucherOnCancelInTx(
      {
        voucher: {
          findFirst: async () => null,
        },
        userVoucher: {
          updateMany: async () => {
            throw new Error('Should not be called when voucher is expired');
          },
        },
      } as any,
      'usr_1',
      'vch_expired',
      { requireStillValid: true },
    );
    assert.equal(expiredSellerCancel, false);
  });
});
