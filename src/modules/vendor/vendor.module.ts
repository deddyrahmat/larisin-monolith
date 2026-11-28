import { Module, forwardRef } from '@nestjs/common';
import { VendorController } from './controller/vendor.controller.js';
import { VendorMediaController } from './controller/vendor-media.controller.js';
import { VendorService } from './service/vendor.service.js';
import { VendorPrismaService } from './repository/vendor-prisma.service.js';
import { UserModule } from '../user/user.module.js';

import { AuthModule } from '../auth/auth.module.js';
import { FileGatewayModule } from '../../core/infrastructure/file-gateway/file-gateway.module.js';

import { VENDOR_CONTRACT } from './contract/vendor.contract.js';
import { VendorContractImpl } from './contract/vendor-contract.impl.js';

import { WalletController } from './controller/wallet.controller.js';
import { WithdrawalController } from './controller/withdrawal.controller.js';
import { AdminWithdrawalController } from './controller/admin.withdrawal.controller.js';
import { ProductStockController } from './controller/product-stock.controller.js';
import { AdminVendorController } from './controller/admin-vendor.controller.js';
import { BankAccountController } from './controller/bank-account.controller.js';
import { AdminBankAccountController } from './controller/admin.bank-account.controller.js';
import { VendorStaffController } from './controller/vendor-staff.controller.js';
import { WalletService } from './service/wallet.service.js';
import { WithdrawalService } from './service/withdrawal.service.js';
import { ProductStockService } from './service/product-stock.service.js';
import { VendorEventHandler } from './service/vendor-event.handler.js';
import { BankAccountService } from './service/bank-account.service.js';
import { WithdrawalCronService } from './service/withdrawal-cron.service.js';
import { VendorStaffService } from './service/vendor-staff.service.js';
import { ReportExporterService } from '../../core/services/report-exporter.service.js';

import { VendorRoleReconciler } from './service/vendor-role.reconciler.js';
import { ShopActivityAuditListener } from './service/shop-activity-audit.listener.js';
import { VendorMaintenanceScheduler } from './service/vendor-maintenance.scheduler.js';
import { ShopAuditPublisher } from '../../core/audit/shop-audit.publisher.js';
import { NotificationModule } from '../notification/notification.module.js';
import { OrderModule } from '../order/order.module.js';
import { ScheduleModule } from '@nestjs/schedule';

@Module({
  imports: [
    UserModule,
    AuthModule,
    NotificationModule,
    forwardRef(() => OrderModule),
    FileGatewayModule.register('VENDOR_FILE_GATEWAY_TOKEN'),
    ScheduleModule.forRoot(),
  ],
  controllers: [
    VendorController,
    VendorMediaController,
    WalletController,
    WithdrawalController,
    AdminWithdrawalController,
    ProductStockController,
    AdminVendorController,
    BankAccountController,
    AdminBankAccountController,
    VendorStaffController,
  ],
  providers: [
    VendorPrismaService,
    VendorService,
    WalletService,
    WithdrawalService,
    ProductStockService,
    VendorEventHandler,
    BankAccountService,
    VendorRoleReconciler,
    WithdrawalCronService,
    ShopActivityAuditListener,
    VendorMaintenanceScheduler,
    ShopAuditPublisher,
    VendorStaffService,
    ReportExporterService,
    {
      provide: VENDOR_CONTRACT,
      useClass: VendorContractImpl,
    },
  ],
  exports: [VENDOR_CONTRACT, ShopAuditPublisher, VendorStaffService],
})
export class VendorModule {}
