import { ErrorCode } from '../../../core/exceptions/error-codes.js';

export type StockReservationState = 'ACTIVE' | 'CONFIRMED' | 'RELEASED' | 'EXPIRED';

export type ReservationFailureReason =
  | 'PRODUCT_UNAVAILABLE'
  | 'INSUFFICIENT_STOCK'
  | 'VARIANT_INSUFFICIENT_STOCK';

export interface ReservationItemInput {
  subOrderId?: string;
  productId: string;
  variantId?: string | null;
  quantity: number;
}

export interface NormalizedReservationItem {
  subOrderId?: string;
  productId: string;
  variantId?: string;
  quantity: number;
}

export interface ProductTotalRequirement {
  productId: string;
  totalQuantity: number;
}

const ALLOWED_TRANSITIONS: Record<StockReservationState, ReadonlySet<StockReservationState>> = {
  ACTIVE: new Set(['CONFIRMED', 'RELEASED', 'EXPIRED']),
  EXPIRED: new Set(['CONFIRMED']), // Late-payment atomic re-reserve recovery
  CONFIRMED: new Set(),
  RELEASED: new Set(),
};

/**
 * Pure domain policy: aggregates duplicate items sharing `(subOrderId, productId, variantId)`
 * and sorts deterministically by `(productId ASC, variantId ASC, subOrderId ASC)` to prevent
 * PostgreSQL row-level lock deadlocks under concurrent checkouts.
 */
export function normalizeAndSortReservationItems(
  items: readonly ReservationItemInput[],
): NormalizedReservationItem[] {
  const aggregated = new Map<string, NormalizedReservationItem>();

  for (const item of items || []) {
    if (!item?.productId || !Number.isFinite(item.quantity) || item.quantity <= 0) {
      continue;
    }
    const qty = Math.floor(item.quantity);
    if (qty <= 0) continue;

    const cleanProductId = item.productId.trim();
    const cleanVariantId = item.variantId?.trim() || undefined;
    const cleanSubOrderId = item.subOrderId?.trim() || undefined;
    if (!cleanProductId) continue;

    const compositeKey = `${cleanSubOrderId || ''}\u0000${cleanProductId}\u0000${cleanVariantId || ''}`;
    const existing = aggregated.get(compositeKey);
    if (existing) {
      existing.quantity += qty;
    } else {
      aggregated.set(compositeKey, {
        ...(cleanSubOrderId ? { subOrderId: cleanSubOrderId } : {}),
        productId: cleanProductId,
        ...(cleanVariantId ? { variantId: cleanVariantId } : {}),
        quantity: qty,
      });
    }
  }

  return Array.from(aggregated.values()).sort((a, b) => {
    const byProd = a.productId.localeCompare(b.productId);
    if (byProd !== 0) return byProd;
    const byVar = (a.variantId || '').localeCompare(b.variantId || '');
    if (byVar !== 0) return byVar;
    return (a.subOrderId || '').localeCompare(b.subOrderId || '');
  });
}

/**
 * Aggregates total quantity required per `productId` sorted deterministically by `productId ASC`.
 * Ensures an order containing multiple variants of the same product decrements `Product.stock`
 * by the exact combined quantity in a single deterministic order.
 */
export function computeProductTotalsFromItems(
  items: readonly Pick<NormalizedReservationItem, 'productId' | 'quantity'>[],
): ProductTotalRequirement[] {
  const totals = new Map<string, number>();

  for (const item of items || []) {
    if (!item?.productId || !Number.isFinite(item.quantity) || item.quantity <= 0) {
      continue;
    }
    const qty = Math.floor(item.quantity);
    if (qty <= 0) continue;
    totals.set(item.productId, (totals.get(item.productId) ?? 0) + qty);
  }

  return Array.from(totals.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([productId, totalQuantity]) => ({ productId, totalQuantity }));
}

export function canTransitionReservationStatus(
  from: StockReservationState,
  to: StockReservationState,
): boolean {
  return ALLOWED_TRANSITIONS[from]?.has(to) ?? false;
}

export function mapReservationFailureToErrorCode(
  reason?: ReservationFailureReason,
): ErrorCode {
  switch (reason) {
    case 'VARIANT_INSUFFICIENT_STOCK':
      return ErrorCode.ORDER_VARIANT_INSUFFICIENT_STOCK;
    case 'PRODUCT_UNAVAILABLE':
      return ErrorCode.ORDER_PRODUCT_UNAVAILABLE;
    case 'INSUFFICIENT_STOCK':
    default:
      return ErrorCode.ORDER_INSUFFICIENT_STOCK;
  }
}

export function resolvePhysicalStock(
  stock: unknown,
  reservedStock: unknown,
): number {
  const safeStock = Number.isFinite(Number(stock)) ? Math.max(0, Math.floor(Number(stock))) : 0;
  const safeReserved = Number.isFinite(Number(reservedStock))
    ? Math.max(0, Math.floor(Number(reservedStock)))
    : 0;
  return safeStock + safeReserved;
}
