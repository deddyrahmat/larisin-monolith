import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { HttpModule } from '@nestjs/axios';
import { AuthModule } from '../auth/auth.module.js';
import { FileGatewayModule } from '../../core/infrastructure/file-gateway/file-gateway.module.js';
import { MediaController } from './media.controller.js';

@Module({
  imports: [
    ConfigModule,
    HttpModule,
    AuthModule,
    FileGatewayModule.register('USER_FILE_GATEWAY_TOKEN'),
  ],
  controllers: [MediaController],
})
export class MediaModule {}
