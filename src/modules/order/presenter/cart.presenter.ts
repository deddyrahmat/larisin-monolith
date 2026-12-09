import { toIdrNumber } from '../../../core/domain/idr-money.policy.js';
import {
  evaluateCartItemAvailability,
  evaluateCartPriceChange,
  normalizeMoneyInput,
  resolveCanonicalUnitPrice,
  resolveVariantLabel,
  type CartProductLike,
  type CartShopLike,
} from '../domain/cart-availability.policy.js';

interface CartItemRecord {
  id: string;
  cartId: string;
  productId: string;
  shopId: string;
  variantId?: string | null;
  variantName?: string | null;
  quantity: number;
  price: unknown;
  productNameSnapshot?: string | null;
  productSlugSnapshot?: string | null;
  productImageSnapshot?: string | null;
  shopNameSnapshot?: string | null;
  categoryIdSnapshot?: string | null;
  categorySlugSnapshot?: string | null;
  categoryNameSnapshot?: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface PresentedCartItem {
  id: string;
  cartId: string;
  productId: string;
  shopId: string;
  shopName: string;
  variantId: string | null;
  variantName: string | null;
  quantity: number;
  price: number;
  unitPrice: number;
  addedPrice: number;
  priceDelta: number;
  priceDirection: 'UNCHANGED' | 'INCREASED' | 'DECREASED';
  priceChanged: boolean;
  availableStock: number;
  availabilityStatus: ReturnType<typeof evaluateCartItemAvailability>['availabilityStatus'];
  section: ReturnType<typeof evaluateCartItemAvailability>['section'];
  isPurchasable: boolean;
  unavailableReason: string | null;
  productName: string;
  productSlug: string | null;
  productImage: string | null;
  weight: number;
  categoryId: string | null;
  categorySlug: string | null;
  categoryName: string | null;
  createdAt: Date;
  updatedAt: Date;
  product: CartProductLike | null;
}

export interface CartSummary {
  totalItemCount: number;
  activeItemCount: number;
  purchasableItemCount: number;
  insufficientStockCount: number;
  unavailableItemCount: number;
  priceChangedCount: number;
}

export function toPresentedCartItem(
  item: CartItemRecord,
  product: CartProductLike | null | undefined,
  shop: CartShopLike | null | undefined,
): PresentedCartItem {
  const availability = evaluateCartItemAvailability({
    quantity: item.quantity,
    variantId: item.variantId,
    product,
    shop,
  });
  const liveProduct = product ?? null;
  const itemPriceInput = normalizeMoneyInput(item.price, 'cartItem.price');
  const currentUnitPrice = liveProduct
    ? resolveCanonicalUnitPrice(liveProduct, availability.matchedVariant)
    : toIdrNumber(itemPriceInput, 'HALF_UP');
  const price = evaluateCartPriceChange(
    toIdrNumber(itemPriceInput, 'HALF_UP'),
    currentUnitPrice,
    Boolean(liveProduct),
  );
  const weight = Number(liveProduct?.weight);
  const categoryId =
    liveProduct?.categoryId ||
    liveProduct?.category?.id ||
    item.categoryIdSnapshot ||
    null;

  return {
    id: item.id,
    cartId: item.cartId,
    productId: item.productId,
    shopId: item.shopId,
    shopName:
      shop?.name ||
      liveProduct?.shopName ||
      item.shopNameSnapshot ||
      'Toko Mitra',
    variantId: item.variantId ?? null,
    variantName:
      resolveVariantLabel(availability.matchedVariant) ||
      item.variantName ||
      null,
    quantity: item.quantity,
    price: price.unitPrice,
    ...price,
    availableStock: availability.availableStock,
    availabilityStatus: availability.availabilityStatus,
    section: availability.section,
    isPurchasable: availability.isPurchasable,
    unavailableReason: availability.unavailableReason,
    productName:
      liveProduct?.name || item.productNameSnapshot || 'Produk Tidak Tersedia',
    productSlug: liveProduct?.slug || item.productSlugSnapshot || null,
    productImage:
      liveProduct?.images?.[0]?.url ||
      item.productImageSnapshot ||
      null,
    weight: Number.isFinite(weight) && weight > 0 ? weight : 300,
    categoryId,
    categorySlug:
      liveProduct?.category?.slug || item.categorySlugSnapshot || null,
    categoryName:
      liveProduct?.category?.name || item.categoryNameSnapshot || null,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
    product: liveProduct,
  };
}

export function buildCartSummary(items: PresentedCartItem[]): CartSummary {
  return items.reduce<CartSummary>(
    (summary, item) => {
      summary.totalItemCount += 1;
      if (item.section === 'ACTIVE') summary.activeItemCount += 1;
      if (item.isPurchasable) summary.purchasableItemCount += 1;
      if (item.availabilityStatus === 'INSUFFICIENT_STOCK') {
        summary.insufficientStockCount += 1;
      }
      if (item.section === 'UNAVAILABLE') summary.unavailableItemCount += 1;
      if (item.priceChanged && item.section === 'ACTIVE') {
        summary.priceChangedCount += 1;
      }
      return summary;
    },
    {
      totalItemCount: 0,
      activeItemCount: 0,
      purchasableItemCount: 0,
      insufficientStockCount: 0,
      unavailableItemCount: 0,
      priceChangedCount: 0,
    },
  );
}

export function toPresentedCart(
  cart: {
    id: string;
    userId: string;
    createdAt: Date;
    updatedAt: Date;
    items: CartItemRecord[];
  },
  productMap: Map<string, CartProductLike>,
  shopMap: Map<string, CartShopLike>,
) {
  const items = cart.items.map((item) =>
    toPresentedCartItem(
      item,
      productMap.get(item.productId),
      shopMap.get(item.shopId),
    ),
  );
  return {
    id: cart.id,
    userId: cart.userId,
    createdAt: cart.createdAt,
    updatedAt: cart.updatedAt,
    summary: buildCartSummary(items),
    items,
  };
}
