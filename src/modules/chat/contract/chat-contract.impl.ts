import { Injectable } from '@nestjs/common';
import { IChatContract } from './chat.contract.js';
import { ChatService } from '../service/chat.service.js';

@Injectable()
export class ChatContractImpl implements IChatContract {
  constructor(private readonly chatService: ChatService) {}

  async sendSystemMessage(roomId: string, message: string): Promise<void> {
    await this.chatService.sendSystemMessage(roomId, message);
  }

  async createRoom(
    buyerId: string,
    vendorId: string,
    shopId: string,
    type: string,
    orderId?: string,
  ): Promise<string> {
    return this.chatService.createRoom(
      buyerId,
      vendorId,
      shopId,
      type as any,
      orderId,
    );
  }
}
