import { SetMetadata } from '@nestjs/common';

export interface PermissionRequirement {
  action: string;
  isTenantSpecific?: boolean;
}

export const RequirePermissions = (...permissions: PermissionRequirement[]) =>
  SetMetadata('permissions', permissions);
