import type { FastifyReply, FastifyRequest } from 'fastify';
import { resolveTrustedClientIp } from '../../../core/http/client-ip.util.js';
import type { ClientRequestMeta } from '../service/password-auth.service.js';
import type { AuthCookieService } from './auth-cookie.service.js';
import type { ClientAppId } from './client-app.js';

interface BodyRecord {
  [key: string]: unknown;
}

interface WebAuthPayload {
  accessToken?: unknown;
  refreshToken?: unknown;
  trustedDevice?: {
    deviceId: string;
    deviceName: string;
    rawToken: string;
  };
}

interface CookieAuthPayload {
  accessToken: string;
  refreshToken: string;
  trustedDevice?: {
    deviceId: string;
    rawToken: string;
  };
}

export function extractClientRequestMeta(
  request: FastifyRequest,
  cookieService: AuthCookieService,
  body?: unknown,
): ClientRequestMeta {
  const resolvedIp = resolveTrustedClientIp(request);
  const ipAddress = resolvedIp === 'unknown' ? undefined : resolvedIp;
  const userAgent = request.headers['user-agent'];
  const cookieDevice = cookieService.readTrustedDevice(request);
  const bodyRecord =
    typeof body === 'object' && body !== null
      ? (body as BodyRecord)
      : undefined;
  const headerDeviceId = request.headers['x-device-id'];
  const headerDeviceToken = request.headers['x-device-token'];
  const deviceId =
    (typeof headerDeviceId === 'string' ? headerDeviceId : undefined) ||
    (typeof bodyRecord?.deviceId === 'string' ? bodyRecord.deviceId : undefined) ||
    cookieDevice?.deviceId;
  const trustedDeviceToken =
    (typeof headerDeviceToken === 'string' ? headerDeviceToken : undefined) ||
    (typeof bodyRecord?.trustedDeviceToken === 'string'
      ? bodyRecord.trustedDeviceToken
      : undefined) ||
    cookieDevice?.rawToken;

  return {
    clientType: isMobileClient(request, body) ? 'mobile' : 'web',
    ipAddress,
    userAgent,
    deviceId,
    trustedDeviceToken,
  };
}

export function isMobileClient(request: FastifyRequest, body?: unknown): boolean {
  const bodyRecord =
    typeof body === 'object' && body !== null
      ? (body as BodyRecord)
      : undefined;

  return (
    request.headers['x-client-type'] === 'mobile' ||
    bodyRecord?.clientType === 'mobile' ||
    Boolean(bodyRecord?.refreshToken)
  );
}

export function sanitizeWebAuthPayload<T extends WebAuthPayload>(result: T) {
  const { accessToken: _accessToken, refreshToken: _refreshToken, trustedDevice, ...payload } =
    result;
  return {
    ...payload,
    trustedDevice: trustedDevice
      ? {
          deviceId: trustedDevice.deviceId,
          deviceName: trustedDevice.deviceName,
        }
      : undefined,
  };
}

export function writeWebAuthCookies(
  reply: FastifyReply,
  cookieService: AuthCookieService,
  app: ClientAppId,
  result: CookieAuthPayload,
): void {
  cookieService.write(reply, app, {
    accessToken: result.accessToken,
    refreshToken: result.refreshToken,
  });
  if (result.trustedDevice) {
    cookieService.writeTrustedDevice(
      reply,
      result.trustedDevice.deviceId,
      result.trustedDevice.rawToken,
    );
  }
}

export function clearAllAuthCookies(
  reply: FastifyReply,
  cookieService: AuthCookieService,
): void {
  cookieService.clear(reply, 'b2c-storefront');
  cookieService.clear(reply, 'b2b-portal');
  cookieService.clearTrustedDevice(reply);
}
