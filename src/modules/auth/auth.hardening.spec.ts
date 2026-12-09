import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';
import { validate } from 'class-validator';
import * as bcryptjs from 'bcryptjs';
import { AuthController } from './auth.controller.js';
import { AuthModule } from './auth.module.js';
import {
  ResetPasswordDto,
  VerifyResetPasswordOtpDto,
  VerifyResetTokenDto,
} from './dto/password.dto.js';
import { LogoutDto } from './dto/logout.dto.js';
import { AuthService } from './auth.service.js';
import { BruteForceProtectionService } from './service/brute-force-protection.service.js';
import { RegisterDto } from './dto/register.dto.js';
import { RegisterService } from './service/register.service.js';
import { PasswordManagementService } from './service/password-management.service.js';
import { SsoAuthService } from './service/sso-auth.service.js';
import { SessionLogoutService } from './service/session-logout.service.js';
import { AuthSessionStore } from './session/auth-session.store.js';
import {
  assertProductionAuthSecrets,
  resolveAuthSigningSecrets,
} from './session/auth-secrets.config.js';
import { AuthLifecycleListener } from './session/auth-lifecycle.listener.js';
import { AuthClaimsService } from './session/auth-claims.service.js';
import { OtpPurpose } from '../notification/dto/otp.dto.js';
import { VendorStaffController } from '../vendor/controller/vendor-staff.controller.js';
import { isVendorAccount } from '../../core/auth/portal-policy.js';
import { UserController } from '../user/controller/user.controller.js';
import { JwtAuthGuard } from './jwt-auth.guard.js';
import { PermissionsGuard } from '../../core/guards/permissions.guard.js';
import { evaluatePasswordPolicy } from './utils/password-policy.util.js';

function createAuthService(overrides: Record<string, unknown> = {}): AuthService {
  const dependencies = {
    prisma: {
      user: {
        findUnique: async () => null,
        findFirst: async () => null,
        update: async () => undefined,
      },
    },
    redis: {
      get: async () => null,
      ttl: async () => -2,
      set: async () => undefined,
      incr: async () => 1,
      del: async () => undefined,
      getClient: () => ({ del: async () => 0, expire: async () => 1 }),
    },
    otpService: {
      sendOtp: async () => undefined,
      resendOtp: async () => undefined,
      verifyOtp: async () => undefined,
    },
    config: { get: () => 'test-salt' },
    eventEmitter: { emit: () => false },
    sessionStore: { clearPreAuth: async () => undefined },
    tokenService: {
      revokeAllSessions: async () => undefined,
      revokeSession: async () => undefined,
      revokeSessionOrGroup: async () => 0,
      revokeAppSessions: async () => [],
    },
    trustedDeviceService: { revokeAllDevices: async () => undefined },
    securityAuditService: { recordEvent: async () => undefined },
    ...overrides,
  };
  const sessionLogoutService = Object.assign(
    Object.create(SessionLogoutService.prototype) as SessionLogoutService,
    dependencies,
  );
  const passwordManagementService = Object.assign(
    Object.create(PasswordManagementService.prototype) as PasswordManagementService,
    dependencies,
    { sessionLogoutService },
  );
  const ssoAuthService = Object.assign(
    Object.create(SsoAuthService.prototype) as SsoAuthService,
    dependencies,
  );
  const service = Object.create(AuthService.prototype) as AuthService;
  Object.assign(service, {
    passwordAuthService: { authenticate: async () => undefined },
    otpAuthService: {
      requestLoginOtp: async () => undefined,
      verifyLoginOtp: async () => undefined,
      resendLoginOtp: async () => undefined,
    },
    registerService: {
      register: async () => undefined,
      verifyRegistrationOtp: async () => undefined,
      resendRegistrationOtp: async () => undefined,
    },
    tokenService: dependencies.tokenService,
    passwordManagementService,
    ssoAuthService,
    sessionLogoutService,
  });
  return service;
}

void describe('Auth hardening', () => {
  void it('rejects passwords shorter than eight characters', () => {
    assert.equal(evaluatePasswordPolicy('Abc123!').valid, false);
  });

  void it('accepts a compliant 72-character ASCII password', () => {
    const password = `A${'a'.repeat(69)}1!`;
    assert.equal(password.length, 72);
    assert.equal(evaluatePasswordPolicy(password).valid, true);
  });

  void it('rejects passwords longer than 72 characters', () => {
    assert.equal(evaluatePasswordPolicy(`A${'a'.repeat(70)}1!`).valid, false);
  });

  void it('rejects passwords exceeding bcrypt UTF-8 byte limit', () => {
    assert.equal(evaluatePasswordPolicy(`A${'😀'.repeat(18)}a1!`).valid, false);
  });

  void it('requires uppercase, lowercase, and a number or symbol', () => {
    assert.equal(evaluatePasswordPolicy('lowercase1!').hasUppercase, false);
    assert.equal(evaluatePasswordPolicy('UPPERCASE1!').hasLowercase, false);
    assert.equal(evaluatePasswordPolicy('PasswordOnly').hasNumberOrSymbol, false);
  });

  void it('accepts a compliant password', () => {
    assert.equal(evaluatePasswordPolicy('StrongPass1!').valid, true);
  });

  void it('keeps tenant custom roles out of global claims', () => {
    const claimsService = new AuthClaimsService({} as any);
    const claims = claimsService.buildFromUser({
      id: 'vendor-user',
      name: 'Vendor User',
      email: 'vendor@example.com',
      password: 'hash',
      role: 'STORE_MANAGER',
      isActive: true,
      deletedAt: null,
      roles: [
        {
          tenantId: 'tenant-1',
          role: {
            name: 'Store Manager',
            tenantId: 'tenant-1',
            permissions: [
              { permission: { name: 'catalog:read' } },
              { permission: { name: 'orders:manage' } },
            ],
          },
        },
      ],
    });

    assert.equal(claims.primaryRole, 'VENDOR_STAFF');
    assert.equal(
      isVendorAccount(
        claims.primaryRole,
        claims.global_permissions,
        claims.tenant_permissions,
      ),
      true,
    );
    assert.deepEqual(claims.global_permissions, []);
    assert.deepEqual(claims.tenant_permissions, {
      'tenant-1': ['catalog:read', 'orders:manage'],
    });
  });

  void it('keeps tenant vendor roles segregated from a global platform role', () => {
    const claimsService = new AuthClaimsService({} as any);
    const claims = claimsService.buildFromUser({
      id: 'platform-user',
      name: 'Platform User',
      email: 'admin@example.com',
      password: 'hash',
      role: 'ADMIN',
      isActive: true,
      deletedAt: null,
      roles: [
        {
          tenantId: null,
          role: {
            name: 'ADMIN',
            tenantId: null,
            permissions: [{ permission: { name: 'user:manage' } }],
          },
        },
        {
          tenantId: 'tenant-1',
          role: {
            name: 'VENDOR_OWNER',
            tenantId: 'tenant-1',
            permissions: [{ permission: { name: 'catalog:manage' } }],
          },
        },
      ],
    });

    assert.equal(claims.primaryRole, 'ADMIN');
    assert.deepEqual(claims.global_permissions, ['user:manage']);
    assert.deepEqual(claims.tenant_permissions, {});
  });

  void it('maps vendor preset roles to the standard vendor staff claim', () => {
    const claimsService = new AuthClaimsService({} as any);
    const claims = claimsService.buildFromUser({
      id: 'vendor-user',
      name: 'Vendor User',
      email: 'vendor@example.com',
      password: 'hash',
      role: 'ADMIN_TOKO',
      isActive: true,
      deletedAt: null,
      roles: [
        {
          tenantId: 'tenant-1',
          role: {
            name: 'ADMIN_TOKO',
            tenantId: 'tenant-1',
            permissions: [{ permission: { name: 'orders:manage' } }],
          },
        },
      ],
    });

    assert.equal(claims.primaryRole, 'VENDOR_STAFF');
    assert.equal(
      isVendorAccount(
        claims.primaryRole,
        claims.global_permissions,
        claims.tenant_permissions,
      ),
      true,
    );
    assert.deepEqual(claims.tenant_permissions, {
      'tenant-1': ['orders:manage'],
    });
  });

  void it('redacts web login tokens while preserving trusted-device metadata', async () => {
    const authResult = {
      requiresOtp: false,
      user: { id: 'user-1', role: 'CUSTOMER' },
      accessToken: 'access-secret',
      refreshToken: 'refresh-secret',
      trustedDevice: {
        deviceId: 'device-1',
        deviceName: 'Browser',
        rawToken: 'device-secret',
      },
    };
    const controller = new AuthController(
      {
        login: async () => authResult,
        verifyLoginOtp: async () => authResult,
      } as any,
      {
        write: () => undefined,
        writeTrustedDevice: () => undefined,
        readTrustedDevice: () => null,
      } as any,
    );
    const request = {
      headers: { 'x-client-app': 'b2c-storefront', 'x-client-type': 'web' },
      ip: '203.0.113.20',
    } as any;

    const login = await controller.login(request, {} as any, {} as any);
    const verified = await controller.verifyLoginOtp(
      request,
      { email: 'user@example.com', otp: '123456' } as any,
      {} as any,
    );

    for (const response of [login, verified]) {
      assert.equal('accessToken' in response.data, false);
      assert.equal('refreshToken' in response.data, false);
      assert.deepEqual(response.data.trustedDevice, {
        deviceId: 'device-1',
        deviceName: 'Browser',
      });
    }

    const mobile = await controller.login(
      {
        headers: { 'x-client-app': 'b2c-storefront', 'x-client-type': 'mobile' },
        ip: '203.0.113.20',
      } as any,
      {} as any,
      {} as any,
    );
    assert.ok(
      mobile.data.trustedDevice &&
        'rawToken' in mobile.data.trustedDevice,
    );
    assert.equal(mobile.data.trustedDevice.rawToken, 'device-secret');
  });

  void it('auto-logs in verified registration with HttpOnly cookies for web clients', async () => {
    const registrationResult = {
      requiresOtp: false,
      autoLoggedIn: true,
      user: { id: 'user-1', email: 'user@example.com', role: 'CUSTOMER' },
      accessToken: 'access-secret',
      refreshToken: 'refresh-secret',
      trustedDevice: {
        deviceId: 'device-1',
        deviceName: 'Browser',
        rawToken: 'device-secret',
      },
      message: 'Pendaftaran berhasil.',
    };
    const cookieWrites: unknown[][] = [];
    const controller = new AuthController(
      { verifyOtp: async () => registrationResult } as any,
      {
        readTrustedDevice: () => null,
        write: (...args: unknown[]) => cookieWrites.push(args),
        writeTrustedDevice: (...args: unknown[]) => cookieWrites.push(args),
      } as any,
    );
    const request = {
      headers: { 'x-client-app': 'b2c-storefront', 'x-client-type': 'web' },
      ip: '203.0.113.20',
    } as any;
    const response = {} as any;

    const webResult = await controller.verifyOtp(
      request,
      { email: 'user@example.com', otp: '123456' } as any,
      response,
    );
    assert.equal(webResult.data.autoLoggedIn, true);
    assert.equal('accessToken' in webResult.data, false);
    assert.equal('refreshToken' in webResult.data, false);
    assert.deepEqual(webResult.data.trustedDevice, {
      deviceId: 'device-1',
      deviceName: 'Browser',
    });
    assert.equal(cookieWrites.length, 2);

    const mobileResult = await controller.verifyOtp(
      {
        headers: { 'x-client-app': 'b2c-storefront', 'x-client-type': 'mobile' },
        ip: '203.0.113.20',
      } as any,
      { email: 'user@example.com', otp: '123456' } as any,
      {} as any,
    );
    assert.equal(mobileResult.data.accessToken, 'access-secret');
    assert.equal(mobileResult.data.refreshToken, 'refresh-secret');
    const mobileTrustedDevice = mobileResult.data.trustedDevice;
    assert.ok(
      typeof mobileTrustedDevice === 'object' &&
        mobileTrustedDevice !== null &&
        'rawToken' in mobileTrustedDevice,
    );
    assert.equal(mobileTrustedDevice.rawToken, 'device-secret');
  });

  void it('omits activation tokens from the web invitation response but retains mobile tokens', async () => {
    const activation = {
      user: { id: 'staff-1' },
      tokens: { accessToken: 'access-secret', refreshToken: 'refresh-secret' },
    };
    const writes: unknown[] = [];
    const controller = new VendorStaffController(
      { activateInvitationAndRegister: async () => activation } as any,
      { write: (...args: unknown[]) => writes.push(args) } as any,
    );
    const webResponse = await controller.activateInvitation(
      {} as any,
      {
        headers: { 'x-client-type': 'web' },
        ip: '203.0.113.21',
      } as any,
      {} as any,
    );
    assert.equal('tokens' in webResponse, false);
    assert.equal(writes.length, 1);

    const mobileResponse = await controller.activateInvitation(
      {} as any,
      {
        headers: { 'x-client-type': 'mobile' },
        ip: '203.0.113.21',
      } as any,
      {} as any,
    );
    assert.ok('tokens' in mobileResponse);
    assert.deepEqual(mobileResponse.tokens, activation.tokens);
  });

  void it('requires a fresh session or OTP for direct password changes', async () => {
    const passwordHash = await bcryptjs.hash('CurrentPass1!', 4);
    let passwordUpdated = false;
    const service = createAuthService({
      claimsService: {
        loadUserWithClaims: async () => ({
          user: {
            id: 'user-1',
            email: 'customer@example.com',
            password: passwordHash,
          },
          claims: {
            primaryRole: 'CUSTOMER',
            global_permissions: [],
            tenant_permissions: {},
          },
        }),
      },
      bruteForce: {
        assertNotLocked: async () => undefined,
        handleFailedAttempt: async () => {
          throw new Error('Unexpected failed attempt');
        },
      },
      config: {
        get: (key: string) => (key === 'PASSWORD_DIRECT_MAX_SESSION_AGE_SEC' ? '900' : 'false'),
      },
      prisma: { user: { update: async () => (passwordUpdated = true) } },
      trustedDeviceService: { verifyDevice: async () => null },
    });

    await assert.rejects(
      service.changePassword(
        'user-1',
        {
          currentPassword: 'CurrentPass1!',
          newPassword: 'NewPassword1!',
        } as any,
        { mode: 'DIRECT_HARDENED', tokenIssuedAt: 1 },
      ),
      (error: any) => error.getResponse?.()?.code === 'STEP_UP_OTP_REQUIRED',
    );
    assert.equal(passwordUpdated, false);
  });

  void it('returns 400 for wrong current passwords and records the explicit brute-force mode', async () => {
    const protection = new BruteForceProtectionService(
      {
        recordFailure: async () => ({
          attempts: 1,
          isLocked: false,
          remainingSeconds: 0,
        }),
      } as unknown as AuthSessionStore,
      { recordEvent: async () => undefined } as any,
    );

    await assert.rejects(
      protection.handleFailedAttempt(
        'customer@example.com',
        { userId: 'user-1' },
        { mode: 'current_password' },
      ),
      (error: any) => {
        const response = error.getResponse?.();
        return (
          error.getStatus?.() === 400 &&
          response?.code === 'BAD_REQUEST' &&
          response?.details?.remainingAttempts === 4 &&
          response?.message?.includes('Kata sandi saat ini tidak sesuai')
        );
      },
    );

    const passwordHash = await bcryptjs.hash('CurrentPass1!', 4);
    let failedAttemptOptions: unknown;
    const service = createAuthService({
      claimsService: {
        loadUserWithClaims: async () => ({
          user: {
            id: 'user-1',
            email: 'customer@example.com',
            password: passwordHash,
          },
          claims: {
            primaryRole: 'CUSTOMER',
            global_permissions: [],
            tenant_permissions: {},
          },
        }),
      },
      bruteForce: {
        assertNotLocked: async () => undefined,
        handleFailedAttempt: async (_email: string, _context: unknown, options: unknown) => {
          failedAttemptOptions = options;
          throw new Error('Failed-attempt recorded');
        },
      },
    });

    await assert.rejects(
      service.changePassword(
        'user-1',
        {
          currentPassword: 'WrongPassword1!',
          newPassword: 'NewPassword1!',
        } as any,
        { mode: 'STEP_UP_OTP' },
      ),
      /Failed-attempt recorded/,
    );
    assert.deepEqual(failedAttemptOptions, { mode: 'current_password' });
  });

  void it('locks on the fifth wrong current password attempt and records the lockout audit', async () => {
    const events: Record<string, unknown>[] = [];
    const protection = new BruteForceProtectionService(
      {
        recordFailure: async () => ({
          attempts: 5,
          isLocked: true,
          remainingSeconds: 900,
        }),
      } as unknown as AuthSessionStore,
      {
        recordEvent: async (event: Record<string, unknown>) => {
          events.push(event);
        },
      } as any,
    );

    await assert.rejects(
      protection.handleFailedAttempt(
        'customer@example.com',
        { userId: 'user-1' },
        { mode: 'current_password' },
      ),
      (error: any) => {
        const response = error.getResponse?.();
        return (
          error.getStatus?.() === 403 &&
          response?.code === 'ACCOUNT_LOCKED_OUT' &&
          response?.details?.remainingSeconds === 900
        );
      },
    );
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(events[0]?.action, 'ACCOUNT_LOCKED_OUT');
    assert.equal(events[0]?.status, 'BLOCKED');
  });

  void it('requires Step-Up OTP for privileged accounts on the direct password route', async () => {
    const passwordHash = await bcryptjs.hash('CurrentPass1!', 4);
    const service = createAuthService({
      claimsService: {
        loadUserWithClaims: async () => ({
          user: {
            id: 'vendor-user',
            email: 'vendor@example.com',
            password: passwordHash,
          },
          claims: {
            primaryRole: 'VENDOR_STAFF',
            global_permissions: [],
            tenant_permissions: { 'tenant-1': ['orders:read'] },
          },
        }),
      },
      bruteForce: { assertNotLocked: async () => undefined },
      config: { get: () => 'true' },
    });

    await assert.rejects(
      service.changePassword(
        'vendor-user',
        {
          currentPassword: 'CurrentPass1!',
          newPassword: 'NewPassword1!',
        } as any,
        { mode: 'DIRECT_HARDENED', tokenIssuedAt: Math.floor(Date.now() / 1000) },
      ),
      (error: any) => error.getResponse?.()?.code === 'STEP_UP_OTP_REQUIRED',
    );
  });

  void it('revokes sessions, devices, and alerts the user after a fresh-session direct change', async () => {
    const passwordHash = await bcryptjs.hash('CurrentPass1!', 4);
    const calls: string[] = [];
    const events: string[] = [];
    const service = createAuthService({
      claimsService: {
        loadUserWithClaims: async () => ({
          user: {
            id: 'user-1',
            email: 'customer@example.com',
            password: passwordHash,
          },
          claims: {
            primaryRole: 'CUSTOMER',
            global_permissions: [],
            tenant_permissions: {},
          },
        }),
      },
      bruteForce: {
        assertNotLocked: async () => undefined,
        handleSuccess: async () => undefined,
      },
      config: {
        get: (key: string) => (key === 'PASSWORD_DIRECT_MAX_SESSION_AGE_SEC' ? '900' : 'false'),
      },
      prisma: { user: { update: async () => calls.push('password') } },
      tokenService: { revokeAllSessions: async () => calls.push('sessions') },
      trustedDeviceService: { revokeAllDevices: async () => calls.push('devices') },
      sessionStore: { clearPreAuth: async () => calls.push('pre-auth') },
      eventEmitter: {
        emit: (event: string) => {
          events.push(event);
          return true;
        },
      },
      securityAuditService: { recordEvent: async () => undefined },
    });

    const result = await service.changePassword(
      'user-1',
      {
        currentPassword: 'CurrentPass1!',
        newPassword: 'NewPassword1!',
      } as any,
      { mode: 'DIRECT_HARDENED', tokenIssuedAt: Math.floor(Date.now() / 1000) },
    );

    assert.deepEqual(calls, ['password', 'sessions', 'devices', 'pre-auth']);
    assert.ok(events.includes('auth.sessions_revoked'));
    assert.ok(events.includes('security.alert'));
    assert.equal(result.data.mode, 'DIRECT_PASSWORD');
  });

  void it('clears all session cookies after either password-change endpoint succeeds', async () => {
    const clearCalls: string[] = [];
    const modes: string[] = [];
    const controller = new AuthController(
      {
        changePassword: async (_id: string, _dto: unknown, options: { mode: string }) => {
          modes.push(options.mode);
          return { success: true };
        },
      } as any,
      {
        clear: (_reply: unknown, app: string) => clearCalls.push(app),
        clearTrustedDevice: () => clearCalls.push('trusted-device'),
        readTrustedDevice: () => null,
      } as any,
    );
    const request = {
      headers: { 'x-client-app': 'b2c-storefront' },
      ip: '203.0.113.22',
    } as any;
    const user = {
      sub: 'user-1',
      id: 'user-1',
      iat: Math.floor(Date.now() / 1000),
    } as any;

    await controller.changePassword(user, request, {} as any, {} as any);
    await controller.changePasswordLegacy(user, request, {} as any, {} as any);

    assert.deepEqual(modes, ['STEP_UP_OTP', 'DIRECT_HARDENED']);
    assert.deepEqual(clearCalls, [
      'b2c-storefront',
      'b2b-portal',
      'trusted-device',
      'b2c-storefront',
      'b2b-portal',
      'trusted-device',
    ]);
  });

  void it('verifies password-change OTP only for the critical-operation purpose', async () => {
    const passwordHash = await bcryptjs.hash('CurrentPass1!', 4);
    let verifiedPurpose: string | undefined;
    const emitted: string[] = [];
    const service = createAuthService({
      claimsService: {
        loadUserWithClaims: async () => ({
          user: {
            id: 'user-1',
            email: 'customer@example.com',
            password: passwordHash,
          },
          claims: {
            primaryRole: 'CUSTOMER',
            global_permissions: [],
            tenant_permissions: {},
          },
        }),
      },
      bruteForce: {
        assertNotLocked: async () => undefined,
        handleSuccess: async () => undefined,
      },
      config: { get: () => 'false' },
      otpService: {
        verifyOtp: async ({ purpose }: { purpose: string }) => {
          verifiedPurpose = purpose;
        },
      },
      prisma: { user: { update: async () => undefined } },
      tokenService: { revokeAllSessions: async () => undefined },
      trustedDeviceService: { revokeAllDevices: async () => undefined },
      sessionStore: { clearPreAuth: async () => undefined },
      eventEmitter: { emit: (event: string) => emitted.push(event) },
      securityAuditService: { recordEvent: async () => undefined },
    });

    await service.changePassword(
      'user-1',
      {
        currentPassword: 'CurrentPass1!',
        newPassword: 'NewPassword1!',
        otpCode: '123456',
      } as any,
      { mode: 'STEP_UP_OTP' },
    );

    assert.equal(verifiedPurpose, OtpPurpose.CRITICAL_OPERATION);
    assert.ok(emitted.includes('auth.sessions_revoked'));
  });

  void it('requires strong, distinct JWT secrets in production', () => {
    assert.throws(
      () => resolveAuthSigningSecrets({ environment: 'production' }),
      /must be configured in production/,
    );
    assert.throws(
      () =>
        resolveAuthSigningSecrets({
          accessTokenSecret: 'short',
          refreshTokenSecret: 'also-short',
          environment: 'production',
        }),
      /at least 32 bytes/,
    );
    assert.throws(
      () =>
        resolveAuthSigningSecrets({
          accessTokenSecret: 'a'.repeat(32),
          refreshTokenSecret: 'a'.repeat(32),
          environment: 'production',
        }),
      /must be different values/,
    );
    assert.deepEqual(
      resolveAuthSigningSecrets({
        accessTokenSecret: 'a'.repeat(32),
        refreshTokenSecret: 'b'.repeat(32),
        environment: 'production',
      }),
      { accessToken: 'a'.repeat(32), refreshToken: 'b'.repeat(32) },
    );
  });

  void it('requires non-default production OTP and cookie secrets', () => {
    const env = {
      NODE_ENV: 'production',
      JWT_SECRET: 'a'.repeat(40),
      JWT_REFRESH_SECRET: 'b'.repeat(40),
      OTP_SECRET_SALT: 'c'.repeat(40),
      COOKIE_SECRET: 'd'.repeat(40),
    } as NodeJS.ProcessEnv;

    assert.doesNotThrow(() => assertProductionAuthSecrets(env));
    assert.throws(
      () => assertProductionAuthSecrets({ ...env, OTP_SECRET_SALT: undefined }),
      /OTP_SECRET_SALT must be configured/,
    );
    assert.throws(
      () => assertProductionAuthSecrets({ ...env, COOKIE_SECRET: 'short' }),
      /COOKIE_SECRET must be at least 32 bytes/,
    );
    assert.throws(
      () =>
        assertProductionAuthSecrets({
          ...env,
          OTP_SECRET_SALT: 'larisin-security-otp-salt-2026',
        }),
      /development default/,
    );
  });

  void it('revokes sessions and trusted devices when a user is disabled', async () => {
    const calls: string[] = [];
    const emitted: unknown[] = [];
    const listener = new AuthLifecycleListener(
      {
        revokeAllUserSessions: async (userId: string) => calls.push(`sessions:${userId}`),
      } as any,
      { revokeAllDevices: async (userId: string) => calls.push(`devices:${userId}`) } as any,
      {
        emit: (event: string, payload: unknown) => emitted.push({ event, payload }),
      } as any,
    );

    await listener.handleUserStatusUpdated({ userId: 'user-1', isActive: false });

    assert.deepEqual(calls.sort(), ['devices:user-1', 'sessions:user-1']);
    assert.equal(emitted.length, 1);
    assert.deepEqual((emitted[0] as { event: string }).event, 'auth.sessions_revoked');
  });

  void it('does not revoke access when a user is activated', async () => {
    let revocations = 0;
    const listener = new AuthLifecycleListener(
      { revokeAllUserSessions: async () => revocations++ } as any,
      { revokeAllDevices: async () => revocations++ } as any,
      { emit: () => undefined } as any,
    );

    await listener.handleUserStatusUpdated({ userId: 'user-1', isActive: true });

    assert.equal(revocations, 0);
  });

  void it('protects direct user creation with authentication and RBAC permissions', () => {
    const handler = Object.getOwnPropertyDescriptor(UserController.prototype, 'create')?.value;
    assert.ok(handler);

    assert.deepEqual(Reflect.getMetadata('__guards__', handler), [
      JwtAuthGuard,
      PermissionsGuard,
    ]);
    assert.deepEqual(Reflect.getMetadata('permissions', handler), [
      { action: 'user:create', isGlobalOnly: true },
      { action: 'user:manage', isGlobalOnly: true },
    ]);
  });

  void it('returns an honest current-logout response for a guest', async () => {
    const controller = Object.create(AuthController.prototype) as AuthController;
    Object.assign(controller, {
      authService: {
        verifyRefreshTokenIdentity: async () => null,
        logout: async () => {
          throw new Error('Guest logout must not call the auth service');
        },
      },
      authCookieService: {
        readRefresh: () => undefined,
        clear: () => undefined,
      },
    });

    const result = await controller.logout(
      { headers: { 'x-client-app': 'b2c-storefront' }, cookies: {} } as any,
      {} as any,
      undefined,
      { scope: 'current' },
    );

    assert.deepEqual(result.data, {
      scope: 'current',
      revokedSession: false,
      revokedLinkedSessions: 0,
      revokedB2cSessions: 0,
    });
  });

  void it('revokes web B2C sessions before grouped vendor logout and reports their count', async () => {
    const calls: string[] = [];
    const events: string[] = [];
    const service = createAuthService({
      claimsService: {
        loadUserWithClaims: async () => ({
          claims: {
            primaryRole: 'VENDOR_STAFF',
            global_permissions: [],
            tenant_permissions: { 'tenant-1': ['orders:read'] },
          },
        }),
      },
      tokenService: {
        revokeAppSessions: async (
          _userId: string,
          app: string,
          options: { clientType: string },
        ) => {
          calls.push(`app:${app}:${options.clientType}`);
          return ['b2c-web-session'];
        },
        revokeSessionOrGroup: async () => {
          calls.push('group');
          return 2;
        },
      },
      eventEmitter: {
        emit: (event: string) => {
          events.push(event);
          return true;
        },
      },
      prisma: { user: { findFirst: async () => ({ email: 'vendor@example.com' }) } },
      securityAuditService: { recordEvent: async () => undefined },
    });

    const result = await service.logout(
      'vendor-1',
      'b2b-portal',
      'current',
      'b2b-session',
      'web',
    );

    assert.deepEqual(calls, ['app:b2c-storefront:web', 'group']);
    assert.equal(result.revokedB2cSessions, 1);
    assert.ok(events.includes('auth.sessions_revoked'));
  });

  void it('enforces SSO app context, forwards audit metadata, and clears trusted-device cookies', async () => {
    let ssoMeta: Record<string, unknown> | undefined;
    let trustedCookieClears = 0;
    const controller = new AuthController(
      {
        ssoHandoff: async () => ({ ssoToken: 'ticket' }),
        ssoExchange: async (_token: string, meta: Record<string, unknown>) => {
          ssoMeta = meta;
          return {
            user: { id: 'vendor-1' },
            accessToken: 'access',
            refreshToken: 'refresh',
          };
        },
        revokeTrustedDevice: async () => ({ data: { revoked: true } }),
        revokeAllTrustedDevices: async () => ({ data: { revokedAll: true } }),
      } as any,
      {
        readTrustedDevice: () => ({
          deviceId: 'device-1',
          rawToken: 'device-token',
        }),
        write: () => undefined,
        clearTrustedDevice: () => {
          trustedCookieClears += 1;
        },
      } as any,
    );

    await assert.rejects(
      controller.ssoHandoff(
        { headers: { 'x-client-app': 'b2b-portal' } } as any,
        { sub: 'vendor-1', id: 'vendor-1' } as any,
      ),
      (error: any) => error.getResponse?.()?.code === 'FORBIDDEN',
    );

    await controller.ssoVerify(
      {
        headers: {
          'x-client-app': 'b2b-portal',
          'user-agent': 'test-agent',
        },
        ip: '203.0.113.23',
      } as any,
      { ssoToken: 'single-use-token' } as any,
      {} as any,
    );
    assert.equal(ssoMeta?.clientType, 'web');
    assert.equal(ssoMeta?.ipAddress, '203.0.113.23');
    assert.equal(ssoMeta?.userAgent, 'test-agent');

    await controller.revokeTrustedDevice(
      { sub: 'vendor-1', id: 'vendor-1' } as any,
      { headers: {}, ip: '203.0.113.23' } as any,
      'device-1',
      {} as any,
    );
    await controller.revokeAllTrustedDevices(
      { sub: 'vendor-1', id: 'vendor-1' } as any,
      { headers: {}, ip: '203.0.113.23' } as any,
      {} as any,
    );
    assert.equal(trustedCookieClears, 2);
  });

  void it('exports one AuthSessionStore provider for guard consumers', async () => {
    const providers = Reflect.getMetadata('providers', AuthModule) as unknown[];
    const exports = Reflect.getMetadata('exports', AuthModule) as unknown[];

    assert.equal(providers.filter((provider) => provider === AuthSessionStore).length, 1);
    assert.ok(exports.includes(AuthSessionStore));
  });

  void it('uses the same generic response for registered and unknown reset emails', async () => {
    let activeUser: unknown = null;
    const messages: string[] = [];
    const hourlyKeys: string[] = [];
    const service = createAuthService({
      prisma: {
        user: {
          findUnique: async () => activeUser,
        },
      },
      redis: {
        get: async () => null,
        ttl: async () => -2,
        set: async () => undefined,
        incr: async (key: string) => {
          hourlyKeys.push(key);
          return 1;
        },
        getClient: () => ({ expire: async () => 1 }),
      },
      otpService: {
        sendOtp: async () => undefined,
      },
      securityAuditService: {
        recordEvent: async () => undefined,
      },
    });

    const unknownResult = await service.forgotPassword({ email: 'budi@example.com' } as any);
    activeUser = { id: 'user-1', email: 'budi@example.com', name: 'Budi', isActive: true };
    const registeredResult = await service.forgotPassword({ email: 'budi@example.com' } as any);
    messages.push(unknownResult.message, registeredResult.message);
    assert.equal(messages[0], messages[1]);
    assert.deepEqual(hourlyKeys, ['otp:hourly:budi@example.com']);
  });

  void it('sets the same cooldown and response for a missing email on reset OTP resend', async () => {
    const stored: unknown[][] = [];
    const hourlyKeys: string[] = [];
    const service = createAuthService({
      prisma: { user: { findUnique: async () => null } },
      redis: {
        get: async () => null,
        ttl: async () => -2,
        set: async (...args: unknown[]) => stored.push(args),
        incr: async (key: string) => {
          hourlyKeys.push(key);
          return 1;
        },
        getClient: () => ({ expire: async () => 1 }),
      },
    });

    const result = await service.resendResetPasswordOtp({ email: 'missing@example.com' } as any);

    assert.match(result.message, /Jika alamat email Anda terdaftar/);
    assert.ok(stored.some(([key, , ttl]) => key === 'otp:cooldown:missing@example.com' && ttl === 60));
    assert.deepEqual(hourlyKeys, ['otp:hourly:missing@example.com']);
  });

  void it('does not disclose missing users during reset OTP verification', async () => {
    const service = createAuthService();

    await assert.rejects(
      service.verifyResetPasswordOtp({ email: 'missing@example.com', otp: '000000' } as any),
      (error: any) =>
        error.getResponse()?.code === 'OTP_EXPIRED_OR_NOT_FOUND',
    );
  });

  void it('rejects reset passwords longer than 72 characters at the DTO boundary', async () => {
    const dto = Object.assign(new ResetPasswordDto(), {
      token: 'valid-reset-token',
      password: `A${'a'.repeat(71)}1!`,
    });

    const errors = await validate(dto);

    assert.ok(errors.some((error) => error.property === 'password'));
  });

  void it('rejects non-digit reset OTP codes at the DTO boundary', async () => {
    const dto = Object.assign(new VerifyResetPasswordOtpDto(), {
      email: 'budi@example.com',
      otp: 'abcdef',
    });

    assert.ok((await validate(dto)).some((error) => error.property === 'otp'));
  });

  void it('accepts reset verification tokens only in the 64-character hex body contract', async () => {
    const validDto = Object.assign(new VerifyResetTokenDto(), {
      token: 'a'.repeat(64),
    });
    const invalidDto = Object.assign(new VerifyResetTokenDto(), {
      token: 'token-with-query-unsafe-format',
    });

    assert.deepEqual(await validate(validDto), []);
    assert.ok((await validate(invalidDto)).some((error) => error.property === 'token'));
  });

  void it('validates logout scope and bounds refresh token payload size', async () => {
    const invalidScope = Object.assign(new LogoutDto(), { scope: 'everything' });
    const oversizedToken = Object.assign(new LogoutDto(), {
      refreshToken: 'r'.repeat(2049),
    });

    assert.ok((await validate(invalidScope)).some((error) => error.property === 'scope'));
    assert.ok(
      (await validate(oversizedToken)).some(
        (error) => error.property === 'refreshToken',
      ),
    );
  });

  void it('limits registration passwords to 72 characters at the DTO boundary', async () => {
    const dto = Object.assign(new RegisterDto(), {
      name: 'Budi Santoso',
      email: 'budi@example.com',
      password: `A${'a'.repeat(71)}1!`,
    });
    const errors = await validate(dto);

    assert.ok(errors.some((error) => error.property === 'password'));
  });

  void it('rejects registration passwords exceeding bcrypt UTF-8 byte limit before processing', async () => {
    const service = Object.create(RegisterService.prototype) as RegisterService;

    await assert.rejects(
      service.register({
        name: 'Budi Santoso',
        email: 'budi@example.com',
        password: `${'é'.repeat(36)}Aa1!`,
      } as RegisterDto),
      /maksimal 72 byte/,
    );
  });

  void it('preserves pending registration until account creation succeeds', async () => {
    let pendingRegistrationCleared = false;
    const service = Object.create(RegisterService.prototype) as RegisterService;
    Object.assign(service, {
      sessionStore: {
        getPendingRegistration: async () => ({
          email: 'budi@example.com',
          name: 'Budi',
          passwordHash: 'hash',
        }),
        clearPendingRegistration: async () => {
          pendingRegistrationCleared = true;
        },
      },
      otpService: { verifyOtp: async () => undefined },
      createUserInTransaction: async () => {
        throw new Error('Database transaction failed');
      },
    });

    await assert.rejects(
      service.verifyRegistrationOtp({
        email: 'budi@example.com',
        otp: '123456',
      } as any),
      /Database transaction failed/,
    );
    assert.equal(pendingRegistrationCleared, false);
  });

  void it('allows only one concurrent reset request to consume a reset token', async () => {
    const token = 'reset-token';
    const key = `password_reset:verified:${createHash('sha256')
      .update(`${token}test-salt`)
      .digest('hex')}`;
    let tokenPresent = true;
    let updates = 0;
    const redisClient = {
      del: async (target: string) => {
        if (target !== key || !tokenPresent) return 0;
        tokenPresent = false;
        return 1;
      },
    };
    const user = {
      id: 'user-1',
      email: 'budi@example.com',
      isActive: true,
      deletedAt: null,
    };
    const service = createAuthService({
      prisma: {
        user: {
          findUnique: async () => user,
          update: async () => {
            updates += 1;
          },
        },
      },
      redis: {
        get: async (target: string) =>
          target === key
            ? JSON.stringify({ userId: user.id, email: user.email })
            : null,
        del: async () => undefined,
        getClient: () => redisClient,
      },
    });
    const payload = {
      token,
      password: 'StrongPass123!',
    };

    const results = await Promise.allSettled([
      service.resetPassword(payload as any),
      service.resetPassword(payload as any),
    ]);

    assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
    assert.equal(updates, 1);
  });

  void it('does not revoke all sessions when a current-device logout has no verified jti', async () => {
    let revokeAllCalls = 0;
    let revokeCurrentCalls = 0;
    const service = createAuthService({
      tokenService: {
        revokeAllSessions: async () => {
          revokeAllCalls += 1;
        },
        revokeSessionOrGroup: async () => {
          revokeCurrentCalls += 1;
        },
      },
      prisma: { user: { findFirst: async () => null } },
    });

    await service.logout('user-1', 'b2c-storefront', 'current');

    assert.equal(revokeAllCalls, 0);
    assert.equal(revokeCurrentCalls, 0);
  });

  void it('revokes trusted-device records during global logout and records the revocation in audit details', async () => {
    let revokedTrustedDevices = 0;
    let recordedDetails: Record<string, unknown> | undefined;
    let revocationEvent: Record<string, unknown> | undefined;
    const service = createAuthService({
      tokenService: { revokeAllSessions: async () => undefined },
      trustedDeviceService: {
        revokeAllDevices: async () => {
          revokedTrustedDevices += 1;
        },
      },
      securityAuditService: {
        recordEvent: async (event: { details?: Record<string, unknown> }) => {
          recordedDetails = event.details;
        },
      },
      eventEmitter: {
        emit: (event: string, payload: Record<string, unknown>) => {
          if (event === 'auth.sessions_revoked') revocationEvent = payload;
          return true;
        },
      },
      prisma: { user: { findFirst: async () => ({ email: 'budi@example.com' }) } },
    });

    await service.logout('user-1', 'b2c-storefront', 'all', 'session-1');

    assert.equal(revokedTrustedDevices, 1);
    assert.deepEqual(recordedDetails, {
      scope: 'all',
      app: 'b2c-storefront',
      revokedSession: true,
      revokedLinkedSessions: 0,
      revokedB2cSessions: 0,
    });
    assert.equal(revocationEvent?.reason, 'GLOBAL_LOGOUT');
  });

  void it('records an audit event when the fifth failed login locks the account', async () => {
    const events: Record<string, unknown>[] = [];
    const sessionStore = {
      recordFailure: async () => ({
        attempts: 5,
        isLocked: true,
        remainingSeconds: 900,
      }),
    } as unknown as AuthSessionStore;
    const protection = new BruteForceProtectionService(
      sessionStore,
      {
        recordEvent: async (event: Record<string, unknown>) => {
          events.push(event);
        },
      } as any,
    );

    await assert.rejects(
      protection.handleFailedAttempt('budi@example.com', { userId: 'user-1' }),
      /15 menit/,
    );
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(events[0]?.action, 'ACCOUNT_LOCKED_OUT');
    assert.equal(events[0]?.status, 'BLOCKED');
  });

  void it('rejects oversized UTF-8 passwords before reading a reset token', async () => {
    let redisRead = false;
    const service = createAuthService({
      redis: {
        get: async () => {
          redisRead = true;
          return null;
        },
      },
    });

    await assert.rejects(
      service.resetPassword({
        token: 'valid-reset-token',
        password: `${'é'.repeat(36)}Aa1!`,
      } as any),
      /maksimal 72 byte/,
    );
    assert.equal(redisRead, false);
  });

  void it('revokes only the verified refresh-token session for current-device logout', async () => {
    const calls: unknown[][] = [];
    const controller = new AuthController(
      {
        verifyRefreshTokenIdentity: async () => ({ sub: 'user-1', jti: 'jti-1' }),
        logout: async (...args: unknown[]) => {
          calls.push(args);
          return { revokedSession: true, revokedLinkedSessions: 1 };
        },
      } as any,
      {
        readRefresh: () => undefined,
        clear: () => undefined,
      } as any,
    );
    const request = {
      headers: { 'x-client-app': 'b2c-storefront' },
      cookies: {},
    } as any;

    await controller.logout(
      request,
      {} as any,
      undefined,
      { scope: 'current', refreshToken: 'refresh-token' },
    );

    assert.deepEqual(calls[0], ['user-1', 'b2c-storefront', 'current', ['jti-1'], 'mobile']);
  });

  void it('falls back to the access-token sid and returns the standard current-logout data envelope', async () => {
    const calls: unknown[][] = [];
    const controller = Object.create(AuthController.prototype) as AuthController;
    Object.assign(controller, {
      authService: {
        verifyRefreshTokenIdentity: async () => null,
        logout: async (...args: unknown[]) => {
          calls.push(args);
          return { revokedSession: true, revokedLinkedSessions: 1 };
        },
      },
      authCookieService: {
        readRefresh: () => undefined,
        clear: () => undefined,
      },
    });

    const result = await controller.logout(
      { headers: { 'x-client-app': 'b2c-storefront' }, cookies: {} } as any,
      {} as any,
      { id: 'user-1', sub: 'user-1', sid: 'access-session-1' } as any,
      { scope: 'current' },
    );

    assert.deepEqual(calls[0], [
      'user-1',
      'b2c-storefront',
      'current',
      ['access-session-1'],
      'web',
    ]);
    assert.deepEqual(result.data, {
      scope: 'current',
      revokedSession: true,
      revokedLinkedSessions: 1,
      revokedB2cSessions: 0,
    });
  });

  void it('does not revoke all sessions with an already-revoked refresh token', async () => {
    let logoutCalls = 0;
    const controller = Object.create(AuthController.prototype) as AuthController;
    Object.assign(controller, {
      authService: {
        verifyRefreshTokenIdentity: async () => ({ sub: 'user-1', jti: 'revoked-jti' }),
        hasActiveSession: async () => false,
        logout: async () => {
          logoutCalls += 1;
        },
      },
      authCookieService: {
        readRefresh: () => undefined,
        clear: () => undefined,
        clearTrustedDevice: () => undefined,
      },
    });

    await assert.rejects(
      controller.logout(
        { headers: { 'x-client-app': 'b2c-storefront' }, cookies: {} } as any,
        {} as any,
        undefined,
        { scope: 'all', refreshToken: 'revoked-refresh-token' },
      ),
      (error: any) => error.getResponse()?.code === 'UNAUTHORIZED',
    );

    assert.equal(logoutCalls, 0);
  });

  void it('ignores a refresh token that belongs to a different authenticated user', async () => {
    const calls: unknown[][] = [];
    const controller = Object.create(AuthController.prototype) as AuthController;
    Object.assign(controller, {
      authService: {
        verifyRefreshTokenIdentity: async () => ({ sub: 'user-2', jti: 'jti-2' }),
        hasActiveSession: async () => true,
        logout: async (...args: unknown[]) => calls.push(args),
      },
      authCookieService: {
        readRefresh: () => undefined,
        clear: () => undefined,
        clearTrustedDevice: () => undefined,
      },
    });

    await controller.logout(
      { headers: { 'x-client-app': 'b2c-storefront' }, cookies: {} } as any,
      {} as any,
      { id: 'user-1', sub: 'user-1' } as any,
      { scope: 'all', refreshToken: 'user-2-refresh-token' },
    );

    assert.deepEqual(calls[0], ['user-1', 'b2c-storefront', 'all', [], 'mobile']);
  });

  void it('checks Redis fail-closed when determining whether a refresh session is active', async () => {
    const store = new AuthSessionStore({
      getClient: () => ({
        exists: async () => {
          throw new Error('Redis unavailable');
        },
      }),
    } as any);

    assert.equal(await store.hasActiveSession('user-1', 'jti-1'), false);
  });

  void it('accepts a second refresh rotation in the grace window and stores its new jti', async () => {
    let script = '';
    let keys: unknown[] = [];
    let args: unknown[] = [];
    const client = {
      eval: async (lua: string, keyCount: number, ...values: unknown[]) => {
        script = lua;
        keys = values.slice(0, keyCount);
        args = values.slice(keyCount);
        return 2;
      },
    };
    const store = new AuthSessionStore({
      getClient: () => client,
    } as any);

    assert.equal(
      await store.validateAndRotateRefreshToken('user-1', 'old-jti', 'new-jti'),
      true,
    );
    assert.match(script, /EXISTS', 'auth:session:'/);
    assert.equal(keys[0], 'auth:session:user-1:old-jti');
    assert.equal(args[2], 'new-jti');
    assert.match(script, /predecessorKey/);
    assert.match(script, /preserveSessionGroup/);
    assert.match(script, /session_group:/);
  });

  void it('rejects refresh grace replay if the session created by the original rotation is gone', async () => {
    let script = '';
    const store = new AuthSessionStore({
      getClient: () => ({
        eval: async (lua: string) => {
          script = lua;
          return 0;
        },
      }),
    } as any);

    assert.equal(
      await store.validateAndRotateRefreshToken('user-1', 'old-jti', 'replay-jti'),
      false,
    );
    assert.match(script, /DEL', rotatedKey/);
    assert.match(script, /EXISTS', 'auth:session:'/);
  });

  void it('atomically clears a revoked session and its predecessor grace mapping', async () => {
    let script = '';
    let keys: unknown[] = [];
    const store = new AuthSessionStore({
      getClient: () => ({
        eval: async (lua: string, keyCount: number, ...values: unknown[]) => {
          script = lua;
          keys = values.slice(0, keyCount);
          return 1;
        },
      }),
    } as any);

    await store.revokeSession('user-1', 'new-jti');

    assert.match(script, /DEL', KEYS\[1\], KEYS\[3\], KEYS\[5\]/);
    assert.match(script, /previousJti/);
    assert.deepEqual(keys, [
      'auth:session:user-1:new-jti',
      'auth:user_sessions:user-1',
      'auth:session:rotated:user-1:new-jti',
      'auth:user_rotated:user-1',
      'auth:session:prev:user-1:new-jti',
    ]);
  });

  void it('writes the global revocation timestamp while clearing active and rotated indexes', async () => {
    let script = '';
    let keys: unknown[] = [];
    let args: unknown[] = [];
    const store = new AuthSessionStore({
      getClient: () => ({
        eval: async (lua: string, keyCount: number, ...values: unknown[]) => {
          script = lua;
          keys = values.slice(0, keyCount);
          args = values.slice(keyCount);
          return 1;
        },
      }),
    } as any);

    await store.revokeAllUserSessions('user-1');

    assert.match(script, /SMEMBERS/);
    assert.match(script, /auth:session:rotated:/);
    assert.match(script, /auth:session_group:/);
    assert.match(script, /SET', KEYS\[4\], revokedBefore, 'EX'/);
    assert.deepEqual(keys, [
      'auth:user_sessions:user-1',
      'auth:user_rotated:user-1',
      'refresh:user-1',
      'auth:revoked_before:user-1',
      'auth:user_groups:user-1',
    ]);
    assert.equal(args[0], 'user-1');
    assert.equal(args[2], String(AuthSessionStore.REFRESH_TTL));
    assert.match(String(args[1]), /^\d+$/);
  });

  void it('validates access sessions against revocation markers and active rotation targets', async () => {
    const scriptResults: unknown[] = [
      ['100', 1, 0],
      ['100', 0, 0],
    ];
    let evalCount = 0;
    const store = new AuthSessionStore({
      getClient: () => ({
        eval: async () => scriptResults[evalCount++],
        get: async () => '100',
      }),
    } as any);

    assert.equal(await store.isAccessSessionValid('user-1', 'new-jti', 100), true);
    assert.equal(await store.isAccessSessionValid('user-1', 'old-jti', 100), false);
    assert.equal(await store.isAccessSessionValid('user-1', undefined, 100), false);
    assert.equal(await store.isAccessSessionValid('user-1', undefined, 101), true);
  });

  void it('creates session groups only for active sessions and revokes grouped sessions atomically', async () => {
    let ensureScript = '';
    let revokeScript = '';
    const store = new AuthSessionStore({
      getClient: () => ({
        eval: async (script: string) => {
          if (script.includes('revokedCount')) {
            revokeScript = script;
            return 2;
          }
          ensureScript = script;
          return 'browser-group';
        },
      }),
    } as any);

    assert.equal(
      await store.ensureSessionGroup('user-1', 'b2c-jti'),
      'browser-group',
    );
    assert.equal(
      await store.revokeSessionOrGroup('user-1', 'b2b-jti'),
      2,
    );
    assert.match(ensureScript, /EXISTS', KEYS\[1\]/);
    assert.match(ensureScript, /session_group:/);
    assert.match(revokeScript, /SMEMBERS/);
    assert.match(revokeScript, /SREM', KEYS\[5\]/);
  });

  void it('fails closed when Redis cannot validate an access session', async () => {
    const store = new AuthSessionStore({
      getClient: () => ({
        eval: async () => {
          throw new Error('Redis unavailable');
        },
        get: async () => {
          throw new Error('Redis unavailable');
        },
      }),
    } as any);

    assert.equal(await store.isAccessSessionValid('user-1', 'jti-1', 123), false);
    assert.equal(await store.isAccessSessionValid('user-1'), false);
  });
});
