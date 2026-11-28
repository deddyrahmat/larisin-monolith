import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { WalletService } from './wallet.service.js';
import { VendorPrismaService } from '../repository/vendor-prisma.service.js';

@Injectable()
export class VendorEventHandler {
  private readonly logger = new Logger(VendorEventHandler.name);

  constructor(
    private readonly walletService: WalletService,
    private readonly prisma: VendorPrismaService,
  ) {}

  /**
   * Handler: 'order.paid'
   * Dipanggil dari parent-order.service.ts setiap kali ada event settlement pembayaran.
   * Bertanggung jawab untuk mengubah status atau log, bukan kredit wallet langsung.
   */
  @OnEvent('order.paid', { async: true })
  async handleOrderPaid(payload: {
    orderId: string;
    amount: number;
    shopId: string;
  }) {
    this.logger.log(
      `[WalletCredit] Menerima event order.paid: shopId=${payload.shopId}. Menunggu pesanan selesai (COMPLETED) untuk pencairan dana.`,
    );
  }

  /**
   * Handler: 'suborder.completed'
   * Menyalurkan dana (net amount) ke dompet vendor saat pesanan selesai.
   */
  @OnEvent('suborder.completed', { async: true })
  async handleSubOrderCompleted(payload: {
    subOrderId: string;
    shopId: string;
    netAmount: string;
    parentOrderId?: string;
  }) {
    this.logger.log(
      `[SubOrderCompleted] Pesanan selesai diproses pembeli: subOrderId=${payload.subOrderId}, shopId=${payload.shopId}, netAmount=${payload.netAmount}`,
    );
    
    if (!payload.shopId || !payload.netAmount) {
      this.logger.warn('[SubOrderCompleted] Payload tidak lengkap, diabaikan.');
      return;
    }

    try {
      const wallet = await this.prisma.sellerWallet.findUnique({
        where: { shopId: payload.shopId },
      });

      if (!wallet) {
        this.logger.warn(
          `[SubOrderCompleted] Dompet tidak ditemukan untuk shopId=${payload.shopId}. Gagal melakukan kredit saldo.`,
        );
        return;
      }

      await this.walletService.addFunds(
        payload.shopId,
        payload.netAmount,
        `Pendapatan dari pesanan selesai #${payload.subOrderId}`,
        payload.subOrderId,
      );

      this.logger.log(
        `[SubOrderCompleted] BERHASIL: Dana sebesar ${payload.netAmount} ditambahkan ke dompet shopId=${payload.shopId}`,
      );
    } catch (err: any) {
      this.logger.error(
        `[SubOrderCompleted] GAGAL kredit wallet untuk shopId=${payload.shopId}: ${err?.message}`,
        err?.stack,
      );
    }
  }
}
