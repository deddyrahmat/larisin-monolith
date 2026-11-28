import { Injectable, Inject } from '@nestjs/common';
import { CreateCartItemDto, UpdateCartItemDto } from '../dto/cart.dto.js';
import { PRODUCT_CONTRACT } from '../../product-catalog/contract/product.contract.js';
import type { IProductContract } from '../../product-catalog/contract/product.contract.js';
import { OrderPrismaService } from '../repository/order-prisma.service.js';
import {
  BadRequestAppException,
  NotFoundAppException,
} from '../../../core/exceptions/app.exception.js';
import { ErrorCode } from '../../../core/exceptions/error-codes.js';

@Injectable()
export class CartService {
  constructor(
    private readonly prisma: OrderPrismaService,
    @Inject(PRODUCT_CONTRACT)
    private readonly productContract: IProductContract,
  ) {}

  async getCartByUserId(userId: string) {
    let cart = await this.prisma.cart.findFirst({
      where: { userId },
      include: { items: true },
    });

    if (!cart) {
      cart = await this.prisma.cart.create({
        data: { userId },
        include: { items: true },
      });
    }

    if (cart.items && cart.items.length > 0) {
      const productIds = cart.items.map(item => item.productId);
      const productMap = await this.productContract.getProductsBatch(productIds);
      
      const hydratedItems = cart.items.map(item => {
        const product = productMap.get(item.productId);
        return {
          ...item,
          product: product || null
        };
      });
      
      return {
        ...cart,
        items: hydratedItems
      };
    }

    return cart;
  }

  async addItemToCart(userId: string, createCartItemDto: CreateCartItemDto) {
    const { productId, shopId, quantity, price } = createCartItemDto;

    // Validasi stok via ProductServiceClient (synchronous, cegah overselling)
    const stockCheck = await this.productContract.checkStockAvailability(
      productId,
      quantity,
    );

    if (!stockCheck) {
      throw new BadRequestAppException(
        `Produk ${productId} tidak tersedia atau stok tidak mencukupi`,
        ErrorCode.BAD_REQUEST,
        { productId },
      );
    }

    // Get or create cart
    let cart = await this.prisma.cart.findFirst({ where: { userId } });
    if (!cart) {
      cart = await this.prisma.cart.create({ data: { userId } });
    }

    // Cek apakah item dari produk dan toko yang sama sudah ada di keranjang
    const existingItem = await this.prisma.cartItem.findFirst({
      where: { cartId: cart.id, productId, shopId },
    });

    if (existingItem) {
      // Update quantity saja
      return await this.prisma.cartItem.update({
        where: { id: existingItem.id },
        data: { quantity: existingItem.quantity + quantity },
      });
    }

    // Buat CartItem baru dengan shopId dan price (diperlukan untuk multi-vendor split order)
    return await this.prisma.cartItem.create({
      data: {
        cartId: cart.id,
        productId,
        shopId,
        quantity,
        price,
      },
    });
  }

  async updateCartItem(
    userId: string,
    cartItemId: string,
    updateCartItemDto: UpdateCartItemDto,
  ) {
    const cartItem = await this.prisma.cartItem.findFirst({
      where: { id: cartItemId, cart: { userId } },
      include: { cart: true },
    });

    if (!cartItem) {
      throw new NotFoundAppException(
        'Item keranjang tidak ditemukan',
        ErrorCode.NOT_FOUND,
        { cartItemId },
      );
    }

    // Validasi stok untuk quantity baru
    const stockCheck = await this.productContract.checkStockAvailability(
      cartItem.productId,
      updateCartItemDto.quantity,
    );

    if (!stockCheck) {
      throw new BadRequestAppException(
        'Stok produk tidak mencukupi',
        ErrorCode.BAD_REQUEST,
        { cartItemId: cartItem.id, productId: cartItem.productId },
      );
    }

    return await this.prisma.cartItem.update({
      where: { id: cartItemId },
      data: { quantity: updateCartItemDto.quantity },
    });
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

    return await this.prisma.cartItem.delete({ where: { id: cartItemId } });
  }

  async clearCart(userId: string) {
    const cart = await this.getCartByUserId(userId);
    return await this.prisma.cartItem.deleteMany({
      where: { cartId: cart.id },
    });
  }
}
