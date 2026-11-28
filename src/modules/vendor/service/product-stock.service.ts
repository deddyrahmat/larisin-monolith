import { Injectable, OnModuleInit, Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';

@Injectable()
export class ProductStockService implements OnModuleInit {
  private readonly logger = new Logger(ProductStockService.name);

  constructor(
    private eventEmitter: EventEmitter2
  ) {}

  onModuleInit() {}

  async checkActiveOrders(
    productId: string,
    vendorId: string,
  ): Promise<boolean> {
    try {
      this.logger.log('Meminta pengecekan transaksi on-the-fly via Event (Decoupled)...');
      const responses = await this.eventEmitter.emitAsync('stock.check-active-orders', { productId, vendorId });
      
      if (responses && responses.length > 0) {
        return responses[0];
      }
      return false; // Jika tidak ada listener, asumsikan aman
    } catch (error) {
      this.logger.error(
        'Gagal memanggil pengecekan Order via Event.',
        error,
      );
      return true; // anggap ada order aktif untuk keamanan
    }
  }

  async publishStockDepletedEvent(productId: string) {
    this.logger.log('Mempublikasikan event product-stock-depleted...');
    this.eventEmitter.emit('product-stock-depleted', {
      productId,
      timestamp: new Date().toISOString(),
      reason: 'Vendor manually set stock to 0',
      version: 'v1',
    });
  }
}
