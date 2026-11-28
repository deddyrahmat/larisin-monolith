import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { ProductCatalogModule } from '../product-catalog/product-catalog.module.js';
import { UserPrismaService } from '../user/repository/user-prisma.service.js';
import { WishlistController } from './controller/wishlist.controller.js';
import { WishlistService } from './service/wishlist.service.js';
import { WishlistRepository } from './repository/wishlist.repository.js';

/**
 * Wishlist Module — data tersimpan di user DB (mengikuti pola AddressModule),
 * detail produk di-hydrate via PRODUCT_CONTRACT (mengikuti pola CartService).
 */
@Module({
  imports: [AuthModule, ProductCatalogModule],
  controllers: [WishlistController],
  providers: [UserPrismaService, WishlistRepository, WishlistService],
})
export class WishlistModule {}
