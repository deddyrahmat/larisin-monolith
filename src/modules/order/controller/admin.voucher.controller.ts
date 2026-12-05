import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../../core/guards/permissions.guard.js';
import { RequirePermissions } from '../../../core/guards/require-permissions.decorator.js';
import { CurrentActor } from '../../../core/decorators/current-actor.decorator.js';
import type { ActorContext } from '../../../core/decorators/current-actor.decorator.js';
import {
  AdminVoucherQueryDto,
  CreateVoucherDto,
  UpdateVoucherDto,
  UpdateVoucherStatusDto,
} from '../dto/voucher.dto.js';
import { VoucherService } from '../service/voucher.service.js';

/**
 * Platform-Admin-only Voucher Management Controller (RC-01 & RC-03).
 *
 * Enforces Strict Portal Segregation Direction 2 (`isGlobalOnly: true`), ensuring
 * Vendor/Shop roles holding tenant `promotion:manage` can NEVER create, edit, or
 * view draft platform-funded vouchers.
 */
@Controller('admin/vouchers')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class AdminVoucherController {
  constructor(private readonly voucherService: VoucherService) {}

  @Get()
  @RequirePermissions({ action: 'promotion:read', isGlobalOnly: true })
  async getAdminVouchers(@Query() query: AdminVoucherQueryDto) {
    return this.voucherService.getAdminVouchers(query);
  }

  @Get(':id')
  @RequirePermissions({ action: 'promotion:read', isGlobalOnly: true })
  async getAdminVoucherById(@Param('id') id: string) {
    return this.voucherService.getAdminVoucherById(id);
  }

  @Post()
  @RequirePermissions({ action: 'promotion:manage', isGlobalOnly: true })
  async createVoucher(
    @Body() dto: CreateVoucherDto,
    @CurrentActor() actor: ActorContext,
  ) {
    return this.voucherService.createVoucher(dto, actor);
  }

  @Put(':id')
  @RequirePermissions({ action: 'promotion:manage', isGlobalOnly: true })
  async updateVoucher(
    @Param('id') id: string,
    @Body() dto: UpdateVoucherDto,
    @CurrentActor() actor: ActorContext,
  ) {
    return this.voucherService.updateVoucher(id, dto, actor);
  }

  @Patch(':id/status')
  @RequirePermissions({ action: 'promotion:manage', isGlobalOnly: true })
  async updateVoucherStatus(
    @Param('id') id: string,
    @Body() dto: UpdateVoucherStatusDto,
    @CurrentActor() actor: ActorContext,
  ) {
    return this.voucherService.updateVoucherStatus(id, dto.isActive, actor);
  }

  @Post(':id/end')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions({ action: 'promotion:manage', isGlobalOnly: true })
  async endVoucherNow(
    @Param('id') id: string,
    @CurrentActor() actor: ActorContext,
  ) {
    return this.voucherService.endVoucherNow(id, actor);
  }

  @Delete(':id')
  @RequirePermissions({ action: 'promotion:manage', isGlobalOnly: true })
  async deleteVoucher(@Param('id') id: string) {
    return this.voucherService.deleteVoucher(id);
  }
}
