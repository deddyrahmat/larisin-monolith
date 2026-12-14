import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ConfigModule } from '@nestjs/config';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { ScheduleModule } from '@nestjs/schedule';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { ApiRateLimitGuard } from './core/security/api-rate-limit.guard.js';
import { RedisModule } from './core/infrastructure/redis/redis.module.js';
import { UserModule } from './modules/user/user.module.js';
import { VendorModule } from './modules/vendor/vendor.module.js';
import { ProductCatalogModule } from './modules/product-catalog/product-catalog.module.js';
import { PaymentModule } from './modules/payment/payment.module.js';
import { OrderModule } from './modules/order/order.module.js';
import { NotificationModule } from './modules/notification/notification.module.js';
import { BlogModule } from './modules/blog/blog.module.js';
import { ReviewModule } from './modules/review/review.module.js';
import { ChatModule } from './modules/chat/chat.module.js';
import { AuthModule } from './modules/auth/auth.module.js';
import { AddressModule } from './modules/address/address.module.js';
import { RegionsModule } from './modules/regions/regions.module.js';
import { WishlistModule } from './modules/wishlist/wishlist.module.js';
import { MediaModule } from './modules/media/media.module.js';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    EventEmitterModule.forRoot({ wildcard: true }),
    ScheduleModule.forRoot(),
    RedisModule,
    AuthModule,
    AddressModule,
    RegionsModule,
    UserModule,
    VendorModule,
    ProductCatalogModule,
    PaymentModule,
    OrderModule,
    NotificationModule,
    BlogModule,
    ReviewModule,
    ChatModule,
    WishlistModule,
    MediaModule,
  ],
  controllers: [AppController],
  providers: [
    AppService,
    {
      provide: APP_GUARD,
      useClass: ApiRateLimitGuard,
    },
  ],
})
export class AppModule {}
