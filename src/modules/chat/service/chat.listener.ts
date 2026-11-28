import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { RoomService } from './room.service.js';
import { ChatGateway } from '../gateway/chat.gateway.js';

@Injectable()
export class ChatListener {
  private readonly logger = new Logger(ChatListener.name);

  constructor(private readonly roomService: RoomService, private readonly chatGateway: ChatGateway) {}

  @OnEvent('suborder.completed')
  handleOrderCompleted(payload: any) {
    // Standar Tokopedia/Shopee 2026:
    // Jangan langsung tutup room saat pesanan selesai!
    // Room chat tetap aktif selama Masa Garansi Perlindungan Konsumen 7 Hari
    // agar pembeli dan penjual bisa saling koordinasi / after-sales support.
    this.logger.log(`Received suborder.completed for ${payload.subOrderId}. Chat room remains active for 7-day guarantee window.`);
    return;
  }

  @OnEvent('suborder.cancelled')
  handleOrderCancelled(payload: any) {
    return this.handleOrderEvent(payload, 'ORDER_CANCELLED');
  }

  @OnEvent('suborder.returned')
  handleOrderReturned(payload: any) {
    return this.handleOrderEvent(payload, 'ORDER_RETURNED');
  }

  private async handleOrderEvent(payload: any, reason: string) {
    const orderId = payload.subOrderId;
    if (!orderId) return;

    this.logger.log(`Received order event for ${orderId}. Closing chat room.`);
    const closedRoom = await this.roomService.closeTransactionRoom(orderId, reason);

    if (closedRoom) {
      await this.roomService.sendSystemMessage(closedRoom.id, this.getRoomClosedMessage(reason));
      await this.chatGateway.broadcastRoomClosed(closedRoom.id, reason);
    }
  }

  private getRoomClosedMessage(reason: string) {
    return ({
      ORDER_COMPLETED: 'Chat ini telah ditutup karena masa garansi pesanan telah selesai.',
      ORDER_CANCELLED: 'Chat ini telah ditutup karena pesanan dibatalkan.',
      ORDER_RETURNED: 'Chat ini telah ditutup karena proses retur & pengembalian dana telah tuntas.',
      GUARANTEE_EXPIRED: 'Chat ini telah ditutup karena batas waktu garansi 7 hari telah berakhir.',
    } as Record<string, string>)[reason] ?? 'Chat ini telah ditutup.';
  }
}
