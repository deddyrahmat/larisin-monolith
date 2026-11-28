import { Module } from '@nestjs/common';
import { ScheduleModule } from '@nestjs/schedule';
import { AuthModule } from '../auth/auth.module.js';
import { ReviewController } from './controller/review.controller.js';
import { ReviewMediaController } from './controller/review-media.controller.js';
import { CommentController } from './controller/comment.controller.js';
import { AdminReviewController } from './controller/admin.review.controller.js';
import { ReviewPrismaService } from './repository/review-prisma.service.js';
import { ReviewListener } from './service/review.listener.js';
import { ReviewService } from './service/review.service.js';
import { CommentService } from './service/comment.service.js';
import { ReviewScheduler } from './service/review.scheduler.js';
import { FileGatewayModule } from '../../core/infrastructure/file-gateway/file-gateway.module.js';
import { REVIEW_CONTRACT } from './contract/review.contract.js';
import { ReviewContractImpl } from './contract/review-contract.impl.js';
import { UserModule } from '../user/user.module.js';
import { OrderModule } from '../order/order.module.js';

@Module({
  imports: [
    AuthModule,
    UserModule,
    OrderModule,
    ScheduleModule.forRoot(),
    FileGatewayModule.register('REVIEW_FILE_GATEWAY_TOKEN'),
  ],
  controllers: [
    ReviewController,
    ReviewMediaController,
    CommentController,
    AdminReviewController,
  ],
  providers: [
    ReviewPrismaService,
    ReviewService,
    CommentService,
    ReviewScheduler,
    ReviewListener,
    {
      provide: REVIEW_CONTRACT,
      useClass: ReviewContractImpl,
    },
  ],
  exports: [REVIEW_CONTRACT, ReviewService],
})
export class ReviewModule {}
