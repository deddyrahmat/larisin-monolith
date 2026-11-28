import { Injectable } from '@nestjs/common';
import { IOrderContract, OrderPaymentSnapshot, VerifiedCompletedOrderItem } from './order.contract.js';
import { OrderPrismaService } from '../repository/order-prisma.service.js';

@Injectable()
export class OrderContractImpl implements IOrderContract {
  constructor(private readonly prisma: OrderPrismaService) {}

  async checkActiveOrders(productId: string, vendorId: string): Promise<{ hasActiveOrders: boolean }> {
    const activeOrder = await this.prisma.subOrderItem.findFirst({
      where: { 
        productId, 
        subOrder: { 
          shopId: vendorId, 
          status: { in: ['PENDING', 'PROCESSING'] } 
        } 
      }
    });
    return { hasActiveOrders: !!activeOrder };
  }

  async getOrderById(orderId: string): Promise<OrderPaymentSnapshot | null> {
    const order = await this.prisma.parentOrder.findUnique({
      where: { id: orderId },
      select: {
        totalAmount: true,
        userId: true,
        status: true,
        paymentStatus: true,
      },
    });
    if (!order) return null;
    return {
      totalAmount: Number(order.totalAmount),
      userId: order.userId,
      status: String(order.status),
      paymentStatus: String(order.paymentStatus),
    };
  }

  async verifyCompletedSubOrderItem(
    userId: string,
    subOrderId: string,
    productId: string,
  ): Promise<VerifiedCompletedOrderItem | null> {
    if (!userId || !subOrderId) return null;

    const subOrder = await this.prisma.subOrder.findUnique({
      where: { id: subOrderId },
      include: { items: true, parentOrder: true },
    });

    if (!subOrder) return null;

    const isOwner =
      subOrder.userId === userId || subOrder.parentOrder?.userId === userId;
    if (!isOwner || subOrder.status !== 'COMPLETED') {
      return null;
    }

    const matchedItem = productId
      ? subOrder.items.find((it) => it.productId === productId)
      : subOrder.items[0];

    if (!matchedItem) return null;

    return {
      subOrderId: subOrder.id,
      userId,
      shopId: subOrder.shopId,
      productId: matchedItem.productId,
      productName: matchedItem.productName || 'Produk',
      productImageUrl: matchedItem.productImage || null,
      completedAt: subOrder.updatedAt || subOrder.createdAt,
    };
  }

  async getCompletedSubOrderItemsForUser(
    userId: string,
    subOrderId?: string,
  ): Promise<VerifiedCompletedOrderItem[]> {
    if (!userId) return [];

    const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

    const subOrders = await this.prisma.subOrder.findMany({
      where: {
        ...(subOrderId ? { id: subOrderId } : {}),
        status: 'COMPLETED',
        updatedAt: { gte: thirtyDaysAgo },
        OR: [{ userId }, { parentOrder: { userId } }],
      },
      include: { items: true },
      orderBy: { updatedAt: 'desc' },
      take: 50,
    });

    const result: VerifiedCompletedOrderItem[] = [];
    for (const so of subOrders) {
      for (const item of so.items) {
        result.push({
          subOrderId: so.id,
          userId,
          shopId: so.shopId,
          productId: item.productId,
          productName: item.productName || 'Produk',
          productImageUrl: item.productImage || null,
          completedAt: so.updatedAt || so.createdAt,
        });
      }
    }

    return result;
  }
}

