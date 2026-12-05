import { Decimal } from 'decimal.js';
import type {
  VoucherDiscountTypeValue,
  VoucherScopeTypeValue,
} from './voucher-lifecycle.policy.js';

/**
 * Pure Domain Policy for Voucher Eligibility & Authoritative Discount Math.
 *
 * Clean Architecture constraints:
 * - ZERO `@nestjs/*` imports
 * - ZERO `@prisma/*` imports
 * - Strict relational category matching (O(1) Set lookup across 3-level expanded tree)
 * - Exact `Decimal.js` arithmetic matching checkout accounting (ADR-0003)
 */

export interface VoucherEligibilitySubject {
  id: string;
  code: string;
  discountType: VoucherDiscountTypeValue;
  discountAmount: number | string | Decimal;
  discountPercent: number | null;
  maxDiscountAmount: number | string | Decimal | null;
  minPurchase: number | string | Decimal;
  scopeType: VoucherScopeTypeValue;
  targetCategoryIds: readonly string[];
  isActive: boolean;
  startsAt: Date;
  expiresAt: Date;
  endedAt: Date | null;
}

export interface VoucherEvaluationCartItem {
  productId: string;
  quantity: number;
  /** Authoritative unit price (already net of store product discount) */
  unitPrice: number | string | Decimal;
  /** Product's direct categoryId from catalog DB */
  categoryId?: string | null;
  /** Optional parentCategoryId fallback if caller passes partial tree */
  parentCategoryId?: string | null;
}

export type VoucherEligibilityErrorCode =
  | 'VOUCHER_INACTIVE'
  | 'VOUCHER_NOT_STARTED'
  | 'VOUCHER_EXPIRED'
  | 'VOUCHER_NOT_ELIGIBLE';

export interface VoucherEligibilityResult {
  eligible: boolean;
  errorCode?: VoucherEligibilityErrorCode;
  discountAmount: Decimal;
  qualifyingSubtotal: Decimal;
  minPurchase: Decimal;
  shortfallAmount: Decimal;
  matchedItemCount: number;
  categoryDisplayName: string;
  message: string;
}

function formatIdr(value: number | Decimal): string {
  const num = value instanceof Decimal ? value.toNumber() : Number(value);
  return `Rp ${Math.round(num).toLocaleString('id-ID')}`;
}

/**
 * Evaluates whether a cart satisfies voucher status, schedule, relational category scope,
 * and minimum purchase — and computes exact discount in IDR using `Decimal.js`.
 *
 * Note: EXHAUSTED vouchers (`claimedCount >= quota`) remain eligible for buyers who
 * already claimed them, so quota is NOT checked here (only during claim).
 */
export function evaluateVoucherEligibility(params: {
  voucher: VoucherEligibilitySubject;
  items: readonly VoucherEvaluationCartItem[];
  resolvedAllowedCategoryIds: ReadonlySet<string>;
  targetCategoryNames: readonly string[];
  fallbackSubtotal?: number | string | Decimal;
  now?: Date;
}): VoucherEligibilityResult {
  const {
    voucher,
    items,
    resolvedAllowedCategoryIds,
    targetCategoryNames,
    fallbackSubtotal,
    now = new Date(),
  } = params;

  const minPurchase = new Decimal(voucher.minPurchase || 0);
  const categoryDisplayName =
    voucher.scopeType === 'CATEGORY' && targetCategoryNames.length > 0
      ? targetCategoryNames.join(', ')
      : voucher.scopeType === 'CATEGORY'
        ? 'Kategori Tertentu'
        : 'Semua Produk';

  if (voucher.endedAt !== null || !voucher.isActive) {
    return {
      eligible: false,
      errorCode: 'VOUCHER_INACTIVE',
      discountAmount: new Decimal(0),
      qualifyingSubtotal: new Decimal(0),
      minPurchase,
      shortfallAmount: new Decimal(0),
      matchedItemCount: 0,
      categoryDisplayName,
      message: `Voucher ${voucher.code} sedang tidak aktif atau telah diakhiri.`,
    };
  }

  if (voucher.expiresAt.getTime() <= now.getTime()) {
    return {
      eligible: false,
      errorCode: 'VOUCHER_EXPIRED',
      discountAmount: new Decimal(0),
      qualifyingSubtotal: new Decimal(0),
      minPurchase,
      shortfallAmount: new Decimal(0),
      matchedItemCount: 0,
      categoryDisplayName,
      message: `Masa berlaku voucher ${voucher.code} telah berakhir.`,
    };
  }

  if (voucher.startsAt.getTime() > now.getTime()) {
    return {
      eligible: false,
      errorCode: 'VOUCHER_NOT_STARTED',
      discountAmount: new Decimal(0),
      qualifyingSubtotal: new Decimal(0),
      minPurchase,
      shortfallAmount: new Decimal(0),
      matchedItemCount: 0,
      categoryDisplayName,
      message: `Voucher ${voucher.code} belum dimulai.`,
    };
  }

  // Compute qualifying subtotal from authoritative items
  let qualifyingSubtotal = new Decimal(0);
  let matchedItemCount = 0;

  if (items.length > 0) {
    for (const item of items) {
      if (!Number.isFinite(item.quantity) || item.quantity <= 0) continue;
      const lineTotal = new Decimal(item.unitPrice || 0).times(item.quantity);

      if (voucher.scopeType === 'ALL_PRODUCTS') {
        qualifyingSubtotal = qualifyingSubtotal.plus(lineTotal);
        matchedItemCount += 1;
      } else {
        const directMatch =
          Boolean(item.categoryId) && resolvedAllowedCategoryIds.has(item.categoryId!);
        const parentMatch =
          Boolean(item.parentCategoryId) &&
          resolvedAllowedCategoryIds.has(item.parentCategoryId!);
        if (directMatch || parentMatch) {
          qualifyingSubtotal = qualifyingSubtotal.plus(lineTotal);
          matchedItemCount += 1;
        }
      }
    }
  } else if (voucher.scopeType === 'ALL_PRODUCTS' && fallbackSubtotal !== undefined) {
    qualifyingSubtotal = new Decimal(fallbackSubtotal || 0);
    matchedItemCount = qualifyingSubtotal.gt(0) ? 1 : 0;
  }

  if (voucher.scopeType === 'CATEGORY' && matchedItemCount === 0) {
    return {
      eligible: false,
      errorCode: 'VOUCHER_NOT_ELIGIBLE',
      discountAmount: new Decimal(0),
      qualifyingSubtotal: new Decimal(0),
      minPurchase,
      shortfallAmount: minPurchase,
      matchedItemCount: 0,
      categoryDisplayName,
      message: `Voucher ${voucher.code} hanya berlaku untuk kategori ${categoryDisplayName}.`,
    };
  }

  const shortfallAmount = Decimal.max(0, minPurchase.minus(qualifyingSubtotal));
  if (shortfallAmount.gt(0)) {
    const scopeHint =
      voucher.scopeType === 'CATEGORY' ? ` kategori ${categoryDisplayName}` : '';
    return {
      eligible: false,
      errorCode: 'VOUCHER_NOT_ELIGIBLE',
      discountAmount: new Decimal(0),
      qualifyingSubtotal,
      minPurchase,
      shortfallAmount,
      matchedItemCount,
      categoryDisplayName,
      message: `Tambah belanja produk${scopeHint} senilai ${formatIdr(shortfallAmount)} lagi untuk menggunakan voucher ${voucher.code} (min. ${formatIdr(minPurchase)}).`,
    };
  }

  let computedDiscount: Decimal;
  if (voucher.discountType === 'PERCENTAGE') {
    const pct = new Decimal(voucher.discountPercent || 0);
    const rawPercentDiscount = qualifyingSubtotal.times(pct).dividedBy(100).floor();
    const maxCap = new Decimal(voucher.maxDiscountAmount || 0);
    computedDiscount = Decimal.min(rawPercentDiscount, maxCap, qualifyingSubtotal);
  } else {
    const fixed = new Decimal(voucher.discountAmount || 0);
    computedDiscount = Decimal.min(fixed, qualifyingSubtotal);
  }

  computedDiscount = Decimal.max(0, computedDiscount);

  return {
    eligible: true,
    discountAmount: computedDiscount,
    qualifyingSubtotal,
    minPurchase,
    shortfallAmount: new Decimal(0),
    matchedItemCount,
    categoryDisplayName,
    message: `Voucher ${voucher.code} memenuhi syarat! Anda hemat ${formatIdr(computedDiscount)}.`,
  };
}
