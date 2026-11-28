import { HttpException, HttpStatus } from '@nestjs/common';
import { ErrorCode } from './error-codes.js';

export interface AppExceptionPayload {
  code: string;
  message: string;
  details?: unknown;
}

export class AppException extends HttpException {
  constructor({
    code = ErrorCode.INTERNAL_SERVER_ERROR,
    message,
    status = HttpStatus.INTERNAL_SERVER_ERROR,
    details,
  }: {
    code?: string;
    message: string;
    status?: HttpStatus;
    details?: unknown;
  }) {
    super({ code, message, details }, status);
  }
}

export class BadRequestAppException extends AppException {
  constructor(message: string, code = ErrorCode.BAD_REQUEST, details?: unknown) {
    super({ code, message, status: HttpStatus.BAD_REQUEST, details });
  }
}

export class ValidationAppException extends AppException {
  constructor(message: string, details?: unknown) {
    super({ code: ErrorCode.VALIDATION_ERROR, message, status: HttpStatus.BAD_REQUEST, details });
  }
}

export class UnauthorizedAppException extends AppException {
  constructor(message: string, code = ErrorCode.UNAUTHORIZED, details?: unknown) {
    super({ code, message, status: HttpStatus.UNAUTHORIZED, details });
  }
}

export class ForbiddenAppException extends AppException {
  constructor(message: string, code = ErrorCode.FORBIDDEN, details?: unknown) {
    super({ code, message, status: HttpStatus.FORBIDDEN, details });
  }
}

export class NotFoundAppException extends AppException {
  constructor(message: string, code = ErrorCode.NOT_FOUND, details?: unknown) {
    super({ code, message, status: HttpStatus.NOT_FOUND, details });
  }
}

export class ConflictAppException extends AppException {
  constructor(message: string, code = ErrorCode.CONFLICT, details?: unknown) {
    super({ code, message, status: HttpStatus.CONFLICT, details });
  }
}

export class InternalServerAppException extends AppException {
  constructor(message = 'Internal server error', code = ErrorCode.INTERNAL_SERVER_ERROR, details?: unknown) {
    super({ code, message, status: HttpStatus.INTERNAL_SERVER_ERROR, details });
  }
}

export class UnprocessableAppException extends AppException {
  constructor(message: string, code = ErrorCode.UNPROCESSABLE_ENTITY, details?: unknown) {
    super({ code, message, status: HttpStatus.UNPROCESSABLE_ENTITY, details });
  }
}

export class ServiceUnavailableAppException extends AppException {
  constructor(message: string, code = ErrorCode.INTERNAL_SERVER_ERROR, details?: unknown) {
    super({ code, message, status: HttpStatus.SERVICE_UNAVAILABLE, details });
  }
}

export class TooManyRequestsAppException extends AppException {
  constructor(
    message = 'Terlalu banyak permintaan. Silakan coba beberapa saat lagi.',
    code = ErrorCode.RATE_LIMIT_EXCEEDED,
    details?: unknown,
  ) {
    super({ code, message, status: HttpStatus.TOO_MANY_REQUESTS, details });
  }
}
