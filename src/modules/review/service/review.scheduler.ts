import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ReviewPrismaService } from '../repository/review-prisma.service.js';

import { FileUploaderService } from '../../../core/infrastructure/file-gateway/file-uploader.service.js';

@Injectable()
export class ReviewScheduler {
  private readonly logger = new Logger(ReviewScheduler.name);

  constructor(
    private readonly prisma: ReviewPrismaService,
    private readonly eventEmitter: EventEmitter2,
    private readonly uploaderService: FileUploaderService,
  ) {}

  @Cron(CronExpression.EVERY_DAY_AT_MIDNIGHT)
  async sendReviewReminders() {
    this.logger.log('Running daily review reminder job...');

    try {
      const now = new Date();
      const eligibilities = await this.prisma.reviewEligibility.findMany({
        where: {
          status: 'PENDING',
        },
      });

      let sentCount = 0;

      for (const el of eligibilities) {
        try {
          const daysSince = Math.floor(
            (now.getTime() - el.createdAt.getTime()) / (1000 * 3600 * 24),
          );

          let reminderType: 'D3' | 'D14' | 'D25' | null = null;
          let newRemindersSent = el.remindersSent;

          if (daysSince === 3 && el.remindersSent === 0) {
            reminderType = 'D3';
            newRemindersSent = 1;
          } else if (daysSince === 14 && el.remindersSent === 1) {
            reminderType = 'D14';
            newRemindersSent = 2;
          } else if (daysSince === 25 && el.remindersSent === 2) {
            reminderType = 'D25';
            newRemindersSent = 3;
          }

          if (reminderType) {
            this.eventEmitter.emit('review.reminder', {
              userId: el.userId,
              subOrderId: el.subOrderId,
              reminderType,
              timestamp: new Date().toISOString(),
            });

            await this.prisma.reviewEligibility.update({
              where: { id: el.id },
              data: { remindersSent: newRemindersSent },
            });

            sentCount++;
          }
        } catch (itemError: any) {
          this.logger.error(
            `Failed to process review reminder for eligibility ID ${el.id}: ${itemError?.message}`,
            itemError?.stack,
          );
        }
      }

      this.logger.log(`Sent ${sentCount} review reminders.`);
    } catch (error: any) {
      this.logger.error(
        `Error executing daily review reminder job: ${error?.message}`,
        error?.stack,
      );
    }
  }

  @Cron(CronExpression.EVERY_HOUR)
  async cleanupExpiredVideoSessions() {
    this.logger.log(
      'Running hourly cleanup for expired video upload sessions...',
    );

    try {
      const expiredSessions = await this.prisma.videoUploadSession.findMany({
        where: {
          status: { in: ['INITIATED', 'UPLOADING'] },
          expiresAt: { lt: new Date() },
        },
      });

      for (const s of expiredSessions) {
        if (s.uploadId && s.filePath) {
          await this.uploaderService
            .abortVideoUpload(s.uploadId, s.filePath)
            .catch(() => null);
        }
      }

      const result = await this.prisma.videoUploadSession.deleteMany({
        where: {
          id: { in: expiredSessions.map((s) => s.id) },
        },
      });

      if (result.count > 0) {
        this.logger.log(`Cleaned up ${result.count} expired video sessions.`);
      }
    } catch (error: any) {
      this.logger.error(
        `Error cleaning up expired video upload sessions: ${error?.message}`,
        error?.stack,
      );
    }
  }

  @Cron(CronExpression.EVERY_DAY_AT_1AM)
  async markExpiredEligibilities() {
    this.logger.log(
      'Running daily job to mark expired review eligibilities...',
    );

    try {
      const result = await this.prisma.reviewEligibility.updateMany({
        where: {
          status: 'PENDING',
          expiresAt: { lt: new Date() },
        },
        data: {
          status: 'EXPIRED',
        },
      });

      if (result.count > 0) {
        this.logger.log(
          `Marked ${result.count} review eligibilities as EXPIRED.`,
        );
      }
    } catch (error: any) {
      this.logger.error(
        `Error marking expired review eligibilities: ${error?.message}`,
        error?.stack,
      );
    }
  }
}
