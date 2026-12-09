import { Injectable, Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { UserPrismaService } from '../../user/repository/user-prisma.service.js';
import { UnauthorizedAppException } from '../../../core/exceptions/app.exception.js';
import { ErrorCode } from '../../../core/exceptions/error-codes.js';
import { isVendorAccount } from '../../../core/auth/portal-policy.js';
import { AuthClaimsService } from '../session/auth-claims.service.js';
import { AuthSessionStore } from '../session/auth-session.store.js';
import { SecurityAuditService } from '../session/security-audit.service.js';
import { TrustedDeviceService } from '../session/trusted-device.service.js';
import type { ClientRequestMeta } from './password-auth.service.js';
import { TokenService } from './token.service.js';
import type { ClientAppId } from '../session/client-app.js';

@Injectable()
export class SessionLogoutService {
  private readonly logger = new Logger(SessionLogoutService.name);

  constructor(
    private readonly prisma: UserPrismaService,
    private readonly claimsService: AuthClaimsService,
    private readonly tokenService: TokenService,
    private readonly sessionStore: AuthSessionStore,
    private readonly trustedDeviceService: TrustedDeviceService,
    private readonly securityAuditService: SecurityAuditService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  async logout(
    userId: string,
    app: ClientAppId,
    scope: 'current' | 'all' = 'current',
    jtiOrJtis?: string | string[],
    clientType: 'web' | 'mobile' = 'web',
  ) {
    let revokedLinkedSessions = 0;
    let revokedB2cSessions = 0;
    let vendorCrossAppLogout = false;
    if (scope === 'all') {
      await this.tokenService.revokeAllSessions(userId);
      await this.trustedDeviceService.revokeAllDevices(userId);
      this.emitSessionsRevoked(userId, 'GLOBAL_LOGOUT', [
        'b2c-storefront',
        'b2b-portal',
      ]);
    } else {
      const targetJtis = [...new Set(
        (Array.isArray(jtiOrJtis) ? jtiOrJtis : [jtiOrJtis]).filter(
          (jti): jti is string => typeof jti === 'string' && jti.length > 0,
        ),
      )];
      if (app === 'b2b-portal' && clientType === 'web') {
        const loaded = await this.claimsService.loadUserWithClaims(userId);
        vendorCrossAppLogout = Boolean(
          loaded &&
            isVendorAccount(
              loaded.claims.primaryRole,
              loaded.claims.global_permissions,
              loaded.claims.tenant_permissions,
            ),
        );
        if (vendorCrossAppLogout) {
          const revokedB2cJtis = await this.tokenService.revokeAppSessions(
            userId,
            'b2c-storefront',
            { clientType: 'web' },
          );
          revokedB2cSessions = revokedB2cJtis.length;
        }
      }
      for (const jti of targetJtis) {
        revokedLinkedSessions += await this.tokenService.revokeSessionOrGroup(userId, jti);
      }
      if (vendorCrossAppLogout) {
        this.emitSessionsRevoked(userId, 'VENDOR_LOGOUT', [
          'b2b-portal',
          'b2c-storefront',
        ]);
      }
    }

    const user = await this.prisma.user.findFirst({
      where: { id: userId, deletedAt: null },
      select: { email: true },
    });

    if (vendorCrossAppLogout) {
      await this.securityAuditService.recordEvent({
        userId,
        email: user?.email || 'unknown',
        action: 'VENDOR_CROSS_APP_LOGOUT',
        status: 'SUCCESS',
        details: {
          sourceApp: app,
          revokedApps: ['b2b-portal', 'b2c-storefront'],
          revokedB2cSessions,
        },
      });
    }

    await this.securityAuditService.recordEvent({
      userId,
      email: user?.email || 'unknown',
      action: 'LOGOUT',
      status: 'SUCCESS',
      details: {
        scope: scope || 'current',
        app,
        revokedSession: revokedLinkedSessions > 0 || scope === 'all',
        revokedLinkedSessions,
        revokedB2cSessions,
      },
    });

    return {
      success: true,
      message: `Logout dari ${app} berhasil`,
      revokedSession: revokedLinkedSessions > 0 || scope === 'all',
      revokedLinkedSessions,
      revokedB2cSessions,
      vendorCrossAppLogout,
    };
  }

  async getCurrentUser(userId: string) {
    const loaded = await this.claimsService.loadUserWithClaims(userId);
    if (!loaded) throw new UnauthorizedAppException('Sesi login tidak valid', ErrorCode.UNAUTHORIZED);

    const { user, claims } = loaded;

    return {
      id: user.id,
      name: user.name,
      role: claims.primaryRole,
      avatarUrl: user.profile?.profileImage || null,
      ...claims,
    };
  }

  async getSecurityAudit(userId: string, limit = 20) {
    const user = await this.prisma.user.findFirst({
      where: { id: userId, deletedAt: null },
    });
    const events = await this.securityAuditService.getRecentActivities(
      userId,
      user?.email,
      limit,
    );
    return { events };
  }

  async getTrustedDevices(userId: string, currentDeviceId?: string) {
    const devices = await this.trustedDeviceService.listUserDevices(
      userId,
      currentDeviceId,
    );
    return { devices };
  }

  async revokeTrustedDevice(
    userId: string,
    deviceId: string,
    meta?: ClientRequestMeta,
  ) {
    const user = await this.prisma.user.findFirst({
      where: { id: userId, deletedAt: null },
    });
    await this.trustedDeviceService.revokeDevice(userId, deviceId);
    if (user) {
      await this.securityAuditService.recordEvent({
        userId,
        email: user.email,
        action: 'TRUSTED_DEVICE_REVOKED',
        status: 'SUCCESS',
        ipAddress: meta?.ipAddress,
        userAgent: meta?.userAgent,
        details: { deviceId },
      });
    }
    return {
      message: 'Perangkat berhasil dicabut dari daftar perangkat tepercaya.',
      data: { revoked: true, deviceId },
    };
  }

  async revokeAllTrustedDevices(userId: string, meta?: ClientRequestMeta) {
    const user = await this.prisma.user.findFirst({
      where: { id: userId, deletedAt: null },
    });
    await this.trustedDeviceService.revokeAllDevices(userId);
    if (user) {
      await this.securityAuditService.recordEvent({
        userId,
        email: user.email,
        action: 'TRUSTED_DEVICE_REVOKED',
        status: 'SUCCESS',
        ipAddress: meta?.ipAddress,
        userAgent: meta?.userAgent,
        details: { scope: 'ALL_DEVICES' },
      });
    }
    return {
      message: 'Semua perangkat tepercaya berhasil dicabut.',
      data: { revokedAll: true },
    };
  }

  async clearSessionsAfterPasswordChange(userId: string, email: string, reason: string): Promise<void> {
    await this.tokenService.revokeAllSessions(userId);
    await this.trustedDeviceService.revokeAllDevices(userId);
    await this.sessionStore.clearPreAuth(email);
    this.emitSessionsRevoked(userId, reason, ['b2c-storefront', 'b2b-portal']);
  }

  public emitSessionsRevoked(
    userId: string,
    reason: string,
    revokedApps: ClientAppId[],
  ): void {
    try {
      this.eventEmitter.emit('auth.sessions_revoked', {
        userId,
        reason,
        revokedApps,
        timestamp: new Date().toISOString(),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(
        `Failed to publish session revocation for user ${userId} (${reason}): ${message}`,
      );
    }
  }
}
