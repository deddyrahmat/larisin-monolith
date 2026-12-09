import { Inject, Injectable } from '@nestjs/common';
import { CreateCartItemDto, UpdateCartItemDto } from '../dto/cart.dto.js';
import { PRODUCT_CONTRACT } from '../../product-catalog/contract/product.contract.js';
import type { IProductContract } from '../../product-catalog/contract/product.contract.js';
import { VENDOR_CONTRACT } from '../../vendor/contract/vendor.contract.js';
import type { IVendorContract } from '../../vendor/contract/vendor.contract.js';
import { OrderPrismaService } from '../repository/order-prisma.service.js';
import {
  BadRequestAppException,
  ConflictAppException,
  NotFoundAppException,
} from '../../../core/exceptions/app.exception.js';
import { ErrorCode } from '../../../core/exceptions/error-codes.js';
import {
  CART_MAX_UNIQUE_ITEMS,
  evaluateCartItemAvailability,
  isShopActiveForCart,
  normalizeVariantKey,
  resolveCanonicalUnitPrice,
  resolveEffectiveStock,
  resolveVariantLabel,
  type CartProductLike,
  type CartShopLike,
} from '../domain/cart-availability.policy.js';
import {
  buildCartSummary,
  toPresentedCart,
  toPresentedCartItem,
} from '../presenter/cart.presenter.js';

function isPrismaErrorCode(error: unknown, code: string): boolean {
  return Boolean(
    error &&
      typeof error === 'object' &&
      'code' in error &&
      error.code === code,
  );
}

@Injectable()
export class CartService {
  constructor(
    private readonly prisma: OrderPrismaService,
    @Inject(PRODUCT_CONTRACT)
    private readonly productContract: IProductContract,
    @Inject(VENDOR_CONTRACT)
    private readonly vendorContract: IVendorContract,
  ) {}

  private async ensureUserCartWithItems(userId: string) {
    const include = { items: { orderBy: { createdAt: 'desc' as const } } };
    try {
      return await this.prisma.cart.upsert({
        where: { userId },
        create: { userId },
        update: {},
        include,
      });
    } catch (error) {
      if (isPrismaErrorCode(error, 'P2002')) {
        const cart = await this.prisma.cart.findUnique({ where: { userId }, include });
        if (cart) return cart;
      }
      throw error;
    }
  }

  async getCartByUserId(userId: string) {
    const cart = await this.ensureUserCartWithItems(userId);

    if (cart.items.length === 0) {
      return toPresentedCart(cart, new Map(), new Map());
    }

    const productIds = Array.from(new Set(cart.items.map((item) => item.productId)));
    const shopIds = Array.from(new Set(cart.items.map((item) => item.shopId)));
    const [productMap, shopMap] = await Promise.all([
      this.productContract.getProductsBatch(productIds),
      this.vendorContract.getShopsDetailsBatch(shopIds),
    ]);

    return toPresentedCart(cart, productMap, shopMap);
  }

  async addItemToCart(userId: string, dto: CreateCartItemDto) {
    const product = (await this.productContract.getProductById(
      dto.productId,
    )) as CartProductLike | null;
    if (!product || product.deletedAt || !product.isActive) {
      throw new BadRequestAppException(
        'Produk sudah tidak tersedia atau sedang dinonaktifkan',
        ErrorCode.CART_PRODUCT_UNAVAILABLE,
        {
          productId: dto.productId,
          reason: !product || product.deletedAt ? 'PRODUCT_DELETED' : 'PRODUCT_INACTIVE',
        },
      );
    }

    const canonicalShopId = product.shopId?.trim() || '';
    if (!canonicalShopId || (dto.shopId?.trim() && dto.shopId.trim() !== canonicalShopId)) {
      throw new BadRequestAppException(
        'Toko produk tidak valid',
        ErrorCode.BAD_REQUEST,
        { productId: dto.productId },
      );
    }
    const shop = (await this.vendorContract.getShopDetails(
      canonicalShopId,
    )) as CartShopLike | null;
    if (!isShopActiveForCart(shop)) {
      throw new BadRequestAppException(
        'Toko sedang tidak aktif sehingga produk tidak dapat ditambahkan',
        ErrorCode.CART_SHOP_UNAVAILABLE,
        { productId: dto.productId, shopId: canonicalShopId, shopStatus: shop?.status ?? null },
      );
    }

    const variantId = normalizeVariantKey(dto.variantId) || null;
    const variants = product.variants ?? [];
    if (variants.length > 0 && !variantId) {
      throw new BadRequestAppException(
        'Silakan pilih varian produk terlebih dahulu',
        ErrorCode.CART_VARIANT_REQUIRED,
        { productId: dto.productId },
      );
    }
    const matchedVariant = variantId
      ? variants.find((variant) => variant.id === variantId) ?? null
      : null;
    if (variantId && !matchedVariant) {
      throw new BadRequestAppException(
        'Varian produk yang dipilih sudah tidak tersedia',
        ErrorCode.CART_VARIANT_UNAVAILABLE,
        { productId: dto.productId, variantId },
      );
    }

    const availableStock = resolveEffectiveStock(product.stock, matchedVariant);
    if (availableStock <= 0) {
      throw new BadRequestAppException(
        'Stok produk sedang habis',
        ErrorCode.CART_OUT_OF_STOCK,
        {
          productId: dto.productId,
          variantId,
          availableStock: 0,
          requestedQuantity: dto.quantity,
          existingQuantity: 0,
        },
      );
    }

    const canonicalUnitPrice = resolveCanonicalUnitPrice(product, matchedVariant);
    const variantKey = normalizeVariantKey(variantId);
    const variantName = resolveVariantLabel(matchedVariant);
    const imageUrl = product.images?.[0]?.url ?? null;
    const categoryId = product.categoryId || product.category?.id || null;
    const snapshot = {
      productNameSnapshot: product.name ?? null,
      productSlugSnapshot: product.slug ?? null,
      productImageSnapshot: imageUrl,
      shopNameSnapshot: shop?.name ?? product.shopName ?? null,
      categoryIdSnapshot: categoryId,
      categorySlugSnapshot: product.category?.slug ?? null,
      categoryNameSnapshot: product.category?.name ?? null,
    };

    for (let attempt = 0; ; attempt += 1) {
      try {
        const savedItem = await this.prisma.$transaction(
          async (tx) => {
            const cart = await tx.cart.upsert({
              where: { userId },
              create: { userId },
              update: {},
            });
            const uniqueWhere = {
              cartId_productId_shopId_variantKey: {
                cartId: cart.id,
                productId: dto.productId,
                shopId: canonicalShopId,
                variantKey,
              },
            };
            const existingItem = await tx.cartItem.findUnique({ where: uniqueWhere });
            if (!existingItem) {
              const currentCount = await tx.cartItem.count({ where: { cartId: cart.id } });
              if (currentCount >= CART_MAX_UNIQUE_ITEMS) {
                throw new ConflictAppException(
                  'Keranjang sudah penuh (maksimal 100 produk berbeda). Hapus beberapa item terlebih dahulu.',
                  ErrorCode.CART_LIMIT_REACHED,
                  { limit: CART_MAX_UNIQUE_ITEMS, currentCount },
                );
              }
            }

            const existingQuantity = existingItem?.quantity ?? 0;
            const targetQuantity = existingQuantity + dto.quantity;
            if (targetQuantity > availableStock) {
              throw new BadRequestAppException(
                existingQuantity > 0
                  ? `Jumlah produk melebihi stok tersedia (${availableStock} unit, termasuk ${existingQuantity} di keranjang)`
                  : `Stok produk hanya tersisa ${availableStock} unit`,
                ErrorCode.CART_INSUFFICIENT_STOCK,
                {
                  productId: dto.productId,
                  variantId,
                  availableStock,
                  requestedQuantity: targetQuantity,
                  existingQuantity,
                },
              );
            }

            return tx.cartItem.upsert({
              where: uniqueWhere,
              create: {
                cartId: cart.id,
                productId: dto.productId,
                shopId: canonicalShopId,
                variantId,
                variantName,
                variantKey,
                quantity: targetQuantity,
                price: canonicalUnitPrice,
                ...snapshot,
              },
              update: {
                quantity: targetQuantity,
                price: canonicalUnitPrice,
                variantId,
                variantName,
                ...snapshot,
              },
            });
          },
          { isolationLevel: 'Serializable' },
        );
        return toPresentedCartItem(savedItem, product, shop);
      } catch (error) {
        const retryable =
          isPrismaErrorCode(error, 'P2002') || isPrismaErrorCode(error, 'P2034');
        if (!retryable || attempt >= 2) throw error;
      }
    }
  }

  async updateCartItem(
    userId: string,
    cartItemId: string,
    updateCartItemDto: UpdateCartItemDto,
  ) {
    const cartItem = await this.prisma.cartItem.findFirst({
      where: { id: cartItemId, cart: { userId } },
    });
    if (!cartItem) {
      throw new NotFoundAppException(
        'Item keranjang tidak ditemukan',
        ErrorCode.NOT_FOUND,
        { cartItemId },
      );
    }

    const product = (await this.productContract.getProductById(
      cartItem.productId,
    )) as CartProductLike | null;
    const shopId = product?.shopId || cartItem.shopId;
    const shop = (await this.vendorContract.getShopDetails(shopId)) as CartShopLike | null;
    const availability = evaluateCartItemAvailability({
      quantity: updateCartItemDto.quantity,
      variantId: cartItem.variantId,
      product,
      shop,
    });

    if (availability.availabilityStatus === 'PRODUCT_DELETED' || availability.availabilityStatus === 'PRODUCT_INACTIVE') {
      throw new BadRequestAppException(
        'Produk sudah tidak tersedia atau sedang dinonaktifkan',
        ErrorCode.CART_PRODUCT_UNAVAILABLE,
        { productId: cartItem.productId, reason: availability.availabilityStatus },
      );
    }
    if (availability.availabilityStatus === 'SHOP_UNAVAILABLE') {
      throw new BadRequestAppException(
        'Toko sedang tidak aktif sehingga produk tidak dapat diubah',
        ErrorCode.CART_SHOP_UNAVAILABLE,
        { productId: cartItem.productId, shopId, shopStatus: shop?.status ?? null },
      );
    }
    if (availability.availabilityStatus === 'VARIANT_UNAVAILABLE') {
      throw new BadRequestAppException(
        'Varian produk yang dipilih sudah tidak tersedia',
        ErrorCode.CART_VARIANT_UNAVAILABLE,
        { productId: cartItem.productId, variantId: cartItem.variantId },
      );
    }
    if (availability.availabilityStatus === 'OUT_OF_STOCK') {
      throw new BadRequestAppException(
        'Stok produk sedang habis',
        ErrorCode.CART_OUT_OF_STOCK,
        {
          cartItemId,
          productId: cartItem.productId,
          variantId: cartItem.variantId,
          availableStock: 0,
          requestedQuantity: updateCartItemDto.quantity,
        },
      );
    }
    if (availability.availabilityStatus === 'INSUFFICIENT_STOCK') {
      throw new BadRequestAppException(
        `Stok produk hanya tersisa ${availability.availableStock} unit`,
        ErrorCode.CART_INSUFFICIENT_STOCK,
        {
          cartItemId,
          productId: cartItem.productId,
          variantId: cartItem.variantId,
          availableStock: availability.availableStock,
          requestedQuantity: updateCartItemDto.quantity,
        },
      );
    }

    const updated = await this.prisma.cartItem.update({
      where: { id: cartItemId },
      data: { quantity: updateCartItemDto.quantity },
    });
    return toPresentedCartItem(updated, product, shop);
  }

  async removeUnavailableItems(userId: string) {
    const cart = await this.getCartByUserId(userId);
    const unavailableIds = cart.items
      .filter((item) => item.section === 'UNAVAILABLE')
      .map((item) => item.id);

    if (unavailableIds.length === 0) {
      return { deletedCount: 0, deletedItemIds: [], cart };
    }

    const deleted = await this.prisma.cartItem.deleteMany({
      where: { id: { in: unavailableIds }, cart: { userId } },
    });

    if (deleted.count !== unavailableIds.length) {
      const updatedCart = await this.getCartByUserId(userId);
      return {
        deletedCount: deleted.count,
        deletedItemIds: unavailableIds,
        cart: updatedCart,
      };
    }

    const unavailableSet = new Set(unavailableIds);
    const remainingItems = cart.items.filter((item) => !unavailableSet.has(item.id));
    return {
      deletedCount: deleted.count,
      deletedItemIds: unavailableIds,
      cart: {
        ...cart,
        items: remainingItems,
        summary: buildCartSummary(remainingItems),
      },
    };
  }

  async removeCartItem(userId: string, cartItemId: string) {
    const cartItem = await this.prisma.cartItem.findFirst({
      where: { id: cartItemId, cart: { userId } },
    });
    if (!cartItem) {
      throw new NotFoundAppException(
        'Item keranjang tidak ditemukan',
        ErrorCode.NOT_FOUND,
        { cartItemId },
      );
    }
    return this.prisma.cartItem.delete({ where: { id: cartItemId } });
  }

  async clearCart(userId: string) {
    const cart = await this.prisma.cart.findUnique({
      where: { userId },
      select: { id: true },
    });
    if (!cart) return { count: 0 };
    return this.prisma.cartItem.deleteMany({ where: { cartId: cart.id } });
  }
}
