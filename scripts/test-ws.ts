import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import { Module } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { SocketIoAdapter } from '../src/core/adapters/socket-io.adapter.js';
import { PaymentGateway } from '../src/modules/payment/controller/payment.gateway.js';
import { WebSocketGateway, WebSocketServer, SubscribeMessage } from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import WebSocket from 'ws';

@WebSocketGateway({
  cors: { origin: true, credentials: true },
  path: '/socket.io/',
  transports: ['polling', 'websocket'],
})
class MockChatGateway {
  @WebSocketServer() server!: Server;

  @SubscribeMessage('ping')
  handlePing(socket: Socket) {
    return { event: 'pong', data: 'hello from chat' };
  }
}

@Module({
  providers: [
    MockChatGateway,
    PaymentGateway,
    {
      provide: JwtService,
      useValue: {
        verifyAsync: async () => ({ sub: 'user-123', primaryRole: 'BUYER' }),
      },
    },
    {
      provide: ConfigService,
      useValue: {
        get: (key: string, defaultValue?: any) => {
          if (key === 'JWT_SECRET') return 'test-secret';
          return defaultValue;
        },
      },
    },
  ],
})
class TestModule {}

async function test() {
  console.log('1. Starting Test NestFastifyApplication...');
  const app = await NestFactory.create<NestFastifyApplication>(
    TestModule,
    new FastifyAdapter(),
    { logger: ['log', 'error', 'warn', 'debug'] },
  );

  app.useWebSocketAdapter(new SocketIoAdapter(app));
  await app.listen(9888, '0.0.0.0');
  console.log('2. Server listening on http://localhost:9888');

  console.log('3. Connecting WebSocket client to /socket.io/?orderId=ord-123&token=mock-token ...');
  const ws = new WebSocket('ws://localhost:9888/socket.io/?EIO=4&transport=websocket&orderId=ord-123&token=mock-token');

  let openedSuccessfully = false;

  ws.on('open', () => {
    openedSuccessfully = true;
    console.log('4. WS Handshake Opened Successfully! (No upgrade collision!)');
  });

  ws.on('message', (data) => {
    const text = data.toString();
    console.log('   Received from server:', text);
    if (text.startsWith('0')) {
      // Send Socket.io CONNECT
      ws.send('40');
    } else if (text.startsWith('40')) {
      // Send subscribeToOrder event with ACK id 1
      console.log('5. Sending subscribeToOrder event...');
      ws.send('421["subscribeToOrder",{"orderId":"ord-123"}]');
    } else if (text.startsWith('431')) {
      console.log('6. Received ACK for subscribeToOrder:', text);
      console.log('7. SUCCESS! Verification complete.');
      ws.close();
      app.close().then(() => process.exit(0));
    }
  });

  ws.on('error', (err) => {
    console.error('WS Error:', err);
    process.exit(1);
  });

  setTimeout(() => {
    if (!openedSuccessfully) {
      console.error('FAILED: Timed out waiting for connection!');
      process.exit(1);
    }
  }, 4000);
}

test().catch(err => {
  console.error('Test crashed:', err);
  process.exit(1);
});
