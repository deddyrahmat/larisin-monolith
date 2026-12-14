import { Injectable, Logger, Inject, Optional } from '@nestjs/common';
import { Decimal } from 'decimal.js';
import { ORDER_CONTRACT, type IOrderContract } from '../../order/contract/order.contract.js';
import {
  OrderPaymentRefundSummary,
  OrderPaymentReconciliationSummary,
} from '../contract/payment.contract.js';
import { EventEmitter2, OnEvent } from '@nestjs/event-emitter';
import { createPaginationMeta } from '../../../core/utils/pagination.js';
import {
  BadRequestAppException,
  ConflictAppException,
  ForbiddenAppException,
  NotFoundAppException,
} from '../../../core/exceptions/app.exception.js';
import { ErrorCode } from '../../../core/exceptions/error-codes.js';
import { PaymentPrismaService } from '../repository/payment-prisma.service.js';
import { MidtransService } from './midtrans.service.js';
import { PaymentReconciliationService } from './payment-reconciliation.service.js';
import { PaymentRefundService } from './payment-refund.service.js';
import { PaymentAdminService } from './payment-admin.service.js';
import { RedisService } from '../../notification/service/redis.service.js';
import { CreatePaymentDto, CreateRefundDto } from '../dto/payment.dto.js';
import { toIdrNumber } from '../../../core/domain/idr-money.policy.js';
import {
  resolveMidtransPaymentStatus,
  serializePayment,
} from '../utils/midtrans-metadata.util.js';
import {
  isOrderReservationExpired,
  resolvePaymentExpirationMinutes,
} from '../../order/domain/order-expiration.policy.js';
import {
  AdminPaymentQueryDto,
  AdminRefundQueryDto,
  CreateAdminRefundDto,
} from '../dto/admin-payment-query.dto.js';

const IDEMPOTENCY_RESULT_TTL_SEC = 300;
const IDEMPOTENCY_LOCK_TTL_SEC = 15;

/**
 * Application Facade & Core Checkout / IRIS Orchestrator for PaymentModule.
 *
 * Delegates specialized financial workflows to focused SRP domain services:
 * - PaymentReconciliationService (atomic webhook & status reconciliation + FDS guard)
 * - PaymentRefundService         (2-phase locked closed-loop refunds)
 * - PaymentAdminService          (admin reporting, gateway inquiry & order batch summaries)
 */
@Injectable()
export class PaymentService {
  private readonly logger = new Logger(PaymentService.name);
  private readonly inFlightCharges = new Map<string, Promise<any>>();

  constructor(
    private readonly prisma: PaymentPrismaService,
    private readonly midtransService: MidtransService,
    private readonly reconciliationService: PaymentReconciliationService,
    private readonly refundService: PaymentRefundService,
    private readonly adminService: PaymentAdminService,
    private readonly eventEmitter: EventEmitter2,
    @Inject(ORDER_CONTRACT) private readonly orderContract: IOrderContract,
    @Optional() private readonly redisService?: RedisService,
  ) {}

  private formatPaymentResponse(payment: any, transaction?: any) {
    const token =
      transaction?.token ||
      (payment.transactionToken?.startsWith('http')
        ? null
        : payment.transactionToken);
    const baseUrl = this.midtransService.getSnapVtwebBaseUrl();

    return {
      ...payment,
      amount: Number(payment.amount),
      gatewayGrossAmount:
        payment.gatewayGrossAmount === null || payment.gatewayGrossAmount === undefined
          ? null
          : Number(payment.gatewayGrossAmount),
      roundingAdjustment: Number(payment.roundingAdjustment ?? 0),
      snapToken: token || null,
      redirectUrl:
        transaction?.redirect_url ||
        (token ? `${baseUrl}${token}` : payment.transactionToken || null),
      vaNumber:
        transaction?.va_numbers?.[0]?.va_number || payment.vaNumber || null,
      bankCode:
        transaction?.va_numbers?.[0]?.bank?.toUpperCase() ||
        payment.bankCode ||
        null,
      qrCodeUrl:
        transaction?.actions?.find(
          (action: any) => action.name === 'generate-qr-code',
        )?.url || null,
      deeplinkUrl:
        transaction?.actions?.find(
          (action: any) => action.name === 'deeplink-redirect',
        )?.url || null,
    };
  }

  async createPayment(dto: CreatePaymentDto) {
    if (!dto.userId) {
      throw new BadRequestAppException(
        'User ID is required to process payment',
        ErrorCode.BAD_REQUEST,
        { orderId: dto.orderId },
      );
    }

    const orderData = await this.orderContract.getOrderById(dto.orderId);
    if (!orderData) {
      throw new NotFoundAppException('Order tidak ditemukan');
    }

    // Security Guard: Prevent cross-user IDOR payment initiation
    if (orderData.userId && orderData.userId !== dto.userId) {
      throw new ForbiddenAppException(
        'Anda tidak memiliki akses untuk membayar pesanan ini',
        ErrorCode.FORBIDDEN,
        { orderId: dto.orderId },
      );
    }

    // State Guard: Prevent paying cancelled, expired, or already-settled orders
    const orderStatus = String(orderData.status || '').toUpperCase();
    const orderPaymentStatus = String(orderData.paymentStatus || '').toUpperCase();
    if (orderStatus === 'CANCELLED') {
      throw new ConflictAppException(
        'Pesanan telah dibatalkan dan tidak dapat dibayar',
        orderPaymentStatus === 'EXPIRED'
          ? ErrorCode.ORDER_RESERVATION_EXPIRED
          : ErrorCode.ORDER_ALREADY_CANCELLED,
        {
          orderId: dto.orderId,
          status: orderStatus,
          expiredAt: orderData.paymentExpiresAt ?? undefined,
        },
      );
    }
    if (orderPaymentStatus === 'EXPIRED') {
      throw new ConflictAppException(
        'Batas waktu pemesanan telah berakhir. Silakan buat pesanan baru.',
        ErrorCode.ORDER_RESERVATION_EXPIRED,
        { orderId: dto.orderId, expiredAt: orderData.paymentExpiresAt ?? undefined },
      );
    }
    if (isOrderReservationExpired(orderData.paymentExpiresAt)) {
      throw new ConflictAppException(
        'Batas waktu pemesanan telah berakhir. Silakan buat pesanan baru.',
        ErrorCode.ORDER_RESERVATION_EXPIRED,
        { orderId: dto.orderId, expiredAt: orderData.paymentExpiresAt },
      );
    }
    if (orderPaymentStatus === 'PAID') {
      throw new ConflictAppException(
        `Payment already completed for order ${dto.orderId}`,
        ErrorCode.PAYMENT_FAILED,
        { orderId: dto.orderId },
      );
    }

    let realAmount: number;
    try {
      realAmount = toIdrNumber(orderData.totalAmount, 'EXACT');
    } catch {
      throw new BadRequestAppException(
        'Nominal pesanan harus berupa bilangan bulat Rupiah',
        ErrorCode.BAD_REQUEST,
        { orderId: dto.orderId },
      );
    }
    if (!Number.isFinite(realAmount) || realAmount <= 0) {
      throw new BadRequestAppException(
        'Nominal pesanan tidak valid untuk diproses pembayaran',
        ErrorCode.BAD_REQUEST,
        { orderId: dto.orderId },
      );
    }

    const existing = await this.prisma.payment.findUnique({
      where: { orderId: dto.orderId },
    });
    if (existing?.status === 'PAID') {
      throw new ConflictAppException(
        `Payment already completed for order ${dto.orderId}`,
        ErrorCode.PAYMENT_FAILED,
        { orderId: dto.orderId },
      );
    }
    if (
      existing?.status === 'PENDING' &&
      (!existing.expiresAt || existing.expiresAt > new Date())
    ) {
      return this.formatPaymentResponse(existing);
    }

    const safeExpirationMinutes = resolvePaymentExpirationMinutes(dto.paymentMethod);

    const transaction = (await this.midtransService.createTransaction({
      transaction_details: {
        order_id: dto.orderId,
        gross_amount: realAmount,
      },
      customer_details: {
        first_name: dto.customerName || 'Customer',
        email: dto.customerEmail || 'customer@example.com',
        user_id: dto.userId,
      },
      expiry: { unit: 'minutes', duration: safeExpirationMinutes },
      callbacks: this.midtransService.buildSnapCallbacks(dto.orderId),
    })) as any;

    const expiresAt = new Date(Date.now() + safeExpirationMinutes * 60_000);
    const payment = await this.prisma.payment.upsert({
      where: { orderId: dto.orderId },
      update: {
        paymentMethod: dto.paymentMethod || 'bank_transfer',
        transactionId: transaction.token || transaction.transaction_id || '',
        transactionToken: transaction.token || transaction.redirect_url || '',
        status: 'PENDING',
        expiresAt,
      },
      create: {
        orderId: dto.orderId,
        userId: dto.userId,
        amount: new Decimal(realAmount),
        paymentMethod: dto.paymentMethod || 'bank_transfer',
        transactionId: transaction.token || transaction.transaction_id || '',
        transactionToken: transaction.token || transaction.redirect_url || '',
        status: 'PENDING',
        expiresAt,
      },
    });

    await this.orderContract
      .syncPaymentExpiration(dto.orderId, expiresAt)
      .catch((syncErr) => {
        this.logger.warn(
          `[PaymentSync] Failed to sync paymentExpiresAt for orderId=${dto.orderId}: ${syncErr instanceof Error ? syncErr.message : String(syncErr)}`,
        );
      });

    return this.formatPaymentResponse(payment, transaction);
  }

  /**
   * Idempotent payment charge endpoint (`POST /api/v1/payments/charge`).
   * Deduplicates concurrent checkout clicks via Redis result cache + distributed mutex
   * with bounded in-process coalescing fallback.
   */
  async createPaymentWithIdempotency(
    dto: CreatePaymentDto,
    idempotencyKey?: string,
  ) {
    const cleanKey = idempotencyKey?.trim();
    if (!cleanKey) {
      return this.createPayment(dto);
    }

    const scopeKey = `${dto.userId || 'anon'}:${dto.orderId}:${cleanKey}`;
    const cacheKey = `idemp:payment:res:${scopeKey}`;
    const lockKey = `idemp:payment:lock:${scopeKey}`;

    // 1. Coalesce simultaneous in-process requests for the exact same idempotency key
    const existingPromise = this.inFlightCharges.get(scopeKey);
    if (existingPromise) {
      return existingPromise;
    }

    // 2. Check distributed Redis idempotency cache across replicas
    const redisClient = this.getRedisClientSafe();
    if (redisClient) {
      try {
        const cached = await redisClient.get(cacheKey);
        if (cached) {
          return JSON.parse(cached);
        }
      } catch (err: any) {
        this.logger.warn(`[Idempotency] Redis read skipped: ${err?.message || err}`);
      }
    }

    const workPromise = (async () => {
      let acquiredLock = false;
      if (redisClient) {
        try {
          const lockResult = await redisClient.set(
            lockKey,
            '1',
            'EX',
            IDEMPOTENCY_LOCK_TTL_SEC,
            'NX',
          );
          acquiredLock = lockResult === 'OK';
          if (!acquiredLock) {
            // Another instance is processing this exact charge; wait briefly then check cache/DB
            await new Promise((r) => setTimeout(r, 350));
            const cachedAfterWait = await redisClient.get(cacheKey);
            if (cachedAfterWait) {
              return JSON.parse(cachedAfterWait);
            }
          }
        } catch (err: any) {
          this.logger.warn(`[Idempotency] Redis lock skipped: ${err?.message || err}`);
        }
      }

      try {
        const result = await this.createPayment(dto);
        if (redisClient) {
          await redisClient
            .setex(cacheKey, IDEMPOTENCY_RESULT_TTL_SEC, JSON.stringify(result))
            .catch(() => {});
        }
        return result;
      } finally {
        if (redisClient && acquiredLock) {
          await redisClient.del(lockKey).catch(() => {});
        }
      }
    })();

    this.inFlightCharges.set(scopeKey, workPromise);
    try {
      return await workPromise;
    } finally {
      this.inFlightCharges.delete(scopeKey);
    }
  }

  private getRedisClientSafe() {
    try {
      const client = this.redisService?.getClient?.();
      if (client && client.status === 'ready') {
        return client;
      }
    } catch {
      // Redis not ready; gracefully fall back to in-process coalescing + DB upsert
    }
    return null;
  }

  async getPaymentByOrderId(
    orderId: string,
    userId: string,
    allowAdminRead = false,
  ) {
    const payment = await this.prisma.payment.findUnique({
      where: { orderId },
      include: { logs: true },
    });
    if (!payment) {
      throw new NotFoundAppException(
        `Payment not found for order ${orderId}`,
        ErrorCode.PAYMENT_NOT_FOUND,
        { orderId },
      );
    }
    if (!allowAdminRead && payment.userId !== userId) {
      throw new ForbiddenAppException(
        'Anda tidak memiliki akses ke pembayaran ini',
        ErrorCode.FORBIDDEN,
        { orderId, userId },
      );
    }
    return serializePayment(payment);
  }

  /**
   * Verifies whether an authenticated user (or platform admin) is authorized
   * to subscribe to realtime payment WebSocket updates for a given orderId.
   */
  async canAccessOrderPayment(
    orderId: string,
    userId: string,
    isAdmin = false,
  ): Promise<boolean> {
    if (!orderId || !userId) return false;
    if (isAdmin) return true;

    const payment = await this.prisma.payment.findUnique({
      where: { orderId },
      select: { userId: true },
    });
    if (payment) {
      return payment.userId === userId;
    }

    // Fallback: user may connect to waiting room immediately before payment row is persisted
    const order = await this.orderContract.getOrderById(orderId);
    return Boolean(order && order.userId === userId);
  }

  async getUserPayments(userId: string, limit = 10, offset = 0) {
    const safeLimit = Math.max(1, Math.min(limit, 50));
    const safeOffset = Math.max(0, offset);

    const [payments, total] = await Promise.all([
      this.prisma.payment.findMany({
        where: { userId },
        include: {
          logs: {
            orderBy: { createdAt: 'desc' },
            take: 5,
          },
        },
        orderBy: { createdAt: 'desc' },
        take: safeLimit,
        skip: safeOffset,
      }),
      this.prisma.payment.count({ where: { userId } }),
    ]);

    return {
      data: payments.map((payment) => serializePayment(payment)),
      meta: createPaginationMeta(
        total,
        Math.floor(safeOffset / safeLimit) + 1,
        safeLimit,
      ),
    };
  }

  async handleWebhookCallback(callbackData: any) {
    return this.reconciliationService.handleWebhookCallback(callbackData);
  }

  async reconcilePaymentStatus(
    payment: any,
    transactionStatus: string,
    transactionId?: string,
    rawData?: any,
  ) {
    return this.reconciliationService.reconcilePaymentStatus(
      payment,
      transactionStatus,
      transactionId,
      rawData,
    );
  }

  async getPaymentStatus(
    orderId: string,
    userId: string,
    allowAdminRead = false,
  ) {
    const payment = await this.getPaymentByOrderId(
      orderId,
      userId,
      allowAdminRead,
    );
    if (payment.status === 'PAID' || payment.status === 'REFUNDED') {
      return payment;
    }
    const status = (await this.midtransService.getTransactionStatus(
      payment.orderId || payment.transactionId || '',
    )) as any;
    return status?.transaction_status
      ? this.reconciliationService.reconcilePaymentStatus(
          payment,
          status.transaction_status,
          status.transaction_id,
          status,
        )
      : payment;
  }

  async cancelPayment(orderId: string, userId: string) {
    const payment = await this.getPaymentByOrderId(orderId, userId);
    if (payment.status === 'PAID' || payment.status === 'REFUNDED') {
      throw new ConflictAppException(
        'Cannot cancel a paid payment',
        ErrorCode.PAYMENT_FAILED,
        { orderId },
      );
    }
    const cancelTarget = payment.orderId || payment.transactionId;
    if (cancelTarget) {
      await this.midtransService
        .cancelTransaction(cancelTarget)
        .catch((error) =>
          this.logger.warn(`Failed to cancel Midtrans transaction: ${error}`),
        );
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      const claim = await tx.payment.updateMany({
        where: {
          id: payment.id,
          status: { notIn: ['PAID', 'REFUNDED'] },
        },
        data: { status: 'FAILED' },
      });

      if (claim.count === 0) {
        throw new ConflictAppException(
          'Cannot cancel a paid payment',
          ErrorCode.PAYMENT_FAILED,
          { orderId },
        );
      }

      await tx.paymentLog.create({
        data: {
          paymentId: payment.id,
          status: 'cancelled_by_user',
          message: 'Pembayaran dibatalkan oleh pengguna',
          rawData: { userId, orderId },
        },
      });

      return tx.payment.findUnique({
        where: { id: payment.id },
        include: { logs: true },
      });
    });

    return serializePayment(updated || payment);
  }

  /**
   * Used by OrderReservationSweeperScheduler & Order cancellation:
   * checks Midtrans first so a just-settled payment is reconciled to PAID rather than cancelled.
   */
  async cancelPendingPaymentIfExists(
    orderId: string,
    reason: string,
  ): Promise<{
    outcome: 'NO_PAYMENT' | 'CANCELLED' | 'ALREADY_PAID' | 'ALREADY_FINAL';
  }> {
    const payment = await this.prisma.payment.findUnique({
      where: { orderId },
      include: { logs: true },
    });

    if (!payment) {
      return { outcome: 'NO_PAYMENT' };
    }

    if (payment.status === 'PAID' || payment.status === 'REFUNDED') {
      return { outcome: 'ALREADY_PAID' };
    }

    if (payment.status === 'EXPIRED' || payment.status === 'FAILED') {
      return { outcome: 'ALREADY_FINAL' };
    }

    const targetRef = payment.orderId || payment.transactionId || '';
    if (targetRef) {
      try {
        const gatewayStatus = (await this.midtransService.getTransactionStatus(
          targetRef,
        )) as any;
        if (gatewayStatus?.transaction_status) {
          const resolvedStatus = resolveMidtransPaymentStatus(
            gatewayStatus.transaction_status,
            gatewayStatus.fraud_status ? String(gatewayStatus.fraud_status) : null,
          );
          if (resolvedStatus === 'PAID') {
            await this.reconciliationService.reconcilePaymentStatus(
              payment,
              gatewayStatus.transaction_status,
              gatewayStatus.transaction_id,
              gatewayStatus,
              {
                logStatus: 'sweeper_precheck_settled',
                logMessage:
                  'Transaksi terdeteksi sudah lunas di Midtrans saat sweeper melakukan pengecekan pra-pembatalan.',
              },
            );
            return { outcome: 'ALREADY_PAID' };
          }
        }
      } catch {
        // Transaction may not exist at Midtrans yet (e.g. user closed Snap before choosing channel)
      }

      await this.midtransService
        .cancelTransaction(targetRef)
        .catch(() => {});
    }

    const nextStatus = reason === 'PAYMENT_EXPIRED' ? 'EXPIRED' : 'FAILED';
    const transitioned = await this.prisma.$transaction(async (tx) => {
      const claim = await tx.payment.updateMany({
        where: {
          id: payment.id,
          status: { notIn: ['PAID', 'REFUNDED', 'EXPIRED', 'FAILED'] },
        },
        data: { status: nextStatus },
      });
      if (claim.count === 0) {
        const current = await tx.payment.findUnique({
          where: { id: payment.id },
          select: { status: true },
        });
        return current?.status === 'PAID' || current?.status === 'REFUNDED'
          ? ('ALREADY_PAID' as const)
          : ('ALREADY_FINAL' as const);
      }

      await tx.paymentLog.create({
        data: {
          paymentId: payment.id,
          status: nextStatus.toLowerCase(),
          message: `Pembayaran ditandai ${nextStatus} (${reason})`,
          rawData: { reason, orderId },
        },
      });
      return 'CANCELLED' as const;
    });

    return { outcome: transitioned };
  }

  async createRefund(dto: CreateRefundDto, actorUser?: any) {
    return this.refundService.createRefund(dto, actorUser);
  }

  @OnEvent('payout.initiate')
  async handlePayoutInitiation(payload: any) {
    const irisConfig = this.midtransService.getIrisRuntimeConfig();

    try {
      this.logger.log(
        `Initiating payout ref=${payload.referenceNo} (irisMode=${irisConfig.mode}, ` +
          `gross=${payload.grossAmount ?? payload.amount}, fee=${payload.disbursementFee ?? 0}, ` +
          `netTransfer=${payload.netAmount ?? payload.amount})`,
      );

      // Fail-Closed Guard: never silently simulate when misconfigured or in production lock violation
      if (irisConfig.misconfigurationReason) {
        this.logger.error(
          `[IRIS FAIL-CLOSED] Blocking payout ref=${payload.referenceNo}: ${irisConfig.misconfigurationReason}`,
        );
        this.eventEmitter.emit('payout.failed', {
          referenceNo: payload.referenceNo,
          status: 'FAILED',
          reason: `Konfigurasi Midtrans IRIS tidak valid: ${irisConfig.misconfigurationReason}`,
        });
        return;
      }

      if (irisConfig.mode === 'simulation') {
        const outcome = irisConfig.simulationOutcome;
        this.logger.log(
          `[IRIS SIMULATION] Simulating payout ref=${payload.referenceNo} with outcome=${outcome}`,
        );
        setTimeout(() => {
          if (outcome === 'failed') {
            this.eventEmitter.emit('payout.failed', {
              referenceNo: payload.referenceNo,
              status: 'FAILED',
              reason:
                'Simulated IRIS payout failure (MIDTRANS_IRIS_SIMULATION_OUTCOME=failed)',
            });
            return;
          }
          this.eventEmitter.emit('payout.completed', {
            referenceNo: payload.referenceNo,
            status: 'COMPLETED',
            transactionId: `iris-sim-${Date.now()}`,
          });
        }, 1500);
        return;
      }

      const result = await this.midtransService.createPayout(payload);

      this.eventEmitter.emit('payout.queued', {
        withdrawalId: payload.withdrawalId || payload.referenceNo,
        referenceNo: payload.referenceNo,
        irisReferenceNo: result.irisReferenceNo,
        status: result.status,
        autoApproved: result.autoApproved,
        mode: result.mode,
      });

      this.logger.log(
        `[IRIS ${result.mode.toUpperCase()}] Payout queued ref=${payload.referenceNo}, ` +
          `irisRef=${result.irisReferenceNo || 'N/A'}, status=${result.status}, autoApproved=${result.autoApproved}`,
      );
    } catch (error: any) {
      this.logger.error(
        `Failed to initiate payout for reference ${payload.referenceNo} (irisMode=${irisConfig.mode})`,
        error,
      );
      const gatewayReason =
        error?.ApiResponse?.error_message ||
        error?.ApiResponse?.errors?.join?.(', ') ||
        error?.message ||
        'Failed to communicate with Midtrans IRIS';
      this.eventEmitter.emit('payout.failed', {
        referenceNo: payload.referenceNo,
        status: 'FAILED',
        reason: gatewayReason,
      });
    }
  }

  /**
   * Handler: 'suborder.cancelled_refund_required'
   * Delegates closed-loop auto-refund to PaymentRefundService.
   */
  @OnEvent('suborder.cancelled_refund_required')
  async handleSubOrderCancelledRefund(payload: {
    subOrderId: string;
    parentOrderId: string;
    amount: number;
    reason: string;
    userId?: string;
  }) {
    return this.refundService.handleSubOrderCancelledRefund(payload);
  }

  verifyIrisWebhookSignature(
    signature: string,
    payload: unknown,
    rawBody?: Buffer | string,
  ): boolean {
    return this.midtransService.verifyIrisWebhookSignature(
      signature,
      payload,
      rawBody,
    );
  }

  async handleIrisWebhookCallback(callbackData: any) {
    const referenceNo = callbackData?.reference_no || callbackData?.alias_name;
    const rawStatus = String(
      callbackData?.status || callbackData?.transaction_status || '',
    )
      .trim()
      .toLowerCase();

    if (!referenceNo) {
      this.logger.warn('Received IRIS webhook without reference_no');
      return { success: false };
    }

    const isSuccess =
      rawStatus === 'completed' ||
      rawStatus === 'done' ||
      rawStatus === 'successful';
    const isFailed = rawStatus === 'failed' || rawStatus === 'rejected';
    const isIntermediate = rawStatus === 'queued' || rawStatus === 'processed';

    if (isSuccess) {
      this.logger.log(`[IRIS Webhook] Payout completed ref=${referenceNo}`);
      this.eventEmitter.emit('payout.completed', {
        referenceNo,
        status: 'COMPLETED',
        transactionId: callbackData.reference_no || referenceNo,
      });
    } else if (isFailed) {
      const reason =
        callbackData.error_message ||
        callbackData.reject_reason ||
        callbackData.error_code ||
        'Transfer failed at Midtrans IRIS';
      this.logger.warn(
        `[IRIS Webhook] Payout failed ref=${referenceNo}: ${reason}`,
      );
      this.eventEmitter.emit('payout.failed', {
        referenceNo,
        status: 'FAILED',
        reason,
      });
    } else if (isIntermediate) {
      this.logger.log(
        `[IRIS Webhook] Intermediate status='${rawStatus}' for ref=${referenceNo}`,
      );
    } else {
      this.logger.warn(
        `[IRIS Webhook] Unrecognized status='${rawStatus}' for ref=${referenceNo}`,
      );
    }

    return { success: true, referenceNo, status: rawStatus || 'unknown' };
  }

  // =========================================================================
  // Admin & Cross-Module Facade Delegations (100% Backward Compatible)
  // =========================================================================

  async getAllPaymentsForAdmin(query: AdminPaymentQueryDto) {
    return this.adminService.getAllPaymentsForAdmin(query);
  }

  async inquireGatewayStatusForAdmin(orderId: string) {
    return this.adminService.inquireGatewayStatusForAdmin(orderId);
  }

  async reconcilePaymentForAdmin(
    orderId: string,
    adminUser: any,
    notes: string,
  ) {
    return this.adminService.reconcilePaymentForAdmin(orderId, adminUser, notes);
  }

  async getAllRefundsForAdmin(query: AdminRefundQueryDto) {
    return this.adminService.getAllRefundsForAdmin(query);
  }

  async processRefundForAdmin(dto: CreateAdminRefundDto, adminUser: any) {
    return this.adminService.processRefundForAdmin(dto, adminUser);
  }

  async getPaymentsRefundSummaryByOrderIds(
    orderIds: string[],
  ): Promise<Map<string, OrderPaymentRefundSummary>> {
    return this.adminService.getPaymentsRefundSummaryByOrderIds(orderIds);
  }

  async getPaymentsReconciliationByOrderIds(
    orderIds: string[],
  ): Promise<Map<string, OrderPaymentReconciliationSummary>> {
    return this.adminService.getPaymentsReconciliationByOrderIds(orderIds);
  }
}
