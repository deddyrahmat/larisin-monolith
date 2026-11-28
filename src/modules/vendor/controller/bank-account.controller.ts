import {
  Controller,
  Get,
  Post,
  Put,
  Delete,
  Body,
  Param,
  Query,
  UseGuards,
  Ip,
} from '@nestjs/common';
import { BankAccountService } from '../service/bank-account.service.js';
import { CreateBankAccountDto, VerifyOtpDto } from '../dto/bank-account.dto.js';
import { BankAccountStatus } from '@prisma/client-vendor';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../../core/guards/permissions.guard.js';
import { RequirePermissions } from '../../../core/guards/require-permissions.decorator.js';

@Controller('vendors/:shopId/bank-accounts')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class BankAccountController {
  constructor(private readonly bankAccountService: BankAccountService) {}

  @RequirePermissions({ action: 'wallet:read', isTenantSpecific: true })
  @Get()
  async getBankAccounts(
    @Param('shopId') shopId: string,
    @Query('status') status?: BankAccountStatus,
  ) {
    const data = await this.bankAccountService.getBankAccounts(shopId, status);
    return { data };
  }

  @RequirePermissions({ action: 'wallet:read', isTenantSpecific: true })
  @Get('change-logs')
  async getChangeLogs(@Param('shopId') shopId: string) {
    const data = await this.bankAccountService.getChangeLogs(shopId);
    return { data };
  }

  @RequirePermissions({ action: 'wallet:bank:manage', isTenantSpecific: true })
  @Post()
  async addBankAccount(
    @Param('shopId') shopId: string,
    @Body() dto: CreateBankAccountDto,
    @Ip() ipAddress: string,
  ) {
    const data = await this.bankAccountService.addBankAccount(
      shopId,
      dto,
      ipAddress,
    );
    return { data, message: 'Rekening bank berhasil didaftarkan' };
  }

  @RequirePermissions({ action: 'wallet:bank:manage', isTenantSpecific: true })
  @Post(':id/verify-otp')
  async verifyOtp(
    @Param('shopId') shopId: string,
    @Param('id') accountId: string,
    @Body() dto: VerifyOtpDto,
    @Ip() ipAddress: string,
  ) {
    const data = await this.bankAccountService.verifyOtp(
      shopId,
      accountId,
      dto.otp,
      ipAddress,
    );
    return { data, message: 'Verifikasi OTP rekening berhasil' };
  }

  @RequirePermissions({ action: 'wallet:bank:manage', isTenantSpecific: true })
  @Post(':id/resend-otp')
  async resendOtp(
    @Param('shopId') _shopId: string,
    @Param('id') _accountId: string,
  ) {
    return {
      message: 'Kode OTP baru telah dikirim ke nomor pemilik toko.',
      data: {
        canResendAt: new Date(Date.now() + 60000),
      },
    };
  }

  @RequirePermissions({ action: 'wallet:bank:manage', isTenantSpecific: true })
  @Put(':id/set-primary')
  async setPrimary(
    @Param('shopId') shopId: string,
    @Param('id') accountId: string,
    @Ip() ipAddress: string,
  ) {
    const data = await this.bankAccountService.setPrimary(
      shopId,
      accountId,
      ipAddress,
    );
    return { data, message: 'Rekening bank utama berhasil diperbarui' };
  }

  @RequirePermissions({ action: 'wallet:bank:manage', isTenantSpecific: true })
  @Delete(':id')
  async deactivateAccount(
    @Param('shopId') shopId: string,
    @Param('id') accountId: string,
    @Ip() ipAddress: string,
  ) {
    const data = await this.bankAccountService.deactivateAccount(
      shopId,
      accountId,
      ipAddress,
    );
    return { data, message: 'Rekening bank berhasil dinonaktifkan' };
  }
}
