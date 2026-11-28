/**
 * Custom Socket.IO Adapter for NestJS + Fastify Compatibility
 *
 * The standard `IoAdapter` from `@nestjs/platform-socket.io` relies on the
 * Node.js `http.Server` instance obtained via `app.getHttpAdapter().getInstance()`.
 * When using FastifyAdapter, `getInstance()` returns the Fastify instance (not
 * the underlying http.Server), causing Socket.IO to fail silently.
 *
 * This adapter explicitly resolves the underlying Node.js HTTP server from the
 * Fastify instance before handing it to Socket.IO — which is the same technique
 * used by the official microservice-larisin/chat-service.
 */

import { IoAdapter } from '@nestjs/platform-socket.io';
import { INestApplication, Logger } from '@nestjs/common';
import { Server, ServerOptions } from 'socket.io';

export class SocketIoAdapter extends IoAdapter {
  private readonly app: INestApplication;
  private readonly adapterLogger = new Logger(SocketIoAdapter.name);
  private readonly serverCache = new Map<string, Server>();

  constructor(app: INestApplication) {
    super(app);
    this.app = app;
  }

  createIOServer(port: number, options?: ServerOptions): any {
    const isDefaultPort = !port || port === 0;
    const path = options?.path || '/socket.io/';

    // When attaching to the main HTTP server (port 0 or omitted)
    if (isDefaultPort) {
      const cacheKey = `httpServer:${path}`;
      const existing = this.serverCache.get(cacheKey);
      if (existing) {
        this.adapterLogger.debug(
          `Reusing existing Socket.IO server on path '${path}' for port ${port}`,
        );
        return existing;
      }

      // Resolve the raw Node.js http.Server from the Fastify instance
      const fastifyInstance = this.app.getHttpAdapter().getInstance();
      const httpServer = fastifyInstance?.server ?? fastifyInstance;

      const defaultOrigins = [
        'http://localhost:3000',
        'http://localhost:3001',
        'http://127.0.0.1:3000',
        'http://127.0.0.1:3001',
        'http://localhost:4000',
        'http://localhost:4001',
        'http://localhost:4002',
        'http://127.0.0.1:4000',
        'http://127.0.0.1:4001',
        'http://127.0.0.1:4002',
      ];

      const rawEnvOrigins = [
        process.env.CORS_ORIGINS,
        process.env.CORS_ORIGIN,
        process.env.FRONTEND_URL,
        process.env.STOREFRONT_URL,
        process.env.SITE_URL,
        process.env.B2B_FRONTEND_URL,
        process.env.SELLER_CENTER_URL,
      ]
        .filter(Boolean)
        .join(',');
      const envOrigins = rawEnvOrigins
        ? rawEnvOrigins
            .split(',')
            .map((o) => o.trim())
            .filter(Boolean)
        : [];
      const allowedOrigins = Array.from(
        new Set([...defaultOrigins, ...envOrigins]),
      );

      const optionsWithCors: any = {
        ...options,
        path,
        cors: {
          origin: (
            origin: string | undefined,
            callback: (err: Error | null, allow?: boolean) => void,
          ) => {
            if (!origin) return callback(null, true);
            if (
              allowedOrigins.includes(origin) ||
              process.env.NODE_ENV !== 'production' ||
              (options?.cors as any)?.origin === '*' ||
              (options?.cors as any)?.origin === true
            ) {
              return callback(null, true);
            }
            return callback(
              new Error(`Origin ${origin} not allowed by CORS`),
              false,
            );
          },
          credentials: true,
          methods: ['GET', 'POST'],
          ...(typeof options?.cors === 'object' && options?.cors !== null
            ? options.cors
            : {}),
        },
        transports: options?.transports ?? ['polling', 'websocket'],
        allowEIO3: true,
      };

      // Attach Socket.IO directly to the underlying http.Server
      const io = new Server(httpServer, optionsWithCors);
      this.serverCache.set(cacheKey, io);
      this.adapterLogger.log(
        `Initialized Socket.IO server on path '${path}' (attached to Fastify HTTP server)`,
      );
      return io;
    }

    return super.createIOServer(port, options);
  }

  async close(server: any): Promise<void> {
    for (const [key, cached] of this.serverCache.entries()) {
      if (cached === server) {
        this.serverCache.delete(key);
        break;
      }
    }
    return super.close(server);
  }
}
