import { Module } from '@nestjs/common';
import { HttpModule } from '@nestjs/axios';
import { RegionsService } from './regions.service.js';
import { RegionsController } from './regions.controller.js';
import { UserPrismaService } from '../user/repository/user-prisma.service.js';

@Module({
  imports: [HttpModule],
  controllers: [RegionsController],
  providers: [RegionsService, UserPrismaService],
  exports: [RegionsService],
})
export class RegionsModule {}
