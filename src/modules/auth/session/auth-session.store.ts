import { Injectable, Logger } from '@nestjs/common';
import { RedisService } from '../../notification/service/redis.service.js';

export interface PreAuthSession {
  userId: string;
  passwordVerified: boolean;
}

export interface PendingRegistrationSession {
  name: string;
  email: string;
  passwordHash: string;
}

export interface LoginFailureResult {
  attempts: number;
  isLocked: boolean;
  remainingSeconds: number;
}

export interface RegisterRateLimitResult {
  allowed: boolean;
  remainingSeconds: number;
}

@Injectable()
export class AuthSessionStore {
  private readonly logger = new Logger(AuthSessionStore.name);
  public static readonly MAX_LOGIN_ATTEMPTS = 5;
  public static readonly ATTEMPT_TTL = 15 * 60; // 15 menit
  public static readonly LOCKOUT_TTL = 15 * 60; // 15 menit
  public static readonly REFRESH_TTL = 30 * 24 * 60 * 60; // 30 hari
  public static readonly PREAUTH_TTL = 300; // 5 menit
  public static readonly PENDING_REG_TTL = 600; // 10 menit
  public static readonly REGISTER_RATE_LIMIT_TTL = 60; // 60 detik
  public static readonly DEFAULT_MAX_REGISTER_PER_MINUTE = 5;
  public static readonly ROTATION_GRACE_TTL = 30; // 30 detik toleransi race condition multi-tab

  constructor(private readonly redis: RedisService) {}

  private attemptKey(email: string): string {
    return `auth:attempts:${email.toLowerCase().trim()}`;
  }

  private lockoutKey(email: string): string {
    return `auth:lockout:${email.toLowerCase().trim()}`;
  }

  private sessionKey(userId: string, jti: string): string {
    return `auth:session:${userId}:${jti}`;
  }

  private userSessionsKey(userId: string): string {
    return `auth:user_sessions:${userId}`;
  }

  private preAuthKey(email: string): string {
    return `preAuth:${email.toLowerCase().trim()}`;
  }

  private pendingRegKey(email: string): string {
    return `otp:reg:${email.toLowerCase().trim()}`;
  }

  private registerRateLimitKey(ip: string): string {
    return `ratelimit:register:ip:${ip.trim()}`;
  }

  async getLockoutTtl(email: string): Promise<number> {
    try {
      const ttl = await this.redis.ttl(this.lockoutKey(email));
      return ttl > 0 ? ttl : 0;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Failed to check lockout TTL for ${email}: ${message}`);
      return 0;
    }
  }

  async recordFailure(email: string): Promise<LoginFailureResult> {
    const key = this.attemptKey(email);
    const lockoutKey = this.lockoutKey(email);
    try {
      const client = this.redis.getClient();
      const count = await client.incr(key);
      if (count === 1) {
        await client.expire(key, AuthSessionStore.ATTEMPT_TTL);
      }

      if (count >= AuthSessionStore.MAX_LOGIN_ATTEMPTS) {
        await client.set(lockoutKey, '1', 'EX', AuthSessionStore.LOCKOUT_TTL);
        await client.del(key);
        return {
          attempts: count,
          isLocked: true,
          remainingSeconds: AuthSessionStore.LOCKOUT_TTL,
        };
      }

      return {
        attempts: count,
        isLocked: false,
        remainingSeconds: 0,
      };
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(`Failed to record login failure for ${email}: ${message}`);
      return {
        attempts: 1,
        isLocked: false,
        remainingSeconds: 0,
      };
    }
  }

  async clearFailures(email: string): Promise<void> {
    try {
      const client = this.redis.getClient();
      await client
        .pipeline()
        .del(this.attemptKey(email))
        .del(this.lockoutKey(email))
        .exec();
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Failed to clear login attempts for ${email}: ${message}`);
    }
  }

  async storeRefreshToken(
    userId: string,
    jti: string,
    ttlSeconds: number = AuthSessionStore.REFRESH_TTL,
  ): Promise<void> {
    try {
      const client = this.redis.getClient();
      const sKey = this.sessionKey(userId, jti);
      const uKey = this.userSessionsKey(userId);
      await client
        .pipeline()
        .set(sKey, '1', 'EX', ttlSeconds)
        .sadd(uKey, jti)
        .expire(uKey, ttlSeconds)
        .exec();
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(`Failed to store refresh token for user ${userId}: ${message}`);
    }
  }

  async hasActiveSession(userId: string, jti: string): Promise<boolean> {
    try {
      return (await this.redis.getClient().exists(this.sessionKey(userId, jti))) === 1;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(
        `Failed to verify active session ${jti} for user ${userId}: ${message}`,
      );
      return false;
    }
  }

  async validateAndRotateRefreshToken(
    userId: string,
    oldJti: string,
    newJti: string,
    ttlSeconds: number = AuthSessionStore.REFRESH_TTL,
  ): Promise<boolean> {
    try {
      const client = this.redis.getClient();
      const oldKey = this.sessionKey(userId, oldJti);
      const newKey = this.sessionKey(userId, newJti);
      const uKey = this.userSessionsKey(userId);
      const rotatedKey = `auth:session:rotated:${userId}:${oldJti}`;

      const exists = await client.exists(oldKey);
      if (!exists) {
        // Cek apakah oldJti ini baru saja dirotasi dalam toleransi grace period (30 detik)
        const recentlyRotated = await client.exists(rotatedKey);
        if (recentlyRotated) {
          await client
            .pipeline()
            .set(newKey, '1', 'EX', ttlSeconds)
            .sadd(uKey, newJti)
            .expire(uKey, ttlSeconds)
            .exec();
          this.logger.debug(
            `[TOKEN ROTATION GRACE] Token ${oldJti} diterima dalam grace period untuk user ${userId}; newJti=${newJti} disimpan.`,
          );
          return true;
        }

        // Token Theft Sejati: Reuse terdeteksi di luar grace period
        this.logger.warn(
          `[TOKEN THEFT DETECTION] Old refresh token jti=${oldJti} for user=${userId} was already revoked or reused outside grace period. Revoking all sessions.`,
        );
        await this.revokeAllUserSessions(userId);
        return false;
      }

      await client
        .pipeline()
        .del(oldKey)
        .set(rotatedKey, newJti, 'EX', AuthSessionStore.ROTATION_GRACE_TTL)
        .srem(uKey, oldJti)
        .set(newKey, '1', 'EX', ttlSeconds)
        .sadd(uKey, newJti)
        .expire(uKey, ttlSeconds)
        .exec();

      return true;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(`Failed to rotate refresh token for user ${userId}: ${message}`);
      return false;
    }
  }

  async revokeSession(userId: string, jti: string): Promise<void> {
    try {
      const client = this.redis.getClient();
      await client
        .pipeline()
        .del(this.sessionKey(userId, jti))
        .srem(this.userSessionsKey(userId), jti)
        .exec();
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Failed to revoke session ${jti} for user ${userId}: ${message}`);
    }
  }

  async revokeAllUserSessions(userId: string): Promise<void> {
    try {
      const client = this.redis.getClient();
      const uKey = this.userSessionsKey(userId);
      const jtis = await client.smembers(uKey);
      const pipeline = client.pipeline();
      for (const jti of jtis) {
        pipeline.del(this.sessionKey(userId, jti));
      }
      pipeline.del(uKey);
      pipeline.del(`refresh:${userId}`);
      await pipeline.exec();
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(`Failed to revoke all sessions for user ${userId}: ${message}`);
    }
  }

  async setPreAuth(
    email: string,
    payload: PreAuthSession,
    ttlSeconds: number = AuthSessionStore.PREAUTH_TTL,
  ): Promise<void> {
    try {
      await this.redis.set(this.preAuthKey(email), JSON.stringify(payload), ttlSeconds);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(`Failed to set preAuth for ${email}: ${message}`);
    }
  }

  async getPreAuth(email: string): Promise<PreAuthSession | null> {
    try {
      const raw = await this.redis.get(this.preAuthKey(email));
      if (!raw) return null;
      return JSON.parse(raw) as PreAuthSession;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Failed to parse preAuth for ${email}: ${message}`);
      return null;
    }
  }

  async clearPreAuth(email: string): Promise<void> {
    try {
      await this.redis.del(this.preAuthKey(email));
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Failed to clear preAuth for ${email}: ${message}`);
    }
  }

  // ==========================================
  // Registration Rate Limiting & Pending State
  // ==========================================

  async checkRegisterRateLimit(
    ipAddress?: string,
    maxRequests: number = AuthSessionStore.DEFAULT_MAX_REGISTER_PER_MINUTE,
  ): Promise<RegisterRateLimitResult> {
    const rawIp = ipAddress?.trim();
    if (!rawIp || rawIp === 'unknown' || rawIp === '127.0.0.1' || rawIp === '::1') {
      return { allowed: true, remainingSeconds: 0 };
    }

    const key = this.registerRateLimitKey(rawIp);
    try {
      const client = this.redis.getClient();
      const count = await client.incr(key);
      if (count === 1) {
        await client.expire(key, AuthSessionStore.REGISTER_RATE_LIMIT_TTL);
      }

      if (count > maxRequests) {
        const ttl = await this.redis.ttl(key);
        return {
          allowed: false,
          remainingSeconds: ttl > 0 ? ttl : AuthSessionStore.REGISTER_RATE_LIMIT_TTL,
        };
      }

      return { allowed: true, remainingSeconds: 0 };
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(`Failed to check register rate limit for IP ${rawIp}: ${message}`);
      return { allowed: true, remainingSeconds: 0 };
    }
  }

  async setPendingRegistration(
    email: string,
    payload: PendingRegistrationSession,
    ttlSeconds: number = AuthSessionStore.PENDING_REG_TTL,
  ): Promise<void> {
    const key = this.pendingRegKey(email);
    try {
      await this.redis.set(key, JSON.stringify(payload), ttlSeconds);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(`Failed to set pending registration for ${email}: ${message}`);
    }
  }

  async getPendingRegistration(email: string): Promise<PendingRegistrationSession | null> {
    const key = this.pendingRegKey(email);
    try {
      const raw = await this.redis.get(key);
      if (!raw) return null;
      return JSON.parse(raw) as PendingRegistrationSession;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Failed to parse pending registration for ${email}: ${message}`);
      return null;
    }
  }

  async refreshPendingRegistrationTtl(
    email: string,
    ttlSeconds: number = AuthSessionStore.PENDING_REG_TTL,
  ): Promise<void> {
    const key = this.pendingRegKey(email);
    try {
      const client = this.redis.getClient();
      await client.expire(key, ttlSeconds);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Failed to refresh pending registration TTL for ${email}: ${message}`);
    }
  }

  async clearPendingRegistration(email: string): Promise<void> {
    const key = this.pendingRegKey(email);
    try {
      await this.redis.del(key);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Failed to clear pending registration for ${email}: ${message}`);
    }
  }
}
