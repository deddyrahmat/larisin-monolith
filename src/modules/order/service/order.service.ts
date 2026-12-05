import { Injectable, Inject } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { CartService } from './cart.service.js';
import { CreateOrderDto, UpdateOrderStatusDto } from '../dto/order.dto.js';
import { USER_CONTRACT } from '../../user/contract/user.contract.js';
import type { IUserContract } from '../../user/contract/user.contract.js';
import { PRODUCT_CONTRACT } from '../../product-catalog/contract/product.contract.js';
import type { IProductContract } from '../../product-catalog/contract/product.contract.js';
import { ShippingGatewayClient } from './shipping-gateway.client.js';
import { OrderPrismaService } from '../repository/order-prisma.service.js';
import { createPaginationMeta } from '../../../core/utils/pagination.js';
import {
  BadRequestAppException,
  ConflictAppException,
  NotFoundAppException,
} from '../../../core/exceptions/app.exception.js';
import { ErrorCode } from '../../../core/exceptions/error-codes.js';

interface OrderCreatedEvent {
  orderId: string;
  userId: string;
  totalAmount: number;
  items: Array<{
    productId: string;
    quantity: number;
    price: number;
  }>;
  createdAt: Date;
}

@Injectable()
export class OrderService {
  constructor(
    private readonly prisma: OrderPrismaService,
    private readonly cartService: CartService,
    @Inject(USER_CONTRACT) private readonly userContract: IUserContract,
    @Inject(PRODUCT_CONTRACT)
    private readonly productContract: IProductContract,
    private readonly shippingGatewayClient: ShippingGatewayClient,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  async createOrderFromCart(userId: string, createOrderDto: CreateOrderDto) {
    // Get user's cart
    const cart = await this.cartService.getCartByUserId(userId);

    if (!cart.items || cart.items.length === 0) {
      throw new BadRequestAppException('Cart is empty', ErrorCode.CART_EMPTY, {
        userId,
      });
    }

    // Fetch user data via UserServiceClient (gRPC → HTTP fallback)
    const userData = await this.userContract.getUserById(userId);
    if (!userData) {
      throw new NotFoundAppException(
        'User not found',
        ErrorCode.USER_NOT_FOUND,
        { userId },
      );
    }

    // Fetch user's default address
    let addressData;
    try {
      addressData = await this.userContract.getUserDefaultAddress(userId);
    } catch {
      throw new BadRequestAppException(
        'Unable to fetch shipping address. Please set a default address.',
        ErrorCode.BAD_REQUEST,
        { userId },
      );
    }

    // Validasi stok semua produk (synchronous, cegah overselling)
    const products: any[] = [];
    let subtotal = 0;

    for (const cartItem of cart.items) {
      const product = await this.productContract.getProductById(
        cartItem.productId,
      );

      if (!product || !product.isActive) {
        throw new ConflictAppException(
          `Product ${cartItem.productId} is no longer available`,
          ErrorCode.PRODUCT_NOT_FOUND,
          { productId: cartItem.productId },
        );
      }

      const stockCheck = await this.productContract.checkStockAvailability(
        cartItem.productId,
        cartItem.quantity,
      );

      if (!stockCheck) {
        throw new ConflictAppException(
          `Product ${product.name} has insufficient stock`,
          ErrorCode.UNPROCESSABLE_ENTITY,
          { productId: cartItem.productId, requestedQuantity: cartItem.quantity },
        );
      }

      products.push({ ...product, cartQuantity: cartItem.quantity });
      subtotal += product.price * cartItem.quantity;
    }

    // Hitung ongkir via ShippingGateway
    const shippingResponse = await this.shippingGatewayClient.getShippingCost({
      origin: '501',
      destination: addressData.city?.toString() || '501',
      weight: 1000,
      courier: createOrderDto.shippingCourier.toLowerCase(),
    });

    if (!shippingResponse.costs || shippingResponse.costs.length === 0) {
      throw new BadRequestAppException(
        'Shipping method not available',
        ErrorCode.BAD_REQUEST,
        { courier: createOrderDto.shippingCourier },
      );
    }

    const shippingCost = shippingResponse.costs[0].cost[0].value;
    const shippingEstimate = shippingResponse.costs[0].cost[0].etd;

    // Hitung pajak (10%)
    const taxAmount = subtotal * 0.1;
    const totalAmount = subtotal + shippingCost + taxAmount;

    // P0-5: Synchronous atomic stock reservation (anti-TOCTOU / anti-overselling)
    const reservationItems = products.map((product) => ({
      productId: product.id,
      quantity: product.cartQuantity,
    }));
    const reservation = await this.productContract.reserveStockAtomic(
      reservationItems,
      'checkout_legacy_order',
    );
    if (!reservation.reserved) {
      throw new ConflictAppException(
        'Stok produk tidak mencukupi atau produk sedang tidak tersedia.',
        ErrorCode.UNPROCESSABLE_ENTITY,
        reservation.failedItem,
      );
    }

    // Buat order (legacy Order model) dengan kompensasi rollback stok bila gagal
    let order: any;
    let orderItems: any[];
    try {
      order = await this.prisma.order.create({
        data: {
          userId,
          customerName: userData.name,
          customerEmail: userData.email,
          shippingAddressId: addressData.id,
          shippingAddressStreet: addressData.street,
          shippingAddressCity: addressData.city,
          shippingAddressProvince: addressData.province,
          shippingAddressPostalCode: addressData.postalCode,
          shippingAddressPhone: addressData.phoneNumber,
          shippingCost,
          shippingCourier: createOrderDto.shippingCourier,
          shippingEstimate,
          subtotal,
          taxAmount,
          totalAmount,
          status: 'PENDING',
          paymentStatus: 'UNPAID',
        },
      });

      // Buat order items
      orderItems = await Promise.all(
        products.map((product) =>
          this.prisma.orderItem.create({
            data: {
              orderId: order.id,
              productId: product.id,
              productName: product.name,
              price: product.price,
              quantity: product.cartQuantity,
              subtotal: product.price * product.cartQuantity,
            },
          }),
        ),
      );
    } catch (orderErr) {
      await this.productContract
        .releaseStockAtomic(reservationItems, 'checkout_legacy_order_rollback')
        .catch(() => undefined);
      throw orderErr;
    }

    // Kosongkan keranjang setelah order berhasil dibuat
    await this.cartService.clearCart(userId);

    // Publish event Kafka order.created (opsional, untuk logging/notifikasi)
    const event: OrderCreatedEvent = {
      orderId: order.id,
      userId,
      totalAmount,
      items: products.map((p) => ({
        productId: p.id,
        quantity: p.cartQuantity,
        price: p.price,
      })),
      createdAt: order.createdAt,
    };

    this.eventEmitter.emit('order.created', event);

    return { ...order, items: orderItems };
  }

  async getOrderById(userId: string, orderId: string) {
    const order = await this.prisma.order.findFirst({
      where: { id: orderId, userId },
      include: { items: true },
    });

    if (!order) {
      throw new NotFoundAppException(
        'Order not found',
        ErrorCode.ORDER_NOT_FOUND,
        { orderId },
      );
    }

    return order;
  }

  async getUserOrders(userId: string, limit: number = 10, offset: number = 0) {
    const orders = await this.prisma.order.findMany({
      where: { userId },
      include: { items: true },
      orderBy: { createdAt: 'desc' },
      take: limit,
      skip: offset,
    });

    const total = await this.prisma.order.count({ where: { userId } });
    const page = Math.floor(offset / limit) + 1;

    return {
      data: orders,
      meta: createPaginationMeta(total, page, limit),
    };
  }

  async updateOrderStatus(
    userId: string,
    orderId: string,
    updateOrderStatusDto: UpdateOrderStatusDto,
  ) {
    await this.getOrderById(userId, orderId);

    return await this.prisma.order.update({
      where: { id: orderId },
      data: { status: updateOrderStatusDto.status as any },
      include: { items: true },
    });
  }

  async updatePaymentStatus(orderId: string, paymentStatus: string) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
    });

    if (!order) {
      throw new NotFoundAppException(
        'Order not found',
        ErrorCode.ORDER_NOT_FOUND,
        { orderId },
      );
    }

    const updatedOrder = await this.prisma.order.update({
      where: { id: orderId },
      data: { paymentStatus: paymentStatus as any },
      include: { items: true },
    });

    if (paymentStatus === 'PAID') {
      this.eventEmitter.emit('order.processing', {
        orderId,
        userId: order.userId,
        status: 'PROCESSING',
      });
    }

    return updatedOrder;
  }

  async cancelOrder(userId: string, orderId: string) {
    const order = await this.getOrderById(userId, orderId);

    if (order.paymentStatus === 'PAID') {
      throw new ConflictAppException(
        'Cannot cancel order that has already been paid',
        ErrorCode.CONFLICT,
        { orderId },
      );
    }

    return await this.prisma.order.update({
      where: { id: orderId },
      data: { status: 'CANCELLED' },
      include: { items: true },
    });
  }

  async handlePaymentSuccess(event: any) {
    const { orderId } = event;
    return await this.updatePaymentStatus(orderId, 'PAID');
  }
}
