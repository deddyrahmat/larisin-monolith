import {
  ConnectedSocket,
  MessageBody,
  OnGatewayConnection,
  OnGatewayDisconnect,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { Server, Socket } from 'socket.io';
import {
  SocketAuthService,
  type SocketPrincipal,
} from '../../auth/session/socket-auth.service.js';
import { isPlatformAdminOrStaff } from '../../../core/auth/portal-policy.js';
import { wsOk, wsFail, type WsAck } from '../../../core/ws/ws-ack.js';
import { PaymentService } from '../service/payment.service.js';

@WebSocketGateway({
  cors: { origin: true, credentials: true },
  path: '/socket.io/',
  transports: ['polling', 'websocket'],
})
@Injectable()
export class PaymentGateway implements OnGatewayConnection, OnGatewayDisconnect {
  private readonly logger = new Logger(PaymentGateway.name);

  @WebSocketServer()
  server!: Server;

  constructor(
    private readonly socketAuthService: SocketAuthService,
    private readonly paymentService: PaymentService,
  ) {}

  private async resolveSocketPrincipal(
    socket: Socket,
  ): Promise<SocketPrincipal | null> {
    if (socket.data?.user?.userId) {
      return socket.data.user as SocketPrincipal;
    }
    try {
      const principal = await this.socketAuthService.authenticate(socket.handshake);
      socket.data.user = principal;
      return principal;
    } catch {
      return null;
    }
  }

  @OnEvent('payment.status_updated')
  handlePaymentStatusUpdated(data: { orderId: string; status: string; userId?: string }): void {
    const { orderId, status, userId } = data;
    this.logger.log(
      `[EventEmitter] Broadcasting status update for order ${orderId}: ${status}`,
    );
    this.server.to(`order:${orderId}`).emit(`payment_status:${orderId}`, {
      orderId,
      status,
    });
    this.server.to(`order:${orderId}`).emit('payment_status', {
      orderId,
      status,
    });
    if (userId) {
      this.server.to(`user:${userId}`).emit('payment_status', {
        orderId,
        status,
      });
      this.server.to(`user:${userId}`).emit('order_updated', {
        orderId,
        status,
        type: 'PAYMENT',
      });
    }
  }

  @OnEvent('payment.success')
  handlePaymentSuccess(payload: any): void {
    const orderId = payload?.orderId || payload?.parentOrderId;
    const userId = payload?.userId;
    if (!orderId) return;
    this.logger.log(
      `[EventEmitter] Broadcasting payment.success for order ${orderId} (user: ${userId || 'unknown'})`,
    );
    this.server.to(`order:${orderId}`).emit(`payment_status:${orderId}`, {
      orderId,
      status: 'PAID',
    });
    this.server.to(`order:${orderId}`).emit('payment_status', {
      orderId,
      status: 'PAID',
    });
    if (userId) {
      this.server.to(`user:${userId}`).emit('payment_status', {
        orderId,
        status: 'PAID',
      });
      this.server.to(`user:${userId}`).emit('order_updated', {
        orderId,
        status: 'PAID',
        type: 'PAYMENT_SUCCESS',
      });
    }
  }

  @OnEvent('suborder.shipped')
  handleSubOrderShipped(payload: any): void {
    const userId = payload?.userId;
    const orderId = payload?.subOrderId || payload?.parentOrderId;
    if (userId) {
      this.logger.log(`[EventEmitter] Broadcasting order_updated (SHIPPED) for user ${userId}`);
      this.server.to(`user:${userId}`).emit('order_updated', {
        orderId,
        status: 'SHIPPED',
        trackingNumber: payload?.trackingNumber,
        type: 'SHIPPING',
      });
    }
  }

  @OnEvent('suborder.completed')
  handleSubOrderCompleted(payload: any): void {
    const userId = payload?.userId;
    const orderId = payload?.subOrderId || payload?.parentOrderId;
    if (userId) {
      this.logger.log(`[EventEmitter] Broadcasting order_updated (COMPLETED) for user ${userId}`);
      this.server.to(`user:${userId}`).emit('order_updated', {
        orderId,
        status: 'COMPLETED',
        type: 'COMPLETION',
      });
    }
  }

  @OnEvent('suborder.cancelled')
  handleSubOrderCancelled(payload: any): void {
    const userId = payload?.userId;
    const orderId = payload?.subOrderId || payload?.parentOrderId;
    if (userId) {
      this.logger.log(`[EventEmitter] Broadcasting order_updated (CANCELLED) for user ${userId}`);
      this.server.to(`user:${userId}`).emit('order_updated', {
        orderId,
        status: 'CANCELLED',
        type: 'CANCELLATION',
      });
    }
  }

  async handleConnection(socket: Socket): Promise<void> {
    // Gateway ini berbagi namespace default dengan ChatGateway.
    // Hanya proses koneksi payment (yang membawa query orderId); abaikan koneksi lain
    // agar socket chat tidak ikut di-disconnect.
    const orderId = (socket.handshake.query?.orderId as string | undefined)?.trim();
    if (!orderId) return;

    try {
      const principal = await this.socketAuthService.authenticate(socket.handshake);
      socket.data.user = principal;

      const isAdmin = isPlatformAdminOrStaff(principal.role);
      const allowed = await this.paymentService.canAccessOrderPayment(
        orderId,
        principal.userId,
        isAdmin,
      );
      if (!allowed) {
        this.logger.warn(
          `[PaymentWS] Blocked unauthorized room join order:${orderId} by user=${principal.userId} (socket: ${socket.id})`,
        );
        socket.disconnect(true);
        return;
      }

      await socket.join(`order:${orderId}`);
      if (principal.userId) {
        await socket.join(`user:${principal.userId}`);
      }
      this.logger.log(
        `[PaymentWS] Client connected and joined order:${orderId} (socket: ${socket.id}, user: ${principal.userId})`,
      );
    } catch (error: any) {
      this.logger.warn(
        `[PaymentWS] Connection authentication failed: ${error?.message || error}`,
      );
      socket.disconnect(true);
    }
  }

  handleDisconnect(socket: Socket): void {
    const orderId = socket.handshake.query?.orderId;
    if (orderId) {
      this.logger.log(
        `[PaymentWS] Client disconnected: ${socket.id} (order:${orderId})`,
      );
    }
  }

  @SubscribeMessage('subscribeToOrder')
  async handleSubscribeToOrder(
    @ConnectedSocket() socket: Socket,
    @MessageBody() data: { orderId?: string } | string,
  ): Promise<WsAck<{ orderId: string }>> {
    return this.subscribeSocketToOrder(socket, 'subscribeToOrder', data);
  }

  @SubscribeMessage('join_order_room')
  async handleJoinOrderRoom(
    @ConnectedSocket() socket: Socket,
    @MessageBody() data: { orderId?: string } | string,
  ): Promise<WsAck<{ orderId: string }>> {
    return this.subscribeSocketToOrder(socket, 'join_order_room', data);
  }

  @SubscribeMessage('subscribeToUser')
  async handleSubscribeToUser(
    @ConnectedSocket() socket: Socket,
    @MessageBody() data: { userId?: string } | string,
  ): Promise<WsAck<{ userId: string }>> {
    const principal = await this.resolveSocketPrincipal(socket);
    if (!principal?.userId) {
      return wsFail('UNAUTHORIZED', 'Autentikasi diperlukan untuk subscribe notifikasi user');
    }

    const requestedUserId =
      typeof data === 'string'
        ? data.trim()
        : data?.userId?.trim() || principal.userId;

    if (!requestedUserId) {
      return wsFail('VALIDATION_ERROR', 'userId wajib diisi');
    }

    const isAdmin = isPlatformAdminOrStaff(principal.role);
    if (!isAdmin && requestedUserId !== principal.userId) {
      this.logger.warn(
        `[PaymentWS] Blocked cross-user room IDOR: user=${principal.userId} attempted user:${requestedUserId}`,
      );
      return wsFail('FORBIDDEN', 'Anda tidak memiliki akses ke kanal notifikasi user lain');
    }

    await socket.join(`user:${requestedUserId}`);
    this.logger.log(
      `[PaymentWS] Socket ${socket.id} subscribed to user:${requestedUserId}`,
    );
    return wsOk({ userId: requestedUserId });
  }

  private async subscribeSocketToOrder(
    socket: Socket,
    event: string,
    data: { orderId?: string } | string,
  ): Promise<WsAck<{ orderId: string }>> {
    const orderId =
      typeof data === 'string' ? data.trim() : data?.orderId?.trim();
    if (!orderId) {
      return wsFail('VALIDATION_ERROR', 'orderId wajib diisi');
    }

    const principal = await this.resolveSocketPrincipal(socket);
    if (!principal?.userId) {
      return wsFail('UNAUTHORIZED', 'Autentikasi diperlukan untuk memantau status pembayaran');
    }

    const isAdmin = isPlatformAdminOrStaff(principal.role);
    const allowed = await this.paymentService.canAccessOrderPayment(
      orderId,
      principal.userId,
      isAdmin,
    );
    if (!allowed) {
      this.logger.warn(
        `[PaymentWS] Blocked order room IDOR via ${event}: user=${principal.userId} attempted order:${orderId}`,
      );
      return wsFail('FORBIDDEN', 'Anda tidak memiliki akses ke pesanan ini');
    }

    await socket.join(`order:${orderId}`);
    this.logger.log(
      `[PaymentWS] Socket ${socket.id} subscribed to order:${orderId} via ${event}`,
    );
    return wsOk({ orderId });
  }
}
