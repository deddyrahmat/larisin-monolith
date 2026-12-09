import { Injectable } from '@nestjs/common';
import { randomBytes } from 'crypto';
import { RedisService } from '../../notification/service/redis.service.js';
import {
  ForbiddenAppException,
  UnauthorizedAppException,
} from '../../../core/exceptions/app.exception.js';
import { ErrorCode } from '../../../core/exceptions/error-codes.js';
import { isPlatformAdminOrStaff } from '../../../core/auth/portal-policy.js';
import { AuthClaimsService } from '../session/auth-claims.service.js';
import { AuthSessionStore } from '../session/auth-session.store.js';
import { SecurityAuditService } from '../session/security-audit.service.js';
import type { ClientRequestMeta } from './password-auth.service.js';
import { TokenService } from './token.service.js';

@Injectable()
export class SsoAuthService {
  constructor(
    private readonly redis: RedisService,
    private readonly claimsService: AuthClaimsService,
    private readonly tokenService: TokenService,
    private readonly sessionStore: AuthSessionStore,
    private readonly securityAuditService: SecurityAuditService,
  ) {}

  async ssoHandoff(
    userId: string,
    target: 'seller-center' = 'seller-center',
    next?: string,
    sourceSessionJti?: string,
  ) {
    const claims = await this.claimsService.build(userId);
    if (isPlatformAdminOrStaff(claims.primaryRole, claims.global_permissions)) {
      throw new ForbiddenAppException(
        'Akun Admin/Staf Platform tidak diperbolehkan mengakses Seller Center atau mengelola toko. Gunakan akun terpisah untuk berjualan.',
        ErrorCode.SELLER_CENTER_NOT_ELIGIBLE,
      );
    }
    const sessionGroupId = sourceSessionJti
      ? await this.tokenService.ensureSessionGroup(userId, sourceSessionJti)
      : null;
    if (sourceSessionJti && !sessionGroupId) {
      throw new UnauthorizedAppException(
        'Sesi login tidak valid atau telah dicabut.',
        ErrorCode.INVALID_TOKEN,
      );
    }
    const token = randomBytes(32).toString('base64url');
    await this.redis.set(
      `sso:${token}`,
      JSON.stringify({ userId, target, sourceSessionJti, sessionGroupId }),
      60,
    );
    await this.securityAuditService.recordEvent({
      userId,
      email: claims.email,
      action: 'SSO_HANDOFF_INITIATED',
      status: 'SUCCESS',
      details: { target },
    });
    const SSO_NEXT_ALLOWLIST = ['/', '/onboarding', '/settings/verification'];
    const safeNext = SSO_NEXT_ALLOWLIST.includes(next ?? '') ? next : '/';
    const sellerCenterBaseUrl = (
      process.env.SELLER_CENTER_URL ||
      process.env.B2B_FRONTEND_URL ||
      'http://localhost:4000'
    ).replace(/\/+$/, '');
    return {
      ssoToken: token,
      redirectUrl: `${sellerCenterBaseUrl}/sso#token=${token}&next=${encodeURIComponent(safeNext!)}`,
    };
  }

  async ssoVerify(ssoToken: string) {
    return this.ssoExchange(ssoToken);
  }

  async ssoExchange(token: string, meta?: ClientRequestMeta) {
    let auditUserId: string | undefined;
    let auditEmail = 'unknown';
    try {
      const raw = await this.redis.getClient().eval(
        "local value = redis.call('GET', KEYS[1]); if value then redis.call('DEL', KEYS[1]); end; return value",
        1,
        `sso:${token}`,
      ) as string | null;
      if (!raw) {
        throw new UnauthorizedAppException(
          'Token SSO tidak valid atau sudah dipakai',
          ErrorCode.SSO_TOKEN_INVALID,
        );
      }

      let userId: string;
      let sourceSessionJti: string | undefined;
      let sessionGroupId: string | undefined;
      try {
        const parsed = JSON.parse(raw) as {
          userId?: unknown;
          sourceSessionJti?: unknown;
          sessionGroupId?: unknown;
        };
        if (typeof parsed.userId !== 'string' || !parsed.userId) {
          throw new Error('Missing user id');
        }
        userId = parsed.userId;
        sourceSessionJti =
          typeof parsed.sourceSessionJti === 'string' ? parsed.sourceSessionJti : undefined;
        sessionGroupId =
          typeof parsed.sessionGroupId === 'string' ? parsed.sessionGroupId : undefined;
      } catch {
        throw new UnauthorizedAppException('Format token tidak valid', ErrorCode.SSO_TOKEN_INVALID);
      }

      auditUserId = userId;
      if (
        sourceSessionJti &&
        !(await this.tokenService.isAccessSessionValid(userId, sourceSessionJti))
      ) {
        throw new UnauthorizedAppException(
          'Sesi login tidak valid atau telah dicabut.',
          ErrorCode.SSO_TOKEN_INVALID,
        );
      }

      const loaded = await this.claimsService.loadUserWithClaims(userId);
      if (!loaded) {
        throw new UnauthorizedAppException(
          'Pengguna tidak valid atau tidak aktif',
          ErrorCode.UNAUTHORIZED,
        );
      }
      const { user, claims } = loaded;
      auditEmail = user.email;

      if (isPlatformAdminOrStaff(claims.primaryRole, claims.global_permissions)) {
        throw new ForbiddenAppException(
          'Akun Admin/Staf Platform tidak diperbolehkan mengakses Seller Center atau mengelola toko.',
          ErrorCode.SELLER_CENTER_NOT_ELIGIBLE,
        );
      }

      const tokens = await this.tokenService.issueTokens(claims, 'b2b-portal', {
        sessionGroupId,
        clientType: meta?.clientType || 'web',
        ipAddress: meta?.ipAddress,
        userAgent: meta?.userAgent,
      });
      await this.securityAuditService.recordEvent({
        userId,
        email: auditEmail,
        action: 'SSO_EXCHANGE_SUCCESS',
        status: 'SUCCESS',
        ipAddress: meta?.ipAddress,
        userAgent: meta?.userAgent,
        details: { target: 'b2b-portal' },
      });
      return {
        user: {
          id: user.id,
          name: user.name,
          role: claims.primaryRole,
          avatarUrl: user.profile?.profileImage || null,
          ...claims,
        },
        ...tokens,
      };
    } catch (error) {
      await this.securityAuditService.recordEvent({
        userId: auditUserId,
        email: auditEmail,
        action: 'SSO_EXCHANGE_FAILED',
        status: 'FAILED',
        ipAddress: meta?.ipAddress,
        userAgent: meta?.userAgent,
        details: { target: 'b2b-portal' },
      });
      throw error;
    }
  }
}
