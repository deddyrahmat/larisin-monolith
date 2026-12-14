import { Module, forwardRef } from '@nestjs/common';
import { HttpModule } from '@nestjs/axios';
import { OrderController } from './controller/order.controller.js';
import { VoucherController } from './controller/voucher.controller.js';
import { AdminVoucherController } from './controller/admin.voucher.controller.js';
import { CartController } from './controller/cart.controller.js';
import { SettingsController } from './controller/settings.controller.js';
import { ShippingController } from './controller/shipping.controller.js';
import {
  AdminOrderController,
  AdminDashboardController,
} from './controller/admin.order.controller.js';
import { AdminReportController } from './controller/admin.report.controller.js';
import {
  VendorOrderController,
  VendorSubOrderController,
} from './controller/vendor.order.controller.js';
import { VendorDashboardController } from './controller/vendor.dashboard.controller.js';
import { DisputeMediaController } from './controller/dispute-media.controller.js';
import { FileGatewayModule } from '../../core/infrastructure/file-gateway/file-gateway.module.js';
import { OrderService } from './service/order.service.js';
import { CartService } from './service/cart.service.js';
import { SettingsService } from './service/settings.service.js';
import { ShippingService } from './service/shipping.service.js';
import { InternalShippingService } from './service/internal-shipping.service.js';
import { ShippingGatewayClient } from './service/shipping-gateway.client.js';
import { ParentOrderService } from './service/parent-order.service.js';
import { VoucherService } from './service/voucher.service.js';
import { OrderEventHandler } from './service/order-event.handler.js';
import { CheckoutIdempotencyService } from './service/checkout-idempotency.service.js';
import { OrderReservationSweeperScheduler } from './service/order-reservation-sweeper.scheduler.js';
import { OrderPrismaService } from './repository/order-prisma.service.js';
import { AuthModule } from '../auth/auth.module.js';
import { UserModule } from '../user/user.module.js';
import { ProductCatalogModule } from '../product-catalog/product-catalog.module.js';
import { VendorModule } from '../vendor/vendor.module.js';
import { PaymentModule } from '../payment/payment.module.js';
import { ORDER_CONTRACT } from './contract/order.contract.js';
import { OrderContractImpl } from './contract/order-contract.impl.js';
import { PLATFORM_SETTINGS_CONTRACT } from './contract/platform-settings.contract.js';
import { ReportExporterService } from '../../core/services/report-exporter.service.js';

@Module({
  imports: [
    HttpModule,
    AuthModule,
    UserModule,
    forwardRef(() => ProductCatalogModule),
    forwardRef(() => VendorModule),
    forwardRef(() => PaymentModule),
    FileGatewayModule.register('ORDER_FILE_GATEWAY_TOKEN'),
  ],
  controllers: [
    OrderController,
    VoucherController,
    AdminVoucherController,
    CartController,
    SettingsController,
    ShippingController,
    AdminOrderController,
    AdminDashboardController,
    AdminReportController,
    VendorOrderController,
    VendorSubOrderController,
    VendorDashboardController,
    DisputeMediaController,
  ],
  providers: [
    OrderPrismaService,
    OrderService,
    VoucherService,
    ParentOrderService,
    CartService,
    SettingsService,
    ShippingService,
    InternalShippingService,
    ShippingGatewayClient,
    CheckoutIdempotencyService,
    OrderReservationSweeperScheduler,
    OrderEventHandler,
    ReportExporterService,
    {
      provide: ORDER_CONTRACT,
      useClass: OrderContractImpl,
    },
    {
      provide: PLATFORM_SETTINGS_CONTRACT,
      useExisting: SettingsService,
    },
  ],
  exports: [OrderPrismaService, ORDER_CONTRACT, PLATFORM_SETTINGS_CONTRACT],
})
export class OrderModule {}
