const DEVELOPMENT_ACCESS_SECRET = 'larisin-default-jwt-secret-2026';
const DEVELOPMENT_REFRESH_SECRET = 'larisin-default-refresh-secret-2026';
const DEVELOPMENT_OTP_SECRET_SALT = 'larisin-security-otp-salt-2026';
const DEVELOPMENT_COOKIE_SECRET = 'larisin-cookie-secret-2026';
const MIN_PRODUCTION_SECRET_BYTES = 32;

export interface AuthSigningSecrets {
  accessToken: string;
  refreshToken: string;
}

export function resolveAuthSigningSecrets(options?: {
  accessTokenSecret?: string;
  refreshTokenSecret?: string;
  environment?: string;
}): AuthSigningSecrets {
  const environment = options?.environment ?? process.env.NODE_ENV;
  const configuredAccess = options?.accessTokenSecret ?? process.env.JWT_SECRET;
  const configuredRefresh = options?.refreshTokenSecret ?? process.env.JWT_REFRESH_SECRET;
  const isProduction = environment === 'production';

  if (isProduction && (!configuredAccess || !configuredRefresh)) {
    throw new Error('JWT_SECRET and JWT_REFRESH_SECRET must be configured in production.');
  }

  const accessToken = configuredAccess || DEVELOPMENT_ACCESS_SECRET;
  const refreshToken = configuredRefresh || DEVELOPMENT_REFRESH_SECRET;

  if (isProduction) {
    if (
      accessToken === DEVELOPMENT_ACCESS_SECRET ||
      refreshToken === DEVELOPMENT_REFRESH_SECRET
    ) {
      throw new Error('Production JWT secrets must not use development defaults.');
    }
    if (
      Buffer.byteLength(accessToken, 'utf8') < MIN_PRODUCTION_SECRET_BYTES ||
      Buffer.byteLength(refreshToken, 'utf8') < MIN_PRODUCTION_SECRET_BYTES
    ) {
      throw new Error('Production JWT secrets must each be at least 32 bytes.');
    }
    if (accessToken === refreshToken) {
      throw new Error('JWT_SECRET and JWT_REFRESH_SECRET must be different values.');
    }
  }

  return { accessToken, refreshToken };
}

export function resolveOtpSecretSalt(
  rawSalt?: string,
  environment = process.env.NODE_ENV,
): string {
  const isProduction = environment === 'production';
  if (isProduction && !rawSalt) {
    throw new Error('OTP_SECRET_SALT must be configured in production.');
  }
  const salt = rawSalt || DEVELOPMENT_OTP_SECRET_SALT;
  if (isProduction) {
    if (salt === DEVELOPMENT_OTP_SECRET_SALT) {
      throw new Error('OTP_SECRET_SALT must not use the development default in production.');
    }
    if (Buffer.byteLength(salt, 'utf8') < MIN_PRODUCTION_SECRET_BYTES) {
      throw new Error('Production OTP_SECRET_SALT must be at least 32 bytes.');
    }
  }
  return salt;
}

export function resolveCookieSecret(
  rawSecret?: string,
  environment = process.env.NODE_ENV,
): string {
  const isProduction = environment === 'production';
  if (isProduction && !rawSecret) {
    throw new Error('COOKIE_SECRET must be configured in production.');
  }
  const secret = rawSecret || DEVELOPMENT_COOKIE_SECRET;
  if (isProduction) {
    if (secret === DEVELOPMENT_COOKIE_SECRET) {
      throw new Error('COOKIE_SECRET must not use the development default in production.');
    }
    if (Buffer.byteLength(secret, 'utf8') < MIN_PRODUCTION_SECRET_BYTES) {
      throw new Error('Production COOKIE_SECRET must be at least 32 bytes.');
    }
  }
  return secret;
}

export function assertProductionAuthSecrets(
  env: NodeJS.ProcessEnv = process.env,
): void {
  if (env.NODE_ENV !== 'production') return;

  resolveAuthSigningSecrets({
    accessTokenSecret: env.JWT_SECRET,
    refreshTokenSecret: env.JWT_REFRESH_SECRET,
    environment: env.NODE_ENV,
  });
  resolveOtpSecretSalt(env.OTP_SECRET_SALT, env.NODE_ENV);
  resolveCookieSecret(env.COOKIE_SECRET, env.NODE_ENV);
}
