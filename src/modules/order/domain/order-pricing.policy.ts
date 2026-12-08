import { Decimal } from 'decimal.js';
import {
  assertOrderAccountingInvariants,
  computePlatformCommission,
  toIdrInt,
} from '../../../core/domain/idr-money.policy.js';

export interface CheckoutPricingItem {
  key: string;
  shopId: string;
  price: Decimal | number | string;
  quantity: number;
}

export interface CheckoutPricingResult {
  subtotal: Decimal;
  totalShippingCost: Decimal;
  totalAdminFee: Decimal;
  discountAmount: Decimal;
  totalAmount: Decimal;
  shopTotals: Map<
    string,
    {
      subtotal: Decimal;
      shippingCost: Decimal;
      adminFee: Decimal;
      discountAmount: Decimal;
      netPayout: Decimal;
      buyerPaidAmount: Decimal;
      itemDiscounts: Map<string, Decimal>;
    }
  >;
}

export function calculateCheckoutPricing(params: {
  items: readonly CheckoutPricingItem[];
  shippingByShop: ReadonlyMap<string, number>;
  commissionRatePercent: Decimal | number | string;
  itemDiscounts?: ReadonlyMap<string, Decimal | number | string>;
}): CheckoutPricingResult {
  const groupedItems = new Map<string, CheckoutPricingItem[]>();
  const seenKeys = new Set<string>();
  for (const item of params.items) {
    if (seenKeys.has(item.key)) throw new RangeError(`Duplicate checkout item key: ${item.key}`);
    seenKeys.add(item.key);
    if (!Number.isSafeInteger(item.quantity) || item.quantity < 1) {
      throw new RangeError(`Invalid quantity for checkout item ${item.key}`);
    }
    if (!groupedItems.has(item.shopId)) groupedItems.set(item.shopId, []);
    groupedItems.get(item.shopId)!.push(item);
  }

  const shopTotals: CheckoutPricingResult['shopTotals'] = new Map();
  let subtotal = new Decimal(0);
  let totalShippingCost = new Decimal(0);
  let totalAdminFee = new Decimal(0);
  let discountAmount = new Decimal(0);
  const accountingShops = [];

  for (const [shopId, items] of groupedItems) {
    const itemDiscounts = new Map<string, Decimal>();
    let shopSubtotal = new Decimal(0);
    let shopDiscount = new Decimal(0);
    const accountingItems = items.map((item) => {
      const itemSubtotal = toIdrInt(item.price, 'EXACT').times(item.quantity);
      const itemDiscount = toIdrInt(params.itemDiscounts?.get(item.key) ?? 0, 'EXACT');
      if (itemDiscount.gt(itemSubtotal)) {
        throw new RangeError(`Discount exceeds item subtotal for ${item.key}`);
      }
      itemDiscounts.set(item.key, itemDiscount);
      shopSubtotal = shopSubtotal.plus(itemSubtotal);
      shopDiscount = shopDiscount.plus(itemDiscount);
      return { subtotal: itemSubtotal, allocatedDiscount: itemDiscount };
    });

    const shippingCost = toIdrInt(params.shippingByShop.get(shopId) ?? 0, 'EXACT');
    const adminFee = computePlatformCommission(shopSubtotal, params.commissionRatePercent);
    const netPayout = shopSubtotal.plus(shippingCost).minus(adminFee);
    const buyerPaidAmount = Decimal.max(0, shopSubtotal.plus(shippingCost).minus(shopDiscount));
    if (shopDiscount.gt(shopSubtotal)) {
      throw new RangeError(`Voucher discount exceeds item subtotal for shop ${shopId}`);
    }

    shopTotals.set(shopId, {
      subtotal: shopSubtotal,
      shippingCost,
      adminFee,
      discountAmount: shopDiscount,
      netPayout,
      buyerPaidAmount,
      itemDiscounts,
    });
    subtotal = subtotal.plus(shopSubtotal);
    totalShippingCost = totalShippingCost.plus(shippingCost);
    totalAdminFee = totalAdminFee.plus(adminFee);
    discountAmount = discountAmount.plus(shopDiscount);
    accountingShops.push({
      subtotal: shopSubtotal,
      shippingCost,
      adminFeeAmount: adminFee,
      discountAmount: shopDiscount,
      netPayout,
      buyerPaidAmount,
      items: accountingItems,
    });
  }

  const totalAmount = Decimal.max(0, subtotal.plus(totalShippingCost).minus(discountAmount));
  assertOrderAccountingInvariants({
    shops: accountingShops,
    parent: {
      subtotal,
      totalShippingCost,
      totalAdminFee,
      discountAmount,
      totalAmount,
    },
  });

  return {
    subtotal,
    totalShippingCost,
    totalAdminFee,
    discountAmount,
    totalAmount,
    shopTotals,
  };
}
