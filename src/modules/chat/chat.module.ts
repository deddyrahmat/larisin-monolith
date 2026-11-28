import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { ChatPrismaService } from './repository/chat-prisma.service.js';
import { ChatService } from './service/chat.service.js';
import { ChatGateway } from './gateway/chat.gateway.js';
import { ChatController } from './controller/chat.controller.js';
import { ChatMediaController } from './controller/chat-media.controller.js';
import { UserModule } from '../user/user.module.js';
import { VendorModule } from '../vendor/vendor.module.js';
import { FileGatewayModule } from '../../core/infrastructure/file-gateway/file-gateway.module.js';
import { CHAT_CONTRACT } from './contract/chat.contract.js';
import { ChatContractImpl } from './contract/chat-contract.impl.js';
import { MessageController } from './controller/message.controller.js';
import { RoomController } from './controller/room.controller.js';
import { SseController } from './controller/sse.controller.js';
import { MessageService } from './service/message.service.js';
import { RoomService } from './service/room.service.js';
import { MessageRepository } from './repository/message.repository.js';
import { RoomRepository } from './repository/room.repository.js';
import { ChatListener } from './service/chat.listener.js';
import { OrderModule } from '../order/order.module.js';
import { WsJwtGuard } from './gateway/ws-jwt.guard.js';

import { ChatMessagingService } from './service/chat-messaging.service.js';

@Module({
  imports: [
    UserModule,
    VendorModule,
    OrderModule,
    AuthModule,
    FileGatewayModule.register('CHAT_FILE_GATEWAY_TOKEN'),
  ],
  controllers: [
    ChatMediaController,
    MessageController,
    RoomController,
    SseController,
  ],
  providers: [
    ChatPrismaService,
    ChatService,
    ChatGateway,
    ChatMessagingService,
    MessageService,
    RoomService,
    MessageRepository,
    RoomRepository,
    ChatListener,
    WsJwtGuard,
    {
      provide: CHAT_CONTRACT,
      useClass: ChatContractImpl,
    },
  ],
  exports: [CHAT_CONTRACT, ChatMessagingService],
})
export class ChatModule {}
