import { Controller, Post, Param, Req, UseGuards } from '@nestjs/common';
import { FileUploaderService } from '../../../core/infrastructure/file-gateway/file-uploader.service.js';
import { MEDIA_UPLOAD_POLICIES } from '../../../core/infrastructure/file-gateway/media-upload.policy.js';
import { MediaUploadRateLimiter } from '../../../core/infrastructure/file-gateway/media-upload-rate-limiter.service.js';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { CurrentUser } from '../../../common/decorators/current-user.decorator.js';
import type { AuthUser } from '../../../common/decorators/current-user.decorator.js';
import { ForbiddenAppException } from '../../../core/exceptions/app.exception.js';
import { ErrorCode } from '../../../core/exceptions/error-codes.js';

/**
 * Legacy-compatible alias for avatar upload.
 * Secured with JWT + strict anti-IDOR ownership check + shared upload rate limit + shared policy validation.
 */
@Controller('users/:userId/media')
@UseGuards(JwtAuthGuard)
export class UserMediaController {
  constructor(
    private readonly uploaderService: FileUploaderService,
    private readonly rateLimiter: MediaUploadRateLimiter,
  ) {}

  @Post('avatar')
  async uploadAvatar(
    @Param('userId') userId: string,
    @CurrentUser() currentUser: AuthUser,
    @Req() req: any,
  ) {
    const authUserId = currentUser.sub || currentUser.id;
    if (userId !== authUserId) {
      throw new ForbiddenAppException(
        'Anda tidak memiliki izin untuk mengunggah foto profil pengguna lain.',
        ErrorCode.FORBIDDEN,
        { userId },
      );
    }

    await this.rateLimiter.enforce(authUserId);

    const policy = MEDIA_UPLOAD_POLICIES['profile-avatar'];
    const result = await this.uploaderService.uploadWithPolicy(
      req,
      policy.resolveFolder(authUserId),
      policy,
    );

    return {
      success: true,
      message: 'Foto profil berhasil diunggah',
      data: result,
    };
  }
}
