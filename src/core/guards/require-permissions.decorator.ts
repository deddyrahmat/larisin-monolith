import { SetMetadata } from '@nestjs/common';

export interface PermissionRequirement {
  action: string;
  isTenantSpecific?: boolean;
  /**
   * Strict Portal Segregation (Direction 2):
   * Restricts the route exclusively to Platform Admin / Platform Staff with
   * global permissions. Tenant-scoped `tenant_permissions` are NEVER evaluated.
   */
  isGlobalOnly?: boolean;
}

export const RequirePermissions = (...permissions: PermissionRequirement[]) =>
  SetMetadata('permissions', permissions);
