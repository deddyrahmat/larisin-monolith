import { Injectable } from '@nestjs/common';
import { FastifyReply, FastifyRequest } from 'fastify';
import '@fastify/cookie';
import { API_AUTH_COOKIE_PATH } from '../../../core/config/api-version.config.js';
import { CLIENT_APPS, ClientAppId } from './client-app.js';

interface CookieCapableReply {
  setCookie(
    name: string,
    value: string,
    options?: {
      httpOnly?: boolean;
      secure?: boolean;
      sameSite?: 'lax' | 'strict' | 'none';
      path?: string;
      maxAge?: number;
      domain?: string;
    },
  ): FastifyReply;
}

interface CookieCapableRequest {
  cookies?: Record<string, string | undefined>;
}

@Injectable()
export class AuthCookieService {
  private readonly isProd = process.env.NODE_ENV === 'production';
  public static readonly TRUSTED_DEVICE_COOKIE = 'trusted_device';

  names(app: ClientAppId) {
    const basePrefix = CLIENT_APPS[app].cookiePrefix;
    const accessPrefix = this.isProd ? `__Host-${basePrefix}` : basePrefix;
    const refreshPrefix = this.isProd ? `__Secure-${basePrefix}` : basePrefix;
    const sessionHintPrefix = this.isProd ? `__Host-${basePrefix}` : basePrefix;
    return {
      access: `${accessPrefix}_at`,
      refresh: `${refreshPrefix}_rt`,
      sessionHint: `${sessionHintPrefix}_sid`,
    };
  }

  write(res: FastifyReply, app: ClientAppId, tokens: { accessToken: string; refreshToken: string }) {
    const { access, refresh, sessionHint } = this.names(app);
    const base = { httpOnly: true, secure: this.isProd, sameSite: 'lax' as const };
    const reply = res as unknown as CookieCapableReply;

    // access token scope is global for the domain
    reply.setCookie(access, tokens.accessToken, { ...base, path: '/', maxAge: 15 * 60 });
    // refresh token scope is limited to /api (supports /api/v1/auth, /api/v2/auth, etc.)
    reply.setCookie(refresh, tokens.refreshToken, { ...base, path: API_AUTH_COOKIE_PATH, maxAge: 30 * 86400 });
    // opaque 30-day session hint cookie on Path=/ so Edge Middleware knows a refreshable session exists
    reply.setCookie(sessionHint, '1', { ...base, path: '/', maxAge: 30 * 86400 });
  }

  writeSessionHint(res: FastifyReply, app: ClientAppId) {
    const { sessionHint } = this.names(app);
    const base = { httpOnly: true, secure: this.isProd, sameSite: 'lax' as const };
    const reply = res as unknown as CookieCapableReply;
    reply.setCookie(sessionHint, '1', { ...base, path: '/', maxAge: 30 * 86400 });
  }

  hasSessionHint(req: FastifyRequest, app: ClientAppId): boolean {
    const reqWithCookies = req as unknown as CookieCapableRequest;
    const basePrefix = CLIENT_APPS[app].cookiePrefix;
    return Boolean(
      reqWithCookies.cookies?.[this.names(app).sessionHint] ??
        reqWithCookies.cookies?.[`__Host-${basePrefix}_sid`] ??
        reqWithCookies.cookies?.[`${basePrefix}_sid`],
    );
  }

  clear(res: FastifyReply, app: ClientAppId) {
    const { access, refresh, sessionHint } = this.names(app);
    const base = { httpOnly: true, secure: this.isProd, sameSite: 'lax' as const };
    const reply = res as unknown as CookieCapableReply;

    reply.setCookie(access, '', { ...base, path: '/', maxAge: 0 });
    reply.setCookie(refresh, '', { ...base, path: API_AUTH_COOKIE_PATH, maxAge: 0 });
    reply.setCookie(sessionHint, '', { ...base, path: '/', maxAge: 0 });
  }

  readAccess(req: FastifyRequest, app: ClientAppId): string | undefined {
    const reqWithCookies = req as unknown as CookieCapableRequest;
    const basePrefix = CLIENT_APPS[app].cookiePrefix;
    return (
      reqWithCookies.cookies?.[this.names(app).access] ??
      reqWithCookies.cookies?.[`__Host-${basePrefix}_at`] ??
      reqWithCookies.cookies?.[`${basePrefix}_at`]
    );
  }

  readRefresh(req: FastifyRequest, app: ClientAppId): string | undefined {
    const reqWithCookies = req as unknown as CookieCapableRequest;
    const basePrefix = CLIENT_APPS[app].cookiePrefix;
    return (
      reqWithCookies.cookies?.[this.names(app).refresh] ??
      reqWithCookies.cookies?.[`__Secure-${basePrefix}_rt`] ??
      reqWithCookies.cookies?.[`__Host-${basePrefix}_rt`] ??
      reqWithCookies.cookies?.[`${basePrefix}_rt`]
    );
  }

  writeTrustedDevice(res: FastifyReply, deviceId: string, rawToken: string) {
    const base = { httpOnly: true, secure: this.isProd, sameSite: 'lax' as const };
    const reply = res as unknown as CookieCapableReply;
    const value = `${deviceId}:${rawToken}`;
    reply.setCookie(AuthCookieService.TRUSTED_DEVICE_COOKIE, value, {
      ...base,
      path: '/',
      maxAge: 30 * 86400, // 30 hari
    });
  }

  readTrustedDevice(req: FastifyRequest): { deviceId: string; rawToken: string } | null {
    const reqWithCookies = req as unknown as CookieCapableRequest;
    const raw = reqWithCookies.cookies?.[AuthCookieService.TRUSTED_DEVICE_COOKIE];
    if (!raw) return null;
    const parts = raw.split(':');
    if (parts.length < 2 || !parts[0] || !parts[1]) return null;
    return { deviceId: parts[0], rawToken: parts[1] };
  }

  clearTrustedDevice(res: FastifyReply) {
    const base = { httpOnly: true, secure: this.isProd, sameSite: 'lax' as const };
    const reply = res as unknown as CookieCapableReply;
    reply.setCookie(AuthCookieService.TRUSTED_DEVICE_COOKIE, '', {
      ...base,
      path: '/',
      maxAge: 0,
    });
  }
}
