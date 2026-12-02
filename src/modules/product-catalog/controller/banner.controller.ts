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
import { FileUploaderService } from '../../../core/infrastructure/file-gateway/file-uploader.service.js';

@Controller()
export class BannersController {
  private readonly logger = new Logger(BannersController.name);

  constructor(
    private readonly bannersService: BannersService,
    private readonly uploaderService: FileUploaderService,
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
  @RequirePermissions({ action: 'promotion:manage' })
  async uploadMedia(
    @Req() req: any,
    @Query('target') target?: string,
  ) {
    const normalizedTarget = target === 'mobile' ? 'mobile' : 'desktop';
    const folder = `banners/${normalizedTarget}`;
    const result = await this.uploaderService.uploadImageFromRequest(req, folder, {
      allowedMimeTypes: ['image/jpeg', 'image/png', 'image/webp', 'image/avif'],
      maxFileSizeBytes: 5 * 1024 * 1024,
    });
    return {
      ...result.data,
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
  @RequirePermissions({ action: 'promotion:manage' })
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
  @RequirePermissions({ action: 'promotion:read' })
  async getNextSequence() {
    return this.bannersService.getNextSequence();
  }

  @Get(['admin/banners', 'api/admin/banners'])
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions({ action: 'promotion:read' })
  async findAll(
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('status') status?: string,
    @Query('search') search?: string,
  ) {
    const pageNumber = page ? parseInt(page, 10) : 1;
    const limitNumber = limit ? parseInt(limit, 10) : 10;
    return this.bannersService.findAll(pageNumber, limitNumber, status, search);
  }

  @Put(['admin/banners/:id', 'api/admin/banners/:id'])
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions({ action: 'promotion:manage' })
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
  @RequirePermissions({ action: 'promotion:manage' })
  async reorderSequence(
    @Param('id') id: string,
    @Body() reorderDto: ReorderBannerSequenceDto,
  ) {
    const result = await this.bannersService.reorderSequence(id, reorderDto.direction);
    return presentReorderBannerResult(result);
  }

  @Patch(['admin/banners/:id', 'api/admin/banners/:id'])
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions({ action: 'promotion:manage' })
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
  @RequirePermissions({ action: 'promotion:manage' })
  async remove(@Param('id') id: string) {
    return this.bannersService.remove(id);
  }
}
