import { Controller, Get, Put, Param, Body, Ip, Request } from '@nestjs/common';
import { BankAccountService } from '../service/bank-account.service.js';
import { BlockBankAccountDto } from '../dto/bank-account.dto.js';

@Controller('admin/shops')
export class AdminBankAccountController {
  constructor(private readonly bankAccountService: BankAccountService) {}

  @Get(':shopId/bank-accounts')
  async getBankAccounts(@Param('shopId') shopId: string) {
    const data = await this.bankAccountService.getAdminBankAccounts(shopId);
    return { success: true, data };
  }

  @Get('bank-accounts/flagged')
  async getFlaggedBankAccounts() {
    const data = await this.bankAccountService.getAdminFlaggedBankAccounts();
    return { success: true, data };
  }

  @Put(':shopId/bank-accounts/:id/block')
  async blockAccount(
    @Param('shopId') shopId: string,
    @Param('id') accountId: string,
    @Body() dto: BlockBankAccountDto,
    @Request() req: any,
    @Ip() ipAddress: string,
  ) {
    // In a real app, adminId would come from req.user
    const adminId = req.user?.id || 'sys-admin';
    const data = await this.bankAccountService.blockAccount(shopId, accountId, dto.reason, adminId, ipAddress);
    return { success: true, data };
  }
}
