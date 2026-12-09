import { forwardRef, Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { UserPrismaService } from '../user/repository/user-prisma.service.js';
import { NotificationModule } from '../notification/notification.module.js';
import { AuthCookieService } from './session/auth-cookie.service.js';
import { AuthClaimsService } from './session/auth-claims.service.js';
import { SocketAuthService } from './session/socket-auth.service.js';
import { TrustedDeviceService } from './session/trusted-device.service.js';
import { SecurityAuditService } from './session/security-audit.service.js';
import { AuthSessionStore } from './session/auth-session.store.js';
import { TokenService } from './service/token.service.js';
import { BruteForceProtectionService } from './service/brute-force-protection.service.js';
import { PasswordAuthService } from './service/password-auth.service.js';
import { OtpAuthService } from './service/otp-auth.service.js';
import { RegisterService } from './service/register.service.js';
import { PasswordManagementService } from './service/password-management.service.js';
import { SsoAuthService } from './service/sso-auth.service.js';
import { SessionLogoutService } from './service/session-logout.service.js';
import { AUTH_CONTRACT } from './contract/auth.contract.js';
import { AuthContractImpl } from './contract/auth-contract.impl.js';
import { JwtAuthGuard } from './jwt-auth.guard.js';
import { OptionalJwtAuthGuard } from './optional-jwt-auth.guard.js';
import { resolveAuthSigningSecrets } from './session/auth-secrets.config.js';
import { AuthLifecycleListener } from './session/auth-lifecycle.listener.js';

@Module({
  imports: [
    forwardRef(() => NotificationModule),
    JwtModule.registerAsync({
      useFactory: (configService: ConfigService) => ({
        secret: resolveAuthSigningSecrets({
          accessTokenSecret: configService.get<string>('JWT_SECRET'),
          refreshTokenSecret: configService.get<string>('JWT_REFRESH_SECRET'),
        }).accessToken,
        signOptions: {
          expiresIn: '15m',
        },
      }),
      inject: [ConfigService],
    }),
  ],
  controllers: [AuthController],
  providers: [
    AuthService,
    TokenService,
    BruteForceProtectionService,
    PasswordAuthService,
    OtpAuthService,
    RegisterService,
    PasswordManagementService,
    SsoAuthService,
    SessionLogoutService,
    AuthSessionStore,
    UserPrismaService,
    AuthCookieService,
    AuthClaimsService,
    SocketAuthService,
    TrustedDeviceService,
    SecurityAuditService,
    AuthLifecycleListener,
    JwtAuthGuard,
    OptionalJwtAuthGuard,
    {
      provide: AUTH_CONTRACT,
      useClass: AuthContractImpl,
    },
  ],
  exports: [
    AuthService,
    RegisterService,
    TokenService,
    BruteForceProtectionService,
    AUTH_CONTRACT,
    JwtModule,
    AuthCookieService,
    AuthClaimsService,
    SocketAuthService,
    AuthSessionStore,
    TrustedDeviceService,
    SecurityAuditService,
    JwtAuthGuard,
    OptionalJwtAuthGuard,
  ],
})
export class AuthModule {}
