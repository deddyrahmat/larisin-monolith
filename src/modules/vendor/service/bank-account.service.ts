import { Injectable, Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { VendorPrismaService } from '../repository/vendor-prisma.service.js';
import { BankAccountStatus, BankAccountAction } from '@prisma/client-vendor';
import {
  BadRequestAppException,
  ConflictAppException,
  NotFoundAppException,
} from '../../../core/exceptions/app.exception.js';
import { CreateBankAccountDto } from '../dto/bank-account.dto.js';
import { OtpService } from '../../notification/service/otp.service.js';
import { OtpPurpose } from '../../notification/dto/otp.dto.js';
import { VendorService } from './vendor.service.js';

@Injectable()
export class BankAccountService {
  private readonly logger = new Logger(BankAccountService.name);

  constructor(
    private readonly prisma: VendorPrismaService,
    private readonly eventEmitter: EventEmitter2,
    private readonly otpService: OtpService,
    private readonly vendorService: VendorService,
  ) {}

  async getBankAccounts(shopId: string, status?: BankAccountStatus) {
    // Lazy promotion for accounts whose freeze period has passed
    try {
      await this.promoteActiveToReady();
    } catch (err: any) {
      this.logger.warn(`Failed lazy promotion of bank accounts: ${err?.message}`);
    }

    const whereClause: any = { shopId };
    if (status) {
      whereClause.status = status;
    } else {
      whereClause.status = { not: BankAccountStatus.INACTIVE };
    }

    const accounts = await this.prisma.shopBankAccount.findMany({
      where: whereClause,
      orderBy: [{ isPrimary: 'desc' }, { createdAt: 'desc' }],
    });

    // Mask account number for vendor view
    return accounts.map((acc) => ({
      ...acc,
      bankAccountNumber: this.maskAccountNumber(acc.bankAccountNumber),
    }));
  }

  async getAdminBankAccounts(shopId: string) {
    return this.prisma.shopBankAccount.findMany({
      where: { shopId },
      orderBy: [{ isPrimary: 'desc' }, { createdAt: 'desc' }],
    });
  }

  async getAdminFlaggedBankAccounts() {
    // Basic anti-fraud: added in last 48 hours
    const dateLimit = new Date(Date.now() - 48 * 60 * 60 * 1000);
    return this.prisma.shopBankAccount.findMany({
      where: {
        createdAt: { gte: dateLimit },
      },
      include: {
        shop: { select: { name: true, status: true } },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async addBankAccount(shopId: string, dto: CreateBankAccountDto, ipAddress?: string) {
    // Check limits
    const activeAccounts = await this.prisma.shopBankAccount.count({
      where: {
        shopId,
        status: { notIn: [BankAccountStatus.INACTIVE, BankAccountStatus.BLOCKED] },
      },
    });

    if (activeAccounts >= 3) {
      throw new BadRequestAppException('Maksimal 3 rekening bank tersimpan');
    }

    // Check duplicates
    const duplicate = await this.prisma.shopBankAccount.findFirst({
      where: {
        shopId,
        bankCode: dto.bankCode,
        bankAccountNumber: dto.bankAccountNumber,
        status: { notIn: [BankAccountStatus.INACTIVE] },
      },
    });

    if (duplicate) {
      throw new ConflictAppException('Rekening bank ini sudah terdaftar di toko Anda');
    }

    const shop = await this.prisma.shop.findUnique({ where: { id: shopId } });
    if (!shop) throw new NotFoundAppException('Shop tidak ditemukan');

    const userInfo = await this.vendorService.getUserInfo(shop.userId);
    if (!userInfo || !userInfo.email) {
      throw new BadRequestAppException('Data email penjual tidak ditemukan untuk pengiriman OTP');
    }

    // Insert
    const bankCodeKey = (dto.bankCode || '').toUpperCase();
    const bankName = {
      BCA: 'Bank Central Asia (BCA)',
      MANDIRI: 'Bank Mandiri',
      BNI: 'Bank Negara Indonesia (BNI)',
      BRI: 'Bank Rakyat Indonesia (BRI)',
      BSI: 'Bank Syariah Indonesia (BSI)',
      CIMB: 'CIMB Niaga',
      PERMATA: 'Bank Permata',
      DANAMON: 'Bank Danamon',
      JAGO: 'Bank Jago',
      SEABANK: 'SeaBank Indonesia',
    }[bankCodeKey] || dto.bankCode;

    // Insert
    const result = await this.prisma.$transaction(async (tx) => {
      const isFirst = activeAccounts === 0;

      const account = await tx.shopBankAccount.create({
        data: {
          shopId,
          bankCode: dto.bankCode,
          bankAccountNumber: dto.bankAccountNumber,
          bankAccountName: dto.bankAccountName,
          bankName,
          status: BankAccountStatus.PENDING_VERIFICATION,
          isPrimary: isFirst,
          addedByIp: ipAddress,
        },
      });

      await tx.bankAccountChangeLog.create({
        data: {
          shopId,
          bankAccountId: account.id,
          action: BankAccountAction.ADDED,
          performedBy: shopId,
          performedByRole: 'VENDOR',
          ipAddress,
        },
      });

      return account;
    });

    await this.otpService.sendOtp({
      identifier: userInfo.email,
      purpose: OtpPurpose.WITHDRAWAL,
      name: userInfo.name,
    });

    return {
      id: result.id,
      status: result.status,
      message: `Kode OTP verifikasi telah dikirim ke email terdaftar Anda (${userInfo.email}). Berlaku selama 5 menit.`,
    };
  }

  async verifyOtp(shopId: string, accountId: string, otp: string, ipAddress?: string) {
    const account = await this.prisma.shopBankAccount.findUnique({ where: { id: accountId } });
    if (!account || account.shopId !== shopId) {
      throw new NotFoundAppException('Rekening bank tidak ditemukan');
    }

    if (account.status !== BankAccountStatus.PENDING_VERIFICATION) {
      throw new BadRequestAppException('Rekening bank tidak dalam status menunggu verifikasi');
    }

    const shop = await this.prisma.shop.findUnique({ where: { id: shopId } });
    if (!shop) throw new NotFoundAppException('Shop tidak ditemukan');

    const userInfo = await this.vendorService.getUserInfo(shop.userId);
    if (!userInfo || !userInfo.email) {
      throw new BadRequestAppException('Data email penjual tidak ditemukan');
    }

    await this.otpService.verifyOtp({
      identifier: userInfo.email,
      otp,
      purpose: OtpPurpose.WITHDRAWAL,
    });

    // In dev / preview environment: immediate READY status so testing is seamless!
    const isDev = process.env.NODE_ENV !== 'production';
    const activeAt = isDev ? new Date() : new Date(Date.now() + 48 * 60 * 60 * 1000);
    const targetStatus = isDev ? BankAccountStatus.READY : BankAccountStatus.ACTIVE;

    return this.prisma.$transaction(async (tx) => {
      const verified = await tx.shopBankAccount.update({
        where: { id: accountId },
        data: {
          status: targetStatus,
          verifiedAt: new Date(),
          activeAt,
          verifiedByOtp: true,
        },
      });

      await tx.bankAccountChangeLog.create({
        data: {
          shopId,
          bankAccountId: accountId,
          action: BankAccountAction.OTP_VERIFIED,
          performedBy: shopId,
          performedByRole: 'VENDOR',
          ipAddress,
        },
      });

      return {
        id: verified.id,
        status: verified.status,
        activeAt: verified.activeAt,
        freezePeriodHours: isDev ? 0 : 48,
        message: isDev
          ? 'Rekening berhasil diverifikasi dan langsung siap digunakan untuk penarikan dana!'
          : 'Rekening berhasil diverifikasi. Dapat digunakan untuk penarikan dana setelah masa pengamanan berakhir.',
      };
    });
  }

  async setPrimary(shopId: string, accountId: string, ipAddress?: string) {
    const account = await this.prisma.shopBankAccount.findUnique({ where: { id: accountId } });
    
    if (!account || account.shopId !== shopId) {
      throw new NotFoundAppException('Rekening bank tidak ditemukan');
    }

    if (account.status !== BankAccountStatus.READY) {
      if (account.status === BankAccountStatus.ACTIVE) {
         throw new BadRequestAppException(`Rekening dalam masa pengamanan (48 jam). Aktif pada: ${account.activeAt}`);
      }
      throw new BadRequestAppException('Hanya rekening berstatus READY yang dapat dijadikan utama');
    }

    return this.prisma.$transaction(async (tx) => {
      // Find current primary
      const currentPrimary = await tx.shopBankAccount.findFirst({
        where: { shopId, isPrimary: true },
      });

      // Unset old primary
      await tx.shopBankAccount.updateMany({
        where: { shopId, id: { not: accountId }, isPrimary: true },
        data: { isPrimary: false },
      });

      // Set new primary
      const newPrimary = await tx.shopBankAccount.update({
        where: { id: accountId },
        data: { isPrimary: true },
      });

      await tx.bankAccountChangeLog.create({
        data: {
          shopId,
          bankAccountId: accountId,
          action: BankAccountAction.SET_PRIMARY,
          performedBy: shopId,
          performedByRole: 'VENDOR',
          ipAddress,
          metadata: { previousPrimary: currentPrimary?.id || null, newPrimary: accountId } as any,
        },
      });

      return {
        id: newPrimary.id,
        isPrimary: newPrimary.isPrimary,
        message: 'Rekening utama berhasil diubah.',
      };
    });
  }

  async blockAccount(shopId: string, accountId: string, reason: string, adminId: string, ipAddress?: string) {
    return this.prisma.$transaction(async (tx) => {
      const blocked = await tx.shopBankAccount.update({
        where: { id: accountId },
        data: {
          isBlocked: true,
          blockedReason: reason,
          status: BankAccountStatus.BLOCKED,
        },
      });

      await tx.bankAccountChangeLog.create({
        data: {
          shopId,
          bankAccountId: accountId,
          action: BankAccountAction.BLOCKED_BY_ADMIN,
          performedBy: adminId,
          performedByRole: 'ADMIN',
          ipAddress,
          metadata: { reason } as any,
        },
      });

      return blocked;
    });
  }
  
  async deactivateAccount(shopId: string, accountId: string, ipAddress?: string) {
    const account = await this.prisma.shopBankAccount.findUnique({ where: { id: accountId } });
    if (!account || account.shopId !== shopId) {
       throw new NotFoundAppException('Rekening bank tidak ditemukan');
    }
    
    if (account.status === BankAccountStatus.PENDING_VERIFICATION) {
       throw new BadRequestAppException('Tidak dapat menghapus rekening yang sedang menunggu verifikasi');
    }

    // Check if there are any active withdrawals using this account
    const activeWithdrawal = await this.prisma.withdrawal.findFirst({
       where: {
           shopBankAccountId: accountId,
           status: { in: ['PENDING', 'PENDING_REVIEW', 'APPROVED', 'PROCESSING'] }
       }
    });

    if (activeWithdrawal) {
       throw new ConflictAppException('Rekening ini sedang digunakan untuk penarikan dana aktif');
    }
    
    return this.prisma.$transaction(async (tx) => {
       const deactivated = await tx.shopBankAccount.update({
           where: { id: accountId },
           data: {
               status: BankAccountStatus.INACTIVE,
               deactivatedAt: new Date(),
           }
       });

       await tx.bankAccountChangeLog.create({
          data: {
            shopId,
            bankAccountId: accountId,
            action: BankAccountAction.DEACTIVATED,
            performedBy: shopId,
            performedByRole: 'VENDOR',
            ipAddress,
          },
       });
       
       return deactivated;
    });
  }

  async getChangeLogs(shopId: string) {
    return this.prisma.bankAccountChangeLog.findMany({
      where: { shopId },
      orderBy: { createdAt: 'desc' },
      take: 20,
    });
  }

  /**
   * Helper to evaluate freeze periods to promote ACTIVE -> READY.
   * To be called in a cron job or lazily.
   */
  async promoteActiveToReady() {
    const now = new Date();
    await this.prisma.shopBankAccount.updateMany({
      where: {
        status: BankAccountStatus.ACTIVE,
        activeAt: { lte: now },
      },
      data: {
        status: BankAccountStatus.READY,
      },
    });
  }

  private maskAccountNumber(accNo: string): string {
    if (!accNo || accNo.length < 4) return accNo;
    return '***' + accNo.slice(-4);
  }
}
