import {
  Injectable,
  CanActivate,
  ExecutionContext,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import type { FastifyRequest } from 'fastify';
import { UnauthorizedAppException } from '../../core/exceptions/app.exception.js';
import { ErrorCode } from '../../core/exceptions/error-codes.js';
import { AuthCookieService } from './session/auth-cookie.service.js';
import { AuthSessionStore } from './session/auth-session.store.js';
import { resolveClientApp, CLIENT_APPS } from './session/client-app.js';
import { resolveAuthSigningSecrets } from './session/auth-secrets.config.js';

interface RequestWithUser extends FastifyRequest {
  user?: Record<string, unknown>;
}

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    private readonly cookies: AuthCookieService,
    private readonly sessionStore: AuthSessionStore,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<RequestWithUser>();
    const app = resolveClientApp(request);

    const token = this.extractBearer(request) ?? this.cookies.readAccess(request, app);

    if (!token) {
      throw new UnauthorizedAppException(
        'Missing authentication token',
        ErrorCode.UNAUTHORIZED,
      );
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

      // If it's the new style token, check type and audience
      if (payload.typ) {
        if (payload.typ !== 'access') {
          throw new UnauthorizedAppException('Wrong token type', ErrorCode.INVALID_TOKEN);
        }
        if (payload.aud !== CLIENT_APPS[app].aud) {
          throw new UnauthorizedAppException(
            'Token mismatch for client app',
            ErrorCode.SESSION_AUDIENCE_MISMATCH,
          );
        }
      }

      if (
        payload.sid !== undefined &&
        (typeof payload.sid !== 'string' || payload.sid.length === 0)
      ) {
        throw new UnauthorizedAppException('Invalid token session', ErrorCode.INVALID_TOKEN);
      }

      if (
        !(await this.sessionStore.isAccessSessionValid(
          payload.sub,
          payload.sid,
          payload.iat,
        ))
      ) {
        throw new UnauthorizedAppException(
          'Session revoked or expired',
          ErrorCode.INVALID_TOKEN,
        );
      }

      request.user = {
        ...payload,
        id: payload.sub,
        userId: payload.sub,
        sid: payload.sid,
      };
    } catch (error) {
      if (error instanceof UnauthorizedAppException) {
        throw error;
      }
      throw new UnauthorizedAppException(
        'Invalid or expired token',
        ErrorCode.INVALID_TOKEN,
      );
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
