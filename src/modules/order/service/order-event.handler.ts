import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { ParentOrderService } from './parent-order.service.js';
import { OrderService } from './order.service.js';
import { OrderPrismaService } from '../repository/order-prisma.service.js';

@Injectable()
export class OrderEventHandler {
  private readonly logger = new Logger(OrderEventHandler.name);

  constructor(
    private readonly parentOrderService: ParentOrderService,
    private readonly orderService: OrderService,
    private readonly prisma: OrderPrismaService,
  ) {}

  @OnEvent('payment.success')
  async handlePaymentSuccess(payload: any) {
    const { orderId, parentOrderId } = payload;
    
    // Ignore post-paid events from parentOrderService that omit orderId
    if (!orderId && parentOrderId) {
      this.logger.debug(`Ignoring post-paid payment.success event for parentOrderId=${parentOrderId}`);
      return;
    }

    this.logger.log(`Received payment.success event for orderId=${orderId}`);

    if (!orderId) {
      this.logger.error('payment.success payload is missing orderId', payload);
      return;
    }

    try {
      // 1. Cek apakah ini ParentOrder (Multi-Vendor Checkout)
      const parentOrder = await this.prisma.parentOrder.findUnique({
        where: { id: orderId },
      });

      if (parentOrder) {
        this.logger.log(
          `Processing payment.success for ParentOrder: ${orderId}`,
        );
        await this.parentOrderService.markParentOrderAsPaid(orderId);
        this.logger.log(`ParentOrder ${orderId} successfully marked as PAID`);
      } else {
        // 2. Jika bukan ParentOrder, proses sebagai legacy Order
        this.logger.log(
          `Processing payment.success for Legacy Order: ${orderId}`,
        );
        await this.orderService.handlePaymentSuccess(payload);
        this.logger.log(`Legacy Order ${orderId} successfully marked as PAID`);
      }
    } catch (error) {
      this.logger.error(
        `Failed to process payment.success for orderId=${orderId}: ${
          error instanceof Error ? error.message : 'Unknown error'
        }`,
        error,
      );
      throw error;
    }
  }

  @OnEvent('payment.expired')
  async handlePaymentExpired(payload: any) {
    const orderId = payload?.orderId || payload?.parentOrderId;
    if (!orderId) return;

    this.logger.log(`Received payment.expired event for orderId=${orderId}`);
    try {
      const parentResult =
        await this.parentOrderService.cancelUnpaidParentOrderFromPaymentEvent(
          orderId,
          'EXPIRED',
          payload?.reason || 'Batas waktu pembayaran telah berakhir',
        );
      if (!parentResult.cancelled) {
        await this.orderService.cancelUnpaidLegacyOrderFromPaymentEvent(
          orderId,
          'EXPIRED',
          payload?.reason || 'Batas waktu pembayaran telah berakhir',
        );
      }
    } catch (error) {
      this.logger.error(
        `Failed to process payment.expired for orderId=${orderId}: ${
          error instanceof Error ? error.message : 'Unknown error'
        }`,
        error,
      );
    }
  }

  @OnEvent('payment.failed')
  async handlePaymentFailed(payload: any) {
    const orderId = payload?.orderId || payload?.parentOrderId;
    if (!orderId) return;

    this.logger.log(`Received payment.failed event for orderId=${orderId}`);
    try {
      const parentResult =
        await this.parentOrderService.cancelUnpaidParentOrderFromPaymentEvent(
          orderId,
          'FAILED',
          payload?.reason || 'Pembayaran gagal diproses',
        );
      if (!parentResult.cancelled) {
        await this.orderService.cancelUnpaidLegacyOrderFromPaymentEvent(
          orderId,
          'FAILED',
          payload?.reason || 'Pembayaran gagal diproses',
        );
      }
    } catch (error) {
      this.logger.error(
        `Failed to process payment.failed for orderId=${orderId}: ${
          error instanceof Error ? error.message : 'Unknown error'
        }`,
        error,
      );
    }
  }

  @OnEvent('stock.check-active-orders')
  async handleStockCheckActiveOrders(payload: { productId: string; vendorId: string }): Promise<boolean> {
    this.logger.log(`Checking active orders for product ${payload.productId}`);
    try {
      const activeOrder = await this.prisma.subOrderItem.findFirst({
        where: { 
          productId: payload.productId, 
          subOrder: { 
            shopId: payload.vendorId, 
            status: { in: ['PENDING', 'PROCESSING'] } 
          } 
        }
      });
      return !!activeOrder;
    } catch (err) {
      this.logger.error('Error checking active orders', err);
      return false;
    }
  }
}
