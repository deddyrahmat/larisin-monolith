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
  FindProductsDto,
} from '../dto/product.dto.js';
import { BadRequestAppException } from '../../../core/exceptions/app.exception.js';
import { ErrorCode } from '../../../core/exceptions/error-codes.js';
import { OptionalJwtAuthGuard } from '../../auth/optional-jwt-auth.guard.js';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../../core/guards/permissions.guard.js';
import { RequirePermissions } from '../../../core/guards/require-permissions.decorator.js';
import { CurrentActor } from '../../../core/decorators/current-actor.decorator.js';
import type { ActorContext } from '../../../core/decorators/current-actor.decorator.js';

@Controller('products')
export class ProductCatalogController {
  constructor(private readonly productsService: ProductCatalogService) {}

  @Post()
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions({ action: 'product:create', isTenantSpecific: true })
  async create(
    @Body() createProductDto: CreateProductDto,
    @CurrentActor() actor: ActorContext,
    @Req() req: any,
  ) {
    const vendorId =
      actor.shopId ||
      createProductDto.shopId ||
      req.headers?.['x-shop-id'] ||
      req.headers?.['x-tenant-id'] ||
      req.query?.shopId ||
      actor.userId;
    return this.productsService.create(vendorId, createProductDto, actor);
  }

  @UseGuards(OptionalJwtAuthGuard)
  @Get()
  async findAll(@Query() dto: FindProductsDto, @Req() req: any) {
    const userContext = {
      ...req.user,
      shopId:
        req.user?.shopId ||
        (req.user && (req.headers?.['x-shop-id'] || req.headers?.['x-tenant-id'])),
      role: req.user?.role || req.user?.primaryRole,
    };
    return this.productsService.findAll(dto, userContext);
  }

  @Get('search')
  async search(@Query('q') query: string, @Query('limit') limit = '10') {
    if (!query)
      throw new BadRequestAppException(
        'Parameter q diperlukan',
        ErrorCode.BAD_REQUEST,
      );
    return this.productsService.search(query, Math.min(+limit, 50));
  }

  @UseGuards(OptionalJwtAuthGuard)
  @Get('by-slug/:slug')
  async findBySlug(@Param('slug') slug: string, @Req() req: any) {
    const userContext = {
      ...req.user,
      shopId:
        req.user?.shopId ||
        (req.user && (req.headers?.['x-shop-id'] || req.headers?.['x-tenant-id'])),
      role: req.user?.role || req.user?.primaryRole,
    };
    return this.productsService.findBySlug(slug, userContext);
  }

  @UseGuards(OptionalJwtAuthGuard)
  @Get('slug/:slug')
  async findBySlugAlt(@Param('slug') slug: string, @Req() req: any) {
    const userContext = {
      ...req.user,
      shopId:
        req.user?.shopId ||
        (req.user && (req.headers?.['x-shop-id'] || req.headers?.['x-tenant-id'])),
      role: req.user?.role || req.user?.primaryRole,
    };
    return this.productsService.findBySlug(slug, userContext);
  }

  @UseGuards(OptionalJwtAuthGuard)
  @Get(':id')
  async findById(@Param('id') id: string, @Req() req: any) {
    const userContext = {
      ...req.user,
      shopId:
        req.user?.shopId ||
        (req.user && (req.headers?.['x-shop-id'] || req.headers?.['x-tenant-id'])),
      role: req.user?.role || req.user?.primaryRole,
    };
    return this.productsService.findOne(id, userContext);
  }

  @UseGuards(OptionalJwtAuthGuard)
  @Get('id/:id')
  async findByIdLegacy(@Param('id') id: string, @Req() req: any) {
    const userContext = {
      ...req.user,
      shopId:
        req.user?.shopId ||
        (req.user && (req.headers?.['x-shop-id'] || req.headers?.['x-tenant-id'])),
      role: req.user?.role || req.user?.primaryRole,
    };
    return this.productsService.findOne(id, userContext);
  }

  @Get(':id/related')
  async getRelated(@Param('id') id: string, @Query('limit') limit = '8') {
    return this.productsService.getRelated(id, Math.min(+limit, 20));
  }

  @Patch(':id/status')
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions({ action: 'product:update', isTenantSpecific: true })
  async updateStatus(
    @Param('id') id: string,
    @Body() body: { isActive?: boolean; status?: string; shopId?: string },
    @CurrentActor() actor: ActorContext,
    @Req() req: any,
  ) {
    const vendorId =
      actor.shopId ||
      body.shopId ||
      req.headers?.['x-shop-id'] ||
      req.headers?.['x-tenant-id'] ||
      req.query?.shopId ||
      actor.userId;
    const userRole = actor.roleName || req.user?.role || req.user?.primaryRole;
    return this.productsService.update(
      id,
      body as UpdateProductDto,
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
    const vendorId =
      actor.shopId ||
      updateProductDto.shopId ||
      req.headers?.['x-shop-id'] ||
      req.headers?.['x-tenant-id'] ||
      req.query?.shopId ||
      actor.userId;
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
    const vendorId =
      actor.shopId ||
      req.headers?.['x-shop-id'] ||
      req.headers?.['x-tenant-id'] ||
      req.query?.shopId ||
      actor.userId;
    const userRole = actor.roleName || req.user?.role || req.user?.primaryRole;
    return this.productsService.remove(id, vendorId, userRole, actor);
  }
}
