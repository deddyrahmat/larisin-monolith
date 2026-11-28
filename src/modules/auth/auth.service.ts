import { Injectable } from '@nestjs/common';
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
import { isPlatformAdminOrStaff } from '../../core/auth/portal-policy.js';
import { ClientAppId } from './session/client-app.js';
import { TrustedDeviceService } from './session/trusted-device.service.js';
import { SecurityAuditService } from './session/security-audit.service.js';
import { AuthSessionStore } from './session/auth-session.store.js';
import { TokenService } from './service/token.service.js';
import { PasswordAuthService, ClientRequestMeta } from './service/password-auth.service.js';
import { OtpAuthService } from './service/otp-auth.service.js';
import { RegisterService } from './service/register.service.js';
import { TokenPair } from './contract/auth.contract.js';

export type { ClientRequestMeta };

@Injectable()
export class AuthService {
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

  async resendLoginOtp(dto: ResendOtpDto) {
    return this.otpAuthService.resendLoginOtp(dto);
  }

  async issueTokens(claims: SessionClaims, app: ClientAppId): Promise<TokenPair> {
    return this.tokenService.issueTokens(claims, app);
  }

  async refreshAccessToken(refreshToken: string | undefined, app: ClientAppId): Promise<TokenPair> {
    return this.tokenService.refreshAccessToken(refreshToken, app);
  }

  async refreshSessionWithUser(refreshToken: string | undefined, app: ClientAppId) {
    return this.tokenService.refreshSessionWithUser(refreshToken, app);
  }

  async logout(userId: string, app: ClientAppId, scope?: 'current' | 'all', jti?: string) {
    if (scope === 'all') {
      await this.tokenService.revokeAllSessions(userId);
    } else if (jti) {
      await this.tokenService.revokeSession(userId, jti);
    } else {
      await this.tokenService.revokeAllSessions(userId);
    }

    const user = await this.prisma.user.findFirst({
      where: { id: userId, deletedAt: null },
      select: { email: true },
    });

    await this.securityAuditService.recordEvent({
      userId,
      email: user?.email || 'unknown',
      action: 'LOGOUT',
      status: 'SUCCESS',
      details: { scope: scope || 'current', app },
    });

    return {
      success: true,
      message: `Logout dari ${app} berhasil`,
    };
  }

  // ==========================================
  // User Registration (Modular Delegation)
  // ==========================================

  async register(registerDto: RegisterDto, meta?: ClientRequestMeta) {
    return this.registerService.register(registerDto, meta);
  }

  // ==========================================
  // Password Management & Step-Up 2FA
  // ==========================================

  async changePassword(
    userId: string,
    dto: ChangePasswordDto,
    requireStepUpOtp = false,
    meta?: ClientRequestMeta,
  ) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user || user.deletedAt || !user.isActive) {
      throw new UnauthorizedAppException('Sesi tidak valid atau user tidak ditemukan', ErrorCode.UNAUTHORIZED);
    }

    const oldPass = dto.currentPassword || dto.oldPassword;
    if (!oldPass) {
      throw new BadRequestAppException('Password saat ini wajib diisi', ErrorCode.BAD_REQUEST);
    }

    const isMatch = await bcryptjs.compare(oldPass, user.password);
    if (!isMatch) {
      throw new BadRequestAppException('Password saat ini tidak sesuai', ErrorCode.UNAUTHORIZED);
    }

    if (
      dto.newPassword.length < 8 ||
      !/[A-Z]/.test(dto.newPassword) ||
      !/[a-z]/.test(dto.newPassword) ||
      !/[\d\W]/.test(dto.newPassword)
    ) {
      throw new BadRequestAppException(
        'Kata sandi baru harus minimal 8 karakter dan mengandung kombinasi huruf besar, huruf kecil, serta angka atau simbol.',
        ErrorCode.BAD_REQUEST,
      );
    }

    const otpCode = dto.otp || dto.otpCode;
    if (requireStepUpOtp && !otpCode) {
      throw new BadRequestAppException(
        'Kode OTP verifikasi wajib diisi untuk mengubah kata sandi.',
        ErrorCode.STEP_UP_OTP_REQUIRED,
      );
    }

    if (otpCode) {
      const hasCriticalOtp = await this.redis.get(
        `otp:data:${user.email.toLowerCase()}:${OtpPurpose.CRITICAL_OPERATION}`,
      );
      const targetPurpose = hasCriticalOtp
        ? OtpPurpose.CRITICAL_OPERATION
        : OtpPurpose.PASSWORD_RESET;

      await this.otpService.verifyOtp({
        identifier: user.email,
        otp: otpCode,
        purpose: targetPurpose,
      });
    }

    const hashedPassword = await bcryptjs.hash(dto.newPassword, 10);
    await this.prisma.user.update({
      where: { id: userId },
      data: { password: hashedPassword },
    });

    // Enterprise Security 2026: Stateful session invalidation in Redis across all devices
    await this.tokenService.revokeAllSessions(user.id);
    await this.sessionStore.clearPreAuth(user.email);

    await this.securityAuditService.recordEvent({
      userId: user.id,
      email: user.email,
      action: 'PASSWORD_CHANGED',
      status: 'SUCCESS',
      ipAddress: meta?.ipAddress,
      userAgent: meta?.userAgent,
    });

    return {
      success: true,
      message: 'Kata sandi akun Anda berhasil diperbarui.',
    };
  }

  async sendChangePasswordOtp(userId: string, dto?: RequestStepUpOtpDto) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user || user.deletedAt || !user.isActive) {
      throw new UnauthorizedAppException('Sesi tidak valid atau user tidak ditemukan', ErrorCode.UNAUTHORIZED);
    }

    const purpose =
      dto?.purpose === OtpPurpose.PASSWORD_RESET
        ? OtpPurpose.PASSWORD_RESET
        : OtpPurpose.CRITICAL_OPERATION;

    const otpResult = await this.otpService.sendOtp({
      identifier: user.email,
      purpose,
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

  async verifyOtp(dto: VerifyOtpDto, meta?: ClientRequestMeta) {
    return this.registerService.verifyRegistrationOtp(dto, meta);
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

  async getSecurityAudit(userId: string) {
    const user = await this.prisma.user.findFirst({
      where: { id: userId, deletedAt: null },
    });
    const events = await this.securityAuditService.getRecentActivities(
      userId,
      user?.email,
      20,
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
      success: true,
      message: 'Perangkat berhasil dicabut dari daftar perangkat tepercaya.',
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
      success: true,
      message: 'Semua perangkat tepercaya berhasil dicabut.',
    };
  }

  // ==========================================
  // SSO (Single Sign-On) Hand-off & Exchange
  // ==========================================

  async ssoHandoff(userId: string, target: 'seller-center' = 'seller-center', next?: string) {
    const claims = await this.claimsService.build(userId);
    if (isPlatformAdminOrStaff(claims.primaryRole, claims.global_permissions)) {
      throw new ForbiddenAppException(
        'Akun Admin/Staf Platform tidak diperbolehkan mengakses Seller Center atau mengelola toko. Gunakan akun terpisah untuk berjualan.',
        ErrorCode.SELLER_CENTER_NOT_ELIGIBLE,
      );
    }
    const token = randomBytes(32).toString('base64url');
    await this.redis.set(`sso:${token}`, JSON.stringify({ userId, target }), 60);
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

  async ssoExchange(token: string) {
    const raw = await this.redis.get(`sso:${token}`);
    if (raw) await this.redis.del(`sso:${token}`);
    if (!raw) throw new UnauthorizedAppException('Token SSO tidak valid atau sudah dipakai', ErrorCode.INVALID_TOKEN);

    let userId: string;
    try {
      const parsed = JSON.parse(raw) as { userId: string };
      userId = parsed.userId;
    } catch {
      throw new UnauthorizedAppException('Format token tidak valid', ErrorCode.INVALID_TOKEN);
    }

    const claims = await this.claimsService.build(userId);
    const user = await this.prisma.user.findUnique({ where: { id: userId } });

    if (!user || !user.isActive) {
      throw new UnauthorizedAppException('Pengguna tidak valid atau tidak aktif', ErrorCode.UNAUTHORIZED);
    }

    if (isPlatformAdminOrStaff(claims.primaryRole, claims.global_permissions)) {
      throw new ForbiddenAppException(
        'Akun Admin/Staf Platform tidak diperbolehkan mengakses Seller Center atau mengelola toko.',
        ErrorCode.SELLER_CENTER_NOT_ELIGIBLE,
      );
    }

    const tokens = await this.issueTokens(claims, 'b2b-portal');
    return {
      user: {
        id: user.id,
        name: user.name,
        ...claims,
      },
      ...tokens,
    };
  }

  // ==========================================
  // Forgot Password & Reset Password Flow
  // ==========================================

  async forgotPassword(dto: ForgotPasswordDto, clientIp?: string, userAgent?: string) {
    const normalizedEmail = normalizeEmail(dto.email);

    // 1. Cek lockout brute-force jika identitas sedang diblokir
    const lockoutKey = `otp:lockout:${normalizedEmail}`;
    if (await this.redis.get(lockoutKey)) {
      const lockoutTtl = await this.redis.ttl(lockoutKey);
      throw new ForbiddenAppException(
        'Terlalu banyak percobaan gagal. Akun dibatasi sementara demi keamanan, silakan coba lagi beberapa saat.',
        ErrorCode.OTP_LOCKED,
        { remainingSeconds: lockoutTtl > 0 ? lockoutTtl : 900 },
      );
    }

    // 2. Cooldown 60 detik per email
    const cooldownTtl = await this.redis.ttl(`otp:cooldown:${normalizedEmail}`);
    if (cooldownTtl > 0) {
      throw new BadRequestAppException(
        `Mohon tunggu ${cooldownTtl} detik sebelum meminta kode OTP baru.`,
        ErrorCode.OTP_COOLDOWN_ACTIVE,
        { remainingSeconds: cooldownTtl },
      );
    }

    // 3. Batas maksimal 5 permintaan per jam
    const hourlyKey = `otp:hourly:${normalizedEmail}`;
    const hourlyCount = await this.redis.get(hourlyKey);
    if (hourlyCount && Number(hourlyCount) >= 5) {
      const hourlyTtl = await this.redis.ttl(hourlyKey);
      throw new BadRequestAppException(
        'Batas maksimal permintaan OTP per jam (5 kali) telah tercapai. Silakan coba lagi nanti.',
        ErrorCode.OTP_HOURLY_LIMIT_EXCEEDED,
        { remainingSeconds: hourlyTtl > 0 ? hourlyTtl : 3600 },
      );
    }

    // 4. Cari pengguna di database
    const user = await this.prisma.user.findUnique({
      where: { email: normalizedEmail },
    });

    const genericSuccessMessage =
      'Jika alamat email Anda terdaftar di platform kami, kode OTP verifikasi telah dikirimkan ke email Anda.';

    // Defensive Anti-User Enumeration (Standar OWASP 2026):
    if (!user || !user.isActive || user.deletedAt) {
      await this.redis.set(`otp:cooldown:${normalizedEmail}`, '1', 60);
      return {
        success: true,
        message: genericSuccessMessage,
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
      message: `Kode OTP verifikasi reset kata sandi telah dikirim ke email ${normalizedEmail}. Berlaku selama 5 menit.`,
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
        'Pengguna tidak ditemukan atau akun sedang tidak aktif.',
        ErrorCode.USER_NOT_FOUND,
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
    const salt =
      this.config.get<string>('OTP_SECRET_SALT') ||
      'larisin-security-otp-salt-2026';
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

    // 5. Format Masked Email untuk Privasi UI (Standar Shopee / Tokopedia 2026)
    const emailParts = normalizedEmail.split('@');
    let maskedEmail = normalizedEmail;
    if (emailParts.length === 2) {
      const [name, domain] = emailParts;
      maskedEmail =
        name.length <= 2
          ? `${name[0]}*@${domain}`
          : `${name.slice(0, 2)}***${name.slice(-1)}@${domain}`;
    }

    return {
      success: true,
      message: 'Kode OTP berhasil diverifikasi.',
      data: {
        resetToken: rawToken,
        email: maskedEmail,
      },
    };
  }

  async resendResetPasswordOtp(dto: ResendResetPasswordOtpDto) {
    const normalizedEmail = normalizeEmail(dto.email);

    const user = await this.prisma.user.findUnique({
      where: { email: normalizedEmail },
    });

    // Defensive anti-enumeration
    if (!user || !user.isActive || user.deletedAt) {
      return {
        success: true,
        message: 'Kode OTP baru telah dikirim ke email Anda jika terdaftar.',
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
      message: `Kode OTP baru telah dikirim ke email ${normalizedEmail}. Berlaku selama 5 menit.`,
      data: { email: normalizedEmail },
    };
  }

  async verifyResetToken(token: string) {
    if (!token || typeof token !== 'string' || token.trim().length === 0) {
      throw new BadRequestAppException(
        'Token reset kata sandi tidak valid atau tidak disertakan.',
        ErrorCode.BAD_REQUEST,
      );
    }

    const salt =
      this.config.get<string>('OTP_SECRET_SALT') ||
      'larisin-security-otp-salt-2026';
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

    // Email Masking untuk Privasi (Standar Shopee / Tokopedia 2026)
    const emailParts = payload.email.split('@');
    let maskedEmail = payload.email;
    if (emailParts.length === 2) {
      const [name, domain] = emailParts;
      maskedEmail =
        name.length <= 2
          ? `${name[0]}*@${domain}`
          : `${name.slice(0, 2)}***${name.slice(-1)}@${domain}`;
    }

    return {
      valid: true,
      email: maskedEmail,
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
      !/[A-Z]/.test(dto.password) ||
      !/[a-z]/.test(dto.password) ||
      !/[\d\W]/.test(dto.password)
    ) {
      throw new BadRequestAppException(
        'Kata sandi baru harus minimal 8 karakter dan mengandung kombinasi huruf besar, huruf kecil, serta angka atau simbol.',
        ErrorCode.BAD_REQUEST,
      );
    }

    const salt =
      this.config.get<string>('OTP_SECRET_SALT') ||
      'larisin-security-otp-salt-2026';
    const tokenHash = createHash('sha256')
      .update(dto.token.trim() + salt)
      .digest('hex');

    const rawData = await this.redis.get(`password_reset:verified:${tokenHash}`);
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

    // Atomic update password di database PostgreSQL
    const hashedPassword = await bcryptjs.hash(dto.password, 10);
    await this.prisma.user.update({
      where: { id: user.id },
      data: { password: hashedPassword },
    });

    // One-Time Use & Atomic Session Cleanup di Redis
    await this.redis.del(`password_reset:verified:${tokenHash}`);
    await this.redis.del(`password_reset:user:${user.id}`);
    await this.sessionStore.clearPreAuth(payload.email);
    await this.tokenService.revokeAllSessions(user.id);

    await this.securityAuditService.recordEvent({
      userId: user.id,
      email: user.email,
      action: 'PASSWORD_RESET_SUCCESS',
      status: 'SUCCESS',
      ipAddress: clientIp,
      userAgent,
    });

    return {
      success: true,
      message: 'Kata sandi berhasil diperbarui. Silakan masuk menggunakan kata sandi baru Anda.',
    };
  }
}
