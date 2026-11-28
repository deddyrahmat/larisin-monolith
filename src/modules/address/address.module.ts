import { AuthModule } from '../auth/auth.module.js';
import { Module } from '@nestjs/common';
import { AddressService } from './address.service.js';
import { AddressController } from './address.controller.js';
import { UserPrismaService } from '../user/repository/user-prisma.service.js';

@Module({
  imports: [AuthModule],
  controllers: [AddressController],
  providers: [AddressService, UserPrismaService],
  exports: [AddressService],
})
export class AddressModule {}
