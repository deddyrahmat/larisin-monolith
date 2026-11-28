import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../../core/guards/permissions.guard.js';
import { RequirePermissions } from '../../../core/guards/require-permissions.decorator.js';
import { PaymentService } from '../service/payment.service.js';
import {
  AdminPaymentQueryDto,
  AdminRefundQueryDto,
  CreateAdminRefundDto,
  ReconcilePaymentDto,
} from '../dto/admin-payment-query.dto.js';

@Controller('admin/payments')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class AdminPaymentController {
  constructor(private readonly paymentService: PaymentService) {}

  @RequirePermissions({ action: 'payment:read' })
  @Get()
  async getAllPayments(@Query() query: AdminPaymentQueryDto) {
    return this.paymentService.getAllPaymentsForAdmin(query);
  }

  @RequirePermissions({ action: 'payment:read' })
  @Get('refunds')
  async getAllRefunds(@Query() query: AdminRefundQueryDto) {
    return this.paymentService.getAllRefundsForAdmin(query);
  }

  @RequirePermissions({ action: 'payment:refund' })
  @Post('refunds')
  async processRefund(@Body() body: CreateAdminRefundDto, @Req() req: any) {
    return this.paymentService.processRefundForAdmin(body, req.user);
  }

  @RequirePermissions({ action: 'payment:read' })
  @Get(':orderId/inquire')
  async inquireGateway(@Param('orderId') orderId: string) {
    return this.paymentService.inquireGatewayStatusForAdmin(orderId);
  }

  @RequirePermissions({ action: 'payment:refund' })
  @Post(':orderId/reconcile')
  async reconcilePayment(
    @Param('orderId') orderId: string,
    @Body() body: ReconcilePaymentDto,
    @Req() req: any,
  ) {
    return this.paymentService.reconcilePaymentForAdmin(
      orderId,
      req.user,
      body.notes,
    );
  }
}
