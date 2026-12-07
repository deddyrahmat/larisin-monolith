import {
  Injectable,
  CanActivate,
  ExecutionContext,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import type { FastifyRequest } from 'fastify';
import { AuthCookieService } from './session/auth-cookie.service.js';
import { AuthSessionStore } from './session/auth-session.store.js';
import { resolveClientApp, CLIENT_APPS } from './session/client-app.js';
import { resolveAuthSigningSecrets } from './session/auth-secrets.config.js';

interface RequestWithUser extends FastifyRequest {
  user?: Record<string, unknown>;
}

/**
 * OptionalJwtAuthGuard:
 * Mengidentifikasi user dari Bearer Token atau Auth Cookie jika ada,
 * tanpa melempar Exception jika token tidak disediakan (mendukung guest / optional authentication).
 */
@Injectable()
export class OptionalJwtAuthGuard implements CanActivate {
  constructor(
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    private readonly cookies: AuthCookieService,
    private readonly sessionStore: AuthSessionStore,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<RequestWithUser>();
    const app = resolveClientApp(request);

    const token =
      this.extractBearer(request) ?? this.cookies.readAccess(request, app);

    if (!token) {
      return true;
    }

    try {
      const payload = await this.jwtService.verifyAsync<{
        sub: string;
        sid?: string;
        iat?: number;
        typ?: string;
        aud?: string;
        [key: string]: unknown;
      }>(token, {
        secret: resolveAuthSigningSecrets({
          accessTokenSecret: this.configService.get<string>('JWT_SECRET'),
          refreshTokenSecret: this.configService.get<string>('JWT_REFRESH_SECRET'),
        }).accessToken,
      });

      if (payload.typ && payload.typ !== 'access') {
        return true;
      }
      if (payload.aud && CLIENT_APPS[app] && payload.aud !== CLIENT_APPS[app].aud) {
        return true;
      }

      if (
        payload.sid !== undefined &&
        (typeof payload.sid !== 'string' || payload.sid.length === 0)
      ) {
        return true;
      }

      if (
        !(await this.sessionStore.isAccessSessionValid(
          payload.sub,
          payload.sid,
          payload.iat,
        ))
      ) {
        return true;
      }

      request.user = {
        ...payload,
        id: payload.sub,
        userId: payload.sub,
        sid: payload.sid,
      };
    } catch {
      // Abaikan error parsing token untuk mode opsional
    }

    return true;
  }

  private extractBearer(request: FastifyRequest): string | undefined {
    const authHeader = request.headers.authorization;
    if (typeof authHeader !== 'string') return undefined;
    const [type, token] = authHeader.split(' ');
    return type === 'Bearer' ? token : undefined;
  }
}
