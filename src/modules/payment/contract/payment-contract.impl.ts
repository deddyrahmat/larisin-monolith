import { Injectable } from '@nestjs/common';
import {
  CancelPendingPaymentOutcome,
  IPaymentContract,
  OrderPaymentRefundSummary,
  OrderPaymentReconciliationSummary,
} from './payment.contract.js';
import { PaymentService } from '../service/payment.service.js';

@Injectable()
export class PaymentContractImpl implements IPaymentContract {
  constructor(private readonly paymentService: PaymentService) {}

  async createPayment(
    orderId: string,
    amount: number,
    userId: string,
  ): Promise<any> {
    return this.paymentService.createPayment({ orderId, amount, userId });
  }

  async cancelPendingPaymentIfExists(
    orderId: string,
    reason: string,
  ): Promise<{ outcome: CancelPendingPaymentOutcome }> {
    return this.paymentService.cancelPendingPaymentIfExists(orderId, reason);
  }

  async getPaymentsRefundSummaryByOrderIds(
    orderIds: string[],
  ): Promise<Map<string, OrderPaymentRefundSummary>> {
    return this.paymentService.getPaymentsRefundSummaryByOrderIds(orderIds);
  }

  async getPaymentsReconciliationByOrderIds(
    orderIds: string[],
  ): Promise<Map<string, OrderPaymentReconciliationSummary>> {
    return this.paymentService.getPaymentsReconciliationByOrderIds(orderIds);
  }
}
