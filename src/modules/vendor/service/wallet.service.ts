import { Injectable } from '@nestjs/common';
import { VendorPrismaService } from '../repository/vendor-prisma.service.js';
import { TransactionType } from '@prisma/client-vendor';
import { Decimal } from 'decimal.js';
import { createPaginationMeta } from '../../../core/utils/pagination.js';
import { VendorWalletTransactionQueryDto } from '../dto/wallet.dto.js';
import {
  BadRequestAppException,
  NotFoundAppException,
} from '../../../core/exceptions/app.exception.js';
import { ErrorCode } from '../../../core/exceptions/error-codes.js';
import { toIdrInt } from '../../../core/domain/idr-money.policy.js';

@Injectable()
export class WalletService {
  constructor(private prisma: VendorPrismaService) {}

  /**
   * Get wallet by shop ID
   */
  async getWallet(shopId: string) {
    const wallet = await this.prisma.sellerWallet.findUnique({
      where: { shopId },
      include: {
        transactions: {
          take: 10,
          orderBy: { createdAt: 'desc' },
        },
      },
    });

    if (!wallet) {
      throw new NotFoundAppException(
        'Wallet not found',
        ErrorCode.WALLET_NOT_FOUND,
        { shopId },
      );
    }

    return wallet;
  }

  /**
   * Add funds to wallet (credit) - called when suborder completes
   * Atomic ACID transaction with row-level pessimistic locking and referenceId idempotency guard
   */
  async addFunds(
    shopId: string,
    amount: number | Decimal | string,
    description: string,
    referenceId?: string,
  ) {
    let amountDecimal: Decimal;
    try {
      amountDecimal = toIdrInt(amount, 'EXACT');
    } catch {
      throw new BadRequestAppException(
        'Nominal saldo harus berupa bilangan bulat Rupiah',
        ErrorCode.BAD_REQUEST,
        { shopId, amount: amount.toString() },
      );
    }
    if (amountDecimal.lte(0)) {
      throw new BadRequestAppException(
        'Nominal penambahan saldo harus lebih besar dari 0',
        ErrorCode.BAD_REQUEST,
        { shopId, amount: amountDecimal.toString() },
      );
    }

    return this.prisma.$transaction(async (tx) => {
      const wallets: any[] = await tx.$queryRaw`
        SELECT * FROM "seller_wallets" WHERE "shopId" = ${shopId} FOR UPDATE
      `;
      const wallet = wallets[0];

      if (!wallet) {
        throw new NotFoundAppException(
          'Wallet not found',
          ErrorCode.WALLET_NOT_FOUND,
          { shopId },
        );
      }

      // Idempotency guard: prevent duplicate credit for the same subOrderId / referenceId
      if (referenceId) {
        const existingTx = await tx.walletTransaction.findUnique({
          where: { referenceId },
        });
        if (existingTx) {
          const currentWallet = await tx.sellerWallet.findUnique({
            where: { id: wallet.id },
          });
          return currentWallet!;
        }
      }

      const updatedWallet = await tx.sellerWallet.update({
        where: { id: wallet.id },
        data: {
          balance: {
            increment: amountDecimal,
          },
          totalEarnings: {
            increment: amountDecimal,
          },
        },
      });

      await tx.walletTransaction.create({
        data: {
          walletId: wallet.id,
          transactionType: TransactionType.CREDIT,
          amount: amountDecimal,
          description,
          referenceId,
        },
      });

      return updatedWallet;
    });
  }

  /**
   * Deduct funds from wallet (debit) - called during withdrawal
   * Atomic ACID transaction with row-level pessimistic locking and referenceId idempotency guard
   */
  async deductFunds(
    shopId: string,
    amount: number | Decimal | string,
    description: string,
    referenceId?: string,
  ) {
    let amountDecimal: Decimal;
    try {
      amountDecimal = toIdrInt(amount, 'EXACT');
    } catch {
      throw new BadRequestAppException(
        'Nominal saldo harus berupa bilangan bulat Rupiah',
        ErrorCode.BAD_REQUEST,
        { shopId, amount: amount.toString() },
      );
    }
    if (amountDecimal.lte(0)) {
      throw new BadRequestAppException(
        'Nominal pengurangan saldo harus lebih besar dari 0',
        ErrorCode.BAD_REQUEST,
        { shopId, amount: amountDecimal.toString() },
      );
    }

    return this.prisma.$transaction(async (tx) => {
      const wallets: any[] = await tx.$queryRaw`
        SELECT * FROM "seller_wallets" WHERE "shopId" = ${shopId} FOR UPDATE
      `;
      const wallet = wallets[0];

      if (!wallet) {
        throw new NotFoundAppException(
          'Wallet not found',
          ErrorCode.WALLET_NOT_FOUND,
          { shopId },
        );
      }

      if (referenceId) {
        const existingTx = await tx.walletTransaction.findUnique({
          where: { referenceId },
        });
        if (existingTx) {
          const currentWallet = await tx.sellerWallet.findUnique({
            where: { id: wallet.id },
          });
          return currentWallet!;
        }
      }

      const currentBalance = new Decimal(wallet.balance.toString());

      if (currentBalance.lt(amountDecimal)) {
        throw new BadRequestAppException(
          'Saldo tidak mencukupi',
          ErrorCode.BAD_REQUEST,
          { shopId, amount: amountDecimal.toString() },
        );
      }

      const updatedWallet = await tx.sellerWallet.update({
        where: { id: wallet.id },
        data: {
          balance: {
            decrement: amountDecimal,
          },
          frozenBalance: {
            increment: amountDecimal,
          },
        },
      });

      await tx.walletTransaction.create({
        data: {
          walletId: wallet.id,
          transactionType: TransactionType.DEBIT,
          amount: amountDecimal,
          description,
          referenceId,
        },
      });

      return updatedWallet;
    });
  }

  /**
   * Get transaction history with filtering, date range, search, dynamic sorting, and pagination
   */
  async getTransactionHistory(
    shopId: string,
    queryOrLimit?: VendorWalletTransactionQueryDto | number,
    legacyOffset = 0,
  ) {
    const isDto = typeof queryOrLimit === 'object' && queryOrLimit !== null;
    const legacyLimit = typeof queryOrLimit === 'number' ? queryOrLimit : 20;
    const page = isDto
      ? Math.max(1, Number(queryOrLimit.page) || 1)
      : Math.floor(legacyOffset / legacyLimit) + 1;
    const limit = isDto
      ? Math.max(1, Math.min(100, Number(queryOrLimit.limit) || 20))
      : Math.max(1, Math.min(100, legacyLimit));
    const skip = isDto ? (page - 1) * limit : legacyOffset;

    const search = isDto && queryOrLimit.search ? queryOrLimit.search.trim() : undefined;
    const type = isDto ? queryOrLimit.type : undefined;
    const startDate = isDto ? queryOrLimit.startDate : undefined;
    const endDate = isDto ? queryOrLimit.endDate : undefined;
    const sortBy = isDto && queryOrLimit.sortBy ? queryOrLimit.sortBy : 'createdAt';
    const sortOrder = isDto && queryOrLimit.sortOrder
      ? (queryOrLimit.sortOrder.toLowerCase() === 'asc' ? 'asc' : 'desc')
      : 'desc';

    const wallet = await this.prisma.sellerWallet.findUnique({
      where: { shopId },
    });

    if (!wallet) {
      throw new NotFoundAppException(
        'Wallet not found',
        ErrorCode.WALLET_NOT_FOUND,
        { shopId },
      );
    }

    const where: any = { walletId: wallet.id };

    if (type && type !== 'ALL') {
      if (Object.values(TransactionType).includes(type as TransactionType)) {
        where.transactionType = type as TransactionType;
      }
    }

    if (search) {
      where.OR = [
        { id: { contains: search, mode: 'insensitive' } },
        { description: { contains: search, mode: 'insensitive' } },
        { referenceId: { contains: search, mode: 'insensitive' } },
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

    const allowedSortFields = ['createdAt', 'amount', 'transactionType'];
    const sortField = allowedSortFields.includes(sortBy) ? sortBy : 'createdAt';

    const [transactions, total] = await Promise.all([
      this.prisma.walletTransaction.findMany({
        where,
        orderBy: { [sortField]: sortOrder },
        take: limit,
        skip,
      }),
      this.prisma.walletTransaction.count({ where }),
    ]);

    return {
      data: transactions.map((transaction) => ({
        ...transaction,
        amount: Number(transaction.amount),
      })),
      meta: createPaginationMeta(total, page, limit),
    };
  }

  /**
   * Get wallet summary
   */
  async getWalletSummary(shopId: string) {
    const wallet = await this.prisma.sellerWallet.findUnique({
      where: { shopId },
    });

    if (!wallet) {
      throw new NotFoundAppException(
        'Wallet not found',
        ErrorCode.WALLET_NOT_FOUND,
        { shopId },
      );
    }

    const balanceNum = toIdrInt(wallet.balance, 'HALF_UP').toNumber();
    const frozenBalanceNum = toIdrInt(wallet.frozenBalance, 'HALF_UP').toNumber();
    const bufferBalance = 600000; // Deposito Wajib / Saldo Pengaman Operasional Toko
    const withdrawableBalance = Math.max(0, balanceNum - bufferBalance);

    return {
      balance: balanceNum,
      frozenBalance: frozenBalanceNum,
      bufferBalance,
      withdrawableBalance,
      totalEarnings: toIdrInt(wallet.totalEarnings, 'HALF_UP').toNumber(),
      totalWithdrawn: toIdrInt(wallet.totalWithdrawn, 'HALF_UP').toNumber(),
      tier: wallet.tier,
      monthlyWithdrawalLimit: wallet.monthlyWithdrawalLimit
        ? toIdrInt(wallet.monthlyWithdrawalLimit, 'HALF_UP').toNumber()
        : null,
      monthlyWithdrawnAmount: wallet.monthlyWithdrawnAmount
        ? toIdrInt(wallet.monthlyWithdrawnAmount, 'HALF_UP').toNumber()
        : 0,
    };
  }
}
