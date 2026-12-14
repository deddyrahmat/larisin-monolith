export const ORDER_CONTRACT = 'ORDER_CONTRACT';

export interface VerifiedCompletedOrderItem {
  subOrderId: string;
  userId: string;
  shopId: string;
  productId: string;
  productName: string;
  productImageUrl: string | null;
  completedAt: Date;
}

export interface OrderPaymentSnapshot {
  totalAmount: number;
  userId: string;
  status: string;
  paymentStatus: string;
  paymentExpiresAt?: Date | null;
}

export interface IOrderContract {
  checkActiveOrders(productId: string, vendorId: string): Promise<{ hasActiveOrders: boolean }>;
  getOrderById(orderId: string): Promise<OrderPaymentSnapshot | null>;
  syncPaymentExpiration(
    orderId: string,
    expiresAt: Date,
  ): Promise<{ synced: boolean; expiresAt?: Date }>;
  verifyCompletedSubOrderItem(
    userId: string,
    subOrderId: string,
    productId: string,
  ): Promise<VerifiedCompletedOrderItem | null>;
  getCompletedSubOrderItemsForUser(
    userId: string,
    subOrderId?: string,
  ): Promise<VerifiedCompletedOrderItem[]>;
}

