import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { WsException } from '@nestjs/websockets';
import type { SocketWithUser } from './socket-with-user.interface.js';

@Injectable()
export class WsJwtGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const socket = context.switchToWs().getClient<SocketWithUser>();
    if (!socket.userId) {
      throw new WsException({
        code: 'UNAUTHORIZED',
        message: 'Sesi WebSocket tidak terautentikasi, silakan login ulang',
      });
    }
    return true;
  }
}