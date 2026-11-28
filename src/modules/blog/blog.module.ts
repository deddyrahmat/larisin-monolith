import { Module } from '@nestjs/common';
import { BlogController } from './controller/blog.controller.js';
import { BlogMediaController } from './controller/blog-media.controller.js';
import { CategoriesController } from './controller/categories.controller.js';
import { TagsController } from './controller/tags.controller.js';
import { BlogPrismaService } from './repository/blog-prisma.service.js';
import { BlogService } from './service/blog.service.js';
import { CategoriesService } from './service/categories.service.js';
import { TagsService } from './service/tags.service.js';
import { AuthModule } from '../auth/auth.module.js';
import { FileGatewayModule } from '../../core/infrastructure/file-gateway/file-gateway.module.js';

@Module({
  imports: [
    AuthModule,
    FileGatewayModule.register('BLOG_FILE_GATEWAY_TOKEN'),
  ],
  controllers: [BlogController, BlogMediaController, CategoriesController, TagsController],
  providers: [BlogPrismaService, BlogService, CategoriesService, TagsService],
})
export class BlogModule {}
