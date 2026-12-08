import { Decimal } from 'decimal.js';
import { allocateProrataIdr, toIdrNumber } from '../../../core/domain/idr-money.policy.js';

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

  const eligibleSubtotal = params.items.reduce(
    (sum, item) =>
      item.isEligible ? sum.plus(new Decimal(item.subtotal || 0).floor()) : sum,
    new Decimal(0),
  );
  if (eligibleSubtotal.lte(0)) {
    return {
      itemDiscounts,
      shopDiscounts,
      totalAllocated: new Decimal(0),
    };
  }

  const allocation = allocateProrataIdr({
    items: params.items.map((item) => ({
      key: item.key,
      weight: item.subtotal,
      maxAllocation: item.subtotal,
      isEligible: item.isEligible,
    })),
    totalAmount: Decimal.min(rawTotalDiscount, eligibleSubtotal),
  });

  let totalAllocated = new Decimal(0);
  for (const item of params.items) {
    const itemAllocation = allocation.allocations.get(item.key) ?? new Decimal(0);
    itemDiscounts.set(item.key, itemAllocation);
    const prevShop = shopDiscounts.get(item.shopId) ?? new Decimal(0);
    shopDiscounts.set(item.shopId, prevShop.plus(itemAllocation));
    totalAllocated = totalAllocated.plus(itemAllocation);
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
    return Math.max(0, toIdrNumber(params.subOrderDiscountAmount, 'HALF_UP'));
  }

  const parentDiscount = new Decimal(params.parentDiscountAmount || 0);
  if (parentDiscount.lte(0)) {
    return 0;
  }

  const subTotal = new Decimal(params.subOrderSubtotal || 0);
  const parentSub = new Decimal(params.parentSubtotal || 0);
  if (parentSub.gt(0)) {
    return Math.max(0, subTotal.times(parentDiscount).dividedBy(parentSub).floor().toNumber());
  }
  return Math.max(0, parentDiscount.floor().toNumber());
}

export function resolveItemRefundableAmount(params: {
  itemSubtotal: Decimal | number | string;
  itemAllocatedDiscount: Decimal | number | string | null | undefined;
}): number {
  const subtotal = toIdrNumber(params.itemSubtotal, 'EXACT');
  const discount = toIdrNumber(params.itemAllocatedDiscount ?? 0, 'HALF_UP');
  return Math.max(0, subtotal - discount);
}
