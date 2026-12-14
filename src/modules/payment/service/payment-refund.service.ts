import { Injectable, Logger } from '@nestjs/common';
import { EventEmitter2, OnEvent } from '@nestjs/event-emitter';
import { Decimal } from 'decimal.js';
import {
  BadRequestAppException,
  ConflictAppException,
  NotFoundAppException,
} from '../../../core/exceptions/app.exception.js';
import { ErrorCode } from '../../../core/exceptions/error-codes.js';
import { PaymentPrismaService } from '../repository/payment-prisma.service.js';
import { MidtransService } from './midtrans.service.js';
import { CreateRefundDto } from '../dto/payment.dto.js';
import { CreateAdminRefundDto } from '../dto/admin-payment-query.dto.js';
import { toIdrInt } from '../../../core/domain/idr-money.policy.js';
import { serializeRefund } from '../utils/midtrans-metadata.util.js';

export interface ExecuteClosedLoopRefundInput {
  paymentId: string;
  requestedAmount: number;
  reason: string;
  logStatus: string;
  logMessagePrefix: string;
  auditMeta?: Record<string, any>;
  idempotencyKey?: string;
  /** When true (auto-refund), clamps requestedAmount to remainingRefundable instead of throwing */
  clampToRemaining?: boolean;
}

@Injectable()
export class PaymentRefundService {
  private readonly logger = new Logger(PaymentRefundService.name);

  constructor(
    private readonly prisma: PaymentPrismaService,
    private readonly midtransService: MidtransService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  /**
   * 2-Phase Atomic Closed-Loop Refund Engine (2026 Fintech Standard):
   * - Phase 1: Short PostgreSQL row lock (`FOR UPDATE`) reserves refundable quota as PENDING (zero over-refund race).
   * - Phase 2: External Midtrans Core API direct refund executes OUTSIDE the DB lock (protects DB pool).
   * - Phase 3: Finalizes Refund -> PROCESSED, writes immutable PaymentLog, updates Payment -> REFUNDED if fully refunded.
   * - Phase 4: Emits post-commit `payment.refund_processed` event.
   */
  async executeClosedLoopRefund(input: ExecuteClosedLoopRefundInput) {
    let requestedDecimal: Decimal;
    try {
      requestedDecimal = toIdrInt(
        input.requestedAmount,
        input.clampToRemaining ? 'FLOOR' : 'EXACT',
      );
    } catch {
      throw new BadRequestAppException(
        'Nominal refund harus berupa bilangan bulat Rupiah',
        ErrorCode.BAD_REQUEST,
        { paymentId: input.paymentId, requestedAmount: input.requestedAmount },
      );
    }
    if (requestedDecimal.lte(0)) {
      throw new BadRequestAppException(
        'Nominal refund harus lebih besar dari Rp 0',
        ErrorCode.BAD_REQUEST,
        { paymentId: input.paymentId, requestedAmount: input.requestedAmount },
      );
    }

    // Phase 1: Atomic reservation under PostgreSQL row-level lock
    const reservation = await this.prisma.$transaction(async (tx) => {
      // Lock the Payment row to serialize concurrent refund requests on the same transaction
      await tx.$queryRaw`SELECT id FROM "Payment" WHERE id = ${input.paymentId} FOR UPDATE`;

      const payment = await tx.payment.findUnique({
        where: { id: input.paymentId },
      });

      if (!payment) {
        throw new NotFoundAppException(
          `Pembayaran tidak ditemukan untuk ID ${input.paymentId}`,
          ErrorCode.PAYMENT_NOT_FOUND,
          { paymentId: input.paymentId },
        );
      }

      if (payment.status !== 'PAID' && payment.status !== 'REFUNDED') {
        throw new ConflictAppException(
          'Hanya transaksi yang sudah lunas (PAID) yang dapat di-refund',
          ErrorCode.PAYMENT_FAILED,
          { paymentId: input.paymentId, status: payment.status },
        );
      }

      // Idempotency guard (prevents duplicate auto-refunds on retried cancellation events)
      if (input.idempotencyKey) {
        const duplicate = await tx.refund.findFirst({
          where: {
            paymentId: payment.id,
            transactionId: input.idempotencyKey,
            status: { in: ['PENDING', 'APPROVED', 'PROCESSED'] },
          },
        });
        if (duplicate) {
          return {
            duplicate: true as const,
            refund: duplicate,
            payment,
          };
        }
      }

      const existingRefunds = await tx.refund.findMany({
        where: {
          paymentId: payment.id,
          status: { in: ['PENDING', 'APPROVED', 'PROCESSED'] },
        },
        select: { amount: true },
      });

      const totalRefunded = existingRefunds.reduce(
        (sum, r) => sum.plus(new Decimal(String(r.amount))),
        new Decimal(0),
      );
      const paymentAmount = new Decimal(String(payment.amount));
      const remainingRefundable = Decimal.max(
        new Decimal(0),
        paymentAmount.minus(totalRefunded),
      );

      let effectiveAmount: Decimal;
      if (input.clampToRemaining) {
        effectiveAmount = Decimal.min(requestedDecimal, remainingRefundable);
        if (effectiveAmount.lte(0)) {
          return {
            duplicate: false as const,
            skipped: true as const,
            payment,
          };
        }
      } else {
        if (requestedDecimal.gt(remainingRefundable)) {
          throw new BadRequestAppException(
            `Nominal refund (Rp ${requestedDecimal.toNumber().toLocaleString()}) melebihi sisa dana yang dapat di-refund (Rp ${remainingRefundable.toNumber().toLocaleString()})`,
            ErrorCode.BAD_REQUEST,
            {
              requestedAmount: requestedDecimal.toNumber(),
              remainingRefundable: remainingRefundable.toNumber(),
            },
          );
        }
        effectiveAmount = requestedDecimal;
      }

      const initialRefundKey =
        input.idempotencyKey || `ref-${payment.id}-${Date.now()}`;

      const reservedRefund = await tx.refund.create({
        data: {
          paymentId: payment.id,
          amount: toIdrInt(effectiveAmount, 'EXACT'),
          reason: input.reason,
          status: 'PENDING',
          transactionId: initialRefundKey,
        },
      });

      const isFullyRefunded = totalRefunded
        .plus(effectiveAmount)
        .gte(paymentAmount);

      return {
        duplicate: false as const,
        skipped: false as const,
        payment,
        reservedRefund,
        effectiveAmount: effectiveAmount.toNumber(),
        initialRefundKey,
        isFullyRefunded,
      };
    });

    if (reservation.duplicate) {
      this.logger.log(
        `[Idempotent Refund] Returning existing refund id=${reservation.refund.id} for key=${input.idempotencyKey}`,
      );
      return serializeRefund(reservation.refund);
    }

    if (reservation.skipped) {
      this.logger.warn(
        `[Refund] Tidak ada sisa dana yang dapat direfund untuk paymentId=${input.paymentId}`,
      );
      return null;
    }

    const {
      payment,
      reservedRefund,
      effectiveAmount,
      initialRefundKey,
      isFullyRefunded,
    } = reservation;

    // Phase 2: Midtrans Direct Refund (outside DB row lock)
    let finalRefundKey = initialRefundKey;
    let directRefundSucceeded = false;

    if (
      this.midtransService.isDirectRefundSupported(payment.paymentMethod) &&
      payment.transactionId
    ) {
      try {
        const result = (await this.midtransService.refundTransaction(
          payment.transactionId,
          effectiveAmount,
          initialRefundKey,
        )) as any;
        if (result?.refund_key) {
          finalRefundKey = String(result.refund_key);
        }
        directRefundSucceeded = true;
      } catch (err: any) {
        this.logger.warn(
          `[Refund] Midtrans direct refund warning for payment=${payment.id}: ${err?.message || err}. Fallback ke ledger internal.`,
        );
      }
    }

    // Phase 3: Atomic finalization + immutable audit trail
    const finalizedRefund = await this.prisma.$transaction(async (tx) => {
      const updatedRefund = await tx.refund.update({
        where: { id: reservedRefund.id },
        data: {
          status: 'PROCESSED',
          transactionId: finalRefundKey,
        },
      });

      await tx.paymentLog.create({
        data: {
          paymentId: payment.id,
          status: input.logStatus,
          message: `${input.logMessagePrefix} Rp ${effectiveAmount.toLocaleString()}. Alasan: ${input.reason}`,
          rawData: {
            refundId: updatedRefund.id,
            amount: effectiveAmount,
            refundKey: finalRefundKey,
            directRefundSucceeded,
            ...input.auditMeta,
          },
        },
      });

      if (isFullyRefunded) {
        await tx.payment.update({
          where: { id: payment.id },
          data: { status: 'REFUNDED' },
        });
      }

      return updatedRefund;
    });

    // Phase 4: Post-commit domain event
    this.eventEmitter.emit('payment.refund_processed', {
      refundId: finalizedRefund.id,
      paymentId: payment.id,
      orderId: payment.orderId,
      amount: effectiveAmount,
      status: 'PROCESSED',
      destination: payment.paymentMethod,
      timestamp: new Date().toISOString(),
    });

    return serializeRefund(finalizedRefund);
  }

  /**
   * Standard RBAC-protected refund endpoint (`POST /api/v1/payments/refunds`).
   */
  async createRefund(dto: CreateRefundDto, actorUser?: any) {
    return this.executeClosedLoopRefund({
      paymentId: dto.paymentId,
      requestedAmount: dto.amount,
      reason: dto.reason,
      logStatus: 'refund_processed',
      logMessagePrefix: `Pengembalian dana diproses oleh ${actorUser?.email || actorUser?.id || 'system'} sebesar`,
      auditMeta: {
        actor: actorUser ? { id: actorUser.id, email: actorUser.email } : undefined,
      },
    });
  }

  /**
   * Admin Finance refund endpoint (`POST /api/v1/admin/payments/refunds`).
   */
  async processRefundForAdmin(dto: CreateAdminRefundDto, adminUser: any) {
    const fullReason = `[${dto.reasonCategory}] ${dto.reasonDetails}`;
    return this.executeClosedLoopRefund({
      paymentId: dto.paymentId,
      requestedAmount: dto.amount,
      reason: fullReason,
      logStatus: 'refund_processed_by_admin',
      logMessagePrefix: `Pengembalian dana diproses oleh admin (${adminUser?.email || adminUser?.id || 'admin'}) sebesar`,
      auditMeta: {
        adminUser: { id: adminUser?.id, email: adminUser?.email },
        reasonCategory: dto.reasonCategory,
        reasonDetails: dto.reasonDetails,
      },
    });
  }

  /**
   * Automated closed-loop refund triggered when a paid sub-order is cancelled before shipping.
   */
  async handleSubOrderCancelledRefund(payload: {
    subOrderId: string;
    parentOrderId: string;
    amount: number;
    reason: string;
    userId?: string;
  }) {
    try {
      this.logger.log(
        `[AutoRefund] Menerima event pembatalan: subOrderId=${payload.subOrderId}, parentOrderId=${payload.parentOrderId}, amount=Rp ${payload.amount}`,
      );

      const payment = await this.prisma.payment.findUnique({
        where: { orderId: payload.parentOrderId },
      });

      if (!payment || (payment.status !== 'PAID' && payment.status !== 'REFUNDED')) {
        this.logger.warn(
          `[AutoRefund] Pembayaran tidak ditemukan atau belum lunas untuk orderId=${payload.parentOrderId}`,
        );
        return;
      }

      const refund = await this.executeClosedLoopRefund({
        paymentId: payment.id,
        requestedAmount: payload.amount,
        reason: `[Auto-Refund Pembatalan] ${payload.reason || 'Dibatalkan sebelum dikirim'} (SubOrder: ${payload.subOrderId})`,
        logStatus: 'auto_refund_processed',
        logMessagePrefix: `Pengembalian dana otomatis atas pembatalan SubOrder #${payload.subOrderId} sebesar`,
        idempotencyKey: `ref-auto-${payment.id}-${payload.subOrderId}`,
        clampToRemaining: true,
        auditMeta: {
          subOrderId: payload.subOrderId,
          parentOrderId: payload.parentOrderId,
          reason: payload.reason,
        },
      });

      if (refund) {
        this.logger.log(
          `[AutoRefund] Berhasil merekam refund Rp ${refund.amount} untuk SubOrder #${payload.subOrderId}`,
        );
      }
    } catch (error) {
      this.logger.error(
        `[AutoRefund] Gagal memproses refund otomatis untuk SubOrder #${payload.subOrderId}`,
        error,
      );
    }
  }

  /**
   * Closed-loop auto-refund triggered when a late settlement webhook arrives after
   * the reservation expired and stock has already been sold to another buyer.
   */
  @OnEvent('order.late_payment_refund_required')
  async handleLatePaymentRefund(payload: {
    orderId: string;
    amount: number;
    reason?: string;
    userId?: string;
  }) {
    try {
      this.logger.warn(
        `[LatePaymentAutoRefund] Memproses refund otomatis orderId=${payload.orderId} amount=Rp ${payload.amount}`,
      );

      const payment = await this.prisma.payment.findUnique({
        where: { orderId: payload.orderId },
      });

      if (!payment || (payment.status !== 'PAID' && payment.status !== 'REFUNDED')) {
        this.logger.warn(
          `[LatePaymentAutoRefund] Payment belum berstatus PAID untuk orderId=${payload.orderId}`,
        );
        return;
      }

      const refund = await this.executeClosedLoopRefund({
        paymentId: payment.id,
        requestedAmount: payload.amount || Number(payment.amount),
        reason:
          payload.reason ||
          'Pembayaran diterima setelah batas waktu reservasi berakhir dan stok telah habis',
        logStatus: 'late_payment_auto_refund',
        logMessagePrefix:
          'Pengembalian dana otomatis akibat pembayaran terlambat & stok habis sebesar',
        idempotencyKey: `ref-late-${payment.id}`,
        clampToRemaining: true,
        auditMeta: {
          orderId: payload.orderId,
          userId: payload.userId,
          reason: payload.reason,
        },
      });

      if (refund) {
        this.logger.log(
          `[LatePaymentAutoRefund] Refund tercatat Rp ${refund.amount} untuk orderId=${payload.orderId}`,
        );
      }
    } catch (error) {
      this.logger.error(
        `[LatePaymentAutoRefund] Gagal memproses auto-refund orderId=${payload.orderId}`,
        error,
      );
    }
  }
}
