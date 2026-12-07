import { Injectable, Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { RedisService } from '../../notification/service/redis.service.js';

export type SecurityAuditAction =
  | 'REGISTER_INITIATED'
  | 'REGISTER_VERIFIED'
  | 'OTP_REQUESTED'
  | 'OTP_RESENT'
  | 'OTP_VERIFY_SUCCESS'
  | 'OTP_VERIFY_FAILED'
  | 'ACCOUNT_LOCKED_OUT'
  | 'LOGIN_PASSWORD_SUCCESS'
  | 'LOGIN_PASSWORD_FAILED'
  | 'LOGIN_PASSWORD_LOCKED'
  | 'LOGIN_OTP_SUCCESS'
  | 'TRUSTED_DEVICE_USED'
  | 'TRUSTED_DEVICE_REGISTERED'
  | 'TRUSTED_DEVICE_REVOKED'
  | 'PASSWORD_RESET_REQUESTED'
  | 'PASSWORD_RESET_SUCCESS'
  | 'PASSWORD_CHANGED'
  | 'LOGOUT'
  | 'SSO_HANDOFF_INITIATED'
  | 'SSO_EXCHANGE_SUCCESS'
  | 'SSO_EXCHANGE_FAILED'
  | 'OTP_LOCKED_OUT'
  | 'VENDOR_CROSS_APP_LOGOUT';

export interface SecurityAuditEvent {
  userId?: string;
  email: string;
  action: SecurityAuditAction;
  status: 'SUCCESS' | 'FAILED' | 'BLOCKED';
  ipAddress?: string;
  userAgent?: string;
  details?: Record<string, unknown>;
  timestamp?: string;
}

@Injectable()
export class SecurityAuditService {
  private readonly logger = new Logger(SecurityAuditService.name);

  constructor(
    private readonly redis: RedisService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  /**
   * Mencatat event keamanan ke ring buffer Redis (maks 50 item per user, TTL 30 hari)
   * dan memancarkan event internal jika terdeteksi blokir / lockout.
   */
  async recordEvent(event: SecurityAuditEvent): Promise<void> {
    const timestamp = event.timestamp || new Date().toISOString();
    const payload: SecurityAuditEvent = {
      ...event,
      timestamp,
    };

    this.logger.log(
      `[SECURITY_AUDIT] action=${event.action} status=${event.status} email=${event.email} ip=${event.ipAddress || 'unknown'}`,
    );

    try {
      const client = this.redis.getClient();
      const serialized = JSON.stringify(payload);
      const pipeline = client.pipeline();

      if (event.userId) {
        const userKey = `audit:user:${event.userId}`;
        pipeline
          .lpush(userKey, serialized)
          .ltrim(userKey, 0, 49)
          .expire(userKey, 30 * 24 * 60 * 60);
      }

      if (event.email) {
        const emailKey = `audit:auth:${event.email.toLowerCase().trim()}`;
        pipeline
          .lpush(emailKey, serialized)
          .ltrim(emailKey, 0, 49)
          .expire(emailKey, 30 * 24 * 60 * 60);
      }

      await pipeline.exec();
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Failed to buffer security audit in Redis: ${message}`);
    }

    if (
      event.action === 'ACCOUNT_LOCKED_OUT' ||
      event.action === 'LOGIN_PASSWORD_LOCKED' ||
      event.status === 'BLOCKED'
    ) {
      try {
        this.eventEmitter.emit('security.alert', {
          type: 'ACCOUNT_SECURITY_ALERT',
          email: event.email,
          userId: event.userId,
          action: event.action,
          reason:
            (typeof event.details?.reason === 'string' && event.details.reason) ||
            'Terlalu banyak percobaan gagal atau terdeteksi aktivitas mencurigakan.',
          ipAddress: event.ipAddress || 'Tidak diketahui',
          userAgent: event.userAgent || 'Tidak diketahui',
          timestamp,
        });
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        this.logger.warn(`Failed to emit security.alert event: ${message}`);
      }
    }
  }

  /**
   * Mengambil riwayat aktivitas keamanan terbaru untuk halaman Pusat Keamanan Akun.
   */
  async getRecentActivities(
    userId: string,
    email?: string,
    limit: number = 20,
  ): Promise<SecurityAuditEvent[]> {
    try {
      const client = this.redis.getClient();
      const userKey = `audit:user:${userId}`;
      const rawEntries = await client.lrange(userKey, 0, limit - 1);
      if (rawEntries && rawEntries.length > 0) {
        return rawEntries.map((entry) => JSON.parse(entry) as SecurityAuditEvent);
      }

      if (email) {
        const emailKey = `audit:auth:${email.toLowerCase().trim()}`;
        const fallbackEntries = await client.lrange(emailKey, 0, limit - 1);
        return fallbackEntries.map((entry) => JSON.parse(entry) as SecurityAuditEvent);
      }

      return [];
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Failed to fetch security audit from Redis: ${message}`);
      return [];
    }
  }
}
