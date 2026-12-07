import {
  CanActivate,
  ExecutionContext,
  Inject,
  Injectable,
  Logger,
  Optional,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { TooManyRequestsAppException } from '../exceptions/app.exception.js';
import { ErrorCode } from '../exceptions/error-codes.js';
import { resolveTrustedClientIp } from '../http/client-ip.util.js';
import { RedisService } from '../../modules/notification/service/redis.service.js';

export type ApiRateLimitTier =
  | 'auth_sensitive'
  | 'transactional_write'
  | 'mutation'
  | 'public_read';

export const RATE_LIMIT_TIER_KEY = 'larisin:rate_limit_tier';
export const SKIP_RATE_LIMIT_KEY = 'larisin:skip_rate_limit';

export const RateLimitTier = (tier: ApiRateLimitTier) =>
  SetMetadata(RATE_LIMIT_TIER_KEY, tier);
export const SkipRateLimit = () => SetMetadata(SKIP_RATE_LIMIT_KEY, true);

interface MemoryCounter {
  count: number;
  expiresAt: number;
}

const FALLBACK_MAX_KEYS = 20_000;

function parseEnvInt(
  env: Record<string, string | undefined>,
  key: string,
  fallback: number,
): number {
  const raw = env[key];
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function classifyApiRateLimitTier(
  method: string,
  rawUrl: string,
): ApiRateLimitTier | 'skip' {
  const upperMethod = (method || 'GET').toUpperCase();
  const path = (rawUrl || '/').split('?')[0].toLowerCase();

  if (upperMethod === 'OPTIONS') return 'skip';
  if (
    path === '/health' ||
    path === '/api/v1/health' ||
    path === '/metrics' ||
    path === '/api/v1/metrics'
  ) {
    return 'skip';
  }

  // Tier 1: Sensitive authentication & credential endpoints (anti-credential-stuffing / OTP spray)
  if (
    path.includes('/auth/login') ||
    path.includes('/auth/register') ||
    path.includes('/auth/forgot-password') ||
    path.includes('/auth/reset-password') ||
    path.includes('/auth/verify-otp') ||
    path.includes('/auth/send-otp') ||
    path.includes('/auth/resend-otp') ||
    path.includes('/auth/refresh') ||
    path.includes('/auth/sso-handoff') ||
    path.includes('/auth/sso-verify') ||
    path.includes('/auth/change-password') ||
    path.includes('/auth/step-up') ||
    path.includes('/auth/request-login-otp') ||
    path.includes('/auth/verify-login-otp') ||
    path.includes('/auth/resend-login-otp') ||
    path.includes('/auth/password')
  ) {
    return 'auth_sensitive';
  }

  const isWriteMethod =
    upperMethod === 'POST' ||
    upperMethod === 'PUT' ||
    upperMethod === 'PATCH' ||
    upperMethod === 'DELETE';

  // Tier 2: High-value transactional / promo / financial writes (anti-voucher-farming & stock hoarding)
  if (
    isWriteMethod &&
    (path.includes('/vouchers') ||
      path.includes('/promos') ||
      path.includes('/orders') ||
      path.includes('/checkout') ||
      path.includes('/payments') ||
      path.includes('/withdrawals') ||
      path.includes('/vendors/register'))
  ) {
    return 'transactional_write';
  }

  // Tier 3: General state-changing mutations (cart, wishlist, reviews, profile, chat)
  if (isWriteMethod) {
    return 'mutation';
  }

  // Tier 4: Public & authenticated reads (catalog, search, product detail, order listing)
  return 'public_read';
}

/**
 * Global Tiered Distributed Rate Limiting Guard (2026 Industry Standard)
 *
 * - Primary store: Redis atomic INCR/EXPIRE shared across all backend instances.
 * - Fallback store: Bounded FIFO in-memory window (never fails open when Redis restarts).
 * - Never trusts unverified cookies or leftmost X-Forwarded-For headers.
 * - Attaches X-RateLimit-Limit / Remaining / Reset headers & triggers RFC 9110 Retry-After on 429.
 */
@Injectable()
export class ApiRateLimitGuard implements CanActivate {
  private readonly logger = new Logger(ApiRateLimitGuard.name);
  private readonly fallbackBuckets = new Map<string, MemoryCounter>();

  constructor(
    private readonly reflector: Reflector,
    @Optional()
    @Inject(RedisService)
    private readonly redisService?: RedisService,
  ) {}

  private getTierLimit(tier: ApiRateLimitTier): number {
    const env = process.env;
    switch (tier) {
      case 'auth_sensitive':
        return parseEnvInt(env, 'API_RATE_LIMIT_AUTH_MAX', 25);
      case 'transactional_write':
        return parseEnvInt(env, 'API_RATE_LIMIT_TRANSACTIONAL_MAX', 30);
      case 'mutation':
        return parseEnvInt(env, 'API_RATE_LIMIT_MUTATION_MAX', 90);
      case 'public_read':
      default:
        return parseEnvInt(env, 'API_RATE_LIMIT_PUBLIC_READ_MAX', 240);
    }
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') {
      return true;
    }

    if (process.env.API_RATE_LIMIT_ENABLED === 'false') {
      return true;
    }

    const skip = this.reflector.getAllAndOverride<boolean>(SKIP_RATE_LIMIT_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (skip) {
      return true;
    }

    const http = context.switchToHttp();
    const request = http.getRequest<FastifyRequest & { user?: { sub?: string; id?: string } }>();
    const reply = http.getResponse<FastifyReply>();

    const explicitTier = this.reflector.getAllAndOverride<ApiRateLimitTier | undefined>(
      RATE_LIMIT_TIER_KEY,
      [context.getHandler(), context.getClass()],
    );

    const tier =
      explicitTier ?? classifyApiRateLimitTier(request.method, request.url);
    if (tier === 'skip') {
      return true;
    }

    const windowSec = parseEnvInt(process.env, 'API_RATE_LIMIT_WINDOW_SEC', 60);
    const limit = this.getTierLimit(tier);
    const clientIp = resolveTrustedClientIp(request);

    // Note: Global APP_GUARD runs before route JwtAuthGuard, so request.user is only present
    // if populated upstream; primary distributed guard is strictly bound to trusted client IP
    // (never unverified cookies!).
    const verifiedUserId = request.user?.sub || request.user?.id;
    const key = verifiedUserId
      ? `ratelimit:api:${tier}:u:${verifiedUserId}:${clientIp}`
      : `ratelimit:api:${tier}:ip:${clientIp}`;

    const result = await this.consumeQuota(key, limit, windowSec);

    if (reply && typeof reply.header === 'function') {
      reply.header('X-RateLimit-Limit', String(limit));
      reply.header('X-RateLimit-Remaining', String(result.remaining));
      reply.header('X-RateLimit-Reset', String(result.resetAtSec));
    }

    if (!result.allowed) {
      if (reply && typeof reply.header === 'function') {
        reply.header('Retry-After', String(result.retryAfterSeconds));
      }
      throw new TooManyRequestsAppException(
        `Terlalu banyak permintaan. Silakan coba lagi dalam ${result.retryAfterSeconds} detik.`,
        ErrorCode.RATE_LIMIT_EXCEEDED,
        {
          retryAfterSeconds: result.retryAfterSeconds,
          tier,
        },
      );
    }

    return true;
  }

  private async consumeQuota(
    key: string,
    maxRequests: number,
    windowSec: number,
  ): Promise<{
    allowed: boolean;
    remaining: number;
    resetAtSec: number;
    retryAfterSeconds: number;
  }> {
    const nowSec = Math.floor(Date.now() / 1000);

    try {
      const client = this.redisService?.getClient();
      if (client && client.status === 'ready') {
        const count = await client.incr(key);
        if (count === 1) {
          await client.expire(key, windowSec);
        }
        const ttlRaw = await client.ttl(key);
        const ttl = ttlRaw > 0 ? ttlRaw : windowSec;
        const resetAtSec = nowSec + ttl;

        if (count > maxRequests) {
          return {
            allowed: false,
            remaining: 0,
            resetAtSec,
            retryAfterSeconds: Math.max(1, ttl),
          };
        }

        return {
          allowed: true,
          remaining: Math.max(0, maxRequests - count),
          resetAtSec,
          retryAfterSeconds: Math.max(1, ttl),
        };
      }
    } catch (error) {
      this.logger.warn(
        `Redis API rate limit unavailable, falling back to in-memory limiter: ${(error as Error)?.message}`,
      );
    }

    return this.consumeInMemory(key, maxRequests, windowSec);
  }

  private consumeInMemory(
    key: string,
    maxRequests: number,
    windowSec: number,
  ): {
    allowed: boolean;
    remaining: number;
    resetAtSec: number;
    retryAfterSeconds: number;
  } {
    const now = Date.now();
    const windowMs = windowSec * 1000;

    // Bounded FIFO eviction — NEVER calls .clear() so attackers cannot wipe global rate-limit state!
    if (this.fallbackBuckets.size >= FALLBACK_MAX_KEYS) {
      for (const [k, entry] of this.fallbackBuckets.entries()) {
        if (entry.expiresAt <= now) {
          this.fallbackBuckets.delete(k);
        }
      }
      if (this.fallbackBuckets.size >= FALLBACK_MAX_KEYS) {
        const evictCount = Math.max(1, Math.floor(FALLBACK_MAX_KEYS * 0.1));
        let evicted = 0;
        for (const k of this.fallbackBuckets.keys()) {
          this.fallbackBuckets.delete(k);
          evicted += 1;
          if (evicted >= evictCount) break;
        }
      }
    }

    const existing = this.fallbackBuckets.get(key);
    if (!existing || existing.expiresAt <= now) {
      const expiresAt = now + windowMs;
      this.fallbackBuckets.set(key, { count: 1, expiresAt });
      return {
        allowed: true,
        remaining: Math.max(0, maxRequests - 1),
        resetAtSec: Math.ceil(expiresAt / 1000),
        retryAfterSeconds: windowSec,
      };
    }

    existing.count += 1;
    const retryAfterSeconds = Math.max(
      1,
      Math.ceil((existing.expiresAt - now) / 1000),
    );
    const resetAtSec = Math.ceil(existing.expiresAt / 1000);

    if (existing.count > maxRequests) {
      return {
        allowed: false,
        remaining: 0,
        resetAtSec,
        retryAfterSeconds,
      };
    }

    return {
      allowed: true,
      remaining: Math.max(0, maxRequests - existing.count),
      resetAtSec,
      retryAfterSeconds,
    };
  }
}
