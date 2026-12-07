import { Injectable, Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { AuthCookieService } from './auth-cookie.service.js';
import { AuthSessionStore } from './auth-session.store.js';
import { CLIENT_APPS, ClientAppId } from './client-app.js';
import { resolveAuthSigningSecrets } from './auth-secrets.config.js';

export type SocketAuthErrorCode =
  | 'UNAUTHORIZED'
  | 'TOKEN_EXPIRED'
  | 'SESSION_AUDIENCE_MISMATCH'
  | 'INVALID_TOKEN';

export class SocketAuthError extends Error {
  constructor(
    readonly code: SocketAuthErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'SocketAuthError';
  }
}

export interface SocketPrincipal {
  userId: string;
  role: string;
  clientApp: ClientAppId;
  sid?: string;
}

interface MinimalHandshake {
  auth?: Record<string, unknown>;
  headers?: Record<string, string | string[] | undefined>;
  query?: Record<string, unknown>;
}

interface SocketTokenPayload {
  sub?: string;
  userId?: string;
  role?: string;
  primaryRole?: string;
  typ?: string;
  aud?: string;
  sid?: string;
  iat?: number;
  [key: string]: unknown;
}

@Injectable()
export class SocketAuthService {
  private readonly logger = new Logger(SocketAuthService.name);

  constructor(
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    private readonly authCookieService: AuthCookieService,
    private readonly sessionStore: AuthSessionStore,
  ) {}

  /**
   * Mengautentikasi handshake WebSocket tanpa cross-app cookie fallback.
   * Memvalidasi token, masa berlaku, typ ('access'), dan audience per clientApp.
   */
  async authenticate(handshake: MinimalHandshake): Promise<SocketPrincipal> {
    const app = handshake.auth?.clientApp;
    const rawApp = typeof app === 'string' ? app : '';
    const clientApp: ClientAppId = rawApp === 'b2b-portal' ? 'b2b-portal' : 'b2c-storefront';

    const token = this.extractToken(handshake, clientApp);

    if (!token) {
      throw new SocketAuthError(
        'UNAUTHORIZED',
        'Token autentikasi tidak ditemukan. Silakan login kembali.',
      );
    }

    const secret = resolveAuthSigningSecrets({
      accessTokenSecret: this.configService.get<string>('JWT_SECRET'),
      refreshTokenSecret: this.configService.get<string>('JWT_REFRESH_SECRET'),
    }).accessToken;

    let payload: SocketTokenPayload;
    try {
      payload = await this.jwtService.verifyAsync<SocketTokenPayload>(token, { secret });
    } catch (err: unknown) {
      const errObj = err as { name?: string; message?: string };
      if (errObj?.name === 'TokenExpiredError') {
        throw new SocketAuthError(
          'TOKEN_EXPIRED',
          'Sesi login telah kedaluwarsa. Silakan perbarui sesi Anda.',
        );
      }
      throw new SocketAuthError(
        'INVALID_TOKEN',
        `Token autentikasi tidak valid: ${errObj?.message || 'Verification failed'}`,
      );
    }

    // Validasi typ dan audience agar token B2C tidak bisa dipakai di B2B dan sebaliknya
    if (payload.typ && payload.typ !== 'access') {
      throw new SocketAuthError('INVALID_TOKEN', 'Tipe token tidak valid');
    }

    const expectedAud = CLIENT_APPS[clientApp].aud;
    if (payload.aud && payload.aud !== expectedAud) {
      this.logger.warn(
        `[SocketAuth] Audience mismatch: expected ${expectedAud}, got ${payload.aud}`,
      );
      throw new SocketAuthError(
        'SESSION_AUDIENCE_MISMATCH',
        'Sesi tidak cocok dengan aplikasi yang digunakan',
      );
    }

    const resolvedUserId = payload.sub || payload.userId || '';
    const resolvedRole = payload.primaryRole || payload.role || 'CUSTOMER';

    if (
      payload.sid !== undefined &&
      (typeof payload.sid !== 'string' || payload.sid.length === 0)
    ) {
      throw new SocketAuthError('INVALID_TOKEN', 'Sesi login tidak valid');
    }

    if (
      !(await this.sessionStore.isAccessSessionValid(
        resolvedUserId,
        payload.sid,
        payload.iat,
      ))
    ) {
      throw new SocketAuthError(
        'UNAUTHORIZED',
        'Sesi login telah dicabut. Silakan masuk kembali.',
      );
    }

    return {
      userId: resolvedUserId,
      role: resolvedRole,
      clientApp,
      sid: payload.sid,
    };
  }

  private extractToken(
    handshake: MinimalHandshake,
    clientApp: ClientAppId,
  ): string | null {
    // 1. Auth payload (in-memory token)
    if (handshake.auth?.token && typeof handshake.auth.token === 'string') {
      return handshake.auth.token;
    }

    // 2. Query param token
    if (handshake.query?.token && typeof handshake.query.token === 'string') {
      return handshake.query.token;
    }

    // 3. Authorization header (Bearer)
    const authHeader = handshake.headers?.authorization;
    if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
      return authHeader.slice(7).trim();
    }

    // 4. Cookie header - strictly check only cookie for this specific clientApp
    const rawCookie = handshake.headers?.cookie;
    const cookieHeader = Array.isArray(rawCookie) ? rawCookie.join('; ') : rawCookie;
    if (!cookieHeader) return null;

    const cookieNames = this.authCookieService.names(clientApp);
    const accessCookieName = cookieNames.access;

    for (const part of cookieHeader.split(';')) {
      const separator = part.indexOf('=');
      if (separator < 1) continue;
      const name = part.slice(0, separator).trim();
      const value = part.slice(separator + 1).trim();
      if (name === accessCookieName) {
        try {
          return decodeURIComponent(value);
        } catch {
          return value;
        }
      }
    }

    return null;
  }
}
