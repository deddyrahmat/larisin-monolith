import { Injectable } from '@nestjs/common';
import { RedisService } from '../../redis.service.js';

@Injectable()
export class InAppService {
  constructor(private readonly redis: RedisService) {}

  async storeAndPublish(
    notificationId: string,
    userId: string,
    data: any,
  ): Promise<void> {
    await this.redis.publish(
      `notif:live:${userId}`,
      JSON.stringify({
        id: notificationId,
        ...data,
        createdAt: new Date().toISOString(),
      }),
    );
  }
}
