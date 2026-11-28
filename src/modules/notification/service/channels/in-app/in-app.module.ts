import { Module } from '@nestjs/common';
import { InAppService } from './in-app.service.js';

@Module({
  providers: [InAppService],
  exports: [InAppService],
})
export class InAppModule {}
