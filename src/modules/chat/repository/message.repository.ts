import { Injectable } from '@nestjs/common';
import { Message, Prisma } from '@prisma/client-chat';
import { ChatPrismaService } from './chat-prisma.service.js';

@Injectable()
export class MessageRepository {
  constructor(private readonly prisma: ChatPrismaService) {}

  async create(data: Prisma.MessageUncheckedCreateInput): Promise<Message> {
    return this.prisma.message.create({ data });
  }

  async findByRoomId(roomId: string, cursor?: string, limit = 30): Promise<Message[]> {
    return this.prisma.message.findMany({
      where: { roomId },
      orderBy: { createdAt: 'desc' },
      take: limit,
      cursor: cursor ? { id: cursor } : undefined,
      skip: cursor ? 1 : 0,
    });
  }

  async findByClientMessageId(senderId: string, clientMessageId: string): Promise<Message | null> {
    return this.prisma.message.findFirst({
      where: { senderId, clientMessageId },
    });
  }
}