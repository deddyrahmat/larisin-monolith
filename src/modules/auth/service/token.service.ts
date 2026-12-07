import { Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { randomBytes } from 'crypto';
import { AuthClaimsService, SessionClaims } from '../session/auth-claims.service.js';
import { AuthSessionStore } from '../session/auth-session.store.js';
import { CLIENT_APPS, ClientAppId } from '../session/client-app.js';
import { UnauthorizedAppException } from '../../../core/exceptions/app.exception.js';
import { ErrorCode } from '../../../core/exceptions/error-codes.js';
import { TokenPair } from '../contract/auth.contract.js';
import { AuthSessionMetadata } from '../session/auth-session.store.js';
import { resolveAuthSigningSecrets } from '../session/auth-secrets.config.js';

export interface RefreshTokenPayload {
  sub: string;
  aud: string;
  typ: 'refresh';
  jti: string;
}

export interface AccessTokenPayload extends SessionClaims {
  aud: string;
  typ: 'access';
  sid?: string;
  iat?: number;
}

export interface RefreshTokenIdentity {
  sub: string;
  jti: string;
}

@Injectable()
export class TokenService {
  constructor(
    private readonly jwtService: JwtService,
    private readonly claimsService: AuthClaimsService,
    private readonly sessionStore: AuthSessionStore,
  ) {}

  private get refreshTokenSecret(): string {
    return resolveAuthSigningSecrets().refreshToken;
  }

  async issueTokens(
    claims: SessionClaims,
    app: ClientAppId,
    options?: {
      sessionGroupId?: string;
      clientType?: 'web' | 'mobile';
      ipAddress?: string;
      userAgent?: string;
    },
  ): Promise<TokenPair> {
    const aud = CLIENT_APPS[app].aud;
    const jti = randomBytes(16).toString('hex');

    // Await Redis persistence before returning tokens to eliminate race conditions on immediate refresh
    await this.sessionStore.storeRefreshToken(
      claims.sub,
      jti,
      AuthSessionStore.REFRESH_TTL,
      options?.sessionGroupId,
      {
        app,
        clientType: options?.clientType || 'web',
        createdAt: Date.now(),
        ipAddress: options?.ipAddress,
        userAgent: options?.userAgent,
      } satisfies AuthSessionMetadata,
    );

    return {
      accessToken: this.jwtService.sign(
        { ...claims, aud, typ: 'access', sid: jti },
        { expiresIn: '15m' },
      ),
      refreshToken: this.jwtService.sign(
        { sub: claims.sub, aud, typ: 'refresh', jti },
        {
          secret: this.refreshTokenSecret,
          expiresIn: '30d',
        },
      ),
    };
  }

  async refreshAccessToken(
    refreshToken: string | undefined,
    app: ClientAppId,
  ): Promise<TokenPair> {
    const { tokens } = await this.refreshSessionWithUser(refreshToken, app);
    return tokens;
  }

  async verifyRefreshTokenIdentity(
    refreshToken: string | undefined,
    app: ClientAppId,
  ): Promise<RefreshTokenIdentity | null> {
    if (!refreshToken) return null;

    try {
      const payload = await this.jwtService.verifyAsync<RefreshTokenPayload>(refreshToken, {
        secret: this.refreshTokenSecret,
      });

      if (
        payload.typ !== 'refresh' ||
        payload.aud !== CLIENT_APPS[app].aud ||
        typeof payload.sub !== 'string' ||
        !payload.sub ||
        typeof payload.jti !== 'string' ||
        !payload.jti
      ) {
        return null;
      }

      return { sub: payload.sub, jti: payload.jti };
    } catch {
      return null;
    }
  }

  async refreshSessionWithUser(
    refreshToken: string | undefined,
    app: ClientAppId,
  ): Promise<{
    tokens: TokenPair;
    user: {
      id: string;
      name: string;
      role: string;
      avatarUrl: string | null;
    } & SessionClaims;
  }> {
    if (!refreshToken) {
      throw new UnauthorizedAppException(
        'Refresh token tidak ditemukan',
        ErrorCode.INVALID_TOKEN,
      );
    }

    let payload: RefreshTokenPayload;
    try {
      payload = await this.jwtService.verifyAsync<RefreshTokenPayload>(refreshToken, {
        secret: this.refreshTokenSecret,
      });
    } catch {
      throw new UnauthorizedAppException(
        'Refresh token tidak valid atau telah kedaluwarsa',
        ErrorCode.INVALID_TOKEN,
      );
    }

    if (payload.typ !== 'refresh' || payload.aud !== CLIENT_APPS[app].aud || !payload.jti) {
      throw new UnauthorizedAppException(
        'Refresh token tidak valid',
        ErrorCode.INVALID_TOKEN,
      );
    }

    // Refresh Token Rotation (RTR) & Anti-Theft Validation
    const newJti = randomBytes(16).toString('hex');
    const isRotated = await this.sessionStore.validateAndRotateRefreshToken(
      payload.sub,
      payload.jti,
      newJti,
      AuthSessionStore.REFRESH_TTL,
      app,
    );

    if (!isRotated) {
      throw new UnauthorizedAppException(
        'Sesi refresh token telah dicabut atau digunakan kembali secara tidak sah. Silakan login kembali.',
        ErrorCode.INVALID_TOKEN,
      );
    }

    const loaded = await this.claimsService.loadUserWithClaims(payload.sub);
    if (!loaded) {
      throw new UnauthorizedAppException('Sesi login tidak valid', ErrorCode.UNAUTHORIZED);
    }

    const { user, claims } = loaded;
    const aud = CLIENT_APPS[app].aud;

    const tokens: TokenPair = {
      accessToken: this.jwtService.sign(
        { ...claims, aud, typ: 'access', sid: newJti },
        { expiresIn: '15m' },
      ),
      refreshToken: this.jwtService.sign(
        { sub: claims.sub, aud, typ: 'refresh', jti: newJti },
        {
          secret: this.refreshTokenSecret,
          expiresIn: '30d',
        },
      ),
    };

    return {
      tokens,
      user: {
        id: user.id,
        name: user.name,
        role: claims.primaryRole,
        avatarUrl: user.profile?.profileImage || null,
        ...claims,
      },
    };
  }

  async revokeSession(userId: string, jti: string): Promise<void> {
    await this.sessionStore.revokeSession(userId, jti);
  }

  async hasActiveSession(userId: string, jti: string): Promise<boolean> {
    return this.sessionStore.hasActiveSession(userId, jti);
  }

  async isAccessSessionValid(
    userId: string,
    sid?: string,
    iatSec?: number,
  ): Promise<boolean> {
    return this.sessionStore.isAccessSessionValid(userId, sid, iatSec);
  }

  async ensureSessionGroup(userId: string, sourceJti: string): Promise<string | null> {
    return this.sessionStore.ensureSessionGroup(userId, sourceJti);
  }

  async revokeSessionOrGroup(userId: string, jti: string): Promise<number> {
    return this.sessionStore.revokeSessionOrGroup(userId, jti);
  }

  async revokeAllSessions(userId: string): Promise<void> {
    await this.sessionStore.revokeAllUserSessions(userId);
  }

  async revokeAppSessions(
    userId: string,
    app: ClientAppId,
    options?: { clientType?: 'web' | 'mobile' },
  ): Promise<string[]> {
    return this.sessionStore.revokeAppSessions(userId, app, options);
  }

  async verifyAccessToken(token: string, app: ClientAppId): Promise<SessionClaims> {
    let payload: AccessTokenPayload;
    try {
      payload = await this.jwtService.verifyAsync<AccessTokenPayload>(token);
    } catch {
      throw new UnauthorizedAppException(
        'Access token tidak valid atau telah kedaluwarsa',
        ErrorCode.INVALID_TOKEN,
      );
    }

    if (payload.typ !== 'access' || payload.aud !== CLIENT_APPS[app].aud) {
      throw new UnauthorizedAppException(
        'Access token tidak valid untuk aplikasi ini',
        ErrorCode.INVALID_TOKEN,
      );
    }

    if (
      !(await this.sessionStore.isAccessSessionValid(
        payload.sub,
        payload.sid,
        payload.iat,
      ))
    ) {
      throw new UnauthorizedAppException(
        'Sesi login telah berakhir atau dicabut. Silakan masuk kembali.',
        ErrorCode.INVALID_TOKEN,
      );
    }

    return payload;
  }
}
