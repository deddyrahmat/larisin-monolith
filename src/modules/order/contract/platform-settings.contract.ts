export const PLATFORM_SETTINGS_CONTRACT = 'PLATFORM_SETTINGS_CONTRACT';

export interface PlatformSettingsDto {
  platformName: string;
  contactEmail: string;
  commissionRate: number;
  minWithdrawal: number;
  maintenanceMode: boolean;
  maxStaffPerShop: number;
  maxCustomRolesPerShop: number;
  staffInviteExpiryHours: number;
  shopAuditRetentionDays: number;
}

export interface EffectiveShopLimits {
  maxStaff: number;
  maxCustomRoles: number;
  inviteExpiryHours: number;
  retentionDays: number;
}

export interface IPlatformSettingsContract {
  getSettings(): Promise<PlatformSettingsDto>;
  getEffectiveShopLimits(
    shopOverride?: {
      maxStaffQuota?: number | null;
      maxCustomRolesQuota?: number | null;
    },
  ): Promise<EffectiveShopLimits>;
}
