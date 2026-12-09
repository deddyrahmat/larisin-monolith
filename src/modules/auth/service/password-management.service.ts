import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import * as bcryptjs from 'bcryptjs';
import { createHash, randomBytes } from 'crypto';
import { normalizeEmail } from '../../../common/utils/email.normalizer.js';
import { maskEmail } from '../../../common/utils/email.masker.js';
import {
  BadRequestAppException,
  ForbiddenAppException,
  UnauthorizedAppException,
} from '../../../core/exceptions/app.exception.js';
import { ErrorCode } from '../../../core/exceptions/error-codes.js';
import { isPrivilegedAccount } from '../../../core/auth/portal-policy.js';
import { OtpPurpose } from '../../notification/dto/otp.dto.js';
import { OtpService } from '../../notification/service/otp.service.js';
import { RedisService } from '../../notification/service/redis.service.js';
import { UserPrismaService } from '../../user/repository/user-prisma.service.js';
import { AuthClaimsService } from '../session/auth-claims.service.js';
import { SecurityAuditService } from '../session/security-audit.service.js';
import { TrustedDeviceService } from '../session/trusted-device.service.js';
import {
  ChangePasswordDto,
  ForgotPasswordDto,
  RequestStepUpOtpDto,
  ResetPasswordDto,
  ResendResetPasswordOtpDto,
  VerifyResetPasswordOtpDto,
} from '../dto/password.dto.js';
import { resolveOtpSecretSalt } from '../session/auth-secrets.config.js';
import { assertStrongPassword } from '../utils/password-policy.util.js';
import type { ClientRequestMeta } from './password-auth.service.js';
import { BruteForceProtectionService } from './brute-force-protection.service.js';
import { SessionLogoutService } from './session-logout.service.js';

const GENERIC_RESET_OTP_MESSAGE =
  'Jika alamat email Anda terdaftar dan aktif, kode OTP verifikasi 6 digit telah dikirimkan ke email Anda. Berlaku selama 5 menit.';

@Injectable()
export class PasswordManagementService {
  constructor(
    private readonly prisma: UserPrismaService,
    private readonly config: ConfigService,
    private readonly redis: RedisService,
    private readonly eventEmitter: EventEmitter2,
    private readonly otpService: OtpService,
    private readonly claimsService: AuthClaimsService,
    private readonly bruteForce: BruteForceProtectionService,
    private readonly trustedDeviceService: TrustedDeviceService,
    private readonly securityAuditService: SecurityAuditService,
    private readonly sessionLogoutService: SessionLogoutService,
  ) {}

  async changePassword(
    userId: string,
    dto: ChangePasswordDto,
    options: {
      mode: 'STEP_UP_OTP' | 'DIRECT_HARDENED';
      tokenIssuedAt?: number;
    },
    meta?: ClientRequestMeta,
  ) {
    const loaded = await this.claimsService.loadUserWithClaims(userId);
    if (!loaded) {
      throw new UnauthorizedAppException('Sesi tidak valid atau user tidak ditemukan', ErrorCode.UNAUTHORIZED);
    }
    const { user, claims } = loaded;
    await this.bruteForce.assertNotLocked(user.email);

    const oldPass = dto.currentPassword || dto.oldPassword;
    if (!oldPass) {
      throw new BadRequestAppException('Password saat ini wajib diisi', ErrorCode.BAD_REQUEST);
    }

    const isMatch = await bcryptjs.compare(oldPass, user.password);
    if (!isMatch) {
      await this.bruteForce.handleFailedAttempt(user.email, {
        userId: user.id,
        ipAddress: meta?.ipAddress,
        userAgent: meta?.userAgent,
        details: { reason: 'Invalid current password on password change' },
      }, { mode: 'current_password' });
    }

    if (dto.newPassword === oldPass) {
      throw new BadRequestAppException(
        'Kata sandi baru tidak boleh sama dengan kata sandi saat ini.',
        ErrorCode.BAD_REQUEST,
      );
    }

    assertStrongPassword(
      dto.newPassword,
      'Kata sandi baru harus 8-72 karakter, maksimal 72 byte, dan mengandung huruf besar, huruf kecil, serta angka atau simbol.',
    );

    const otpCode = dto.otp || dto.otpCode;
    const enforcePrivileged2fa =
      this.config.get<string>('ENFORCE_PRIVILEGED_2FA') === 'true';
    const isPrivileged = isPrivilegedAccount(
      claims.primaryRole,
      claims.global_permissions,
      claims.tenant_permissions,
    );
    let effectiveMode: 'STEP_UP_OTP' | 'DIRECT_PASSWORD' =
      options.mode === 'STEP_UP_OTP' || otpCode ? 'STEP_UP_OTP' : 'DIRECT_PASSWORD';

    if (options.mode === 'STEP_UP_OTP' && !otpCode) {
      throw new BadRequestAppException(
        'Kode OTP verifikasi wajib diisi untuk mengubah kata sandi.',
        ErrorCode.STEP_UP_OTP_REQUIRED,
      );
    }

    if (!otpCode && options.mode === 'DIRECT_HARDENED') {
      if (isPrivileged && enforcePrivileged2fa) {
        throw new BadRequestAppException(
          'Akun Admin dan Merchant wajib menggunakan verifikasi Step-Up OTP untuk mengubah kata sandi.',
          ErrorCode.STEP_UP_OTP_REQUIRED,
        );
      }

      const maxAgeSeconds = Number(
        this.config.get<string>('PASSWORD_DIRECT_MAX_SESSION_AGE_SEC') || 900,
      );
      const issuedAt = options.tokenIssuedAt;
      const sessionAgeSeconds =
        typeof issuedAt === 'number' ? Math.floor(Date.now() / 1000) - issuedAt : Infinity;
      const isFreshSession =
        Number.isFinite(maxAgeSeconds) &&
        maxAgeSeconds > 0 &&
        sessionAgeSeconds >= 0 &&
        sessionAgeSeconds <= maxAgeSeconds;
      const hasTrustedDevice = Boolean(
        !isFreshSession &&
          meta?.deviceId &&
          meta.trustedDeviceToken &&
          (await this.trustedDeviceService.verifyDevice(
            user.id,
            meta.deviceId,
            meta.trustedDeviceToken,
            meta.ipAddress,
          )),
      );

      if (!isFreshSession && !hasTrustedDevice) {
        throw new BadRequestAppException(
          'Demi keamanan, sesi Anda memerlukan verifikasi Step-Up OTP sebelum mengubah kata sandi.',
          ErrorCode.STEP_UP_OTP_REQUIRED,
        );
      }
    }

    if (otpCode) {
      await this.otpService.verifyOtp({
        identifier: user.email,
        otp: otpCode,
        purpose: OtpPurpose.CRITICAL_OPERATION,
      });
      effectiveMode = 'STEP_UP_OTP';
    }

    const hashedPassword = await bcryptjs.hash(dto.newPassword, 10);
    await this.prisma.user.update({
      where: { id: userId },
      data: { password: hashedPassword },
    });

    await this.bruteForce.handleSuccess(user.email);
    await this.sessionLogoutService.clearSessionsAfterPasswordChange(
      user.id,
      user.email,
      'PASSWORD_CHANGED',
    );

    await this.securityAuditService.recordEvent({
      userId: user.id,
      email: user.email,
      action: 'PASSWORD_CHANGED',
      status: 'SUCCESS',
      ipAddress: meta?.ipAddress,
      userAgent: meta?.userAgent,
      details: { mode: effectiveMode, otpVerified: Boolean(otpCode) },
    });

    if (effectiveMode === 'DIRECT_PASSWORD') {
      this.eventEmitter.emit('security.alert', {
        type: 'ACCOUNT_SECURITY_ALERT',
        userId: user.id,
        email: user.email,
        action: 'PASSWORD_CHANGED',
        reason:
          'Kata sandi akun Anda diubah tanpa verifikasi OTP. Jika bukan Anda, segera reset kata sandi.',
        ipAddress: meta?.ipAddress || 'Tidak diketahui',
        userAgent: meta?.userAgent || 'Tidak diketahui',
        timestamp: new Date().toISOString(),
      });
    }

    return {
      message: 'Kata sandi akun Anda berhasil diperbarui. Seluruh sesi aktif telah diakhiri demi keamanan.',
      data: {
        passwordUpdated: true,
        sessionsRevoked: true,
        trustedDevicesRevoked: true,
        mode: effectiveMode,
      },
    };
  }

  async sendChangePasswordOtp(userId: string, dto?: RequestStepUpOtpDto) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user || user.deletedAt || !user.isActive) {
      throw new UnauthorizedAppException('Sesi tidak valid atau user tidak ditemukan', ErrorCode.UNAUTHORIZED);
    }

    const otpResult = await this.otpService.sendOtp({
      identifier: user.email,
      purpose: OtpPurpose.CRITICAL_OPERATION,
      name: user.name,
      channel: dto?.channel,
    });

    return {
      success: true,
      message: 'Kode OTP otorisasi keamanan telah dikirim ke email Anda. Berlaku selama 5 menit.',
      data: {
        email: user.email,
        expiresIn: 300,
        devOtp: otpResult.devOtp,
      },
    };
  }

  async forgotPassword(dto: ForgotPasswordDto, clientIp?: string, userAgent?: string) {
    const normalizedEmail = normalizeEmail(dto.email);
    await this.assertResetOtpRateLimits(normalizedEmail);

    const user = await this.prisma.user.findUnique({
      where: { email: normalizedEmail },
    });

    if (!user || !user.isActive || user.deletedAt) {
      await this.recordUnknownResetOtpRequest(normalizedEmail);
      return {
        success: true,
        message: GENERIC_RESET_OTP_MESSAGE,
        data: {
          email: normalizedEmail,
          requiresOtp: true,
        },
      };
    }

    await this.otpService.sendOtp({
      identifier: normalizedEmail,
      purpose: OtpPurpose.PASSWORD_RESET,
      name: user.name,
      channel: dto.channel,
    });

    await this.securityAuditService.recordEvent({
      userId: user.id,
      email: normalizedEmail,
      action: 'PASSWORD_RESET_REQUESTED',
      status: 'SUCCESS',
      ipAddress: clientIp,
      userAgent,
    });

    return {
      success: true,
      message: GENERIC_RESET_OTP_MESSAGE,
      data: {
        email: normalizedEmail,
        requiresOtp: true,
      },
    };
  }

  async verifyResetPasswordOtp(dto: VerifyResetPasswordOtpDto) {
    const normalizedEmail = normalizeEmail(dto.email);
    const user = await this.prisma.user.findUnique({
      where: { email: normalizedEmail },
    });

    if (!user || !user.isActive || user.deletedAt) {
      throw new BadRequestAppException(
        'Kode OTP tidak valid atau telah kedaluwarsa. Silakan minta kode baru.',
        ErrorCode.OTP_EXPIRED_OR_NOT_FOUND,
      );
    }

    await this.otpService.verifyOtp({
      identifier: normalizedEmail,
      otp: dto.otp,
      purpose: OtpPurpose.PASSWORD_RESET,
    });

    const oldHash = await this.redis.get(`password_reset:user:${user.id}`);
    if (oldHash) {
      await this.redis.del(`password_reset:verified:${oldHash}`);
    }

    const rawToken = randomBytes(32).toString('hex');
    const salt = resolveOtpSecretSalt(this.config.get<string>('OTP_SECRET_SALT'));
    const tokenHash = createHash('sha256')
      .update(rawToken + salt)
      .digest('hex');
    const sessionPayload = JSON.stringify({
      userId: user.id,
      email: normalizedEmail,
      verifiedAt: Date.now(),
    });

    await this.redis.set(`password_reset:verified:${tokenHash}`, sessionPayload, 600);
    await this.redis.set(`password_reset:user:${user.id}`, tokenHash, 600);

    return {
      success: true,
      message: 'Kode OTP berhasil diverifikasi.',
      data: {
        resetToken: rawToken,
        email: maskEmail(normalizedEmail),
      },
    };
  }

  async resendResetPasswordOtp(dto: ResendResetPasswordOtpDto) {
    const normalizedEmail = normalizeEmail(dto.email);
    await this.assertResetOtpRateLimits(normalizedEmail);
    const user = await this.prisma.user.findUnique({
      where: { email: normalizedEmail },
    });

    if (!user || !user.isActive || user.deletedAt) {
      await this.recordUnknownResetOtpRequest(normalizedEmail);
      return {
        success: true,
        message: GENERIC_RESET_OTP_MESSAGE,
        data: { email: normalizedEmail },
      };
    }

    await this.otpService.resendOtp({
      identifier: normalizedEmail,
      purpose: OtpPurpose.PASSWORD_RESET,
      channel: dto.channel,
    });

    return {
      success: true,
      message: GENERIC_RESET_OTP_MESSAGE,
      data: { email: normalizedEmail },
    };
  }

  private async assertResetOtpRateLimits(email: string): Promise<void> {
    const lockoutKey = `otp:lockout:${email}`;
    if (await this.redis.get(lockoutKey)) {
      const lockoutTtl = await this.redis.ttl(lockoutKey);
      throw new ForbiddenAppException(
        'Terlalu banyak percobaan gagal. Akun dibatasi sementara demi keamanan, silakan coba lagi beberapa saat.',
        ErrorCode.OTP_LOCKED,
        { remainingSeconds: lockoutTtl > 0 ? lockoutTtl : 900 },
      );
    }

    const cooldownTtl = await this.redis.ttl(`otp:cooldown:${email}`);
    if (cooldownTtl > 0) {
      throw new BadRequestAppException(
        `Mohon tunggu ${cooldownTtl} detik sebelum meminta kode OTP baru.`,
        ErrorCode.OTP_COOLDOWN_ACTIVE,
        { remainingSeconds: cooldownTtl },
      );
    }

    const hourlyKey = `otp:hourly:${email}`;
    const hourlyCount = await this.redis.get(hourlyKey);
    if (hourlyCount && Number(hourlyCount) >= 5) {
      const hourlyTtl = await this.redis.ttl(hourlyKey);
      throw new BadRequestAppException(
        'Batas maksimal permintaan OTP per jam (5 kali) telah tercapai. Silakan coba lagi nanti.',
        ErrorCode.OTP_HOURLY_LIMIT_EXCEEDED,
        { remainingSeconds: hourlyTtl > 0 ? hourlyTtl : 3600 },
      );
    }
  }

  private async recordUnknownResetOtpRequest(email: string): Promise<void> {
    await this.redis.set(`otp:cooldown:${email}`, '1', 60);
    const hourlyKey = `otp:hourly:${email}`;
    const count = await this.redis.incr(hourlyKey);
    if (count === 1) {
      await this.redis.getClient().expire(hourlyKey, 3600);
    }
  }

  async verifyResetToken(token: string) {
    if (!token || typeof token !== 'string' || token.trim().length === 0) {
      throw new BadRequestAppException(
        'Token reset kata sandi tidak valid atau tidak disertakan.',
        ErrorCode.BAD_REQUEST,
      );
    }

    const salt = resolveOtpSecretSalt(this.config.get<string>('OTP_SECRET_SALT'));
    const tokenHash = createHash('sha256')
      .update(token.trim() + salt)
      .digest('hex');
    const rawData = await this.redis.get(`password_reset:verified:${tokenHash}`);
    if (!rawData) {
      throw new BadRequestAppException(
        'Sesi verifikasi reset kata sandi telah kedaluwarsa atau tidak valid. Silakan verifikasi OTP kembali.',
        ErrorCode.BAD_REQUEST,
      );
    }

    let payload: { userId: string; email: string };
    try {
      payload = JSON.parse(rawData) as { userId: string; email: string };
    } catch {
      throw new BadRequestAppException(
        'Format token reset tidak valid.',
        ErrorCode.BAD_REQUEST,
      );
    }

    return {
      valid: true,
      email: maskEmail(payload.email),
    };
  }

  async resetPassword(dto: ResetPasswordDto, clientIp?: string, userAgent?: string) {
    if (!dto.token || typeof dto.token !== 'string') {
      throw new BadRequestAppException(
        'Token reset kata sandi wajib disertakan.',
        ErrorCode.BAD_REQUEST,
      );
    }

    assertStrongPassword(dto.password);

    const salt = resolveOtpSecretSalt(this.config.get<string>('OTP_SECRET_SALT'));
    const tokenHash = createHash('sha256')
      .update(dto.token.trim() + salt)
      .digest('hex');
    const verifiedKey = `password_reset:verified:${tokenHash}`;
    const rawData = await this.redis.get(verifiedKey);
    if (!rawData) {
      throw new BadRequestAppException(
        'Sesi reset kata sandi telah kedaluwarsa atau sudah digunakan. Silakan verifikasi OTP kembali.',
        ErrorCode.BAD_REQUEST,
      );
    }

    let payload: { userId: string; email: string };
    try {
      payload = JSON.parse(rawData) as { userId: string; email: string };
    } catch {
      throw new BadRequestAppException(
        'Data sesi pemulihan tidak valid.',
        ErrorCode.BAD_REQUEST,
      );
    }

    if (dto.email && normalizeEmail(dto.email) !== payload.email) {
      throw new BadRequestAppException(
        'Email tidak sesuai dengan sesi pemulihan kata sandi.',
        ErrorCode.BAD_REQUEST,
      );
    }

    const user = await this.prisma.user.findUnique({
      where: { id: payload.userId },
    });
    if (!user || !user.isActive || user.deletedAt) {
      throw new BadRequestAppException(
        'Pengguna tidak ditemukan atau akun sedang tidak aktif.',
        ErrorCode.BAD_REQUEST,
      );
    }

    const deletedCount = await this.redis.getClient().del(verifiedKey);
    if (deletedCount === 0) {
      throw new BadRequestAppException(
        'Sesi reset kata sandi telah kedaluwarsa atau sudah digunakan. Silakan verifikasi OTP kembali.',
        ErrorCode.BAD_REQUEST,
      );
    }

    const hashedPassword = await bcryptjs.hash(dto.password, 10);
    await this.prisma.user.update({
      where: { id: user.id },
      data: { password: hashedPassword },
    });

    await this.redis.del(`password_reset:user:${user.id}`);
    await this.sessionLogoutService.clearSessionsAfterPasswordChange(
      user.id,
      user.email,
      'PASSWORD_RESET',
    );
    await this.securityAuditService.recordEvent({
      userId: user.id,
      email: user.email,
      action: 'PASSWORD_RESET_SUCCESS',
      status: 'SUCCESS',
      ipAddress: clientIp,
      userAgent,
    });

    return {
      message: 'Kata sandi berhasil diperbarui. Silakan masuk menggunakan kata sandi baru Anda.',
      data: { passwordUpdated: true, sessionsRevoked: true },
    };
  }
}
