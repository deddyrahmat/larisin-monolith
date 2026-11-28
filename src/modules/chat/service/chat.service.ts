import { Injectable, NotFoundException, Inject } from '@nestjs/common';
import { ChatPrismaService } from '../repository/chat-prisma.service.js';
import { USER_CONTRACT } from '../../user/contract/user.contract.js';
import type { IUserContract } from '../../user/contract/user.contract.js';
import { VENDOR_CONTRACT } from '../../vendor/contract/vendor.contract.js';
import type { IVendorContract } from '../../vendor/contract/vendor.contract.js';

@Injectable()
export class ChatService {
  constructor(
    private readonly prisma: ChatPrismaService,
    @Inject(USER_CONTRACT) private readonly userContract: IUserContract,
    @Inject(VENDOR_CONTRACT) private readonly vendorContract: IVendorContract,
  ) {}

  async createRoom(
    buyerId: string,
    vendorId: string,
    shopId: string,
    type: any,
    orderId?: string,
  ) {
    const room = await this.prisma.room.create({
      data: {
        type,
        buyerId,
        vendorId,
        shopId,
        orderId,
        participants: {
          create: [
            { userId: buyerId, role: 'BUYER' },
            { userId: vendorId, role: 'VENDOR' },
          ],
        },
      },
    });
    return room.id;
  }

  async sendSystemMessage(roomId: string, content: string) {
    const room = await this.prisma.room.findUnique({ where: { id: roomId } });
    if (!room) throw new NotFoundException('Room not found');

    await this.prisma.message.create({
      data: {
        roomId,
        senderId: 'SYSTEM',
        senderRole: 'SYSTEM',
        type: 'SYSTEM',
        content,
      },
    });

    await this.prisma.room.update({
      where: { id: roomId },
      data: { lastMessageAt: new Date() },
    });
  }

  async sendMessage(
    roomId: string,
    senderId: string,
    content: string,
    senderRole: any,
  ) {
    const message = await this.prisma.message.create({
      data: {
        roomId,
        senderId,
        senderRole,
        type: 'TEXT',
        content,
      },
    });

    await this.prisma.room.update({
      where: { id: roomId },
      data: { lastMessageAt: new Date() },
    });

    return message;
  }

  async getRoomMessages(roomId: string) {
    return this.prisma.message.findMany({
      where: { roomId },
      orderBy: { createdAt: 'asc' },
    });
  }

  async getParticipantInfo(userId: string, role: string) {
    // DO NOT JOIN directly! Uses Dependency Injection.
    if (role === 'BUYER') {
      const user = await this.userContract.getUserById(userId);
      return { id: userId, name: user?.name || 'Unknown User' };
    } else if (role === 'VENDOR') {
      const shop = await this.vendorContract.getShopById(userId); // Assuming userId here is actually shopId/vendorId
      return { id: userId, name: shop?.name || 'Unknown Vendor' };
    }
    return { id: userId, name: 'System' };
  }
}
