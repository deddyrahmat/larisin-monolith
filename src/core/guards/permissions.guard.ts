import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ForbiddenAppException } from '../exceptions/app.exception.js';
import { ErrorCode } from '../exceptions/error-codes.js';
import { isPlatformAdminOrStaff, isSuperAdminRole } from '../auth/portal-policy.js';
import { PermissionRequirement } from './require-permissions.decorator.js';

interface PermissionUser {
  primaryRole?: string;
  role?: string;
  shopId?: string;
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
    const { action, isTenantSpecific, isGlobalOnly } = requirement;
    const effectiveRole = user.primaryRole || user.role || '';
    const isPlatformUser = isPlatformAdminOrStaff(effectiveRole, user.global_permissions);
    const [domain] = action.split(':');
    const tenantPermissions = user.tenant_permissions || {};

    // Strict Portal Segregation (Direction 1):
    // Platform Admin/Staff MUST NOT access tenant-specific seller endpoints
    if (isTenantSpecific && isPlatformUser) {
      return false;
    }

    // Strict Portal Segregation (Direction 2 — P0-2):
    // Global-only admin endpoints MUST ONLY accept Platform Admin / Platform Staff
    // with global_permissions and NEVER fall back to tenant_permissions.
    if (isGlobalOnly) {
      if (isSuperAdminRole(effectiveRole)) {
        return true;
      }
      if (!isPlatformUser) {
        return false;
      }
      if (user.global_permissions?.includes(action)) {
        return true;
      }
      if (
        domain &&
        (user.global_permissions?.includes(`${domain}:manage`) ||
          user.global_permissions?.includes(`${domain}:manage_all`))
      ) {
        return true;
      }
      return false;
    }

    if (isTenantSpecific) {
      const shopId = this.extractShopId(request);
      if (shopId) {
        return this.hasTenantAction(tenantPermissions[shopId], action, domain);
      }

      // P0-4 hardening: when no explicit shopId is present on request, ONLY allow
      // unambiguous single-shop accounts or verified JWT user.shopId claim.
      // Multi-shop users without explicit x-shop-id / body.shopId are rejected
      // to prevent Shop A vs Shop B permission confusion.
      const tenantShopIds = Object.keys(tenantPermissions);
      if (user.shopId && Object.prototype.hasOwnProperty.call(tenantPermissions, user.shopId)) {
        return this.hasTenantAction(tenantPermissions[user.shopId], action, domain);
      }
      if (tenantShopIds.length === 1) {
        return this.hasTenantAction(tenantPermissions[tenantShopIds[0]], action, domain);
      }
      return false;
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
      this.hasTenantAction(permissions, action, domain),
    );
  }

  private hasTenantAction(
    permissions: string[] | undefined,
    action: string,
    domain: string | undefined,
  ): boolean {
    if (!Array.isArray(permissions) || permissions.length === 0) {
      return false;
    }
    if (permissions.includes(action)) {
      return true;
    }
    if (domain && (permissions.includes(`${domain}:manage`) || permissions.includes('shop:manage'))) {
      return true;
    }
    return false;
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
