import { Decimal } from 'decimal.js';
import { computePercentageVoucherDiscount } from '../../../core/domain/idr-money.policy.js';
import type {
  VoucherDiscountTypeValue,
  VoucherMinPurchaseBasisValue,
  VoucherScopeTypeValue,
} from './voucher-lifecycle.policy.js';

/**
 * Pure Domain Policy for Voucher Eligibility & Authoritative Discount Math.
 *
 * Clean Architecture constraints:
 * - ZERO `@nestjs/*` imports
 * - ZERO `@prisma/*` imports
 * - First-Pay, First-Served redeem quota enforcement (`usedCount >= quota`)
 * - Supports `minPurchaseBasis` (`ELIGIBLE_ITEMS` vs `CART_TOTAL`) while ALWAYS capping
 *   category voucher discounts to `qualifyingSubtotal` (prevents cross-category subsidy bleed)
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
  minPurchaseBasis?: VoucherMinPurchaseBasisValue;
  scopeType: VoucherScopeTypeValue;
  targetCategoryIds: readonly string[];
  /** Optional redeem quota check (First-Pay, First-Served) */
  quota?: number;
  usedCount?: number;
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
  | 'VOUCHER_QUOTA_EXHAUSTED'
  | 'VOUCHER_NOT_ELIGIBLE';

export interface VoucherEligibilityResult {
  eligible: boolean;
  errorCode?: VoucherEligibilityErrorCode;
  discountAmount: Decimal;
  qualifyingSubtotal: Decimal;
  cartSubtotal: Decimal;
  minPurchase: Decimal;
  minPurchaseBasis: VoucherMinPurchaseBasisValue;
  shortfallAmount: Decimal;
  matchedItemCount: number;
  /** Zero-based indices into `items` that matched voucher eligibility scope */
  matchedItemIndices: number[];
  categoryDisplayName: string;
  message: string;
}

function formatIdr(value: number | Decimal): string {
  const num = value instanceof Decimal ? value.toNumber() : Number(value);
  return `Rp ${Math.round(num).toLocaleString('id-ID')}`;
}

/**
 * Evaluates whether a cart satisfies voucher status, schedule, redeem quota, relational
 * category scope, and minimum purchase — and computes exact discount in IDR using `Decimal.js`.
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
  const effectiveBasis: VoucherMinPurchaseBasisValue =
    voucher.scopeType === 'CATEGORY' && voucher.minPurchaseBasis === 'CART_TOTAL'
      ? 'CART_TOTAL'
      : 'ELIGIBLE_ITEMS';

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
      cartSubtotal: new Decimal(0),
      minPurchase,
      minPurchaseBasis: effectiveBasis,
      shortfallAmount: new Decimal(0),
      matchedItemCount: 0,
      matchedItemIndices: [],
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
      cartSubtotal: new Decimal(0),
      minPurchase,
      minPurchaseBasis: effectiveBasis,
      shortfallAmount: new Decimal(0),
      matchedItemCount: 0,
      matchedItemIndices: [],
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
      cartSubtotal: new Decimal(0),
      minPurchase,
      minPurchaseBasis: effectiveBasis,
      shortfallAmount: new Decimal(0),
      matchedItemCount: 0,
      matchedItemIndices: [],
      categoryDisplayName,
      message: `Voucher ${voucher.code} belum dimulai.`,
    };
  }

  if (
    voucher.quota !== undefined &&
    voucher.usedCount !== undefined &&
    voucher.usedCount >= voucher.quota
  ) {
    return {
      eligible: false,
      errorCode: 'VOUCHER_QUOTA_EXHAUSTED',
      discountAmount: new Decimal(0),
      qualifyingSubtotal: new Decimal(0),
      cartSubtotal: new Decimal(0),
      minPurchase,
      minPurchaseBasis: effectiveBasis,
      shortfallAmount: new Decimal(0),
      matchedItemCount: 0,
      matchedItemIndices: [],
      categoryDisplayName,
      message: `Maaf, kuota pemakaian voucher ${voucher.code} sudah habis.`,
    };
  }

  // Compute both cartSubtotal and qualifyingSubtotal from authoritative items
  let cartSubtotal = new Decimal(0);
  let qualifyingSubtotal = new Decimal(0);
  const matchedItemIndices: number[] = [];

  if (items.length > 0) {
    for (let idx = 0; idx < items.length; idx += 1) {
      const item = items[idx];
      if (!Number.isFinite(item.quantity) || item.quantity <= 0) continue;
      const lineTotal = new Decimal(item.unitPrice || 0).times(item.quantity);
      cartSubtotal = cartSubtotal.plus(lineTotal);

      if (voucher.scopeType === 'ALL_PRODUCTS') {
        qualifyingSubtotal = qualifyingSubtotal.plus(lineTotal);
        matchedItemIndices.push(idx);
      } else {
        const directMatch =
          Boolean(item.categoryId) && resolvedAllowedCategoryIds.has(item.categoryId!);
        const parentMatch =
          Boolean(item.parentCategoryId) &&
          resolvedAllowedCategoryIds.has(item.parentCategoryId!);
        if (directMatch || parentMatch) {
          qualifyingSubtotal = qualifyingSubtotal.plus(lineTotal);
          matchedItemIndices.push(idx);
        }
      }
    }
  } else if (voucher.scopeType === 'ALL_PRODUCTS' && fallbackSubtotal !== undefined) {
    const fb = new Decimal(fallbackSubtotal || 0);
    cartSubtotal = fb;
    qualifyingSubtotal = fb;
  }

  const matchedItemCount =
    items.length > 0 ? matchedItemIndices.length : qualifyingSubtotal.gt(0) ? 1 : 0;

  // Always require at least 1 product from target category even when minPurchaseBasis === CART_TOTAL
  if (voucher.scopeType === 'CATEGORY' && matchedItemCount === 0) {
    return {
      eligible: false,
      errorCode: 'VOUCHER_NOT_ELIGIBLE',
      discountAmount: new Decimal(0),
      qualifyingSubtotal: new Decimal(0),
      cartSubtotal,
      minPurchase,
      minPurchaseBasis: effectiveBasis,
      shortfallAmount: minPurchase,
      matchedItemCount: 0,
      matchedItemIndices: [],
      categoryDisplayName,
      message: `Voucher ${voucher.code} hanya berlaku untuk kategori ${categoryDisplayName}.`,
    };
  }

  const minPurchaseBaseSubtotal =
    effectiveBasis === 'CART_TOTAL' ? cartSubtotal : qualifyingSubtotal;
  const shortfallAmount = Decimal.max(0, minPurchase.minus(minPurchaseBaseSubtotal));

  if (shortfallAmount.gt(0)) {
    const scopeHint =
      voucher.scopeType === 'CATEGORY'
        ? effectiveBasis === 'CART_TOTAL'
          ? ' di keranjang Anda'
          : ` kategori ${categoryDisplayName}`
        : '';
    return {
      eligible: false,
      errorCode: 'VOUCHER_NOT_ELIGIBLE',
      discountAmount: new Decimal(0),
      qualifyingSubtotal,
      cartSubtotal,
      minPurchase,
      minPurchaseBasis: effectiveBasis,
      shortfallAmount,
      matchedItemCount,
      matchedItemIndices,
      categoryDisplayName,
      message: `Tambah belanja${scopeHint} senilai ${formatIdr(shortfallAmount)} lagi untuk menggunakan voucher ${voucher.code} (min. ${formatIdr(minPurchase)}).`,
    };
  }

  // Discount is ALWAYS calculated & capped against `qualifyingSubtotal` (eligible items only)
  let computedDiscount: Decimal;
  if (voucher.discountType === 'PERCENTAGE') {
    const cap = new Decimal(voucher.maxDiscountAmount ?? 0).floor();
    computedDiscount = cap.lte(0)
      ? new Decimal(0)
      : computePercentageVoucherDiscount(
          qualifyingSubtotal,
          voucher.discountPercent || 0,
          cap,
        );
  } else {
    const fixed = new Decimal(voucher.discountAmount || 0).floor();
    computedDiscount = Decimal.min(fixed, qualifyingSubtotal.floor());
  }

  computedDiscount = Decimal.max(0, computedDiscount);

  return {
    eligible: true,
    discountAmount: computedDiscount,
    qualifyingSubtotal,
    cartSubtotal,
    minPurchase,
    minPurchaseBasis: effectiveBasis,
    shortfallAmount: new Decimal(0),
    matchedItemCount,
    matchedItemIndices,
    categoryDisplayName,
    message: `Voucher ${voucher.code} memenuhi syarat! Anda hemat ${formatIdr(computedDiscount)}.`,
  };
}
