import { PrismaClient as OrderPrismaClient } from '@prisma/client-order';
import { PrismaClient as PaymentPrismaClient } from '@prisma/client-payment';
import { PrismaClient as VendorPrismaClient } from '@prisma/client-vendor';
import { PrismaPg } from '@prisma/adapter-pg';
import pg from 'pg';

interface ColumnAuditTarget {
  table: string;
  columns: string[];
}

const ORDER_TARGETS: ColumnAuditTarget[] = [
  { table: 'cart_items', columns: ['price'] },
  { table: 'parent_orders', columns: ['subtotal', 'totalShippingCost', 'totalAdminFee', 'discountAmount', 'totalAmount'] },
  { table: 'sub_orders', columns: ['subtotal', 'shippingCost', 'adminFeeAmount', 'discountAmount', 'totalAmount'] },
  { table: 'sub_order_disputes', columns: ['refundAmount'] },
  { table: 'sub_order_items', columns: ['price', 'subtotal', 'allocatedDiscount'] },
  { table: 'vouchers', columns: ['discountAmount', 'maxDiscountAmount', 'minPurchase'] },
  { table: 'platform_settings', columns: ['minWithdrawal'] },
];

const PAYMENT_TARGETS: ColumnAuditTarget[] = [
  { table: 'payments', columns: ['amount', 'gatewayGrossAmount'] },
  { table: 'refunds', columns: ['amount'] },
];

const VENDOR_TARGETS: ColumnAuditTarget[] = [
  { table: 'seller_wallets', columns: ['balance', 'frozenBalance', 'totalEarnings', 'totalWithdrawn', 'monthlyWithdrawalLimit', 'monthlyWithdrawnAmount'] },
  { table: 'wallet_transactions', columns: ['amount'] },
  { table: 'withdrawals', columns: ['amount'] },
];

async function auditDatabase(
  label: string,
  connectionString: string | undefined,
  targets: ColumnAuditTarget[],
  applyFix: boolean,
): Promise<number> {
  if (!connectionString) {
    console.warn(`[${label}] Env connection string not set — skipping.`);
    return 0;
  }

  const pool = new pg.Pool({ connectionString });
  let fractionalRows = 0;

  try {
    for (const target of targets) {
      for (const col of target.columns) {
        const existsRes = await pool.query<{ exists: boolean }>(
          `SELECT EXISTS (
            SELECT 1 FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = $1 AND column_name = $2
          ) AS exists`,
          [target.table, col],
        );
        if (!existsRes.rows[0]?.exists) {
          continue;
        }

        const countRes = await pool.query<{ count: string }>(
          `SELECT COUNT(*)::text AS count FROM "${target.table}" WHERE "${col}" IS NOT NULL AND "${col}"::numeric <> TRUNC("${col}"::numeric)`,
        );
        const count = Number(countRes.rows[0]?.count ?? 0);
        if (count > 0) {
          fractionalRows += count;
          console.log(`[${label}] FOUND ${count} fractional row(s) in ${target.table}."${col}"`);
          if (applyFix) {
            await pool.query(
              `UPDATE "${target.table}" SET "${col}" = ROUND("${col}"::numeric, 0) WHERE "${col}" IS NOT NULL AND "${col}"::numeric <> TRUNC("${col}"::numeric)`,
            );
            console.log(`[${label}] APPLIED ROUND(..., 0) to ${target.table}."${col}"`);
          }
        }
      }
    }
  } finally {
    await pool.end();
  }

  console.log(`[${label}] Audit complete. Fractional rows detected: ${fractionalRows}`);
  return fractionalRows;
}

async function main() {
  const applyFix = process.argv.includes('--apply');
  console.log(`=== Zero-Decimal IDR Pre-Migration Audit (${applyFix ? 'APPLY' : 'DRY-RUN'}) ===`);

  // Touch generated Prisma types so script compiles with workspace typecheck
  void OrderPrismaClient;
  void PaymentPrismaClient;
  void VendorPrismaClient;
  void PrismaPg;

  const totalFractional =
    (await auditDatabase('ORDER_DB', process.env.ORDER_DATABASE_URL, ORDER_TARGETS, applyFix)) +
    (await auditDatabase('PAYMENT_DB', process.env.PAYMENT_DATABASE_URL, PAYMENT_TARGETS, applyFix)) +
    (await auditDatabase('VENDOR_DB', process.env.VENDOR_DATABASE_URL, VENDOR_TARGETS, applyFix));

  if (!applyFix && totalFractional > 0) {
    console.error(`ABORT: ${totalFractional} fractional row(s) found. Run with --apply before prisma db push.`);
    process.exitCode = 1;
    return;
  }

  console.log('READY: Zero fractional IDR rows remain.');
}

void main();
