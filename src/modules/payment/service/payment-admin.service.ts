import { Injectable, Logger } from '@nestjs/common';
import { PaymentStatus } from '@prisma/client-payment';
import { createPaginationMeta } from '../../../core/utils/pagination.js';
import {
  BadRequestAppException,
  ConflictAppException,
  NotFoundAppException,
} from '../../../core/exceptions/app.exception.js';
import { ErrorCode } from '../../../core/exceptions/error-codes.js';
import { PaymentPrismaService } from '../repository/payment-prisma.service.js';
import { MidtransService } from './midtrans.service.js';
import { PaymentReconciliationService } from './payment-reconciliation.service.js';
import { PaymentRefundService } from './payment-refund.service.js';
import {
  AdminPaymentQueryDto,
  AdminRefundQueryDto,
  CreateAdminRefundDto,
} from '../dto/admin-payment-query.dto.js';
import {
  OrderPaymentRefundSummary,
  OrderPaymentReconciliationSummary,
} from '../contract/payment.contract.js';
import {
  buildDateRangeFilter,
  calculateGatewayRoundingAdjustment,
  extractMidtransPaymentMetadata,
  isGatewayAmountMatched,
  isMidtransSettlementConfirmed,
  mapStatusCounts,
  resolveRefundDestinationMeta,
} from '../utils/midtrans-metadata.util.js';

@Injectable()
export class PaymentAdminService {
  private readonly logger = new Logger(PaymentAdminService.name);

  constructor(
    private readonly prisma: PaymentPrismaService,
    private readonly midtransService: MidtransService,
    private readonly reconciliationService: PaymentReconciliationService,
    private readonly refundService: PaymentRefundService,
  ) {}

  async getAllPaymentsForAdmin(query: AdminPaymentQueryDto) {
    const page = query.page || 1;
    const limit = query.limit || 20;
    const skip = (page - 1) * limit;

    const where: any = {};

    if (query.status && query.status !== 'ALL') {
      where.status = query.status as PaymentStatus;
    }

    if (query.paymentMethod && query.paymentMethod !== 'ALL') {
      where.paymentMethod = query.paymentMethod;
    }

    const createdAtFilter = buildDateRangeFilter(query.startDate, query.endDate);
    if (createdAtFilter) {
      where.createdAt = createdAtFilter;
    }

    if (query.search && query.search.trim() !== '') {
      const s = query.search.trim();
      where.OR = [
        { orderId: { contains: s, mode: 'insensitive' } },
        { transactionId: { contains: s, mode: 'insensitive' } },
        { vaNumber: { contains: s, mode: 'insensitive' } },
        { userId: { contains: s, mode: 'insensitive' } },
      ];
    }

    const sortBy = query.sortBy || 'createdAt';
    const sortOrder = query.sortOrder || 'desc';
    const orderBy: Record<string, 'asc' | 'desc'> = { [sortBy]: sortOrder };

    const [payments, total, paidAggregate, statusCounts, totalCount] =
      await Promise.all([
        this.prisma.payment.findMany({
          where,
          orderBy,
          skip,
          take: limit,
          include: {
            logs: {
              orderBy: { createdAt: 'desc' },
              take: 5,
            },
          },
        }),
        this.prisma.payment.count({ where }),
        this.prisma.payment.aggregate({
          _sum: { amount: true },
          where: { status: 'PAID' },
        }),
        this.prisma.payment.groupBy({
          by: ['status'],
          _count: { status: true },
        }),
        this.prisma.payment.count(),
      ]);

    const countsMap = mapStatusCounts(statusCounts);

    const summary = {
      totalGmv: Number(paidAggregate._sum.amount || 0),
      paidCount: countsMap['PAID'] || 0,
      pendingCount: countsMap['PENDING'] || 0,
      failedCount: countsMap['FAILED'] || 0,
      expiredCount: countsMap['EXPIRED'] || 0,
      refundedCount: countsMap['REFUNDED'] || 0,
      totalCount,
    };

    return {
      data: payments.map((payment) => ({
        ...payment,
        amount: Number(payment.amount),
        gatewayGrossAmount:
          payment.gatewayGrossAmount === null ? null : Number(payment.gatewayGrossAmount),
        roundingAdjustment: Number(payment.roundingAdjustment ?? 0),
      })),
      meta: createPaginationMeta(total, page, limit),
      summary,
    };
  }

  async inquireGatewayStatusForAdmin(orderId: string) {
    const payment = await this.prisma.payment.findUnique({
      where: { orderId },
      include: {
        logs: {
          orderBy: { createdAt: 'desc' },
          take: 20,
        },
      },
    });

    if (!payment) {
      throw new NotFoundAppException(
        `Transaksi pembayaran tidak ditemukan untuk order ${orderId}`,
        ErrorCode.PAYMENT_NOT_FOUND,
        { orderId },
      );
    }

    let gatewayStatus: any = null;
    try {
      gatewayStatus = (await this.midtransService.getTransactionStatus(
        payment.orderId || payment.transactionId || '',
      )) as any;
    } catch (err: any) {
      this.logger.warn(
        `Gateway inquiry failed for order ${orderId}: ${err?.message || err}`,
      );
      gatewayStatus = {
        error: true,
        message: err?.message || 'Gagal menghubungi server Midtrans',
      };
    }

    const fraudChallenge =
      String(gatewayStatus?.transaction_status || '').toLowerCase() === 'capture' &&
      String(gatewayStatus?.fraud_status || '').toLowerCase() === 'challenge';

    const isSettlement = isMidtransSettlementConfirmed(
      gatewayStatus?.transaction_status,
      gatewayStatus?.fraud_status,
    );
    const amountMatch = isGatewayAmountMatched(
      gatewayStatus?.gross_amount,
      Number(payment.amount),
    );
    const roundingDifference = calculateGatewayRoundingAdjustment(
      gatewayStatus?.gross_amount,
      payment.amount,
    );
    const canReconcile = isSettlement && amountMatch && payment.status !== 'PAID';
    const canReconcileWithVariance =
      isSettlement &&
      !fraudChallenge &&
      payment.status !== 'PAID' &&
      roundingDifference !== null &&
      Math.abs(roundingDifference) >= 1 &&
      Math.abs(roundingDifference) <= 2;

    return {
      internalPayment: {
        ...payment,
        amount: Number(payment.amount),
        gatewayGrossAmount:
          payment.gatewayGrossAmount === null ? null : Number(payment.gatewayGrossAmount),
        roundingAdjustment: Number(payment.roundingAdjustment ?? 0),
      },
      gatewayStatus,
      matchStatus: {
        amountMatch,
        isSettlement,
        fraudChallenge,
        canReconcile,
        roundingDifference,
        canReconcileWithVariance,
        recommendedAction: canReconcile
          ? 'SETTLE_AS_PAID'
          : canReconcileWithVariance
            ? 'SETTLE_WITH_ROUNDING_ADJUSTMENT'
          : payment.status === 'PAID'
            ? 'ALREADY_PAID'
            : fraudChallenge
              ? 'REVIEW_FDS_CHALLENGE'
              : 'WAIT_OR_INVESTIGATE',
      },
    };
  }

  async reconcilePaymentForAdmin(
    orderId: string,
    adminUser: any,
    notes: string,
  ) {
    const payment = await this.prisma.payment.findUnique({
      where: { orderId },
    });

    if (!payment) {
      throw new NotFoundAppException(
        `Transaksi pembayaran tidak ditemukan untuk order ${orderId}`,
        ErrorCode.PAYMENT_NOT_FOUND,
        { orderId },
      );
    }

    if (payment.status === 'PAID') {
      throw new ConflictAppException(
        'Transaksi pembayaran ini sudah berstatus PAID',
        ErrorCode.PAYMENT_FAILED,
        { orderId },
      );
    }

    const gatewayStatus = (await this.midtransService.getTransactionStatus(
      payment.orderId || payment.transactionId || '',
    )) as any;

    const txStatus = String(gatewayStatus?.transaction_status || '').toLowerCase();
    const fraudStatus = String(gatewayStatus?.fraud_status || '').toLowerCase();

    if (txStatus === 'capture' && fraudStatus === 'challenge') {
      throw new BadRequestAppException(
        "Transaksi berstatus 'capture' namun ditahan oleh Midtrans FDS (fraud_status: 'challenge'). Setujui terlebih dahulu di Midtrans Dashboard sebelum rekonsiliasi.",
        ErrorCode.PAYMENT_FAILED,
        { gatewayStatus },
      );
    }

    if (!isMidtransSettlementConfirmed(txStatus, fraudStatus)) {
      throw new BadRequestAppException(
        `Midtrans menyatakan transaksi berstatus '${gatewayStatus?.transaction_status || 'UNKNOWN'}'. Rekonsiliasi hanya dapat diproses jika status bank adalah 'settlement' atau 'capture' (fraud_status: 'accept').`,
        ErrorCode.PAYMENT_FAILED,
        { gatewayStatus },
      );
    }

    const roundingDifference = calculateGatewayRoundingAdjustment(
      gatewayStatus?.gross_amount,
      payment.amount,
    );
    const amountMatches = isGatewayAmountMatched(
      gatewayStatus?.gross_amount,
      Number(payment.amount),
    );
    const varianceAllowed =
      roundingDifference !== null && Math.abs(roundingDifference) >= 1 && Math.abs(roundingDifference) <= 2;
    if (!amountMatches && !varianceAllowed) {
      throw new BadRequestAppException(
        `Nominal di bank (Rp ${gatewayStatus?.gross_amount || 0}) tidak cocok dengan nominal tagihan sistem (Rp ${payment.amount})`,
        ErrorCode.BAD_REQUEST,
        {
          grossNum: gatewayStatus?.gross_amount
            ? Number.parseFloat(gatewayStatus.gross_amount)
            : 0,
          paymentAmount: payment.amount,
          roundingDifference,
        },
      );
    }

    return this.reconciliationService.reconcilePaymentStatus(
      payment,
      gatewayStatus.transaction_status,
      gatewayStatus.transaction_id,
      gatewayStatus,
      {
        logStatus: 'reconciled_by_admin',
        logMessage: `Status disinkronkan ke PAID oleh admin (${adminUser?.email || adminUser?.id || 'admin'}). Catatan: ${notes}`,
        logRawData: {
          adminUser: { id: adminUser?.id, email: adminUser?.email },
          notes,
          gatewayStatus,
        },
        paidAtOverride: gatewayStatus.settlement_time
          ? new Date(gatewayStatus.settlement_time)
          : new Date(),
        allowRoundingVariance: varianceAllowed && !amountMatches,
      },
    );
  }

  async getAllRefundsForAdmin(query: AdminRefundQueryDto) {
    const page = query.page || 1;
    const limit = query.limit || 20;
    const skip = (page - 1) * limit;

    const where: any = {};

    if (query.status && query.status !== 'ALL') {
      where.status = query.status as any;
    }

    const createdAtFilter = buildDateRangeFilter(query.startDate, query.endDate);
    if (createdAtFilter) {
      where.createdAt = createdAtFilter;
    }

    if (query.search && query.search.trim() !== '') {
      const s = query.search.trim();
      where.OR = [
        { id: { contains: s, mode: 'insensitive' } },
        { paymentId: { contains: s, mode: 'insensitive' } },
        { reason: { contains: s, mode: 'insensitive' } },
        { transactionId: { contains: s, mode: 'insensitive' } },
      ];
    }

    const sortBy = query.sortBy || 'createdAt';
    const sortOrder = query.sortOrder || 'desc';
    const orderBy: Record<string, 'asc' | 'desc'> = { [sortBy]: sortOrder };

    const [refunds, total, amountAggregate, statusCounts, totalCount] =
      await Promise.all([
        this.prisma.refund.findMany({
          where,
          orderBy,
          skip,
          take: limit,
        }),
        this.prisma.refund.count({ where }),
        this.prisma.refund.aggregate({
          _sum: { amount: true },
        }),
        this.prisma.refund.groupBy({
          by: ['status'],
          _count: { status: true },
        }),
        this.prisma.refund.count(),
      ]);

    const countsMap = mapStatusCounts(statusCounts);

    const summary = {
      totalRefundAmount: Number(amountAggregate._sum.amount || 0),
      processedCount: countsMap['PROCESSED'] || 0,
      pendingCount: countsMap['PENDING'] || 0,
      approvedCount: countsMap['APPROVED'] || 0,
      rejectedCount: countsMap['REJECTED'] || 0,
      failedCount: countsMap['FAILED'] || 0,
      totalCount,
    };

    return {
      data: refunds.map((refund) => ({
        ...refund,
        amount: Number(refund.amount),
      })),
      meta: createPaginationMeta(total, page, limit),
      summary,
    };
  }

  async processRefundForAdmin(dto: CreateAdminRefundDto, adminUser: any) {
    return this.refundService.processRefundForAdmin(dto, adminUser);
  }

  /**
   * Batch resolver pembayaran dan pengembalian dana untuk Parent Orders.
   * Digunakan oleh OrderModule untuk transparansi status pembayaran & refund (O(n) lookup).
   */
  async getPaymentsRefundSummaryByOrderIds(
    orderIds: string[],
  ): Promise<Map<string, OrderPaymentRefundSummary>> {
    const map = new Map<string, OrderPaymentRefundSummary>();
    if (!orderIds || orderIds.length === 0) return map;

    const uniqueOrderIds = Array.from(new Set(orderIds.filter(Boolean)));
    if (uniqueOrderIds.length === 0) return map;

    try {
      const payments = await this.prisma.payment.findMany({
        where: { orderId: { in: uniqueOrderIds } },
        include: {
          logs: {
            where: {
              status: { in: ['settlement', 'capture', 'auto_refund_processed'] },
            },
            orderBy: { createdAt: 'desc' },
            take: 3,
          },
        },
      });

      const paymentIds = payments.map((p) => p.id);
      const refunds =
        paymentIds.length > 0
          ? await this.prisma.refund.findMany({
              where: { paymentId: { in: paymentIds } },
              orderBy: { createdAt: 'desc' },
            })
          : [];

      // O(1) lookup map: latest refund per paymentId
      const latestRefundByPaymentId = new Map<string, (typeof refunds)[number]>();
      for (const r of refunds) {
        if (!latestRefundByPaymentId.has(r.paymentId)) {
          latestRefundByPaymentId.set(r.paymentId, r);
        }
      }

      for (const p of payments) {
        let method = (p.paymentMethod || 'bank_transfer').toLowerCase();
        let bank = p.bankCode ? p.bankCode.toLowerCase() : null;

        if ((method === 'bank_transfer' || !method) && !bank && p.logs?.length) {
          for (const l of p.logs) {
            const extracted = extractMidtransPaymentMetadata(
              l.rawData as Record<string, any>,
              { paymentMethod: method, bankCode: bank },
            );
            method = extracted.paymentMethod;
            bank = extracted.bankCode;
            if (method !== 'bank_transfer' || bank) break;
          }
        }

        const { destinationLabel, estimatedSla } = resolveRefundDestinationMeta(
          method,
          bank,
        );
        const matchedRefund = latestRefundByPaymentId.get(p.id);

        map.set(p.orderId, {
          orderId: p.orderId,
          paymentMethod: method,
          bankCode: bank,
          destinationLabel,
          estimatedSla,
          paidAt: p.paidAt?.toISOString() || null,
          paymentStatus: p.status,
          refund: matchedRefund
            ? {
                id: matchedRefund.id,
                amount: Number(matchedRefund.amount),
                status: (matchedRefund.status as any) || 'PROCESSED',
                transactionId: matchedRefund.transactionId,
                reason: matchedRefund.reason,
                processedAt: matchedRefund.createdAt.toISOString(),
              }
            : null,
        });
      }
    } catch (err: any) {
      this.logger.error(
        `Error resolving payments refund summary: ${err?.message || err}`,
        err,
      );
    }

    return map;
  }

  async getPaymentsReconciliationByOrderIds(
    orderIds: string[],
  ): Promise<Map<string, OrderPaymentReconciliationSummary>> {
    const uniqueIds = Array.from(new Set(orderIds.filter(Boolean)));
    const result = new Map<string, OrderPaymentReconciliationSummary>();
    if (uniqueIds.length === 0) return result;

    const payments = await this.prisma.payment.findMany({
      where: { orderId: { in: uniqueIds } },
      select: {
        id: true,
        orderId: true,
        amount: true,
        gatewayGrossAmount: true,
        roundingAdjustment: true,
        paymentMethod: true,
        status: true,
      },
    });
    for (const payment of payments) {
      result.set(payment.orderId, {
        orderId: payment.orderId,
        paymentId: payment.id,
        amount: Number(payment.amount),
        gatewayGrossAmount:
          payment.gatewayGrossAmount === null
            ? null
            : Number(payment.gatewayGrossAmount),
        roundingAdjustment: Number(payment.roundingAdjustment ?? 0),
        paymentMethod: payment.paymentMethod,
        status: payment.status,
      });
    }
    return result;
  }
}
