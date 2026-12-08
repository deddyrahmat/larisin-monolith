import { Decimal } from 'decimal.js';

export type IdrRoundingMode = 'EXACT' | 'FLOOR' | 'CEIL' | 'HALF_UP';

export const IDR_ROUNDING_POLICY = {
  CURRENCY: 'IDR',
  MINOR_UNIT: 1,
  COMMISSION: 'CEIL',
  PRODUCT_DISCOUNT: 'HALF_UP',
  VOUCHER_PERCENT: 'FLOOR',
  CUSTOM_REFUND: 'FLOOR',
  REMAINDER_METHOD: 'HAMILTON_LARGEST_REMAINDER',
  REMAINDER_TIE_BREAKER: 'HIGHEST_WEIGHT_THEN_LAST_INDEX',
} as const;

export interface ProrataShareInput {
  key: string;
  weight: Decimal | number | string;
  maxAllocation?: Decimal | number | string;
  isEligible?: boolean;
}

export interface ProrataShareResult {
  allocations: Map<string, Decimal>;
  totalAllocated: Decimal;
}

function decimalValue(value: Decimal | number | string, fieldName: string): Decimal {
  let result: Decimal;
  try {
    result = new Decimal(value);
  } catch {
    throw new RangeError(`${fieldName} must be a finite numeric value`);
  }
  if (!result.isFinite()) {
    throw new RangeError(`${fieldName} must be a finite numeric value`);
  }
  return result;
}

export function toIdrInt(
  value: Decimal | number | string,
  mode: IdrRoundingMode = 'EXACT',
): Decimal {
  const amount = decimalValue(value, 'IDR amount');
  const rounded =
    mode === 'FLOOR'
      ? amount.floor()
      : mode === 'CEIL'
        ? amount.ceil()
        : mode === 'HALF_UP'
          ? amount.toDecimalPlaces(0, Decimal.ROUND_HALF_UP)
          : amount;

  if (mode === 'EXACT' && !amount.isInteger()) {
    throw new RangeError('IDR amount must be an integer');
  }
  return rounded;
}

export function toIdrNumber(
  value: Decimal | number | string,
  mode: IdrRoundingMode = 'EXACT',
): number {
  const result = toIdrInt(value, mode);
  const number = result.toNumber();
  if (!Number.isSafeInteger(number)) {
    throw new RangeError('IDR amount exceeds JavaScript safe integer range');
  }
  return number;
}

export function assertIdrInteger(
  value: Decimal | number | string,
  fieldName: string,
): void {
  let amount: Decimal;
  try {
    amount = new Decimal(value);
  } catch {
    throw new RangeError(`${fieldName} must be a finite integer IDR amount`);
  }
  if (!amount.isFinite() || !amount.isInteger() || !Number.isSafeInteger(amount.toNumber())) {
    throw new RangeError(`${fieldName} must be a finite integer IDR amount`);
  }
}

export function computeDiscountedUnitPrice(
  basePrice: Decimal | number | string,
  discountPercent: Decimal | number | string,
): Decimal {
  const base = toIdrInt(basePrice, 'HALF_UP');
  const percent = Decimal.max(0, Decimal.min(100, decimalValue(discountPercent, 'discountPercent')));
  const discount = base
    .times(percent)
    .dividedBy(100)
    .toDecimalPlaces(0, Decimal.ROUND_HALF_UP);
  return Decimal.max(0, base.minus(discount));
}

export function computePlatformCommission(
  shopSubtotal: Decimal | number | string,
  commissionRatePercent: Decimal | number | string,
): Decimal {
  const subtotal = toIdrInt(shopSubtotal, 'EXACT');
  const rate = Decimal.max(
    0,
    Decimal.min(100, decimalValue(commissionRatePercent, 'commissionRatePercent')),
  );
  return Decimal.min(subtotal, Decimal.max(0, subtotal.times(rate).dividedBy(100).ceil()));
}

export function computePercentageVoucherDiscount(
  qualifyingSubtotal: Decimal | number | string,
  discountPercent: Decimal | number | string,
  maxDiscountAmount?: Decimal | number | string | null,
): Decimal {
  const subtotal = toIdrInt(qualifyingSubtotal, 'EXACT');
  const percent = Decimal.max(0, decimalValue(discountPercent, 'discountPercent'));
  const raw = subtotal.times(percent).dividedBy(100).floor();
  const parsedCap =
    maxDiscountAmount === undefined || maxDiscountAmount === null
      ? new Decimal(0)
      : toIdrInt(maxDiscountAmount, 'FLOOR');
  const cap = parsedCap.gt(0) ? parsedCap : subtotal;
  return Decimal.min(raw, cap, subtotal);
}

export function allocateProrataIdr(params: {
  items: readonly ProrataShareInput[];
  totalAmount: Decimal | number | string;
}): ProrataShareResult {
  const allocations = new Map<string, Decimal>();
  const eligible: Array<{
    key: string;
    weight: Decimal;
    maxAllocation: Decimal;
    originalIndex: number;
  }> = [];
  let totalCapacity = new Decimal(0);

  params.items.forEach((item, originalIndex) => {
    if (allocations.has(item.key)) {
      throw new RangeError(`Duplicate prorata key: ${item.key}`);
    }
    allocations.set(item.key, new Decimal(0));
    const weight = decimalValue(item.weight, `weight[${item.key}]`);
    const cap =
      item.maxAllocation === undefined
        ? weight.floor()
        : decimalValue(item.maxAllocation, `maxAllocation[${item.key}]`).floor();
    if (cap.lt(0)) {
      throw new RangeError(`maxAllocation[${item.key}] cannot be negative`);
    }
    if (item.isEligible !== false && weight.gt(0) && cap.gt(0)) {
      eligible.push({ key: item.key, weight, maxAllocation: cap, originalIndex });
      totalCapacity = totalCapacity.plus(cap);
    }
  });

  const requested = toIdrInt(params.totalAmount, 'FLOOR');
  let remaining = Decimal.min(Decimal.max(0, requested), totalCapacity);
  const active = [...eligible];

  while (remaining.gt(0) && active.length > 0) {
    const totalWeight = active.reduce(
      (sum, entry) => sum.plus(entry.weight),
      new Decimal(0),
    );
    if (totalWeight.lte(0)) break;

    const capped = active.filter((entry) =>
      remaining.times(entry.weight).dividedBy(totalWeight).gte(entry.maxAllocation),
    );
    if (capped.length > 0) {
      for (const entry of capped) {
        allocations.set(entry.key, entry.maxAllocation);
        remaining = remaining.minus(entry.maxAllocation);
        active.splice(active.indexOf(entry), 1);
      }
      continue;
    }

    const ranked = active.map((entry) => {
      const exact = remaining.times(entry.weight).dividedBy(totalWeight);
      const floor = exact.floor();
      return { entry, floor, fraction: exact.minus(floor) };
    });
    for (const share of ranked) {
      allocations.set(share.entry.key, share.floor);
    }
    remaining = remaining.minus(
      ranked.reduce((sum, share) => sum.plus(share.floor), new Decimal(0)),
    );
    ranked.sort((a, b) => {
      const remainderOrder = b.fraction.comparedTo(a.fraction);
      if (remainderOrder !== 0) return remainderOrder;
      const weightOrder = b.entry.weight.comparedTo(a.entry.weight);
      return weightOrder !== 0
        ? weightOrder
        : b.entry.originalIndex - a.entry.originalIndex;
    });
    for (const share of ranked) {
      if (remaining.lte(0)) break;
      if (share.floor.lt(share.entry.maxAllocation)) {
        allocations.set(share.entry.key, share.floor.plus(1));
        remaining = remaining.minus(1);
      }
    }
    break;
  }

  const totalAllocated = [...allocations.values()].reduce(
    (sum, amount) => sum.plus(amount),
    new Decimal(0),
  );
  if (!remaining.isZero() || !totalAllocated.isInteger()) {
    throw new RangeError('Unable to allocate the requested integer IDR amount exactly');
  }
  return { allocations, totalAllocated };
}

export function computeRoundingAdjustment(
  gatewayGrossAmount: Decimal | number | string,
  internalAmount: Decimal | number | string,
): number {
  return toIdrNumber(
    decimalValue(gatewayGrossAmount, 'gatewayGrossAmount').minus(
      decimalValue(internalAmount, 'internalAmount'),
    ),
    'EXACT',
  );
}

export interface OrderAccountingShopSnapshot {
  subtotal: Decimal | number | string;
  shippingCost: Decimal | number | string;
  adminFeeAmount: Decimal | number | string;
  discountAmount: Decimal | number | string;
  netPayout: Decimal | number | string;
  buyerPaidAmount: Decimal | number | string;
  items: Array<{
    subtotal: Decimal | number | string;
    allocatedDiscount: Decimal | number | string;
  }>;
}

export interface OrderAccountingSnapshot {
  shops: OrderAccountingShopSnapshot[];
  parent: {
    subtotal: Decimal | number | string;
    totalShippingCost: Decimal | number | string;
    totalAdminFee: Decimal | number | string;
    discountAmount: Decimal | number | string;
    totalAmount: Decimal | number | string;
  };
}

export function assertOrderAccountingInvariants(snapshot: OrderAccountingSnapshot): void {
  const amount = (value: Decimal | number | string, field: string) => {
    const result = toIdrInt(value, 'EXACT');
    if (result.lt(0)) throw new RangeError(`${field} cannot be negative`);
    return result;
  };
  const sum = (values: Decimal[]) =>
    values.reduce((total, value) => total.plus(value), new Decimal(0));
  const shops = snapshot.shops;

  for (const [shopIndex, shop] of shops.entries()) {
    const subtotal = amount(shop.subtotal, `shops[${shopIndex}].subtotal`);
    const discount = amount(shop.discountAmount, `shops[${shopIndex}].discountAmount`);
    const itemSubtotal = sum(shop.items.map((item, index) =>
      amount(item.subtotal, `shops[${shopIndex}].items[${index}].subtotal`),
    ));
    const itemDiscount = sum(shop.items.map((item, index) =>
      amount(item.allocatedDiscount, `shops[${shopIndex}].items[${index}].allocatedDiscount`),
    ));
    if (!itemSubtotal.eq(subtotal) || !itemDiscount.eq(discount)) {
      throw new RangeError(`Shop ${shopIndex} item accounting does not balance`);
    }
    amount(shop.shippingCost, `shops[${shopIndex}].shippingCost`);
    amount(shop.adminFeeAmount, `shops[${shopIndex}].adminFeeAmount`);
    amount(shop.netPayout, `shops[${shopIndex}].netPayout`);
    amount(shop.buyerPaidAmount, `shops[${shopIndex}].buyerPaidAmount`);
  }

  const parent = {
    subtotal: amount(snapshot.parent.subtotal, 'parent.subtotal'),
    totalShippingCost: amount(snapshot.parent.totalShippingCost, 'parent.totalShippingCost'),
    totalAdminFee: amount(snapshot.parent.totalAdminFee, 'parent.totalAdminFee'),
    discountAmount: amount(snapshot.parent.discountAmount, 'parent.discountAmount'),
    totalAmount: amount(snapshot.parent.totalAmount, 'parent.totalAmount'),
  };
  const shopSubtotal = sum(shops.map((shop) => amount(shop.subtotal, 'shop.subtotal')));
  const shopShipping = sum(shops.map((shop) => amount(shop.shippingCost, 'shop.shippingCost')));
  const shopFees = sum(shops.map((shop) => amount(shop.adminFeeAmount, 'shop.adminFeeAmount')));
  const shopDiscount = sum(shops.map((shop) => amount(shop.discountAmount, 'shop.discountAmount')));
  const shopPayout = sum(shops.map((shop) => amount(shop.netPayout, 'shop.netPayout')));
  const buyerPaid = sum(shops.map((shop) => amount(shop.buyerPaidAmount, 'shop.buyerPaidAmount')));

  if (
    !shopSubtotal.eq(parent.subtotal) ||
    !shopShipping.eq(parent.totalShippingCost) ||
    !shopFees.eq(parent.totalAdminFee) ||
    !shopDiscount.eq(parent.discountAmount)
  ) {
    throw new RangeError('Shop to parent order accounting does not balance');
  }
  if (!parent.totalAmount.plus(parent.discountAmount).eq(shopPayout.plus(parent.totalAdminFee))) {
    throw new RangeError('Parent order payout equation does not balance');
  }
  if (!buyerPaid.eq(parent.totalAmount)) {
    throw new RangeError('Buyer paid amount does not match parent order total');
  }
}
