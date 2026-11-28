import { Injectable, Logger } from '@nestjs/common';
import {
  DeliveryStatus,
  NotificationChannel,
  NotificationDelivery,
  NotificationType,
} from '@prisma/client-notification';
import { NotificationPrismaService } from '../repository/notification-prisma.service.js';
import { DeviceService } from './device.service.js';
import { EmailService } from './channels/email/email.service.js';
import { InAppService } from './channels/in-app/in-app.service.js';
import { PushService } from './channels/push/push.service.js';

@Injectable()
export class ChannelDispatcherService {
  private readonly logger = new Logger(ChannelDispatcherService.name);

  constructor(
    private readonly prisma: NotificationPrismaService,
    private readonly emailService: EmailService,
    private readonly pushService: PushService,
    private readonly inAppService: InAppService,
  ) {}

  async dispatch(
    notificationId: string,
    channels: NotificationChannel[],
    userId: string,
    type: NotificationType,
    data: any,
    overrideEmail?: string,
  ) {
    for (const channel of channels) {
      const delivery = await this.prisma.notificationDelivery.create({
        data: { notificationId, channel, status: DeliveryStatus.QUEUED },
      });
      setImmediate(() =>
        this.processDelivery(
          delivery.id,
          userId,
          type,
          data,
          overrideEmail,
        ).catch((error) =>
          this.logger.error(
            `Error processing delivery ${delivery.id}: ${error.message}`,
            error.stack,
          ),
        ),
      );
    }
  }

  async processDelivery(
    deliveryId: string,
    userId: string,
    type: NotificationType,
    data: any,
    overrideEmail?: string,
  ) {
    const delivery = await this.prisma.notificationDelivery.findUnique({
      where: { id: deliveryId },
    });
    if (
      !delivery ||
      (delivery.status !== DeliveryStatus.QUEUED &&
        delivery.status !== DeliveryStatus.FAILED)
    )
      return;
    await this.prisma.notificationDelivery.update({
      where: { id: delivery.id },
      data: {
        status: DeliveryStatus.SENDING,
        attemptCount: { increment: 1 },
        lastAttemptAt: new Date(),
      },
    });
    try {
      if (delivery.channel === NotificationChannel.EMAIL) {
        const recipient =
          overrideEmail ||
          data?.customerEmail ||
          data?.vendorEmail ||
          data?.userEmail ||
          data?.email ||
          data?.to;
        if (!recipient) {
          await this.prisma.notificationDelivery.update({
            where: { id: delivery.id },
            data: {
              status: DeliveryStatus.SKIPPED,
              failureReason:
                'No recipient email specified in payload or user profile',
            },
          });
          return;
        }
        const result = await this.emailService.sendWithTemplate({
          to: recipient,
          type,
          data,
        });
        await this.prisma.notificationDelivery.update({
          where: { id: delivery.id },
          data: {
            status: DeliveryStatus.SENT,
            sentAt: new Date(),
            providerMessageId: result.messageId,
          },
        });
      } else if (delivery.channel === NotificationChannel.PUSH) {
        const result = await this.pushService.send({
          userId,
          title: data.title || 'Notification',
          body: data.body || '',
          data: { type, ...data },
        });
        await this.prisma.notificationDelivery.update({
          where: { id: delivery.id },
          data: {
            status:
              result.sent > 0 ? DeliveryStatus.SENT : DeliveryStatus.SKIPPED,
            sentAt: new Date(),
            providerResponse: { sent: result.sent, failed: result.failed },
          },
        });
      } else if (delivery.channel === NotificationChannel.IN_APP) {
        await this.inAppService.storeAndPublish(
          delivery.notificationId,
          userId,
          data,
        );
        await this.prisma.notificationDelivery.update({
          where: { id: delivery.id },
          data: { status: DeliveryStatus.DELIVERED, deliveredAt: new Date() },
        });
      }
    } catch (error) {
      await this.handleDeliveryFailure(
        delivery,
        error instanceof Error ? error.message : String(error),
      );
    }
  }

  async retryDelivery(delivery: NotificationDelivery) {
    const notification = await this.prisma.notification.findUnique({
      where: { id: delivery.notificationId },
    });
    if (notification)
      await this.processDelivery(
        delivery.id,
        notification.userId,
        notification.type,
        {
          title: notification.title,
          body: notification.body,
          actionUrl: notification.actionUrl,
        },
      );
  }

  private async handleDeliveryFailure(
    delivery: NotificationDelivery,
    reason: string,
  ) {
    this.logger.error(`Delivery failed for ${delivery.id}: ${reason}`);
    const isFinalAttempt = delivery.attemptCount >= delivery.maxAttempts;
    const nextRetryAt = isFinalAttempt
      ? null
      : new Date(Date.now() + Math.pow(5, delivery.attemptCount - 1) * 60000);
    await this.prisma.notificationDelivery.update({
      where: { id: delivery.id },
      data: {
        status: DeliveryStatus.FAILED,
        failureReason: reason,
        failedAt: new Date(),
        nextRetryAt,
      },
    });
    if (isFinalAttempt) {
      const notification = await this.prisma.notification.findUnique({
        where: { id: delivery.notificationId },
      });
      if (notification)
        await this.prisma.notificationDLQ.create({
          data: {
            notificationId: notification.id,
            channel: delivery.channel,
            type: notification.type,
            payload: { title: notification.title, body: notification.body },
            failureReason: reason,
            attemptCount: delivery.attemptCount,
            lastAttemptAt: new Date(),
          },
        });
    }
  }
}
