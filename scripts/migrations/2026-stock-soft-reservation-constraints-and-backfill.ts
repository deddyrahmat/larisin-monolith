import pg from 'pg';

function requiredConnectionString(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`${name} must be set before running this migration script.`);
  }
  return value;
}

async function runAuditAndConstraints(pool: pg.Pool, applyChanges: boolean) {
  const negativeProducts = await pool.query<{ id: string; name: string; stock: number; reservedStock: number }>(
    `SELECT id, name, stock, "reservedStock" FROM products WHERE stock < 0 OR "reservedStock" < 0`,
  );
  const negativeVariants = await pool.query<{ id: string; productId: string; name: string | null; stock: number; reservedStock: number }>(
    `SELECT id, "productId", name, stock, "reservedStock" FROM product_variants WHERE stock < 0 OR "reservedStock" < 0`,
  );

  const variantDeviations = await pool.query<{
    id: string;
    name: string;
    productStock: number;
    variantStockSum: string;
  }>(
    `SELECT p.id, p.name, p.stock AS "productStock", COALESCE(SUM(v.stock), 0)::text AS "variantStockSum"
       FROM products p
       JOIN product_variants v ON v."productId" = p.id
      GROUP BY p.id, p.name, p.stock
     HAVING p.stock <> COALESCE(SUM(v.stock), 0)`,
  );

  console.log('[Audit] Negative product rows:', negativeProducts.rowCount);
  console.log('[Audit] Negative variant rows:', negativeVariants.rowCount);
  console.log('[Audit] Product vs sum(variant) stock deviations:', variantDeviations.rowCount);

  if (negativeProducts.rows.length > 0 || negativeVariants.rows.length > 0) {
    console.warn('[Audit] Negative stock rows detected:', {
      products: negativeProducts.rows,
      variants: negativeVariants.rows,
    });
    if (applyChanges) {
      throw new Error(
        'Cannot apply CHECK (stock >= 0) constraints while negative stock rows exist. Resolve them first.',
      );
    }
  }

  if (!applyChanges) {
    console.log('[Dry-Run] Re-run with --apply to add SQL CHECK constraints and backfill order expirations.');
    return;
  }

  const constraints = [
    {
      table: 'products',
      name: 'chk_products_stock_non_negative',
      expr: 'stock >= 0',
    },
    {
      table: 'products',
      name: 'chk_products_reserved_stock_non_negative',
      expr: '"reservedStock" >= 0',
    },
    {
      table: 'product_variants',
      name: 'chk_product_variants_stock_non_negative',
      expr: 'stock >= 0',
    },
    {
      table: 'product_variants',
      name: 'chk_product_variants_reserved_stock_non_negative',
      expr: '"reservedStock" >= 0',
    },
  ];

  for (const c of constraints) {
    await pool.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint WHERE conname = '${c.name}'
        ) THEN
          ALTER TABLE "${c.table}" ADD CONSTRAINT "${c.name}" CHECK (${c.expr});
        END IF;
      END $$;
    `);
    console.log(`[Applied] Constraint ${c.name} on ${c.table}`);
  }
}

async function backfillOrderExpirations(orderPool: pg.Pool, applyChanges: boolean) {
  const pendingParents = await orderPool.query<{ count: string }>(
    `SELECT COUNT(*)::text AS count
       FROM parent_orders
      WHERE status = 'PENDING'
        AND "paymentStatus" IN ('UNPAID', 'PENDING')
        AND "paymentExpiresAt" IS NULL`,
  );
  const pendingLegacy = await orderPool.query<{ count: string }>(
    `SELECT COUNT(*)::text AS count
       FROM "Order"
      WHERE status = 'PENDING'
        AND "paymentStatus" IN ('UNPAID', 'PENDING')
        AND "paymentExpiresAt" IS NULL`,
  );

  console.log('[Audit] ParentOrders missing paymentExpiresAt:', pendingParents.rows[0]?.count ?? '0');
  console.log('[Audit] Legacy Orders missing paymentExpiresAt:', pendingLegacy.rows[0]?.count ?? '0');

  if (!applyChanges) {
    return;
  }

  const updatedParents = await orderPool.query(
    `UPDATE parent_orders
        SET "paymentExpiresAt" = "createdAt" + INTERVAL '24 hours'
      WHERE status = 'PENDING'
        AND "paymentStatus" IN ('UNPAID', 'PENDING')
        AND "paymentExpiresAt" IS NULL`,
  );
  const updatedLegacy = await orderPool.query(
    `UPDATE "Order"
        SET "paymentExpiresAt" = "createdAt" + INTERVAL '24 hours'
      WHERE status = 'PENDING'
        AND "paymentStatus" IN ('UNPAID', 'PENDING')
        AND "paymentExpiresAt" IS NULL`,
  );

  console.log(`[Applied] Backfilled paymentExpiresAt: parent_orders=${updatedParents.rowCount}, Order=${updatedLegacy.rowCount}`);
}

async function main() {
  const applyChanges = process.argv.includes('--apply');
  const productPool = new pg.Pool({ connectionString: requiredConnectionString('PRODUCT_DATABASE_URL') });
  const orderPool = new pg.Pool({ connectionString: requiredConnectionString('ORDER_DATABASE_URL') });

  try {
    await runAuditAndConstraints(productPool, applyChanges);
    await backfillOrderExpirations(orderPool, applyChanges);
  } finally {
    await productPool.end();
    await orderPool.end();
  }
}

main().catch((err) => {
  console.error('[Migration Error]', err);
  process.exit(1);
});
