import {
  Controller,
  Post,
  Get,
  Put,
  Body,
  Param,
  Query,
  UseGuards,
  Request,
} from '@nestjs/common';
import { WithdrawalStatus } from '@prisma/client-vendor';
import { WithdrawalService } from '../service/withdrawal.service.js';
import {
  CreateWithdrawalDto,
  ApproveWithdrawalDto,
  VendorWithdrawalQueryDto,
} from '../dto/withdrawal.dto.js';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../../core/guards/permissions.guard.js';
import { RequirePermissions } from '../../../core/guards/require-permissions.decorator.js';

@Controller('wallets/withdrawals')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class WithdrawalController {
  constructor(private readonly withdrawalService: WithdrawalService) {}

  /**
   * POST /api/wallets/withdrawals/otp/send
   * Request OTP for withdrawal
   */
  @RequirePermissions({ action: 'wallet:withdrawal:request', isTenantSpecific: true })
  @Post('otp/send')
  async sendWithdrawalOtp(@Body('shopId') shopId: string, @Request() req: any) {
    return this.withdrawalService.sendWithdrawalOtp(shopId, req.user.userId);
  }

  /**
   * POST /api/wallets/withdrawals
   * Create withdrawal request (seller)
   */
  @RequirePermissions({ action: 'wallet:withdrawal:request', isTenantSpecific: true })
  @Post()
  async createWithdrawal(@Body() createWithdrawalDto: CreateWithdrawalDto) {
    const data = await this.withdrawalService.createWithdrawal(createWithdrawalDto);
    return {
      message: data.status === WithdrawalStatus.PROCESSING
        ? 'Permintaan penarikan dana berhasil diproses.'
        : 'Permintaan diajukan. Menunggu verifikasi admin (SLA 1x24 Jam).',
      data,
    };
  }

  /**
   * GET /api/wallets/withdrawals/admin/pending
   * Get all pending withdrawals (admin)
   */
  @RequirePermissions({ action: 'wallet:withdrawal:approve' })
  @Get('admin/pending')
  async getPendingWithdrawals() {
    return this.withdrawalService.getPendingWithdrawals();
  }

  /**
   * GET /api/wallets/withdrawals/shop/:shopId
   * Get all withdrawals for a shop with pagination, search, status filter, date range, and sorting
   */
  @RequirePermissions({ action: 'wallet:read', isTenantSpecific: true })
  @Get('shop/:shopId')
  async getShopWithdrawals(
    @Param('shopId') shopId: string,
    @Query() query: VendorWithdrawalQueryDto,
  ) {
    return this.withdrawalService.getShopWithdrawals(shopId, query);
  }

  /**
   * GET /api/wallets/withdrawals/:withdrawalId
   * Get withdrawal by ID
   */
  @Get(':withdrawalId')
  async getWithdrawal(@Param('withdrawalId') withdrawalId: string) {
    return this.withdrawalService.getWithdrawalById(withdrawalId);
  }

  /**
   * PUT /api/wallets/withdrawals/:withdrawalId/approve
   * Approve withdrawal (admin)
   */
  @RequirePermissions({ action: 'wallet:withdrawal:approve' })
  @Put(':withdrawalId/approve')
  async approveWithdrawal(
    @Param('withdrawalId') withdrawalId: string,
    @Body() approveWithdrawalDto: ApproveWithdrawalDto,
    @Request() req: any,
  ) {
    const adminId = req.user.userId;
    return this.withdrawalService.approveWithdrawal(
      withdrawalId,
      approveWithdrawalDto,
      adminId,
    );
  }

  /**
   * PUT /api/wallets/withdrawals/:withdrawalId/cancel
   * Cancel withdrawal (seller)
   */
  @Put(':withdrawalId/cancel')
  async cancelWithdrawal(
    @Param('withdrawalId') withdrawalId: string,
    @Request() req: any,
  ) {
    return this.withdrawalService.cancelWithdrawal(
      withdrawalId,
      req.user.userId,
    );
  }
}
