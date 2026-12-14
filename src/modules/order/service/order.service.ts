import { randomBytes } from 'node:crypto';
import {
  Injectable,
  Inject,
  Logger,
  Optional,
  forwardRef,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { CartService } from './cart.service.js';
import { CheckoutIdempotencyService } from './checkout-idempotency.service.js';
import { CreateOrderDto, UpdateOrderStatusDto } from '../dto/order.dto.js';
import { USER_CONTRACT } from '../../user/contract/user.contract.js';
import type { IUserContract } from '../../user/contract/user.contract.js';
import { PRODUCT_CONTRACT } from '../../product-catalog/contract/product.contract.js';
import type {
  IProductContract,
  StockReservationItem,
} from '../../product-catalog/contract/product.contract.js';
import { PAYMENT_CONTRACT } from '../../payment/contract/payment.contract.js';
import type { IPaymentContract } from '../../payment/contract/payment.contract.js';
import { ShippingGatewayClient } from './shipping-gateway.client.js';
import { OrderPrismaService } from '../repository/order-prisma.service.js';
import { createPaginationMeta } from '../../../core/utils/pagination.js';
import {
  BadRequestAppException,
  ConflictAppException,
  NotFoundAppException,
} from '../../../core/exceptions/app.exception.js';
import { ErrorCode } from '../../../core/exceptions/error-codes.js';
import {
  resolveCanonicalUnitPrice,
  resolveVariantLabel,
} from '../domain/cart-availability.policy.js';
import {
  resolveInitialReservationExpiresAt,
  resolveMaxActiveUnpaidPerUser,
} from '../domain/order-expiration.policy.js';
import { mapReservationFailureToErrorCode } from '../../product-catalog/domain/stock-reservation.policy.js';

interface OrderCreatedEvent {
  orderId: string;
  userId: string;
  totalAmount: number;
  items: Array<{
    productId: string;
    variantId?: string;
    variantName?: string;
    quantity: number;
    price: number;
  }>;
  createdAt: Date;
}

@Injectable()
export class OrderService {
  private readonly logger = new Logger(OrderService.name);

  constructor(
    private readonly prisma: OrderPrismaService,
    private readonly cartService: CartService,
    @Inject(USER_CONTRACT) private readonly userContract: IUserContract,
    @Inject(PRODUCT_CONTRACT)
    private readonly productContract: IProductContract,
    private readonly shippingGatewayClient: ShippingGatewayClient,
    private readonly eventEmitter: EventEmitter2,
    @Optional()
    @Inject(forwardRef(() => PAYMENT_CONTRACT))
    private readonly paymentContract?: IPaymentContract,
    @Optional()
    private readonly checkoutIdempotencyService?: CheckoutIdempotencyService,
  ) {}

  private generateOrderId(): string {
    return `c${randomBytes(12).toString('hex')}`;
  }

  async createOrderFromCart(
    userId: string,
    createOrderDto: CreateOrderDto,
    idempotencyKey?: string,
  ) {
    const executeCheckout = async () => {
      const now = new Date();
      const maxActiveUnpaid = resolveMaxActiveUnpaidPerUser();
      const [activeParentCount, activeLegacyCount] = await Promise.all([
        this.prisma.parentOrder.count({
          where: {
            userId,
            status: 'PENDING',
            paymentStatus: { in: ['UNPAID', 'PENDING'] },
            OR: [{ paymentExpiresAt: null }, { paymentExpiresAt: { gt: now } }],
          },
        }),
        this.prisma.order.count({
          where: {
            userId,
            status: 'PENDING',
            paymentStatus: { in: ['UNPAID', 'PENDING'] },
            OR: [{ paymentExpiresAt: null }, { paymentExpiresAt: { gt: now } }],
          },
        }),
      ]);
      const activeTotal = activeParentCount + activeLegacyCount;
      if (activeTotal >= maxActiveUnpaid) {
        throw new ConflictAppException(
          `Anda masih memiliki ${activeTotal} pesanan yang menunggu pembayaran. Selesaikan atau batalkan salah satu pesanan terlebih dahulu.`,
          ErrorCode.ORDER_UNPAID_LIMIT_EXCEEDED,
          {
            maxActiveUnpaidOrders: maxActiveUnpaid,
            activeOrderCount: activeTotal,
          },
        );
      }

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

      // Validasi produk, varian & harga kanonik
      const lineItems: Array<{
        productId: string;
        productName: string;
        productImage: string | null;
        variantId: string | null;
        variantName: string | null;
        price: number;
        quantity: number;
      }> = [];
      let subtotal = 0;

      for (const cartItem of cart.items) {
        const product = await this.productContract.getProductById(
          cartItem.productId,
        );

        if (!product || !product.isActive || product.deletedAt) {
          throw new ConflictAppException(
            `Produk ${cartItem.productId} tidak tersedia atau dinonaktifkan`,
            ErrorCode.ORDER_PRODUCT_UNAVAILABLE,
            {
              items: [
                {
                  productId: cartItem.productId,
                  variantId: cartItem.variantId ?? null,
                  requestedQuantity: cartItem.quantity,
                  availableStock: 0,
                  reason: 'PRODUCT_UNAVAILABLE',
                },
              ],
            },
          );
        }

        const prodVariants = Array.isArray(product.variants)
          ? product.variants
          : [];
        let matchedVariant: any = null;
        if (prodVariants.length > 0) {
          matchedVariant = cartItem.variantId
            ? prodVariants.find((v: any) => v.id === cartItem.variantId)
            : null;
          if (!matchedVariant) {
            throw new ConflictAppException(
              `Varian produk "${product.name}" tidak valid atau tidak tersedia`,
              ErrorCode.ORDER_PRODUCT_UNAVAILABLE,
              {
                items: [
                  {
                    productId: cartItem.productId,
                    productName: product.name,
                    variantId: cartItem.variantId ?? null,
                    requestedQuantity: cartItem.quantity,
                    availableStock: 0,
                    reason: 'PRODUCT_UNAVAILABLE',
                  },
                ],
              },
            );
          }
        }

        const unitPrice = resolveCanonicalUnitPrice(product, matchedVariant);
        const variantName =
          cartItem.variantName || resolveVariantLabel(matchedVariant) || null;
        const productImage =
          product.imageUrl || product.images?.[0]?.url || null;

        lineItems.push({
          productId: product.id,
          productName: product.name,
          productImage,
          variantId: matchedVariant?.id ?? cartItem.variantId ?? null,
          variantName,
          price: unitPrice,
          quantity: cartItem.quantity,
        });
        subtotal += unitPrice * cartItem.quantity;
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

      const orderId = this.generateOrderId();
      const initialExpiresAt = resolveInitialReservationExpiresAt(new Date());

      const reservationItems: StockReservationItem[] = lineItems.map((item) => ({
        productId: item.productId,
        ...(item.variantId ? { variantId: item.variantId } : {}),
        quantity: item.quantity,
      }));

      const reservation = await this.productContract.reserveStockForOrder({
        orderId,
        orderType: 'LEGACY_ORDER',
        userId,
        expiresAt: initialExpiresAt,
        items: reservationItems,
        reason: 'checkout_legacy_order',
      });

      if (!reservation.reserved) {
        const failed = reservation.failedItem;
        throw new ConflictAppException(
          'Stok produk tidak mencukupi atau produk sedang tidak tersedia.',
          mapReservationFailureToErrorCode(failed?.reason),
          { items: failed ? [failed] : [] },
        );
      }

      let order: any;
      try {
        order = await this.prisma.$transaction(async (tx) => {
          const created = await tx.order.create({
            data: {
              id: orderId,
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
              paymentExpiresAt: initialExpiresAt,
            },
          });

          await tx.orderItem.createMany({
            data: lineItems.map((item) => ({
              orderId: created.id,
              productId: item.productId,
              variantId: item.variantId,
              variantName: item.variantName,
              productName: item.productName,
              productImage: item.productImage,
              price: item.price,
              quantity: item.quantity,
              subtotal: item.price * item.quantity,
            })),
          });

          return tx.order.findUniqueOrThrow({
            where: { id: created.id },
            include: { items: true },
          });
        });
      } catch (orderErr) {
        await this.productContract
          .releaseOrderReservation(
            orderId,
            'RELEASED',
            'checkout_legacy_order_rollback',
          )
          .catch(() => undefined);
        throw orderErr;
      }

      // Kosongkan keranjang setelah order berhasil dibuat
      await this.cartService.clearCart(userId);

      // Publish event order.created (logging/notifikasi)
      const event: OrderCreatedEvent = {
        orderId: order.id,
        userId,
        totalAmount,
        items: lineItems.map((p) => ({
          productId: p.productId,
          ...(p.variantId ? { variantId: p.variantId } : {}),
          ...(p.variantName ? { variantName: p.variantName } : {}),
          quantity: p.quantity,
          price: p.price,
        })),
        createdAt: order.createdAt,
      };

      this.eventEmitter.emit('order.created', event);

      return order;
    };

    if (this.checkoutIdempotencyService && idempotencyKey?.trim()) {
      return this.checkoutIdempotencyService.execute(
        userId,
        idempotencyKey,
        createOrderDto,
        executeCheckout,
      );
    }

    return executeCheckout();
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
    if (paymentStatus !== 'PAID') {
      const order = await this.prisma.order.findUnique({ where: { id: orderId } });
      if (!order) {
        throw new NotFoundAppException(
          'Order not found',
          ErrorCode.ORDER_NOT_FOUND,
          { orderId },
        );
      }
      return this.prisma.order.update({
        where: { id: orderId },
        data: { paymentStatus: paymentStatus as any },
        include: { items: true },
      });
    }

    const txResult = await this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<
        Array<{
          id: string;
          status: string;
          paymentStatus: string;
          userId: string;
          totalAmount: number;
        }>
      >`
        SELECT id, status, "paymentStatus", "userId", "totalAmount"
        FROM "Order"
        WHERE id = ${orderId}
        FOR UPDATE
      `;

      if (!locked || locked.length === 0) {
        throw new NotFoundAppException(
          'Order not found',
          ErrorCode.ORDER_NOT_FOUND,
          { orderId },
        );
      }

      const current = locked[0];
      if (current.paymentStatus === 'PAID') {
        const existing = await tx.order.findUniqueOrThrow({
          where: { id: orderId },
          include: { items: true },
        });
        return { outcome: 'ALREADY_PAID' as const, order: existing };
      }

      if (
        current.status === 'CANCELLED' ||
        current.paymentStatus === 'EXPIRED' ||
        current.paymentStatus === 'FAILED'
      ) {
        const reReserve = await this.productContract.tryReReserveAndConfirmOrder(
          orderId,
        );
        if (!reReserve.confirmed) {
          const cancelledOrder = await tx.order.findUniqueOrThrow({
            where: { id: orderId },
            include: { items: true },
          });
          return {
            outcome: 'LATE_PAYMENT_REFUND_REQUIRED' as const,
            order: cancelledOrder,
            userId: current.userId,
            amount: Number(current.totalAmount),
          };
        }

        const reactivated = await tx.order.update({
          where: { id: orderId },
          data: { status: 'PENDING', paymentStatus: 'PAID' },
          include: { items: true },
        });
        return { outcome: 'TRANSITIONED_PAID' as const, order: reactivated };
      }

      await this.productContract.confirmOrderReservation(orderId);
      const updated = await tx.order.update({
        where: { id: orderId },
        data: { paymentStatus: 'PAID' },
        include: { items: true },
      });
      return { outcome: 'TRANSITIONED_PAID' as const, order: updated };
    });

    if (txResult.outcome === 'LATE_PAYMENT_REFUND_REQUIRED') {
      this.eventEmitter.emit('order.late_payment_refund_required', {
        orderId,
        userId: txResult.userId,
        amount: txResult.amount,
        reason:
          'Pembayaran diterima setelah batas waktu reservasi berakhir dan stok telah habis',
        timestamp: new Date().toISOString(),
      });
      return txResult.order;
    }

    if (txResult.outcome === 'TRANSITIONED_PAID') {
      this.eventEmitter.emit('order.processing', {
        orderId,
        userId: txResult.order.userId,
        status: 'PROCESSING',
      });
    }

    return txResult.order;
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

    if (order.status === 'CANCELLED') {
      throw new ConflictAppException(
        'Pesanan sudah dibatalkan sebelumnya.',
        ErrorCode.ORDER_ALREADY_CANCELLED,
        { orderId },
      );
    }

    const claim = await this.prisma.order.updateMany({
      where: {
        id: orderId,
        userId,
        status: { notIn: ['CANCELLED', 'RETURNED', 'SHIPPED', 'DELIVERED'] },
        paymentStatus: { not: 'PAID' },
      },
      data: { status: 'CANCELLED' },
    });

    if (claim.count === 0) {
      throw new ConflictAppException(
        'Pesanan sudah dibatalkan atau tidak dapat dibatalkan.',
        ErrorCode.ORDER_ALREADY_CANCELLED,
        { orderId },
      );
    }

    const releaseRes = await this.productContract.releaseOrderReservation(
      orderId,
      'RELEASED',
      'legacy_order_cancelled',
    );
    if (!releaseRes.released && order.items?.length) {
      await this.productContract.releaseStockAtomic(
        order.items.map((it) => ({
          productId: it.productId,
          ...(it.variantId ? { variantId: it.variantId } : {}),
          quantity: it.quantity,
        })),
        'legacy_order_cancelled_fallback',
      );
    }

    if (this.paymentContract) {
      await this.paymentContract
        .cancelPendingPaymentIfExists(orderId, 'BUYER_CANCELLED')
        .catch(() => {});
    }

    return this.prisma.order.findUniqueOrThrow({
      where: { id: orderId },
      include: { items: true },
    });
  }

  async cancelUnpaidLegacyOrderFromPaymentEvent(
    orderId: string,
    paymentStatus: 'EXPIRED' | 'FAILED',
    _reason?: string,
  ): Promise<{ cancelled: boolean }> {
    const result = await this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<
        Array<{ id: string; status: string; paymentStatus: string }>
      >`
        SELECT id, status, "paymentStatus"
        FROM "Order"
        WHERE id = ${orderId}
        FOR UPDATE
      `;
      if (!locked || locked.length === 0) {
        return { cancelled: false, items: [] as any[] };
      }
      const order = locked[0];
      if (
        order.status !== 'PENDING' ||
        (order.paymentStatus !== 'UNPAID' && order.paymentStatus !== 'PENDING')
      ) {
        return { cancelled: false, items: [] as any[] };
      }

      const items = await tx.orderItem.findMany({
        where: { orderId },
      });

      await tx.order.update({
        where: { id: orderId },
        data: {
          status: 'CANCELLED',
          paymentStatus,
        },
      });

      return { cancelled: true, items };
    });

    if (!result.cancelled) {
      return { cancelled: false };
    }

    const targetStatus = paymentStatus === 'EXPIRED' ? 'EXPIRED' : 'RELEASED';
    const releaseRes = await this.productContract.releaseOrderReservation(
      orderId,
      targetStatus,
      `legacy_payment_${paymentStatus.toLowerCase()}`,
    );
    if (!releaseRes.released && result.items.length > 0) {
      await this.productContract.releaseStockAtomic(
        result.items.map((it) => ({
          productId: it.productId,
          ...(it.variantId ? { variantId: it.variantId } : {}),
          quantity: it.quantity,
        })),
        `legacy_payment_${paymentStatus.toLowerCase()}_fallback`,
      );
    }

    this.logger.log(
      `[LegacyPaymentAutoCancel] Order=${orderId} cancelled (${paymentStatus})`,
    );
    return { cancelled: true };
  }

  async handlePaymentSuccess(event: any) {
    const { orderId } = event;
    return await this.updatePaymentStatus(orderId, 'PAID');
  }
}
