import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ProductCatalogService } from '../service/product-catalog.service.js';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../../core/guards/permissions.guard.js';
import { RequirePermissions } from '../../../core/guards/require-permissions.decorator.js';
import { CurrentActor } from '../../../core/decorators/current-actor.decorator.js';
import type { ActorContext } from '../../../core/decorators/current-actor.decorator.js';
import { BadRequestAppException } from '../../../core/exceptions/app.exception.js';
import { ErrorCode } from '../../../core/exceptions/error-codes.js';
import {
  MAX_CATALOG_SEARCH_LENGTH,
  parseSafePositiveInt,
} from '../domain/catalog-query.policy.js';
import {
  AdminModerateProductDto,
  UpdateProductStatusDto,
} from '../dto/product.dto.js';

@Controller('admin/products')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class AdminProductsController {
  constructor(private readonly productsService: ProductCatalogService) {}

  @Get('discounts')
  @RequirePermissions({ action: 'product:read_all', isGlobalOnly: true })
  async getDiscountedProducts(
    @Query('page') page: string = '1',
    @Query('limit') limit: string = '20',
    @Query('search') search?: string,
  ) {
    const safePage = parseSafePositiveInt(page, 1, 10_000);
    const safeLimit = parseSafePositiveInt(limit, 20, 100);
    const normalizedSearch = typeof search === 'string' ? search.trim() : undefined;

    if (normalizedSearch && normalizedSearch.length > MAX_CATALOG_SEARCH_LENGTH) {
      throw new BadRequestAppException(
        `Kata kunci pencarian maksimal ${MAX_CATALOG_SEARCH_LENGTH} karakter`,
        ErrorCode.VALIDATION_ERROR,
        { maxLength: MAX_CATALOG_SEARCH_LENGTH },
      );
    }

    return this.productsService.getDiscountedProducts(
      safePage,
      safeLimit,
      normalizedSearch || undefined,
    );
  }

  /**
   * P2-5: Platform Admin moderation status toggle (activate/deactivate product).
   * Enforces Strict Portal Segregation Direction 2 (`isGlobalOnly: true`, `product:manage_all`).
   */
  @Patch(':id/status')
  @RequirePermissions({ action: 'product:manage_all', isGlobalOnly: true })
  async moderateProductStatus(
    @Param('id') id: string,
    @Body() dto: UpdateProductStatusDto,
    @CurrentActor() actor: ActorContext,
  ) {
    return this.productsService.adminUpdateProductStatus(
      id,
      { isActive: dto.isActive, status: dto.status },
      actor,
    );
  }

  /**
   * P2-5: Platform Admin compliance takedown (soft-delete) endpoint.
   * Replaces legacy admin calls to tenant-scoped `DELETE /api/v1/products/:id`.
   */
  @Delete(':id')
  @RequirePermissions({ action: 'product:manage_all', isGlobalOnly: true })
  async takedownProduct(
    @Param('id') id: string,
    @CurrentActor() actor: ActorContext,
    @Body() dto?: AdminModerateProductDto,
  ) {
    return this.productsService.adminTakedownProduct(id, actor, dto?.reason);
  }
}
