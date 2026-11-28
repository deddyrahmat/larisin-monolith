import {
  Controller,
  Post,
  Body,
  Param,
  HttpException,
  HttpStatus,
  UseGuards,
  Request,
} from '@nestjs/common';
import { ProductStockService } from '../service/product-stock.service.js';
import { VendorService } from '../service/vendor.service.js';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';

import { UpdateStockDto } from '../dto/update-stock.dto.js';

@Controller('vendor/products')
export class ProductStockController {
  constructor(
    private readonly stockService: ProductStockService,
    private readonly shopService: VendorService,
  ) {}

  @UseGuards(JwtAuthGuard)
  @Post(':productId/stock')
  async updateStock(
    @Request() req: any,
    @Param('productId') productId: string,
    @Body() dto: UpdateStockDto,
  ) {
    if (dto.stock === 0) {
      // Ambil vendorId (shop.id) dari toko milik user yang sedang login
      const shop = await this.shopService.getShopByUserId(req.user.userId);
      const hasActiveOrders = await this.stockService.checkActiveOrders(
        productId,
        shop.id,
      );

      if (hasActiveOrders) {
        throw new HttpException(
          'Tidak dapat mengosongkan stok: ada pesanan yang sedang diproses untuk produk ini.',
          HttpStatus.CONFLICT,
        );
      }

      // Pembaruan Tampilan via Kafka (Asynchronous) ke Product Catalog & lainnya
      await this.stockService.publishStockDepletedEvent(productId);
    }

    return {
      message: 'Stok berhasil diperbarui',
      productId,
      newStock: dto.stock,
    };
  }
}
