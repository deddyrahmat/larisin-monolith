import { Injectable } from '@nestjs/common';
import { NotificationPrismaService } from '../repository/notification-prisma.service.js';

@Injectable()
export class DeviceService {
  constructor(private readonly prisma: NotificationPrismaService) {}

  async getActiveTokens(userId: string): Promise<string[]> {
    const devices = await this.prisma.deviceToken.findMany({
      where: {
        userId,
        isActive: true,
        OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
      },
      select: { token: true },
    });

    return devices.map((device) => device.token);
  }

  async removeInvalidTokens(tokens: string[]): Promise<void> {
    if (tokens.length === 0) return;

    await this.prisma.deviceToken.deleteMany({
      where: { token: { in: tokens } },
    });
  }

  async registerToken(
    userId: string,
    token: string,
    platform: string,
    deviceName?: string,
    appVersion?: string,
  ): Promise<void> {
    await this.prisma.deviceToken.upsert({
      where: { token },
      update: {
        userId,
        platform,
        deviceName,
        appVersion,
        isActive: true,
        lastUsedAt: new Date(),
      },
      create: {
        userId,
        token,
        platform,
        deviceName,
        appVersion,
        isActive: true,
      },
    });
  }
}
