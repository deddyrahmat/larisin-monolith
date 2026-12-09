import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient as ProductPrismaClient } from '@prisma/client-product-catalog';
import { PrismaClient as VendorPrismaClient } from '@prisma/client-vendor';
import pg from 'pg';

type CartHeaderRow = { id: string; userId: string };
type CartItemRow = {
  id: string;
  cartId: string;
  productId: string;
  shopId: string;
  variantKey?: string | null;
  quantity: number;
  price: string;
  updatedAt: Date;
};
type BackfillRow = {
  id: string;
  productId: string;
  shopId: string;
};

const SNAPSHOT_COLUMNS = [
  'productNameSnapshot',
  'productSlugSnapshot',
  'productImageSnapshot',
  'shopNameSnapshot',
  'categoryIdSnapshot',
  'categorySlugSnapshot',
  'categoryNameSnapshot',
] as const;
const BATCH_SIZE = 200;

function requiredConnectionString(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} must be set for this migration mode.`);
  return value;
}

function cartLineKey(
  cartId: string,
  productId: string,
  shopId: string,
  variantKey = '',
): string {
  return `${cartId}\u0000${productId}\u0000${shopId}\u0000${variantKey}`;
}

async function hasVariantKeyColumn(queryable: Pick<pg.Pool, 'query'>): Promise<boolean> {
  const result = await queryable.query<{ exists: boolean }>(
    `SELECT EXISTS (
       SELECT 1
         FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'CartItem'
          AND column_name = 'variantKey'
     ) AS "exists"`,
  );
  return result.rows[0]?.exists === true;
}

async function reportDryRun(pool: pg.Pool): Promise<void> {
  const variantKeyInstalled = await hasVariantKeyColumn(pool);
  const cartDuplicates = await pool.query<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM (
       SELECT "userId" FROM "Cart" GROUP BY "userId" HAVING COUNT(*) > 1
     ) AS duplicate_carts`,
  );
  const itemDuplicates = await pool.query<{ count: string }>(
    variantKeyInstalled
      ? `SELECT COUNT(*)::text AS count FROM (
           SELECT "cartId", "productId", "shopId", COALESCE("variantKey", '') AS "variantKey"
           FROM "CartItem"
           GROUP BY "cartId", "productId", "shopId", COALESCE("variantKey", '')
           HAVING COUNT(*) > 1
         ) AS duplicate_items`
      : `SELECT COUNT(*)::text AS count FROM (
           SELECT "cartId", "productId", "shopId"
           FROM "CartItem"
           GROUP BY "cartId", "productId", "shopId"
           HAVING COUNT(*) > 1
         ) AS duplicate_items`,
  );
  const snapshotColumns = await pool.query<{ count: string }>(
    `SELECT COUNT(*)::text AS count
       FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name = 'CartItem'
        AND column_name = ANY($1::text[])`,
    [SNAPSHOT_COLUMNS],
  );

  const installedSnapshotColumnCount = Number(snapshotColumns.rows[0]?.count ?? 0);
  let itemsMissingSnapshots = 'not available before schema push';
  if (installedSnapshotColumnCount === SNAPSHOT_COLUMNS.length) {
    const missing = await pool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count
         FROM "CartItem"
        WHERE ${SNAPSHOT_COLUMNS.map((column) => `"${column}" IS NULL`).join(' OR ')}`,
    );
    itemsMissingSnapshots = missing.rows[0]?.count ?? '0';
  }

  console.log(`Duplicate Cart user groups: ${cartDuplicates.rows[0]?.count ?? '0'}`);
  console.log(`Duplicate CartItem line groups: ${itemDuplicates.rows[0]?.count ?? '0'}`);
  console.log(`CartItems missing snapshots: ${itemsMissingSnapshots}`);
}

async function deduplicateCart(pool: pg.Pool): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('LOCK TABLE "Cart", "CartItem" IN ACCESS EXCLUSIVE MODE');

    const cartResult = await client.query<CartHeaderRow>(
      `SELECT "id", "userId" FROM "Cart" ORDER BY "createdAt" ASC, "id" ASC FOR UPDATE`,
    );
    const survivorByUser = new Map<string, string>();
    const userByCartId = new Map<string, string>();
    const duplicateCartIds: string[] = [];
    for (const cart of cartResult.rows) {
      userByCartId.set(cart.id, cart.userId);
      const survivorId = survivorByUser.get(cart.userId);
      if (survivorId) duplicateCartIds.push(cart.id);
      else survivorByUser.set(cart.userId, cart.id);
    }

    const variantKeyInstalled = await hasVariantKeyColumn(client);
    const itemResult = await client.query<CartItemRow>(
      variantKeyInstalled
        ? `SELECT "id", "cartId", "productId", "shopId", COALESCE("variantKey", '') AS "variantKey", "quantity", "price"::text AS "price", "updatedAt"
             FROM "CartItem"
            ORDER BY "createdAt" ASC, "id" ASC
            FOR UPDATE`
        : `SELECT "id", "cartId", "productId", "shopId", "quantity", "price"::text AS "price", "updatedAt"
             FROM "CartItem"
            ORDER BY "createdAt" ASC, "id" ASC
            FOR UPDATE`,
    );
    const lineByKey = new Map<string, CartItemRow>();
    let mergedLineCount = 0;

    for (const item of itemResult.rows) {
      const userId = userByCartId.get(item.cartId);
      const targetCartId = userId ? survivorByUser.get(userId) : undefined;
      if (!targetCartId) {
        throw new Error(`Cart header missing for item ${item.id}; refusing to discard data.`);
      }

      const key = cartLineKey(
        targetCartId,
        item.productId,
        item.shopId,
        item.variantKey ?? '',
      );
      const existing = lineByKey.get(key);
      if (existing) {
        const latest = item.updatedAt > existing.updatedAt ? item : existing;
        const quantity = existing.quantity + item.quantity;
        await client.query(
          `UPDATE "CartItem"
              SET "quantity" = $1, "price" = $2, "updatedAt" = $3
            WHERE "id" = $4`,
          [quantity, latest.price, latest.updatedAt, existing.id],
        );
        await client.query(`DELETE FROM "CartItem" WHERE "id" = $1`, [item.id]);
        existing.quantity = quantity;
        existing.price = latest.price;
        existing.updatedAt = latest.updatedAt;
        mergedLineCount += 1;
        continue;
      }

      if (item.cartId !== targetCartId) {
        await client.query(
          `UPDATE "CartItem" SET "cartId" = $1 WHERE "id" = $2`,
          [targetCartId, item.id],
        );
        item.cartId = targetCartId;
      }
      lineByKey.set(key, item);
    }

    if (duplicateCartIds.length > 0) {
      await client.query(`DELETE FROM "Cart" WHERE "id" = ANY($1::text[])`, [
        duplicateCartIds,
      ]);
    }
    await client.query('COMMIT');
    console.log(
      `Cart deduplication complete. Merged ${duplicateCartIds.length} duplicate cart header(s) and ${mergedLineCount} duplicate item line(s).`,
    );
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function backfillSnapshots(
  orderPool: pg.Pool,
  productClient: ProductPrismaClient,
  vendorClient: VendorPrismaClient,
): Promise<void> {
  const orderResult = await orderPool.query<BackfillRow>(
    `SELECT "id", "productId", "shopId"
       FROM "CartItem"
      WHERE "productNameSnapshot" IS NULL
         OR "productSlugSnapshot" IS NULL
         OR "productImageSnapshot" IS NULL
         OR "shopNameSnapshot" IS NULL
         OR "categoryIdSnapshot" IS NULL
         OR "categorySlugSnapshot" IS NULL
         OR "categoryNameSnapshot" IS NULL
      ORDER BY "id"`,
  );
  let updatedCount = 0;

  for (let offset = 0; offset < orderResult.rows.length; offset += BATCH_SIZE) {
    const batch = orderResult.rows.slice(offset, offset + BATCH_SIZE);
    const productIds = Array.from(new Set(batch.map((item) => item.productId)));
    const shopIds = Array.from(new Set(batch.map((item) => item.shopId)));
    const [products, shops] = await Promise.all([
      productClient.product.findMany({
        where: { id: { in: productIds } },
        include: {
          images: { orderBy: { createdAt: 'asc' } },
          category: true,
        },
      }),
      vendorClient.shop.findMany({
        where: { id: { in: shopIds } },
        select: { id: true, name: true },
      }),
    ]);
    const productById = new Map(products.map((product) => [product.id, product]));
    const shopById = new Map(shops.map((shop) => [shop.id, shop]));
    const client = await orderPool.connect();
    try {
      await client.query('BEGIN');
      for (const item of batch) {
        const product = productById.get(item.productId);
        const shop = shopById.get(item.shopId);
        if (!product && !shop) continue;

        const result = await client.query(
          `UPDATE "CartItem"
              SET "productNameSnapshot" = COALESCE("productNameSnapshot", $1),
                  "productSlugSnapshot" = COALESCE("productSlugSnapshot", $2),
                  "productImageSnapshot" = COALESCE("productImageSnapshot", $3),
                  "shopNameSnapshot" = COALESCE("shopNameSnapshot", $4),
                  "categoryIdSnapshot" = COALESCE("categoryIdSnapshot", $5),
                  "categorySlugSnapshot" = COALESCE("categorySlugSnapshot", $6),
                  "categoryNameSnapshot" = COALESCE("categoryNameSnapshot", $7)
            WHERE "id" = $8`,
          [
            product?.name ?? null,
            product?.slug ?? null,
            product?.images[0]?.url ?? null,
            shop?.name ?? product?.shopName ?? null,
            product?.categoryId ?? product?.category?.id ?? null,
            product?.category?.slug ?? null,
            product?.category?.name ?? null,
            item.id,
          ],
        );
        updatedCount += result.rowCount ?? 0;
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  console.log(
    `Snapshot backfill complete. Updated ${updatedCount} CartItem row(s); rows with deleted catalog records remain null.`,
  );
}

async function main(): Promise<void> {
  const modes = ['--dry-run', '--dedup', '--backfill-snapshots'].filter((mode) =>
    process.argv.includes(mode),
  );
  if (modes.length !== 1) {
    throw new Error(
      'Choose exactly one mode: --dry-run, --dedup, or --backfill-snapshots.',
    );
  }

  const orderPool = new pg.Pool({
    connectionString: requiredConnectionString('ORDER_DATABASE_URL'),
  });
  let productPool: pg.Pool | undefined;
  let vendorPool: pg.Pool | undefined;
  let productClient: ProductPrismaClient | undefined;
  let vendorClient: VendorPrismaClient | undefined;
  try {
    if (modes[0] === '--dry-run') {
      await reportDryRun(orderPool);
    } else if (modes[0] === '--dedup') {
      await deduplicateCart(orderPool);
    } else {
      productPool = new pg.Pool({
        connectionString: requiredConnectionString('PRODUCT_DATABASE_URL'),
      });
      vendorPool = new pg.Pool({
        connectionString: requiredConnectionString('VENDOR_DATABASE_URL'),
      });
      productClient = new ProductPrismaClient({
        adapter: new PrismaPg(productPool),
      });
      vendorClient = new VendorPrismaClient({
        adapter: new PrismaPg(vendorPool),
      });
      await backfillSnapshots(orderPool, productClient, vendorClient);
    }
  } finally {
    await Promise.all([
      productClient?.$disconnect(),
      vendorClient?.$disconnect(),
      orderPool.end(),
      productPool?.end(),
      vendorPool?.end(),
    ]);
  }
}

void main().catch((error: unknown) => {
  console.error('Cart hardening migration failed:', error);
  process.exitCode = 1;
});
