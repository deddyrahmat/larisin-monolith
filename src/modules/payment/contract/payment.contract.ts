export const PAYMENT_CONTRACT = 'PAYMENT_CONTRACT';

export interface OrderPaymentRefundSummary {
  orderId: string;
  paymentMethod: string;
  bankCode?: string | null;
  destinationLabel: string;
  estimatedSla: string;
  paidAt?: string | null;
  paymentStatus: string;
  refund?: {
    id: string;
    amount: number;
    status: 'NONE' | 'PENDING' | 'PROCESSED' | 'FAILED';
    transactionId?: string | null;
    reason?: string | null;
    processedAt?: string | null;
  } | null;
}

export interface IPaymentContract {
  createPayment(orderId: string, amount: number, userId: string): Promise<any>;
  getPaymentsRefundSummaryByOrderIds(
    orderIds: string[],
  ): Promise<Map<string, OrderPaymentRefundSummary>>;
}
