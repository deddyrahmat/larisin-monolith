import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Redis } from 'ioredis';

@Injectable()
export class RedisService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RedisService.name);
  private client!: Redis;
  private subscriber!: Redis;

  constructor(private readonly configService: ConfigService) {}

  onModuleInit() {
    const host = this.configService.get<string>('REDIS_HOST', 'localhost');
    const port = this.configService.get<number>('REDIS_PORT', 6379);
    this.client = new Redis({ host, port });
    this.subscriber = new Redis({ host, port });
    this.client.on('connect', () => this.logger.log('Redis connected'));
    this.client.on('error', (error: any) =>
      this.logger.error('Redis error', error),
    );
  }

  onModuleDestroy() {
    void this.client.disconnect();
    void this.subscriber.disconnect();
  }

  getClient(): Redis {
    return this.client;
  }

  get(key: string) {
    return this.client.get(key);
  }
  async set(key: string, value: string, ttlSeconds?: number): Promise<void> {
    if (ttlSeconds) await this.client.setex(key, ttlSeconds, value);
    else await this.client.set(key, value);
  }
  async del(key: string): Promise<void> {
    await this.client.del(key);
  }
  ttl(key: string) {
    return this.client.ttl(key);
  }
  incr(key: string) {
    return this.client.incr(key);
  }
  publish(channel: string, message: string) {
    return this.client.publish(channel, message);
  }
  subscribe(channel: string, callback: (message: string) => void): void {
    void this.subscriber.subscribe(channel, (error: any) => {
      if (error) this.logger.error(`Failed to subscribe to ${channel}`, error);
    });
    this.subscriber.on(
      'message',
      (receivedChannel: string, message: string) => {
        if (receivedChannel === channel) callback(message);
      },
    );
  }

  async setOnlineStatus(userId: string, socketId: string): Promise<void> {
    const ttl = this.configService.get<number>('ONLINE_PRESENCE_TTL', 30);
    await this.client.set(`online:${userId}`, socketId, 'EX', ttl);
    await this.client.hset('online_map', userId, socketId);
  }

  async removeOnlineStatus(userId: string): Promise<void> {
    await this.client.del(`online:${userId}`);
    await this.client.hdel('online_map', userId);
  }

  async isUserOnline(userId: string): Promise<boolean> {
    return (await this.client.exists(`online:${userId}`)) === 1;
  }

  async refreshOnlineStatus(userId: string, socketId: string): Promise<void> {
    await this.setOnlineStatus(userId, socketId);
  }

  async incrementUnreadCount(userId: string, roomId: string): Promise<number> {
    const newCount = await this.client.hincrby(`unread_rooms:${userId}`, roomId, 1);
    // Dual-Write: Pertahankan key konvensional unread:${userId}:${roomId} untuk kompatibilitas 100%
    await this.client.incr(`unread:${userId}:${roomId}`);
    return Number(newCount);
  }

  async resetUnreadCount(userId: string, roomId: string): Promise<void> {
    await this.client.hdel(`unread_rooms:${userId}`, roomId);
    // Hapus juga key konvensional unread:${userId}:${roomId}
    await this.client.del(`unread:${userId}:${roomId}`);
  }

  async getRoomUnreadCount(userId: string, roomId: string): Promise<number> {
    const val = await this.client.hget(`unread_rooms:${userId}`, roomId);
    if (val !== null && val !== undefined) {
      return Math.max(0, parseInt(val, 10) || 0);
    }
    // Backward compatibility fallback jika key hash belum terbentuk
    const legacy = await this.client.get(`unread:${userId}:${roomId}`);
    return legacy !== null ? Math.max(0, parseInt(legacy, 10) || 0) : 0;
  }

  async getTotalUnreadCount(userId: string): Promise<number> {
    // Menggunakan HVALS O(M) berdasarkan room user, menghindari KEYS O(N) yang memblokir Redis
    const values = await this.client.hvals(`unread_rooms:${userId}`);
    let total = 0;
    for (const val of values) {
      total += parseInt(val || '0', 10) || 0;
    }
    return Math.max(0, total);
  }

  async setTypingIndicator(roomId: string, userId: string): Promise<void> {
    await this.client.set(`typing:${roomId}:${userId}`, '1', 'EX', 3);
  }

  async removeTypingIndicator(roomId: string, userId: string): Promise<void> {
    await this.client.del(`typing:${roomId}:${userId}`);
  }

  async hset(key: string, data: Record<string, string>, ttlSeconds?: number): Promise<void> {
    await this.client.hset(key, data);
    if (ttlSeconds) await this.client.expire(key, ttlSeconds);
  }

  async hgetall(key: string): Promise<Record<string, string>> {
    return this.client.hgetall(key);
  }
}
