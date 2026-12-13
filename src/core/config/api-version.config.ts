export const API_GLOBAL_PREFIX = 'api' as const;

export const API_VERSIONS = {
  V1: '1',
  V2: '2',
} as const;

export type ApiVersionNumber = (typeof API_VERSIONS)[keyof typeof API_VERSIONS];

export const API_DEFAULT_VERSION: ApiVersionNumber = API_VERSIONS.V1;

/**
 * Scope refresh token cookie ke `/api` agar tetap terisolasi dari halaman web
 * sekaligus mendukung `/api/v1/auth` maupun `/api/v2/auth` saat migrasi versi.
 */
export const API_AUTH_COOKIE_PATH = `/${API_GLOBAL_PREFIX}` as const;

export function buildVersionedApiPath(
  path: string,
  version: ApiVersionNumber = API_DEFAULT_VERSION,
): string {
  const normalized = path.startsWith('/') ? path : `/${path}`;
  return `/${API_GLOBAL_PREFIX}/v${version}${normalized}`;
}
