import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateGatewayRoundingAdjustment,
  isGatewayAmountMatched,
  parseMidtransGrossAmount,
} from './midtrans-metadata.util.js';

void describe('Midtrans Metadata & Gateway Variance Policy', () => {
  void it('requires exact IDR integer parity for isGatewayAmountMatched', () => {
    assert.equal(isGatewayAmountMatched('14461.00', 14461), true);
    assert.equal(isGatewayAmountMatched('14462.00', 14461), false);
    assert.equal(isGatewayAmountMatched('14461.50', 14461), false);
    assert.equal(isGatewayAmountMatched('0', 14461), false);
  });

  void it('parses Midtrans gross_amount and computes signed rounding_adjustment', () => {
    assert.equal(parseMidtransGrossAmount('29461.00')?.toNumber(), 29461);
    assert.equal(parseMidtransGrossAmount('invalid'), null);
    assert.equal(calculateGatewayRoundingAdjustment('14461.00', 14461), 0);
    assert.equal(calculateGatewayRoundingAdjustment('14462.00', 14461), 1);
    assert.equal(calculateGatewayRoundingAdjustment('14460.00', 14461), -1);
  });
});
