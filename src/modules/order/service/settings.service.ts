import { Injectable, Logger } from '@nestjs/common';
import { Decimal } from 'decimal.js';
import { OrderPrismaService } from '../repository/order-prisma.service.js';
import { RedisService } from '../../notification/service/redis.service.js';
import type {
  IPlatformSettingsContract,
  PlatformSettingsDto,
  EffectiveShopLimits,
} from '../contract/platform-settings.contract.js';
import { BadRequestAppException } from '../../../core/exceptions/app.exception.js';
import { ErrorCode } from '../../../core/exceptions/error-codes.js';
import { toIdrNumber } from '../../../core/domain/idr-money.policy.js';

@Injectable()
export class SettingsService implements IPlatformSettingsContract {
  private readonly logger = new Logger(SettingsService.name);
  private readonly CACHE_KEY = 'platform:settings:global';
  private readonly CACHE_TTL_SECONDS = 300; // 5 menit

  constructor(
    private readonly prisma: OrderPrismaService,
    private readonly redis: RedisService,
  ) {}

  async getSettings(): Promise<PlatformSettingsDto> {
    // 1. Cek cache Redis
    try {
      const cached = await this.redis.get(this.CACHE_KEY);
      if (cached) {
        return JSON.parse(cached);
      }
    } catch (err: any) {
      this.logger.warn(`Redis get failed for ${this.CACHE_KEY}: ${err?.message}`);
    }

    // 2. Fetch / Seed DB
    let settings = await this.prisma.platformSettings.findUnique({
      where: { id: 'global' },
    });

    if (!settings) {
      settings = await this.prisma.platformSettings.create({
        data: {
          id: 'global',
          platformName: 'Larisin B2B Portal',
          contactEmail: 'b2b-support@larisin.com',
          commissionRate: 2.0,
          minWithdrawal: 100000,
          maintenanceMode: false,
          maxStaffPerShop: 20,
          maxCustomRolesPerShop: 10,
          staffInviteExpiryHours: 72,
          shopAuditRetentionDays: 180,
        },
      });
    }

    const dto: PlatformSettingsDto = {
      platformName: settings.platformName,
      contactEmail: settings.contactEmail,
      commissionRate: Number(settings.commissionRate),
      minWithdrawal: Number(settings.minWithdrawal),
      maintenanceMode: settings.maintenanceMode,
      maxStaffPerShop: settings.maxStaffPerShop ?? 20,
      maxCustomRolesPerShop: settings.maxCustomRolesPerShop ?? 10,
      staffInviteExpiryHours: settings.staffInviteExpiryHours ?? 72,
      shopAuditRetentionDays: settings.shopAuditRetentionDays ?? 180,
    };

    // 3. Simpan ke Redis
    try {
      await this.redis.set(this.CACHE_KEY, JSON.stringify(dto), this.CACHE_TTL_SECONDS);
    } catch (err: any) {
      this.logger.warn(`Redis set failed for ${this.CACHE_KEY}: ${err?.message}`);
    }

    return dto;
  }

  async getEffectiveShopLimits(
    shopOverride?: {
      maxStaffQuota?: number | null;
      maxCustomRolesQuota?: number | null;
    },
  ): Promise<EffectiveShopLimits> {
    const globalSettings = await this.getSettings();

    return {
      maxStaff:
        typeof shopOverride?.maxStaffQuota === 'number' && shopOverride.maxStaffQuota > 0
          ? shopOverride.maxStaffQuota
          : globalSettings.maxStaffPerShop,
      maxCustomRoles:
        typeof shopOverride?.maxCustomRolesQuota === 'number' && shopOverride.maxCustomRolesQuota > 0
          ? shopOverride.maxCustomRolesQuota
          : globalSettings.maxCustomRolesPerShop,
      inviteExpiryHours: globalSettings.staffInviteExpiryHours,
      retentionDays: globalSettings.shopAuditRetentionDays,
    };
  }

  async updateSettings(data: any): Promise<PlatformSettingsDto> {
    let rawCommissionRate: Decimal;
    let minWithdrawal: number | undefined;
    try {
      rawCommissionRate = new Decimal(
        data.commissionRate === undefined ? 2 : String(data.commissionRate),
      );
      minWithdrawal =
        data.minWithdrawal === undefined
          ? undefined
          : toIdrNumber(data.minWithdrawal, 'EXACT');
    } catch {
      throw new BadRequestAppException(
        'Tarif komisi atau minimal penarikan tidak valid',
        ErrorCode.BAD_REQUEST,
      );
    }
    if (
      !rawCommissionRate.isFinite() ||
      rawCommissionRate.lt(0) ||
      rawCommissionRate.gt(100)
    ) {
      throw new BadRequestAppException(
        'Tarif komisi harus berada pada rentang 0 sampai 100 persen',
        ErrorCode.BAD_REQUEST,
      );
    }
    const commissionRate = rawCommissionRate.toDecimalPlaces(
      2,
      Decimal.ROUND_HALF_UP,
    );

    const settings = await this.prisma.platformSettings.upsert({
      where: { id: 'global' },
      update: {
        platformName: data.platformName,
        contactEmail: data.contactEmail,
        commissionRate,
        minWithdrawal,
        maintenanceMode: data.maintenanceMode,
        maxStaffPerShop: data.maxStaffPerShop !== undefined ? Number(data.maxStaffPerShop) : undefined,
        maxCustomRolesPerShop: data.maxCustomRolesPerShop !== undefined ? Number(data.maxCustomRolesPerShop) : undefined,
        staffInviteExpiryHours: data.staffInviteExpiryHours !== undefined ? Number(data.staffInviteExpiryHours) : undefined,
        shopAuditRetentionDays: data.shopAuditRetentionDays !== undefined ? Number(data.shopAuditRetentionDays) : undefined,
      },
      create: {
        id: 'global',
        platformName: data.platformName || 'Larisin B2B Portal',
        contactEmail: data.contactEmail || 'b2b-support@larisin.com',
        commissionRate,
        minWithdrawal: minWithdrawal ?? 100000,
        maintenanceMode: data.maintenanceMode || false,
        maxStaffPerShop: Number(data.maxStaffPerShop) || 20,
        maxCustomRolesPerShop: Number(data.maxCustomRolesPerShop) || 10,
        staffInviteExpiryHours: Number(data.staffInviteExpiryHours) || 72,
        shopAuditRetentionDays: Number(data.shopAuditRetentionDays) || 180,
      },
    });

    // Invalidate Redis cache
    try {
      await this.redis.del(this.CACHE_KEY);
    } catch (err: any) {
      this.logger.warn(`Redis del failed for ${this.CACHE_KEY}: ${err?.message}`);
    }

    return {
      platformName: settings.platformName,
      contactEmail: settings.contactEmail,
      commissionRate: Number(settings.commissionRate),
      minWithdrawal: Number(settings.minWithdrawal),
      maintenanceMode: settings.maintenanceMode,
      maxStaffPerShop: settings.maxStaffPerShop ?? 20,
      maxCustomRolesPerShop: settings.maxCustomRolesPerShop ?? 10,
      staffInviteExpiryHours: settings.staffInviteExpiryHours ?? 72,
      shopAuditRetentionDays: settings.shopAuditRetentionDays ?? 180,
    };
  }
}
