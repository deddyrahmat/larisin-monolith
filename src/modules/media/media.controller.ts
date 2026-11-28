import {
  Controller,
  Post,
  Param,
  Req,
  UseGuards,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { HttpService } from '@nestjs/axios';
import { JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import type { AuthUser } from '../../common/decorators/current-user.decorator.js';
import { isPlatformAdminOrStaff } from '../../core/auth/portal-policy.js';
import {
  BadRequestAppException,
  ForbiddenAppException,
} from '../../core/exceptions/app.exception.js';
import { ErrorCode } from '../../core/exceptions/error-codes.js';
import { FileGatewayAdapter } from '../../core/infrastructure/file-gateway/file-gateway.adapter.js';
import { FileUploaderService } from '../../core/infrastructure/file-gateway/file-uploader.service.js';
import {
  isMediaUploadContext,
  MEDIA_UPLOAD_POLICIES,
} from '../../core/infrastructure/file-gateway/media-upload.policy.js';
import { MediaUploadRateLimiter } from '../../core/infrastructure/file-gateway/media-upload-rate-limiter.service.js';

@Controller('media')
@UseGuards(JwtAuthGuard)
export class MediaController {
  private readonly logger = new Logger(MediaController.name);
  private readonly adapterCache = new Map<string, FileGatewayAdapter>();

  constructor(
    private readonly uploaderService: FileUploaderService,
    private readonly configService: ConfigService,
    private readonly httpService: HttpService,
    private readonly rateLimiter: MediaUploadRateLimiter,
  ) {}

  private resolveStorageAdapter(tokenEnvKey: string): FileGatewayAdapter | undefined {
    const cached = this.adapterCache.get(tokenEnvKey);
    if (cached) {
      return cached;
    }

    const baseUrl = this.configService.get<string>('FILE_GATEWAY_BASE_URL');
    const token =
      this.configService.get<string>(tokenEnvKey) ||
      this.configService.get<string>('USER_FILE_GATEWAY_TOKEN') ||
      this.configService.get<string>('CHAT_FILE_GATEWAY_TOKEN') ||
      this.configService.get<string>('PRODUCT_FILE_GATEWAY_TOKEN');

    if (!baseUrl || !token) {
      return undefined;
    }

    const adapter = new FileGatewayAdapter(baseUrl, token, this.httpService);
    this.adapterCache.set(tokenEnvKey, adapter);
    return adapter;
  }

  @Post('upload/:context')
  async uploadStatelessMedia(
    @Param('context') context: string,
    @CurrentUser() user: AuthUser,
    @Req() req: any,
  ) {
    if (!isMediaUploadContext(context)) {
      throw new BadRequestAppException(
        `Konteks upload "${context}" tidak valid`,
        ErrorCode.BAD_REQUEST,
        { context },
      );
    }

    const policy = MEDIA_UPLOAD_POLICIES[context];
    const userId = user.sub || user.id;

    if (
      policy.blockPlatformStaff &&
      isPlatformAdminOrStaff(
        user.primaryRole || (user as any).role,
        (user as any).global_permissions,
      )
    ) {
      throw new ForbiddenAppException(
        'Akun Admin/Staf Platform tidak diperbolehkan mengunggah berkas onboarding toko.',
        ErrorCode.SELLER_CENTER_NOT_ELIGIBLE,
      );
    }

    await this.rateLimiter.enforce(userId);

    const storageAdapter = this.resolveStorageAdapter(policy.tokenEnvKey);
    const result = await this.uploaderService.uploadWithPolicy(
      req,
      policy.resolveFolder(userId),
      policy,
      storageAdapter,
    );

    if (policy.isSensitivePii) {
      this.logger.log(
        `[PII_MEDIA_UPLOAD] context=${policy.context} userId=${userId} fileId=${result.fileId}`,
      );
    }

    return {
      success: true,
      message: 'File berhasil diunggah',
      data: result,
    };
  }
}
