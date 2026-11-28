import { Injectable, Logger, Inject } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { VendorPrismaService } from '../repository/vendor-prisma.service.js';
import { RedisService } from '../../notification/service/redis.service.js';
import { PLATFORM_SETTINGS_CONTRACT } from '../../order/contract/platform-settings.contract.js';
import type { IPlatformSettingsContract } from '../../order/contract/platform-settings.contract.js';

@Injectable()
export class VendorMaintenanceScheduler {
  private readonly logger = new Logger(VendorMaintenanceScheduler.name);
  private readonly LOCK_KEY = 'lock:vendor:maintenance-scheduler';
  private readonly BATCH_SIZE = 2000;

  constructor(
    private readonly prisma: VendorPrismaService,
    private readonly redis: RedisService,
    @Inject(PLATFORM_SETTINGS_CONTRACT)
    private readonly platformSettingsContract: IPlatformSettingsContract,
  ) {}

  /**
   * Berjalan setiap hari pukul 02:30 WIB (02:30 AM).
   * Menjalankan:
   * 1. Kadaluwarsa undangan staf yang melewati expiresAt.
   * 2. Chunked rolling purge log audit (default 180 hari / 6 bulan) secara bertahap
   *    untuk mencegah beban I/O tinggi pada PostgreSQL.
   */
  @Cron('0 30 2 * * *')
  async handleDailyMaintenance(): Promise<void> {
    const redisClient = this.redis.getClient();
    // 1. Distributed Lock (TTL 30 menit)
    const acquired = await redisClient.set(this.LOCK_KEY, '1', 'EX', 1800, 'NX');
    if (!acquired) {
      this.logger.log('Maintenance scheduler already running on another instance. Skipping.');
      return;
    }

    try {
      this.logger.log('Starting daily vendor maintenance: expire invitations & purge audit logs...');

      // 2. Kadaluwarsakan Undangan Pending
      const now = new Date();
      const expiredInvitations = await this.prisma.shopStaffInvitation.updateMany({
        where: {
          status: 'PENDING',
          expiresAt: { lt: now },
        },
        data: {
          status: 'EXPIRED',
        },
      });

      if (expiredInvitations.count > 0) {
        this.logger.log(`Marked ${expiredInvitations.count} expired staff invitations.`);
      }

      // 3. Baca batas retensi dari PlatformSettings
      const limits = await this.platformSettingsContract.getEffectiveShopLimits();
      const retentionDays = limits.retentionDays || 180;
      const cutoffDate = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000);

      this.logger.log(
        `Purging ShopActivityLog older than ${retentionDays} days (cutoff: ${cutoffDate.toISOString()}) in batches of ${this.BATCH_SIZE}...`,
      );

      let totalPurged = 0;
      while (true) {
        const batch = await this.prisma.shopActivityLog.findMany({
          where: { createdAt: { lt: cutoffDate } },
          select: { id: true },
          take: this.BATCH_SIZE,
        });

        if (batch.length === 0) {
          break;
        }

        const ids = batch.map((item) => item.id);
        const deleted = await this.prisma.shopActivityLog.deleteMany({
          where: { id: { in: ids } },
        });

        totalPurged += deleted.count;

        // Jeda 100ms agar PostgreSQL engine memiliki waktu bernapas (non-blocking IO)
        await new Promise((resolve) => setTimeout(resolve, 100));
      }

      this.logger.log(`Successfully purged ${totalPurged} old shop activity logs.`);
    } catch (err: any) {
      this.logger.error(`Error during vendor maintenance scheduler: ${err?.message}`, err?.stack);
    } finally {
      await redisClient.del(this.LOCK_KEY);
    }
  }
}
