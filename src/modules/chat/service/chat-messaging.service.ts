import { Injectable, Logger } from '@nestjs/common';
import { MessageType, ParticipantRole } from '@prisma/client-chat';
import { RoomRepository } from '../repository/room.repository.js';
import { MessageService } from './message.service.js';
import { RoomService } from './room.service.js';
import { ChatDomainError } from '../domain/chat-domain.error.js';
import type { WsSendMessageDto } from '../dto/ws-message.dto.js';

export interface SendMessageContext {
  senderId: string;
  senderRoleFallback: string;
}

export interface EnrichedMessagePayload {
  id: string;
  roomId: string;
  senderId: string;
  senderRole: ParticipantRole;
  type: MessageType;
  content: string;
  metadata: Record<string, unknown> | null;
  clientMessageId: string | null;
  isDeleted: boolean;
  deletedAt: Date | null;
  createdAt: Date;
  senderInfo: { name: string; avatar: string };
}

@Injectable()
export class ChatMessagingService {
  private readonly logger = new Logger(ChatMessagingService.name);

  constructor(
    private readonly roomRepository: RoomRepository,
    private readonly roomService: RoomService,
    private readonly messageService: MessageService,
  ) {}

  /**
   * Mengirim pesan chat dengan validasi domain, idempotensi, dan update status pembacaan.
   */
  async sendMessage(
    dto: WsSendMessageDto,
    context: SendMessageContext,
  ): Promise<{ message: EnrichedMessagePayload; duplicate: boolean }> {
    const roomId = dto?.roomId?.trim();
    const content = typeof dto?.content === 'string' ? dto.content.trim() : '';

    if (!roomId || !content) {
      throw new ChatDomainError('VALIDATION_ERROR', 'Pesan tidak boleh kosong');
    }

    if (content.length > 2000) {
      throw new ChatDomainError('VALIDATION_ERROR', 'Pesan maksimal 2000 karakter');
    }

    if (dto.type && !Object.values(MessageType).includes(dto.type)) {
      throw new ChatDomainError('VALIDATION_ERROR', 'Tipe pesan tidak valid');
    }

    const hasAccess = await this.roomService.validateRoomAccess(roomId, context.senderId);
    if (!hasAccess) {
      this.logger.warn(`[Chat] Access denied: roomId=${roomId} userId=${context.senderId}`);
      throw new ChatDomainError('ACCESS_DENIED', 'Tidak memiliki akses ke room ini');
    }

    const room = await this.roomRepository.findActiveWithParticipants(roomId);
    if (!room) {
      this.logger.warn(`[Chat] Room not found or closed: roomId=${roomId}`);
      throw new ChatDomainError('ROOM_ALREADY_CLOSED', 'Chat ini sudah ditutup');
    }

    const participant = (room.participants || []).find(
      (p: { userId: string; role: ParticipantRole }) => p.userId === context.senderId,
    );
    const senderRole: ParticipantRole =
      participant?.role ??
      (context.senderRoleFallback === 'CUSTOMER'
        ? ParticipantRole.BUYER
        : ParticipantRole.VENDOR);

    const messageType = dto.type || MessageType.TEXT;

    // Idempotent creation: jika clientMessageId sudah pernah terkirim, kembalikan record sebelumnya
    const { message, duplicate } = await this.messageService.createIdempotent({
      roomId,
      senderId: context.senderId,
      senderRole,
      type: messageType,
      content,
      metadata: dto.metadata ?? null,
      clientMessageId: dto.clientMessageId ?? null,
    });

    if (!duplicate) {
      await Promise.all([
        this.roomRepository.updateLastMessageAt(roomId),
        this.roomRepository.updateParticipantLastRead(roomId, context.senderId),
      ]);
    }

    const senderInfo = await this.messageService.getSenderInfo(
      context.senderId,
      senderRole,
      room.shopId,
    );

    const payload: EnrichedMessagePayload = {
      id: message.id,
      roomId: message.roomId,
      senderId: message.senderId,
      senderRole: message.senderRole,
      type: message.type,
      content: message.content,
      metadata: (message.metadata as Record<string, unknown>) ?? null,
      clientMessageId: message.clientMessageId ?? dto.clientMessageId ?? null,
      isDeleted: message.isDeleted,
      deletedAt: message.deletedAt,
      createdAt: message.createdAt,
      senderInfo,
    };

    return { message: payload, duplicate };
  }
}
