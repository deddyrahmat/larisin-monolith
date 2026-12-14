import { Module, forwardRef } from '@nestjs/common';
import { ProductCatalogController } from './controller/product-catalog.controller.js';
import { ProductMediaController } from './controller/product-media.controller.js';
import { CategoriesController } from './controller/category.controller.js';
import { BannersController } from './controller/banner.controller.js';
import { AdminProductsController } from './controller/admin-product.controller.js';

import { ProductCatalogService } from './service/product-catalog.service.js';
import { CategoriesService } from './service/category.service.js';
import { BannersService } from './service/banner.service.js';

import { ProductPrismaService } from './repository/product-prisma.service.js';
import { VendorModule } from '../vendor/vendor.module.js';
import { FileGatewayModule } from '../../core/infrastructure/file-gateway/file-gateway.module.js';
import { AuthModule } from '../auth/auth.module.js';

import { PRODUCT_CONTRACT } from './contract/product.contract.js';
import { ProductContractImpl } from './contract/product-contract.impl.js';
import { ProductEventListener } from './service/product-event.listener.js';
import { StockReservationService } from './service/stock-reservation.service.js';

@Module({
  imports: [
    forwardRef(() => VendorModule),
    AuthModule,
    FileGatewayModule.register('PRODUCT_FILE_GATEWAY_TOKEN'),
  ],
  controllers: [
    ProductCatalogController,
    ProductMediaController,
    CategoriesController,
    BannersController,
    AdminProductsController,
  ],
  providers: [
    ProductPrismaService,
    ProductCatalogService,
    CategoriesService,
    BannersService,
    StockReservationService,
    ProductEventListener,
    {
      provide: PRODUCT_CONTRACT,
      useClass: ProductContractImpl,
    },
  ],
  exports: [PRODUCT_CONTRACT],
})
export class ProductCatalogModule {}
