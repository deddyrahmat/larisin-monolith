import { Decimal } from 'decimal.js';
import { computeDiscountedUnitPrice, toIdrNumber } from '../../../core/domain/idr-money.policy.js';

export const CART_MAX_UNIQUE_ITEMS = 100;

const ACTIVE_SHOP_STATUSES = new Set(['ACTIVE_BASIC', 'ACTIVE_VERIFIED']);

export type CartItemAvailabilityStatus =
  | 'AVAILABLE'
  | 'INSUFFICIENT_STOCK'
  | 'OUT_OF_STOCK'
  | 'PRODUCT_INACTIVE'
  | 'PRODUCT_DELETED'
  | 'SHOP_UNAVAILABLE'
  | 'VARIANT_UNAVAILABLE';

export type CartItemSection = 'ACTIVE' | 'UNAVAILABLE';
export type CartItemPriceDirection = 'UNCHANGED' | 'INCREASED' | 'DECREASED';

export interface CartVariantLike {
  id: string;
  name?: string | null;
  color?: string | null;
  size?: string | null;
  sku?: string | null;
  stock: number;
  priceOffset?: unknown;
}

export interface CartProductLike {
  id: string;
  name?: string | null;
  slug?: string | null;
  price: unknown;
  discountPercent?: number | null;
  stock: number;
  isActive?: boolean;
  deletedAt?: Date | string | null;
  shopId?: string | null;
  shopName?: string | null;
  weight?: unknown;
  categoryId?: string | null;
  category?: { id?: string | null; name?: string | null; slug?: string | null } | null;
  images?: Array<{ url?: string | null }> | null;
  variants?: CartVariantLike[] | null;
}

export interface CartShopLike {
  id?: string;
  name?: string | null;
  status?: string | null;
}

export interface CartAvailabilityResult {
  availabilityStatus: CartItemAvailabilityStatus;
  section: CartItemSection;
  isPurchasable: boolean;
  availableStock: number;
  unavailableReason: string | null;
  matchedVariant: CartVariantLike | null;
}

export function normalizeVariantKey(variantId?: string | null): string {
  return variantId?.trim() || '';
}

export function isShopActiveForCart(shop?: CartShopLike | null): boolean {
  return Boolean(shop?.status && ACTIVE_SHOP_STATUSES.has(shop.status));
}

export function resolveVariantLabel(variant?: CartVariantLike | null): string | null {
  if (!variant) return null;
  const name = variant.name?.trim();
  if (name) return name;
  const attributes = [variant.color?.trim(), variant.size?.trim()].filter(Boolean);
  if (attributes.length > 0) return attributes.join(', ');
  return variant.sku?.trim() || null;
}

function normalizeStock(stock: number): number {
  return Number.isFinite(stock) ? Math.max(0, Math.floor(stock)) : 0;
}

export function resolveEffectiveStock(
  productStock: number,
  matchedVariant?: Pick<CartVariantLike, 'stock'> | null,
): number {
  const safeProductStock = normalizeStock(productStock);
  return matchedVariant
    ? Math.min(safeProductStock, normalizeStock(matchedVariant.stock))
    : safeProductStock;
}

export function normalizeMoneyInput(value: unknown, fieldName: string): number | string {
  if (typeof value === 'number' || typeof value === 'string') return value;
  if (
    Decimal.isDecimal(value) ||
    (value !== null &&
      typeof value === 'object' &&
      typeof (value as { toFixed?: unknown }).toFixed === 'function' &&
      typeof (value as { toString?: unknown }).toString === 'function')
  ) {
    return (value as { toString(): string }).toString();
  }
  throw new RangeError(`${fieldName} must be a finite numeric value`);
}

export function resolveCanonicalUnitPrice(
  product: Pick<CartProductLike, 'price' | 'discountPercent'>,
  matchedVariant?: Pick<CartVariantLike, 'priceOffset'> | null,
): number {
  const productPrice = toIdrNumber(normalizeMoneyInput(product.price, 'product.price'), 'HALF_UP');
  const priceOffset =
    matchedVariant?.priceOffset == null
      ? 0
      : toIdrNumber(normalizeMoneyInput(matchedVariant.priceOffset, 'variant.priceOffset'), 'HALF_UP');
  const basePrice = Math.max(0, productPrice + priceOffset);
  if (!Number.isSafeInteger(basePrice)) {
    throw new RangeError('Product price exceeds JavaScript safe integer range');
  }
  return computeDiscountedUnitPrice(basePrice, product.discountPercent ?? 0).toNumber();
}

export function evaluateCartPriceChange(
  addedPrice: number,
  currentUnitPrice: number,
  hasLiveProduct: boolean,
): {
  unitPrice: number;
  addedPrice: number;
  priceDelta: number;
  priceDirection: CartItemPriceDirection;
  priceChanged: boolean;
} {
  const safeAddedPrice = toIdrNumber(addedPrice, 'HALF_UP');
  const unitPrice = toIdrNumber(currentUnitPrice, 'HALF_UP');
  const priceDelta = hasLiveProduct ? unitPrice - safeAddedPrice : 0;
  const priceDirection: CartItemPriceDirection =
    priceDelta > 0 ? 'INCREASED' : priceDelta < 0 ? 'DECREASED' : 'UNCHANGED';
  return {
    unitPrice,
    addedPrice: safeAddedPrice,
    priceDelta,
    priceDirection,
    priceChanged: priceDirection !== 'UNCHANGED',
  };
}

export function evaluateCartItemAvailability(input: {
  quantity: number;
  variantId?: string | null;
  product: CartProductLike | null | undefined;
  shop: CartShopLike | null | undefined;
}): CartAvailabilityResult {
  const { product, shop } = input;
  const variantId = normalizeVariantKey(input.variantId);
  let availabilityStatus: CartItemAvailabilityStatus;
  let unavailableReason: string | null = null;
  let availableStock = 0;
  let matchedVariant: CartVariantLike | null = null;

  if (!product || product.deletedAt) {
    availabilityStatus = 'PRODUCT_DELETED';
    unavailableReason = 'Produk sudah dihapus oleh penjual';
  } else if (!product.isActive) {
    availabilityStatus = 'PRODUCT_INACTIVE';
    unavailableReason = 'Produk sedang tidak aktif';
  } else if (!isShopActiveForCart(shop)) {
    availabilityStatus = 'SHOP_UNAVAILABLE';
    unavailableReason = 'Toko sedang tidak aktif atau ditangguhkan';
  } else {
    const variants = product.variants ?? [];
    if (variantId) {
      matchedVariant = variants.find((variant) => variant.id === variantId) ?? null;
    }

    if (
      (variantId && !matchedVariant) ||
      (!variantId && variants.length > 0)
    ) {
      availabilityStatus = 'VARIANT_UNAVAILABLE';
      unavailableReason = 'Varian produk sudah tidak tersedia';
    } else {
      availableStock = resolveEffectiveStock(product.stock, matchedVariant);
      if (availableStock <= 0) {
        availabilityStatus = 'OUT_OF_STOCK';
        unavailableReason = 'Stok produk sedang habis';
      } else if (input.quantity > availableStock) {
        availabilityStatus = 'INSUFFICIENT_STOCK';
        unavailableReason = `Stok tersisa ${availableStock} unit`;
      } else {
        availabilityStatus = 'AVAILABLE';
      }
    }
  }

  const isPurchasable = availabilityStatus === 'AVAILABLE';
  return {
    availabilityStatus,
    section:
      availabilityStatus === 'AVAILABLE' || availabilityStatus === 'INSUFFICIENT_STOCK'
        ? 'ACTIVE'
        : 'UNAVAILABLE',
    isPurchasable,
    availableStock,
    unavailableReason,
    matchedVariant,
  };
}
