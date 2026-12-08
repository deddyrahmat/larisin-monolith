import { Decimal } from 'decimal.js';

/**
 * Pure Domain Policy for Item-Level & SubOrder-Level Prorata Voucher Discount Allocation.
 *
 * Clean Architecture constraints:
 * - ZERO `@nestjs/*` imports
 * - ZERO `@prisma/*` imports
 * - Exact `Decimal.js` arithmetic with Largest Remainder Method (Hamilton) so
 *   `SUM(itemDiscounts) === SUM(shopDiscounts) === ParentOrder.discountAmount` (Rp 0 drift!)
 * - Allocates discount ONLY to voucher-eligible items (eliminates cross-category subsidy leak).
 */

export interface ProrataAllocationItemInput {
  /** Stable unique identifier per checkout line item (e.g. `${shopId}:${index}`) */
  key: string;
  shopId: string;
  subtotal: Decimal | number | string;
  isEligible: boolean;
}

export interface ProrataAllocationResult {
  itemDiscounts: Map<string, Decimal>;
  shopDiscounts: Map<string, Decimal>;
  totalAllocated: Decimal;
}

/**
 * Splits `totalDiscount` proportionally across eligible items in whole IDR using
 * the Largest Remainder Method (Hamilton). Non-eligible items strictly receive Rp 0.
 */
export function allocateVoucherDiscountProrata(params: {
  items: readonly ProrataAllocationItemInput[];
  totalDiscount: Decimal | number | string;
}): ProrataAllocationResult {
  const itemDiscounts = new Map<string, Decimal>();
  const shopDiscounts = new Map<string, Decimal>();

  for (const item of params.items) {
    itemDiscounts.set(item.key, new Decimal(0));
    if (!shopDiscounts.has(item.shopId)) {
      shopDiscounts.set(item.shopId, new Decimal(0));
    }
  }

  const rawTotalDiscount = new Decimal(params.totalDiscount || 0).floor();
  if (rawTotalDiscount.lte(0) || params.items.length === 0) {
    return {
      itemDiscounts,
      shopDiscounts,
      totalAllocated: new Decimal(0),
    };
  }

  interface EligibleEntry {
    key: string;
    shopId: string;
    subtotal: Decimal;
    originalIndex: number;
    floorAmount: Decimal;
    remainderFraction: Decimal;
  }

  const eligibleEntries: EligibleEntry[] = [];
  let eligibleSubtotal = new Decimal(0);

  for (let i = 0; i < params.items.length; i += 1) {
    const item = params.items[i];
    const sub = new Decimal(item.subtotal || 0);
    if (!item.isEligible || sub.lte(0)) continue;
    eligibleSubtotal = eligibleSubtotal.plus(sub);
    eligibleEntries.push({
      key: item.key,
      shopId: item.shopId,
      subtotal: sub,
      originalIndex: i,
      floorAmount: new Decimal(0),
      remainderFraction: new Decimal(0),
    });
  }

  if (eligibleSubtotal.lte(0) || eligibleEntries.length === 0) {
    return {
      itemDiscounts,
      shopDiscounts,
      totalAllocated: new Decimal(0),
    };
  }

  // Never allocate more than total eligible subtotal
  const effectiveDiscount = Decimal.min(rawTotalDiscount, eligibleSubtotal.floor());

  let allocatedSum = new Decimal(0);
  for (const entry of eligibleEntries) {
    const exact = entry.subtotal.times(effectiveDiscount).dividedBy(eligibleSubtotal);
    const floored = Decimal.min(exact.floor(), entry.subtotal.floor());
    entry.floorAmount = floored;
    entry.remainderFraction = exact.minus(floored);
    allocatedSum = allocatedSum.plus(floored);
  }

  let remainderRupiah = effectiveDiscount.minus(allocatedSum).toNumber();

  // Distribute integer rupiah remainder via Largest Remainder Method
  // Deterministic tie-breaker: higher remainderFraction -> higher subtotal -> earlier index
  if (remainderRupiah > 0) {
    const ranked = [...eligibleEntries].sort((a, b) => {
      const fracDiff = b.remainderFraction.comparedTo(a.remainderFraction);
      if (fracDiff !== 0) return fracDiff;
      const subDiff = b.subtotal.comparedTo(a.subtotal);
      if (subDiff !== 0) return subDiff;
      return a.originalIndex - b.originalIndex;
    });

    for (const entry of ranked) {
      if (remainderRupiah <= 0) break;
      if (entry.floorAmount.lt(entry.subtotal.floor())) {
        entry.floorAmount = entry.floorAmount.plus(1);
        remainderRupiah -= 1;
      }
    }
  }

  let totalAllocated = new Decimal(0);
  for (const entry of eligibleEntries) {
    itemDiscounts.set(entry.key, entry.floorAmount);
    const prevShop = shopDiscounts.get(entry.shopId) ?? new Decimal(0);
    shopDiscounts.set(entry.shopId, prevShop.plus(entry.floorAmount));
    totalAllocated = totalAllocated.plus(entry.floorAmount);
  }

  return {
    itemDiscounts,
    shopDiscounts,
    totalAllocated,
  };
}

/**
 * Single Source of Truth helper to resolve a SubOrder's allocated voucher discount.
 *
 * - Persisted non-null `subOrderDiscountAmount` (including explicit `0` for non-eligible shops
 *   in mixed-category orders!) is ALWAYS trusted directly.
 * - Falls back to proportional subtotal ratio ONLY when `subOrderDiscountAmount === null | undefined`
 *   (historical orders created prior to the prorata schema migration).
 */
export function resolveSubOrderAllocatedDiscount(params: {
  subOrderDiscountAmount: Decimal | number | string | null | undefined;
  subOrderSubtotal: Decimal | number | string;
  parentDiscountAmount: Decimal | number | string | null | undefined;
  parentSubtotal: Decimal | number | string | null | undefined;
}): number {
  if (
    params.subOrderDiscountAmount !== null &&
    params.subOrderDiscountAmount !== undefined
  ) {
    return Math.max(0, Number(params.subOrderDiscountAmount));
  }

  const parentDiscount = Number(params.parentDiscountAmount || 0);
  if (parentDiscount <= 0) {
    return 0;
  }

  const subTotal = Number(params.subOrderSubtotal || 0);
  const parentSub = Number(params.parentSubtotal || 0);
  if (parentSub > 0) {
    return Math.max(0, Math.round((subTotal / parentSub) * parentDiscount));
  }
  return Math.max(0, parentDiscount);
}
