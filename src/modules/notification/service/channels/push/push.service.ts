import { Injectable, Logger } from '@nestjs/common';
import { getApps } from 'firebase-admin/app';
import { getMessaging, Messaging, SendResponse } from 'firebase-admin/messaging';
import { DeviceService } from '../../device.service.js';

@Injectable()
export class PushService {
  private readonly logger = new Logger(PushService.name);
  private messaging: Messaging | null =
    getApps().length > 0 ? getMessaging() : null;

  constructor(private readonly deviceService: DeviceService) {
    if (!this.messaging)
      this.logger.warn(
        'Firebase Admin SDK is not initialized. Push notifications will not be sent.',
      );
  }

  async send(options: {
    userId: string;
    title: string;
    body: string;
    imageUrl?: string;
    data?: Record<string, string>;
    priority?: 'high' | 'normal';
  }) {
    const tokens = await this.deviceService.getActiveTokens(options.userId);
    if (tokens.length === 0)
      return { sent: 0, failed: 0, invalidTokens: [] as string[] };
    if (!this.messaging)
      return { sent: tokens.length, failed: 0, invalidTokens: [] as string[] };
    const response = await this.messaging.sendEachForMulticast({
      tokens,
      notification: {
        title: options.title,
        body: options.body,
        imageUrl: options.imageUrl,
      },
      data: { ...options.data, clickAction: 'FLUTTER_NOTIFICATION_CLICK' },
    });
    const invalidTokens: string[] = [];
    let sent = 0;
    response.responses.forEach(
      (result: SendResponse, index: number) => {
        if (result.success) sent++;
        else if (
          result.error?.code ===
            'messaging/registration-token-not-registered' ||
          result.error?.code === 'messaging/invalid-registration-token'
        )
          invalidTokens.push(tokens[index]);
      },
    );
    if (invalidTokens.length)
      await this.deviceService.removeInvalidTokens(invalidTokens);
    return { sent, failed: response.responses.length - sent, invalidTokens };
  }
}
