import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ProductCatalogService } from '../service/product-catalog.service.js';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../../core/guards/permissions.guard.js';
import { RequirePermissions } from '../../../core/guards/require-permissions.decorator.js';

@Controller('admin/products')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class AdminProductsController {
  constructor(private readonly productsService: ProductCatalogService) {}

  @Get('discounts')
  @RequirePermissions({ action: 'product:read_all' })
  async getDiscountedProducts(
    @Query('page') page: string = '1',
    @Query('limit') limit: string = '20',
    @Query('search') search?: string,
  ) {
    return this.productsService.getDiscountedProducts(+page, +limit, search);
  }
}
