import {
  Controller,
  Get,
  Param,
  Query,
  UseGuards,
  Request,
} from '@nestjs/common';
import { WalletService } from '../service/wallet.service.js';
import { VendorService } from '../service/vendor.service.js';
import { VendorWalletTransactionQueryDto } from '../dto/wallet.dto.js';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../../core/guards/permissions.guard.js';
import { RequirePermissions } from '../../../core/guards/require-permissions.decorator.js';
import { ForbiddenAppException } from '../../../core/exceptions/app.exception.js';
import { ErrorCode } from '../../../core/exceptions/error-codes.js';

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('wallets')
export class WalletController {
  constructor(
    private readonly walletService: WalletService,
    private readonly shopService: VendorService,
  ) {}

  /**
   * GET /api/wallets/:shopId & /api/wallets/shop/:shopId
   * Get wallet details (seller or admin)
   */
  @RequirePermissions({ action: 'wallet:read', isTenantSpecific: true })
  @Get([':shopId', 'shop/:shopId'])
  async getWallet(@Request() req: any, @Param('shopId') shopId: string) {
    const isAdmin =
      req.user?.global_permissions?.includes('vendor:approve') ||
      ['SUPER_ADMIN', 'ADMIN', 'Super Admin'].includes(req.user?.role);

    if (!isAdmin && req.user?.userId) {
      const userShop = await this.shopService
        .getShopByUserId(req.user.userId)
        .catch(() => null);
      if (userShop && userShop.id !== shopId) {
        throw new ForbiddenAppException(
          'Anda tidak memiliki akses ke wallet toko ini',
          ErrorCode.FORBIDDEN,
          { shopId, userId: req.user?.userId },
        );
      }
    }

    return this.walletService.getWallet(shopId);
  }

  /**
   * GET /api/wallets/:shopId/summary & /api/wallets/shop/:shopId/summary
   * Get wallet summary (seller or admin)
   */
  @RequirePermissions({ action: 'wallet:read', isTenantSpecific: true })
  @Get([':shopId/summary', 'shop/:shopId/summary'])
  async getWalletSummary(@Request() req: any, @Param('shopId') shopId: string) {
    return this.walletService.getWalletSummary(shopId);
  }

  /**
   * GET /api/wallets/:shopId/transactions & /api/wallets/shop/:shopId/transactions
   * Get transaction history with filtering, date range, search, dynamic sorting, and pagination (seller only)
   */
  @RequirePermissions({ action: 'wallet:read', isTenantSpecific: true })
  @Get([':shopId/transactions', 'shop/:shopId/transactions'])
  async getTransactionHistory(
    @Request() req: any,
    @Param('shopId') shopId: string,
    @Query() query: VendorWalletTransactionQueryDto,
  ) {
    return this.walletService.getTransactionHistory(shopId, query);
  }
}
