import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import * as bcryptjs from 'bcryptjs';
import { UserPrismaService } from '../../user/repository/user-prisma.service.js';
import { RegisterDto } from '../dto/register.dto.js';
import { ResendOtpDto, VerifyOtpDto } from '../dto/otp.dto.js';
import { normalizeEmail } from '../../../common/utils/email.normalizer.js';
import { maskEmail } from '../../../common/utils/email.masker.js';
import {
  BadRequestAppException,
  TooManyRequestsAppException,
} from '../../../core/exceptions/app.exception.js';
import { ErrorCode } from '../../../core/exceptions/error-codes.js';
import { OtpPurpose } from '../../notification/dto/otp.dto.js';
import { OtpService } from '../../notification/service/otp.service.js';
import {
  AuthSessionStore,
  PendingRegistrationSession,
} from '../session/auth-session.store.js';
import { SecurityAuditService } from '../session/security-audit.service.js';
import { TrustedDeviceService } from '../session/trusted-device.service.js';
import { ClientRequestMeta } from './password-auth.service.js';
import { AuthClaimsService } from '../session/auth-claims.service.js';
import { TokenService } from './token.service.js';
import { ClientAppId } from '../session/client-app.js';

export interface RegisteredUserSummary {
  id: string;
  email: string;
  name: string;
  role: 'CUSTOMER';
  primaryRole: 'CUSTOMER';
}

export interface SeamlessRegisterResult {
  requiresOtp: false;
  autoLoggedIn: true;
  user: RegisteredUserSummary & {
    avatarUrl: string | null;
    global_permissions: string[];
    tenant_permissions: Record<string, string[]>;
  };
  accessToken: string;
  refreshToken: string;
  trustedDevice?: {
    deviceId: string;
    rawToken: string;
    deviceName: string;
  };
  message: string;
}

export interface OtpPendingRegisterResult {
  requiresOtp: true;
  email: string;
  maskedEmail: string;
  message: string;
}

export type RegisterResult = SeamlessRegisterResult | OtpPendingRegisterResult;

export interface VerifyRegistrationOtpResult {
  requiresOtp: false;
  autoLoggedIn: true;
  user: RegisteredUserSummary & {
    avatarUrl: string | null;
    global_permissions: string[];
    tenant_permissions: Record<string, string[]>;
  };
  accessToken: string;
  refreshToken: string;
  message: string;
  trustedDevice?: {
    deviceId: string;
    rawToken: string;
    deviceName: string;
  };
}

export interface UserRegisteredEventPayload {
  userId: string;
  email: string;
  name: string;
  firstName: string;
  role: 'CUSTOMER';
  timestamp: string;
}

@Injectable()
export class RegisterService {
  private readonly logger = new Logger(RegisterService.name);

  constructor(
    private readonly prisma: UserPrismaService,
    private readonly otpService: OtpService,
    private readonly sessionStore: AuthSessionStore,
    private readonly securityAuditService: SecurityAuditService,
    private readonly trustedDeviceService: TrustedDeviceService,
    private readonly eventEmitter: EventEmitter2,
    private readonly config: ConfigService,
    private readonly claimsService: AuthClaimsService,
    private readonly tokenService: TokenService,
  ) {}

  private isPrismaUniqueConstraintError(err: unknown): boolean {
    if (typeof err === 'object' && err !== null && 'code' in err) {
      return (err as { code: string }).code === 'P2002';
    }
    return false;
  }

  private emitUserRegisteredEvents(user: RegisteredUserSummary): void {
    const firstName = user.name.trim().split(/\s+/)[0] || user.name;
    const payload: UserRegisteredEventPayload = {
      userId: user.id,
      email: user.email,
      name: user.name,
      firstName,
      role: user.primaryRole,
      timestamp: new Date().toISOString(),
    };

    try {
      this.eventEmitter.emit('user.registered', payload);
      this.eventEmitter.emit('user.created', payload);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(`Failed to emit user registration events: ${message}`);
    }
  }

  async register(
    registerDto: RegisterDto,
    meta?: ClientRequestMeta,
    app: ClientAppId = 'b2c-storefront',
  ): Promise<RegisterResult> {
    if (Buffer.byteLength(registerDto.password, 'utf8') > 72) {
      throw new BadRequestAppException(
        'Password maksimal 72 byte.',
        ErrorCode.BAD_REQUEST,
      );
    }

    // 1. IP Anti-DoS Rate Limiting
    const configuredLimit = this.config.get<string | number>(
      'REGISTER_RATE_LIMIT_PER_MINUTE',
      AuthSessionStore.DEFAULT_MAX_REGISTER_PER_MINUTE,
    );
    const maxRequests = Number(configuredLimit) || AuthSessionStore.DEFAULT_MAX_REGISTER_PER_MINUTE;
    const rateLimitCheck = await this.sessionStore.checkRegisterRateLimit(
      meta?.ipAddress,
      maxRequests,
    );

    if (!rateLimitCheck.allowed) {
      throw new TooManyRequestsAppException(
        'Terlalu banyak permintaan pendaftaran. Silakan coba beberapa saat lagi.',
        ErrorCode.RATE_LIMIT_EXCEEDED,
        { remainingSeconds: rateLimitCheck.remainingSeconds },
      );
    }

    // 2. Identity Normalization
    const normalizedEmail = normalizeEmail(registerDto.email);
    const trimmedName = registerDto.name.trim();

    // 3. Defensive Duplicate & Soft-Delete Check
    const existingUser = await this.prisma.user.findUnique({
      where: { email: normalizedEmail },
    });

    if (existingUser) {
      await this.securityAuditService.recordEvent({
        userId: existingUser.id,
        email: normalizedEmail,
        action: 'REGISTER_INITIATED',
        status: 'FAILED',
        ipAddress: meta?.ipAddress,
        userAgent: meta?.userAgent,
        details: { reason: 'Email already registered' },
      });
      throw new BadRequestAppException(
        'Email sudah terdaftar. Silakan login atau gunakan fitur pemulihan akun.',
        ErrorCode.USER_ALREADY_EXISTS,
        { email: normalizedEmail },
      );
    }

    const enableRegOtp =
      this.config.get<string>('ENABLE_REGISTRATION_OTP') === 'true' ||
      process.env.ENABLE_REGISTRATION_OTP === 'true';

    // 4. Registration Flow Branching
    if (enableRegOtp) {
      // Send OTP first to enforce cooldown & avoid unnecessary password hashing on error
      await this.otpService.sendOtp({
        identifier: normalizedEmail,
        purpose: OtpPurpose.REGISTRATION,
        name: trimmedName,
      });

      const passwordHash = await bcryptjs.hash(registerDto.password, 10);
      await this.sessionStore.setPendingRegistration(normalizedEmail, {
        name: trimmedName,
        email: normalizedEmail,
        passwordHash,
      });

      await this.securityAuditService.recordEvent({
        email: normalizedEmail,
        action: 'REGISTER_INITIATED',
        status: 'SUCCESS',
        ipAddress: meta?.ipAddress,
        userAgent: meta?.userAgent,
      });

      return {
        requiresOtp: true,
        email: normalizedEmail,
        maskedEmail: maskEmail(normalizedEmail),
        message:
          'Kode OTP verifikasi telah dikirim ke email Anda. Berlaku selama 5 menit.',
      };
    }

    // Seamless 1-Click Registration (Default 2026 Enterprise standard)
    const passwordHash = await bcryptjs.hash(registerDto.password, 10);
    const createdUser = await this.createUserInTransaction({
      name: trimmedName,
      email: normalizedEmail,
      passwordHash,
    });

    await this.securityAuditService.recordEvent({
      userId: createdUser.id,
      email: normalizedEmail,
      action: 'REGISTER_VERIFIED',
      status: 'SUCCESS',
      ipAddress: meta?.ipAddress,
      userAgent: meta?.userAgent,
    });

    this.emitUserRegisteredEvents(createdUser);
    const claims = await this.claimsService.build(createdUser.id);
    const [tokens, trustedDevice] = await Promise.all([
      this.tokenService.issueTokens(claims, app, {
        clientType: meta?.clientType,
        ipAddress: meta?.ipAddress,
        userAgent: meta?.userAgent,
      }),
      registerDto.trustDevice
        ? this.trustedDeviceService.registerDevice(createdUser.id, {
            deviceId: meta?.deviceId,
            deviceName: registerDto.deviceName,
            ipAddress: meta?.ipAddress,
            userAgent: meta?.userAgent,
          })
        : Promise.resolve(undefined),
    ]);

    return {
      requiresOtp: false,
      autoLoggedIn: true,
      user: {
        ...createdUser,
        avatarUrl: null,
        global_permissions: claims.global_permissions,
        tenant_permissions: claims.tenant_permissions,
      },
      ...tokens,
      trustedDevice,
      message: 'Pendaftaran berhasil. Selamat datang di Larisin.',
    };
  }

  async verifyRegistrationOtp(
    dto: VerifyOtpDto,
    meta?: ClientRequestMeta,
    app: ClientAppId = 'b2c-storefront',
  ): Promise<VerifyRegistrationOtpResult> {
    const rawEmail = dto.email || dto.identifier;
    if (!rawEmail) {
      throw new BadRequestAppException('Email wajib disertakan', ErrorCode.BAD_REQUEST);
    }
    const email = normalizeEmail(rawEmail);

    const pending = await this.sessionStore.getPendingRegistration(email);
    if (!pending) {
      throw new BadRequestAppException(
        'Sesi registrasi tidak ditemukan atau telah kedaluwarsa.',
        ErrorCode.OTP_EXPIRED_OR_NOT_FOUND,
      );
    }

    await this.otpService.verifyOtp({
      identifier: email,
      otp: dto.otp,
      purpose: OtpPurpose.REGISTRATION,
    });

    const createdUser = await this.createUserInTransaction(pending);
    try {
      await this.sessionStore.clearPendingRegistration(email);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `Failed to clear completed registration session for ${email}: ${message}`,
      );
    }

    let trustedDevice:
      | { deviceId: string; rawToken: string; deviceName: string }
      | undefined;
    if (dto.trustDevice && createdUser.id) {
      trustedDevice = await this.trustedDeviceService.registerDevice(createdUser.id, {
        deviceId: meta?.deviceId,
        deviceName: dto.deviceName,
        ipAddress: meta?.ipAddress,
        userAgent: meta?.userAgent,
      });
    }

    await this.securityAuditService.recordEvent({
      userId: createdUser.id,
      email,
      action: 'REGISTER_VERIFIED',
      status: 'SUCCESS',
      ipAddress: meta?.ipAddress,
      userAgent: meta?.userAgent,
    });

    this.emitUserRegisteredEvents(createdUser);
    const claims = await this.claimsService.build(createdUser.id);
    const tokens = await this.tokenService.issueTokens(claims, app, {
      clientType: meta?.clientType,
      ipAddress: meta?.ipAddress,
      userAgent: meta?.userAgent,
    });

    return {
      requiresOtp: false,
      autoLoggedIn: true,
      user: {
        ...createdUser,
        avatarUrl: null,
        global_permissions: claims.global_permissions,
        tenant_permissions: claims.tenant_permissions,
      },
      ...tokens,
      message: 'Pendaftaran berhasil. Selamat datang di Larisin.',
      trustedDevice,
    };
  }

  async resendRegistrationOtp(
    dto: ResendOtpDto,
  ): Promise<{ email: string; maskedEmail: string; message: string }> {
    const rawEmail = dto.email || dto.identifier;
    if (!rawEmail) {
      throw new BadRequestAppException('Email wajib disertakan', ErrorCode.BAD_REQUEST);
    }
    const email = normalizeEmail(rawEmail);

    const pending = await this.sessionStore.getPendingRegistration(email);
    if (!pending) {
      throw new BadRequestAppException(
        'Tidak ada proses registrasi aktif untuk email ini.',
        ErrorCode.BAD_REQUEST,
      );
    }

    await this.otpService.resendOtp({
      identifier: email,
      purpose: OtpPurpose.REGISTRATION,
      channel: dto.channel,
    });

    // Refresh pending registration state TTL to sync with newly issued OTP
    await this.sessionStore.refreshPendingRegistrationTtl(email);

    return {
      email,
      maskedEmail: maskEmail(email),
      message: 'Kode OTP baru telah dikirim ke email Anda. Berlaku selama 5 menit.',
    };
  }

  async createUserInTransaction(
    data: PendingRegistrationSession,
  ): Promise<RegisteredUserSummary> {
    try {
      const created = await this.prisma.$transaction(async (tx) => {
        const user = await tx.user.create({
          data: {
            email: data.email,
            name: data.name,
            password: data.passwordHash,
            role: 'CUSTOMER',
            profile: {
              create: {},
            },
          },
        });

        const customerRole = await tx.role.findFirst({
          where: {
            name: 'Customer',
            type: 'GLOBAL',
            tenantId: null,
          },
        });

        if (customerRole) {
          await tx.userRole.create({
            data: {
              userId: user.id,
              roleId: customerRole.id,
              tenantId: null,
            },
          });
        }

        return user;
      });

      return {
        id: created.id,
        email: created.email,
        name: created.name,
        role: 'CUSTOMER',
        primaryRole: 'CUSTOMER',
      };
    } catch (err: unknown) {
      if (this.isPrismaUniqueConstraintError(err)) {
        throw new BadRequestAppException(
          'Email sudah terdaftar. Silakan login atau gunakan fitur pemulihan akun.',
          ErrorCode.USER_ALREADY_EXISTS,
          { email: data.email },
        );
      }
      throw err;
    }
  }
}
