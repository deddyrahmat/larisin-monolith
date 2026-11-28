/**
 * Standard WebSocket ACK envelope for 2026 Modular Monolith Architecture
 * Selaras dengan REST ResponseInterceptor: { success, data, error }
 */

export interface WsErrorPayload {
  code: string;
  message: string;
  details?: unknown;
}

export type WsAck<T = unknown> =
  | { success: true; data: T }
  | { success: false; error: WsErrorPayload };

export const wsOk = <T>(data: T): WsAck<T> => ({
  success: true,
  data,
});

export const wsFail = (
  code: string,
  message: string,
  details?: unknown,
): WsAck<never> => ({
  success: false,
  error: {
    code,
    message,
    ...(details !== undefined ? { details } : {}),
  },
});
