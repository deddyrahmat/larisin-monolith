import { PaymentStatus } from '@prisma/client-payment';
import { Decimal } from 'decimal.js';
import { computeRoundingAdjustment } from '../../../core/domain/idr-money.policy.js';

export interface PaymentMetadataSnapshot {
  paymentMethod: string;
  bankCode: string | null;
  vaNumber: string | null;
  cardType: string | null;
  maskedCard: string | null;
}

export interface RefundDestinationMeta {
  destinationLabel: string;
  estimatedSla: string;
}

export function serializePayment<T extends Record<string, any>>(payment: T) {
  return {
    ...payment,
    amount: Number(payment.amount),
    gatewayGrossAmount:
      payment.gatewayGrossAmount === null || payment.gatewayGrossAmount === undefined
        ? null
        : Number(payment.gatewayGrossAmount),
    roundingAdjustment: Number(payment.roundingAdjustment ?? 0),
  };
}

export function serializeRefund<T extends Record<string, any>>(refund: T) {
  return {
    ...refund,
    amount: Number(refund.amount),
  };
}

export function parseMidtransGrossAmount(raw: unknown): Decimal | null {
  if (raw === undefined || raw === null || String(raw).trim() === '') return null;
  try {
    const amount = new Decimal(String(raw).trim());
    return amount.isFinite() && amount.gt(0) ? amount : null;
  } catch {
    return null;
  }
}

export function calculateGatewayRoundingAdjustment(
  gatewayGrossAmount: unknown,
  expectedAmount: Decimal | number | string,
): number | null {
  const gatewayAmount = parseMidtransGrossAmount(gatewayGrossAmount);
  if (!gatewayAmount) return null;
  try {
    return computeRoundingAdjustment(gatewayAmount, expectedAmount);
  } catch {
    return null;
  }
}

/**
 * Resolves internal PaymentStatus from Midtrans transaction_status & FDS fraud_status.
 *
 * 2026 Fintech Security Matrix:
 * - settlement                             -> PAID
 * - capture + fraud_status='accept'/empty  -> PAID
 * - capture + fraud_status='challenge'     -> PENDING (hold until FDS approval!)
 * - capture + fraud_status='deny'          -> FAILED
 * - deny | cancel                          -> FAILED
 * - expire                                 -> EXPIRED
 * - refund | partial_refund                -> REFUNDED
 * - pending | other                        -> PENDING
 */
export function resolveMidtransPaymentStatus(
  transactionStatus?: string | null,
  fraudStatus?: string | null,
): PaymentStatus {
  const tx = String(transactionStatus || '').trim().toLowerCase();
  const fraud = String(fraudStatus || '').trim().toLowerCase();

  if (tx === 'settlement') {
    return 'PAID';
  }

  if (tx === 'capture') {
    if (fraud === 'challenge') {
      return 'PENDING';
    }
    if (fraud === 'deny') {
      return 'FAILED';
    }
    return 'PAID';
  }

  if (tx === 'deny' || tx === 'cancel') {
    return 'FAILED';
  }

  if (tx === 'expire') {
    return 'EXPIRED';
  }

  if (tx === 'refund' || tx === 'partial_refund') {
    return 'REFUNDED';
  }

  return 'PENDING';
}

/**
 * Returns true strictly when Midtrans confirms settled/accepted payment
 * (blocks FDS 'challenge' and 'deny').
 */
export function isMidtransSettlementConfirmed(
  transactionStatus?: string | null,
  fraudStatus?: string | null,
): boolean {
  return resolveMidtransPaymentStatus(transactionStatus, fraudStatus) === 'PAID';
}

/**
 * Validates gateway gross_amount against expected internal amount using Decimal precision.
 * Requires exact amount parity and rejects NaN or non-positive values.
 */
export function isGatewayAmountMatched(
  gatewayGrossAmount: unknown,
  expectedAmount: Decimal | number | string,
): boolean {
  if (
    gatewayGrossAmount === undefined ||
    gatewayGrossAmount === null ||
    String(gatewayGrossAmount).trim() === ''
  ) {
    return false;
  }

  try {
    const gwDecimal = new Decimal(String(gatewayGrossAmount).trim());
    const expectedDecimal = new Decimal(String(expectedAmount));
    if (!gwDecimal.isFinite() || !expectedDecimal.isFinite()) {
      return false;
    }
    if (gwDecimal.lte(0) || expectedDecimal.lte(0)) {
      return false;
    }
    return gwDecimal.eq(expectedDecimal);
  } catch {
    return false;
  }
}

/**
 * Extracts normalized payment method, bank code, VA number, and card metadata
 * from Midtrans webhook / Core API status payload.
 */
export function extractMidtransPaymentMetadata(
  rawData: Record<string, any> | null | undefined,
  fallback: Partial<PaymentMetadataSnapshot> = {},
): PaymentMetadataSnapshot {
  let paymentMethod = fallback.paymentMethod || 'bank_transfer';
  let bankCode = fallback.bankCode ?? null;
  let vaNumber = fallback.vaNumber ?? null;
  let cardType = fallback.cardType ?? null;
  let maskedCard = fallback.maskedCard ?? null;

  if (!rawData || typeof rawData !== 'object') {
    return { paymentMethod, bankCode, vaNumber, cardType, maskedCard };
  }

  if (rawData.payment_type) {
    paymentMethod = String(rawData.payment_type).trim().toLowerCase();
  }

  if (Array.isArray(rawData.va_numbers) && rawData.va_numbers.length > 0) {
    bankCode = rawData.va_numbers[0]?.bank
      ? String(rawData.va_numbers[0].bank).trim().toLowerCase()
      : bankCode;
    vaNumber = rawData.va_numbers[0]?.va_number
      ? String(rawData.va_numbers[0].va_number).trim()
      : vaNumber;
  } else if (rawData.biller_code) {
    bankCode = 'mandiri';
    vaNumber = rawData.bill_key ? String(rawData.bill_key).trim() : vaNumber;
  } else if (rawData.permata_va_number) {
    bankCode = 'permata';
    vaNumber = String(rawData.permata_va_number).trim();
  }

  if (rawData.card_type) {
    cardType = String(rawData.card_type).trim();
  }
  if (rawData.masked_card) {
    maskedCard = String(rawData.masked_card).trim();
  }

  return { paymentMethod, bankCode, vaNumber, cardType, maskedCard };
}

/**
 * Resolves human-readable refund channel destination & SLA for buyer transparency.
 */
export function resolveRefundDestinationMeta(
  paymentMethod?: string | null,
  bankCode?: string | null,
): RefundDestinationMeta {
  const method = (paymentMethod || 'bank_transfer').toLowerCase();
  const bank = bankCode ? bankCode.toLowerCase() : null;

  if (method.includes('gopay')) {
    return {
      destinationLabel: 'Saldo GoPay',
      estimatedSla: 'Beberapa menit (maksimal 24 jam)',
    };
  }
  if (method.includes('qris')) {
    return {
      destinationLabel: 'Saldo E-Wallet / QRIS Asal',
      estimatedSla: 'Beberapa menit (maksimal 24 jam)',
    };
  }
  if (method.includes('shopee')) {
    return {
      destinationLabel: 'Saldo ShopeePay',
      estimatedSla: 'Beberapa menit (maksimal 24 jam)',
    };
  }
  if (method.includes('card') || method.includes('credit')) {
    return {
      destinationLabel: 'Limit Kartu Kredit / Debit Online',
      estimatedSla: '7–14 hari kerja (sesuai bank penerbit kartu)',
    };
  }
  if (
    method.includes('va') ||
    method.includes('bank') ||
    method.includes('echannel') ||
    bank
  ) {
    const bankName = bank ? bank.toUpperCase() : 'Virtual Account';
    return {
      destinationLabel: `Saldo Akun Larisin (Asal: ${bankName})`,
      estimatedSla: 'Seketika (Rp 0 biaya, bisa ditarik ke rekening bank)',
    };
  }

  return {
    destinationLabel: 'Metode Pembayaran Awal',
    estimatedSla: 'Instan s.d. 1x24 jam kerja',
  };
}

/**
 * Shared Prisma createdAt range builder for Admin Payment & Refund list queries.
 */
export function buildDateRangeFilter(
  startDate?: string,
  endDate?: string,
): { gte?: Date; lte?: Date } | undefined {
  if (!startDate && !endDate) {
    return undefined;
  }

  const filter: { gte?: Date; lte?: Date } = {};
  if (startDate) {
    const start = new Date(startDate);
    if (!Number.isNaN(start.getTime())) {
      filter.gte = start;
    }
  }
  if (endDate) {
    const end = new Date(endDate);
    if (!Number.isNaN(end.getTime())) {
      end.setHours(23, 59, 59, 999);
      filter.lte = end;
    }
  }

  return Object.keys(filter).length > 0 ? filter : undefined;
}

/**
 * Maps Prisma groupBy status count rows to a flat dictionary.
 */
export function mapStatusCounts(
  rows: Array<{ status: string; _count: { status: number } }>,
): Record<string, number> {
  return rows.reduce(
    (acc, curr) => {
      acc[curr.status] = curr._count.status;
      return acc;
    },
    {} as Record<string, number>,
  );
}
