import {
  ConnectedSocket,
  MessageBody,
  OnGatewayConnection,
  OnGatewayDisconnect,
  OnGatewayInit,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import { Injectable, Logger, UseGuards } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { OnEvent } from '@nestjs/event-emitter';
import { Server } from 'socket.io';
import { SocketAuthService } from '../../auth/session/socket-auth.service.js';
import { ChatMessagingService, type EnrichedMessagePayload } from '../service/chat-messaging.service.js';
import { RoomService } from '../service/room.service.js';
import { RedisService } from '../../notification/service/redis.service.js';
import { ChatDomainError } from '../domain/chat-domain.error.js';
import { JoinRoomDto } from '../dto/join-room.dto.js';
import { WsSendMessageDto } from '../dto/ws-message.dto.js';
import { WsJwtGuard } from './ws-jwt.guard.js';
import type { SocketWithUser } from './socket-with-user.interface.js';
import { wsOk, wsFail, type WsAck } from '../../../core/ws/ws-ack.js';

@WebSocketGateway({
  cors: { origin: true, credentials: true },
  path: '/socket.io/',
  transports: ['polling', 'websocket'],
})
@Injectable()
export class ChatGateway implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect {
  @WebSocketServer() server!: Server;
  private readonly logger = new Logger(ChatGateway.name);

  constructor(
    private readonly chatMessagingService: ChatMessagingService,
    private readonly roomService: RoomService,
    private readonly redisService: RedisService,
    private readonly socketAuthService: SocketAuthService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  private notifyUnreadUpdate(userId: string, totalUnread: number) {
    this.server.to(`user:${userId}`).emit('unread_update', { totalUnread });
    this.eventEmitter.emit(`chat.unread.${userId}`, { totalUnread });
  }

  /**
   * Autentikasi dilakukan di middleware handshake, sehingga event `connect` di client
   * baru terpicu SETELAH userId dan clientApp terpasang.
   * Menghilangkan race condition `join_room` sebelum token diverifikasi.
   */
  afterInit(server: Server) {
    server.use(async (socket: SocketWithUser, next) => {
      // Koneksi payment (membawa query orderId) ditangani PaymentGateway
      if (socket.handshake.query?.orderId) {
        return next();
      }

      try {
        const principal = await this.socketAuthService.authenticate(socket.handshake);
        socket.userId = principal.userId;
        socket.userRole = principal.role;
        socket.data.userId = principal.userId;
        socket.data.userRole = principal.role;
        socket.data.clientApp = principal.clientApp;
        next();
      } catch (error: any) {
        this.logger.warn(`[WS] Handshake rejected: ${error.message}`);
        const err = new Error(error.message || 'Authentication failed') as Error & { data?: unknown };
        const code = error?.code || 'UNAUTHORIZED';
        err.data = { code, message: error.message || 'Sesi tidak valid, silakan login ulang' };
        next(err);
      }
    });

    this.logger.log('✅ Chat WebSocket Gateway initialized on /socket.io/');
  }

  async handleConnection(socket: SocketWithUser) {
    if (!socket.userId) return; // bukan socket chat (mis. payment)
    await this.redisService.setOnlineStatus(socket.userId, socket.id);
    await socket.join(`user:${socket.userId}`);
    const clientApp = socket.data.clientApp;
    if (clientApp === 'b2c-storefront' || clientApp === 'b2b-portal') {
      await socket.join(`user:${socket.userId}:app:${clientApp}`);
    }
    this.logger.log(`[WS] Connected: userId=${socket.userId} socketId=${socket.id}`);
  }

  @OnEvent('auth.sessions_revoked')
  handleAuthSessionsRevoked(event: {
    userId: string;
    reason: string;
    revokedApps: Array<'b2c-storefront' | 'b2b-portal'>;
    timestamp: string;
  }): void {
    if (!this.server) return;
    for (const app of event.revokedApps) {
      const room = `user:${event.userId}:app:${app}`;
      this.server.to(room).emit('auth:session_revoked', {
        reason: event.reason,
        revokedApps: event.revokedApps,
        timestamp: event.timestamp,
      });
      setTimeout(() => {
        this.server?.in(room).disconnectSockets(true);
      }, 100);
    }
  }

  async handleDisconnect(socket: SocketWithUser) {
    if (!socket.userId) return;
    await this.redisService.removeOnlineStatus(socket.userId);
    for (const roomId of Array.from(socket.rooms).filter((room) => room !== socket.id)) {
      this.server.to(roomId).emit('presence_update', { userId: socket.userId, isOnline: false });
    }
  }

  @UseGuards(WsJwtGuard)
  @SubscribeMessage('join_room')
  async handleJoinRoom(
    @ConnectedSocket() socket: SocketWithUser,
    @MessageBody() dto: JoinRoomDto,
  ): Promise<WsAck<{ roomId: string; onlineParticipants: string[] }>> {
    this.logger.log(`[WS] join_room attempt: roomId=${dto?.roomId} userId=${socket.userId}`);
    if (!dto?.roomId) return wsFail('VALIDATION_ERROR', 'roomId wajib diisi');

    const hasAccess = await this.roomService.validateRoomAccess(dto.roomId, socket.userId!);
    if (!hasAccess) {
      this.logger.warn(`[WS] join_room access denied: roomId=${dto.roomId} userId=${socket.userId}`);
      return wsFail('ACCESS_DENIED', 'Tidak memiliki akses ke room ini');
    }

    const room = await this.roomService.findDetailById(dto.roomId);
    if (!room) {
      this.logger.warn(`[WS] join_room room not found: roomId=${dto.roomId}`);
      return wsFail('ROOM_NOT_FOUND', 'Room tidak ditemukan');
    }

    await socket.join(dto.roomId);
    await this.roomService.updateLastRead(dto.roomId, socket.userId!);
    await this.redisService.resetUnreadCount(socket.userId!, dto.roomId);
    this.server.to(dto.roomId).emit('presence_update', { userId: socket.userId, isOnline: true });
    this.logger.log(`[WS] join_room success: roomId=${dto.roomId} userId=${socket.userId}`);

    const totalUnread = await this.redisService.getTotalUnreadCount(socket.userId!);
    this.notifyUnreadUpdate(socket.userId!, totalUnread);

    return wsOk({
      roomId: dto.roomId,
      onlineParticipants: await this.getOnlineParticipants(dto.roomId),
    });
  }

  @UseGuards(WsJwtGuard)
  @SubscribeMessage('leave_room')
  async handleLeaveRoom(
    @ConnectedSocket() socket: SocketWithUser,
    @MessageBody() data: { roomId: string },
  ): Promise<WsAck<{ roomId: string }>> {
    if (!data?.roomId) return wsFail('VALIDATION_ERROR', 'roomId wajib diisi');
    await socket.leave(data.roomId);
    this.server.to(data.roomId).emit('presence_update', { userId: socket.userId, isOnline: false });
    return wsOk({ roomId: data.roomId });
  }

  /**
   * Kirim pesan dengan validasi use-case, idempotensi, dan standard response envelope.
   * Mengembalikan ACK standar { success: true, data } atau { success: false, error }.
   */
  @UseGuards(WsJwtGuard)
  @SubscribeMessage('send_message')
  async handleSendMessage(
    @ConnectedSocket() socket: SocketWithUser,
    @MessageBody() dto: WsSendMessageDto,
  ): Promise<WsAck<EnrichedMessagePayload>> {
    this.logger.log(
      `[WS] send_message attempt: roomId=${dto?.roomId} userId=${socket.userId} clientMsgId=${dto?.clientMessageId}`,
    );

    try {
      const { message, duplicate } = await this.chatMessagingService.sendMessage(dto, {
        senderId: socket.userId!,
        senderRoleFallback: socket.userRole || 'CUSTOMER',
      });

      // Pastikan pengirim berada di room socket (mis. setelah reconnect)
      if (!socket.rooms.has(dto.roomId)) {
        await socket.join(dto.roomId);
      }

      // Broadcast ke room hanya jika pesan baru (bukan duplikasi hasil retry idempotent)
      if (!duplicate) {
        this.server.to(dto.roomId).emit('new_message', message);
        await this.incrementUnreadForAbsentParticipants(dto.roomId, socket.userId!);
      }

      this.logger.log(
        `[WS] send_message success: roomId=${dto.roomId} messageId=${message.id} duplicate=${duplicate}`,
      );
      return wsOk(message);
    } catch (error: any) {
      if (error instanceof ChatDomainError) {
        this.logger.warn(`[WS] send_message domain error [${error.code}]: ${error.message}`);
        return wsFail(error.code, error.message);
      }

      this.logger.error(`[WS] send_message failed: ${error.message}`, error.stack);
      return wsFail('INTERNAL_SERVER_ERROR', 'Gagal mengirim pesan, silakan coba lagi');
    }
  }

  @UseGuards(WsJwtGuard)
  @SubscribeMessage('typing_start')
  async handleTypingStart(
    @ConnectedSocket() socket: SocketWithUser,
    @MessageBody() data: { roomId: string },
  ): Promise<WsAck<{ ok: boolean }>> {
    if (!data?.roomId) return wsFail('VALIDATION_ERROR', 'roomId wajib diisi');
    await this.redisService.setTypingIndicator(data.roomId, socket.userId!);
    socket.to(data.roomId).emit('user_typing', { userId: socket.userId, roomId: data.roomId });
    return wsOk({ ok: true });
  }

  @UseGuards(WsJwtGuard)
  @SubscribeMessage('typing_stop')
  async handleTypingStop(
    @ConnectedSocket() socket: SocketWithUser,
    @MessageBody() data: { roomId: string },
  ): Promise<WsAck<{ ok: boolean }>> {
    if (!data?.roomId) return wsFail('VALIDATION_ERROR', 'roomId wajib diisi');
    await this.redisService.removeTypingIndicator(data.roomId, socket.userId!);
    socket.to(data.roomId).emit('user_stopped_typing', { userId: socket.userId, roomId: data.roomId });
    return wsOk({ ok: true });
  }

  @UseGuards(WsJwtGuard)
  @SubscribeMessage('mark_as_read')
  async handleMarkAsRead(
    @ConnectedSocket() socket: SocketWithUser,
    @MessageBody() data: { roomId: string },
  ): Promise<WsAck<{ roomId: string }>> {
    if (!data?.roomId) return wsFail('VALIDATION_ERROR', 'roomId wajib diisi');
    await this.roomService.updateLastRead(data.roomId, socket.userId!);
    await this.redisService.resetUnreadCount(socket.userId!, data.roomId);
    const totalUnread = await this.redisService.getTotalUnreadCount(socket.userId!);
    this.notifyUnreadUpdate(socket.userId!, totalUnread);
    return wsOk({ roomId: data.roomId });
  }

  @SubscribeMessage('heartbeat')
  async handleHeartbeat(@ConnectedSocket() socket: SocketWithUser): Promise<WsAck<{ ok: boolean }>> {
    if (socket.userId) {
      await this.redisService.refreshOnlineStatus(socket.userId, socket.id);
    }
    return wsOk({ ok: true });
  }

  async broadcastRoomClosed(roomId: string, reason: string) {
    this.server.to(roomId).emit('room_closed', {
      roomId,
      reason,
      message: this.getRoomClosedMessage(reason),
    });
  }

  private async getOnlineParticipants(roomId: string) {
    const participants = await this.roomService.getParticipants(roomId);
    const online: string[] = [];
    for (const participant of participants) {
      if (await this.redisService.isUserOnline(participant.userId)) {
        online.push(participant.userId);
      }
    }
    return online;
  }

  private async incrementUnreadForAbsentParticipants(roomId: string, senderId: string) {
    const participants = await this.roomService.getParticipants(roomId);
    const sockets = await this.server.in(roomId).fetchSockets();
    for (const participant of participants) {
      if (
        participant.userId !== senderId &&
        !sockets.some((socket: any) => socket.data?.userId === participant.userId)
      ) {
        await this.redisService.incrementUnreadCount(participant.userId, roomId);
        const totalUnread = await this.redisService.getTotalUnreadCount(participant.userId);
        this.notifyUnreadUpdate(participant.userId, totalUnread);
      }
    }
  }

  private getRoomClosedMessage(reason: string) {
    return (
      {
        ORDER_COMPLETED: 'Chat ini telah ditutup karena pesanan sudah selesai.',
        ORDER_CANCELLED: 'Chat ini telah ditutup karena pesanan dibatalkan.',
        MANUAL: 'Chat ini telah ditutup oleh admin.',
      } as Record<string, string>
    )[reason] ?? 'Chat ini telah ditutup.';
  }
}