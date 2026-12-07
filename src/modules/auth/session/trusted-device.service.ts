import { Injectable, Logger } from '@nestjs/common';
import { randomBytes, randomUUID, createHash, timingSafeEqual } from 'crypto';
import { RedisService } from '../../notification/service/redis.service.js';

export interface TrustedDeviceRecord {
  deviceId: string;
  tokenHash: string;
  deviceName: string;
  ipAddress?: string;
  userAgent?: string;
  trustedAt: number;
  lastUsedAt: number;
}

export interface TrustedDevicePublicInfo {
  deviceId: string;
  deviceName: string;
  ipAddress?: string;
  userAgent?: string;
  trustedAt: string;
  lastUsedAt: string;
  isCurrentDevice?: boolean;
}

const TRUSTED_DEVICE_TTL_SECONDS = 30 * 24 * 60 * 60; // 30 hari

@Injectable()
export class TrustedDeviceService {
  private readonly logger = new Logger(TrustedDeviceService.name);

  constructor(private readonly redis: RedisService) {}

  /**
   * Mendaftarkan perangkat tepercaya baru (TTL 30 hari sliding window).
   * Mengembalikan deviceId dan rawToken (CSPRNG 32-byte) untuk disimpan klien.
   */
  async registerDevice(
    userId: string,
    metadata: {
      deviceId?: string;
      deviceName?: string;
      ipAddress?: string;
      userAgent?: string;
    },
  ): Promise<{ deviceId: string; rawToken: string; deviceName: string }> {
    const deviceId = metadata.deviceId || randomUUID();
    const rawToken = randomBytes(32).toString('hex');
    const tokenHash = createHash('sha256').update(rawToken).digest('hex');
    const now = Date.now();

    const deviceName =
      metadata.deviceName ||
      this.parseDeviceName(metadata.userAgent) ||
      'Perangkat Dikenal';

    const record: TrustedDeviceRecord = {
      deviceId,
      tokenHash,
      deviceName,
      ipAddress: metadata.ipAddress,
      userAgent: metadata.userAgent,
      trustedAt: now,
      lastUsedAt: now,
    };

    const deviceKey = `device:trusted:${userId}:${deviceId}`;
    const userDevicesKey = `device:user_devices:${userId}`;
    const client = this.redis.getClient();

    await client
      .pipeline()
      .set(deviceKey, JSON.stringify(record), 'EX', TRUSTED_DEVICE_TTL_SECONDS)
      .sadd(userDevicesKey, deviceId)
      .expire(userDevicesKey, TRUSTED_DEVICE_TTL_SECONDS)
      .exec();

    this.logger.log(
      `[TRUSTED_DEVICE] Registered device=${deviceId} user=${userId} name="${deviceName}"`,
    );

    return { deviceId, rawToken, deviceName };
  }

  /**
   * Memverifikasi apakah deviceId dan rawToken milik perangkat tepercaya aktif.
   * Menggunakan timingSafeEqual dan memperbarui sliding TTL 30 hari jika cocok.
   */
  async verifyDevice(
    userId: string,
    deviceId: string,
    rawToken: string,
    currentIp?: string,
  ): Promise<TrustedDeviceRecord | null> {
    if (!userId || !deviceId || !rawToken) return null;

    try {
      const client = this.redis.getClient();
      const deviceKey = `device:trusted:${userId}:${deviceId}`;
      const rawData = await client.get(deviceKey);
      if (!rawData) return null;

      const record: TrustedDeviceRecord = JSON.parse(rawData);
      const computedHash = createHash('sha256').update(rawToken).digest('hex');

      const computedBuf = Buffer.from(computedHash, 'hex');
      const storedBuf = Buffer.from(record.tokenHash, 'hex');

      if (
        computedBuf.length !== storedBuf.length ||
        !timingSafeEqual(computedBuf, storedBuf)
      ) {
        return null;
      }

      record.lastUsedAt = Date.now();
      if (currentIp) record.ipAddress = currentIp;

      const userDevicesKey = `device:user_devices:${userId}`;
      await client
        .pipeline()
        .set(deviceKey, JSON.stringify(record), 'EX', TRUSTED_DEVICE_TTL_SECONDS)
        .expire(userDevicesKey, TRUSTED_DEVICE_TTL_SECONDS)
        .exec();

      return record;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(
        `Failed to verify trusted device for user ${userId}: ${message}`,
      );
      return null;
    }
  }

  /**
   * Mengambil daftar seluruh perangkat tepercaya milik user.
   */
  async listUserDevices(
    userId: string,
    currentDeviceId?: string,
  ): Promise<TrustedDevicePublicInfo[]> {
    try {
      const client = this.redis.getClient();
      const userDevicesKey = `device:user_devices:${userId}`;
      const deviceIds = await client.smembers(userDevicesKey);
      if (!deviceIds || deviceIds.length === 0) return [];

      const devices: TrustedDevicePublicInfo[] = [];

      for (const devId of deviceIds) {
        const deviceKey = `device:trusted:${userId}:${devId}`;
        const rawData = await client.get(deviceKey);
        if (!rawData) {
          await client.srem(userDevicesKey, devId);
          continue;
        }

        const record: TrustedDeviceRecord = JSON.parse(rawData);
        devices.push({
          deviceId: record.deviceId,
          deviceName: record.deviceName,
          ipAddress: record.ipAddress,
          userAgent: record.userAgent,
          trustedAt: new Date(record.trustedAt).toISOString(),
          lastUsedAt: new Date(record.lastUsedAt).toISOString(),
          isCurrentDevice: Boolean(currentDeviceId && devId === currentDeviceId),
        });
      }

      return devices.sort(
        (a, b) =>
          new Date(b.lastUsedAt).getTime() - new Date(a.lastUsedAt).getTime(),
      );
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(
        `Failed to list trusted devices for user ${userId}: ${message}`,
      );
      throw err;
    }
  }

  /**
   * Mencabut satu perangkat tepercaya tertentu.
   */
  async revokeDevice(userId: string, deviceId: string): Promise<boolean> {
    const client = this.redis.getClient();
    const deviceKey = `device:trusted:${userId}:${deviceId}`;
    const userDevicesKey = `device:user_devices:${userId}`;

    await client
      .pipeline()
      .del(deviceKey)
      .srem(userDevicesKey, deviceId)
      .exec();

    this.logger.log(
      `[TRUSTED_DEVICE] Revoked device=${deviceId} user=${userId}`,
    );
    return true;
  }

  /**
   * Mencabut seluruh perangkat tepercaya milik user.
   */
  async revokeAllDevices(userId: string): Promise<void> {
    const client = this.redis.getClient();
    const userDevicesKey = `device:user_devices:${userId}`;
    const deviceIds = await client.smembers(userDevicesKey);

    if (deviceIds && deviceIds.length > 0) {
      const pipeline = client.pipeline();
      for (const devId of deviceIds) {
        pipeline.del(`device:trusted:${userId}:${devId}`);
      }
      pipeline.del(userDevicesKey);
      await pipeline.exec();
    }

    this.logger.log(`[TRUSTED_DEVICE] Revoked all devices for user=${userId}`);
  }

  private parseDeviceName(userAgent?: string): string {
    if (!userAgent) return 'Perangkat Tidak Dikenal';
    const ua = userAgent;

    if (
      ua.includes('Expo') ||
      ua.includes('okhttp') ||
      ua.includes('ReactNative') ||
      ua.includes('LarisinMobile') ||
      ua.includes('Dalvik') ||
      ua.includes('CFNetwork')
    ) {
      if (ua.includes('Android') || ua.includes('okhttp') || ua.includes('Dalvik')) {
        return 'Aplikasi Larisin (Android)';
      }
      if (ua.includes('iOS') || ua.includes('iPhone') || ua.includes('iPad') || ua.includes('CFNetwork')) {
        return 'Aplikasi Larisin (iOS)';
      }
      return 'Aplikasi Mobile Larisin';
    }

    let browser = 'Browser';
    if (ua.includes('Edg/')) browser = 'Microsoft Edge';
    else if (ua.includes('Chrome/')) browser = 'Google Chrome';
    else if (ua.includes('Safari/') && !ua.includes('Chrome/'))
      browser = 'Apple Safari';
    else if (ua.includes('Firefox/')) browser = 'Mozilla Firefox';

    let os = 'Desktop';
    if (ua.includes('Windows')) os = 'Windows';
    else if (ua.includes('Macintosh') || ua.includes('Mac OS')) os = 'macOS';
    else if (ua.includes('Android')) os = 'Android';
    else if (ua.includes('iPhone') || ua.includes('iPad') || ua.includes('iOS'))
      os = 'iOS';
    else if (ua.includes('Linux')) os = 'Linux';

    return `${browser} (${os})`;
  }
}
