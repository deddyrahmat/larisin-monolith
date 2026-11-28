export const CLIENT_APPS = {
  'b2c-storefront': { aud: 'larisin:storefront', cookiePrefix: 'lrs_b2c' },
  'b2b-portal':     { aud: 'larisin:portal',     cookiePrefix: 'lrs_b2b' },
} as const;

export type ClientAppId = keyof typeof CLIENT_APPS;

export function resolveClientApp(req: { headers: Record<string, unknown> }): ClientAppId {
  const raw = String(req.headers['x-client-app'] ?? '');
  return (raw in CLIENT_APPS ? raw : 'b2c-storefront') as ClientAppId;
}
