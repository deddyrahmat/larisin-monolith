import {
  Controller,
  Get,
  Post,
  Put,
  Body,
  Patch,
  Param,
  Delete,
  Query,
  UseGuards,
  HttpCode,
  Req,
  Logger,
} from '@nestjs/common';

import { BannersService } from '../service/banner.service.js';
import { presentReorderBannerResult } from '../presenter/banner.presenter.js';
import {
  CreateBannerDto,
  UpdateBannerDto,
  BannerQueryDto,
  ReorderBannerSequenceDto,
} from '../dto/banner.dto.js';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../../core/guards/permissions.guard.js';
import { RequirePermissions } from '../../../core/guards/require-permissions.decorator.js';
import { CurrentActor } from '../../../core/decorators/current-actor.decorator.js';
import type { ActorContext } from '../../../core/decorators/current-actor.decorator.js';
import { FileUploaderService } from '../../../core/infrastructure/file-gateway/file-uploader.service.js';
import { MediaUploadRateLimiter } from '../../../core/infrastructure/file-gateway/media-upload-rate-limiter.service.js';
import { PRODUCT_CATALOG_MEDIA_POLICIES } from '../../../core/infrastructure/file-gateway/media-upload.policy.js';
import { parseSafePositiveInt } from '../domain/catalog-query.policy.js';

@Controller()
export class BannersController {
  private readonly logger = new Logger(BannersController.name);

  constructor(
    private readonly bannersService: BannersService,
    private readonly uploaderService: FileUploaderService,
    private readonly uploadRateLimiter: MediaUploadRateLimiter,
  ) {}

  // --- Public Endpoints (Standard 2026: /api/v1/banners) ---

  @Get(['banners', 'promos', 'api/banners', 'api/promos'])
  async getActiveBanners(@Query() query: BannerQueryDto) {
    return this.bannersService.getActiveBanners(query);
  }

  @Patch(['banners/:id/click', 'promos/:id/click', 'api/banners/:id/click'])
  @HttpCode(204)
  async trackClick(@Param('id') id: string) {
    await this.bannersService.trackClick(id);
  }

  @Post(['banners/:id/click', 'promos/:id/click', 'api/banners/:id/click'])
  @HttpCode(204)
  async trackClickPost(@Param('id') id: string) {
    await this.bannersService.trackClick(id);
  }

  // --- Admin Endpoints (Standard 2026: /api/v1/admin/banners) ---

  /**
   * Endpoint upload gambar banner (Desktop / Mobile) terpisah sesuai Standar 2026
   * POST /api/v1/admin/banners/media?target=desktop
   */
  @Post(['admin/banners/media', 'api/admin/banners/media'])
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions({ action: 'promotion:manage', isGlobalOnly: true })
  async uploadMedia(
    @Req() req: any,
    @CurrentActor() actor: ActorContext,
    @Query('target') target?: string,
  ) {
    await this.uploadRateLimiter.enforce(actor.userId);
    const normalizedTarget = target === 'mobile' ? 'mobile' : 'desktop';
    const folder = `banners/${normalizedTarget}`;
    const policy =
      normalizedTarget === 'mobile'
        ? PRODUCT_CATALOG_MEDIA_POLICIES.bannerMobile
        : PRODUCT_CATALOG_MEDIA_POLICIES.bannerDesktop;

    const result = await this.uploaderService.uploadWithPolicy(
      req,
      folder,
      policy,
    );
    return {
      ...result,
      target: normalizedTarget,
      recommendedAspectRatio: normalizedTarget === 'mobile' ? '2:1' : '16:6',
    };
  }

  /**
   * Pembuatan banner dengan standard JSON Payload (Clean Architecture)
   * POST /api/v1/admin/banners
   */
  @Post(['admin/banners', 'api/admin/banners'])
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions({ action: 'promotion:manage', isGlobalOnly: true })
  async create(
    @Body() createBannerDto: CreateBannerDto,
  ) {
    if (createBannerDto.sequence !== undefined) {
      createBannerDto.sequence = Number(createBannerDto.sequence);
    }

    return this.bannersService.create(createBannerDto);
  }

  @Get(['admin/banners/next-sequence', 'api/admin/banners/next-sequence'])
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions({ action: 'promotion:read', isGlobalOnly: true })
  async getNextSequence() {
    return this.bannersService.getNextSequence();
  }

  @Get(['admin/banners', 'api/admin/banners'])
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions({ action: 'promotion:read', isGlobalOnly: true })
  async findAll(
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('status') status?: string,
    @Query('search') search?: string,
  ) {
    const pageNumber = parseSafePositiveInt(page, 1, 10_000);
    const limitNumber = parseSafePositiveInt(limit, 10, 100);
    return this.bannersService.findAll(pageNumber, limitNumber, status, search);
  }

  @Put(['admin/banners/:id', 'api/admin/banners/:id'])
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions({ action: 'promotion:manage', isGlobalOnly: true })
  async updatePut(
    @Param('id') id: string,
    @Body() updateBannerDto: UpdateBannerDto,
  ) {
    if (updateBannerDto.sequence !== undefined) {
      updateBannerDto.sequence = Number(updateBannerDto.sequence);
    }

    return this.bannersService.update(id, updateBannerDto);
  }

  @Patch(['admin/banners/:id/sequence', 'api/admin/banners/:id/sequence'])
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions({ action: 'promotion:manage', isGlobalOnly: true })
  async reorderSequence(
    @Param('id') id: string,
    @Body() reorderDto: ReorderBannerSequenceDto,
  ) {
    const result = await this.bannersService.reorderSequence(id, reorderDto.direction);
    return presentReorderBannerResult(result);
  }

  @Patch(['admin/banners/:id', 'api/admin/banners/:id'])
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions({ action: 'promotion:manage', isGlobalOnly: true })
  async update(
    @Param('id') id: string,
    @Body() updateBannerDto: UpdateBannerDto,
  ) {
    if (updateBannerDto.sequence !== undefined) {
      updateBannerDto.sequence = Number(updateBannerDto.sequence);
    }

    return this.bannersService.update(id, updateBannerDto);
  }

  @Delete(['admin/banners/:id', 'api/admin/banners/:id'])
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions({ action: 'promotion:manage', isGlobalOnly: true })
  async remove(@Param('id') id: string) {
    return this.bannersService.remove(id);
  }
}
