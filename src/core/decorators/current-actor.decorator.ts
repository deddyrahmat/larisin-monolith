import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { resolveTrustedClientIp } from '../http/client-ip.util.js';

export interface ActorContext {
  userId: string;
  email: string;
  name: string;
  roleName: string;
  shopId?: string;
  isOwner?: boolean;
  ipAddress?: string;
  userAgent?: string;
  traceId?: string;
  tenantPermissions?: Record<string, string[]>;
}

export const CurrentActor = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): ActorContext | null => {
    const request = ctx.switchToHttp().getRequest<FastifyRequest & { user?: any }>();
    const user = request.user;

    if (!user) {
      return null;
    }

    const userId = user.userId || user.sub || user.id || '';
    const email = user.email || '';
    const name = user.name || user.fullName || user.email?.split('@')[0] || 'Pengguna';
    const roleName = user.primaryRole || user.role || 'Member';

    // Resolusi shopId dari params, body, headers, atau token claims
    const headerShopId = request.headers['x-shop-id'] as string | undefined;
    const tenantShopId = user.tenant_permissions
      ? Object.keys(user.tenant_permissions)[0]
      : undefined;

    const shopId =
      (request.params as any)?.shopId ||
      (request.body as any)?.shopId ||
      headerShopId ||
      user.shopId ||
      tenantShopId ||
      undefined;

    // Hardened IP & User Agent resolution (anti-XFF-spoofing)
    const resolvedIp = resolveTrustedClientIp(request);
    const ipAddress = resolvedIp === 'unknown' ? '127.0.0.1' : resolvedIp;

    const userAgent = (request.headers['user-agent'] as string) || 'Unknown';
    const traceId =
      (request.headers['x-trace-id'] as string) ||
      (request.id as string) ||
      'unknown-trace';

    const isOwner = Boolean(
      user.primaryRole === 'VENDOR_OWNER' ||
      user.role === 'VENDOR_OWNER' ||
      (user.tenant_permissions && shopId && user.tenant_permissions[shopId]?.includes('staff:manage'))
    );

    return {
      userId,
      email,
      name,
      roleName,
      shopId,
      isOwner,
      ipAddress,
      userAgent,
      traceId,
      tenantPermissions: user.tenant_permissions || undefined,
    };
  },
);
