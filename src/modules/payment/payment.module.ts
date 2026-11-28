import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { OrderModule } from '../order/order.module.js';
import { forwardRef } from '@nestjs/common';
import { PaymentController } from './controller/payment.controller.js';
import { AdminPaymentController } from './controller/admin.payment.controller.js';
import { PaymentGateway } from './controller/payment.gateway.js';
import { PaymentPrismaService } from './repository/payment-prisma.service.js';
import { MidtransService } from './service/midtrans.service.js';
import { PaymentReconciliationService } from './service/payment-reconciliation.service.js';
import { PaymentRefundService } from './service/payment-refund.service.js';
import { PaymentAdminService } from './service/payment-admin.service.js';
import { PaymentService } from './service/payment.service.js';
import { PAYMENT_CONTRACT } from './contract/payment.contract.js';
import { PaymentContractImpl } from './contract/payment-contract.impl.js';

@Module({
  imports: [AuthModule, forwardRef(() => OrderModule)],
  controllers: [PaymentController, AdminPaymentController],
  providers: [
    PaymentPrismaService,
    MidtransService,
    PaymentReconciliationService,
    PaymentRefundService,
    PaymentAdminService,
    PaymentService,
    PaymentGateway,
    { provide: PAYMENT_CONTRACT, useClass: PaymentContractImpl },
  ],
  exports: [PAYMENT_CONTRACT, PaymentService],
})
export class PaymentModule {}
