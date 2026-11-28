import { Injectable, Logger, Inject } from '@nestjs/common';
import { USER_CONTRACT } from '../../user/contract/user.contract.js';
import type { IUserContract } from '../../user/contract/user.contract.js';
import { ServiceUnavailableAppException } from '../../../core/exceptions/app.exception.js';
import { ErrorCode } from '../../../core/exceptions/error-codes.js';

@Injectable()
export class VendorRoleReconciler {
  private readonly logger = new Logger(VendorRoleReconciler.name);

  constructor(@Inject(USER_CONTRACT) private userContract: IUserContract) {}

  async ensureOwnerRole(userId: string, shopId: string): Promise<void> {
    const hasRole = await this.userContract.hasTenantRole(userId, 'Vendor Owner', shopId);
    if (!hasRole) {
      this.logger.warn(`User ${userId} is missing Vendor Owner role for shop ${shopId}. Reconciling...`);
      const result = await this.userContract.assignTenantRole({
        userId,
        roleName: 'Vendor Owner',
        tenantId: shopId,
      });
      
      if (!result.success) {
        this.logger.error(`Failed to assign Vendor Owner role to user ${userId} for shop ${shopId}: ${result.reason}`);
        throw new ServiceUnavailableAppException(
          'Gagal mengaktifkan akses penjual, silakan coba lagi',
          ErrorCode.VENDOR_ROLE_SYNC_FAILED
        );
      }
      this.logger.log(`vendor_role_reconciled_total: 1 for user ${userId}`);
    }
  }
}
