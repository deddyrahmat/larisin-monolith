import { Injectable, Logger } from '@nestjs/common';
import { EventEmitter2, OnEvent } from '@nestjs/event-emitter';
import { AuthSessionStore } from './auth-session.store.js';
import { TrustedDeviceService } from './trusted-device.service.js';

interface UserStatusUpdatedEvent {
  userId: string;
  isActive: boolean;
}

interface UserDeletedEvent {
  userId: string;
}

@Injectable()
export class AuthLifecycleListener {
  private readonly logger = new Logger(AuthLifecycleListener.name);

  constructor(
    private readonly sessionStore: AuthSessionStore,
    private readonly trustedDevices: TrustedDeviceService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  @OnEvent('user.status_updated')
  async handleUserStatusUpdated(event: UserStatusUpdatedEvent): Promise<void> {
    if (event.isActive) return;
    await this.revokeUserAccess(event.userId, 'USER_DISABLED');
  }

  @OnEvent('user.deleted')
  async handleUserDeleted(event: UserDeletedEvent): Promise<void> {
    await this.revokeUserAccess(event.userId, 'USER_DELETED');
  }

  private async revokeUserAccess(userId: string, reason: string): Promise<void> {
    if (!userId) {
      throw new Error(`Cannot revoke auth access for an event without a userId (${reason}).`);
    }

    try {
      await Promise.all([
        this.sessionStore.revokeAllUserSessions(userId),
        this.trustedDevices.revokeAllDevices(userId),
      ]);
      this.eventEmitter.emit('auth.sessions_revoked', {
        userId,
        reason,
        revokedApps: ['b2c-storefront', 'b2b-portal'],
        timestamp: new Date().toISOString(),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`Failed to revoke auth access for user ${userId}: ${message}`);
      throw error;
    }
  }
}
