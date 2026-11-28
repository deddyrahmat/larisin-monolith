import { Injectable, Logger } from '@nestjs/common';
import {
  NotificationCategory,
  NotificationChannel,
  NotificationPriority,
  NotificationType,
} from '@prisma/client-notification';
import { createPaginationMeta } from '../../../core/utils/pagination.js';
import { NotificationPrismaService } from '../repository/notification-prisma.service.js';
import { ChannelDispatcherService } from './channel-dispatcher.service.js';
import { RedisService } from './redis.service.js';
import { NotFoundAppException } from '../../../core/exceptions/app.exception.js';
import { ErrorCode } from '../../../core/exceptions/error-codes.js';

export interface CreateNotificationDto {
  userId: string;
  type: NotificationType;
  category: NotificationCategory;
  priority?: NotificationPriority;
  channels: NotificationChannel[];
  idempotencyKey: string;
  title: string;
  body: string;
  imageUrl?: string;
  actionUrl?: string;
  sourceService?: string;
  sourceEventId?: string;
  referenceId?: string;
  referenceType?: string;
  templateData?: Record<string, any>;
  overrideEmail?: string;
}

@Injectable()
export class NotificationService {
  private readonly logger = new Logger(NotificationService.name);

  constructor(
    private readonly prisma: NotificationPrismaService,
    private readonly dispatcher: ChannelDispatcherService,
    private readonly redis: RedisService,
  ) {}

  async createAndDispatch(payload: CreateNotificationDto): Promise<void> {
    const redisKey = `notif:idempotency:${payload.idempotencyKey}`;
    if (await this.redis.get(redisKey)) {
      this.logger.debug(
        `Duplicate notification prevented for key: ${payload.idempotencyKey}`,
      );
      return;
    }
    await this.redis.set(redisKey, 'processing', 24 * 60 * 60);

    const activeChannels = await this.filterChannelsByPreference(
      payload.userId,
      payload.category,
      payload.channels,
    );
    if (activeChannels.length === 0) {
      this.logger.log(
        `No active channels for user ${payload.userId} (category: ${payload.category})`,
      );
      return;
    }

    const notification = await this.prisma.notification.create({
      data: {
        userId: payload.userId,
        type: payload.type,
        category: payload.category,
        priority: payload.priority || NotificationPriority.TRANSACTIONAL,
        title: payload.title,
        body: payload.body,
        imageUrl: payload.imageUrl,
        actionUrl: payload.actionUrl,
        sourceService: payload.sourceService || 'unknown',
        sourceEventId: payload.sourceEventId,
        referenceId: payload.referenceId,
        referenceType: payload.referenceType,
        idempotencyKey: payload.idempotencyKey,
        requestedChannels: activeChannels,
      },
    });

    await this.dispatcher.dispatch(
      notification.id,
      activeChannels,
      payload.userId,
      payload.type,
      {
        ...payload.templateData,
        title: payload.title,
        body: payload.body,
        actionUrl: payload.actionUrl,
        imageUrl: payload.imageUrl,
      },
      payload.overrideEmail,
    );
  }

  async getUserNotifications(
    userId: string,
    page = 1,
    limit = 20,
    isRead?: boolean,
    category?: NotificationCategory,
  ) {
    const safePage = Math.max(1, page);
    const safeLimit = Math.min(Math.max(1, limit), 100);
    const skip = (safePage - 1) * safeLimit;
    const where: any = { userId };
    if (isRead !== undefined) where.isRead = isRead;
    if (category) where.category = category;

    const [notifications, total, unreadCount] = await Promise.all([
      this.prisma.notification.findMany({
        where,
        skip,
        take: safeLimit,
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.notification.count({ where }),
      this.prisma.notification.count({ where: { userId, isRead: false } }),
    ]);

    return {
      data: { items: notifications, unreadCount },
      meta: createPaginationMeta(total, safePage, safeLimit),
    };
  }

  async getUnreadCount(userId: string) {
    const count = await this.prisma.notification.count({
      where: { userId, isRead: false },
    });
    return { unreadCount: count };
  }

  async markAsRead(notificationId: string, userId: string) {
    const notification = await this.prisma.notification.findFirst({
      where: { id: notificationId, userId },
    });
    if (!notification)
      throw new NotFoundAppException(
        'Notifikasi tidak ditemukan',
        ErrorCode.NOT_FOUND,
        { notificationId, userId },
      );
    return this.prisma.notification.update({
      where: { id: notificationId },
      data: { isRead: true, readAt: new Date() },
    });
  }

  async markAllAsRead(userId: string) {
    await this.prisma.notification.updateMany({
      where: { userId, isRead: false },
      data: { isRead: true, readAt: new Date() },
    });
    return { message: 'Semua notifikasi berhasil ditandai telah dibaca' };
  }

  async getUserPreferences(userId: string) {
    return this.prisma.userNotificationPreference.upsert({
      where: { userId },
      update: {},
      create: { userId },
    });
  }

  async updateUserPreferences(userId: string, data: any) {
    return this.prisma.userNotificationPreference.upsert({
      where: { userId },
      update: data,
      create: { userId, ...data },
    });
  }

  async registerDeviceToken(
    userId: string,
    token: string,
    platform: string,
    deviceName?: string,
  ) {
    return this.prisma.deviceToken.upsert({
      where: { token },
      update: {
        userId,
        platform,
        deviceName,
        isActive: true,
        lastUsedAt: new Date(),
      },
      create: { userId, token, platform, deviceName, isActive: true },
    });
  }

  private async filterChannelsByPreference(
    userId: string,
    category: NotificationCategory,
    requestedChannels: NotificationChannel[],
  ) {
    if (!userId || userId === 'system') return requestedChannels;
    let prefs;
    try {
      prefs = await this.prisma.userNotificationPreference.upsert({
        where: { userId },
        update: {},
        create: { userId },
      });
    } catch (e: any) {
      if (e.code === 'P2002') {
        prefs = await this.prisma.userNotificationPreference.findUnique({ where: { userId } });
      } else {
        throw e;
      }
    }
    if (prefs && prefs.isMuted && category !== NotificationCategory.SECURITY) {
      if (!prefs.mutedUntil || prefs.mutedUntil > new Date()) return [];
      await this.prisma.userNotificationPreference.update({
        where: { userId },
        data: { isMuted: false, mutedUntil: null },
      });
    }
    const catKey =
      category.charAt(0).toUpperCase() + category.slice(1).toLowerCase();
    return requestedChannels.filter((channel) => {
      if (
        category === NotificationCategory.TRANSACTIONAL ||
        category === NotificationCategory.SECURITY
      )
        return true;
      const prefKey =
        channel === NotificationChannel.EMAIL
          ? `email${catKey}`
          : channel === NotificationChannel.PUSH
            ? `push${catKey}`
            : channel === NotificationChannel.IN_APP
              ? `inApp${catKey}`
              : '';
      return (prefs as any)[prefKey] !== false;
    });
  }
}
