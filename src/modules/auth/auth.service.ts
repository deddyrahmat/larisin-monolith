import { Injectable } from '@nestjs/common';
import { LoginDto } from './dto/login.dto.js';
import { RegisterDto } from './dto/register.dto.js';
import {
  RequestLoginOtpDto,
  ResendOtpDto,
  VerifyOtpDto,
} from './dto/otp.dto.js';
import {
  ChangePasswordDto,
  ForgotPasswordDto,
  RequestStepUpOtpDto,
  ResetPasswordDto,
  ResendResetPasswordOtpDto,
  VerifyResetPasswordOtpDto,
} from './dto/password.dto.js';
import { SessionClaims } from './session/auth-claims.service.js';
import type { ClientRequestMeta } from './service/password-auth.service.js';
import { PasswordAuthService } from './service/password-auth.service.js';
import { OtpAuthService } from './service/otp-auth.service.js';
import { RegisterService } from './service/register.service.js';
import { TokenService } from './service/token.service.js';
import type { RefreshTokenIdentity } from './service/token.service.js';
import { PasswordManagementService } from './service/password-management.service.js';
import { SsoAuthService } from './service/sso-auth.service.js';
import { SessionLogoutService } from './service/session-logout.service.js';
import type { TokenPair } from './contract/auth.contract.js';
import type { ClientAppId } from './session/client-app.js';

export type { ClientRequestMeta };

@Injectable()
export class AuthService {
  constructor(
    private readonly passwordAuthService: PasswordAuthService,
    private readonly otpAuthService: OtpAuthService,
    private readonly registerService: RegisterService,
    private readonly tokenService: TokenService,
    private readonly passwordManagementService: PasswordManagementService,
    private readonly ssoAuthService: SsoAuthService,
    private readonly sessionLogoutService: SessionLogoutService,
  ) {}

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
    return this.sessionLogoutService.logout(userId, app, scope, jtiOrJtis, clientType);
  }

  async register(
    registerDto: RegisterDto,
    meta?: ClientRequestMeta,
    app: ClientAppId = 'b2c-storefront',
  ) {
    return this.registerService.register(registerDto, meta, app);
  }

  async changePassword(
    userId: string,
    dto: ChangePasswordDto,
    options: {
      mode: 'STEP_UP_OTP' | 'DIRECT_HARDENED';
      tokenIssuedAt?: number;
    },
    meta?: ClientRequestMeta,
  ) {
    return this.passwordManagementService.changePassword(userId, dto, options, meta);
  }

  async sendChangePasswordOtp(userId: string, dto?: RequestStepUpOtpDto) {
    return this.passwordManagementService.sendChangePasswordOtp(userId, dto);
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

  async getCurrentUser(userId: string) {
    return this.sessionLogoutService.getCurrentUser(userId);
  }

  async getSecurityAudit(userId: string, limit = 20) {
    return this.sessionLogoutService.getSecurityAudit(userId, limit);
  }

  async getTrustedDevices(userId: string, currentDeviceId?: string) {
    return this.sessionLogoutService.getTrustedDevices(userId, currentDeviceId);
  }

  async revokeTrustedDevice(
    userId: string,
    deviceId: string,
    meta?: ClientRequestMeta,
  ) {
    return this.sessionLogoutService.revokeTrustedDevice(userId, deviceId, meta);
  }

  async revokeAllTrustedDevices(userId: string, meta?: ClientRequestMeta) {
    return this.sessionLogoutService.revokeAllTrustedDevices(userId, meta);
  }

  async ssoHandoff(
    userId: string,
    target: 'seller-center' = 'seller-center',
    next?: string,
    sourceSessionJti?: string,
  ) {
    return this.ssoAuthService.ssoHandoff(userId, target, next, sourceSessionJti);
  }

  async ssoVerify(ssoToken: string) {
    return this.ssoAuthService.ssoVerify(ssoToken);
  }

  async ssoExchange(token: string, meta?: ClientRequestMeta) {
    return this.ssoAuthService.ssoExchange(token, meta);
  }

  async forgotPassword(dto: ForgotPasswordDto, clientIp?: string, userAgent?: string) {
    return this.passwordManagementService.forgotPassword(dto, clientIp, userAgent);
  }

  async verifyResetPasswordOtp(dto: VerifyResetPasswordOtpDto) {
    return this.passwordManagementService.verifyResetPasswordOtp(dto);
  }

  async resendResetPasswordOtp(dto: ResendResetPasswordOtpDto) {
    return this.passwordManagementService.resendResetPasswordOtp(dto);
  }

  async verifyResetToken(token: string) {
    return this.passwordManagementService.verifyResetToken(token);
  }

  async resetPassword(dto: ResetPasswordDto, clientIp?: string, userAgent?: string) {
    return this.passwordManagementService.resetPassword(dto, clientIp, userAgent);
  }
}
