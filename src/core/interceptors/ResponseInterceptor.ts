import {
  Injectable,
  NestInterceptor,
  ExecutionContext,
  CallHandler,
  StreamableFile,
} from '@nestjs/common';
import { SSE_METADATA } from '@nestjs/common/constants';
import { Observable } from 'rxjs';
import { map } from 'rxjs/operators';
import type { FastifyRequest, FastifyReply } from 'fastify';

export interface ApiErrorPayload {
  code: string;
  details?: unknown;
}

export interface ApiResponse<T> {
  success: boolean;
  statusCode: number;
  message: string;
  data: T | null;
  error: ApiErrorPayload | null;
  meta: {
    timestamp: string;
    path: string;
    requestId: string;
    durationMs?: number;
    [key: string]: unknown;
  };
}

@Injectable()
export class ResponseInterceptor<T> implements NestInterceptor<T, ApiResponse<T> | unknown> {
  intercept(
    context: ExecutionContext,
    next: CallHandler,
  ): Observable<ApiResponse<T> | unknown> {
    // Interceptor ini khusus memformat REST HTTP response.
    // Untuk konteks WebSocket ('ws') atau RPC, bypass agar ACK envelope dan gateway handler tidak terganggu.
    if (context.getType() !== 'http') {
      return next.handle();
    }

    const ctx = context.switchToHttp();
    const response = ctx.getResponse<FastifyReply>();
    const request = ctx.getRequest<FastifyRequest>();

    if (!request || !response) {
      return next.handle();
    }

    const requestId =
      (request.headers?.['x-trace-id'] as string | undefined) ||
      (request.id as string | undefined) ||
      'unknown-trace-id';

    // Set Trace ID pada response header bila headers belum terkirim
    if (typeof response.header === 'function' && !response.raw?.headersSent) {
      response.header('x-trace-id', requestId);
    }

    // Bypass Server-Sent Events (SSE) dan persistent streaming connections:
    // 1. Controller method ditandai dengan decorator @Sse()
    // 2. Client me-request event stream via header 'Accept: text/event-stream'
    // 3. Request URL mengarah ke endpoint stream (/sse)
    // 4. Response headers sudah terkirim (streaming sedang berlangsung)
    const handler = context.getHandler();
    const isSse =
      Boolean(handler && Reflect.getMetadata(SSE_METADATA, handler)) ||
      Boolean(request.headers?.accept?.includes('text/event-stream')) ||
      Boolean(request.url && request.url.includes('/sse')) ||
      Boolean(response.raw?.headersSent);

    if (isSse) {
      return next.handle();
    }

    const startTime = Date.now();

    return next.handle().pipe(
      map((data: any) => {
        // Jika stream binary / file, jangan dibungkus dalam JSON envelope
        if (data instanceof StreamableFile || Buffer.isBuffer(data)) {
          return data;
        }

        const durationMs = Date.now() - startTime;

        if (typeof response.header === 'function' && !response.raw?.headersSent) {
          response.header('x-response-time', `${durationMs}ms`);
        }

        // Observability: Log request lambat (> 1000ms) untuk profiling lokal & staging
        if (durationMs >= 1000) {
          console.warn(
            `\x1b[33m[SLOW REQUEST]\x1b[0m ${request.method} ${request.url} ` +
              `\x1b[31m${durationMs}ms\x1b[0m (TraceID: ${requestId})`,
          );
        }

        if (
          data &&
          typeof data === 'object' &&
          'success' in data &&
          'statusCode' in data &&
          'meta' in data
        ) {
          return {
            ...data,
            meta: {
              ...data.meta,
              durationMs,
            },
          } as ApiResponse<T>;
        }

        const payload = data && typeof data === 'object' && 'data' in data ? data : { data };
        const statusCode = response.statusCode || 200;

        return {
          success: true,
          statusCode,
          message: payload?.message || 'Success',
          data: payload?.data ?? null,
          ...(payload?.summary !== undefined
            ? { summary: payload.summary }
            : {}),
          error: null,
          meta: {
            ...payload?.meta,
            ...(payload?.aggregate ? { aggregate: payload.aggregate } : {}),
            timestamp: new Date().toISOString(),
            path: request?.url || '',
            requestId,
            durationMs,
          },
        } as ApiResponse<T>;
      }),
    );
  }
}
