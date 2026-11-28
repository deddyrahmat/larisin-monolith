import { Global, Module } from '@nestjs/common';
import { RedisService } from '../../../modules/notification/service/redis.service.js';

/**
 * Single-Responsibility Global Redis Infrastructure Module (2026 Clean Architecture)
 *
 * Isolates Redis connectivity from NotificationModule (which owns HTTP controllers)
 * so dynamic modules (FileGatewayModule) and domain modules share ONE singleton
 * RedisService without ever re-importing or duplicating NotificationController routes.
 */
@Global()
@Module({
  providers: [RedisService],
  exports: [RedisService],
})
export class RedisModule {}
