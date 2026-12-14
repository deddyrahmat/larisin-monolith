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

export interface OrderPaymentReconciliationSummary {
  orderId: string;
  paymentId: string;
  amount: number;
  gatewayGrossAmount: number | null;
  roundingAdjustment: number;
  paymentMethod: string;
  status: string;
}

export type CancelPendingPaymentOutcome =
  | 'NO_PAYMENT'
  | 'CANCELLED'
  | 'ALREADY_PAID'
  | 'ALREADY_FINAL';

export interface IPaymentContract {
  createPayment(orderId: string, amount: number, userId: string): Promise<any>;
  cancelPendingPaymentIfExists(
    orderId: string,
    reason: string,
  ): Promise<{ outcome: CancelPendingPaymentOutcome }>;
  getPaymentsRefundSummaryByOrderIds(
    orderIds: string[],
  ): Promise<Map<string, OrderPaymentRefundSummary>>;
  getPaymentsReconciliationByOrderIds(
    orderIds: string[],
  ): Promise<Map<string, OrderPaymentReconciliationSummary>>;
}
