import { Injectable, Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import * as bcryptjs from 'bcryptjs';
import { randomBytes, createHash } from 'crypto';
import { UserPrismaService } from '../user/repository/user-prisma.service.js';
import { LoginDto } from './dto/login.dto.js';
import { RegisterDto } from './dto/register.dto.js';
import { RequestLoginOtpDto, ResendOtpDto, VerifyOtpDto } from './dto/otp.dto.js';
import {
  ChangePasswordDto,
  ForgotPasswordDto,
  RequestStepUpOtpDto,
  ResetPasswordDto,
  VerifyResetPasswordOtpDto,
  ResendResetPasswordOtpDto,
} from './dto/password.dto.js';
import { normalizeEmail } from '../../common/utils/email.normalizer.js';
import { maskEmail } from '../../common/utils/email.masker.js';
import {
  BadRequestAppException,
  ForbiddenAppException,
  UnauthorizedAppException,
} from '../../core/exceptions/app.exception.js';
import { ErrorCode } from '../../core/exceptions/error-codes.js';
import { OtpPurpose } from '../notification/dto/otp.dto.js';
import { OtpService } from '../notification/service/otp.service.js';
import { RedisService } from '../notification/service/redis.service.js';
import { AuthClaimsService, SessionClaims } from './session/auth-claims.service.js';
import {
  isPlatformAdminOrStaff,
  isVendorAccount,
  isPrivilegedAccount,
} from '../../core/auth/portal-policy.js';
import { ClientAppId } from './session/client-app.js';
import { TrustedDeviceService } from './session/trusted-device.service.js';
import { SecurityAuditService } from './session/security-audit.service.js';
import { AuthSessionStore } from './session/auth-session.store.js';
import { TokenService } from './service/token.service.js';
import { BruteForceProtectionService } from './service/brute-force-protection.service.js';
import type { RefreshTokenIdentity } from './service/token.service.js';
import { PasswordAuthService, ClientRequestMeta } from './service/password-auth.service.js';
import { OtpAuthService } from './service/otp-auth.service.js';
import { RegisterService } from './service/register.service.js';
import { TokenPair } from './contract/auth.contract.js';
import { resolveOtpSecretSalt } from './session/auth-secrets.config.js';

export type { ClientRequestMeta };

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  private static readonly GENERIC_RESET_OTP_MESSAGE =
    'Jika alamat email Anda terdaftar dan aktif, kode OTP verifikasi 6 digit telah dikirimkan ke email Anda. Berlaku selama 5 menit.';

  constructor(
    private readonly prisma: UserPrismaService,
    private readonly jwtService: JwtService,
    private readonly otpService: OtpService,
    private readonly redis: RedisService,
    private readonly claimsService: AuthClaimsService,
    private readonly config: ConfigService,
    private readonly eventEmitter: EventEmitter2,
    private readonly trustedDeviceService: TrustedDeviceService,
    private readonly securityAuditService: SecurityAuditService,
    private readonly sessionStore: AuthSessionStore,
    private readonly tokenService: TokenService,
    private readonly bruteForce: BruteForceProtectionService,
    private readonly passwordAuthService: PasswordAuthService,
    private readonly otpAuthService: OtpAuthService,
    private readonly registerService: RegisterService,
  ) {}

  // ==========================================
  // Modular Login & Authentication Delegation
  // ==========================================

  async login(loginDto: LoginDto, app: ClientAppId, meta?: ClientRequestMeta) {
    return this.passwordAuthService.authenticate(loginDto, app, meta);
  }

  async requestLoginOtp(dto: RequestLoginOtpDto, meta?: ClientRequestMeta) {
    return this.otpAuthService.requestLoginOtp(dto, meta);
  }

  async verifyLoginOtp(dto: VerifyOtpDto, app: ClientAppId, meta?: ClientRequestMeta) {
    return this.otpAuthService.verifyLoginOtp(dto, app, meta);
  }

  async resendLoginOtp(dto: ResendOtpDto, meta?: ClientRequestMeta) {
    return this.otpAuthService.resendLoginOtp(dto, meta);
  }

  async issueTokens(
    claims: SessionClaims,
    app: ClientAppId,
    options?: {
      sessionGroupId?: string;
      clientType?: 'web' | 'mobile';
      ipAddress?: string;
      userAgent?: string;
    },
  ): Promise<TokenPair> {
    return this.tokenService.issueTokens(claims, app, options);
  }

  async refreshAccessToken(refreshToken: string | undefined, app: ClientAppId): Promise<TokenPair> {
    return this.tokenService.refreshAccessToken(refreshToken, app);
  }

  async refreshSessionWithUser(refreshToken: string | undefined, app: ClientAppId) {
    return this.tokenService.refreshSessionWithUser(refreshToken, app);
  }

  async verifyRefreshTokenIdentity(
    refreshToken: string | undefined,
    app: ClientAppId,
  ): Promise<RefreshTokenIdentity | null> {
    return this.tokenService.verifyRefreshTokenIdentity(refreshToken, app);
  }

  async hasActiveSession(userId: string, jti: string): Promise<boolean> {
    return this.tokenService.hasActiveSession(userId, jti);
  }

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

  // ==========================================
  // User Registration (Modular Delegation)
  // ==========================================

  async register(
    registerDto: RegisterDto,
    meta?: ClientRequestMeta,
    app: ClientAppId = 'b2c-storefront',
  ) {
    return this.registerService.register(registerDto, meta, app);
  }

  // ==========================================
  // Password Management & Step-Up 2FA
  // ==========================================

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

    if (
      dto.newPassword.length < 8 ||
      dto.newPassword.length > 72 ||
      Buffer.byteLength(dto.newPassword, 'utf8') > 72 ||
      !/[A-Z]/.test(dto.newPassword) ||
      !/[a-z]/.test(dto.newPassword) ||
      !/[\d\W]/.test(dto.newPassword)
    ) {
      throw new BadRequestAppException(
        'Kata sandi baru harus 8-72 karakter, maksimal 72 byte, dan mengandung huruf besar, huruf kecil, serta angka atau simbol.',
        ErrorCode.BAD_REQUEST,
      );
    }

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
    await this.tokenService.revokeAllSessions(user.id);
    await this.trustedDeviceService.revokeAllDevices(user.id);
    await this.sessionStore.clearPreAuth(user.email);
    this.emitSessionsRevoked(user.id, 'PASSWORD_CHANGED', [
      'b2c-storefront',
      'b2b-portal',
    ]);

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

  async verifyOtp(
    dto: VerifyOtpDto,
    meta?: ClientRequestMeta,
    app: ClientAppId = 'b2c-storefront',
  ) {
    return this.registerService.verifyRegistrationOtp(dto, meta, app);
  }

  async resendOtp(dto: ResendOtpDto) {
    return this.registerService.resendRegistrationOtp(dto);
  }

  // ==========================================
  // Current User Session & Trusted Devices
  // ==========================================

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
    return {
      events,
    };
  }

  async getTrustedDevices(userId: string, currentDeviceId?: string) {
    const devices = await this.trustedDeviceService.listUserDevices(
      userId,
      currentDeviceId,
    );
    return {
      devices,
    };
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

  // ==========================================
  // SSO (Single Sign-On) Hand-off & Exchange
  // ==========================================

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

      const tokens = await this.issueTokens(claims, 'b2b-portal', {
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

  // ==========================================
  // Forgot Password & Reset Password Flow
  // ==========================================

  async forgotPassword(dto: ForgotPasswordDto, clientIp?: string, userAgent?: string) {
    const normalizedEmail = normalizeEmail(dto.email);
    await this.assertResetOtpRequestAllowed(normalizedEmail);

    // 4. Cari pengguna di database
    const user = await this.prisma.user.findUnique({
      where: { email: normalizedEmail },
    });

    // Defensive Anti-User Enumeration (Standar OWASP 2026):
    if (!user || !user.isActive || user.deletedAt) {
      await this.recordUnknownResetOtpRequest(normalizedEmail);
      return {
        success: true,
        message: AuthService.GENERIC_RESET_OTP_MESSAGE,
        data: {
          email: normalizedEmail,
          requiresOtp: true,
        },
      };
    }

    // 5. Kirimkan OTP 6-Digit via OtpService (OtpPurpose.PASSWORD_RESET)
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
      message: AuthService.GENERIC_RESET_OTP_MESSAGE,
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

    // 1. Verifikasi kode OTP melalui OtpService
    await this.otpService.verifyOtp({
      identifier: normalizedEmail,
      otp: dto.otp,
      purpose: OtpPurpose.PASSWORD_RESET,
    });

    // 2. Invalidate token reset lama jika ada (One-Active-Session Policy)
    const oldHash = await this.redis.get(`password_reset:user:${user.id}`);
    if (oldHash) {
      await this.redis.del(`password_reset:verified:${oldHash}`);
    }

    // 3. Generate High-Entropy Cryptographic Token (32-byte CSPRNG)
    const rawToken = randomBytes(32).toString('hex');
    const salt = resolveOtpSecretSalt(this.config.get<string>('OTP_SECRET_SALT'));
    const tokenHash = createHash('sha256')
      .update(rawToken + salt)
      .digest('hex');

    // 4. Simpan sesi reset kata sandi (TTL 10 menit = 600 detik)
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
    await this.assertResetOtpRequestAllowed(normalizedEmail);

    const user = await this.prisma.user.findUnique({
      where: { email: normalizedEmail },
    });

    // Defensive anti-enumeration
    if (!user || !user.isActive || user.deletedAt) {
      await this.recordUnknownResetOtpRequest(normalizedEmail);
      return {
        success: true,
        message: AuthService.GENERIC_RESET_OTP_MESSAGE,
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
      message: AuthService.GENERIC_RESET_OTP_MESSAGE,
      data: { email: normalizedEmail },
    };
  }

  private async assertResetOtpRequestAllowed(email: string): Promise<void> {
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

    // Validasi kompleksitas kata sandi (Standar Keamanan OWASP 2026)
    if (
      dto.password.length < 8 ||
      dto.password.length > 72 ||
      Buffer.byteLength(dto.password, 'utf8') > 72 ||
      !/[A-Z]/.test(dto.password) ||
      !/[a-z]/.test(dto.password) ||
      !/[\d\W]/.test(dto.password)
    ) {
      throw new BadRequestAppException(
        'Kata sandi baru harus 8-72 karakter, maksimal 72 byte, dan mengandung huruf besar, huruf kecil, serta angka atau simbol.',
        ErrorCode.BAD_REQUEST,
      );
    }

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

    // Atomic update password di database PostgreSQL
    const hashedPassword = await bcryptjs.hash(dto.password, 10);
    await this.prisma.user.update({
      where: { id: user.id },
      data: { password: hashedPassword },
    });

    // One-Time Use & Atomic Session Cleanup di Redis
    await this.redis.del(`password_reset:user:${user.id}`);
    await this.sessionStore.clearPreAuth(payload.email);
    await this.tokenService.revokeAllSessions(user.id);
    await this.trustedDeviceService.revokeAllDevices(user.id);
    this.emitSessionsRevoked(user.id, 'PASSWORD_RESET', [
      'b2c-storefront',
      'b2b-portal',
    ]);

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

  private emitSessionsRevoked(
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
