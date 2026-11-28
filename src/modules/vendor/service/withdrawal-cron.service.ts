import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { VendorPrismaService } from '../repository/vendor-prisma.service.js';
import { WithdrawalStatus } from '@prisma/client-vendor';
import { EventEmitter2 } from '@nestjs/event-emitter';

@Injectable()
export class WithdrawalCronService {
  private readonly logger = new Logger(WithdrawalCronService.name);

  constructor(
    private readonly prisma: VendorPrismaService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  @Cron(CronExpression.EVERY_HOUR)
  async checkSlaWithdrawals() {
    this.logger.log('Running SLA check for PENDING_REVIEW withdrawals...');
    
    const now = new Date();
    // Cari semua PENDING_REVIEW
    const pendingWithdrawals = await this.prisma.withdrawal.findMany({
      where: {
        status: WithdrawalStatus.PENDING_REVIEW,
      },
      include: { wallet: { include: { shop: true } } },
    });

    for (const withdrawal of pendingWithdrawals) {
      // Hitung selisih jam
      const diffMs = now.getTime() - withdrawal.createdAt.getTime();
      const diffHours = Math.floor(diffMs / (1000 * 60 * 60));

      // Jika usianya kelipatan 6 jam dan > 0
      if (diffHours > 0 && diffHours % 6 === 0) {
        this.logger.warn(`Withdrawal #${withdrawal.id} has been pending for ${diffHours} hours! Sending SLA reminder.`);
        
        // Emit event yang akan ditangkap oleh notification service (atau module yang handle email)
        this.eventEmitter.emit('admin.withdrawal_sla_reminder', {
          withdrawalId: withdrawal.id,
          shopName: withdrawal.wallet.shop.name,
          amount: withdrawal.amount.toNumber(),
          pendingHours: diffHours,
        });
      }
    }
  }
}
