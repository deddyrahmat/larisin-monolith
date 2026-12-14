import { createHash, randomUUID } from 'node:crypto';
import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConflictAppException } from '../../../core/exceptions/app.exception.js';
import { ErrorCode } from '../../../core/exceptions/error-codes.js';
import { RedisService } from '../../notification/service/redis.service.js';

const ORDER_IDEMPOTENCY_RESULT_TTL_SEC = 24 * 60 * 60; // 24 hours
const ORDER_IDEMPOTENCY_LOCK_TTL_SEC = 30; // 30 seconds

const RELEASE_LOCK_LUA = `
if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("del", KEYS[1])
else
  return 0
end
`;

interface StoredIdempotencyRecord<T> {
  payloadHash: string;
  response: T;
}

function stableSortValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => stableSortValue(item));
  }
  if (value !== null && typeof value === 'object' && !(value instanceof Date)) {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const entry = (value as Record<string, unknown>)[key];
      if (entry !== undefined) {
        sorted[key] = stableSortValue(entry);
      }
    }
    return sorted;
  }
  return value;
}

export function computeCheckoutPayloadHash(payload: unknown): string {
  const normalized = JSON.stringify(stableSortValue(payload));
  return createHash('sha256').update(normalized || '').digest('hex');
}

@Injectable()
export class CheckoutIdempotencyService {
  private readonly logger = new Logger(CheckoutIdempotencyService.name);
  private readonly inFlightRequests = new Map<
    string,
    { payloadHash: string; promise: Promise<any> }
  >();

  constructor(@Optional() private readonly redisService?: RedisService) {}

  async execute<T>(
    userId: string,
    idempotencyKey: string | undefined,
    payload: unknown,
    operation: () => Promise<T>,
  ): Promise<T> {
    const cleanKey = idempotencyKey?.trim();
    if (!cleanKey) {
      return operation();
    }

    const safeUserId = userId?.trim() || 'anon';
    const payloadHash = computeCheckoutPayloadHash(payload);
    const scopeKey = `${safeUserId}:${cleanKey}`;
    const resultKey = `idemp:order:res:${scopeKey}`;
    const lockKey = `idemp:order:lock:${scopeKey}`;

    const inFlight = this.inFlightRequests.get(scopeKey);
    if (inFlight) {
      if (inFlight.payloadHash !== payloadHash) {
        throw new ConflictAppException(
          'Idempotency-Key telah digunakan untuk payload pesanan yang berbeda.',
          ErrorCode.CONFLICT,
          { idempotencyKey: cleanKey },
        );
      }
      return inFlight.promise as Promise<T>;
    }

    const redisClient = this.getRedisClientSafe();
    if (redisClient) {
      try {
        const cachedRaw = await redisClient.get(resultKey);
        if (cachedRaw) {
          const parsed = JSON.parse(cachedRaw) as StoredIdempotencyRecord<T>;
          if (parsed.payloadHash !== payloadHash) {
            throw new ConflictAppException(
              'Idempotency-Key telah digunakan untuk payload pesanan yang berbeda.',
              ErrorCode.CONFLICT,
              { idempotencyKey: cleanKey },
            );
          }
          return parsed.response;
        }
      } catch (error: any) {
        if (error instanceof ConflictAppException) {
          throw error;
        }
        this.logger.warn(
          `[OrderIdempotency] Redis read skipped: ${error?.message || error}`,
        );
      }
    }

    const workPromise = (async () => {
      let lockToken: string | null = null;

      if (redisClient) {
        try {
          const token = randomUUID();
          const lockResult = await redisClient.set(
            lockKey,
            token,
            'EX',
            ORDER_IDEMPOTENCY_LOCK_TTL_SEC,
            'NX',
          );
          if (lockResult !== 'OK') {
            const cachedAfterContention = await redisClient.get(resultKey).catch(() => null);
            if (cachedAfterContention) {
              const parsed = JSON.parse(cachedAfterContention) as StoredIdempotencyRecord<T>;
              if (parsed.payloadHash !== payloadHash) {
                throw new ConflictAppException(
                  'Idempotency-Key telah digunakan untuk payload pesanan yang berbeda.',
                  ErrorCode.CONFLICT,
                  { idempotencyKey: cleanKey },
                );
              }
              return parsed.response;
            }
            throw new ConflictAppException(
              'Pesanan Anda sedang diproses, mohon tunggu sebentar.',
              ErrorCode.IDEMPOTENCY_IN_PROGRESS,
              { retryAfterSeconds: 2 },
            );
          }
          lockToken = token;
        } catch (error: any) {
          if (error instanceof ConflictAppException) {
            throw error;
          }
          this.logger.warn(
            `[OrderIdempotency] Redis lock skipped: ${error?.message || error}`,
          );
        }
      }

      try {
        const response = await operation();
        if (redisClient) {
          const record: StoredIdempotencyRecord<T> = { payloadHash, response };
          await redisClient
            .setex(resultKey, ORDER_IDEMPOTENCY_RESULT_TTL_SEC, JSON.stringify(record))
            .catch(() => {});
        }
        return response;
      } finally {
        if (redisClient && lockToken) {
          await this.releaseLockSafe(redisClient, lockKey, lockToken);
        }
      }
    })();

    this.inFlightRequests.set(scopeKey, { payloadHash, promise: workPromise });
    try {
      return await workPromise;
    } finally {
      this.inFlightRequests.delete(scopeKey);
    }
  }

  private async releaseLockSafe(
    redisClient: any,
    lockKey: string,
    lockToken: string,
  ): Promise<void> {
    try {
      if (typeof redisClient.eval === 'function') {
        await redisClient.eval(RELEASE_LOCK_LUA, 1, lockKey, lockToken);
      } else {
        const current = await redisClient.get(lockKey);
        if (current === lockToken) {
          await redisClient.del(lockKey);
        }
      }
    } catch {
      // Lock naturally expires after TTL
    }
  }

  private getRedisClientSafe() {
    try {
      const client = this.redisService?.getClient?.();
      if (client && client.status === 'ready') {
        return client;
      }
    } catch {
      // Redis not ready; graceful fallback to in-process coalescing
    }
    return null;
  }
}
