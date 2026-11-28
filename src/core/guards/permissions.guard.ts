import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ForbiddenAppException } from '../exceptions/app.exception.js';
import { ErrorCode } from '../exceptions/error-codes.js';
import { isPlatformAdminOrStaff, isSuperAdminRole } from '../auth/portal-policy.js';
import { PermissionRequirement } from './require-permissions.decorator.js';

interface PermissionUser {
  primaryRole?: string;
  global_permissions?: string[];
  tenant_permissions?: Record<string, string[]>;
}

interface PermissionRequest {
  user?: PermissionUser;
  params?: Record<string, string | undefined>;
  body?: { shopId?: string };
  headers?: Record<string, string | string[] | undefined>;
}

@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(private reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const requirements = this.reflector.getAllAndOverride<
      PermissionRequirement[]
    >('permissions', [context.getHandler(), context.getClass()]);

    if (!requirements?.length) return true;

    const request = context
      .switchToHttp()
      .getRequest<PermissionRequest>();
    const user = request.user;

    if (!user) {
      throw new ForbiddenAppException(
        'User tidak terautentikasi',
        ErrorCode.FORBIDDEN,
      );
    }

    const hasPermission = requirements.some((requirement) =>
      this.checkPermission(request, user, requirement),
    );

    if (!hasPermission) {
      throw new ForbiddenAppException(
        `Akses ditolak: izin "${requirements.map(({ action }) => action).join(' atau ')}" diperlukan`,
        ErrorCode.INSUFFICIENT_PERMISSION,
        {
          required:
            requirements.length === 1
              ? requirements[0].action
              : requirements.map(({ action }) => action),
        },
      );
    }

    return true;
  }

  private checkPermission(
    request: PermissionRequest,
    user: PermissionUser,
    requirement: PermissionRequirement,
  ): boolean {
    const { action, isTenantSpecific } = requirement;
    const effectiveRole = user.primaryRole || (user as any).role || '';

    // Strict Portal Segregation: Platform Admin/Staff MUST NOT access tenant-specific seller endpoints
    if (isTenantSpecific && isPlatformAdminOrStaff(effectiveRole, user.global_permissions)) {
      return false;
    }

    const [domain] = action.split(':');
    const tenantPermissions = user.tenant_permissions || {};

    if (isTenantSpecific) {
      const shopId = this.extractShopId(request);
      if (shopId) {
        const perms = tenantPermissions[shopId] || [];
        if (perms.includes(action)) return true;
        if (domain && (perms.includes(`${domain}:manage`) || perms.includes('shop:manage'))) {
          return true;
        }
        return false;
      }
    }

    if (isSuperAdminRole(effectiveRole)) {
      return true;
    }

    if (user.global_permissions?.includes(action)) return true;

    // Check domain-level super-permission (e.g. user:manage satisfies user:read)
    if (domain) {
      if (
        user.global_permissions?.includes(`${domain}:manage`) ||
        user.global_permissions?.includes(`${domain}:manage_all`)
      ) {
        return true;
      }
    }

    return Object.values(tenantPermissions).some((permissions) =>
      permissions.includes(action) || (domain && permissions.includes(`${domain}:manage`)),
    );
  }

  private extractShopId(request: PermissionRequest): string | undefined {
    const headerShopId = request.headers?.['x-shop-id'];

    return (
      request.params?.shopId ||
      request.body?.shopId ||
      (typeof headerShopId === 'string' ? headerShopId : undefined)
    );
  }
}
