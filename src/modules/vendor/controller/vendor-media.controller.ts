import {
  Controller,
  Post,
  Param,
  Req,
  UseGuards,
  ParseEnumPipe,
  Logger,
} from '@nestjs/common';
import { FileUploaderService } from '../../../core/infrastructure/file-gateway/file-uploader.service.js';
import {
  MEDIA_UPLOAD_POLICIES,
  VENDOR_SHOP_MEDIA_POLICIES,
} from '../../../core/infrastructure/file-gateway/media-upload.policy.js';
import { MediaUploadRateLimiter } from '../../../core/infrastructure/file-gateway/media-upload-rate-limiter.service.js';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { CurrentUser } from '../../../common/decorators/current-user.decorator.js';
import type { AuthUser } from '../../../common/decorators/current-user.decorator.js';
import { ForbiddenAppException } from '../../../core/exceptions/app.exception.js';
import { ErrorCode } from '../../../core/exceptions/error-codes.js';
import { isPlatformAdminOrStaff } from '../../../core/auth/portal-policy.js';
import { ShopOwnershipGuard } from '../guards/shop-ownership.guard.js';

export enum MediaKind {
  KTP = 'ktp',
  NPWP = 'npwp',
  LOGO = 'logo',
  BANNER = 'banner',
  DOCUMENT = 'document',
}

const ONBOARDING_CONTEXT_BY_KIND = {
  [MediaKind.KTP]: 'vendor-onboarding-ktp',
  [MediaKind.NPWP]: 'vendor-onboarding-npwp',
  [MediaKind.DOCUMENT]: 'vendor-onboarding-ktp',
  [MediaKind.LOGO]: 'vendor-onboarding-logo',
  [MediaKind.BANNER]: 'vendor-onboarding-banner',
} as const;

@Controller('vendors')
@UseGuards(JwtAuthGuard)
export class VendorMediaController {
  private readonly logger = new Logger(VendorMediaController.name);

  constructor(
    private readonly uploaderService: FileUploaderService,
    private readonly rateLimiter: MediaUploadRateLimiter,
  ) {}

  /**
   * Backward-compatible onboarding media alias (delegates to shared policy, rate limiter & stream-safe engine).
   */
  @Post('onboarding/media/:kind')
  async uploadOnboarding(
    @CurrentUser() u: AuthUser,
    @Param('kind', new ParseEnumPipe(MediaKind)) kind: MediaKind,
    @Req() req: any,
  ) {
    if (
      isPlatformAdminOrStaff(
        u.primaryRole || (u as any).role,
        (u as any).global_permissions,
      )
    ) {
      throw new ForbiddenAppException(
        'Akun Admin/Staf Platform tidak diperbolehkan mengunggah berkas onboarding toko.',
        ErrorCode.SELLER_CENTER_NOT_ELIGIBLE,
      );
    }

    const policyKey = ONBOARDING_CONTEXT_BY_KIND[kind];
    const policy = MEDIA_UPLOAD_POLICIES[policyKey];
    const userId = u.sub || u.id;

    await this.rateLimiter.enforce(userId);

    const result = await this.uploaderService.uploadWithPolicy(
      req,
      `vendors/pending/${userId}/${kind}`,
      policy,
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

  /**
   * Domain-scoped shop media upload (enforces ShopOwnershipGuard, rate limiter, PII audit & shared uploadWithPolicy).
   */
  @UseGuards(ShopOwnershipGuard)
  @Post(':shopId/media/:kind')
  async uploadForShop(
    @CurrentUser() u: AuthUser,
    @Param('shopId') shopId: string,
    @Param('kind', new ParseEnumPipe(MediaKind)) kind: MediaKind,
    @Req() req: any,
  ) {
    const policy = VENDOR_SHOP_MEDIA_POLICIES[kind];
    const userId = u?.sub || u?.id || shopId;

    await this.rateLimiter.enforce(userId);

    const result = await this.uploaderService.uploadWithPolicy(
      req,
      `vendors/${shopId}/${kind}`,
      policy,
    );

    if (policy.isSensitivePii) {
      this.logger.log(
        `[PII_MEDIA_UPLOAD] context=${policy.context} userId=${userId} shopId=${shopId} fileId=${result.fileId}`,
      );
    }

    return {
      success: true,
      message: 'File berhasil diunggah',
      data: result,
    };
  }
}
