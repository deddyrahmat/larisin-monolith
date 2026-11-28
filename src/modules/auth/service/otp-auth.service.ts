import { Injectable, Logger } from '@nestjs/common';
import { RequestLoginOtpDto, ResendOtpDto, VerifyOtpDto } from '../dto/otp.dto.js';
import { normalizeEmail } from '../../../common/utils/email.normalizer.js';
import { TokenService } from './token.service.js';
import { TrustedDeviceService } from '../session/trusted-device.service.js';
import { SecurityAuditService } from '../session/security-audit.service.js';
import { AuthSessionStore } from '../session/auth-session.store.js';
import { AuthClaimsService, SessionClaims } from '../session/auth-claims.service.js';
import { OtpService } from '../../notification/service/otp.service.js';
import { OtpPurpose } from '../../notification/dto/otp.dto.js';
import { ClientAppId } from '../session/client-app.js';
import {
  BadRequestAppException,
  UnauthorizedAppException,
} from '../../../core/exceptions/app.exception.js';
import { ErrorCode } from '../../../core/exceptions/error-codes.js';
import { ClientRequestMeta } from './password-auth.service.js';
import { TokenPair } from '../contract/auth.contract.js';

export interface OtpLoginResult {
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
}

@Injectable()
export class OtpAuthService {
  private readonly logger = new Logger(OtpAuthService.name);

  constructor(
    private readonly otpService: OtpService,
    private readonly tokenService: TokenService,
    private readonly trustedDeviceService: TrustedDeviceService,
    private readonly securityAuditService: SecurityAuditService,
    private readonly sessionStore: AuthSessionStore,
    private readonly claimsService: AuthClaimsService,
  ) {}

  private maskEmail(email: string): string {
    const parts = email.split('@');
    if (parts.length !== 2) return email;
    const [name, domain] = parts;
    if (name.length <= 2) {
      return `${name[0]}*@${domain}`;
    }
    return `${name.slice(0, 2)}***${name.slice(-1)}@${domain}`;
  }

  async requestLoginOtp(dto: RequestLoginOtpDto, meta?: ClientRequestMeta) {
    const normalizedEmail = normalizeEmail(dto.email);
    const loaded = await this.claimsService.loadUserWithClaimsByEmail(normalizedEmail);
    if (!loaded) {
      throw new BadRequestAppException(
        'Alamat email belum terdaftar di sistem. Silakan buat akun terlebih dahulu.',
        ErrorCode.USER_NOT_FOUND,
      );
    }

    const { user, claims } = loaded;
    const isPrivilegedUser = [
      'VENDOR_OWNER',
      'VENDOR_STAFF',
      'SUPER_ADMIN',
      'ADMIN',
    ].includes(claims.primaryRole);
    const enforce2fa = process.env.ENFORCE_PRIVILEGED_2FA === 'true';

    if (isPrivilegedUser && enforce2fa) {
      throw new BadRequestAppException(
        'Akun Merchant/Admin wajib login menggunakan Kata Sandi dan 2FA.',
        ErrorCode.PRIVILEGED_2FA_REQUIRED,
      );
    }

    await this.otpService.sendOtp({
      identifier: normalizedEmail,
      purpose: OtpPurpose.LOGIN_2FA,
      name: user.name,
      channel: dto.channel,
    });

    void this.securityAuditService
      .recordEvent({
        userId: user.id,
        email: normalizedEmail,
        action: 'OTP_REQUESTED',
        status: 'SUCCESS',
        ipAddress: meta?.ipAddress,
        userAgent: meta?.userAgent,
        details: { flow: 'PASSWORDLESS_LOGIN' },
      })
      .catch((err) => this.logger.warn(`Audit log failed: ${err}`));

    return {
      email: normalizedEmail,
      maskedEmail: this.maskEmail(normalizedEmail),
      requiresOtp: true,
      message: 'Kode OTP login telah dikirim ke email Anda. Berlaku selama 5 menit.',
    };
  }

  async verifyLoginOtp(
    dto: VerifyOtpDto,
    app: ClientAppId,
    meta?: ClientRequestMeta,
  ): Promise<OtpLoginResult> {
    const rawEmail = dto.email || dto.identifier;
    if (!rawEmail) {
      throw new BadRequestAppException('Email wajib disertakan', ErrorCode.BAD_REQUEST);
    }
    const normalizedEmail = normalizeEmail(rawEmail);

    await this.otpService.verifyOtp({
      identifier: normalizedEmail,
      otp: dto.otp,
      purpose: OtpPurpose.LOGIN_2FA,
    });

    const [, loaded] = await Promise.all([
      this.sessionStore.clearPreAuth(normalizedEmail),
      this.claimsService.loadUserWithClaimsByEmail(normalizedEmail),
    ]);

    if (!loaded) {
      throw new UnauthorizedAppException('Sesi login tidak valid', ErrorCode.UNAUTHORIZED);
    }

    const { user, claims } = loaded;

    const trustedDevicePromise = dto.trustDevice
      ? this.trustedDeviceService
          .registerDevice(user.id, {
            deviceId: meta?.deviceId,
            deviceName: dto.deviceName,
            ipAddress: meta?.ipAddress,
            userAgent: meta?.userAgent,
          })
          .then((registered) => {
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
          })
      : Promise.resolve(undefined);

    const [trustedDevice, tokens] = await Promise.all([
      trustedDevicePromise,
      this.tokenService.issueTokens(claims, app),
    ]);

    void this.securityAuditService
      .recordEvent({
        userId: user.id,
        email: normalizedEmail,
        action: 'LOGIN_OTP_SUCCESS',
        status: 'SUCCESS',
        ipAddress: meta?.ipAddress,
        userAgent: meta?.userAgent,
      })
      .catch((err) => this.logger.warn(`Audit log failed: ${err}`));

    return {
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

  async resendLoginOtp(dto: ResendOtpDto) {
    const rawEmail = dto.email || dto.identifier;
    if (!rawEmail) {
      throw new BadRequestAppException('Email wajib disertakan', ErrorCode.BAD_REQUEST);
    }
    const normalizedEmail = normalizeEmail(rawEmail);
    await this.otpService.resendOtp({
      identifier: normalizedEmail,
      purpose: OtpPurpose.LOGIN_2FA,
      channel: dto.channel,
    });

    return {
      email: normalizedEmail,
      maskedEmail: this.maskEmail(normalizedEmail),
      message: 'Kode OTP login baru telah dikirim ke email Anda. Berlaku selama 5 menit.',
    };
  }
}
