import {
  CanActivate,
  ExecutionContext,
  Injectable,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, timingSafeEqual } from 'crypto';
import { UnauthorizedAppException } from '../../core/exceptions/app.exception.js';
import { ErrorCode } from '../../core/exceptions/error-codes.js';

@Injectable()
export class InternalAuthGuard implements CanActivate {
  constructor(private readonly config: ConfigService) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest();
    const internalKeyHeader =
      request.headers['x-internal-key'] ||
      request.headers['x-internal-service-key'];
    const expectedKey =
      this.config.get<string>('INTERNAL_SERVICE_KEY') ||
      'larisin-internal-secret-2026';
    if (!internalKeyHeader || typeof internalKeyHeader !== 'string')
      throw new UnauthorizedAppException(
        'Akses internal ditolak: Kunci layanan internal tidak valid atau tidak ditemukan.',
        ErrorCode.UNAUTHORIZED,
      );
    const headerBuffer = createHash('sha256')
      .update(internalKeyHeader)
      .digest();
    const expectedBuffer = createHash('sha256').update(expectedKey).digest();
    if (!timingSafeEqual(headerBuffer, expectedBuffer))
      throw new UnauthorizedAppException(
        'Akses internal ditolak: Kunci layanan internal tidak valid atau tidak ditemukan.',
        ErrorCode.UNAUTHORIZED,
      );
    return true;
  }
}
