import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';
import { validate } from 'class-validator';
import { AuthController } from './auth.controller.js';
import { AuthModule } from './auth.module.js';
import { ResetPasswordDto } from './dto/password.dto.js';
import { LogoutDto } from './dto/logout.dto.js';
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
    });
  });
  return service;
}

void describe('Auth hardening', () => {
  void it('exports one AuthSessionStore provider for guard consumers', async () => {
    const providers = Reflect.getMetadata('providers', AuthModule) as unknown[];
    const exports = Reflect.getMetadata('exports', AuthModule) as unknown[];

    assert.equal(providers.filter((provider) => provider === AuthSessionStore).length, 1);
    assert.ok(exports.includes(AuthSessionStore));
  });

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
      prisma: { user: { findFirst: async () => ({ email: 'budi@example.com' }) } },
    });

    await service.logout('user-1', 'b2c-storefront', 'all', 'session-1');

    assert.equal(revokedTrustedDevices, 1);
    assert.deepEqual(recordedDetails, {
      scope: 'all',
      app: 'b2c-storefront',
      revokedSession: true,
      revokedLinkedSessions: 0,
    });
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

    assert.deepEqual(calls[0], ['user-1', 'b2c-storefront', 'current', ['jti-1']]);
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
    ]);
    assert.deepEqual(result.data, {
      scope: 'current',
      revokedSession: true,
      revokedLinkedSessions: 1,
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

    assert.deepEqual(calls[0], ['user-1', 'b2c-storefront', 'all', []]);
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
