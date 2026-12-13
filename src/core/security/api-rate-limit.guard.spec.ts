import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Reflector } from '@nestjs/core';
import {
  ApiRateLimitGuard,
  classifyApiRateLimitTier,
} from './api-rate-limit.guard.js';
import { resolveTrustedClientIp } from '../http/client-ip.util.js';
import { TooManyRequestsAppException } from '../exceptions/app.exception.js';
import { ErrorCode } from '../exceptions/error-codes.js';
import { GlobalExceptionFilter } from '../exceptions/GlobalExceptionFilter.js';

void describe('Trusted Client IP Resolution (Anti-Spoofing)', () => {
  void it('prefers authoritative cf-connecting-ip over spoofed x-forwarded-for and true-client-ip', () => {
    const ip = resolveTrustedClientIp({
      headers: {
        'cf-connecting-ip': '203.0.113.42',
        'true-client-ip': '127.0.0.1',
        'x-forwarded-for': '127.0.0.1, 10.0.0.1',
      },
      ip: '10.0.0.1',
    });
    assert.equal(ip, '203.0.113.42');
  });

  void it('ignores untrusted True-Client-IP unless TRUST_TRUE_CLIENT_IP=true', () => {
    const ip = resolveTrustedClientIp(
      {
        headers: {
          'true-client-ip': '127.0.0.1',
          'x-forwarded-for': '1.2.3.4, 198.51.100.77',
        },
        ip: '10.0.0.1',
      },
      { TRUSTED_PROXY_HOPS: '1' },
    );
    // Must pick rightmost proxy-appended IP, NOT spoofed leftmost 1.2.3.4 or True-Client-IP 127.0.0.1
    assert.equal(ip, '198.51.100.77');
  });

  void it('rejects malformed or header-injection IP candidates', () => {
    const ip = resolveTrustedClientIp({
      headers: {
        'cf-connecting-ip': '127.0.0.1\r\nX-Evil: 1',
        'x-real-ip': 'not-an-ip',
      },
      ip: '::ffff:198.51.100.9',
    });
    assert.equal(ip, '198.51.100.9');
  });
});

void describe('ApiRateLimitGuard & GlobalExceptionFilter 429 Standard', () => {
  void it('classifies routes accurately into security tiers', () => {
    assert.equal(classifyApiRateLimitTier('OPTIONS', '/api/v1/products'), 'skip');
    assert.equal(classifyApiRateLimitTier('GET', '/api/v1/health'), 'skip');
    assert.equal(classifyApiRateLimitTier('GET', '/api/v2/health'), 'skip');
    assert.equal(classifyApiRateLimitTier('GET', '/api/v2/metrics'), 'skip');
    assert.equal(classifyApiRateLimitTier('POST', '/api/v1/auth/login'), 'auth_sensitive');
    for (const path of [
      '/api/v1/auth/request-login-otp',
      '/api/v1/auth/verify-login-otp',
      '/api/v1/auth/resend-login-otp',
      '/api/v1/auth/password',
      '/api/v1/auth/password/otp',
    ]) {
      assert.equal(classifyApiRateLimitTier('POST', path), 'auth_sensitive');
    }
    assert.equal(classifyApiRateLimitTier('POST', '/api/v1/vouchers/vch_1/claim'), 'transactional_write');
    assert.equal(classifyApiRateLimitTier('POST', '/api/v1/orders'), 'transactional_write');
    assert.equal(classifyApiRateLimitTier('POST', '/api/v2/orders'), 'transactional_write');
    assert.equal(classifyApiRateLimitTier('POST', '/api/v1/cart/items'), 'mutation');
    assert.equal(classifyApiRateLimitTier('GET', '/api/v1/products?q=phone'), 'public_read');
  });

  void it('blocks bursts beyond tier quota with TooManyRequestsAppException and Retry-After header', async () => {
    const prevAuthMax = process.env.API_RATE_LIMIT_AUTH_MAX;
    process.env.API_RATE_LIMIT_AUTH_MAX = '3';
    try {
      const reflector = new Reflector();
      const guard = new ApiRateLimitGuard(reflector, { getClient: () => null } as any);

      const makeContext = (headers: Record<string, string>) => {
        const responseHeaders: Record<string, string> = {};
        const req = {
          method: 'POST',
          url: '/api/v1/auth/login',
          headers,
          ip: '10.0.0.5',
        };
        const res = {
          header: (k: string, v: string) => {
            responseHeaders[k.toLowerCase()] = v;
          },
        };
        const ctx: any = {
          getType: () => 'http',
          getHandler: () => () => undefined,
          getClass: () => class Dummy {},
          switchToHttp: () => ({
            getRequest: () => req,
            getResponse: () => res,
          }),
        };
        return { ctx, responseHeaders };
      };

      for (let i = 0; i < 3; i++) {
        // Attacker tries forging different cookies & leftmost XFF — must still hit same CF-Connecting-IP bucket!
        const { ctx, responseHeaders } = makeContext({
          'cf-connecting-ip': '203.0.113.99',
          'x-forwarded-for': `1.1.1.${i}, 203.0.113.99`,
          cookie: `lrs_b2c_at=forged-${i}`,
        });
        assert.equal(await guard.canActivate(ctx), true);
        assert.equal(responseHeaders['x-ratelimit-limit'], '3');
      }

      const blocked = makeContext({
        'cf-connecting-ip': '203.0.113.99',
        cookie: 'lrs_b2c_at=forged-new',
      });
      await assert.rejects(
        () => guard.canActivate(blocked.ctx),
        TooManyRequestsAppException,
      );
      assert.ok(Number(blocked.responseHeaders['retry-after']) >= 1);
    } finally {
      if (prevAuthMax === undefined) delete process.env.API_RATE_LIMIT_AUTH_MAX;
      else process.env.API_RATE_LIMIT_AUTH_MAX = prevAuthMax;
    }
  });

  void it('GlobalExceptionFilter emits Retry-After header and RATE_LIMIT_EXCEEDED code on 429', () => {
    const filter = new GlobalExceptionFilter();
    const sentHeaders: Record<string, string> = {};
    let sentStatus = 0;
    let sentBody: any = null;

    const reply: any = {
      raw: { headersSent: false },
      header: (k: string, v: string) => {
        sentHeaders[k.toLowerCase()] = v;
      },
      getHeader: (k: string) => sentHeaders[k.toLowerCase()],
      status: (code: number) => {
        sentStatus = code;
        return {
          send: (body: any) => {
            sentBody = body;
          },
        };
      },
    };
    const request: any = {
      headers: { 'x-trace-id': 'trace-429' },
      url: '/api/v1/orders',
    };
    const host: any = {
      getType: () => 'http',
      switchToHttp: () => ({
        getRequest: () => request,
        getResponse: () => reply,
      }),
    };

    filter.catch(
      new TooManyRequestsAppException('Rate limited', ErrorCode.RATE_LIMIT_EXCEEDED, {
        retryAfterSeconds: 42,
      }),
      host,
    );

    assert.equal(sentStatus, 429);
    assert.equal(sentHeaders['retry-after'], '42');
    assert.equal(sentBody.error.code, 'RATE_LIMIT_EXCEEDED');
  });
});
