import { Injectable, Logger } from '@nestjs/common';
import { AuthSessionStore } from '../session/auth-session.store.js';
import {
  ForbiddenAppException,
  UnauthorizedAppException,
} from '../../../core/exceptions/app.exception.js';
import { ErrorCode } from '../../../core/exceptions/error-codes.js';
import { LockoutStatus } from '../contract/auth.contract.js';
import { SecurityAuditEvent, SecurityAuditService } from '../session/security-audit.service.js';

@Injectable()
export class BruteForceProtectionService {
  private readonly logger = new Logger(BruteForceProtectionService.name);

  constructor(
    private readonly sessionStore: AuthSessionStore,
    private readonly securityAuditService: SecurityAuditService,
  ) {}

  async assertNotLocked(email: string): Promise<void> {
    const remainingSeconds = await this.sessionStore.getLockoutTtl(email);
    if (remainingSeconds > 0) {
      throw new ForbiddenAppException(
        'Terlalu banyak percobaan login gagal. Akun dibatasi sementara demi keamanan, silakan coba lagi beberapa saat.',
        ErrorCode.ACCOUNT_LOCKED_OUT,
        {
          remainingSeconds,
          lockoutMinutes: Math.ceil(remainingSeconds / 60),
        },
      );
    }
  }

  async checkLockout(email: string): Promise<LockoutStatus> {
    const remainingSeconds = await this.sessionStore.getLockoutTtl(email);
    return {
      isLocked: remainingSeconds > 0,
      remainingSeconds,
    };
  }

  async handleFailedAttempt(
    email: string,
    auditContext?: Pick<SecurityAuditEvent, 'userId' | 'ipAddress' | 'userAgent' | 'details'>,
  ): Promise<never> {
    const result = await this.sessionStore.recordFailure(email);
    if (result.isLocked) {
      void this.securityAuditService
        .recordEvent({
          ...auditContext,
          email,
          action: 'ACCOUNT_LOCKED_OUT',
          status: 'BLOCKED',
          details: {
            ...auditContext?.details,
            lockoutMinutes: 15,
          },
        })
        .catch((err: unknown) => {
          const message = err instanceof Error ? err.message : String(err);
          this.logger.warn(`Failed to audit account lockout for ${email}: ${message}`);
        });

      throw new ForbiddenAppException(
        'Terlalu banyak percobaan login gagal. Akun dibatasi sementara selama 15 menit demi keamanan.',
        ErrorCode.ACCOUNT_LOCKED_OUT,
        {
          remainingSeconds: result.remainingSeconds,
          lockoutMinutes: 15,
        },
      );
    }

    const remainingAttempts = Math.max(0, AuthSessionStore.MAX_LOGIN_ATTEMPTS - result.attempts);
    throw new UnauthorizedAppException(
      `Email atau password salah. Sisa kesempatan mencoba: ${remainingAttempts} kali.`,
      ErrorCode.UNAUTHORIZED,
      { remainingAttempts },
    );
  }

  async handleSuccess(email: string): Promise<void> {
    await this.sessionStore.clearFailures(email);
  }
}
