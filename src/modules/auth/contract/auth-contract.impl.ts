import { Injectable } from '@nestjs/common';
import { IAuthContract, TokenPair, LockoutStatus } from './auth.contract.js';
import { TokenService } from '../service/token.service.js';
import { BruteForceProtectionService } from '../service/brute-force-protection.service.js';
import { RegisterService, RegisterResult } from '../service/register.service.js';
import { SessionClaims } from '../session/auth-claims.service.js';
import { ClientAppId } from '../session/client-app.js';
import { RegisterDto } from '../dto/register.dto.js';
import { ClientRequestMeta } from '../service/password-auth.service.js';

@Injectable()
export class AuthContractImpl implements IAuthContract {
  constructor(
    private readonly tokenService: TokenService,
    private readonly bruteForce: BruteForceProtectionService,
    private readonly registerService: RegisterService,
  ) {}

  async issueTokens(claims: SessionClaims, app: ClientAppId): Promise<TokenPair> {
    return this.tokenService.issueTokens(claims, app);
  }

  async verifyAccessToken(token: string, app: ClientAppId): Promise<SessionClaims> {
    return this.tokenService.verifyAccessToken(token, app);
  }

  async revokeUserSessions(userId: string): Promise<void> {
    return this.tokenService.revokeAllSessions(userId);
  }

  async isAccountLocked(email: string): Promise<LockoutStatus> {
    return this.bruteForce.checkLockout(email);
  }

  async registerCustomer(dto: RegisterDto, meta?: ClientRequestMeta): Promise<RegisterResult> {
    return this.registerService.register(dto, meta);
  }
}
