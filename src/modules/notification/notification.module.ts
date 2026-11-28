import { forwardRef, Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { ThrottlerModule } from '@nestjs/throttler';
import { NotificationPrismaService } from './repository/notification-prisma.service.js';
import { NotificationController } from './controller/notification.controller.js';
import { OtpController } from './controller/otp.controller.js';
import { ChannelDispatcherService } from './service/channel-dispatcher.service.js';
import { DeviceService } from './service/device.service.js';
import { EmailService } from './service/channels/email/email.service.js';
import { EmailTemplateService } from './service/channels/email/email-template.service.js';
import { InAppService } from './service/channels/in-app/in-app.service.js';
import { PushService } from './service/channels/push/push.service.js';
import { NotificationListener } from './service/notification.listener.js';
import { NotificationService } from './service/notification.service.js';
import { OtpService } from './service/otp.service.js';

@Module({
  imports: [forwardRef(() => AuthModule), ThrottlerModule.forRoot([{ ttl: 60_000, limit: 5 }])],
  controllers: [NotificationController, OtpController],
  providers: [
    NotificationPrismaService,
    NotificationListener,
    NotificationService,
    OtpService,
    DeviceService,
    ChannelDispatcherService,
    EmailService,
    EmailTemplateService,
    PushService,
    InAppService,
  ],
  exports: [OtpService],
})
export class NotificationModule {}
