import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import 'reflect-metadata';
import { ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { UnauthorizedAppException } from '../../core/exceptions/app.exception.js';
import { AuthController } from './auth.controller.js';
import { AuthModule } from './auth.module.js';
import { JwtAuthGuard } from './jwt-auth.guard.js';
import { OptionalJwtAuthGuard } from './optional-jwt-auth.guard.js';
import {
  SocketAuthError,
  SocketAuthService,
} from './session/socket-auth.service.js';
import { AuthCookieService } from './session/auth-cookie.service.js';
import { AuthSessionStore } from './session/auth-session.store.js';
import { TokenService } from './service/token.service.js';

const claims = {
  sub: 'user-1',
  sid: 'session-1',
  iat: 100,
  typ: 'access',
  aud: 'larisin:storefront',
};

function createHttpContext(request: Record<string, unknown>) {
  return {
    switchToHttp: () => ({ getRequest: () => request }),
  } as any;
}

void describe('Access-token session revocation', () => {
  void it('rejects a revoked session in JwtAuthGuard and exposes sid for active sessions', async () => {
    const request: Record<string, unknown> = {
      headers: {
        authorization: 'Bearer access-token',
        'x-client-app': 'b2c-storefront',
      },
    };
    const guard = new JwtAuthGuard(
      { verifyAsync: async () => claims } as any,
      { get: () => 'secret' } as any,
      {} as AuthCookieService,
      {
        isAccessSessionValid: async () => false,
      } as unknown as AuthSessionStore,
    );

    await assert.rejects(
      guard.canActivate(createHttpContext(request)),
      (error) =>
        error instanceof UnauthorizedAppException &&
        (error.getResponse() as { code?: string }).code === 'INVALID_TOKEN',
    );

    const activeGuard = new JwtAuthGuard(
      { verifyAsync: async () => claims } as any,
      { get: () => 'secret' } as any,
      {} as AuthCookieService,
      { isAccessSessionValid: async () => true } as unknown as AuthSessionStore,
    );
    assert.equal(
      await activeGuard.canActivate(createHttpContext(request)),
      true,
    );
    assert.equal((request.user as Record<string, unknown>).sid, claims.sid);
  });

  void it('leaves a revoked access-token request unauthenticated in OptionalJwtAuthGuard', async () => {
    const request: Record<string, unknown> = {
      headers: {
        authorization: 'Bearer access-token',
        'x-client-app': 'b2c-storefront',
      },
    };
    const guard = new OptionalJwtAuthGuard(
      { verifyAsync: async () => claims } as any,
      { get: () => 'secret' } as any,
      {} as AuthCookieService,
      {
        isAccessSessionValid: async () => false,
      } as unknown as AuthSessionStore,
    );

    assert.equal(await guard.canActivate(createHttpContext(request)), true);
    assert.equal(request.user, undefined);
  });

  void it('rejects a revoked session in SocketAuthService', async () => {
    const service = new SocketAuthService(
      { verifyAsync: async () => claims } as any,
      { get: () => 'secret' } as unknown as ConfigService,
      {} as AuthCookieService,
      {
        isAccessSessionValid: async () => false,
      } as unknown as AuthSessionStore,
    );

    await assert.rejects(
      service.authenticate({ auth: { token: 'access-token' } }),
      (error) =>
        error instanceof SocketAuthError &&
        error.code === 'UNAUTHORIZED' &&
        /dicabut/.test(error.message),
    );
  });

  void it('rejects a revoked session in TokenService.verifyAccessToken', async () => {
    const service = new TokenService(
      { verifyAsync: async () => claims } as any,
      {} as any,
      {
        isAccessSessionValid: async () => false,
      } as unknown as AuthSessionStore,
    );

    await assert.rejects(
      service.verifyAccessToken('access-token', 'b2c-storefront'),
      (error) =>
        error instanceof UnauthorizedAppException &&
        (error.getResponse() as { code?: string }).code === 'INVALID_TOKEN',
    );
  });

  void it('exports AuthSessionStore, AuthCookieService, JwtModule, and guards from AuthModule for consumer DI', () => {
    const exportedTokens: unknown[] = Reflect.getMetadata('exports', AuthModule) ?? [];
    assert.ok(exportedTokens.includes(AuthSessionStore));
    assert.ok(exportedTokens.includes(AuthCookieService));
    assert.ok(exportedTokens.includes(JwtModule));
    assert.ok(exportedTokens.includes(JwtAuthGuard));
    assert.ok(exportedTokens.includes(OptionalJwtAuthGuard));
  });

  void it('returns revokedSession=false and revokedLinkedSessions=0 for guest current-scope logout', async () => {
    const controller = new AuthController(
      {
        verifyRefreshTokenIdentity: () => null,
        logout: async () => ({
          revokedSession: false,
          revokedLinkedSessions: 0,
          revokedAllSessions: false,
          scope: 'current',
        }),
      } as any,
      {
        readRefresh: () => undefined,
        clear: () => undefined,
        clearTrustedDevice: () => undefined,
      } as unknown as AuthCookieService,
    );

    const response = await controller.logout(
      { headers: { 'x-client-app': 'b2c-storefront' }, cookies: {} } as any,
      {} as any,
      undefined,
      { scope: 'current' },
    );

    assert.equal(response.data.revokedSession, false);
    assert.equal(response.data.revokedLinkedSessions, 0);
    assert.equal(response.data.scope, 'current');
  });
});
