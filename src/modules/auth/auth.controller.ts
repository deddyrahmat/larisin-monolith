import {
  Controller,
  Post,
  Get,
  Delete,
  Param,
  Query,
  Body,
  HttpCode,
  HttpStatus,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { AuthService } from './auth.service.js';
import type { ClientRequestMeta } from './service/password-auth.service.js';
import { resolveTrustedClientIp } from '../../core/http/client-ip.util.js';
import { LoginDto } from './dto/login.dto.js';
import { RegisterDto } from './dto/register.dto.js';
import { RequestLoginOtpDto, ResendOtpDto, VerifyOtpDto } from './dto/otp.dto.js';
import {
  ChangePasswordDto,
  ForgotPasswordDto,
  RequestStepUpOtpDto,
  ResetPasswordDto,
  VerifyResetPasswordOtpDto,
  VerifyResetTokenDto,
  ResendResetPasswordOtpDto,
} from './dto/password.dto.js';
import { JwtAuthGuard } from './jwt-auth.guard.js';
import { OptionalJwtAuthGuard } from './optional-jwt-auth.guard.js';
import { AuthCookieService } from './session/auth-cookie.service.js';
import { LogoutDto } from './dto/logout.dto.js';
import { SsoHandoffDto, SsoVerifyDto } from './dto/sso.dto.js';
import { resolveClientApp } from './session/client-app.js';
import type { ClientAppId } from './session/client-app.js';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import type { AuthUser } from '../../common/decorators/current-user.decorator.js';
import {
  BadRequestAppException,
  ForbiddenAppException,
  UnauthorizedAppException,
} from '../../core/exceptions/app.exception.js';
import { ErrorCode } from '../../core/exceptions/error-codes.js';
import type { RefreshTokenIdentity } from './service/token.service.js';
import type { FastifyReply, FastifyRequest } from 'fastify';

interface CookieCapableRequest {
  cookies?: Record<string, string | undefined>;
}

function extractClientMeta(
  request: FastifyRequest,
  cookieService: AuthCookieService,
  body?: unknown,
): ClientRequestMeta {
  const resolvedIp = resolveTrustedClientIp(request);
  const ipAddress = resolvedIp === 'unknown' ? undefined : resolvedIp;
  const userAgent = request.headers['user-agent'] as string | undefined;

  const cookieDevice = cookieService.readTrustedDevice(request);
  const bodyRecord =
    typeof body === 'object' && body !== null
      ? (body as Record<string, unknown>)
      : undefined;

  const deviceId =
    (request.headers['x-device-id'] as string) ||
    (typeof bodyRecord?.deviceId === 'string' ? bodyRecord.deviceId : undefined) ||
    cookieDevice?.deviceId;

  const trustedDeviceToken =
    (request.headers['x-device-token'] as string) ||
    (typeof bodyRecord?.trustedDeviceToken === 'string' ? bodyRecord.trustedDeviceToken : undefined) ||
    cookieDevice?.rawToken;

  return {
    clientType: isMobileClient(request, body) ? 'mobile' : 'web',
    ipAddress,
    userAgent,
    deviceId,
    trustedDeviceToken,
  };
}

function isMobileClient(request: FastifyRequest, body?: unknown): boolean {
  const bodyRecord =
    typeof body === 'object' && body !== null
      ? (body as Record<string, unknown>)
      : undefined;

  return (
    request.headers['x-client-type'] === 'mobile' ||
    bodyRecord?.clientType === 'mobile' ||
    Boolean(bodyRecord?.refreshToken)
  );
}

function sanitizeWebAuthPayload<
  T extends {
    accessToken?: unknown;
    refreshToken?: unknown;
    trustedDevice?: {
      deviceId: string;
      deviceName: string;
      rawToken: string;
    };
  },
>(result: T) {
  const { accessToken: _accessToken, refreshToken: _refreshToken, trustedDevice, ...payload } =
    result;

  return {
    ...payload,
    trustedDevice: trustedDevice
      ? {
          deviceId: trustedDevice.deviceId,
          deviceName: trustedDevice.deviceName,
        }
      : undefined,
  };
}

@Controller('auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly authCookieService: AuthCookieService,
  ) {}

  @Post('register')
  @HttpCode(HttpStatus.CREATED)
  async register(
    @Req() request: FastifyRequest,
    @Body() registerDto: RegisterDto,
    @Res({ passthrough: true }) response: FastifyReply,
  ) {
    const meta = extractClientMeta(request, this.authCookieService, registerDto);
    const app = resolveClientApp(request);
    if (app !== 'b2c-storefront') {
      throw new ForbiddenAppException(
        'Pendaftaran mandiri hanya tersedia melalui Marketplace Larisin.',
        ErrorCode.FORBIDDEN,
      );
    }
    const result = await this.authService.register(registerDto, meta, app);
    if (!('autoLoggedIn' in result) || !result.autoLoggedIn) {
      const { message, ...dataPayload } = result;
      return { success: true, message, data: dataPayload };
    }

    const { message, ...dataPayload } = result;
    if (result.autoLoggedIn) {
      const isMobile = isMobileClient(request, registerDto);
      if (isMobile) {
        return {
          success: true,
          message,
          data: {
            ...dataPayload,
            expiresIn: 900,
          },
        };
      }
      this.authCookieService.write(response, app, {
        accessToken: result.accessToken,
        refreshToken: result.refreshToken,
      });
      if (result.trustedDevice) {
        this.authCookieService.writeTrustedDevice(
          response,
          result.trustedDevice.deviceId,
          result.trustedDevice.rawToken,
        );
      }
      const webPayload: Record<string, unknown> = {
        ...dataPayload,
        user: result.user,
      };
      delete webPayload.accessToken;
      delete webPayload.refreshToken;
      if (result.trustedDevice) {
        webPayload.trustedDevice = {
          deviceId: result.trustedDevice.deviceId,
          deviceName: result.trustedDevice.deviceName,
        };
      }
      return {
        success: true,
        message,
        data: webPayload,
      };
    }
    return { success: true, message, data: dataPayload };
  }

  @Post(['step-up/request-otp', 'password/otp'])
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  async sendStepUpOtp(
    @CurrentUser() user: AuthUser,
    @Body() dto?: RequestStepUpOtpDto,
  ) {
    const userId = user.sub || user.id;
    return this.authService.sendChangePasswordOtp(userId, dto);
  }

  @Post('change-password')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  async changePassword(
    @CurrentUser() user: AuthUser,
    @Req() request: FastifyRequest,
    @Body() dto: ChangePasswordDto,
    @Res({ passthrough: true }) response: FastifyReply,
  ) {
    const userId = user.sub || user.id;
    const meta = extractClientMeta(request, this.authCookieService, dto);
    // On /auth/change-password endpoint, enforce Step-Up OTP
    const result = await this.authService.changePassword(
      userId,
      dto,
      { mode: 'STEP_UP_OTP' },
      meta,
    );
    this.authCookieService.clear(response, 'b2c-storefront');
    this.authCookieService.clear(response, 'b2b-portal');
    this.authCookieService.clearTrustedDevice(response);
    return result;
  }

  @Post('password')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  async changePasswordLegacy(
    @CurrentUser() user: AuthUser,
    @Req() request: FastifyRequest,
    @Body() dto: ChangePasswordDto,
    @Res({ passthrough: true }) response: FastifyReply,
  ) {
    const userId = user.sub || user.id;
    const meta = extractClientMeta(request, this.authCookieService, dto);
    const result = await this.authService.changePassword(
      userId,
      dto,
      { mode: 'DIRECT_HARDENED', tokenIssuedAt: user.iat },
      meta,
    );
    this.authCookieService.clear(response, 'b2c-storefront');
    this.authCookieService.clear(response, 'b2b-portal');
    this.authCookieService.clearTrustedDevice(response);
    return result;
  }

  @Post('forgot-password')
  @HttpCode(HttpStatus.OK)
  async forgotPassword(
    @Req() request: FastifyRequest,
    @Body() dto: ForgotPasswordDto,
  ) {
    const meta = extractClientMeta(request, this.authCookieService, dto);
    return this.authService.forgotPassword(dto, meta.ipAddress, meta.userAgent);
  }

  @Post(['reset-password/verify-otp', 'forgot-password/verify-otp'])
  @HttpCode(HttpStatus.OK)
  async verifyResetPasswordOtp(@Body() dto: VerifyResetPasswordOtpDto) {
    return this.authService.verifyResetPasswordOtp(dto);
  }

  @Post(['reset-password/resend-otp', 'forgot-password/resend-otp'])
  @HttpCode(HttpStatus.OK)
  async resendResetPasswordOtp(@Body() dto: ResendResetPasswordOtpDto) {
    return this.authService.resendResetPasswordOtp(dto);
  }

  @Post('reset-password/verify')
  @HttpCode(HttpStatus.OK)
  async verifyResetToken(@Body() dto: VerifyResetTokenDto) {
    return this.authService.verifyResetToken(dto.token);
  }

  @Post('reset-password')
  @HttpCode(HttpStatus.OK)
  async resetPassword(
    @Req() request: FastifyRequest,
    @Body() dto: ResetPasswordDto,
    @Res({ passthrough: true }) response: FastifyReply,
  ) {
    const meta = extractClientMeta(request, this.authCookieService, dto);
    const result = await this.authService.resetPassword(dto, meta.ipAddress, meta.userAgent);
    this.authCookieService.clear(response, 'b2c-storefront');
    this.authCookieService.clear(response, 'b2b-portal');
    this.authCookieService.clearTrustedDevice(response);
    return result;
  }

  @Post('verify-otp')
  @HttpCode(HttpStatus.OK)
  async verifyOtp(
    @Req() request: FastifyRequest,
    @Body() dto: VerifyOtpDto,
    @Res({ passthrough: true }) response: FastifyReply,
  ) {
    const meta = extractClientMeta(request, this.authCookieService, dto);
    const app = resolveClientApp(request);
    if (app !== 'b2c-storefront') {
      throw new ForbiddenAppException(
        'Verifikasi registrasi mandiri hanya tersedia melalui Marketplace Larisin.',
        ErrorCode.FORBIDDEN,
      );
    }
    const result = await this.authService.verifyOtp(dto, meta, app);
    const isMobile = isMobileClient(request, dto);

    if (!isMobile) {
      this.authCookieService.write(response, app, {
        accessToken: result.accessToken,
        refreshToken: result.refreshToken,
      });
    }
    if (result.trustedDevice && !isMobile) {
      this.authCookieService.writeTrustedDevice(
        response,
        result.trustedDevice.deviceId,
        result.trustedDevice.rawToken,
      );
    }

    const { message, ...dataPayload } = result;
    if (isMobile) {
      return {
        success: true,
        message,
        data: { ...dataPayload, expiresIn: 900 },
      };
    }

    const webPayload: Record<string, unknown> = {
      requiresOtp: result.requiresOtp,
      autoLoggedIn: result.autoLoggedIn,
      user: result.user,
      trustedDevice: result.trustedDevice
        ? {
            deviceId: result.trustedDevice.deviceId,
            deviceName: result.trustedDevice.deviceName,
          }
        : undefined,
    };
    return { success: true, message, data: webPayload };
  }

  @Post('resend-otp')
  @HttpCode(HttpStatus.OK)
  async resendOtp(@Body() dto: ResendOtpDto) {
    const result = await this.authService.resendOtp(dto);
    return {
      success: true,
      message: result.message,
      data: {
        email: result.email,
        maskedEmail: result.maskedEmail,
      },
    };
  }

  @Post('login')
  @HttpCode(HttpStatus.OK)
  async login(
    @Req() request: FastifyRequest,
    @Body() loginDto: LoginDto,
    @Res({ passthrough: true }) response: FastifyReply,
  ) {
    const app = resolveClientApp(request);
    const meta = extractClientMeta(request, this.authCookieService, loginDto);
    const result = await this.authService.login(loginDto, app, meta);

    if (result.requiresOtp) {
      return {
        success: true,
        message: result.message,
        data: {
          email: result.email,
          maskedEmail: result.maskedEmail,
          requiresOtp: true,
        },
      };
    }

    const isMobile = isMobileClient(request, loginDto);

    // Write HttpOnly cookies for Web storefront / admin portal
    if (!isMobile) {
      this.authCookieService.write(response, app, {
        accessToken: result.accessToken,
        refreshToken: result.refreshToken,
      });

      if (result.trustedDevice) {
        this.authCookieService.writeTrustedDevice(
          response,
          result.trustedDevice.deviceId,
          result.trustedDevice.rawToken,
        );
      }
    }

    if (isMobile) {
      return {
        success: true,
        message: 'Login berhasil',
        data: {
          requiresOtp: false,
          user: result.user,
          accessToken: result.accessToken,
          refreshToken: result.refreshToken,
          expiresIn: 900,
          trustedDevice: result.trustedDevice,
        },
      };
    }

    return {
      success: true,
      message: 'Login berhasil',
      data: sanitizeWebAuthPayload(result),
    };
  }

  @Post(['login-otp/request', 'request-login-otp'])
  @HttpCode(HttpStatus.OK)
  async requestLoginOtp(
    @Req() request: FastifyRequest,
    @Body() dto: RequestLoginOtpDto,
  ) {
    const meta = extractClientMeta(request, this.authCookieService, dto);
    const result = await this.authService.requestLoginOtp(dto, meta);
    return {
      success: true,
      message: result.message,
      data: {
        email: result.email,
        maskedEmail: result.maskedEmail,
        requiresOtp: result.requiresOtp,
      },
    };
  }

  @Post(['login-otp/verify', 'verify-login-otp'])
  @HttpCode(HttpStatus.OK)
  async verifyLoginOtp(
    @Req() request: FastifyRequest,
    @Body() dto: VerifyOtpDto,
    @Res({ passthrough: true }) response: FastifyReply,
  ) {
    const app = resolveClientApp(request);
    const meta = extractClientMeta(request, this.authCookieService, dto);
    const result = await this.authService.verifyLoginOtp(dto, app, meta);

    const isMobile = isMobileClient(request, dto);

    if (!isMobile) {
      this.authCookieService.write(response, app, {
        accessToken: result.accessToken,
        refreshToken: result.refreshToken,
      });

      if (result.trustedDevice) {
        this.authCookieService.writeTrustedDevice(
          response,
          result.trustedDevice.deviceId,
          result.trustedDevice.rawToken,
        );
      }
    }

    if (isMobile) {
      return {
        success: true,
        message: 'Login berhasil diverifikasi',
        data: {
          user: result.user,
          accessToken: result.accessToken,
          refreshToken: result.refreshToken,
          expiresIn: 900,
          trustedDevice: result.trustedDevice,
        },
      };
    }

    return {
      success: true,
      message: 'Login berhasil diverifikasi',
      data: sanitizeWebAuthPayload(result),
    };
  }

  @Post(['login-otp/resend', 'resend-login-otp'])
  @HttpCode(HttpStatus.OK)
  async resendLoginOtp(@Req() request: FastifyRequest, @Body() dto: ResendOtpDto) {
    const meta = extractClientMeta(request, this.authCookieService, dto);
    const result = await this.authService.resendLoginOtp(dto, meta);
    return {
      success: true,
      message: result.message,
      data: {
        email: result.email,
        maskedEmail: result.maskedEmail,
      },
    };
  }

  @Get('me')
  @UseGuards(JwtAuthGuard)
  async me(@CurrentUser() user: AuthUser) {
    const userId = user.sub || user.id;
    return this.authService.getCurrentUser(userId);
  }

  /**
   * Silent 200 OK session probe (2026 Industry Standard).
   * Eliminates noisy 401 console errors for anonymous visitors / Lighthouse audits
   * while transparently rotating expired access tokens when a valid refresh cookie exists.
   */
  @Get('session')
  @UseGuards(OptionalJwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  async session(
    @Req() request: FastifyRequest,
    @Res({ passthrough: true }) response: FastifyReply,
    @CurrentUser() user?: AuthUser,
  ) {
    response.header('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    response.header('Vary', 'Cookie');
    const app = resolveClientApp(request);

    if (user?.sub || user?.id) {
      try {
        const currentUser = await this.authService.getCurrentUser(user.sub || user.id);
        if (!this.authCookieService.hasSessionHint(request, app)) {
          this.authCookieService.writeSessionHint(response, app);
        }
        return {
          success: true,
          data: {
            authenticated: true,
            user: currentUser,
          },
        };
      } catch {
        this.authCookieService.clear(response, app);
        return {
          success: true,
          data: {
            authenticated: false,
            user: null,
          },
        };
      }
    }

    // Only attempt silent refresh if a refresh cookie is actually present (0 DB/401 work for guests)
    const reqWithCookies = request as unknown as CookieCapableRequest;
    const refreshToken =
      this.authCookieService.readRefresh(request, app) ||
      reqWithCookies.cookies?.['refresh_token'];

    if (!refreshToken) {
      if (this.authCookieService.hasSessionHint(request, app)) {
        this.authCookieService.clear(response, app);
      }
      return {
        success: true,
        data: {
          authenticated: false,
          user: null,
        },
      };
    }

    try {
      const { tokens, user: currentUser } = await this.authService.refreshSessionWithUser(
        refreshToken,
        app,
      );
      this.authCookieService.write(response, app, tokens);

      return {
        success: true,
        data: {
          authenticated: Boolean(currentUser),
          user: currentUser,
        },
      };
    } catch {
      this.authCookieService.clear(response, app);
      return {
        success: true,
        data: {
          authenticated: false,
          user: null,
        },
      };
    }
  }

  @Get('security-audit')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  async getSecurityAudit(
    @CurrentUser() user: AuthUser,
    @Query('limit') rawLimit?: string,
  ) {
    const limit = rawLimit === undefined ? 20 : Number(rawLimit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
      throw new BadRequestAppException(
        'Parameter limit harus berupa angka antara 1 dan 50.',
        ErrorCode.BAD_REQUEST,
      );
    }
    const userId = user.sub || user.id;
    return this.authService.getSecurityAudit(userId, limit);
  }

  @Get('trusted-devices')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  async getTrustedDevices(
    @CurrentUser() user: AuthUser,
    @Req() request: FastifyRequest,
  ) {
    const cookieDevice = this.authCookieService.readTrustedDevice(request);
    const currentDeviceId =
      (request.headers['x-device-id'] as string) ||
      cookieDevice?.deviceId;
    const userId = user.sub || user.id;
    return this.authService.getTrustedDevices(userId, currentDeviceId);
  }

  @Delete('trusted-devices/:deviceId')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  async revokeTrustedDevice(
    @CurrentUser() user: AuthUser,
    @Req() request: FastifyRequest,
    @Param('deviceId') deviceId: string,
    @Res({ passthrough: true }) response: FastifyReply,
  ) {
    const meta = extractClientMeta(request, this.authCookieService);
    const userId = user.sub || user.id;
    const result = await this.authService.revokeTrustedDevice(userId, deviceId, meta);
    if (this.authCookieService.readTrustedDevice(request)?.deviceId === deviceId) {
      this.authCookieService.clearTrustedDevice(response);
    }
    return result;
  }

  @Delete('trusted-devices')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  async revokeAllTrustedDevices(
    @CurrentUser() user: AuthUser,
    @Req() request: FastifyRequest,
    @Res({ passthrough: true }) response: FastifyReply,
  ) {
    const meta = extractClientMeta(request, this.authCookieService);
    const userId = user.sub || user.id;
    const result = await this.authService.revokeAllTrustedDevices(userId, meta);
    this.authCookieService.clearTrustedDevice(response);
    return result;
  }

  @Post('logout')
  @UseGuards(OptionalJwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  async logout(
    @Req() request: FastifyRequest,
    @Res({ passthrough: true }) response: FastifyReply,
    @CurrentUser() user?: AuthUser,
    @Body() body?: LogoutDto,
  ) {
    const app = resolveClientApp(request);
    const reqWithCookies = request as unknown as CookieCapableRequest;
    const refreshToken =
      body?.refreshToken ||
      this.authCookieService.readRefresh(request, app) ||
      reqWithCookies.cookies?.['refresh_token'];
    const refreshIdentity = await this.authService.verifyRefreshTokenIdentity(
      refreshToken,
      app,
    );
    const authUserId = user?.id || user?.sub;
    const matchedRefresh =
      refreshIdentity &&
      (!authUserId || refreshIdentity.sub === authUserId)
        ? refreshIdentity
        : null;
    const scope = body?.scope === 'all' ? 'all' : 'current';
    const userId = authUserId || matchedRefresh?.sub;
    const accessSid = typeof user?.sid === 'string' ? user.sid : undefined;
    const resolvedSessionJti = matchedRefresh?.jti || accessSid;
    const targetJtis = resolvedSessionJti ? [resolvedSessionJti] : [];
    const counterpartApp: ClientAppId =
      app === 'b2c-storefront' ? 'b2b-portal' : 'b2c-storefront';
    let matchedCounterpart: RefreshTokenIdentity | null = null;

    if (userId && !isMobileClient(request, body)) {
      const counterpartToken = this.authCookieService.readRefresh(
        request,
        counterpartApp,
      );
      const counterpart = await this.authService.verifyRefreshTokenIdentity(
        counterpartToken,
        counterpartApp,
      );
      if (counterpartToken && counterpart?.sub === userId) {
        matchedCounterpart = counterpart;
        if (!targetJtis.includes(counterpart.jti)) targetJtis.push(counterpart.jti);
      }
    }

    if (
      scope === 'all' &&
      !(
        Boolean(authUserId) ||
        Boolean(
          matchedRefresh &&
            (await this.authService.hasActiveSession(
              matchedRefresh.sub,
              matchedRefresh.jti,
            )),
        )
      )
    ) {
      throw new UnauthorizedAppException(
        'Sesi tidak valid untuk keluar dari semua perangkat. Silakan masuk kembali.',
        ErrorCode.UNAUTHORIZED,
      );
    }

    const logoutResult = userId
      ? await this.authService.logout(
          userId,
          app,
          scope,
          targetJtis,
          isMobileClient(request, body) ? 'mobile' : 'web',
        )
      : {
          revokedSession: false,
          revokedLinkedSessions: 0,
          revokedB2cSessions: 0,
          vendorCrossAppLogout: false,
        };

    if (scope === 'all') {
      this.authCookieService.clear(response, 'b2b-portal');
      this.authCookieService.clear(response, 'b2c-storefront');
      this.authCookieService.clearTrustedDevice(response);
      return {
        success: true,
        message: 'Global logout berhasil',
        data: {
          scope: 'all',
          revokedAllSessions: true,
          revokedTrustedDevices: true,
        },
      };
    }

    this.authCookieService.clear(response, app);
    if (logoutResult.vendorCrossAppLogout) {
      this.authCookieService.clear(response, 'b2c-storefront');
    }
    if (matchedCounterpart && !isMobileClient(request, body)) {
      this.authCookieService.clear(response, counterpartApp);
    }
    return {
      success: true,
      message: `Logout dari ${app} berhasil`,
      data: {
        scope: 'current',
        revokedSession: logoutResult.revokedSession,
        revokedLinkedSessions: logoutResult.revokedLinkedSessions,
        revokedB2cSessions: logoutResult.revokedB2cSessions || 0,
      },
    };
  }

  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  async refresh(
    @Req() request: FastifyRequest,
    @Res({ passthrough: true }) response: FastifyReply,
    @Body() body?: { refreshToken?: string },
  ) {
    const app = resolveClientApp(request);
    const reqWithCookies = request as unknown as CookieCapableRequest;
    const refreshToken =
      body?.refreshToken ||
      this.authCookieService.readRefresh(request, app) ||
      reqWithCookies.cookies?.['refresh_token'];

    try {
      const tokens = await this.authService.refreshAccessToken(refreshToken, app);
      const isMobile = isMobileClient(request, body);

      if (!isMobile) {
        this.authCookieService.write(response, app, tokens);
        return {
          success: true,
          message: 'Token berhasil diperbarui',
          data: { refreshed: true },
        };
      }

      return {
        success: true,
        message: 'Token berhasil diperbarui',
        data: {
          accessToken: tokens.accessToken,
          refreshToken: tokens.refreshToken,
          expiresIn: 900,
        },
      };
    } catch (err) {
      // Clear cookie on failure to prevent browser zombie token replay loop
      this.authCookieService.clear(response, app);
      throw err;
    }
  }

  @Post('sso-handoff')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  async ssoHandoff(
    @Req() request: FastifyRequest,
    @CurrentUser() user: AuthUser,
    @Body() body?: SsoHandoffDto,
  ) {
    if (resolveClientApp(request) !== 'b2c-storefront') {
      throw new ForbiddenAppException(
        'SSO handoff hanya diizinkan dari Storefront B2C.',
        ErrorCode.FORBIDDEN,
      );
    }
    const userId = user.sub || user.id;
    const sourceSid = typeof user.sid === 'string' ? user.sid : undefined;
    const result = await this.authService.ssoHandoff(
      userId,
      body?.target,
      body?.next,
      sourceSid,
    );
    return {
      success: true,
      message: 'SSO Handoff URL generated',
      data: result,
    };
  }

  @Post('sso-verify')
  @HttpCode(HttpStatus.OK)
  async ssoVerify(
    @Req() request: FastifyRequest,
    @Body() body: SsoVerifyDto,
    @Res({ passthrough: true }) response: FastifyReply,
  ) {
    const app: ClientAppId = 'b2b-portal';
    const meta = extractClientMeta(request, this.authCookieService);
    const result = await this.authService.ssoExchange(body.ssoToken, {
      ...meta,
      clientType: 'web',
    });

    this.authCookieService.write(response, app, {
      accessToken: result.accessToken,
      refreshToken: result.refreshToken,
    });

    const { accessToken: _at, refreshToken: _rt, ...userResult } = result;

    return {
      success: true,
      message: 'SSO Login berhasil',
      data: userResult,
    };
  }
}
