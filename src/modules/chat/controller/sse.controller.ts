import {
  Controller,
  Req,
  Sse,
  UseGuards,
  MessageEvent,
  Logger,
} from '@nestjs/common';
import { Observable } from 'rxjs';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { RedisService } from '../../notification/service/redis.service.js';

@Controller('chat/sse')
export class SseController {
  private readonly logger = new Logger(SseController.name);

  constructor(
    private readonly redisService: RedisService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  @UseGuards(JwtAuthGuard)
  @Sse('unread')
  streamUnreadCount(@Req() request: any): Observable<MessageEvent> {
    const userId = request.user?.id || request.user?.sub;

    return new Observable<MessageEvent>((subscriber) => {
      if (!userId) {
        subscriber.next({ data: { totalUnread: 0 } });
        subscriber.complete();
        return;
      }

      // 1. Initial State Push: Mengambil unread count awal 1x saja saat koneksi dibuka
      this.redisService
        .getTotalUnreadCount(userId)
        .then((totalUnread) => {
          if (!subscriber.closed) {
            subscriber.next({ data: { totalUnread } });
          }
        })
        .catch((error) => {
          this.logger.error(
            `Failed to fetch initial unread count for user ${userId}: ${error instanceof Error ? error.message : error}`,
          );
        });

      // 2. Reactive Event Listener: Dengarkan event domain unread update untuk user ini
      const eventName = `chat.unread.${userId}`;
      const unreadListener = (payload: { totalUnread: number }) => {
        if (!subscriber.closed) {
          subscriber.next({
            data: { totalUnread: payload.totalUnread },
          });
        }
      };

      this.eventEmitter.on(eventName, unreadListener);

      // 3. Lightweight Keepalive (Heartbeat ping) setiap 30 detik
      // Mencegah proxy / load balancer memutuskan koneksi idle tanpa membebani Redis / Database
      const keepAliveInterval = setInterval(() => {
        if (!subscriber.closed) {
          subscriber.next({
            comment: 'ping',
          } as MessageEvent);
        }
      }, 30_000);

      // 4. Teardown: Membersihkan listener dan timer saat koneksi ditutup
      return () => {
        clearInterval(keepAliveInterval);
        this.eventEmitter.removeListener(eventName, unreadListener);
      };
    });
  }
}
