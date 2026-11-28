import {
  Injectable,
  ForbiddenException,
  NotFoundException,
  ConflictException,
  BadRequestException,
  NotImplementedException,
  UnprocessableEntityException,
  Inject,
} from '@nestjs/common';
import { Room, RoomParticipant } from '@prisma/client-chat';
import { RoomRepository } from '../repository/room.repository.js';
import { RedisService } from '../../notification/service/redis.service.js';
import { OrderPrismaService } from '../../order/repository/order-prisma.service.js';
import { VENDOR_CONTRACT } from '../../vendor/contract/vendor.contract.js';
import type { IVendorContract } from '../../vendor/contract/vendor.contract.js';
import { USER_CONTRACT } from '../../user/contract/user.contract.js';
import type { IUserContract } from '../../user/contract/user.contract.js';
import type { CreateRoomDto } from '../dto/create-room.dto.js';

@Injectable()
export class RoomService {
  constructor(
    private readonly roomRepository: RoomRepository,
    private readonly redisService: RedisService,
    private readonly orderPrisma: OrderPrismaService,
    @Inject(VENDOR_CONTRACT) private readonly vendorContract: IVendorContract,
    @Inject(USER_CONTRACT) private readonly userContract: IUserContract,
  ) {}

  async createOrGetRoom(
    dto: CreateRoomDto,
    userId: string,
  ): Promise<Room & { isExisting: boolean }> {
    if (dto.type === 'PRODUCT_INQUIRY') {
      throw new NotImplementedException({
        code: 'FEATURE_NOT_AVAILABLE',
        message: 'Product Inquiry Chat belum tersedia. Fitur ini akan hadir di Fase 2.',
        details: { plannedRelease: 'Q1 2027', currentPhase: 1 },
      });
    }

    if (dto.type !== 'TRANSACTION') {
      throw new BadRequestException({ code: 'INVALID_REQUEST', message: 'Invalid Room Type' });
    }
    if (!dto.orderId) {
      throw new BadRequestException({ code: 'INVALID_REQUEST', message: 'Order ID is required for Transaction Chat' });
    }

    const order = await this.orderPrisma.subOrder.findUnique({
      where: { id: dto.orderId },
      select: { id: true, userId: true, status: true, shopId: true, updatedAt: true },
    });
    if (!order) throw new NotFoundException({ code: 'ORDER_NOT_FOUND', message: 'Order tidak ditemukan' });

    if (order.shopId !== dto.shopId) {
       // Just to ensure security, though not strictly required
       throw new UnprocessableEntityException({ code: 'INVALID_SHOP', message: 'Toko tidak sesuai dengan pesanan' });
    }

    const shop = await this.vendorContract.getShopById(dto.shopId);
    const actualVendorId = shop?.userId || shop?.user_id || shop?.vendorId;
    if (!actualVendorId) {
      throw new UnprocessableEntityException({ code: 'INVALID_SHOP', message: 'Toko tidak valid atau tidak ditemukan' });
    }

    // Status groups & 7-day guarantee window (Standar Tokopedia/Shopee 2026)
    const inFlightStatuses = ['PENDING', 'PAID', 'PROCESSING', 'PACKED', 'SHIPPED', 'DELIVERED'];
    const disputeStatuses = ['RETURN_REQUESTED', 'RETURN_APPROVED', 'RETURN_SHIPPED', 'DISPUTE_IN_MEDIATION'];
    const GUARANTEE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
    const isCompletedWithinGuarantee =
      order.status === 'COMPLETED' &&
      Date.now() - new Date(order.updatedAt).getTime() <= GUARANTEE_WINDOW_MS;

    const isOrderEligibleForChat =
      inFlightStatuses.includes(order.status) ||
      disputeStatuses.includes(order.status) ||
      isCompletedWithinGuarantee;

    // 1. Cek existing room terlebih dahulu.
    const existingRoom = await this.roomRepository.findByOrderId(dto.orderId);
    if (existingRoom) {
      let isAuthorized = userId === order.userId || userId === actualVendorId;
      if (!isAuthorized) {
        try {
          const check = await this.userContract.validateUserPermissions(userId, ['chat:read', 'order:read'], dto.shopId);
          isAuthorized = !!check?.is_authorized;
        } catch {
          // ignore
        }
      }
      if (!isAuthorized) {
        throw new ForbiddenException({ code: 'ORDER_ACCESS_DENIED', message: 'Anda tidak memiliki akses ke order ini' });
      }

      // Standar 2026: Jika room sebelumnya berstatus CLOSED tapi order sekarang eligible untuk chat aktif (sengketa atau masa garansi 7 hari), re-open room!
      if (existingRoom.status === 'CLOSED' && isOrderEligibleForChat) {
        const reopenedRoom = await this.roomRepository.reopenRoom(existingRoom.id);
        return { ...(reopenedRoom || existingRoom), isExisting: true };
      }

      return { ...existingRoom, isExisting: true };
    }

    // 2. Jika room belum ada, pastikan hanya user berkepentingan yang boleh membuat room baru
    let isAuthorized = userId === order.userId || userId === actualVendorId;
    if (!isAuthorized) {
      try {
        const check = await this.userContract.validateUserPermissions(userId, ['chat:read', 'order:read'], dto.shopId);
        isAuthorized = !!check?.is_authorized;
      } catch {
        // ignore
      }
    }
    if (!isAuthorized) {
      throw new ForbiddenException({ code: 'ORDER_ACCESS_DENIED', message: 'Anda tidak memiliki akses ke order ini' });
    }

    // 3. Status order harus eligible untuk membuat room baru
    if (!isOrderEligibleForChat) {
      if (order.status === 'COMPLETED') {
        throw new ForbiddenException({
          code: 'GUARANTEE_EXPIRED',
          message: 'Masa garansi dan obrolan untuk pesanan ini telah selesai (melebihi batas 7 hari).',
          details: { currentStatus: order.status },
        });
      }

      throw new ForbiddenException({
        code: 'ORDER_NOT_ACTIVE',
        message: `Chat tidak tersedia. Status order: ${order.status}. Chat hanya tersedia saat order sedang berjalan atau dalam masa garansi 7 hari.`,
        details: { currentStatus: order.status, allowedStatuses: [...inFlightStatuses, ...disputeStatuses] },
      });
    }

    const room = await this.roomRepository.create({
      type: 'TRANSACTION',
      orderId: dto.orderId,
      shopId: dto.shopId,
      buyerId: order.userId,
      vendorId: actualVendorId,
    });
    await this.roomRepository.createParticipants(room.id, [
      { userId: order.userId, role: 'BUYER' },
      { userId: actualVendorId, role: 'VENDOR' },
    ]);
    return { ...room, isExisting: false };
  }

  async validateRoomAccess(roomId: string, userId: string): Promise<boolean> {
    const cacheKey = `room_access:${roomId}:${userId}`;
    const cached = await this.redisService.get(cacheKey);
    if (cached === '1') return true;

    const participant = await this.roomRepository.findParticipant(roomId, userId);
    if (participant) {
      await this.redisService.set(cacheKey, '1', 300);
      return true;
    }

    // Defensive fallback: jika user adalah buyerId atau vendorId di Room, otomatis buatkan record participant
    const room = await this.roomRepository.findById(roomId);
    if (!room) return false;

    if (room.buyerId === userId || room.vendorId === userId) {
      const role = room.buyerId === userId ? 'BUYER' : 'VENDOR';
      await this.roomRepository.createParticipants(roomId, [{ userId, role }]);
      await this.redisService.set(cacheKey, '1', 300);
      return true;
    }

    // Cek tenant permissions untuk staf toko vendor
    if (room.shopId) {
      try {
        const check = await this.userContract.validateUserPermissions(userId, ['chat:read', 'order:read'], room.shopId);
        if (check?.is_authorized) {
          await this.roomRepository.createParticipants(roomId, [{ userId, role: 'VENDOR' }]);
          await this.redisService.set(cacheKey, '1', 300);
          return true;
        }
      } catch {
        // ignore
      }
    }

    // Jangan cache penolakan lama-lama untuk mencegah race condition (maksimal 5 detik)
    await this.redisService.set(cacheKey, '0', 5);
    return false;
  }

  /**
   * Detail room lengkap untuk REST GET /chat/rooms/:roomId.
   * Mengembalikan room aktif MAUPUN closed, agar riwayat pesan dan status pesanan tetap bisa dibaca.
   */
  async findDetailById(roomId: string): Promise<any | null> {
    const room: any = await this.roomRepository.findById(roomId);
    if (!room) return null;
    return this.enrichRoomDetail(room);
  }

  async findActiveById(roomId: string): Promise<any | null> {
    const room: any = await this.roomRepository.findActiveById(roomId);
    if (!room) return null;
    return this.enrichRoomDetail(room);
  }

  private async enrichRoomDetail(room: any): Promise<any> {
    const shop = await this.vendorContract.getShopById(room.shopId);
    const participants = await Promise.all(
      (room.participants || []).map(async (participant: any) => {
        const isOnline = await this.redisService.isUserOnline(participant.userId);
        if (participant.role !== 'BUYER') {
          return { ...participant, name: shop?.name || 'Toko', avatar: shop?.logoUrl || '', isOnline };
        }
        const user = await this.userContract.getUserById(participant.userId);
        return { ...participant, name: user?.name || 'Pelanggan', avatar: '', isOnline };
      }),
    );

    let orderInfo = null;
    if (room.orderId) {
      const order = await this.orderPrisma.subOrder.findUnique({
        where: { id: room.orderId },
        include: { items: true },
      });
      if (order) {
        orderInfo = {
          orderId: order.id,
          orderNumber: order.id.slice(0, 8).toUpperCase(),
          status: order.status,
          statusLabel: order.status,
          productPreview: order.items[0]?.productName || 'Produk',
          productImageUrl: order.items[0]?.productImage || '',
          quantity: order.items[0]?.quantity || 1,
          orderDate: order.createdAt,
        };
      }
    }

    const shopOnline = room.vendorId ? await this.redisService.isUserOnline(room.vendorId) : false;

    return {
      ...room,
      shopInfo: {
        id: room.shopId,
        name: shop?.name || 'Toko',
        logoUrl: shop?.logoUrl || '',
        isOnline: shopOnline,
      },
      orderInfo,
      participants,
    };
  }

  async findRoomsByUserId(
    userId: string,
    page = 1,
    limit = 20,
    status?: 'ACTIVE' | 'CLOSED',
    shopId?: string,
  ) {
    const result = await this.roomRepository.findRoomsByUserId(
      userId,
      page,
      limit,
      status,
      shopId,
    );
    
    const rooms = await Promise.all(result.rooms.map(async (room: any) => {
      let orderInfo = null;
      if (room.orderId) {
        const order = await this.orderPrisma.subOrder.findUnique({
          where: { id: room.orderId },
          include: { items: true },
        });
        if (order) {
          orderInfo = {
            orderId: order.id,
            orderNumber: order.id.slice(0, 8).toUpperCase(),
            status: order.status,
            statusLabel: order.status,
            productPreview: order.items[0]?.productName || 'Produk',
            productImageUrl: order.items[0]?.productImage || '',
            quantity: order.items[0]?.quantity || 1,
            orderDate: order.createdAt,
          };
        }
      }
      
      const shop = await this.vendorContract.getShopById(room.shopId);

      const participants = await Promise.all(room.participants.map(async (participant: any) => {
        if (participant.role !== 'BUYER') return { ...participant, name: shop?.name || 'Toko', isOnline: true };
        const user = await this.userContract.getUserById(participant.userId);
        return { ...participant, name: user?.name || 'Pelanggan', avatar: '', isOnline: true };
      }));

      const redisUnread = await this.redisService.getRoomUnreadCount(userId, room.id);
      const unreadCount = redisUnread > 0
        ? redisUnread
        : (room.lastMessageAt && room.participants.find((p: any) => p.userId === userId)?.lastReadAt
            ? (room.lastMessageAt > room.participants.find((p: any) => p.userId === userId).lastReadAt ? 1 : 0)
            : (room.lastMessageAt ? 1 : 0));

      return {
        ...room,
        shopInfo: { id: room.shopId, name: shop?.name || 'Toko', logoUrl: shop?.logoUrl || '', isOnline: true },
        orderInfo,
        participants,
        lastMessage: room.messages?.[0] || null,
        unreadCount,
      };
    }));

    return { rooms, total: result.total };
  }

  updateLastRead(roomId: string, userId: string) { return this.roomRepository.updateParticipantLastRead(roomId, userId); }
  updateLastMessageAt(roomId: string) { return this.roomRepository.updateLastMessageAt(roomId); }
  getParticipants(roomId: string): Promise<RoomParticipant[]> { return this.roomRepository.getParticipants(roomId); }

  async closeTransactionRoom(orderId: string, reason: string): Promise<Room | null> {
    const room = await this.roomRepository.findByOrderId(orderId);
    if (!room || room.status !== 'ACTIVE') return null;
    return this.roomRepository.closeRoom(room.id, reason);
  }

  sendSystemMessage(roomId: string, content: string) { return this.roomRepository.createSystemMessage(roomId, content); }
}
