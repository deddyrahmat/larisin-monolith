import { Injectable, Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Decimal } from 'decimal.js';
import { PaymentStatus } from '@prisma/client-payment';
import {
  BadRequestAppException,
  NotFoundAppException,
} from '../../../core/exceptions/app.exception.js';
import { ErrorCode } from '../../../core/exceptions/error-codes.js';
import { PaymentPrismaService } from '../repository/payment-prisma.service.js';
import { MidtransService } from './midtrans.service.js';
import {
  extractMidtransPaymentMetadata,
  calculateGatewayRoundingAdjustment,
  isGatewayAmountMatched,
  parseMidtransGrossAmount,
  resolveMidtransPaymentStatus,
  serializePayment,
} from '../utils/midtrans-metadata.util.js';

export interface ReconcileAuditOptions {
  logStatus?: string;
  logMessage?: string;
  logRawData?: Record<string, any>;
  paidAtOverride?: Date;
  allowRoundingVariance?: boolean;
}

@Injectable()
export class PaymentReconciliationService {
  private readonly logger = new Logger(PaymentReconciliationService.name);

  constructor(
    private readonly prisma: PaymentPrismaService,
    private readonly midtransService: MidtransService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  async handleWebhookCallback(callbackData: any) {
    const orderId =
      typeof callbackData?.order_id === 'string'
        ? callbackData.order_id.trim()
        : '';

    if (!orderId) {
      throw new BadRequestAppException(
        'Missing order_id in Midtrans webhook payload',
        ErrorCode.BAD_REQUEST,
      );
    }

    const statusCode =
      callbackData?.status_code !== undefined && callbackData?.status_code !== null
        ? String(callbackData.status_code)
        : '';
    const grossAmount =
      callbackData?.gross_amount !== undefined && callbackData?.gross_amount !== null
        ? String(callbackData.gross_amount)
        : '';
    const signatureKey =
      typeof callbackData?.signature_key === 'string'
        ? callbackData.signature_key.trim()
        : '';

    const isSignatureValid = this.midtransService.isValidWebhookSignature(
      orderId,
      statusCode,
      grossAmount,
      signatureKey,
    );

    // Midtrans Dashboard "Test notification" sends synthetic order IDs (e.g. payment_notif_test_*)
    // that do not exist in larisin_payments and require HTTP 200 OK without touching DB state.
    if (orderId.startsWith('payment_notif_test_')) {
      if (!isSignatureValid) {
        this.logger.warn(
          `[Midtrans Test Webhook] Received ${orderId}, but signature_key did not match current MIDTRANS_SERVER_KEY.`,
        );
      } else {
        this.logger.log(
          `[Midtrans Test Webhook] Verified synthetic probe ${orderId} with matching signature.`,
        );
      }
      return {
        acknowledged: true,
        testNotification: true,
        signatureVerified: isSignatureValid,
        orderId,
      };
    }

    // Security Guard 1: Verify cryptographic SHA-512 signature BEFORE querying PostgreSQL
    if (!isSignatureValid) {
      this.logger.warn(
        `[Security Alert] Invalid Midtrans webhook signature rejected for orderId=${orderId}`,
      );
      throw new BadRequestAppException(
        'Invalid signature',
        ErrorCode.INVALID_TOKEN,
        { orderId },
      );
    }

    const payment = await this.prisma.payment.findUnique({
      where: { orderId },
      include: { logs: true },
    });
    if (!payment) {
      throw new NotFoundAppException(
        'Payment not found',
        ErrorCode.PAYMENT_NOT_FOUND,
        { orderId },
      );
    }

    // Security Guard 2: Verify gateway gross_amount matches internal order amount (anti-tampering)
    if (grossAmount && !isGatewayAmountMatched(grossAmount, payment.amount)) {
      this.logger.error(
        `[Security Alert] Midtrans webhook gross_amount mismatch for orderId=${orderId}: ` +
          `gateway=${grossAmount}, expected=${payment.amount}`,
      );
      await this.prisma.paymentLog
        .create({
          data: {
            paymentId: payment.id,
            status: 'amount_mismatch_alert',
            message: `Webhook ditolak: gross_amount gateway (${grossAmount}) tidak cocok dengan tagihan internal (${payment.amount})`,
            rawData: callbackData,
          },
        })
        .catch(() => {});

      throw new BadRequestAppException(
        'Nominal pembayaran gateway tidak sesuai dengan tagihan sistem',
        ErrorCode.BAD_REQUEST,
        { orderId },
      );
    }

    return this.reconcilePaymentStatus(
      payment,
      callbackData.transaction_status,
      callbackData.transaction_id,
      callbackData,
    );
  }

  /**
   * Unified, atomic, race-free Pay-In reconciliation engine.
   * Used by Webhook, Buyer Active Reconciliation, and Admin Manual Reconciliation.
   */
  async reconcilePaymentStatus(
    payment: any,
    transactionStatus: string,
    transactionId?: string,
    rawData?: any,
    auditOptions?: ReconcileAuditOptions,
  ) {
    const fraudStatus = rawData?.fraud_status ? String(rawData.fraud_status) : null;
    const status: PaymentStatus = resolveMidtransPaymentStatus(
      transactionStatus,
      fraudStatus,
    );

    // Log warning when Midtrans FDS places credit card transaction under fraud challenge
    if (
      String(transactionStatus || '').toLowerCase() === 'capture' &&
      String(fraudStatus || '').toLowerCase() === 'challenge'
    ) {
      this.logger.warn(
        `[FDS Challenge] Order ${payment.orderId} held as PENDING (capture + fraud_status=challenge).`,
      );
    }

    // Never downgrade a finalized PAID or REFUNDED payment, and ignore no-op transitions
    if (
      payment.status === status ||
      ((payment.status === 'PAID' || payment.status === 'REFUNDED') &&
        status !== payment.status)
    ) {
      return payment;
    }

    // Defense-in-depth: verify amount before finalizing to PAID when rawData provides gross_amount
    const parsedGatewayGross = parseMidtransGrossAmount(rawData?.gross_amount);
    const roundingAdjustment =
      parsedGatewayGross === null
        ? null
        : calculateGatewayRoundingAdjustment(rawData?.gross_amount, payment.amount);
    const amountMatches =
      rawData?.gross_amount === undefined || rawData?.gross_amount === null
        ? status !== 'PAID'
        : isGatewayAmountMatched(rawData.gross_amount, payment.amount);
    const varianceAllowed =
      auditOptions?.allowRoundingVariance === true &&
      roundingAdjustment !== null &&
      Math.abs(roundingAdjustment) >= 1 &&
      Math.abs(roundingAdjustment) <= 2;
    if (status === 'PAID' && !amountMatches && !varianceAllowed) {
      throw new BadRequestAppException(
        `Nominal di bank (Rp ${rawData?.gross_amount ?? 0}) tidak cocok dengan nominal tagihan sistem (Rp ${payment.amount})`,
        ErrorCode.BAD_REQUEST,
        { gatewayGrossAmount: rawData?.gross_amount ?? null, paymentAmount: Number(payment.amount) },
      );
    }

    const detectedMeta = extractMidtransPaymentMetadata(rawData, {
      paymentMethod: payment.paymentMethod,
      bankCode: payment.bankCode,
      vaNumber: payment.vaNumber,
      cardType: payment.cardType,
      maskedCard: payment.maskedCard,
    });

    const resolvedPaidAt =
      status === 'PAID'
        ? auditOptions?.paidAtOverride ||
          payment.paidAt ||
          (rawData?.settlement_time ? new Date(rawData.settlement_time) : new Date())
        : null;

    // Atomic conditional update prevents double-event emission on concurrent webhooks/status polls
    const { updated, transitioned } = await this.prisma.$transaction(async (tx) => {
      const claim = await tx.payment.updateMany({
        where: {
          id: payment.id,
          status: { notIn: ['PAID', 'REFUNDED', status] },
        },
        data: {
          status,
          transactionStatus,
          transactionId: transactionId || payment.transactionId,
          paymentMethod: detectedMeta.paymentMethod,
          bankCode: detectedMeta.bankCode,
          vaNumber: detectedMeta.vaNumber,
          cardType: detectedMeta.cardType,
          maskedCard: detectedMeta.maskedCard,
          paidAt: resolvedPaidAt,
          ...(parsedGatewayGross !== null && {
            gatewayGrossAmount: parsedGatewayGross.toDecimalPlaces(0, Decimal.ROUND_HALF_UP),
            roundingAdjustment: roundingAdjustment ?? 0,
          }),
        },
      });

      if (claim.count === 0) {
        const current = await tx.payment.findUnique({
          where: { id: payment.id },
          include: { logs: true },
        });
        return { updated: current || payment, transitioned: false };
      }

      if (rawData || auditOptions?.logStatus) {
        await tx.paymentLog.create({
          data: {
            paymentId: payment.id,
            status: auditOptions?.logStatus || transactionStatus || status,
            message:
              auditOptions?.logMessage ||
              `Status transitioned to ${status} (${transactionStatus}${fraudStatus ? `, fraud=${fraudStatus}` : ''})`,
            rawData: {
              ...(auditOptions?.logRawData ?? rawData),
              ...(roundingAdjustment !== null && roundingAdjustment !== 0
                ? {
                    gatewayGrossAmount: parsedGatewayGross?.toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toNumber(),
                    roundingAdjustment,
                  }
                : {}),
            },
          },
        });
      }

      const refreshed = await tx.payment.findUnique({
        where: { id: payment.id },
        include: { logs: true },
      });

      return { updated: refreshed || payment, transitioned: true };
    });

    if (!transitioned) {
      this.logger.log(
        `[Idempotent Reconciliation] Skipped duplicate transition for orderId=${payment.orderId} -> ${status}`,
      );
      return serializePayment(updated);
    }

    // Post-commit event emission (guarantees DB state is durable before Order/WS/Notification react)
    this.eventEmitter.emit('payment.status_updated', {
      orderId: updated.orderId,
      status,
      userId: updated.userId,
    });

    const event = {
      paymentId: updated.id,
      parentOrderId: updated.orderId,
      orderId: updated.orderId,
      userId: updated.userId,
      amount: Number(updated.amount),
      timestamp: new Date().toISOString(),
    };

    if (status === 'PAID') {
      this.eventEmitter.emit('payment.success', {
        ...event,
        paymentMethod: updated.paymentMethod,
        transactionId: updated.transactionId,
        paidAt: updated.paidAt?.toISOString(),
        status,
      });
    } else if (status === 'FAILED') {
      this.eventEmitter.emit('payment.failed', {
        ...event,
        reason: fraudStatus === 'deny' ? 'Payment DENIED by FDS' : 'Payment FAILED',
        status,
      });
    } else if (status === 'EXPIRED') {
      this.eventEmitter.emit('payment.expired', {
        ...event,
        reason: 'Payment EXPIRED',
        status,
      });
    }

    this.eventEmitter.emit('payment.events', { ...event, status });
    return serializePayment(updated);
  }
}
