import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ErrorCode } from '../../../core/exceptions/error-codes.js';
import {
  canTransitionReservationStatus,
  computeProductTotalsFromItems,
  mapReservationFailureToErrorCode,
  normalizeAndSortReservationItems,
  resolvePhysicalStock,
} from './stock-reservation.policy.js';

void describe('StockReservationPolicy', () => {
  void it('aggregates duplicate items and sorts deterministically by productId, variantId, subOrderId', () => {
    const normalized = normalizeAndSortReservationItems([
      { subOrderId: 'sub-2', productId: 'prod-b', variantId: 'var-2', quantity: 2 },
      { subOrderId: 'sub-1', productId: 'prod-a', variantId: 'var-b', quantity: 1 },
      { subOrderId: 'sub-1', productId: 'prod-a', variantId: 'var-a', quantity: 3 },
      { subOrderId: 'sub-2', productId: 'prod-b', variantId: 'var-2', quantity: 4 },
      { productId: 'prod-c', quantity: 0 },
    ]);

    assert.equal(normalized.length, 3);
    assert.deepEqual(normalized[0], {
      subOrderId: 'sub-1',
      productId: 'prod-a',
      variantId: 'var-a',
      quantity: 3,
    });
    assert.deepEqual(normalized[1], {
      subOrderId: 'sub-1',
      productId: 'prod-a',
      variantId: 'var-b',
      quantity: 1,
    });
    assert.deepEqual(normalized[2], {
      subOrderId: 'sub-2',
      productId: 'prod-b',
      variantId: 'var-2',
      quantity: 6,
    });
  });

  void it('computes aggregated product totals sorted by productId', () => {
    const totals = computeProductTotalsFromItems([
      { productId: 'prod-b', quantity: 5 },
      { productId: 'prod-a', quantity: 2 },
      { productId: 'prod-a', quantity: 3 },
    ]);

    assert.deepEqual(totals, [
      { productId: 'prod-a', totalQuantity: 5 },
      { productId: 'prod-b', totalQuantity: 5 },
    ]);
  });

  void it('enforces legal reservation state transitions', () => {
    assert.equal(canTransitionReservationStatus('ACTIVE', 'CONFIRMED'), true);
    assert.equal(canTransitionReservationStatus('ACTIVE', 'RELEASED'), true);
    assert.equal(canTransitionReservationStatus('ACTIVE', 'EXPIRED'), true);
    assert.equal(canTransitionReservationStatus('EXPIRED', 'CONFIRMED'), true);
    assert.equal(canTransitionReservationStatus('RELEASED', 'CONFIRMED'), false);
    assert.equal(canTransitionReservationStatus('CONFIRMED', 'RELEASED'), false);
  });

  void it('maps reservation failure reasons to standardized ErrorCodes and computes physical stock', () => {
    assert.equal(
      mapReservationFailureToErrorCode('VARIANT_INSUFFICIENT_STOCK'),
      ErrorCode.ORDER_VARIANT_INSUFFICIENT_STOCK,
    );
    assert.equal(
      mapReservationFailureToErrorCode('INSUFFICIENT_STOCK'),
      ErrorCode.ORDER_INSUFFICIENT_STOCK,
    );
    assert.equal(
      mapReservationFailureToErrorCode('PRODUCT_UNAVAILABLE'),
      ErrorCode.ORDER_PRODUCT_UNAVAILABLE,
    );
    assert.equal(resolvePhysicalStock(8, 2), 10);
    assert.equal(resolvePhysicalStock(-1, 3), 3);
  });
});
