import {
  Controller,
  Post,
  Get,
  Patch,
  Put,
  Delete,
  Body,
  Param,
  Headers,
  UseGuards,
  HttpCode,
} from '@nestjs/common';
import { VendorService } from '../service/vendor.service.js';
import {
  UpdateShopDto,
  ApproveShopDto,
  SetupCourierDto,
  VerifyShopDto,
} from '../dto/vendor.dto.js';
import { RegisterShopDto } from '../dto/register-shop.dto.js';
import { SubmitVerificationDto } from '../dto/submit-verification.dto.js';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../../core/guards/permissions.guard.js';
import { RequirePermissions } from '../../../core/guards/require-permissions.decorator.js';
import { CurrentUser } from '../../../common/decorators/current-user.decorator.js';
import type { AuthUser } from '../../../common/decorators/current-user.decorator.js';
import { ShopOwnershipGuard } from '../guards/shop-ownership.guard.js';
import { CurrentActor } from '../../../core/decorators/current-actor.decorator.js';
import type { ActorContext } from '../../../core/decorators/current-actor.decorator.js';

@Controller('vendors')
export class VendorController {
  constructor(private readonly shopService: VendorService) {}

  @UseGuards(JwtAuthGuard)
  @Post('register')
  @HttpCode(201)
  async registerShop(
    @CurrentUser() user: AuthUser,
    @Body() createShopDto: RegisterShopDto,
    @Headers('idempotency-key') key?: string,
  ) {
    return this.shopService.registerShop(user.sub, createShopDto, key);
  }

  @UseGuards(JwtAuthGuard)
  @Get('me/onboarding')
  async getMyOnboarding(@CurrentUser() user: AuthUser) {
    return this.shopService.getMyOnboarding(user.sub);
  }

  @UseGuards(JwtAuthGuard)
  @Get('me')
  async getMyShop(@CurrentUser() user: AuthUser) {
    // Backward compat, returning same shape as before or the summary
    return this.shopService.getShopByUserId(user.sub);
  }

  @UseGuards(JwtAuthGuard)
  @Post('me/verification')
  async submitMyVerification(
    @CurrentUser() user: AuthUser,
    @Body() body: SubmitVerificationDto,
  ) {
    // Simplified since we know the owner
    const shop = await this.shopService.getShopByUserId(user.sub);
    return this.shopService.submitVerification(shop.id, body.ktpUrl, body.npwpUrl, user.sub);
  }

  @Get(':shopId')
  async getPublicShop(@Param('shopId') shopId: string) {
    return this.shopService.getPublicShop(shopId);
  }

  @UseGuards(JwtAuthGuard, ShopOwnershipGuard, PermissionsGuard)
  @RequirePermissions({ action: 'shop:update', isTenantSpecific: true })
  @Patch(':shopId')
  async updateShop(
    @Param('shopId') shopId: string,
    @Body() updateShopDto: UpdateShopDto,
    @CurrentActor() actor: ActorContext,
  ) {
    return this.shopService.updateShop(shopId, updateShopDto, actor);
  }

  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions({ action: 'vendor:approve' })
  @Put(':shopId/approve')
  async approveShop(
    @CurrentUser() user: AuthUser,
    @Param('shopId') shopId: string,
    @Body() approveShopDto: ApproveShopDto,
  ) {
    approveShopDto.adminId = user.sub;
    return this.shopService.approveShop(shopId, approveShopDto);
  }

  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions({ action: 'vendor:verify' })
  @Put(':shopId/verify')
  async verifyShop(
    @CurrentUser() user: AuthUser,
    @Param('shopId') shopId: string,
    @Body() body: VerifyShopDto,
  ) {
    return this.shopService.verifyShop(
      shopId,
      body.action,
      body.reason,
      user.sub,
    );
  }

  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions({ action: 'vendor:delete' })
  @Delete(':shopId')
  async deleteShop(@Param('shopId') shopId: string) {
    return this.shopService.deleteShop(shopId);
  }

  @Get(':shopId/couriers')
  async getShopCouriers(@Param('shopId') shopId: string) {
    return this.shopService.getShopCouriers(shopId);
  }

  @UseGuards(JwtAuthGuard, ShopOwnershipGuard, PermissionsGuard)
  @RequirePermissions({ action: 'shop:courier:manage', isTenantSpecific: true })
  @Post(':shopId/couriers')
  async setupCourier(
    @Param('shopId') shopId: string,
    @Body() setupCourierDto: SetupCourierDto,
  ) {
    return this.shopService.setupCourier(shopId, setupCourierDto);
  }

  @Get(':shopId/couriers/active')
  async getActiveCouriers(@Param('shopId') shopId: string) {
    return this.shopService.getActiveCouriers(shopId);
  }
}
