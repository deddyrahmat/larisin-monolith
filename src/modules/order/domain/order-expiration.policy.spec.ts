import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeSweeperCutoffDate,
  isOrderReservationExpired,
  resolveInitialReservationExpiresAt,
  resolveMaxActiveUnpaidPerUser,
  resolvePaymentExpirationMinutes,
} from './order-expiration.policy.js';

void describe('OrderExpirationPolicy', () => {
  void it('calculates 15-minute default initial reservation hold', () => {
    const now = new Date('2026-12-14T10:00:00.000Z');
    const expiresAt = resolveInitialReservationExpiresAt(now, 15);
    assert.equal(expiresAt.toISOString(), '2026-12-14T10:15:00.000Z');
  });

  void it('applies 2-phase adaptive expiration for instant vs VA payment methods', () => {
    const env = {
      PAYMENT_EXPIRATION_INSTANT_MINUTES: '15',
      PAYMENT_EXPIRATION_VA_MINUTES: '1440',
    };
    assert.equal(resolvePaymentExpirationMinutes('qris', env), 15);
    assert.equal(resolvePaymentExpirationMinutes('gopay', env), 15);
    assert.equal(resolvePaymentExpirationMinutes('bca_va', env), 1440);
    assert.equal(resolvePaymentExpirationMinutes(undefined, env), 1440);
  });

  void it('checks expiry with grace seconds and computes sweeper cutoff', () => {
    const expiresAt = new Date('2026-12-14T10:15:00.000Z');
    assert.equal(
      isOrderReservationExpired(expiresAt, new Date('2026-12-14T10:15:30.000Z'), 60),
      false,
    );
    assert.equal(
      isOrderReservationExpired(expiresAt, new Date('2026-12-14T10:16:00.000Z'), 60),
      true,
    );

    const cutoff = computeSweeperCutoffDate(new Date('2026-12-14T10:16:00.000Z'), 60);
    assert.equal(cutoff.toISOString(), '2026-12-14T10:15:00.000Z');
    assert.equal(resolveMaxActiveUnpaidPerUser({}), 3);
  });
});
