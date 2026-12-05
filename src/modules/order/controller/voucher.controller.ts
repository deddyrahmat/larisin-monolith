import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { OptionalJwtAuthGuard } from '../../auth/optional-jwt-auth.guard.js';
import { CurrentActor } from '../../../core/decorators/current-actor.decorator.js';
import type { ActorContext } from '../../../core/decorators/current-actor.decorator.js';
import { RateLimitTier } from '../../../core/security/api-rate-limit.guard.js';
import {
  ClaimVoucherByCodeDto,
  PublicVoucherQueryDto,
  ValidateVoucherDto,
} from '../dto/voucher.dto.js';
import { VoucherService } from '../service/voucher.service.js';

/**
 * Public Catalog & Strict Authenticated Buyer Voucher Controller.
 *
 * Security & Routing Fixes:
 * - RC-02: `GET vouchers/my` is declared BEFORE `GET vouchers/:id` (eliminates route shadowing).
 * - RC-02: `GET vouchers/my`, `POST vouchers/claim-by-code`, and `POST vouchers/:id/claim`
 *   enforce strict `JwtAuthGuard` reading identity exclusively from `@CurrentActor()` (anti-IDOR).
 * - RC-03: Public `GET vouchers` is hard-locked to `PUBLIC` & active vouchers only.
 * - AUDIT-06: `POST vouchers/validate` uses `@RateLimitTier('mutation')` (`90/m`) for cart UX.
 */
@Controller()
export class VoucherController {
  constructor(private readonly voucherService: VoucherService) {}

  @Get(['vouchers', 'orders/vouchers', 'api/vouchers', 'api/orders/vouchers'])
  async getPublicVouchers(@Query() query: PublicVoucherQueryDto) {
    return this.voucherService.getPublicVouchers(query);
  }

  @Get([
    'vouchers/my',
    'orders/vouchers/my',
    'api/vouchers/my',
    'api/orders/vouchers/my',
  ])
  @UseGuards(JwtAuthGuard)
  async getMyVouchers(
    @CurrentActor() actor: ActorContext,
    @Query('includeUsed') includeUsedParam?: string,
  ) {
    const includeUsed = includeUsedParam === 'true' || includeUsedParam === '1';
    return this.voucherService.getUserClaimedVouchers(actor.userId, includeUsed);
  }

  @Get([
    'vouchers/:id',
    'orders/vouchers/:id',
    'api/vouchers/:id',
    'api/orders/vouchers/:id',
  ])
  async getPublicVoucherById(@Param('id') id: string) {
    return this.voucherService.getPublicVoucherById(id);
  }

  @Post([
    'vouchers/validate',
    'orders/vouchers/validate',
    'api/vouchers/validate',
    'api/orders/vouchers/validate',
  ])
  @HttpCode(HttpStatus.OK)
  @RateLimitTier('mutation')
  @UseGuards(OptionalJwtAuthGuard)
  async validateVoucher(
    @Body() dto: ValidateVoucherDto,
    @CurrentActor() actor?: ActorContext,
  ) {
    return this.voucherService.validateVoucherForCart(dto, actor?.userId);
  }

  @Post([
    'vouchers/claim-by-code',
    'orders/vouchers/claim-by-code',
    'api/vouchers/claim-by-code',
    'api/orders/vouchers/claim-by-code',
  ])
  @HttpCode(HttpStatus.OK)
  @UseGuards(JwtAuthGuard)
  async claimVoucherByCode(
    @CurrentActor() actor: ActorContext,
    @Body() dto: ClaimVoucherByCodeDto,
  ) {
    return this.voucherService.claimVoucherByCode(actor.userId, dto.code);
  }

  @Post([
    'vouchers/:id/claim',
    'orders/vouchers/:id/claim',
    'api/vouchers/:id/claim',
    'api/orders/vouchers/:id/claim',
  ])
  @UseGuards(JwtAuthGuard)
  async claimVoucher(
    @CurrentActor() actor: ActorContext,
    @Param('id') voucherId: string,
  ) {
    return this.voucherService.claimVoucher(actor.userId, voucherId);
  }
}
