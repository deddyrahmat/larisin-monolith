import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { AuthController } from './auth.controller.js';
import { AuthCookieService } from './session/auth-cookie.service.js';

void describe('AuthController GET /auth/session (Zero-401 Silent Probe & 3-Cookie Model)', () => {
  const createReply = () => {
    const headers: Record<string, string> = {};
    const cookies: Array<{ name: string; value: string; options: Record<string, unknown> }> = [];
    return {
      headers,
      cookies,
      header: (k: string, v: string) => {
        headers[k.toLowerCase()] = v;
      },
      setCookie: (name: string, value: string, options: Record<string, unknown> = {}) => {
        cookies.push({ name, value, options });
      },
    } as any;
  };

  void it('returns 200 OK { authenticated: false, user: null } for anonymous guests without hitting DB', async () => {
    let getCurrentUserCalled = false;
    const mockAuthService = {
      getCurrentUser: async () => {
        getCurrentUserCalled = true;
        return null;
      },
      refreshSessionWithUser: async () => {
        throw new Error('should not refresh without cookie');
      },
    } as any;
    const mockCookieService = {
      readRefresh: () => undefined,
      hasSessionHint: () => false,
      writeSessionHint: () => undefined,
      clear: () => undefined,
      write: () => undefined,
    } as any;

    const controller = new AuthController(mockAuthService, mockCookieService);
    const reply = createReply();
    const req = { headers: { 'x-client-app': 'b2c-storefront' }, cookies: {} } as any;

    const res = await controller.session(req, reply, undefined);
    assert.equal(res.success, true);
    assert.equal(res.data.authenticated, false);
    assert.equal(res.data.user, null);
    assert.equal(getCurrentUserCalled, false);
    assert.equal(reply.headers['cache-control'], 'no-store, no-cache, must-revalidate, private');
    assert.equal(reply.headers['vary'], 'Cookie');
  });

  void it('backfills session hint cookie when OptionalJwtAuthGuard resolved user without sid cookie', async () => {
    const mockUser = { id: 'u_1', name: 'Budi', email: 'budi@larisin.com' };
    let hintWritten = false;
    const mockAuthService = {
      getCurrentUser: async (id: string) => (id === 'u_1' ? mockUser : null),
    } as any;
    const mockCookieService = {
      readRefresh: () => undefined,
      hasSessionHint: () => false,
      writeSessionHint: () => {
        hintWritten = true;
      },
      clear: () => undefined,
    } as any;

    const controller = new AuthController(mockAuthService, mockCookieService);
    const reply = createReply();
    const req = { headers: { 'x-client-app': 'b2c-storefront' }, cookies: {} } as any;

    const res = await controller.session(req, reply, { sub: 'u_1', id: 'u_1' } as any);
    assert.equal(res.success, true);
    assert.equal(res.data.authenticated, true);
    assert.deepEqual(res.data.user, mockUser);
    assert.equal(hintWritten, true);
  });

  void it('performs 1-query silent refresh and writes all 3 cookies when access token is expired but refresh cookie is valid', async () => {
    const mockUser = { id: 'u_1', name: 'Rizal', email: 'rizal@larisin.com' };
    const mockTokens = { accessToken: 'new-at', refreshToken: 'new-rt' };
    let writtenTokens: any = null;
    const mockAuthService = {
      refreshSessionWithUser: async () => ({
        tokens: mockTokens,
        user: mockUser,
      }),
    } as any;
    const mockCookieService = {
      readRefresh: () => 'valid-rt',
      hasSessionHint: () => true,
      clear: () => undefined,
      write: (_res: any, _app: any, tokens: any) => {
        writtenTokens = tokens;
      },
    } as any;

    const controller = new AuthController(mockAuthService, mockCookieService);
    const reply = createReply();
    const req = { headers: { 'x-client-app': 'b2c-storefront' }, cookies: {} } as any;

    const res = await controller.session(req, reply, undefined);
    assert.equal(res.success, true);
    assert.equal(res.data.authenticated, true);
    assert.deepEqual(res.data.user, mockUser);
    assert.deepEqual(writtenTokens, mockTokens);
  });

  void it('clears stale session hint cookie when refresh cookie is missing or invalid', async () => {
    let cleared = false;
    const mockAuthService = {
      refreshSessionWithUser: async () => {
        throw new Error('revoked');
      },
    } as any;
    const mockCookieService = {
      readRefresh: () => undefined,
      hasSessionHint: () => true,
      clear: () => {
        cleared = true;
      },
    } as any;

    const controller = new AuthController(mockAuthService, mockCookieService);
    const reply = createReply();
    const req = { headers: { 'x-client-app': 'b2c-storefront' }, cookies: {} } as any;

    const res = await controller.session(req, reply, undefined);
    assert.equal(res.success, true);
    assert.equal(res.data.authenticated, false);
    assert.equal(res.data.user, null);
    assert.equal(cleared, true);
  });

  void it('AuthCookieService writes and clears access, refresh, and sessionHint cookies', () => {
    const cookieService = new AuthCookieService();
    const reply = createReply();

    cookieService.write(reply, 'b2c-storefront', { accessToken: 'at-1', refreshToken: 'rt-1' });
    assert.equal(reply.cookies.length, 3);
    assert.equal(reply.cookies[0].options.path, '/');
    assert.equal(reply.cookies[0].options.maxAge, 15 * 60);
    assert.equal(reply.cookies[1].options.path, '/api/v1/auth');
    assert.equal(reply.cookies[1].options.maxAge, 30 * 86400);
    assert.equal(reply.cookies[2].value, '1');
    assert.equal(reply.cookies[2].options.path, '/');
    assert.equal(reply.cookies[2].options.maxAge, 30 * 86400);

    const clearReply = createReply();
    cookieService.clear(clearReply, 'b2c-storefront');
    assert.equal(clearReply.cookies.length, 3);
    assert.ok(clearReply.cookies.every((c: any) => c.options.maxAge === 0));
  });
});
