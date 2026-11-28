import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { TooManyRequestsAppException } from '../../exceptions/app.exception.js';
import { ErrorCode } from '../../exceptions/error-codes.js';
import { RedisService } from '../../../modules/notification/service/redis.service.js';

export const UPLOAD_RATE_LIMIT_MAX = 15;
export const UPLOAD_RATE_LIMIT_WINDOW_SEC = 60;
const FALLBACK_MAX_KEYS = 10_000;

interface MemoryWindowEntry {
  count: number;
  expiresAt: number;
}

/**
 * Shared per-user media upload rate limiter across all upload endpoints
 * (/media/upload/:context, /users/:userId/media/avatar, /vendors/*).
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
    maxRequests = UPLOAD_RATE_LIMIT_MAX,
    windowSec = UPLOAD_RATE_LIMIT_WINDOW_SEC,
  ): Promise<void> {
    const normalizedId = String(userId || 'anonymous').trim() || 'anonymous';

    try {
      const client = this.redisService?.getClient();
      if (client && client.status === 'ready') {
        const key = `ratelimit:media-upload:${normalizedId}`;
        const count = await client.incr(key);
        if (count === 1) {
          await client.expire(key, windowSec);
        }
        if (count > maxRequests) {
          const ttl = await client.ttl(key);
          throw new TooManyRequestsAppException(
            'Terlalu banyak permintaan unggah file. Silakan tunggu beberapa saat.',
            ErrorCode.RATE_LIMIT_EXCEEDED,
            { retryAfterSeconds: ttl > 0 ? ttl : windowSec },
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

    this.enforceInMemory(normalizedId, maxRequests, windowSec);
  }

  private enforceInMemory(
    userId: string,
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

    const existing = this.fallbackBuckets.get(userId);
    if (!existing || existing.expiresAt <= now) {
      this.fallbackBuckets.set(userId, { count: 1, expiresAt: now + windowMs });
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
