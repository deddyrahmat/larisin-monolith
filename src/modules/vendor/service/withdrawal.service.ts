import {
  Injectable,
  Inject,
  Logger,
} from '@nestjs/common';
import { EventEmitter2, OnEvent } from '@nestjs/event-emitter';
import { VendorPrismaService } from '../repository/vendor-prisma.service.js';
import { WalletService } from '../service/wallet.service.js';
import { VendorService } from '../service/vendor.service.js';
import { OtpService } from '../../notification/service/otp.service.js';
import { WithdrawalStatus } from '@prisma/client-vendor';
import { Decimal } from 'decimal.js';
import {
  CreateWithdrawalDto,
  ApproveWithdrawalDto,
  RejectWithdrawalDto,
  VendorWithdrawalQueryDto,
} from '../dto/withdrawal.dto.js';
import { AdminWithdrawalQueryDto } from '../dto/admin-vendor-query.dto.js';

import { createPaginationMeta } from '../../../core/utils/pagination.js';
import {
  BadRequestAppException,
  NotFoundAppException,
} from '../../../core/exceptions/app.exception.js';
import { ErrorCode } from '../../../core/exceptions/error-codes.js';
import { OtpPurpose } from '../../notification/dto/otp.dto.js';
import { toIdrInt } from '../../../core/domain/idr-money.policy.js';

@Injectable()
export class WithdrawalService {
  private readonly logger = new Logger(WithdrawalService.name);

  constructor(
    private prisma: VendorPrismaService,
    private walletService: WalletService,
    private shopService: VendorService,
    private eventEmitter: EventEmitter2,
    private otpService: OtpService,
  ) {}

  /**
   * Menghitung rincian biaya transfer Midtrans IRIS (ditanggung vendor, default Rp 5.000).
   * Menggunakan Decimal untuk presisi finansial (anti floating-point error).
   */
  private calculateDisbursementBreakdown(grossAmount: Decimal): {
    grossAmount: Decimal;
    fee: Decimal;
    netAmount: Decimal;
  } {
    const rawFee = Number.parseInt(
      process.env.MIDTRANS_IRIS_DISBURSEMENT_FEE || '5000',
      10,
    );
    const safeFee = Number.isFinite(rawFee) && rawFee >= 0 ? rawFee : 5000;
    const fee = new Decimal(safeFee);
    const netAmount = grossAmount.minus(fee);

    if (netAmount.lte(0)) {
      throw new BadRequestAppException(
        `Nominal penarikan harus lebih besar dari biaya transfer Midtrans IRIS (Rp ${safeFee.toLocaleString('id-ID')}).`,
        ErrorCode.BAD_REQUEST,
      );
    }

    return { grossAmount, fee, netAmount };
  }

  /**
   * Request OTP for withdrawal
   */
  async sendWithdrawalOtp(shopId: string, requestingUserId: string) {
    const shopDetail = await this.prisma.shop.findUnique({ where: { id: shopId } });
    if (!shopDetail) throw new NotFoundAppException('Shop tidak ditemukan');

    if (shopDetail.userId !== requestingUserId) {
      throw new BadRequestAppException('Anda tidak memiliki akses ke toko ini', ErrorCode.FORBIDDEN);
    }

    const userInfo = await this.shopService.getUserInfo(shopDetail.userId);
    if (!userInfo || !userInfo.email) {
      throw new BadRequestAppException('Data email penjual tidak ditemukan', ErrorCode.BAD_REQUEST);
    }

    return this.otpService.sendOtp({
      identifier: userInfo.email,
      purpose: OtpPurpose.WITHDRAWAL,
      name: userInfo.name,
    });
  }

  /**
   * Create withdrawal request (seller)
   */
  async createWithdrawal(createWithdrawalDto: CreateWithdrawalDto) {
    const { shopId, amount, shopBankAccountId, otpCode } = createWithdrawalDto;
    
    let bankCode = createWithdrawalDto.bankCode || createWithdrawalDto.bankName;
    let bankAccountNumber = createWithdrawalDto.bankAccountNumber || createWithdrawalDto.accountNumber;
    let bankAccountName = createWithdrawalDto.bankAccountName || createWithdrawalDto.accountName;

    if (!shopId) {
      throw new BadRequestAppException('ID Toko wajib disertakan', ErrorCode.BAD_REQUEST, { createWithdrawalDto });
    }

    // Lapis 1: Otentikasi OTP (Gatekeeper)
    const shopDetail = await this.prisma.shop.findUnique({ where: { id: shopId } });
    if (!shopDetail) throw new NotFoundAppException('Shop tidak ditemukan');

    const userInfo = await this.shopService.getUserInfo(shopDetail.userId);
    if (!userInfo || !userInfo.email) {
      throw new BadRequestAppException('Data email penjual tidak ditemukan', ErrorCode.BAD_REQUEST);
    }

    try {
      await this.otpService.verifyOtp({
        identifier: userInfo.email,
        otp: otpCode,
        purpose: OtpPurpose.WITHDRAWAL,
      });
    } catch (error: any) {
      throw new BadRequestAppException(error.message || 'OTP tidak valid atau kedaluwarsa', ErrorCode.BAD_REQUEST);
    }

    // Lapis 2: Single Active Ticket (Tiket Aktif Tunggal)
    const activeTicket = await this.prisma.withdrawal.findFirst({
      where: {
        shopId,
        status: { in: [WithdrawalStatus.PENDING_REVIEW, WithdrawalStatus.PROCESSING] }
      }
    });
    if (activeTicket) {
      throw new BadRequestAppException(
        'Anda memiliki penarikan yang sedang diproses. Harap tunggu hingga selesai.',
        ErrorCode.BAD_REQUEST
      );
    }

    if (shopBankAccountId) {
      const bankAccount = await this.prisma.shopBankAccount.findUnique({
        where: { id: shopBankAccountId },
      });

      if (!bankAccount || bankAccount.shopId !== shopId) {
        throw new BadRequestAppException('Rekening bank tidak valid', ErrorCode.BAD_REQUEST);
      }

      if (bankAccount.status !== 'READY' || bankAccount.isBlocked) {
        throw new BadRequestAppException('Rekening bank tidak dapat digunakan saat ini', ErrorCode.BAD_REQUEST);
      }

      bankCode = bankAccount.bankCode;
      bankAccountNumber = bankAccount.bankAccountNumber;
      bankAccountName = bankAccount.bankAccountName;

      this.prisma.shopBankAccount.update({
        where: { id: shopBankAccountId },
        data: { lastUsedAt: new Date() }
      }).catch(err => this.logger.error(`Failed to update lastUsedAt for bank account`, err));
    }

    if (!bankCode || !bankAccountNumber || !bankAccountName) {
      throw new BadRequestAppException('Data rekening bank tidak lengkap', ErrorCode.BAD_REQUEST);
    }

    let amountDecimal: Decimal;
    try {
      amountDecimal = toIdrInt(amount, 'EXACT');
    } catch {
      throw new BadRequestAppException(
        'Nominal penarikan harus berupa bilangan bulat Rupiah',
        ErrorCode.BAD_REQUEST,
        { shopId, amount },
      );
    }
    const minWithdrawal = new Decimal(100000); // Rp 100.000 (Standar withdrawal-system doc)
    const bufferBalance = new Decimal(600000); // Rp 600.000 (Deposito Wajib / Buffer Balance)

    if (amountDecimal.lt(minWithdrawal)) {
      throw new BadRequestAppException(
        'Minimal penarikan dana adalah Rp 100.000 per transaksi.',
        ErrorCode.BAD_REQUEST,
      );
    }

    // Validasi & hitung potongan biaya transfer Midtrans IRIS (ditanggung vendor)
    const breakdown = this.calculateDisbursementBreakdown(amountDecimal);

    // Transaction to ensure atomicity (Pessimistic Locking representation)
    const { withdrawal, payload, isAutoApprove } = await this.prisma.$transaction(async (tx) => {
      // Locking the wallet row - mapped to "seller_wallets"
      const wallets: any[] = await tx.$queryRaw`SELECT * FROM "seller_wallets" WHERE "shopId" = ${shopId} FOR UPDATE`;
      const wallet = wallets[0];

      if (!wallet) {
        throw new NotFoundAppException('Dompet toko tidak ditemukan', ErrorCode.WALLET_NOT_FOUND);
      }

      const currentBalance = new Decimal(wallet.balance.toString());

      // Validasi Lapis 3: Kecukupan Saldo & Deposito Buffer Balance (Rp 600.000)
      if (currentBalance.lt(bufferBalance)) {
        throw new BadRequestAppException(
          'Saldo toko Anda belum mencapai batas minimal saldo pengaman / deposito wajib (Rp 600.000). Penarikan belum dapat dilakukan.',
          ErrorCode.BAD_REQUEST,
        );
      }

      const maxWithdrawable = currentBalance.minus(bufferBalance);
      if (amountDecimal.gt(maxWithdrawable)) {
        throw new BadRequestAppException(
          `Nominal penarikan (Rp ${amountDecimal.toNumber().toLocaleString('id-ID')}) melebihi saldo yang dapat ditarik. Saldo toko wajib menyisakan deposito minimal Rp 600.000 sebagai saldo pengaman operasional (Maksimal penarikan saat ini: Rp ${maxWithdrawable.toNumber().toLocaleString('id-ID')}).`,
          ErrorCode.BAD_REQUEST,
        );
      }

      // Validasi Limit Bulanan untuk Toko Tier BASIC
      if (wallet.tier === 'BASIC' && wallet.monthlyWithdrawalLimit) {
        const monthlyLimit = new Decimal(wallet.monthlyWithdrawalLimit.toString());
        const monthlyWithdrawn = new Decimal(wallet.monthlyWithdrawnAmount?.toString() || '0');
        if (monthlyWithdrawn.plus(amountDecimal).gt(monthlyLimit)) {
          throw new BadRequestAppException(
            'Penarikan melebihi batas limit bulanan untuk toko tier BASIC. Silakan lakukan verifikasi toko untuk penarikan tanpa limit.',
            ErrorCode.BAD_REQUEST,
          );
        }
      }

      // Validasi Lapis 4: Routing & Kuota Akumulasi Harian (Pencegahan Smurfing)
      const todayStart = new Date();
      todayStart.setHours(0, 0, 0, 0);

      const dailyAggregation = await tx.withdrawal.aggregate({
        _sum: { amount: true },
        where: {
          shopId,
          createdAt: { gte: todayStart },
          status: { in: [WithdrawalStatus.SUCCESS, WithdrawalStatus.PROCESSING, WithdrawalStatus.PENDING_REVIEW] }
        }
      });
      const accumulatedToday = new Decimal(dailyAggregation._sum.amount || 0);
      const totalWithNewRequest = accumulatedToday.plus(amountDecimal);

      // Jalur Ekspres (Akumulasi <= Rp 10 Juta): Auto-approve (PROCESSING) & kirim payout.initiate
      // Jalur Reguler (Akumulasi > Rp 10 Juta): Manual Review oleh Finance (PENDING_REVIEW)
      const maxDailyExpress = new Decimal(10000000); // Rp 10.000.000
      const isAutoApprove = totalWithNewRequest.lte(maxDailyExpress);
      const initialStatus = isAutoApprove ? WithdrawalStatus.PROCESSING : WithdrawalStatus.PENDING_REVIEW;

      // Deduct active balance and move to frozen (Escrow logic via WalletService transaction equivalent)
      // Since we are inside Prisma transaction, we must do it via `tx`
      await tx.sellerWallet.update({
        where: { id: wallet.id },
        data: {
          balance: { decrement: amountDecimal },
          frozenBalance: { increment: amountDecimal }
        }
      });

      const withdrawal = await tx.withdrawal.create({
        data: {
          shopId,
          walletId: wallet.id,
          amount: amountDecimal,
          status: initialStatus,
          shopBankAccountId: createWithdrawalDto.shopBankAccountId || null,
          bankCode,
          bankAccountNumber,
          bankAccountName,
        },
      });

      // Maintain Double-Entry Immutable Ledger (mencatat nominal gross & rincian potongan IRIS)
      await tx.walletTransaction.create({
        data: {
          walletId: wallet.id,
          transactionType: 'DEBIT',
          amount: amountDecimal,
          description: `Pengajuan penarikan dana #${withdrawal.id} ke ${bankCode} ${bankAccountNumber} (Gross Rp ${breakdown.grossAmount.toNumber().toLocaleString('id-ID')}, Biaya IRIS Rp ${breakdown.fee.toNumber().toLocaleString('id-ID')}, Net Rp ${breakdown.netAmount.toNumber().toLocaleString('id-ID')})`,
          referenceId: withdrawal.id,
        },
      });

      const payload = {
        withdrawalId: withdrawal.id,
        shopId: withdrawal.shopId,
        userId: shopDetail.userId,
        // Nominal BERSIH (gross - Rp 5.000) yang ditransfer via Midtrans IRIS ke rekening vendor
        amount: breakdown.netAmount.toNumber(),
        grossAmount: breakdown.grossAmount.toNumber(),
        disbursementFee: breakdown.fee.toNumber(),
        netAmount: breakdown.netAmount.toNumber(),
        bankCode,
        bankAccountNumber,
        bankAccountName,
        referenceNo: withdrawal.id, // Idempotency Key
        description: `Penarikan saldo dari toko ${shopId}`,
      };

      return { withdrawal, payload, isAutoApprove };
    });

    // Post-commit event emission prevents race conditions with async IRIS payout handlers
    this.eventEmitter.emit('vendor.withdrawal_requested', {
      ...payload,
      timestamp: new Date().toISOString(),
    });

    // Jika Auto Approve, trigger PaymentModule via Event setelah transaksi DB commit
    if (isAutoApprove) {
      this.eventEmitter.emit('payout.initiate', payload);
    }

    return withdrawal;
  }

  /**
   * Get withdrawal by ID
   */
  async getWithdrawalById(withdrawalId: string) {
    const withdrawal = await this.prisma.withdrawal.findUnique({
      where: { id: withdrawalId },
      include: { wallet: { include: { shop: true } } },
    });

    if (!withdrawal) {
      throw new NotFoundAppException(
        'Withdrawal not found',
        ErrorCode.NOT_FOUND,
        { withdrawalId },
      );
    }

    return withdrawal;
  }

  /**
   * Get all withdrawals for a shop with pagination, search, status filter, date range, and sorting
   */
  async getShopWithdrawals(
    shopId: string,
    queryOrStatus?: VendorWithdrawalQueryDto | WithdrawalStatus | string,
  ) {
    const isDto = typeof queryOrStatus === 'object' && queryOrStatus !== null;
    const page = isDto ? Math.max(1, Number(queryOrStatus.page) || 1) : 1;
    const limit = isDto ? Math.max(1, Math.min(100, Number(queryOrStatus.limit) || 20)) : 20;
    const skip = (page - 1) * limit;

    const statusParam = isDto ? queryOrStatus.status : (typeof queryOrStatus === 'string' ? queryOrStatus : undefined);
    const search = isDto && queryOrStatus.search ? queryOrStatus.search.trim() : undefined;
    const startDate = isDto ? queryOrStatus.startDate : undefined;
    const endDate = isDto ? queryOrStatus.endDate : undefined;
    const sortBy = isDto && queryOrStatus.sortBy ? queryOrStatus.sortBy : 'createdAt';
    const sortOrder = isDto && queryOrStatus.sortOrder
      ? (queryOrStatus.sortOrder.toLowerCase() === 'asc' ? 'asc' : 'desc')
      : 'desc';

    const where: any = { shopId };

    if (statusParam && statusParam !== 'ALL') {
      if (Object.values(WithdrawalStatus).includes(statusParam as WithdrawalStatus)) {
        where.status = statusParam as WithdrawalStatus;
      }
    }

    if (search) {
      where.OR = [
        { id: { contains: search, mode: 'insensitive' } },
        { bankAccountNumber: { contains: search, mode: 'insensitive' } },
        { bankAccountName: { contains: search, mode: 'insensitive' } },
        { referenceNumber: { contains: search, mode: 'insensitive' } },
        { adminNotes: { contains: search, mode: 'insensitive' } },
      ];
    }

    if (startDate || endDate) {
      where.createdAt = {};
      if (startDate) {
        where.createdAt.gte = new Date(startDate);
      }
      if (endDate) {
        const end = new Date(endDate);
        end.setHours(23, 59, 59, 999);
        where.createdAt.lte = end;
      }
    }

    const allowedSortFields = ['createdAt', 'amount', 'status'];
    const sortField = allowedSortFields.includes(sortBy) ? sortBy : 'createdAt';

    const [withdrawals, total] = await Promise.all([
      this.prisma.withdrawal.findMany({
        where,
        orderBy: { [sortField]: sortOrder },
        take: limit,
        skip,
      }),
      this.prisma.withdrawal.count({ where }),
    ]);

    return {
      data: withdrawals,
      meta: createPaginationMeta(total, page, limit),
    };
  }

  /**
   * Get all pending withdrawals (admin)
   */
  async getPendingWithdrawals() {
    return this.prisma.withdrawal.findMany({
      where: {
        status: {
          in: [WithdrawalStatus.PENDING_REVIEW, WithdrawalStatus.PENDING],
        },
      },
      include: {
        shop: true,
      },
      orderBy: { createdAt: 'asc' },
    });
  }

  /**
   * Get all withdrawals with optional status filter, pagination, search, and dynamic sorting (admin)
   */
  async getAllWithdrawals(
    queryOrStatus?: AdminWithdrawalQueryDto | WithdrawalStatus,
    legacyPage = 1,
    legacyLimit = 20,
  ) {
    const isDto = typeof queryOrStatus === 'object' && queryOrStatus !== null;
    const page = isDto ? +(queryOrStatus.page || 1) : legacyPage;
    const limit = isDto ? +(queryOrStatus.limit || 20) : legacyLimit;
    const statusParam = isDto ? queryOrStatus.status : queryOrStatus;
    const searchParam = isDto ? queryOrStatus.search : undefined;
    const sortBy = isDto ? queryOrStatus.sortBy : 'createdAt';
    const sortOrder = isDto ? queryOrStatus.sortOrder : 'desc';

    const safePage = Math.max(1, page);
    const safeLimit = Math.min(Math.max(1, limit), 100);
    const skip = (safePage - 1) * safeLimit;

    const where: any = {};

    if (statusParam && statusParam !== 'ALL') {
      if (
        Object.values(WithdrawalStatus).includes(
          statusParam as WithdrawalStatus,
        )
      ) {
        where.status = statusParam as WithdrawalStatus;
      }
    }

    if (searchParam && searchParam.trim().length > 0) {
      const term = searchParam.trim();
      where.OR = [
        { id: { contains: term, mode: 'insensitive' } },
        { bankAccountName: { contains: term, mode: 'insensitive' } },
        { bankAccountNumber: { contains: term, mode: 'insensitive' } },
        { bankCode: { contains: term, mode: 'insensitive' } },
        { shop: { name: { contains: term, mode: 'insensitive' } } },
      ];
    }

    const allowedSortFields = [
      'amount',
      'status',
      'bankCode',
      'createdAt',
      'updatedAt',
    ];
    const field = allowedSortFields.includes(sortBy || '')
      ? sortBy!
      : 'createdAt';
    const orderDirection = sortOrder === 'asc' ? 'asc' : 'desc';
    const orderBy = { [field]: orderDirection };

    const [withdrawals, total] = await Promise.all([
      this.prisma.withdrawal.findMany({
        where: Object.keys(where).length > 0 ? where : undefined,
        include: {
          shop: true,
        },
        skip,
        take: safeLimit,
        orderBy,
      }),
      this.prisma.withdrawal.count({
        where: Object.keys(where).length > 0 ? where : undefined,
      }),
    ]);

    return {
      data: withdrawals,
      meta: createPaginationMeta(total, safePage, safeLimit),
    };
  }

  /**
   * Approve withdrawal (admin)
   */
  async approveWithdrawal(
    withdrawalId: string,
    approveWithdrawalDto: ApproveWithdrawalDto,
    adminIdFromToken?: string,
    proofUrl?: string,
  ) {
    const withdrawal = await this.getWithdrawalById(withdrawalId);

    const adminId = adminIdFromToken || approveWithdrawalDto.adminId;

    if (
      withdrawal.status !== WithdrawalStatus.PENDING_REVIEW &&
      withdrawal.status !== WithdrawalStatus.PROCESSING
    ) {
      throw new BadRequestAppException(
        'Withdrawal can only be processed from PENDING_REVIEW or PROCESSING status',
        ErrorCode.BAD_REQUEST,
        { withdrawalId, status: withdrawal.status },
      );
    }

    // Always process via Payout System (Payment Module) if approved
    const newStatus = WithdrawalStatus.PROCESSING;
    const breakdown = this.calculateDisbursementBreakdown(
      new Decimal(withdrawal.amount.toString()),
    );

    const { updatedWithdrawal, payload } = await this.prisma.$transaction(async (tx: any) => {
      const updated = await tx.withdrawal.update({
        where: { id: withdrawalId },
        data: {
          status: newStatus,
          processedBy: adminId,
          processedAt: new Date(),
          referenceNumber: approveWithdrawalDto.referenceNumber || null,
          proofUrl: proofUrl || null,
        },
        include: {
          wallet: {
            include: { shop: true },
          },
        },
      });

      const payoutPayload = {
        withdrawalId: withdrawal.id,
        shopId: withdrawal.shopId,
        userId: updated.wallet.shop.userId,
        // Nominal BERSIH (gross - Rp 5.000) yang ditransfer via Midtrans IRIS ke rekening vendor
        amount: breakdown.netAmount.toNumber(),
        grossAmount: breakdown.grossAmount.toNumber(),
        disbursementFee: breakdown.fee.toNumber(),
        netAmount: breakdown.netAmount.toNumber(),
        bankCode: withdrawal.bankCode,
        bankAccountNumber: withdrawal.bankAccountNumber,
        bankAccountName: withdrawal.bankAccountName,
        referenceNo: withdrawal.id,
        description: `Approval Penarikan ${withdrawal.id}`,
      };

      return { updatedWithdrawal: updated, payload: payoutPayload };
    });

    // Emit event to Payment Module strictly after DB transaction commits
    this.eventEmitter.emit('payout.initiate', payload);

    return updatedWithdrawal;
  }

  @OnEvent('payout.queued')
  async handlePayoutQueued(payload: {
    withdrawalId?: string;
    referenceNo?: string;
    irisReferenceNo?: string | null;
    status?: string;
    autoApproved?: boolean;
    mode?: string;
  }) {
    const targetId = payload.withdrawalId || payload.referenceNo;
    if (!targetId || !payload.irisReferenceNo) {
      return;
    }

    const updated = await this.prisma.withdrawal.updateMany({
      where: {
        id: targetId,
        status: WithdrawalStatus.PROCESSING,
      },
      data: {
        referenceNumber: payload.irisReferenceNo,
      },
    });

    if (updated.count > 0) {
      this.logger.log(
        `Persisted Midtrans IRIS referenceNumber=${payload.irisReferenceNo} for withdrawal=${targetId} (mode=${payload.mode || 'unknown'})`,
      );
    }
  }

  @OnEvent('payout.completed')
  async handlePayoutCompleted(payload: any) {
    const { referenceNo, transactionId } = payload;

    // Match either internal withdrawal.id (simulation) or persisted Midtrans IRIS referenceNumber (sandbox/prod)
    const withdrawal = await this.prisma.withdrawal.findFirst({
      where: {
        status: WithdrawalStatus.PROCESSING,
        OR: [{ id: referenceNo }, { referenceNumber: referenceNo }],
      },
      include: { wallet: { include: { shop: true } } },
    });

    if (!withdrawal) {
      this.logger.warn(`Withdrawal not found or not in PROCESSING for payout.completed ref: ${referenceNo}`);
      return;
    }

    await this.prisma.$transaction(async (tx: any) => {
      await tx.withdrawal.update({
        where: { id: withdrawal.id },
        data: { status: WithdrawalStatus.SUCCESS, referenceNumber: transactionId },
      });

      const shop = withdrawal.wallet.shop;
      let userInfo: { email?: string; name?: string } = {};
      try {
        userInfo = await this.shopService.getUserInfo(shop.userId);
      } catch (err: any) {}

      // Deduct from frozenBalance, increment totalWithdrawn
      await tx.sellerWallet.update({
        where: { id: withdrawal.walletId },
        data: {
          frozenBalance: { decrement: withdrawal.amount },
          totalWithdrawn: { increment: withdrawal.amount },
        },
      });

      const grossDecimal = new Decimal(withdrawal.amount.toString());
      const { fee, netAmount } = this.calculateDisbursementBreakdown(grossDecimal);

      const eventPayload = {
        withdrawalId: withdrawal.id,
        shopId: withdrawal.shopId,
        userId: shop.userId,
        userEmail: userInfo?.email,
        userName: userInfo?.name,
        shopName: shop.name,
        amount: grossDecimal.toNumber(),
        grossAmount: grossDecimal.toNumber(),
        disbursementFee: fee.toNumber(),
        netAmount: netAmount.toNumber(),
        bankCode: withdrawal.bankCode,
        bankAccountNumber: withdrawal.bankAccountNumber,
        bankAccountName: withdrawal.bankAccountName,
        referenceNumber: transactionId || referenceNo,
        status: 'COMPLETED',
        timestamp: new Date().toISOString(),
      };

      this.eventEmitter.emit('withdrawal.completed', { key: withdrawal.id, value: eventPayload });
      this.eventEmitter.emit('vendor.withdrawal_success', eventPayload);
    });

    this.logger.log(`Withdrawal ${withdrawal.id} finalized with status: SUCCESS`);
  }

  @OnEvent('payout.failed')
  async handlePayoutFailed(payload: any) {
    const { referenceNo, reason } = payload;

    const withdrawal = await this.prisma.withdrawal.findFirst({
      where: {
        status: WithdrawalStatus.PROCESSING,
        OR: [{ id: referenceNo }, { referenceNumber: referenceNo }],
      },
      include: { wallet: { include: { shop: true } } },
    });

    if (!withdrawal) {
      this.logger.warn(`Withdrawal not found or not in PROCESSING for payout.failed ref: ${referenceNo}`);
      return;
    }

    await this.prisma.$transaction(async (tx: any) => {
      await tx.withdrawal.update({
        where: { id: withdrawal.id },
        data: { status: WithdrawalStatus.REJECTED, adminNotes: `Transfer IRIS gagal: ${reason}` },
      });

      const shop = withdrawal.wallet.shop;
      let userInfo: { email?: string; name?: string } = {};
      try {
        userInfo = await this.shopService.getUserInfo(shop.userId);
      } catch (err: any) {}

      // Refund from frozenBalance back to balance
      await tx.sellerWallet.update({
        where: { id: withdrawal.walletId },
        data: {
          frozenBalance: { decrement: withdrawal.amount },
          balance: { increment: withdrawal.amount },
        },
      });

      await tx.walletTransaction.create({
        data: {
          walletId: withdrawal.walletId,
          transactionType: 'CREDIT',
          amount: withdrawal.amount,
          description: `Refund otomatis - transfer gagal #${withdrawal.id}`,
          referenceId: `payout-failed-${withdrawal.id}`,
        },
      });

      const rejectPayload = {
        withdrawalId: withdrawal.id,
        shopId: withdrawal.shopId,
        userId: shop.userId,
        userEmail: userInfo?.email,
        userName: userInfo?.name,
        shopName: shop.name,
        amount: withdrawal.amount.toNumber(),
        bankCode: withdrawal.bankCode,
        bankAccountNumber: withdrawal.bankAccountNumber,
        bankAccountName: withdrawal.bankAccountName,
        reason: `Transfer gagal: ${reason}`,
        timestamp: new Date().toISOString(),
      };
      this.eventEmitter.emit('vendor.withdrawal_failed', rejectPayload);
    });

    this.logger.log(`Withdrawal ${withdrawal.id} finalized with status: REJECTED`);
  }

  /**
   * Reject withdrawal (admin)
   */
  async rejectWithdrawal(
    withdrawalId: string,
    rejectDto: RejectWithdrawalDto,
    adminIdFromToken?: string,
  ) {
    const withdrawal = await this.getWithdrawalById(withdrawalId);
    const adminId = adminIdFromToken || rejectDto.adminId;

    if (withdrawal.status !== WithdrawalStatus.PENDING_REVIEW) {
      throw new BadRequestAppException(
        'Hanya penarikan berstatus PENDING_REVIEW yang dapat ditolak',
        ErrorCode.BAD_REQUEST,
        { withdrawalId, status: withdrawal.status },
      );
    }

    return this.prisma.$transaction(async (tx: any) => {
      const rejectedWithdrawal = await tx.withdrawal.update({
        where: { id: withdrawalId },
        data: {
          status: WithdrawalStatus.REJECTED,
          processedBy: adminId,
          processedAt: new Date(),
          adminNotes: rejectDto.reason,
        },
        include: { wallet: { include: { shop: true } } },
      });

      // Return frozen funds back to active balance
      await tx.sellerWallet.update({
        where: { id: withdrawal.walletId },
        data: {
          frozenBalance: { decrement: withdrawal.amount },
          balance: { increment: withdrawal.amount },
        },
      });

      await tx.walletTransaction.create({
        data: {
          walletId: withdrawal.walletId,
          transactionType: 'CREDIT',
          amount: withdrawal.amount,
          description: `Refund penolakan withdrawal: ${rejectDto.reason}`,
          referenceId: `reject-withdrawal-${withdrawalId}`,
        },
      });

      // Emit Kafka event vendor.withdrawal_failed
      try {
        const shop = rejectedWithdrawal.wallet.shop;
        const userInfo: { email?: string; name?: string } =
          await this.shopService.getUserInfo(shop.userId);
        this.eventEmitter.emit('vendor.withdrawal_failed', {
          withdrawalId: withdrawal.id,
          shopId: withdrawal.shopId,
          userId: shop.userId,
          userEmail: userInfo?.email,
          userName: userInfo?.name,
          shopName: shop.name,
          amount: withdrawal.amount.toNumber(),
          bankCode: withdrawal.bankCode,
          bankAccountNumber: withdrawal.bankAccountNumber,
          bankAccountName: withdrawal.bankAccountName,
          reason: rejectDto.reason,
          timestamp: new Date().toISOString(),
        });
      } catch (err: any) {
        this.logger.warn(
          `Failed to emit vendor.withdrawal_failed event: ${err?.message}`,
        );
      }

      return rejectedWithdrawal;
    });
  }

  /**
   * Cancel withdrawal (seller)
   */
  async cancelWithdrawal(withdrawalId: string, requestingUserId: string) {
    const withdrawal = await this.getWithdrawalById(withdrawalId);

    // BUG-2: Ownership check
    if (withdrawal.wallet.shop.userId !== requestingUserId) {
      throw new BadRequestAppException(
        'Anda tidak memiliki akses ke withdrawal ini',
        ErrorCode.FORBIDDEN,
        { withdrawalId, requestingUserId, ownerUserId: withdrawal.wallet.shop.userId },
      );
    }

    if (withdrawal.status !== WithdrawalStatus.PENDING_REVIEW) {
      throw new BadRequestAppException(
        'Only pending review withdrawals can be cancelled',
        ErrorCode.BAD_REQUEST,
        { withdrawalId, status: withdrawal.status },
      );
    }

    return this.prisma.$transaction(async (tx: any) => {
      const cancelledWithdrawal = await tx.withdrawal.update({
        where: { id: withdrawalId },
        data: {
          status: WithdrawalStatus.CANCELLED,
        },
      });

      // Add funds back to wallet (from frozen) and record credit transaction
      await tx.sellerWallet.update({
        where: { id: withdrawal.walletId },
        data: {
          frozenBalance: { decrement: withdrawal.amount },
          balance: { increment: withdrawal.amount },
        },
      });

      await tx.walletTransaction.create({
        data: {
          walletId: withdrawal.walletId,
          transactionType: 'CREDIT',
          amount: withdrawal.amount,
          description: `Refund pembatalan withdrawal #${withdrawalId}`,
          referenceId: `cancel-withdrawal-${withdrawalId}`,
        },
      });

      return cancelledWithdrawal;
    });
  }

  /**
   * Approve all pending withdrawals (admin/preview requirement)
   */
  async approveAllPendingWithdrawals(adminId?: string) {
    const pendings = await this.prisma.withdrawal.findMany({
      where: {
        status: { in: [WithdrawalStatus.PENDING_REVIEW, WithdrawalStatus.PENDING] },
      },
      include: {
        wallet: { include: { shop: true } },
      },
    });

    const results = [];
    for (const wd of pendings) {
      try {
        const approved = await this.approveWithdrawal(
          wd.id,
          { actionType: 'MANUAL', referenceNumber: `AUTO-BATCH-${Date.now()}` },
          adminId || 'admin-auto',
        );
        results.push(approved);
      } catch (err: any) {
        this.logger.error(`Failed to auto-approve withdrawal ${wd.id}: ${err.message}`);
      }
    }

    return {
      count: results.length,
      data: results,
      message: `Berhasil menyetujui ${results.length} pengajuan penarikan dana.`,
    };
  }
}
