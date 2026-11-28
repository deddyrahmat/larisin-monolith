export type ChatErrorCode =
  | 'VALIDATION_ERROR'
  | 'ACCESS_DENIED'
  | 'ROOM_NOT_FOUND'
  | 'ROOM_ALREADY_CLOSED'
  | 'INTERNAL_SERVER_ERROR';

export class ChatDomainError extends Error {
  constructor(
    readonly code: ChatErrorCode,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ChatDomainError';
  }
}
