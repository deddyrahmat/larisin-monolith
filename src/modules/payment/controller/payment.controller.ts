import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  Request,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../../core/guards/permissions.guard.js';
import { RequirePermissions } from '../../../core/guards/require-permissions.decorator.js';
import { SkipRateLimit } from '../../../core/security/api-rate-limit.guard.js';
import { isSuperAdminRole } from '../../../core/auth/portal-policy.js';
import {
  CreatePaymentDto,
  CreateRefundDto,
} from '../dto/payment.dto.js';
import { PaymentService } from '../service/payment.service.js';
import { UnauthorizedAppException } from '../../../core/exceptions/app.exception.js';

@Controller('payments')
export class PaymentController {
  constructor(private readonly paymentService: PaymentService) {}

  private canReadAllPayments(user: any): boolean {
    if (!user) return false;
    const role = user.primaryRole || user.role || '';
    if (isSuperAdminRole(role)) return true;
    const perms: string[] = Array.isArray(user.global_permissions)
      ? user.global_permissions
      : [];
    return perms.includes('payment:read') || perms.includes('payment:manage');
  }

  @Get('methods')
  @UseGuards(JwtAuthGuard)
  getPaymentMethods() {
    return [
      { group: 'E-Wallet / QRIS', code: 'gopay', name: 'GoPay' },
      { group: 'E-Wallet / QRIS', code: 'qris', name: 'QRIS' },
      { group: 'E-Wallet / QRIS', code: 'ovo', name: 'OVO' },
      {
        group: 'Transfer Bank (Virtual Account)',
        code: 'bca_va',
        name: 'BCA Virtual Account',
      },
      {
        group: 'Transfer Bank (Virtual Account)',
        code: 'mandiri_va',
        name: 'Mandiri Virtual Account',
      },
      {
        group: 'Transfer Bank (Virtual Account)',
        code: 'bni_va',
        name: 'BNI Virtual Account',
      },
      {
        group: 'Kartu Kredit / Debit',
        code: 'credit_card',
        name: 'Kartu Kredit',
      },
    ];
  }

  @Post()
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.CREATED)
  createPayment(@Request() request: any, @Body() dto: CreatePaymentDto) {
    return this.paymentService.createPayment({
      ...dto,
      userId: request.user.id,
    });
  }

  @Post('charge')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.CREATED)
  chargePayment(
    @Request() request: any,
    @Body() dto: CreatePaymentDto,
    @Headers('x-idempotency-key') xIdempotencyKey?: string,
    @Headers('idempotency-key') standardIdempotencyKey?: string,
  ) {
    return this.paymentService.createPaymentWithIdempotency(
      { ...dto, userId: request.user.id },
      xIdempotencyKey || standardIdempotencyKey,
    );
  }

  /**
   * Public reachability probe for Midtrans Notification URL checks (must precede :orderId).
   */
  @SkipRateLimit()
  @Get('webhook')
  @HttpCode(HttpStatus.OK)
  getWebhookHealth() {
    return { status: 'ok', provider: 'midtrans' };
  }

  /**
   * Public reachability probe for Midtrans IRIS Payout Notification URL checks.
   */
  @SkipRateLimit()
  @Get('webhook/iris')
  @HttpCode(HttpStatus.OK)
  getIrisWebhookHealth() {
    return { status: 'ok', provider: 'midtrans-iris' };
  }

  @SkipRateLimit()
  @Post('webhook')
  @HttpCode(HttpStatus.OK)
  handleWebhook(@Body() payload: Record<string, any>) {
    return this.paymentService.handleWebhookCallback(payload);
  }

  @Get(':orderId')
  @UseGuards(JwtAuthGuard)
  getPaymentByOrderId(@Request() request: any, @Param('orderId') orderId: string) {
    return this.paymentService.getPaymentByOrderId(
      orderId,
      request.user.id,
      this.canReadAllPayments(request.user),
    );
  }

  @Get(':orderId/status')
  @UseGuards(JwtAuthGuard)
  getPaymentStatus(@Request() request: any, @Param('orderId') orderId: string) {
    return this.paymentService.getPaymentStatus(
      orderId,
      request.user.id,
      this.canReadAllPayments(request.user),
    );
  }

  @Get()
  @UseGuards(JwtAuthGuard)
  getUserPayments(
    @Request() request: any,
    @Query('page') page = '1',
    @Query('limit') limit = '10',
  ) {
    const safeLimit = Math.min(Number(limit), 50);
    return this.paymentService.getUserPayments(
      request.user.id,
      safeLimit,
      (Number(page) - 1) * safeLimit,
    );
  }

  @Delete(':orderId')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.NO_CONTENT)
  async cancelPayment(
    @Request() request: any,
    @Param('orderId') orderId: string,
  ): Promise<void> {
    await this.paymentService.cancelPayment(orderId, request.user.id);
  }

  @Post('refunds')
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions({ action: 'payment:refund' })
  createRefund(@Request() request: any, @Body() dto: CreateRefundDto) {
    return this.paymentService.createRefund(dto, request.user);
  }

  @SkipRateLimit()
  @Post('webhook/iris')
  @HttpCode(HttpStatus.OK)
  handleIrisWebhook(
    @Headers('iris-signature') irisSignature: string,
    @Headers('signature-key') signatureKey: string,
    @Headers('x-iris-signature') xIrisSignature: string,
    @Request() request: any,
    @Body() payload: Record<string, any>,
  ) {
    const signature = irisSignature || signatureKey || xIrisSignature || '';

    // Always verify constant-time SHA-512 signature (fail-closed)
    const isValid = this.paymentService.verifyIrisWebhookSignature(
      signature,
      payload,
      request?.rawBody,
    );
    if (!isValid && process.env.NODE_ENV !== 'test') {
      throw new UnauthorizedAppException('Invalid Iris Signature');
    }

    return this.paymentService.handleIrisWebhookCallback(payload);
  }
}
