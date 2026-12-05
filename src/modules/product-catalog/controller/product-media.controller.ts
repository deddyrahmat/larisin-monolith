import {
  Controller,
  Post,
  Param,
  Req,
  Body,
  UseGuards,
} from '@nestjs/common';
import { FileUploaderService } from '../../../core/infrastructure/file-gateway/file-uploader.service.js';
import { MediaUploadRateLimiter } from '../../../core/infrastructure/file-gateway/media-upload-rate-limiter.service.js';
import { PRODUCT_CATALOG_MEDIA_POLICIES } from '../../../core/infrastructure/file-gateway/media-upload.policy.js';
import {
  BadRequestAppException,
  ForbiddenAppException,
  NotFoundAppException,
} from '../../../core/exceptions/app.exception.js';
import { ErrorCode } from '../../../core/exceptions/error-codes.js';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../../core/guards/permissions.guard.js';
import { RequirePermissions } from '../../../core/guards/require-permissions.decorator.js';
import { CurrentActor } from '../../../core/decorators/current-actor.decorator.js';
import type { ActorContext } from '../../../core/decorators/current-actor.decorator.js';
import { ProductPrismaService } from '../repository/product-prisma.service.js';
import {
  SAFE_PRODUCT_ID_REGEX,
  isAuthorizedForShopAction,
} from '../domain/catalog-query.policy.js';
import {
  InitiateProductVideoUploadDto,
  CompleteProductVideoUploadDto,
} from '../dto/product-media.dto.js';

@Controller('products/:productId/media')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class ProductMediaController {
  constructor(
    private readonly uploaderService: FileUploaderService,
    private readonly uploadRateLimiter: MediaUploadRateLimiter,
    private readonly prisma: ProductPrismaService,
  ) {}

  /**
   * P0-1: Enforces path-traversal protection (`SAFE_PRODUCT_ID_REGEX`), product existence,
   * and strict DB-backed shop ownership + tenant permission check before any upload.
   */
  private async assertOwnedProduct(
    productId: string,
    actor: ActorContext,
  ): Promise<{ id: string; shopId: string }> {
    if (!SAFE_PRODUCT_ID_REGEX.test(productId)) {
      throw new BadRequestAppException(
        'Format ID produk tidak valid',
        ErrorCode.VALIDATION_ERROR,
      );
    }

    const product = await this.prisma.product.findUnique({
      where: { id: productId },
      select: { id: true, shopId: true, deletedAt: true },
    });

    if (!product || product.deletedAt || !product.shopId) {
      throw new NotFoundAppException(
        'Produk tidak ditemukan',
        ErrorCode.PRODUCT_NOT_FOUND,
        { productId },
      );
    }

    const productShopId: string = product.shopId;
    const hasTenantMap =
      actor.tenantPermissions && Object.keys(actor.tenantPermissions).length > 0;
    const isAuthorized = hasTenantMap
      ? isAuthorizedForShopAction(actor.tenantPermissions, productShopId, [
          'product:update',
          'product:create',
        ])
      : Boolean(actor.shopId && actor.shopId === productShopId);

    if (!isAuthorized) {
      throw new ForbiddenAppException(
        'Anda tidak memiliki izin mengelola media untuk produk ini',
        ErrorCode.INSUFFICIENT_PERMISSION,
        { productId },
      );
    }

    return { id: product.id, shopId: productShopId };
  }

  @Post('image')
  @RequirePermissions(
    { action: 'product:update', isTenantSpecific: true },
    { action: 'product:create', isTenantSpecific: true },
  )
  async uploadImage(
    @Param('productId') productId: string,
    @CurrentActor() actor: ActorContext,
    @Req() req: any,
  ) {
    await this.assertOwnedProduct(productId, actor);
    await this.uploadRateLimiter.enforce(
      actor.userId,
      undefined,
      undefined,
      'product-catalog',
    );

    return this.uploaderService.uploadWithPolicy(
      req,
      `products/${productId}/images`,
      PRODUCT_CATALOG_MEDIA_POLICIES.productImage,
    );
  }

  @Post('video/initiate')
  @RequirePermissions(
    { action: 'product:update', isTenantSpecific: true },
    { action: 'product:create', isTenantSpecific: true },
  )
  async initiateVideoUpload(
    @Param('productId') productId: string,
    @Body() dto: InitiateProductVideoUploadDto,
    @CurrentActor() actor: ActorContext,
  ) {
    await this.assertOwnedProduct(productId, actor);
    await this.uploadRateLimiter.enforce(
      actor.userId,
      undefined,
      undefined,
      'product-catalog',
    );

    const targetFolder = `products/${productId}/videos`;
    return this.uploaderService.initiateVideoUpload(
      dto.fileName,
      dto.mimeType,
      dto.fileSize,
      targetFolder,
    );
  }

  @Post('video/complete')
  @RequirePermissions(
    { action: 'product:update', isTenantSpecific: true },
    { action: 'product:create', isTenantSpecific: true },
  )
  async completeVideoUpload(
    @Param('productId') productId: string,
    @Body() dto: CompleteProductVideoUploadDto,
    @CurrentActor() actor: ActorContext,
  ) {
    await this.assertOwnedProduct(productId, actor);
    await this.uploadRateLimiter.enforce(
      actor.userId,
      undefined,
      undefined,
      'product-catalog',
    );

    const expectedPrefix = `products/${productId}/videos/`;
    if (
      dto.filePath.includes('..') ||
      dto.filePath.includes('\\') ||
      !dto.filePath.startsWith(expectedPrefix)
    ) {
      throw new BadRequestAppException(
        'Path file video tidak valid untuk produk ini',
        ErrorCode.VALIDATION_ERROR,
      );
    }

    return this.uploaderService.completeVideoUpload(
      dto.uploadId,
      dto.filePath,
      dto.originalName,
      dto.size,
      dto.mimeType,
      dto.parts,
    );
  }
}
