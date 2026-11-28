import { Injectable } from '@nestjs/common';
import { Prisma, Room, RoomParticipant } from '@prisma/client-chat';
import { ChatPrismaService } from './chat-prisma.service.js';

@Injectable()
export class RoomRepository {
  constructor(private readonly prisma: ChatPrismaService) {}

  async create(data: Prisma.RoomCreateInput): Promise<Room> {
    return this.prisma.room.create({ data });
  }

  async findByOrderId(orderId: string): Promise<Room | null> {
    return this.prisma.room.findFirst({ where: { orderId, type: 'TRANSACTION' } });
  }

  async findByProductIdAndBuyerId(productId: string, buyerId: string): Promise<Room | null> {
    return this.prisma.room.findFirst({
      where: { productId, buyerId, type: 'PRODUCT_INQUIRY' },
      orderBy: { createdAt: 'desc' },
    });
  }

  async findById(roomId: string): Promise<(Room & { participants: RoomParticipant[] }) | null> {
    return this.prisma.room.findUnique({
      where: { id: roomId },
      include: { participants: true },
    });
  }

  async findActiveById(roomId: string): Promise<Room | null> {
    return this.prisma.room.findFirst({
      where: { id: roomId, status: 'ACTIVE' },
      include: { participants: true },
    });
  }

  async findActiveWithParticipants(roomId: string): Promise<(Room & { participants: RoomParticipant[] }) | null> {
    return this.prisma.room.findFirst({
      where: { id: roomId, status: 'ACTIVE' },
      include: { participants: true },
    });
  }

  async findRoomsByUserId(
    userId: string,
    page = 1,
    limit = 20,
    status?: 'ACTIVE' | 'CLOSED',
    shopId?: string,
  ) {
    const where: Prisma.RoomWhereInput = {
      OR: [
        { buyerId: userId },
        { vendorId: userId },
        { participants: { some: { userId } } },
        ...(shopId ? [{ shopId }] : []),
      ],
      ...(status ? { status } : {}),
    };
    const [rooms, total] = await this.prisma.$transaction([
      this.prisma.room.findMany({
        where,
        orderBy: { lastMessageAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
        include: {
          participants: true,
          messages: { orderBy: { createdAt: 'desc' }, take: 1 },
        },
      }),
      this.prisma.room.count({ where }),
    ]);
    return { rooms, total };
  }

  async createParticipants(roomId: string, participants: { userId: string; role: any }[]): Promise<void> {
    await this.prisma.roomParticipant.createMany({
      data: participants.map((participant) => ({ roomId, ...participant })),
    });
  }

  async findParticipant(roomId: string, userId: string): Promise<RoomParticipant | null> {
    return this.prisma.roomParticipant.findUnique({ where: { roomId_userId: { roomId, userId } } });
  }

  async updateParticipantLastRead(roomId: string, userId: string): Promise<void> {
    await this.prisma.roomParticipant.update({
      where: { roomId_userId: { roomId, userId } },
      data: { lastReadAt: new Date() },
    });
  }

  async updateLastMessageAt(roomId: string): Promise<void> {
    await this.prisma.room.update({ where: { id: roomId }, data: { lastMessageAt: new Date() } });
  }

  async getParticipants(roomId: string): Promise<RoomParticipant[]> {
    return this.prisma.roomParticipant.findMany({ where: { roomId } });
  }

  async closeRoom(roomId: string, reason: string): Promise<Room> {
    return this.prisma.room.update({
      where: { id: roomId },
      data: { status: 'CLOSED', closedAt: new Date(), closedReason: reason },
    });
  }

  async reopenRoom(roomId: string): Promise<Room> {
    return this.prisma.room.update({
      where: { id: roomId },
      data: { status: 'ACTIVE', closedAt: null, closedReason: null },
    });
  }

  async createSystemMessage(roomId: string, content: string): Promise<void> {
    await this.prisma.message.create({
      data: { roomId, senderId: 'SYSTEM', senderRole: 'SYSTEM', type: 'SYSTEM', content },
    });
  }
}
