import { Module } from '@nestjs/common';
import { EmailModule } from './email/email.module.js';
import { InAppModule } from './in-app/in-app.module.js';
import { PushModule } from './push/push.module.js';

@Module({
  imports: [EmailModule, PushModule, InAppModule],
  exports: [EmailModule, PushModule, InAppModule],
})
export class ChannelModule {}
