import { ClientAppId } from '../session/client-app.js';
import { SessionClaims } from '../session/auth-claims.service.js';
import type { RegisterDto } from '../dto/register.dto.js';
import type { RegisterResult } from '../service/register.service.js';
import type { ClientRequestMeta } from '../service/password-auth.service.js';

export const AUTH_CONTRACT = 'AUTH_CONTRACT';

export interface TokenPair {
  accessToken: string;
  refreshToken: string;
}

export interface LockoutStatus {
  isLocked: boolean;
  remainingSeconds: number;
}

export interface IAuthContract {
  issueTokens(claims: SessionClaims, app: ClientAppId): Promise<TokenPair>;
  verifyAccessToken(token: string, app: ClientAppId): Promise<SessionClaims>;
  revokeUserSessions(userId: string): Promise<void>;
  isAccountLocked(email: string): Promise<LockoutStatus>;
  registerCustomer(dto: RegisterDto, meta?: ClientRequestMeta): Promise<RegisterResult>;
}
