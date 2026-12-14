import { Inject, Injectable, Optional } from '@nestjs/common';
import { IOrderContract, OrderPaymentSnapshot, VerifiedCompletedOrderItem } from './order.contract.js';
import { OrderPrismaService } from '../repository/order-prisma.service.js';
import { PRODUCT_CONTRACT } from '../../product-catalog/contract/product.contract.js';
import type { IProductContract } from '../../product-catalog/contract/product.contract.js';

@Injectable()
export class OrderContractImpl implements IOrderContract {
  constructor(
    private readonly prisma: OrderPrismaService,
    @Optional()
    @Inject(PRODUCT_CONTRACT)
    private readonly productContract?: IProductContract,
  ) {}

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
    const parentOrder = await this.prisma.parentOrder.findUnique({
      where: { id: orderId },
      select: {
        totalAmount: true,
        userId: true,
        status: true,
        paymentStatus: true,
        paymentExpiresAt: true,
      },
    });
    if (parentOrder) {
      return {
        totalAmount: Number(parentOrder.totalAmount),
        userId: parentOrder.userId,
        status: String(parentOrder.status),
        paymentStatus: String(parentOrder.paymentStatus),
        paymentExpiresAt: parentOrder.paymentExpiresAt ?? null,
      };
    }

    const legacyOrder = await this.prisma.order.findUnique({
      where: { id: orderId },
      select: {
        totalAmount: true,
        userId: true,
        status: true,
        paymentStatus: true,
        paymentExpiresAt: true,
      },
    });
    if (!legacyOrder) return null;
    return {
      totalAmount: Number(legacyOrder.totalAmount),
      userId: legacyOrder.userId,
      status: String(legacyOrder.status),
      paymentStatus: String(legacyOrder.paymentStatus),
      paymentExpiresAt: legacyOrder.paymentExpiresAt ?? null,
    };
  }

  async syncPaymentExpiration(
    orderId: string,
    expiresAt: Date,
  ): Promise<{ synced: boolean; expiresAt?: Date }> {
    const parentUpdated = await this.prisma.parentOrder.updateMany({
      where: {
        id: orderId,
        status: 'PENDING',
      },
      data: { paymentExpiresAt: expiresAt },
    });

    if (parentUpdated.count === 0) {
      await this.prisma.order.updateMany({
        where: {
          id: orderId,
          status: 'PENDING',
        },
        data: { paymentExpiresAt: expiresAt },
      });
    }

    if (this.productContract) {
      await this.productContract.extendOrderReservation(orderId, expiresAt);
    }

    return { synced: true, expiresAt };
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

