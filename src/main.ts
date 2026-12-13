const originalEmitWarning = process.emitWarning;
process.emitWarning = function(warning: any, type?: any, ...args: any[]) {
  if (typeof warning === 'string' && warning.includes('already executing a query')) return;
  return (originalEmitWarning as any).call(process, warning, type, ...args);
};
import { NestFactory } from '@nestjs/core';
import { ValidationPipe, VersioningType } from '@nestjs/common';
import {
  FastifyAdapter,
  NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { AppModule } from './app.module.js';
import {
  API_DEFAULT_VERSION,
  API_GLOBAL_PREFIX,
} from './core/config/api-version.config.js';
import { ResponseInterceptor } from './core/interceptors/ResponseInterceptor.js';
import { GlobalExceptionFilter } from './core/exceptions/GlobalExceptionFilter.js';
import { SocketIoAdapter } from './core/adapters/socket-io.adapter.js';
import fastifyMultipart from '@fastify/multipart';
import fastifyCookie from '@fastify/cookie';
import {
  assertProductionAuthSecrets,
  resolveCookieSecret,
} from './modules/auth/session/auth-secrets.config.js';

async function bootstrap() {
  assertProductionAuthSecrets(process.env);
  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule,
    new FastifyAdapter({ trustProxy: true }),
    { rawBody: true },
  );

  await app.register(fastifyMultipart, {
    limits: {
      fileSize: 50 * 1024 * 1024, // 50MB max file size allowed by Gateway
    },
  });

  await app.register(fastifyCookie, {
    secret: resolveCookieSecret(process.env.COOKIE_SECRET),
  });

  app.setGlobalPrefix(API_GLOBAL_PREFIX);
  app.enableVersioning({
    type: VersioningType.URI,
    prefix: 'v',
    defaultVersion: API_DEFAULT_VERSION,
  });

  const defaultCorsOrigins = [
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
  const envCorsOrigins = rawEnvOrigins
    ? rawEnvOrigins
        .split(',')
        .map((o) => o.trim())
        .filter(Boolean)
    : [];
  const allowedCorsOrigins = Array.from(
    new Set([...defaultCorsOrigins, ...envCorsOrigins]),
  );

  app.enableCors({
    origin: allowedCorsOrigins,
    methods: ['GET', 'HEAD', 'PUT', 'PATCH', 'POST', 'DELETE', 'OPTIONS'],
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'X-Request-ID',
      'Idempotency-Key',
      'X-Idempotency-Key',
      'X-Shop-Id',
      'X-Tenant-Id',
      'X-Client-App',
      'X-Client-Type',
      'X-Device-Id',
    ],
    exposedHeaders: [
      'Retry-After',
      'X-RateLimit-Limit',
      'X-RateLimit-Remaining',
      'X-RateLimit-Reset',
      'X-Trace-Id',
      'X-Request-ID',
    ],
    credentials: true,
  });

  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  app.useGlobalInterceptors(new ResponseInterceptor());
  app.useGlobalFilters(new GlobalExceptionFilter());

  app.useWebSocketAdapter(new SocketIoAdapter(app));

  // Enable graceful shutdown hooks so all Prisma services & DB pools disconnect cleanly
  app.enableShutdownHooks();

  const port = process.env.PORT || 8000;
  await app.listen(port, '0.0.0.0');
  console.log(`Server is running on http://localhost:${port}`);
}

bootstrap().catch((err) => {
  console.error('Fatal error during application bootstrap:', err);
  process.exit(1);
});
