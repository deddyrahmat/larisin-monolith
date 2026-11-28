import { Injectable, Inject } from '@nestjs/common';
import { MessageType, ParticipantRole, Message } from '@prisma/client-chat';
import { MessageRepository } from '../repository/message.repository.js';
import { RedisService } from '../../notification/service/redis.service.js';
import { USER_CONTRACT } from '../../user/contract/user.contract.js';
import type { IUserContract } from '../../user/contract/user.contract.js';
import { VENDOR_CONTRACT } from '../../vendor/contract/vendor.contract.js';
import type { IVendorContract } from '../../vendor/contract/vendor.contract.js';

export interface CreateMessageParams {
  roomId: string;
  senderId: string;
  senderRole: ParticipantRole;
  type: MessageType;
  content: string;
  metadata?: Record<string, unknown> | null;
  clientMessageId?: string | null;
}

@Injectable()
export class MessageService {
  constructor(
    private readonly messageRepository: MessageRepository,
    private readonly redisService: RedisService,
    @Inject(USER_CONTRACT) private readonly userContract: IUserContract,
    @Inject(VENDOR_CONTRACT) private readonly vendorContract: IVendorContract,
  ) {}

  async createMessage(params: CreateMessageParams): Promise<Message> {
    return this.messageRepository.create({
      roomId: params.roomId,
      senderId: params.senderId,
      senderRole: params.senderRole,
      type: params.type,
      content: params.content,
      metadata: params.metadata as any,
      clientMessageId: params.clientMessageId ?? null,
    });
  }

  /**
   * Idempotent message creation based on (senderId, clientMessageId).
   * Prevents duplicates when retrying on unstable connections.
   */
  async createIdempotent(
    params: CreateMessageParams,
  ): Promise<{ message: Message; duplicate: boolean }> {
    if (params.clientMessageId) {
      const existing = await this.messageRepository.findByClientMessageId(
        params.senderId,
        params.clientMessageId,
      );
      if (existing) {
        return { message: existing, duplicate: true };
      }
    }

    try {
      const created = await this.createMessage(params);
      return { message: created, duplicate: false };
    } catch (error: any) {
      // Prisma unique constraint violation code P2002
      if (error?.code === 'P2002' && params.clientMessageId) {
        const existing = await this.messageRepository.findByClientMessageId(
          params.senderId,
          params.clientMessageId,
        );
        if (existing) {
          return { message: existing, duplicate: true };
        }
      }
      throw error;
    }
  }

  async getMessageHistory(
    roomId: string,
    _userId: string,
    cursor?: string,
    limit = 30,
    shopId?: string,
  ) {
    const safeLimit = Math.min(50, Math.max(1, limit));
    const messages = await this.messageRepository.findByRoomId(roomId, cursor, safeLimit + 1);
    const hasMore = messages.length > safeLimit;
    if (hasMore) messages.pop();

    const enriched = await Promise.all(
      messages.map(async (message) => ({
        ...message,
        senderInfo: await this.getSenderInfo(message.senderId, message.senderRole, shopId),
      })),
    );

    return {
      messages: enriched,
      hasMore,
      nextCursor: hasMore ? messages[messages.length - 1].id : null,
    };
  }

  async getSenderInfo(
    userId: string,
    role: string,
    shopId?: string,
  ): Promise<{ name: string; avatar: string }> {
    if (role === 'SYSTEM' || userId === 'SYSTEM') {
      return { name: 'Sistem', avatar: '' };
    }

    const cacheKey = `user_cache:${userId}:${shopId || 'none'}`;
    const cached = await this.redisService.hgetall(cacheKey);
    if (cached?.name) return { name: cached.name, avatar: cached.avatar || '' };

    try {
      if (role === 'VENDOR' && shopId) {
        const shop = await this.vendorContract.getShopById(shopId);
        if (shop?.name) {
          const info = { name: shop.name, avatar: shop.logoUrl || '' };
          await this.redisService.hset(cacheKey, info, 300);
          return info;
        }
      }

      const user = await this.userContract.getUserById(userId);
      if (!user) return { name: role === 'VENDOR' ? 'Toko' : 'Pelanggan', avatar: '' };

      const info = { name: user.name || (role === 'VENDOR' ? 'Toko' : 'Pelanggan'), avatar: '' };
      await this.redisService.hset(cacheKey, info, 300);
      return info;
    } catch {
      return { name: role === 'VENDOR' ? 'Toko' : 'Pelanggan', avatar: '' };
    }
  }
}