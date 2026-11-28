import {
  Controller,
  Get,
  Put,
  Body,
  Param,
  Query,
  UseGuards,
  Request,
} from '@nestjs/common';
import { WithdrawalService } from '../service/withdrawal.service.js';
import { WithdrawalStatus } from '@prisma/client-vendor';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../../core/guards/permissions.guard.js';
import { RequirePermissions } from '../../../core/guards/require-permissions.decorator.js';
import {
  ApproveWithdrawalDto,
  RejectWithdrawalDto,
} from '../dto/withdrawal.dto.js';
import { AdminWithdrawalQueryDto } from '../dto/admin-vendor-query.dto.js';

@Controller('admin/withdrawals')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class AdminWithdrawalController {
  constructor(private readonly withdrawalService: WithdrawalService) {}

  @RequirePermissions({ action: 'wallet:withdrawal:approve' })
  @Get()
  async getAllWithdrawals(@Query() query: AdminWithdrawalQueryDto) {
    return this.withdrawalService.getAllWithdrawals(query);
  }

  @RequirePermissions({ action: 'wallet:withdrawal:approve' })
  @Put('approve-all')
  async approveAllWithdrawals(@Request() req: any) {
    const adminId = req.user?.userId;
    return this.withdrawalService.approveAllPendingWithdrawals(adminId);
  }

  @RequirePermissions({ action: 'wallet:withdrawal:approve' })
  @Put(':id/approve')
  async approveWithdrawal(
    @Param('id') id: string,
    @Body() approveWithdrawalDto: ApproveWithdrawalDto,
    @Request() req: any,
  ) {
    const adminId = req.user.userId;
    // Note: If using form-data for proof file, it should be parsed via interceptor.
    // Assuming proofUrl is handled and returned or passed to DTO separately.
    return this.withdrawalService.approveWithdrawal(
      id,
      approveWithdrawalDto,
      adminId,
      (req as any).body?.proofUrl,
    );
  }

  @RequirePermissions({ action: 'wallet:withdrawal:approve' })
  @Put(':id/reject')
  async rejectWithdrawal(
    @Param('id') id: string,
    @Body() rejectDto: RejectWithdrawalDto,
    @Request() req: any,
  ) {
    const adminId = req.user.userId;
    return this.withdrawalService.rejectWithdrawal(id, rejectDto, adminId);
  }
}
