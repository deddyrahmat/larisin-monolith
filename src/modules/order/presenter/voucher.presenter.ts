import type { CategorySummaryWithDescendants } from '../../product-catalog/contract/product.contract.js';
import {
  buildVoucherTermsSummary,
  computeMaxSubsidyExposure,
  computeVoucherDerivedStatus,
  isVoucherCoreFieldsLocked,
  type VoucherDiscountTypeValue,
  type VoucherLifecycleStatus,
  type VoucherMinPurchaseBasisValue,
  type VoucherScopeTypeValue,
  type VoucherVisibilityValue,
} from '../domain/voucher-lifecycle.policy.js';

export interface PresentedVoucherCategory {
  id: string;
  name: string;
  slug: string;
}

export interface PresentedVoucher {
  id: string;
  name: string;
  code: string;
  /** Optional supplementary admin notes (never auto-stuffed with conflicting discount numbers) */
  description: string;
  /** Deterministic auto-generated one-line offer summary from scheme (SSOT) */
  termsSummary: string;
  discountHeadline: string;
  discountSubHeadline: string | null;

  discountType: VoucherDiscountTypeValue;
  discountAmount: number;
  discountPercent: number | null;
  maxDiscountAmount: number | null;
  minPurchase: number;
  minPurchaseBasis: VoucherMinPurchaseBasisValue;

  visibility: VoucherVisibilityValue;
  scopeType: VoucherScopeTypeValue;
  targetCategoryIds: string[];
  resolvedCategoryIds: string[];
  targetCategories: PresentedVoucherCategory[];

  /** Kuota pakai (redeem quota) — dasar maxSubsidyExposure & status EXHAUSTED */
  quota: number;
  /** Batas klaim opsional (null = unlimited gaya Shopee) */
  claimQuota: number | null;
  claimedCount: number;
  usedCount: number;
  /** Sisa kuota pakai = max(0, quota - usedCount) */
  remainingQuota: number;
  /** Sisa kuota klaim (null bila unlimited) */
  remainingClaimQuota: number | null;
  /** Persentase pemakaian kuota redeem 0..100 (dasar Smart Urgency >= 70%) */
  usagePercent: number;
  redemptionRate: number;
  isClaimFull: boolean;
  maxUsagePerUser: number;

  isActive: boolean;
  lifecycleStatus: VoucherLifecycleStatus;
  startsAt: string;
  expiresAt: string;
  endedAt: string | null;

  // Buyer wallet metadata (only populated on /vouchers/my & claim-by-code)
  userVoucherId?: string;
  isUsed?: boolean;
  claimedAt?: string;
  usedAt?: string | null;

  // Admin-only governance & analytics fields
  isCoreFieldsLocked?: boolean;
  canDelete?: boolean;
  maxSubsidyExposure?: number;
  createdByUserId?: string | null;
  createdByName?: string | null;
  updatedByUserId?: string | null;
  updatedByName?: string | null;
  endedByUserId?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PresentVoucherOptions {
  audience: 'ADMIN' | 'PUBLIC' | 'BUYER_WALLET';
  categoryMap?: ReadonlyMap<string, CategorySummaryWithDescendants>;
  now?: Date;
  walletMeta?: {
    userVoucherId: string;
    isUsed: boolean;
    claimedAt: Date | string;
    usedAt?: Date | string | null;
  };
}

function toIso(date: Date | string | null | undefined): string {
  if (!date) return new Date().toISOString();
  return date instanceof Date ? date.toISOString() : new Date(date).toISOString();
}

export function presentVoucher(
  raw: {
    id: string;
    name?: string | null;
    code: string;
    description?: string | null;
    discountType?: string | null;
    discountAmount: unknown;
    discountPercent?: number | null;
    maxDiscountAmount?: unknown;
    minPurchase: unknown;
    minPurchaseBasis?: string | null;
    quota: number;
    claimQuota?: number | null;
    claimedCount?: number | null;
    usedCount?: number | null;
    maxUsagePerUser?: number | null;
    visibility?: string | null;
    scopeType?: string | null;
    targetCategoryIds?: string[] | null;
    isActive: boolean;
    startsAt: Date | string;
    expiresAt: Date | string;
    endedAt?: Date | string | null;
    endedByUserId?: string | null;
    createdByUserId?: string | null;
    createdByName?: string | null;
    updatedByUserId?: string | null;
    updatedByName?: string | null;
    createdAt: Date | string;
    updatedAt: Date | string;
  },
  options: PresentVoucherOptions,
): PresentedVoucher {
  const now = options.now ?? new Date();
  const startsAtDate = raw.startsAt instanceof Date ? raw.startsAt : new Date(raw.startsAt);
  const expiresAtDate = raw.expiresAt instanceof Date ? raw.expiresAt : new Date(raw.expiresAt);
  const endedAtDate = raw.endedAt
    ? raw.endedAt instanceof Date
      ? raw.endedAt
      : new Date(raw.endedAt)
    : null;

  const discountType: VoucherDiscountTypeValue =
    raw.discountType === 'PERCENTAGE' ? 'PERCENTAGE' : 'FIXED_AMOUNT';
  const visibility: VoucherVisibilityValue =
    raw.visibility === 'PRIVATE' ? 'PRIVATE' : 'PUBLIC';
  const scopeType: VoucherScopeTypeValue =
    raw.scopeType === 'CATEGORY' ? 'CATEGORY' : 'ALL_PRODUCTS';
  const minPurchaseBasis: VoucherMinPurchaseBasisValue =
    scopeType === 'CATEGORY' && raw.minPurchaseBasis === 'CART_TOTAL'
      ? 'CART_TOTAL'
      : 'ELIGIBLE_ITEMS';

  const discountAmount = Number(raw.discountAmount || 0);
  const discountPercent = discountType === 'PERCENTAGE' ? (raw.discountPercent ?? null) : null;
  const maxDiscountAmount =
    discountType === 'PERCENTAGE' && raw.maxDiscountAmount != null
      ? Number(raw.maxDiscountAmount)
      : null;
  const minPurchase = Number(raw.minPurchase || 0);

  const quota = Number(raw.quota || 0);
  const claimQuota =
    raw.claimQuota !== undefined && raw.claimQuota !== null ? Number(raw.claimQuota) : null;
  const claimedCount = Number(raw.claimedCount || 0);
  const usedCount = Number(raw.usedCount || 0);
  const remainingQuota = Math.max(0, quota - usedCount);
  const remainingClaimQuota =
    claimQuota !== null ? Math.max(0, claimQuota - claimedCount) : null;
  const usagePercent =
    quota > 0 ? Math.min(100, Math.round((usedCount / quota) * 100)) : 100;
  const redemptionRate =
    claimedCount > 0 ? Math.round((usedCount / claimedCount) * 1000) / 10 : 0;
  const isClaimFull = claimQuota !== null && claimedCount >= claimQuota;

  const summaryBlock = buildVoucherTermsSummary({
    discountType,
    discountAmount,
    discountPercent,
    maxDiscountAmount,
    minPurchase,
  });

  const targetCategoryIds = Array.isArray(raw.targetCategoryIds) ? raw.targetCategoryIds : [];
  const targetCategories: PresentedVoucherCategory[] = [];
  const resolvedSet = new Set<string>();

  if (scopeType === 'CATEGORY' && targetCategoryIds.length > 0) {
    for (const catId of targetCategoryIds) {
      resolvedSet.add(catId);
      const summary = options.categoryMap?.get(catId);
      if (summary) {
        targetCategories.push({
          id: summary.id,
          name: summary.name,
          slug: summary.slug,
        });
        for (const descId of summary.descendantIds) {
          resolvedSet.add(descId);
        }
      }
    }
  }

  const lifecycleSnapshot = {
    isActive: raw.isActive,
    startsAt: startsAtDate,
    expiresAt: expiresAtDate,
    endedAt: endedAtDate,
    quota,
    claimQuota,
    claimedCount,
    usedCount,
  };
  const lifecycleStatus = computeVoucherDerivedStatus(lifecycleSnapshot, now);

  const base: PresentedVoucher = {
    id: raw.id,
    name: raw.name?.trim() || `Promo ${raw.code}`,
    code: raw.code,
    description: (raw.description ?? '').trim(),
    termsSummary: summaryBlock.termsSummary,
    discountHeadline: summaryBlock.discountHeadline,
    discountSubHeadline: summaryBlock.discountSubHeadline,
    discountType,
    discountAmount,
    discountPercent,
    maxDiscountAmount,
    minPurchase,
    minPurchaseBasis,
    visibility,
    scopeType,
    targetCategoryIds,
    resolvedCategoryIds: Array.from(resolvedSet),
    targetCategories,
    quota,
    claimQuota,
    claimedCount,
    usedCount,
    remainingQuota,
    remainingClaimQuota,
    usagePercent,
    redemptionRate,
    isClaimFull,
    maxUsagePerUser: raw.maxUsagePerUser ?? 1,
    isActive: raw.isActive,
    lifecycleStatus,
    startsAt: toIso(startsAtDate),
    expiresAt: toIso(expiresAtDate),
    endedAt: endedAtDate ? toIso(endedAtDate) : null,
    createdAt: toIso(raw.createdAt),
    updatedAt: toIso(raw.updatedAt),
  };

  if (options.walletMeta) {
    base.userVoucherId = options.walletMeta.userVoucherId;
    base.isUsed = options.walletMeta.isUsed;
    base.claimedAt = toIso(options.walletMeta.claimedAt);
    base.usedAt = options.walletMeta.usedAt ? toIso(options.walletMeta.usedAt) : null;
  }

  if (options.audience === 'ADMIN') {
    base.isCoreFieldsLocked = isVoucherCoreFieldsLocked(lifecycleSnapshot, now);
    base.canDelete = claimedCount === 0 && usedCount === 0;
    base.maxSubsidyExposure = computeMaxSubsidyExposure({
      discountType,
      discountAmount,
      maxDiscountAmount,
      quota,
    });
    base.createdByUserId = raw.createdByUserId ?? null;
    base.createdByName = raw.createdByName ?? null;
    base.updatedByUserId = raw.updatedByUserId ?? null;
    base.updatedByName = raw.updatedByName ?? null;
    base.endedByUserId = raw.endedByUserId ?? null;
  }

  return base;
}
