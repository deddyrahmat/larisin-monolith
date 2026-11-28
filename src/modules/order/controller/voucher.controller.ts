import {
  Controller,
  Get,
  Post,
  Put,
  Delete,
  Param,
  Body,
  Query,
  UseGuards,
  Request,
  UnauthorizedException,
} from '@nestjs/common';
import { ParentOrderService } from '../service/parent-order.service.js';
import { OptionalJwtAuthGuard } from '../../auth/optional-jwt-auth.guard.js';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../../core/guards/permissions.guard.js';
import { RequirePermissions } from '../../../core/guards/require-permissions.decorator.js';
import { CreateVoucherDto, UpdateVoucherDto, VoucherQueryDto } from '../dto/voucher.dto.js';

@Controller()
export class VoucherController {
  constructor(private readonly parentOrderService: ParentOrderService) {}

  // Standard 2026: Multi-route alias to support both /api/v1/vouchers, /api/v1/orders/vouchers, and /api/v1/admin/vouchers
  @Get([
    'vouchers',
    'orders/vouchers',
    'admin/vouchers',
    'api/vouchers',
    'api/orders/vouchers',
    'api/admin/vouchers',
  ])
  async getActiveVouchers(@Query() query: VoucherQueryDto) {
    return this.parentOrderService.getActiveVouchers(query);
  }

  @Get([
    'vouchers/:id',
    'orders/vouchers/:id',
    'admin/vouchers/:id',
    'api/vouchers/:id',
    'api/orders/vouchers/:id',
    'api/admin/vouchers/:id',
  ])
  async getVoucherById(@Param('id') id: string) {
    return this.parentOrderService.getVoucherById(id);
  }

  @Post([
    'vouchers/validate',
    'orders/vouchers/validate',
    'api/vouchers/validate',
    'api/orders/vouchers/validate',
  ])
  async validateVoucher(@Body() body: any) {
    return this.parentOrderService.validateVoucherForCart(body);
  }

  @Post([
    'vouchers',
    'orders/vouchers',
    'admin/vouchers',
    'api/vouchers',
    'api/orders/vouchers',
    'api/admin/vouchers',
  ])
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions({ action: 'promotion:manage' })
  async createVoucher(@Body() createVoucherDto: CreateVoucherDto) {
    return this.parentOrderService.createVoucher(createVoucherDto);
  }

  @Put([
    'vouchers/:id',
    'orders/vouchers/:id',
    'admin/vouchers/:id',
    'api/vouchers/:id',
    'api/orders/vouchers/:id',
    'api/admin/vouchers/:id',
  ])
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions({ action: 'promotion:manage' })
  async updateVoucher(
    @Param('id') id: string,
    @Body() updateVoucherDto: UpdateVoucherDto,
  ) {
    return this.parentOrderService.updateVoucher(id, updateVoucherDto);
  }

  @Delete([
    'vouchers/:id',
    'orders/vouchers/:id',
    'admin/vouchers/:id',
    'api/vouchers/:id',
    'api/orders/vouchers/:id',
    'api/admin/vouchers/:id',
  ])
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions({ action: 'promotion:manage' })
  async deleteVoucher(@Param('id') id: string) {
    return this.parentOrderService.deleteVoucher(id);
  }

  @Get([
    'vouchers/my',
    'orders/vouchers/my',
    'api/vouchers/my',
    'api/orders/vouchers/my',
  ])
  @UseGuards(OptionalJwtAuthGuard)
  async getMyVouchers(
    @Request() req: any,
    @Query('userId') queryUserId?: string,
    @Query('includeUsed') includeUsedParam?: string,
  ) {
    const userId =
      req.user?.id ||
      req.user?.userId ||
      queryUserId ||
      req.headers['x-user-id'];

    if (!userId) {
      return [];
    }

    const includeUsed =
      includeUsedParam === 'true' || includeUsedParam === '1';
    return this.parentOrderService.getUserClaimedVouchers(userId, includeUsed);
  }

  @Post([
    'vouchers/:id/claim',
    'orders/vouchers/:id/claim',
    'api/vouchers/:id/claim',
    'api/orders/vouchers/:id/claim',
  ])
  @UseGuards(OptionalJwtAuthGuard)
  async claimVoucher(
    @Request() req: any,
    @Param('id') voucherId: string,
    @Query('userId') queryUserId?: string,
    @Body('userId') bodyUserId?: string,
  ) {
    const userId =
      req.user?.id ||
      req.user?.userId ||
      queryUserId ||
      bodyUserId ||
      req.headers['x-user-id'];

    if (!userId) {
      throw new UnauthorizedException(
        'Pengguna harus login untuk mengklaim voucher',
      );
    }
    return this.parentOrderService.claimVoucher(userId, voucherId);
  }
}
