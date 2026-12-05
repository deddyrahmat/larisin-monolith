import { PrismaClient } from '@prisma/client-order';
import { Pool } from 'pg';
import { PrismaPg } from '@prisma/adapter-pg';

const connectionString =
  process.env.ORDER_DATABASE_URL ||
  'postgresql://postgres:postgres@localhost:5433/larisin_orders?schema=public';
const pool = new Pool({ connectionString });
const adapter = new PrismaPg(pool);
const prisma = new PrismaClient({ adapter });

/**
 * Idempotent backfill script for Voucher 2026 Redesign:
 * 1. Recomputes accurate `claimedCount` & `usedCount` from `user_vouchers`.
 * 2. Populates empty `name` values with `"Promo <CODE>"`.
 * 3. Backfills `usedAt` for already redeemed `user_vouchers`.
 * 4. One-time relational category migration for legacy gadget vouchers (`GADGETON50K`, `PROMO100K`).
 */
export async function backfillVouchersData() {
  console.log('🔄 [Backfill Vouchers] Starting idempotent backfill on larisin_orders...');

  // 1. Sync claimedCount & usedCount from user_vouchers
  await prisma.$executeRaw`
    UPDATE vouchers v
    SET
      "claimedCount" = COALESCE(agg.total_claimed, 0),
      "usedCount" = COALESCE(agg.total_used, 0),
      "name" = CASE
        WHEN COALESCE(TRIM(v."name"), '') = '' THEN 'Promo ' || v."code"
        ELSE v."name"
      END
    FROM (
      SELECT
        "voucherId",
        COUNT(*)::int AS total_claimed,
        COUNT(*) FILTER (WHERE "isUsed" = true)::int AS total_used
      FROM user_vouchers
      GROUP BY "voucherId"
    ) agg
    WHERE v.id = agg."voucherId"
  `;

  // 2. Ensure vouchers with zero claims also have a clean display name
  await prisma.$executeRaw`
    UPDATE vouchers
    SET "name" = 'Promo ' || "code"
    WHERE COALESCE(TRIM("name"), '') = ''
  `;

  // 3. Ensure redeemed UserVouchers have usedAt populated
  await prisma.$executeRaw`
    UPDATE user_vouchers
    SET "usedAt" = "updatedAt"
    WHERE "isUsed" = true AND "usedAt" IS NULL
  `;

  // 4. Migrate legacy magic-keyword gadget vouchers to explicit relational category `cat_electronics`
  await prisma.$executeRaw`
    UPDATE vouchers
    SET
      "scopeType" = 'CATEGORY',
      "targetCategoryIds" = ARRAY['cat_electronics']::text[]
    WHERE cardinality("targetCategoryIds") = 0
      AND "scopeType" = 'ALL_PRODUCTS'
      AND UPPER("code") IN ('GADGETON50K', 'PROMO100K')
  `;

  const totalVouchers = await prisma.voucher.count();
  console.log(`✅ [Backfill Vouchers] Completed successfully across ${totalVouchers} voucher(s).`);
}

if (import.meta.url === `file://${process.argv[1]?.replace(/\\/g, '/')}` || process.argv[1]?.endsWith('backfill-vouchers.ts')) {
  backfillVouchersData()
    .catch((e) => {
      console.error('❌ [Backfill Vouchers] Failed:', e);
      process.exit(1);
    })
    .finally(async () => {
      await prisma.$disconnect();
      await pool.end();
    });
}
