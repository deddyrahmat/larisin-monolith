import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PermissionsGuard } from './permissions.guard.js';
import { ForbiddenAppException } from '../exceptions/app.exception.js';
import { isPlatformAdminOrStaff } from '../auth/portal-policy.js';

void describe('PermissionsGuard & PortalPolicy (Strict Portal Segregation)', () => {
  const createContext = (
    user: Record<string, any> | undefined,
    params: Record<string, string> = {},
    headers: Record<string, string> = {},
    body: Record<string, any> = {},
  ): ExecutionContext =>
    ({
      getHandler: () => ({}),
      getClass: () => ({}),
      switchToHttp: () => ({
        getRequest: () => ({ user, params, headers, body }),
      }),
    }) as unknown as ExecutionContext;

  void it('classifies platform admins and internal staff strictly from customers and vendors', () => {
    assert.equal(isPlatformAdminOrStaff('SUPER_ADMIN', []), true);
    assert.equal(isPlatformAdminOrStaff('ADMIN', []), true);
    assert.equal(isPlatformAdminOrStaff('MARKETING', ['promotion:manage']), true);
    assert.equal(isPlatformAdminOrStaff('CS', []), true);
    assert.equal(isPlatformAdminOrStaff('CUSTOMER', ['user:read']), true);

    assert.equal(isPlatformAdminOrStaff('VENDOR_OWNER', []), false);
    assert.equal(isPlatformAdminOrStaff('VENDOR_STAFF', []), false);
    assert.equal(isPlatformAdminOrStaff('CUSTOMER', []), false);
  });

  void it('blocks SUPER_ADMIN from tenant-specific seller endpoints', () => {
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

  void it('allows SUPER_ADMIN on global admin endpoints', () => {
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

  void it('does not use tenant permissions to authorize global routes', () => {
    const reflector = {
      getAllAndOverride: () => [{ action: 'report:read' }],
    } as unknown as Reflector;

    const guard = new PermissionsGuard(reflector);
    const vendorCtx = createContext({
      sub: 'usr_vendor_001',
      primaryRole: 'VENDOR_OWNER',
      global_permissions: [],
      tenant_permissions: { shp_vendor_001: ['report:read'] },
    });

    assert.throws(() => guard.canActivate(vendorCtx), ForbiddenAppException);
  });

  void it('allows VENDOR_OWNER only within their authorized tenant shopId', () => {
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

  void it('P0-2: blocks VENDOR_OWNER with tenant promotion:manage from isGlobalOnly admin routes', () => {
    const reflector = {
      getAllAndOverride: () => [{ action: 'promotion:manage', isGlobalOnly: true }],
    } as unknown as Reflector;

    const guard = new PermissionsGuard(reflector);
    const vendorCtx = createContext({
      sub: 'usr_vendor_001',
      primaryRole: 'VENDOR_OWNER',
      global_permissions: [],
      tenant_permissions: { shp_vendor_001: ['promotion:manage', 'shop:manage'] },
    });

    assert.throws(() => guard.canActivate(vendorCtx), ForbiddenAppException);
  });

  void it('P0-2: allows Platform Staff with global promotion:manage on isGlobalOnly routes', () => {
    const reflector = {
      getAllAndOverride: () => [{ action: 'promotion:manage', isGlobalOnly: true }],
    } as unknown as Reflector;

    const guard = new PermissionsGuard(reflector);
    const marketingCtx = createContext({
      sub: 'usr_mkt_001',
      primaryRole: 'MARKETING',
      global_permissions: ['promotion:manage'],
      tenant_permissions: {},
    });
    const csWithoutPromoCtx = createContext({
      sub: 'usr_cs_001',
      primaryRole: 'CS',
      global_permissions: ['product:read_all'],
      tenant_permissions: {},
    });

    assert.equal(guard.canActivate(marketingCtx), true);
    assert.throws(() => guard.canActivate(csWithoutPromoCtx), ForbiddenAppException);
  });

  void it('P0-4: rejects multi-shop vendor on isTenantSpecific route when shopId is omitted', () => {
    const reflector = {
      getAllAndOverride: () => [{ action: 'product:update', isTenantSpecific: true }],
    } as unknown as Reflector;

    const guard = new PermissionsGuard(reflector);
    const ambiguousCtx = createContext({
      sub: 'usr_multi_001',
      primaryRole: 'VENDOR_STAFF',
      global_permissions: [],
      tenant_permissions: {
        shp_a: ['product:update'],
        shp_b: ['finance:read'],
      },
    });
    const explicitShopACtx = createContext(
      {
        sub: 'usr_multi_001',
        primaryRole: 'VENDOR_STAFF',
        global_permissions: [],
        tenant_permissions: {
          shp_a: ['product:update'],
          shp_b: ['finance:read'],
        },
      },
      {},
      { 'x-shop-id': 'shp_a' },
    );
    const explicitShopBCtx = createContext(
      {
        sub: 'usr_multi_001',
        primaryRole: 'VENDOR_STAFF',
        global_permissions: [],
        tenant_permissions: {
          shp_a: ['product:update'],
          shp_b: ['finance:read'],
        },
      },
      {},
      { 'x-shop-id': 'shp_b' },
    );

    assert.throws(() => guard.canActivate(ambiguousCtx), ForbiddenAppException);
    assert.equal(guard.canActivate(explicitShopACtx), true);
    assert.throws(() => guard.canActivate(explicitShopBCtx), ForbiddenAppException);
  });
});
