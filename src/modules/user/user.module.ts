import { Module } from '@nestjs/common';
import { UserController } from './controller/user.controller.js';
import { UserMediaController } from './controller/user-media.controller.js';
import { UserService } from './service/user.service.js';
import { UserPrismaService } from './repository/user-prisma.service.js';
import { FileGatewayModule } from '../../core/infrastructure/file-gateway/file-gateway.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { USER_CONTRACT } from './contract/user.contract.js';
import { UserContractImpl } from './contract/user-contract.impl.js';
import { RolesService } from './service/roles.service.js';
import { RolesController } from './controller/roles.controller.js';
import { AdminUsersController } from './controller/admin-users.controller.js';
import { ProfileController } from './controller/profile.controller.js';
import { ProfileService } from './service/profile.service.js';

@Module({
  imports: [FileGatewayModule.register('USER_FILE_GATEWAY_TOKEN'), AuthModule],
  controllers: [
    UserController,
    UserMediaController,
    RolesController,
    AdminUsersController,
    ProfileController,
  ],
  providers: [
    UserPrismaService,
    UserService,
    RolesService,
    ProfileService,
    {
      provide: USER_CONTRACT,
      useClass: UserContractImpl,
    },
  ],
  exports: [USER_CONTRACT],
})
export class UserModule {}
