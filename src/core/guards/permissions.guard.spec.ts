import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PermissionsGuard } from './permissions.guard.js';
import { ForbiddenAppException } from '../exceptions/app.exception.js';
import { isPlatformAdminOrStaff } from '../auth/portal-policy.js';

describe('PermissionsGuard & PortalPolicy (Strict Portal Segregation)', () => {
  const createContext = (
    user: Record<string, any> | undefined,
    params: Record<string, string> = {},
  ): ExecutionContext =>
    ({
      getHandler: () => ({}),
      getClass: () => ({}),
      switchToHttp: () => ({
        getRequest: () => ({ user, params, headers: {}, body: {} }),
      }),
    }) as unknown as ExecutionContext;

  it('classifies platform admins and internal staff strictly from customers and vendors', () => {
    assert.equal(isPlatformAdminOrStaff('SUPER_ADMIN', []), true);
    assert.equal(isPlatformAdminOrStaff('ADMIN', []), true);
    assert.equal(isPlatformAdminOrStaff('MARKETING', ['promotion:manage']), true);
    assert.equal(isPlatformAdminOrStaff('CS', []), true);
    assert.equal(isPlatformAdminOrStaff('CUSTOMER', ['user:read']), true);

    assert.equal(isPlatformAdminOrStaff('VENDOR_OWNER', []), false);
    assert.equal(isPlatformAdminOrStaff('VENDOR_STAFF', []), false);
    assert.equal(isPlatformAdminOrStaff('CUSTOMER', []), false);
  });

  it('blocks SUPER_ADMIN from tenant-specific seller endpoints', () => {
    const reflector = {
      getAllAndOverride: () => [{ action: 'product:create', isTenantSpecific: true }],
    } as unknown as Reflector;

    const guard = new PermissionsGuard(reflector);
    const ctx = createContext(
      {
        sub: 'usr_admin_001',
        primaryRole: 'SUPER_ADMIN',
        global_permissions: ['product:manage_all'],
        tenant_permissions: { shp_001: ['product:create'] },
      },
      { shopId: 'shp_001' },
    );

    assert.throws(() => guard.canActivate(ctx), ForbiddenAppException);
  });

  it('allows SUPER_ADMIN on global admin endpoints', () => {
    const reflector = {
      getAllAndOverride: () => [{ action: 'vendor:approve', isTenantSpecific: false }],
    } as unknown as Reflector;

    const guard = new PermissionsGuard(reflector);
    const ctx = createContext({
      sub: 'usr_admin_001',
      primaryRole: 'SUPER_ADMIN',
      global_permissions: ['vendor:approve'],
      tenant_permissions: {},
    });

    assert.equal(guard.canActivate(ctx), true);
  });

  it('allows VENDOR_OWNER only within their authorized tenant shopId', () => {
    const reflector = {
      getAllAndOverride: () => [{ action: 'product:create', isTenantSpecific: true }],
    } as unknown as Reflector;

    const guard = new PermissionsGuard(reflector);
    const ownShopCtx = createContext(
      {
        sub: 'usr_vendor_001',
        primaryRole: 'VENDOR_OWNER',
        global_permissions: [],
        tenant_permissions: { shp_vendor_001: ['product:create'] },
      },
      { shopId: 'shp_vendor_001' },
    );
    const otherShopCtx = createContext(
      {
        sub: 'usr_vendor_001',
        primaryRole: 'VENDOR_OWNER',
        global_permissions: [],
        tenant_permissions: { shp_vendor_001: ['product:create'] },
      },
      { shopId: 'shp_vendor_999' },
    );

    assert.equal(guard.canActivate(ownShopCtx), true);
    assert.throws(() => guard.canActivate(otherShopCtx), ForbiddenAppException);
  });
});
