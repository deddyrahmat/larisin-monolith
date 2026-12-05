import {
  Controller,
  Get,
  Post,
  Body,
  Patch,
  Param,
  Delete,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ProductCatalogService } from '../service/product-catalog.service.js';
import {
  CreateProductDto,
  UpdateProductDto,
  UpdateProductStatusDto,
  FindProductsDto,
} from '../dto/product.dto.js';
import {
  BadRequestAppException,
  ForbiddenAppException,
} from '../../../core/exceptions/app.exception.js';
import { ErrorCode } from '../../../core/exceptions/error-codes.js';
import { OptionalJwtAuthGuard } from '../../auth/optional-jwt-auth.guard.js';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../../core/guards/permissions.guard.js';
import { RequirePermissions } from '../../../core/guards/require-permissions.decorator.js';
import { CurrentActor } from '../../../core/decorators/current-actor.decorator.js';
import type { ActorContext } from '../../../core/decorators/current-actor.decorator.js';
import {
  MAX_CATALOG_SEARCH_LENGTH,
  parseSafePositiveInt,
  resolveVerifiedMutationShopId,
  type PublicReadUserContext,
} from '../domain/catalog-query.policy.js';

@Controller('products')
export class ProductCatalogController {
  constructor(private readonly productsService: ProductCatalogService) {}

  /**
   * SYNC-01 (CAT-04): Builds read-path user context strictly from verified JWT claims.
   * NEVER trusts client-supplied `x-shop-id` or `x-tenant-id` headers on public read routes,
   * preventing Vendor Sovereignty bypass and draft product / `statusCounts` leakage.
   */
  private buildPublicReadUserContext(req: any): PublicReadUserContext | undefined {
    if (!req?.user) return undefined;
    return {
      id: req.user.id ?? req.user.sub,
      userId: req.user.userId ?? req.user.sub,
      shopId: req.user.shopId,
      role: req.user.role || req.user.primaryRole,
      primaryRole: req.user.primaryRole,
      tenant_permissions: req.user.tenant_permissions,
    };
  }

  /**
   * P0-4: Resolves and verifies target shopId strictly against JWT `tenantPermissions`.
   * Rejects `x-tenant-id`, `req.query.shopId`, and `actor.userId` fallbacks to eliminate
   * Shop A vs Shop B permission confusion on multi-tenant vendor accounts.
   */
  private resolveMutationShopId(
    actor: ActorContext,
    req: any,
    bodyShopId: string | undefined,
    requiredAction: string,
  ): string {
    const headerShopId =
      typeof req?.headers?.['x-shop-id'] === 'string'
        ? req.headers['x-shop-id']
        : undefined;
    const requestedShopId = bodyShopId || headerShopId;

    const verifiedShopId = resolveVerifiedMutationShopId(
      actor,
      requestedShopId,
      requiredAction,
    );

    if (!verifiedShopId) {
      throw new ForbiddenAppException(
        'Akses ditolak: identitas toko tidak valid atau izin pada toko tujuan tidak mencukupi',
        ErrorCode.INSUFFICIENT_PERMISSION,
        { requiredAction },
      );
    }

    return verifiedShopId;
  }

  @Post()
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions({ action: 'product:create', isTenantSpecific: true })
  async create(
    @Body() createProductDto: CreateProductDto,
    @CurrentActor() actor: ActorContext,
    @Req() req: any,
  ) {
    const vendorId = this.resolveMutationShopId(
      actor,
      req,
      createProductDto.shopId,
      'product:create',
    );
    return this.productsService.create(vendorId, createProductDto, actor);
  }

  @UseGuards(OptionalJwtAuthGuard)
  @Get()
  async findAll(@Query() dto: FindProductsDto, @Req() req: any) {
    return this.productsService.findAll(dto, this.buildPublicReadUserContext(req));
  }

  @Get('search')
  async search(@Query('q') query: string, @Query('limit') limit = '10') {
    const normalizedQuery = typeof query === 'string' ? query.trim() : '';
    if (!normalizedQuery) {
      throw new BadRequestAppException(
        'Parameter q diperlukan',
        ErrorCode.VALIDATION_ERROR,
      );
    }
    if (normalizedQuery.length > MAX_CATALOG_SEARCH_LENGTH) {
      throw new BadRequestAppException(
        `Kata kunci pencarian maksimal ${MAX_CATALOG_SEARCH_LENGTH} karakter`,
        ErrorCode.VALIDATION_ERROR,
        { maxLength: MAX_CATALOG_SEARCH_LENGTH },
      );
    }
    const safeLimit = parseSafePositiveInt(limit, 10, 50);
    return this.productsService.search(normalizedQuery, safeLimit);
  }

  @UseGuards(OptionalJwtAuthGuard)
  @Get('by-slug/:slug')
  async findBySlug(@Param('slug') slug: string, @Req() req: any) {
    return this.productsService.findBySlug(slug, this.buildPublicReadUserContext(req));
  }

  @UseGuards(OptionalJwtAuthGuard)
  @Get('slug/:slug')
  async findBySlugAlt(@Param('slug') slug: string, @Req() req: any) {
    return this.productsService.findBySlug(slug, this.buildPublicReadUserContext(req));
  }

  @UseGuards(OptionalJwtAuthGuard)
  @Get(':id')
  async findById(@Param('id') id: string, @Req() req: any) {
    return this.productsService.findOne(id, this.buildPublicReadUserContext(req));
  }

  @UseGuards(OptionalJwtAuthGuard)
  @Get('id/:id')
  async findByIdLegacy(@Param('id') id: string, @Req() req: any) {
    return this.productsService.findOne(id, this.buildPublicReadUserContext(req));
  }

  @Get(':id/related')
  async getRelated(@Param('id') id: string, @Query('limit') limit = '8') {
    const safeLimit = parseSafePositiveInt(limit, 8, 20);
    return this.productsService.getRelated(id, safeLimit);
  }

  @Patch(':id/status')
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions({ action: 'product:update', isTenantSpecific: true })
  async updateStatus(
    @Param('id') id: string,
    @Body() dto: UpdateProductStatusDto,
    @CurrentActor() actor: ActorContext,
    @Req() req: any,
  ) {
    const vendorId = this.resolveMutationShopId(
      actor,
      req,
      dto.shopId,
      'product:update',
    );
    const userRole = actor.roleName || req.user?.role || req.user?.primaryRole;
    // P1-1: Forward strictly allow-listed status fields only (anti mass-assignment)
    const statusPayload: UpdateProductDto = {
      isActive: dto.isActive,
      status: dto.status,
    };
    return this.productsService.update(
      id,
      statusPayload,
      vendorId,
      userRole,
      actor,
    );
  }

  @Patch(':id')
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions({ action: 'product:update', isTenantSpecific: true })
  async update(
    @Param('id') id: string,
    @Body() updateProductDto: UpdateProductDto,
    @CurrentActor() actor: ActorContext,
    @Req() req: any,
  ) {
    const vendorId = this.resolveMutationShopId(
      actor,
      req,
      updateProductDto.shopId,
      'product:update',
    );
    const userRole = actor.roleName || req.user?.role || req.user?.primaryRole;
    return this.productsService.update(
      id,
      updateProductDto,
      vendorId,
      userRole,
      actor,
    );
  }

  @Delete(':id')
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions({ action: 'product:delete', isTenantSpecific: true })
  async remove(
    @Param('id') id: string,
    @CurrentActor() actor: ActorContext,
    @Req() req: any,
  ) {
    const vendorId = this.resolveMutationShopId(
      actor,
      req,
      undefined,
      'product:delete',
    );
    const userRole = actor.roleName || req.user?.role || req.user?.primaryRole;
    return this.productsService.remove(id, vendorId, userRole, actor);
  }
}
