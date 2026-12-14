import {
  ExceptionFilter,
  Catch,
  ArgumentsHost,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import { FastifyReply, FastifyRequest } from 'fastify';

function normalizeErrorMessage(message: unknown): string {
  if (Array.isArray(message)) return message.join(', ');
  if (typeof message === 'string') return message;
  return 'Something went wrong';
}

function resolveErrorCode(status: number, exception: unknown, errorResponse: unknown): string {
  if (typeof errorResponse === 'object' && errorResponse !== null) {
    const payload = errorResponse as Record<string, unknown>;
    if (typeof payload.error === 'string' && payload.error.length > 0) {
      return payload.error;
    }
    if (typeof payload.code === 'string' && payload.code.length > 0) {
      return payload.code;
    }
  }

  if (status === HttpStatus.BAD_REQUEST) return 'VALIDATION_ERROR';
  if (status === HttpStatus.UNAUTHORIZED) return 'UNAUTHORIZED';
  if (status === HttpStatus.FORBIDDEN) return 'FORBIDDEN';
  if (status === HttpStatus.NOT_FOUND) return 'NOT_FOUND';
  if (status === HttpStatus.CONFLICT) return 'CONFLICT';
  if (status === HttpStatus.UNPROCESSABLE_ENTITY) return 'UNPROCESSABLE_ENTITY';
  if (status === HttpStatus.TOO_MANY_REQUESTS) return 'RATE_LIMIT_EXCEEDED';
  if (status >= HttpStatus.INTERNAL_SERVER_ERROR) return 'INTERNAL_SERVER_ERROR';

  return exception instanceof Error ? exception.name.toUpperCase() : 'UNKNOWN_ERROR';
}

@Catch()
export class GlobalExceptionFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost) {
    if (host.getType() === 'ws') {
      const client = host.switchToWs().getClient();
      let code = 'INTERNAL_SERVER_ERROR';
      let message = 'Terjadi kesalahan pada koneksi WebSocket';
      let details: unknown = undefined;

      if (exception instanceof HttpException) {
        code = resolveErrorCode(exception.getStatus(), exception, exception.getResponse());
        const res = exception.getResponse();
        message = normalizeErrorMessage(
          typeof res === 'object' && res !== null ? (res as any).message : exception.message,
        );
        details =
          typeof res === 'object' && res !== null
            ? (res as any).details ?? (res as any).errors
            : undefined;
      } else if (
        typeof exception === 'object' &&
        exception !== null &&
        'error' in exception &&
        typeof (exception as any).error === 'object'
      ) {
        const errObj = (exception as any).error;
        code = errObj.code || code;
        message = errObj.message || message;
        details = errObj.details;
      } else if (
        typeof exception === 'object' &&
        exception !== null &&
        'code' in exception
      ) {
        code = String((exception as any).code);
        message = (exception as any).message || message;
      } else if (exception instanceof Error) {
        code = exception.name.toUpperCase();
        message = exception.message;
      }

      const ackResponse = {
        success: false,
        error: {
          code,
          message,
          ...(details !== undefined ? { details } : {}),
        },
      };

      // Di Socket.IO / NestJS WS, jika client memanggil dengan callback ACK, cari argumen fungsi
      const args = host.getArgs();
      const ackCallback = args.find((arg) => typeof arg === 'function');
      if (typeof ackCallback === 'function') {
        try {
          ackCallback(ackResponse);
        } catch {
          // ignore
        }
      }

      if (client && typeof client.emit === 'function') {
        client.emit('exception', ackResponse);
      }
      return;
    }

    const ctx = host.switchToHttp();
    const response = ctx.getResponse<FastifyReply>();
    const request = ctx.getRequest<FastifyRequest>();

    // Jika response headers sudah terkirim (misal koneksi streaming/SSE), jangan ubah headers atau kirim response baru
    if (response.raw?.headersSent) {
      try {
        response.raw.end();
      } catch {
        // socket may already be closed
      }
      return;
    }

    const status =
      exception instanceof HttpException
        ? exception.getStatus()
        : HttpStatus.INTERNAL_SERVER_ERROR;

    const errorResponse =
      exception instanceof HttpException ? exception.getResponse() : null;

    const requestId =
      (request.headers['x-trace-id'] as string | undefined) ||
      (request.id as string | undefined) ||
      'unknown-trace-id';

    response.header('x-trace-id', requestId);

    const message =
      exception instanceof HttpException
        ? normalizeErrorMessage(
            typeof errorResponse === 'object' && errorResponse !== null
              ? (errorResponse as Record<string, unknown>).message
              : exception.message,
          )
        : 'Internal server error';

    const isProd = process.env.NODE_ENV === 'production';
    const details =
      typeof errorResponse === 'object' && errorResponse !== null
        ? (errorResponse as Record<string, unknown>).details ??
          (errorResponse as Record<string, unknown>).errors ??
          null
        : exception instanceof Error
          ? isProd
            ? { name: exception.name }
            : { name: exception.name, stack: exception.stack }
          : null;

    const resolvedCode = resolveErrorCode(status, exception, errorResponse);

    // RFC 9110 Standard: Attach Retry-After header on 429 Too Many Requests and 409 IDEMPOTENCY_IN_PROGRESS
    if (
      (status === HttpStatus.TOO_MANY_REQUESTS ||
        resolvedCode === 'IDEMPOTENCY_IN_PROGRESS') &&
      !response.getHeader('retry-after')
    ) {
      const detailsRecord =
        typeof details === 'object' && details !== null
          ? (details as Record<string, unknown>)
          : undefined;
      const rawRetry =
        detailsRecord?.retryAfterSeconds ?? detailsRecord?.remainingSeconds;
      const defaultRetry = resolvedCode === 'IDEMPOTENCY_IN_PROGRESS' ? 2 : 60;
      const retrySec =
        typeof rawRetry === 'number' && Number.isFinite(rawRetry) && rawRetry > 0
          ? Math.ceil(rawRetry)
          : defaultRetry;
      response.header('Retry-After', String(retrySec));
    }

    response.status(status).send({
      success: false,
      statusCode: status,
      message,
      data: null,
      error: {
        code: resolvedCode,
        details,
      },
      meta: {
        timestamp: new Date().toISOString(),
        path: request.url,
        requestId,
      },
    });
  }
}
