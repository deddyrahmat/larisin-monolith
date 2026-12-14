export const DEFAULT_ORDER_RESERVATION_TTL_MINUTES = 15;
export const DEFAULT_ORDER_EXPIRY_GRACE_SECONDS = 60;
export const DEFAULT_MAX_ACTIVE_UNPAID_PER_USER = 3;
export const DEFAULT_PAYMENT_EXPIRATION_INSTANT_MINUTES = 15;
export const DEFAULT_PAYMENT_EXPIRATION_VA_MINUTES = 1440;

const INSTANT_PAYMENT_METHODS = new Set([
  'qris',
  'gopay',
  'ovo',
  'shopeepay',
  'dana',
  'linkaja',
  'credit_card',
  'cimb_clicks',
  'bca_klikpay',
  'akulaku',
  'kredivo',
]);

function parseBoundedInt(
  rawValue: string | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  if (!rawValue || !rawValue.trim()) return fallback;
  const parsed = Number.parseInt(rawValue.trim(), 10);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) {
    return fallback;
  }
  return parsed;
}

export function resolveOrderReservationTtlMinutes(
  env: Record<string, string | undefined> = process.env,
): number {
  return parseBoundedInt(
    env.ORDER_RESERVATION_TTL_MINUTES,
    DEFAULT_ORDER_RESERVATION_TTL_MINUTES,
    1,
    1440,
  );
}

export function resolveOrderExpiryGraceSeconds(
  env: Record<string, string | undefined> = process.env,
): number {
  return parseBoundedInt(
    env.ORDER_EXPIRY_GRACE_SECONDS,
    DEFAULT_ORDER_EXPIRY_GRACE_SECONDS,
    0,
    600,
  );
}

export function resolveMaxActiveUnpaidPerUser(
  env: Record<string, string | undefined> = process.env,
): number {
  return parseBoundedInt(
    env.ORDER_MAX_ACTIVE_UNPAID_PER_USER,
    DEFAULT_MAX_ACTIVE_UNPAID_PER_USER,
    1,
    50,
  );
}

export function resolveInitialReservationExpiresAt(
  now: Date = new Date(),
  ttlMinutes: number = resolveOrderReservationTtlMinutes(),
): Date {
  const safeTtl = Math.max(1, Math.floor(ttlMinutes));
  return new Date(now.getTime() + safeTtl * 60_000);
}

/**
 * 2-Phase Adaptive Hold:
 * - Instant methods (QRIS, GoPay, OVO, Card, etc.) align with short instant window (default 15m).
 * - Virtual Account / Bank Transfer / generic Snap popup align with VA window (default 1440m / 24h)
 *   so stock stays reserved throughout the active Midtrans payment window.
 */
export function resolvePaymentExpirationMinutes(
  paymentMethod?: string | null,
  env: Record<string, string | undefined> = process.env,
): number {
  const normalized = (paymentMethod || '').trim().toLowerCase();
  const legacyDefault = parseBoundedInt(
    env.PAYMENT_EXPIRATION_MINUTES,
    DEFAULT_PAYMENT_EXPIRATION_VA_MINUTES,
    1,
    10080,
  );
  const vaMinutes = parseBoundedInt(
    env.PAYMENT_EXPIRATION_VA_MINUTES,
    legacyDefault,
    1,
    10080,
  );
  const instantMinutes = parseBoundedInt(
    env.PAYMENT_EXPIRATION_INSTANT_MINUTES,
    DEFAULT_PAYMENT_EXPIRATION_INSTANT_MINUTES,
    1,
    1440,
  );

  if (normalized && INSTANT_PAYMENT_METHODS.has(normalized)) {
    return instantMinutes;
  }

  return vaMinutes;
}

export function isOrderReservationExpired(
  paymentExpiresAt: Date | string | null | undefined,
  now: Date = new Date(),
  graceSeconds = 0,
): boolean {
  if (!paymentExpiresAt) return false;
  const expiresDate =
    paymentExpiresAt instanceof Date ? paymentExpiresAt : new Date(paymentExpiresAt);
  if (Number.isNaN(expiresDate.getTime())) return false;
  const safeGraceMs = Math.max(0, Math.floor(graceSeconds)) * 1000;
  return now.getTime() >= expiresDate.getTime() + safeGraceMs;
}

export function computeSweeperCutoffDate(
  now: Date = new Date(),
  graceSeconds: number = resolveOrderExpiryGraceSeconds(),
): Date {
  const safeGraceMs = Math.max(0, Math.floor(graceSeconds)) * 1000;
  return new Date(now.getTime() - safeGraceMs);
}

export function computeLegacyFallbackCutoffDate(
  now: Date = new Date(),
  fallbackHours = 24,
): Date {
  const safeHours = Math.max(1, Math.floor(fallbackHours));
  return new Date(now.getTime() - safeHours * 3_600_000);
}
