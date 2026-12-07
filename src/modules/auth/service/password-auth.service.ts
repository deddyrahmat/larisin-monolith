import { Injectable, Logger } from '@nestjs/common';
import * as bcryptjs from 'bcryptjs';
import { LoginDto } from '../dto/login.dto.js';
import { normalizeEmail } from '../../../common/utils/email.normalizer.js';
import { BruteForceProtectionService } from './brute-force-protection.service.js';
import { TokenService } from './token.service.js';
import { TrustedDeviceService } from '../session/trusted-device.service.js';
import { SecurityAuditService } from '../session/security-audit.service.js';
import { AuthSessionStore } from '../session/auth-session.store.js';
import { AuthClaimsService, SessionClaims } from '../session/auth-claims.service.js';
import { OtpService } from '../../notification/service/otp.service.js';
import { OtpPurpose } from '../../notification/dto/otp.dto.js';
import { ClientAppId } from '../session/client-app.js';
import { UnauthorizedAppException } from '../../../core/exceptions/app.exception.js';
import { ErrorCode } from '../../../core/exceptions/error-codes.js';
import { maskEmail } from '../../../common/utils/email.masker.js';
import { isPrivilegedAccount } from '../../../core/auth/portal-policy.js';

export interface ClientRequestMeta {
  clientType?: 'web' | 'mobile';
  ipAddress?: string;
  userAgent?: string;
  deviceId?: string;
  trustedDeviceToken?: string;
}

export type PasswordLoginResult =
  | {
      requiresOtp: true;
      email: string;
      maskedEmail: string;
      message: string;
    }
  | {
      requiresOtp: false;
      user: {
        id: string;
        name: string;
        role: string;
        avatarUrl?: string | null;
      } & SessionClaims;
      accessToken: string;
      refreshToken: string;
      trustedDevice?: {
        deviceId: string;
        rawToken: string;
        deviceName: string;
      };
    };

@Injectable()
export class PasswordAuthService {
  private readonly logger = new Logger(PasswordAuthService.name);
  // Constant-time mitigation dummy hash for timing-attack normalization
  private static readonly DUMMY_BCRYPT_HASH =
    '$2a$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy';

  constructor(
    private readonly bruteForce: BruteForceProtectionService,
    private readonly tokenService: TokenService,
    private readonly trustedDeviceService: TrustedDeviceService,
    private readonly securityAuditService: SecurityAuditService,
    private readonly sessionStore: AuthSessionStore,
    private readonly claimsService: AuthClaimsService,
    private readonly otpService: OtpService,
  ) {}

  async authenticate(
    loginDto: LoginDto,
    app: ClientAppId,
    meta?: ClientRequestMeta,
  ): Promise<PasswordLoginResult> {
    const normalizedEmail = normalizeEmail(loginDto.email);

    // 1. Defend against Brute Force Lockout & fetch user + profile + claims in 1 query
    await this.bruteForce.assertNotLocked(normalizedEmail);
    const loaded = await this.claimsService.loadUserWithClaimsByEmail(normalizedEmail);

    // 2. User verification with Constant-Time Timing Attack Mitigation
    if (!loaded) {
      await bcryptjs.compare(loginDto.password, PasswordAuthService.DUMMY_BCRYPT_HASH);

      void this.securityAuditService
        .recordEvent({
          email: normalizedEmail,
          action: 'LOGIN_PASSWORD_FAILED',
          status: 'FAILED',
          ipAddress: meta?.ipAddress,
          userAgent: meta?.userAgent,
          details: { reason: 'User not found or inactive' },
        })
        .catch((err) => this.logger.warn(`Audit log failed: ${err}`));

      await this.bruteForce.handleFailedAttempt(normalizedEmail, {
        ipAddress: meta?.ipAddress,
        userAgent: meta?.userAgent,
        details: { reason: 'User not found or inactive' },
      });
      throw new UnauthorizedAppException('Email atau password salah', ErrorCode.UNAUTHORIZED);
    }

    const { user, claims } = loaded;
    const isPasswordValid = await bcryptjs.compare(loginDto.password, user.password);
    if (!isPasswordValid) {
      void this.securityAuditService
        .recordEvent({
          userId: user.id,
          email: normalizedEmail,
          action: 'LOGIN_PASSWORD_FAILED',
          status: 'FAILED',
          ipAddress: meta?.ipAddress,
          userAgent: meta?.userAgent,
          details: { reason: 'Invalid password' },
        })
        .catch((err) => this.logger.warn(`Audit log failed: ${err}`));

      await this.bruteForce.handleFailedAttempt(normalizedEmail, {
        userId: user.id,
        ipAddress: meta?.ipAddress,
        userAgent: meta?.userAgent,
        details: { reason: 'Invalid password' },
      });
      throw new UnauthorizedAppException('Email atau password salah', ErrorCode.UNAUTHORIZED);
    }

    // 3. Adaptive 2FA: Only verify Trusted Device when privileged 2FA is actually enforced
    const isPrivilegedUser = isPrivilegedAccount(
      claims.primaryRole,
      claims.global_permissions,
      claims.tenant_permissions,
    );
    const enforce2fa = process.env.ENFORCE_PRIVILEGED_2FA === 'true';

    let isDeviceTrusted = false;
    const deviceIdToCheck = loginDto.deviceId || meta?.deviceId;
    const deviceTokenToCheck = loginDto.trustedDeviceToken || meta?.trustedDeviceToken;

    if (isPrivilegedUser && enforce2fa) {
      if (deviceIdToCheck && deviceTokenToCheck) {
        const verified = await this.trustedDeviceService.verifyDevice(
          user.id,
          deviceIdToCheck,
          deviceTokenToCheck,
          meta?.ipAddress,
        );
        if (verified) {
          isDeviceTrusted = true;
          void this.securityAuditService
            .recordEvent({
              userId: user.id,
              email: normalizedEmail,
              action: 'TRUSTED_DEVICE_USED',
              status: 'SUCCESS',
              ipAddress: meta?.ipAddress,
              userAgent: meta?.userAgent,
              details: {
                deviceId: verified.deviceId,
                deviceName: verified.deviceName,
              },
            })
            .catch((err) => this.logger.warn(`Audit log failed: ${err}`));
        }
      }

      if (!isDeviceTrusted) {
        await Promise.all([
          this.sessionStore.setPreAuth(normalizedEmail, {
            userId: user.id,
            passwordVerified: true,
          }),
          this.otpService.sendOtp({
            identifier: normalizedEmail,
            purpose: OtpPurpose.LOGIN_2FA,
            name: user.name,
          }),
        ]);

        void this.securityAuditService
          .recordEvent({
            userId: user.id,
            email: normalizedEmail,
            action: 'OTP_REQUESTED',
            status: 'SUCCESS',
            ipAddress: meta?.ipAddress,
            userAgent: meta?.userAgent,
            details: { flow: 'PRIVILEGED_2FA' },
          })
          .catch((err) => this.logger.warn(`Audit log failed: ${err}`));

        return {
          requiresOtp: true,
          email: normalizedEmail,
          maskedEmail: maskEmail(normalizedEmail),
          message:
            'Verifikasi 2FA wajib untuk akun Merchant/Admin. Kode OTP telah dikirim ke email.',
        };
      }
    }

    // 4. Parallelize post-auth state writes (brute-force clear, trusted device, token issuance)
    let trustedDevicePromise: Promise<
      { deviceId: string; rawToken: string; deviceName: string } | undefined
    > = Promise.resolve(undefined);

    if (loginDto.trustDevice) {
      trustedDevicePromise = (async () => {
        if (deviceIdToCheck && deviceTokenToCheck) {
          const existing = await this.trustedDeviceService.verifyDevice(
            user.id,
            deviceIdToCheck,
            deviceTokenToCheck,
            meta?.ipAddress,
          );
          if (existing) {
            return {
              deviceId: existing.deviceId,
              rawToken: deviceTokenToCheck,
              deviceName: existing.deviceName,
            };
          }
        }
        const registered = await this.trustedDeviceService.registerDevice(user.id, {
          deviceId: meta?.deviceId || loginDto.deviceId,
          deviceName: loginDto.deviceName,
          ipAddress: meta?.ipAddress,
          userAgent: meta?.userAgent,
        });
        void this.securityAuditService
          .recordEvent({
            userId: user.id,
            email: normalizedEmail,
            action: 'TRUSTED_DEVICE_REGISTERED',
            status: 'SUCCESS',
            ipAddress: meta?.ipAddress,
            userAgent: meta?.userAgent,
            details: {
              deviceId: registered.deviceId,
              deviceName: registered.deviceName,
            },
          })
          .catch((err) => this.logger.warn(`Audit log failed: ${err}`));
        return registered;
      })();
    }

    const [, trustedDevice, tokens] = await Promise.all([
      this.bruteForce.handleSuccess(normalizedEmail),
      trustedDevicePromise,
      this.tokenService.issueTokens(claims, app, {
        clientType: meta?.clientType,
        ipAddress: meta?.ipAddress,
        userAgent: meta?.userAgent,
      }),
    ]);

    void this.securityAuditService
      .recordEvent({
        userId: user.id,
        email: normalizedEmail,
        action: 'LOGIN_PASSWORD_SUCCESS',
        status: 'SUCCESS',
        ipAddress: meta?.ipAddress,
        userAgent: meta?.userAgent,
      })
      .catch((err) => this.logger.warn(`Audit log failed: ${err}`));

    return {
      requiresOtp: false,
      user: {
        id: user.id,
        name: user.name,
        role: claims.primaryRole,
        avatarUrl: user.profile?.profileImage || null,
        ...claims,
      },
      ...tokens,
      trustedDevice,
    };
  }
}
