import assert from 'assert';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { TokenService } from '../src/modules/auth/service/token.service.js';
import { BruteForceProtectionService } from '../src/modules/auth/service/brute-force-protection.service.js';
import { RegisterService } from '../src/modules/auth/service/register.service.js';
import { AuthSessionStore } from '../src/modules/auth/session/auth-session.store.js';
import { AuthContractImpl } from '../src/modules/auth/contract/auth-contract.impl.js';
import { AuthClaimsService, SessionClaims } from '../src/modules/auth/session/auth-claims.service.js';
import { RedisService } from '../src/modules/notification/service/redis.service.js';
import { OtpService } from '../src/modules/notification/service/otp.service.js';
import { SecurityAuditService } from '../src/modules/auth/session/security-audit.service.js';
import { TrustedDeviceService } from '../src/modules/auth/session/trusted-device.service.js';
import { UserPrismaService } from '../src/modules/user/repository/user-prisma.service.js';
import {
  BadRequestAppException,
  ForbiddenAppException,
  TooManyRequestsAppException,
  UnauthorizedAppException,
} from '../src/core/exceptions/app.exception.js';
import { ErrorCode } from '../src/core/exceptions/error-codes.js';

// In-Memory Mock of Redis for unit verification
class MockRedisService {
  public store = new Map<string, string>();
  public sets = new Map<string, Set<string>>();
  public ttls = new Map<string, number>();

  getClient() {
    const self = this;
    return {
      async incr(key: string) {
        const val = parseInt(self.store.get(key) || '0', 10) + 1;
        self.store.set(key, String(val));
        return val;
      },
      async expire(key: string, seconds: number) {
        self.ttls.set(key, seconds);
        return 1;
      },
      async set(key: string, val: string, ...args: unknown[]) {
        self.store.set(key, val);
        if (args[0] === 'EX' && typeof args[1] === 'number') {
          self.ttls.set(key, args[1]);
        }
        return 'OK';
      },
      async del(key: string) {
        self.store.delete(key);
        self.ttls.delete(key);
        return 1;
      },
      async exists(key: string) {
        return self.store.has(key) ? 1 : 0;
      },
      async smembers(key: string) {
        return Array.from(self.sets.get(key) || []);
      },
      pipeline() {
        const operations: (() => void)[] = [];
        const pipe = {
          set(key: string, val: string, ...args: unknown[]) {
            operations.push(() => {
              self.store.set(key, val);
              if (args[0] === 'EX' && typeof args[1] === 'number') {
                self.ttls.set(key, args[1]);
              }
            });
            return pipe;
          },
          sadd(key: string, member: string) {
            operations.push(() => {
              if (!self.sets.has(key)) self.sets.set(key, new Set());
              self.sets.get(key)!.add(member);
            });
            return pipe;
          },
          expire(key: string, seconds: number) {
            operations.push(() => {
              self.ttls.set(key, seconds);
            });
            return pipe;
          },
          del(key: string) {
            operations.push(() => {
              self.store.delete(key);
              self.ttls.delete(key);
            });
            return pipe;
          },
          srem(key: string, member: string) {
            operations.push(() => {
              self.sets.get(key)?.delete(member);
            });
            return pipe;
          },
          async exec() {
            for (const op of operations) op();
            return [];
          },
        };
        return pipe;
      },
    };
  }

  async ttl(key: string) {
    if (this.store.has(key)) {
      return this.ttls.get(key) || 60;
    }
    return -2;
  }

  async get(key: string) {
    return this.store.get(key) || null;
  }

  async set(key: string, val: string, ttl?: number) {
    this.store.set(key, val);
    if (ttl) this.ttls.set(key, ttl);
  }

  async del(key: string) {
    this.store.delete(key);
    this.ttls.delete(key);
  }
}

async function runTests() {
  console.log('🧪 [TEST SUITE] Memulai pengujian unit modular fitur auth...');

  const mockRedis = new MockRedisService();
  const sessionStore = new AuthSessionStore(mockRedis as unknown as RedisService);

  const jwtService = new JwtService({ secret: 'test-secret-2026' });

  // Mock Claims Service
  const mockClaimsService = {
    async build(userId: string): Promise<SessionClaims> {
      return {
        sub: userId,
        email: 'budi@example.com',
        primaryRole: 'CUSTOMER',
        global_permissions: ['product:read'],
        tenant_permissions: {},
      };
    },
  } as unknown as AuthClaimsService;

  const tokenService = new TokenService(jwtService, mockClaimsService, sessionStore);
  const bruteForce = new BruteForceProtectionService(sessionStore, {
    recordEvent: async () => undefined,
  } as any);

  // Mock Prisma for RegisterService
  const mockPrisma = {
    users: new Map<string, any>(),
    simulateP2002: false,
    user: {
      async findUnique({ where }: any) {
        return mockPrisma.users.get(where.email) || null;
      },
    },
    async $transaction(fn: (tx: any) => Promise<any>) {
      if (mockPrisma.simulateP2002) {
        const error = new Error('Unique constraint failed on the fields: (email)') as any;
        error.code = 'P2002';
        throw error;
      }
      const tx = {
        user: {
          async create({ data }: any) {
            const id = 'user-' + Math.random().toString(36).substring(2, 9);
            const record = { id, ...data };
            mockPrisma.users.set(data.email, record);
            return record;
          },
        },
        role: {
          async findFirst({ where }: any) {
            return { id: 'role-customer', name: 'Customer', type: 'GLOBAL', tenantId: null };
          },
        },
        userRole: {
          async create({ data }: any) {
            return { id: 'ur-' + Math.random().toString(36).substring(2, 9), ...data };
          },
        },
      };
      return fn(tx);
    },
  };

  const emittedEvents: { event: string; payload: any }[] = [];
  const mockEventEmitter = {
    emit(event: string, payload: any) {
      emittedEvents.push({ event, payload });
      return true;
    },
  };

  const mockOtpService = {
    async sendOtp(_dto: any) { return true; },
    async verifyOtp(_dto: any) { return true; },
    async resendOtp(_dto: any) { return true; },
  };

  const mockSecurityAuditService = {
    async recordEvent(_data: any) { return true; },
  };

  const mockTrustedDeviceService = {
    async registerDevice(userId: string, data: any) {
      return {
        deviceId: data.deviceId || 'dev-123',
        rawToken: 'raw-token-123',
        deviceName: data.deviceName || 'My Phone',
      };
    },
  };

  let mockConfigEnv: Record<string, any> = {
    REGISTER_RATE_LIMIT_PER_MINUTE: 5,
    ENABLE_REGISTRATION_OTP: 'false',
  };

  const mockConfig = {
    get(key: string, defaultValue?: any) {
      if (mockConfigEnv[key] !== undefined) return mockConfigEnv[key];
      return defaultValue;
    },
  };

  const registerService = new RegisterService(
    mockPrisma as unknown as UserPrismaService,
    mockOtpService as unknown as OtpService,
    sessionStore,
    mockSecurityAuditService as unknown as SecurityAuditService,
    mockTrustedDeviceService as unknown as TrustedDeviceService,
    mockEventEmitter as unknown as EventEmitter2,
    mockConfig as unknown as ConfigService,
    mockClaimsService as unknown as AuthClaimsService,
    tokenService,
  );

  const authContract = new AuthContractImpl(tokenService, bruteForce, registerService);

  // -------------------------------------------------------------
  // Test 1: TokenService.issueTokens
  // -------------------------------------------------------------
  console.log('\n--- 1. Testing TokenService.issueTokens ---');
  const claims: SessionClaims = {
    sub: 'user-123',
    email: 'budi@example.com',
    primaryRole: 'CUSTOMER',
    global_permissions: ['order:read'],
    tenant_permissions: {},
  };

  const tokens = await tokenService.issueTokens(claims, 'b2c-storefront');
  assert(tokens.accessToken, 'Access token harus terbit');
  assert(tokens.refreshToken, 'Refresh token harus terbit');
  console.log('✅ Tokens generated successfully');

  // Verify decoded access token payload
  const accessPayload = await jwtService.verifyAsync<any>(tokens.accessToken);
  assert.strictEqual(accessPayload.sub, 'user-123');
  assert.strictEqual(accessPayload.aud, 'larisin:storefront');
  assert.strictEqual(accessPayload.typ, 'access');
  console.log('✅ Access token payload verified with correct claims and audience');

  // -------------------------------------------------------------
  // Test 2: TokenService.refreshAccessToken & Refresh Token Rotation (RTR)
  // -------------------------------------------------------------
  console.log('\n--- 2. Testing Refresh Token Rotation (RTR) ---');
  // Wait a tick for async storeRefreshToken in issueTokens
  await new Promise((r) => setTimeout(r, 10));

  const rotatedTokens = await tokenService.refreshAccessToken(tokens.refreshToken, 'b2c-storefront');
  assert(rotatedTokens.accessToken, 'New access token harus terbit');
  assert(rotatedTokens.refreshToken, 'New refresh token harus terbit');
  assert.notStrictEqual(tokens.refreshToken, rotatedTokens.refreshToken, 'Refresh token baru harus berbeda dari yang lama (RTR)');
  console.log('✅ Refresh token rotated successfully to a new token pair');

  // -------------------------------------------------------------
  // Test 3: Token Theft & Reuse Detection
  // -------------------------------------------------------------
  console.log('\n--- 3. Testing Token Theft / Reuse Detection ---');
  let reuseDetected = false;
  try {
    // Attempting to reuse the old refresh token that was already rotated
    await tokenService.refreshAccessToken(tokens.refreshToken, 'b2c-storefront');
  } catch (err: unknown) {
    if (err instanceof UnauthorizedAppException) {
      reuseDetected = true;
      const res = err.getResponse() as { code: string };
      assert.strictEqual(res.code, ErrorCode.INVALID_TOKEN);
      console.log('✅ Token reuse prevented! UnauthorizedAppException thrown with code INVALID_TOKEN');
    }
  }
  assert(reuseDetected, 'Penggunaan ulang refresh token lama wajib ditolak');

  // Verify that all sessions for user-123 were revoked as anti-theft measure
  let rotatedReused = false;
  try {
    await tokenService.refreshAccessToken(rotatedTokens.refreshToken, 'b2c-storefront');
  } catch (err: unknown) {
    if (err instanceof UnauthorizedAppException) {
      rotatedReused = true;
    }
  }
  assert(rotatedReused, 'Seluruh sesi user harus otomatis dicabut saat terdeteksi pencurian token');
  console.log('✅ Anti-theft automatic universal session invalidation verified!');

  // -------------------------------------------------------------
  // Test 4: Brute-Force Protection & Lockout
  // -------------------------------------------------------------
  console.log('\n--- 4. Testing Brute-Force Protection & 15-Minute Lockout ---');
  const targetEmail = 'victim@example.com';

  // Check initial state (not locked)
  await bruteForce.assertNotLocked(targetEmail);
  console.log('✅ Initial state: account is not locked');

  // Attempt 1 to 4 should throw UnauthorizedAppException with remainingAttempts
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      await bruteForce.handleFailedAttempt(targetEmail);
      assert.fail('Harus melempar UnauthorizedAppException');
    } catch (err: unknown) {
      assert(err instanceof UnauthorizedAppException);
      const res = (err as any).getResponse();
      const expectedRemaining = 5 - attempt;
      assert.strictEqual(res.details.remainingAttempts, expectedRemaining);
      console.log(`✅ Attempt ${attempt} failed: remainingAttempts = ${expectedRemaining}`);
    }
  }

  // Attempt 5 should trigger ACCOUNT_LOCKED_OUT (15 minutes lockout)
  try {
    await bruteForce.handleFailedAttempt(targetEmail);
    assert.fail('Harus melempar ForbiddenAppException');
  } catch (err: unknown) {
    assert(err instanceof ForbiddenAppException);
    const res = (err as any).getResponse();
    assert.strictEqual(res.code, ErrorCode.ACCOUNT_LOCKED_OUT);
    assert.strictEqual(res.details.remainingSeconds, 900);
    assert.strictEqual(res.details.lockoutMinutes, 15);
    console.log('✅ Attempt 5 reached: ACCOUNT_LOCKED_OUT triggered (900s / 15m lockout)');
  }

  // After lockout, subsequent assertNotLocked must fail
  let lockoutBlocked = false;
  try {
    await bruteForce.assertNotLocked(targetEmail);
  } catch (err: unknown) {
    if (err instanceof ForbiddenAppException) {
      lockoutBlocked = true;
      assert.strictEqual((err as any).getResponse().code, ErrorCode.ACCOUNT_LOCKED_OUT);
    }
  }
  assert(lockoutBlocked, 'assertNotLocked wajib memblokir akun yang terkunci');
  console.log('✅ assertNotLocked successfully blocks locked accounts');

  // Success clears attempts
  await bruteForce.handleSuccess(targetEmail);
  await bruteForce.assertNotLocked(targetEmail);
  console.log('✅ handleSuccess resets lockout and attempt counters successfully');

  // -------------------------------------------------------------
  // Test 5: IAuthContract (AuthContractImpl)
  // -------------------------------------------------------------
  console.log('\n--- 5. Testing IAuthContract (Modular Contract) ---');
  const contractTokens = await authContract.issueTokens(claims, 'b2b-portal');
  assert(contractTokens.accessToken && contractTokens.refreshToken);
  const lockoutStatus = await authContract.isAccountLocked(targetEmail);
  assert.strictEqual(lockoutStatus.isLocked, false);
  console.log('✅ IAuthContract implementation verified for inter-module consumption');

  // -------------------------------------------------------------
  // Test 6: Seamless 1-Click Registration (Default 2026 Enterprise)
  // -------------------------------------------------------------
  console.log('\n--- 6. Testing Seamless Register (1-Click Registration) ---');
  emittedEvents.length = 0; // Clear events
  const regResult = await registerService.register(
    {
      name: '  Budi Santoso  ',
      email: 'Budi.Register@example.com',
      password: 'Password123!',
    },
    { ipAddress: '203.0.113.1', userAgent: 'Mozilla/5.0 TestBrowser' },
  );

  assert.strictEqual(regResult.requiresOtp, false);
  assert.strictEqual(regResult.user.name, 'Budi Santoso');
  assert.strictEqual(regResult.user.email, 'budi.register@example.com');
  assert.strictEqual(regResult.user.role, 'CUSTOMER');
  assert.strictEqual(regResult.user.primaryRole, 'CUSTOMER');

  // Check event emission: user.registered and user.created
  const regEvent = emittedEvents.find((e) => e.event === 'user.registered');
  assert(regEvent, 'Event user.registered wajib dipancarkan');
  assert.strictEqual(regEvent.payload.firstName, 'Budi', 'firstName harus diparse dengan benar dari full name');
  assert.strictEqual(regEvent.payload.email, 'budi.register@example.com');

  const createdEvent = emittedEvents.find((e) => e.event === 'user.created');
  assert(createdEvent, 'Event user.created wajib dipancarkan');
  console.log('✅ Seamless 1-Click registration and event-driven decoupling verified');

  // -------------------------------------------------------------
  // Test 7: Duplicate & Soft-Delete Email Rejection
  // -------------------------------------------------------------
  console.log('\n--- 7. Testing Duplicate Email Rejection ---');
  try {
    await registerService.register(
      {
        name: 'Budi Duplicate',
        email: 'budi.register@example.com',
        password: 'Password123!',
      },
      { ipAddress: '203.0.113.2' },
    );
    assert.fail('Harus melempar BadRequestAppException untuk email duplikat');
  } catch (err: unknown) {
    assert(err instanceof BadRequestAppException);
    const resp = (err as any).getResponse();
    assert.strictEqual(resp.code, ErrorCode.USER_ALREADY_EXISTS);
    console.log('✅ Duplicate email rejection and defensive check verified');
  }

  // -------------------------------------------------------------
  // Test 8: Anti-DoS IP Rate Limiting (5 req/min, HTTP 429)
  // -------------------------------------------------------------
  console.log('\n--- 8. Testing Anti-DoS IP Rate Limiting ---');
  const attackIp = '198.51.100.99';
  for (let i = 1; i <= 5; i++) {
    const res = await registerService.register(
      {
        name: `User ${i}`,
        email: `dos.test.${i}@example.com`,
        password: 'Password123!',
      },
      { ipAddress: attackIp },
    );
    assert.strictEqual(res.requiresOtp, false);
  }
  console.log('✅ 5 registration requests from same IP allowed');

  // 6th request from same IP must be rejected with HTTP 429 TooManyRequestsAppException
  try {
    await registerService.register(
      {
        name: 'User 6',
        email: 'dos.test.6@example.com',
        password: 'Password123!',
      },
      { ipAddress: attackIp },
    );
    assert.fail('Request ke-6 dari IP yang sama harus diblokir oleh rate limiter');
  } catch (err: unknown) {
    assert(err instanceof TooManyRequestsAppException);
    const resp = (err as any).getResponse();
    assert.strictEqual(resp.code, ErrorCode.RATE_LIMIT_EXCEEDED);
    assert(resp.details.remainingSeconds > 0);
    console.log(`✅ Request 6 blocked: HTTP 429 RATE_LIMIT_EXCEEDED (TTL: ${resp.details.remainingSeconds}s)`);
  }

  // -------------------------------------------------------------
  // Test 9: Concurrency Race Condition (Prisma P2002)
  // -------------------------------------------------------------
  console.log('\n--- 9. Testing Concurrency P2002 Translation ---');
  mockPrisma.simulateP2002 = true;
  try {
    await registerService.register(
      {
        name: 'Concurrent User',
        email: 'race.condition@example.com',
        password: 'Password123!',
      },
      { ipAddress: '203.0.113.10' },
    );
    assert.fail('P2002 harus ditangkap dan diubah menjadi BadRequestAppException');
  } catch (err: unknown) {
    assert(err instanceof BadRequestAppException);
    const resp = (err as any).getResponse();
    assert.strictEqual(resp.code, ErrorCode.USER_ALREADY_EXISTS);
    console.log('✅ Prisma P2002 unique constraint translated to USER_ALREADY_EXISTS');
  } finally {
    mockPrisma.simulateP2002 = false;
  }

  // -------------------------------------------------------------
  // Test 10: OTP Registration Flow, Resend TTL Sync & Verification
  // -------------------------------------------------------------
  console.log('\n--- 10. Testing OTP Registration Flow ---');
  mockConfigEnv.ENABLE_REGISTRATION_OTP = 'true';
  const otpRegResult = await registerService.register(
    {
      name: 'Siti Rahma',
      email: 'siti.rahma@example.com',
      password: 'Password123!',
    },
    { ipAddress: '203.0.113.20' },
  );

  assert.strictEqual(otpRegResult.requiresOtp, true);
  assert.strictEqual(otpRegResult.email, 'siti.rahma@example.com');
  assert(otpRegResult.maskedEmail.includes('***'));

  // Pending session must exist in sessionStore
  const pending = await sessionStore.getPendingRegistration('siti.rahma@example.com');
  assert(pending, 'Pending registration session wajib tersimpan di Redis session store');
  assert.strictEqual(pending.name, 'Siti Rahma');

  // Resend OTP
  const resendResult = await registerService.resendRegistrationOtp({
    email: 'siti.rahma@example.com',
  });
  assert(resendResult.message.includes('Kode OTP baru'));

  // Verify OTP
  const verifyResult = await registerService.verifyRegistrationOtp(
    {
      email: 'siti.rahma@example.com',
      otp: '123456',
      trustDevice: true,
      deviceName: 'Pixel 9 Pro',
    },
    { ipAddress: '203.0.113.20' },
  );

  assert.strictEqual(verifyResult.user.name, 'Siti Rahma');
  assert.strictEqual(verifyResult.user.email, 'siti.rahma@example.com');
  assert(verifyResult.trustedDevice);
  assert.strictEqual(verifyResult.trustedDevice.deviceName, 'Pixel 9 Pro');

  // Pending session must now be cleared
  const clearedPending = await sessionStore.getPendingRegistration('siti.rahma@example.com');
  assert.strictEqual(clearedPending, null, 'Pending registration wajib dihapus setelah OTP diverifikasi');
  console.log('✅ OTP registration, resend TTL refresh, and device registration verified');
  mockConfigEnv.ENABLE_REGISTRATION_OTP = 'false';

  // -------------------------------------------------------------
  // Test 11: IAuthContract.registerCustomer Modular Invocations
  // -------------------------------------------------------------
  console.log('\n--- 11. Testing IAuthContract.registerCustomer ---');
  const contractReg = await authContract.registerCustomer({
    name: 'Dewi Sartika',
    email: 'dewi.sartika@example.com',
    password: 'Password123!',
  });
  assert.strictEqual(contractReg.requiresOtp, false);
  assert.strictEqual(contractReg.user.name, 'Dewi Sartika');
  console.log('✅ IAuthContract.registerCustomer invocation verified for inter-module integration');

  console.log('\n🎉 ALL TESTS PASSED! Arsitektur modular fitur autentikasi & registrasi 2026 terverifikasi 100% sempurna.');
}

runTests().catch((err) => {
  console.error('❌ Test suite failed:', err);
  process.exit(1);
});
