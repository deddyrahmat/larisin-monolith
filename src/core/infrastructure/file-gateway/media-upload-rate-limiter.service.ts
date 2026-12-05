import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { TooManyRequestsAppException } from '../../exceptions/app.exception.js';
import { ErrorCode } from '../../exceptions/error-codes.js';
import { RedisService } from '../../../modules/notification/service/redis.service.js';

export const UPLOAD_RATE_LIMIT_MAX = 15;
export const PRODUCT_MEDIA_UPLOAD_RATE_LIMIT_MAX = 30;
export const UPLOAD_RATE_LIMIT_WINDOW_SEC = 60;
const FALLBACK_MAX_KEYS = 10_000;

export type MediaUploadRateLimitScope = 'default' | 'product-catalog';

export interface MediaUploadRateLimitConfig {
  maxRequests: number;
  windowSec: number;
  keyPrefix: string;
}

interface MemoryWindowEntry {
  count: number;
  expiresAt: number;
}

function parseBoundedPositiveInt(
  raw: string | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  if (!raw || raw.trim() === '') return fallback;
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(parsed) || parsed < min) return fallback;
  return Math.min(parsed, max);
}

/**
 * Resolves effective media upload rate limit from environment variables with safe bounds:
 * - `MEDIA_UPLOAD_RATE_LIMIT_MAX` (default 15 req/window for general/avatar/kyc/banner uploads)
 * - `MEDIA_UPLOAD_RATE_LIMIT_PRODUCT_MAX` (default 30 req/window for bulk product gallery/variant uploads)
 * - `MEDIA_UPLOAD_RATE_LIMIT_WINDOW_SEC` (default 60 seconds)
 */
export function resolveMediaUploadRateLimitConfig(
  scope: MediaUploadRateLimitScope = 'default',
  env: NodeJS.ProcessEnv = process.env,
): MediaUploadRateLimitConfig {
  const windowSec = parseBoundedPositiveInt(
    env.MEDIA_UPLOAD_RATE_LIMIT_WINDOW_SEC,
    UPLOAD_RATE_LIMIT_WINDOW_SEC,
    5,
    3600,
  );

  if (scope === 'product-catalog') {
    return {
      maxRequests: parseBoundedPositiveInt(
        env.MEDIA_UPLOAD_RATE_LIMIT_PRODUCT_MAX,
        PRODUCT_MEDIA_UPLOAD_RATE_LIMIT_MAX,
        1,
        500,
      ),
      windowSec,
      keyPrefix: 'ratelimit:media-upload:product-catalog',
    };
  }

  return {
    maxRequests: parseBoundedPositiveInt(
      env.MEDIA_UPLOAD_RATE_LIMIT_MAX,
      UPLOAD_RATE_LIMIT_MAX,
      1,
      500,
    ),
    windowSec,
    keyPrefix: 'ratelimit:media-upload',
  };
}

/**
 * Shared per-user media upload rate limiter across all upload endpoints
 * (/media/upload/:context, /users/:userId/media/avatar, /vendors/*, /admin/banners/media, /products/:id/media/*).
 *
 * Uses Redis atomic INCR/EXPIRE as the distributed primary store and falls back
 * to a bounded in-memory window if Redis is temporarily unavailable so upload
 * endpoints never fail open against DoS/storage-flood attacks.
 */
@Injectable()
export class MediaUploadRateLimiter {
  private readonly logger = new Logger(MediaUploadRateLimiter.name);
  private readonly fallbackBuckets = new Map<string, MemoryWindowEntry>();

  constructor(
    @Optional()
    @Inject(RedisService)
    private readonly redisService?: RedisService,
  ) {}

  async enforce(
    userId: string,
    maxRequests?: number,
    windowSec?: number,
    scope: MediaUploadRateLimitScope = 'default',
  ): Promise<void> {
    const normalizedId = String(userId || 'anonymous').trim() || 'anonymous';
    const resolved = resolveMediaUploadRateLimitConfig(scope);
    const effectiveMax = maxRequests ?? resolved.maxRequests;
    const effectiveWindow = windowSec ?? resolved.windowSec;
    const bucketKey = `${resolved.keyPrefix}:${normalizedId}`;

    try {
      const client = this.redisService?.getClient();
      if (client && client.status === 'ready') {
        const count = await client.incr(bucketKey);
        if (count === 1) {
          await client.expire(bucketKey, effectiveWindow);
        }
        if (count > effectiveMax) {
          const ttl = await client.ttl(bucketKey);
          throw new TooManyRequestsAppException(
            'Terlalu banyak permintaan unggah file. Silakan tunggu beberapa saat.',
            ErrorCode.RATE_LIMIT_EXCEEDED,
            { retryAfterSeconds: ttl > 0 ? ttl : effectiveWindow },
          );
        }
        return;
      }
    } catch (error) {
      if (error instanceof TooManyRequestsAppException) {
        throw error;
      }
      this.logger.warn(
        `Redis upload rate limit unavailable, falling back to in-memory limiter: ${(error as Error)?.message}`,
      );
    }

    this.enforceInMemory(bucketKey, effectiveMax, effectiveWindow);
  }

  private enforceInMemory(
    bucketKey: string,
    maxRequests: number,
    windowSec: number,
  ): void {
    const now = Date.now();
    const windowMs = windowSec * 1000;

    if (this.fallbackBuckets.size >= FALLBACK_MAX_KEYS) {
      for (const [key, entry] of this.fallbackBuckets.entries()) {
        if (entry.expiresAt <= now) {
          this.fallbackBuckets.delete(key);
        }
      }
      // If still at capacity, evict the oldest inserted entry (FIFO) to stay bounded.
      if (this.fallbackBuckets.size >= FALLBACK_MAX_KEYS) {
        const oldestKey = this.fallbackBuckets.keys().next().value;
        if (oldestKey !== undefined) {
          this.fallbackBuckets.delete(oldestKey);
        }
      }
    }

    const existing = this.fallbackBuckets.get(bucketKey);
    if (!existing || existing.expiresAt <= now) {
      this.fallbackBuckets.set(bucketKey, { count: 1, expiresAt: now + windowMs });
      return;
    }

    existing.count += 1;
    if (existing.count > maxRequests) {
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((existing.expiresAt - now) / 1000),
      );
      throw new TooManyRequestsAppException(
        'Terlalu banyak permintaan unggah file. Silakan tunggu beberapa saat.',
        ErrorCode.RATE_LIMIT_EXCEEDED,
        { retryAfterSeconds },
      );
    }
  }
}
