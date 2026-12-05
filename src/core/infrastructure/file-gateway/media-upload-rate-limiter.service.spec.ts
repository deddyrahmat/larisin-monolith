import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  MediaUploadRateLimiter,
  PRODUCT_MEDIA_UPLOAD_RATE_LIMIT_MAX,
  UPLOAD_RATE_LIMIT_MAX,
  UPLOAD_RATE_LIMIT_WINDOW_SEC,
  resolveMediaUploadRateLimitConfig,
} from './media-upload-rate-limiter.service.js';
import { TooManyRequestsAppException } from '../../exceptions/app.exception.js';

void describe('MediaUploadRateLimiter & Env Config Resolver', () => {
  void it('resolves safe defaults for default and product-catalog scopes', () => {
    const def = resolveMediaUploadRateLimitConfig('default', {});
    assert.equal(def.maxRequests, UPLOAD_RATE_LIMIT_MAX);
    assert.equal(def.windowSec, UPLOAD_RATE_LIMIT_WINDOW_SEC);
    assert.equal(def.keyPrefix, 'ratelimit:media-upload');

    const catalog = resolveMediaUploadRateLimitConfig('product-catalog', {});
    assert.equal(catalog.maxRequests, PRODUCT_MEDIA_UPLOAD_RATE_LIMIT_MAX);
    assert.equal(catalog.windowSec, UPLOAD_RATE_LIMIT_WINDOW_SEC);
    assert.equal(catalog.keyPrefix, 'ratelimit:media-upload:product-catalog');
  });

  void it('reads env overrides and falls back safely on invalid values', () => {
    const custom = resolveMediaUploadRateLimitConfig('product-catalog', {
      MEDIA_UPLOAD_RATE_LIMIT_PRODUCT_MAX: '45',
      MEDIA_UPLOAD_RATE_LIMIT_WINDOW_SEC: '120',
    });
    assert.equal(custom.maxRequests, 45);
    assert.equal(custom.windowSec, 120);

    const invalid = resolveMediaUploadRateLimitConfig('default', {
      MEDIA_UPLOAD_RATE_LIMIT_MAX: '-5',
      MEDIA_UPLOAD_RATE_LIMIT_WINDOW_SEC: 'abc',
    });
    assert.equal(invalid.maxRequests, UPLOAD_RATE_LIMIT_MAX);
    assert.equal(invalid.windowSec, UPLOAD_RATE_LIMIT_WINDOW_SEC);
  });

  void it('isolates default vs product-catalog buckets and throws 429 when exceeded in memory', async () => {
    const limiter = new MediaUploadRateLimiter({ getClient: () => null } as any);

    // Exhaust default scope at max 2
    await limiter.enforce('user-1', 2, 60, 'default');
    await limiter.enforce('user-1', 2, 60, 'default');
    await assert.rejects(
      () => limiter.enforce('user-1', 2, 60, 'default'),
      (err: unknown) => err instanceof TooManyRequestsAppException,
    );

    // product-catalog bucket for the same user stays isolated and allows upload
    await limiter.enforce('user-1', 2, 60, 'product-catalog');
  });

  void it('uses Redis atomic INCR/EXPIRE with scoped key when Redis client is ready', async () => {
    const calls: string[] = [];
    const counts = new Map<string, number>();
    const fakeRedis = {
      status: 'ready',
      incr: async (key: string) => {
        calls.push(`INCR:${key}`);
        const next = (counts.get(key) ?? 0) + 1;
        counts.set(key, next);
        return next;
      },
      expire: async (key: string, sec: number) => {
        calls.push(`EXPIRE:${key}:${sec}`);
        return 1;
      },
      ttl: async () => 42,
    };

    const limiter = new MediaUploadRateLimiter({ getClient: () => fakeRedis } as any);
    await limiter.enforce('vendor-7', 1, 60, 'product-catalog');
    await assert.rejects(
      () => limiter.enforce('vendor-7', 1, 60, 'product-catalog'),
      (err: unknown) => err instanceof TooManyRequestsAppException,
    );

    assert.equal(calls[0], 'INCR:ratelimit:media-upload:product-catalog:vendor-7');
    assert.equal(calls[1], 'EXPIRE:ratelimit:media-upload:product-catalog:vendor-7:60');
  });
});
