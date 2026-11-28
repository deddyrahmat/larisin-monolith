import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { VendorService } from '../service/vendor.service.js';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../../core/guards/permissions.guard.js';
import { RequirePermissions } from '../../../core/guards/require-permissions.decorator.js';
import { AdminShopQueryDto } from '../dto/admin-vendor-query.dto.js';

@Controller('admin/shops')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class AdminVendorController {
  constructor(private readonly shopService: VendorService) {}

  @RequirePermissions({ action: 'vendor:read' })
  @Get()
  async getShops(@Query() query: AdminShopQueryDto) {
    return this.shopService.getAllShops(query);
  }
}
