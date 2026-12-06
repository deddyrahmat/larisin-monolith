import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';
import { validate } from 'class-validator';
import { AuthController } from './auth.controller.js';
import { ResetPasswordDto } from './dto/password.dto.js';
import { AuthService } from './auth.service.js';
import { BruteForceProtectionService } from './service/brute-force-protection.service.js';
import { RegisterDto } from './dto/register.dto.js';
import { RegisterService } from './service/register.service.js';
import { AuthSessionStore } from './session/auth-session.store.js';

function createAuthService(overrides: Record<string, unknown> = {}): AuthService {
  const service = Object.create(AuthService.prototype) as AuthService;
  Object.assign(service, {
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
      del: async () => undefined,
      getClient: () => ({ del: async () => 0 }),
    },
    otpService: {
      sendOtp: async () => undefined,
      resendOtp: async () => undefined,
      verifyOtp: async () => undefined,
    },
    config: { get: () => 'test-salt' },
    sessionStore: { clearPreAuth: async () => undefined },
    tokenService: {
      revokeAllSessions: async () => undefined,
      revokeSession: async () => undefined,
    },
    securityAuditService: { recordEvent: async () => undefined },
    ...overrides,
  });
  return service;
}

void describe('Auth hardening', () => {
  void it('uses the same generic response for registered and unknown reset emails', async () => {
    let activeUser: unknown = null;
    const messages: string[] = [];
    const service = createAuthService({
      prisma: {
        user: {
          findUnique: async () => activeUser,
        },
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
  });

  void it('sets the same cooldown and response for a missing email on reset OTP resend', async () => {
    const stored: unknown[][] = [];
    const service = createAuthService({
      prisma: { user: { findUnique: async () => null } },
      redis: {
        get: async () => null,
        ttl: async () => -2,
        set: async (...args: unknown[]) => stored.push(args),
      },
    });

    const result = await service.resendResetPasswordOtp({ email: 'missing@example.com' } as any);

    assert.match(result.message, /Jika alamat email Anda terdaftar/);
    assert.ok(stored.some(([key, , ttl]) => key === 'otp:cooldown:missing@example.com' && ttl === 60));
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
        revokeSession: async () => {
          revokeCurrentCalls += 1;
        },
      },
      prisma: { user: { findFirst: async () => null } },
    });

    await service.logout('user-1', 'b2c-storefront', 'current');

    assert.equal(revokeAllCalls, 0);
    assert.equal(revokeCurrentCalls, 0);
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
        logout: async (...args: unknown[]) => calls.push(args),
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

    assert.deepEqual(calls[0], ['user-1', 'b2c-storefront', 'current', 'jti-1']);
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

    await controller.logout(
      { headers: { 'x-client-app': 'b2c-storefront' }, cookies: {} } as any,
      {} as any,
      undefined,
      { scope: 'all', refreshToken: 'revoked-refresh-token' },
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

    assert.deepEqual(calls[0], ['user-1', 'b2c-storefront', 'all', undefined]);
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
    const commands: unknown[][] = [];
    const pipeline = {
      set: (...args: unknown[]) => {
        commands.push(['set', ...args]);
        return pipeline;
      },
      sadd: (...args: unknown[]) => {
        commands.push(['sadd', ...args]);
        return pipeline;
      },
      expire: (...args: unknown[]) => {
        commands.push(['expire', ...args]);
        return pipeline;
      },
      exec: async () => [],
    };
    const client = {
      exists: async (key: string) => (key.includes(':rotated:') ? 1 : 0),
      pipeline: () => pipeline,
    };
    const store = new AuthSessionStore({
      getClient: () => client,
    } as any);

    assert.equal(
      await store.validateAndRotateRefreshToken('user-1', 'old-jti', 'new-jti'),
      true,
    );
    assert.ok(
      commands.some(
        (command) =>
          command[0] === 'set' && String(command[1]).endsWith(':new-jti'),
      ),
    );
    assert.ok(commands.some((command) => command[0] === 'sadd' && command[2] === 'new-jti'));
  });
});
