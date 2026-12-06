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
  ResendResetPasswordOtpDto,
} from './dto/password.dto.js';
import { JwtAuthGuard } from './jwt-auth.guard.js';
import { OptionalJwtAuthGuard } from './optional-jwt-auth.guard.js';
import { AuthCookieService } from './session/auth-cookie.service.js';
import { LogoutDto } from './dto/logout.dto.js';
import { resolveClientApp } from './session/client-app.js';
import type { ClientAppId } from './session/client-app.js';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import type { AuthUser } from '../../common/decorators/current-user.decorator.js';
import { UnauthorizedAppException } from '../../core/exceptions/app.exception.js';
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
  const ipAddress = resolvedIp === 'unknown' ? '127.0.0.1' : resolvedIp;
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

  return { ipAddress, userAgent, deviceId, trustedDeviceToken };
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
  ) {
    const meta = extractClientMeta(request, this.authCookieService, registerDto);
    const result = await this.authService.register(registerDto, meta);
    const { message, ...dataPayload } = result;
    return {
      success: true,
      message,
      data: dataPayload,
    };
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
  ) {
    const userId = user.sub || user.id;
    const meta = extractClientMeta(request, this.authCookieService, dto);
    // On /auth/change-password endpoint, enforce Step-Up OTP
    return this.authService.changePassword(userId, dto, true, meta);
  }

  @Post('password')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  async changePasswordLegacy(
    @CurrentUser() user: AuthUser,
    @Req() request: FastifyRequest,
    @Body() dto: ChangePasswordDto,
  ) {
    const userId = user.sub || user.id;
    const meta = extractClientMeta(request, this.authCookieService, dto);
    // Legacy endpoint verifies OTP if provided, otherwise checks current password
    return this.authService.changePassword(userId, dto, false, meta);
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

  @Get('reset-password/verify')
  @HttpCode(HttpStatus.OK)
  async verifyResetToken(@Query('token') token: string) {
    return this.authService.verifyResetToken(token);
  }

  @Post('reset-password')
  @HttpCode(HttpStatus.OK)
  async resetPassword(
    @Req() request: FastifyRequest,
    @Body() dto: ResetPasswordDto,
  ) {
    const meta = extractClientMeta(request, this.authCookieService, dto);
    return this.authService.resetPassword(dto, meta.ipAddress, meta.userAgent);
  }

  @Post('verify-otp')
  @HttpCode(HttpStatus.OK)
  async verifyOtp(
    @Req() request: FastifyRequest,
    @Body() dto: VerifyOtpDto,
    @Res({ passthrough: true }) response: FastifyReply,
  ) {
    const meta = extractClientMeta(request, this.authCookieService, dto);
    const result = await this.authService.verifyOtp(dto, meta);
    const isMobile = isMobileClient(request, dto);

    if (result.trustedDevice && !isMobile) {
      this.authCookieService.writeTrustedDevice(
        response,
        result.trustedDevice.deviceId,
        result.trustedDevice.rawToken,
      );
    }

    return {
      success: true,
      message: result.message,
      data: {
        user: result.user,
        trustedDevice: isMobile
          ? result.trustedDevice
          : result.trustedDevice
            ? {
                deviceId: result.trustedDevice.deviceId,
                deviceName: result.trustedDevice.deviceName,
              }
            : undefined,
      },
    };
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

    const { accessToken: _at, refreshToken: _rt, ...userResult } = result;

    return {
      success: true,
      message: 'Login berhasil',
      data: userResult,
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

    const { accessToken: _at, refreshToken: _rt, ...userResult } = result;

    return {
      success: true,
      message: 'Login berhasil diverifikasi',
      data: userResult,
    };
  }

  @Post(['login-otp/resend', 'resend-login-otp'])
  @HttpCode(HttpStatus.OK)
  async resendLoginOtp(@Body() dto: ResendOtpDto) {
    const result = await this.authService.resendLoginOtp(dto);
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
  async getSecurityAudit(@CurrentUser() user: AuthUser) {
    const userId = user.sub || user.id;
    return this.authService.getSecurityAudit(userId);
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
  ) {
    const meta = extractClientMeta(request, this.authCookieService);
    const userId = user.sub || user.id;
    return this.authService.revokeTrustedDevice(userId, deviceId, meta);
  }

  @Delete('trusted-devices')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  async revokeAllTrustedDevices(
    @CurrentUser() user: AuthUser,
    @Req() request: FastifyRequest,
  ) {
    const meta = extractClientMeta(request, this.authCookieService);
    const userId = user.sub || user.id;
    return this.authService.revokeAllTrustedDevices(userId, meta);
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
      ? await this.authService.logout(userId, app, scope, targetJtis)
      : { revokedSession: false, revokedLinkedSessions: 0 };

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
        return { success: true, message: 'Token berhasil diperbarui' };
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
    @CurrentUser() user: AuthUser,
    @Body() body?: { target?: 'seller-center'; next?: string },
  ) {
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
    @Body() body: { ssoToken: string },
    @Res({ passthrough: true }) response: FastifyReply,
  ) {
    const app = resolveClientApp(request);
    const result = await this.authService.ssoExchange(body.ssoToken);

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
