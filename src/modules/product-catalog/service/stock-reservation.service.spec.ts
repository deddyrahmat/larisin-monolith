import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { StockReservationService } from './stock-reservation.service.js';

function createInMemoryProductPrisma(initial: {
  products: Record<string, { id: string; name: string; stock: number; reservedStock: number; isActive: boolean; deletedAt: Date | null }>;
  variants: Record<string, { id: string; productId: string; name: string; stock: number; reservedStock: number }>;
}) {
  const reservations = new Map<string, any>();
  const reservationItems = new Map<string, any[]>();
  let seq = 1;

  const prisma: any = {
    stockReservation: {
      findUnique: async ({ where }: any) => {
        if (where.orderId) {
          const found = reservations.get(where.orderId);
          if (!found) return null;
          return { ...found, items: reservationItems.get(found.id) || [] };
        }
        return null;
      },
      findMany: async ({ where }: any) => {
        const list = Array.from(reservations.values()).filter((r) => {
          if (where?.status && r.status !== where.status) return false;
          if (where?.expiresAt?.lte && !(r.expiresAt <= where.expiresAt.lte)) return false;
          return true;
        });
        return list;
      },
    },
    $transaction: async (fn: any) => {
      const snapshotProducts = structuredClone(initial.products);
      const snapshotVariants = structuredClone(initial.variants);
      const snapshotReservations = new Map(
        Array.from(reservations.entries()).map(([k, v]) => [k, structuredClone(v)]),
      );
      const snapshotItems = new Map(
        Array.from(reservationItems.entries()).map(([k, v]) => [k, structuredClone(v)]),
      );

      const tx: any = {
        $queryRaw: async (_strings: TemplateStringsArray, orderId: string) => {
          const found = reservations.get(orderId);
          return found ? [found] : [];
        },
        productVariant: {
          updateMany: async ({ where, data }: any) => {
            const v = initial.variants[where.id];
            const p = v ? initial.products[v.productId] : undefined;
            if (!v || !p || v.productId !== where.productId) return { count: 0 };
            if (where.product?.isActive && !p.isActive) return { count: 0 };
            if (where.product?.deletedAt === null && p.deletedAt !== null) return { count: 0 };
            if (where.stock?.gte !== undefined && v.stock < where.stock.gte) return { count: 0 };
            if (where.reservedStock?.gte !== undefined && v.reservedStock < where.reservedStock.gte) return { count: 0 };

            if (data.stock?.decrement) v.stock -= data.stock.decrement;
            if (data.stock?.increment) v.stock += data.stock.increment;
            if (data.reservedStock?.increment) v.reservedStock += data.reservedStock.increment;
            if (data.reservedStock?.decrement) v.reservedStock -= data.reservedStock.decrement;
            if (typeof data.reservedStock === 'number') v.reservedStock = data.reservedStock;
            return { count: 1 };
          },
        },
        product: {
          updateMany: async ({ where, data }: any) => {
            const p = initial.products[where.id];
            if (!p) return { count: 0 };
            if (where.isActive !== undefined && p.isActive !== where.isActive) return { count: 0 };
            if (where.deletedAt === null && p.deletedAt !== null) return { count: 0 };
            if (where.stock?.gte !== undefined && p.stock < where.stock.gte) return { count: 0 };
            if (where.reservedStock?.gte !== undefined && p.reservedStock < where.reservedStock.gte) return { count: 0 };

            if (data.stock?.decrement) p.stock -= data.stock.decrement;
            if (data.stock?.increment) p.stock += data.stock.increment;
            if (data.reservedStock?.increment) p.reservedStock += data.reservedStock.increment;
            if (data.reservedStock?.decrement) p.reservedStock -= data.reservedStock.decrement;
            if (typeof data.reservedStock === 'number') p.reservedStock = data.reservedStock;
            return { count: 1 };
          },
          findUnique: async ({ where }: any) => {
            const p = initial.products[where.id];
            if (!p) return null;
            const variants = Object.values(initial.variants).filter((v) => v.productId === p.id);
            return { ...p, variants };
          },
        },
        stockReservation: {
          create: async ({ data }: any) => {
            const id = `res-${seq++}`;
            const header = {
              id,
              orderId: data.orderId,
              orderType: data.orderType,
              userId: data.userId,
              status: data.status,
              reason: data.reason,
              expiresAt: data.expiresAt,
              confirmedAt: null,
              releasedAt: null,
            };
            reservations.set(data.orderId, header);
            const items = (data.items?.create || []).map((it: any, idx: number) => ({
              id: `ri-${seq}-${idx}`,
              reservationId: id,
              ...it,
            }));
            reservationItems.set(id, items);
            return header;
          },
          findUnique: async ({ where }: any) => reservations.get(where.orderId) || null,
          update: async ({ where, data }: any) => {
            for (const r of reservations.values()) {
              if (r.id === where.id) {
                Object.assign(r, data);
                return r;
              }
            }
            return null;
          },
        },
        stockReservationItem: {
          findMany: async ({ where }: any) => {
            const list = reservationItems.get(where.reservationId) || [];
            if (where.subOrderId) {
              return list.filter((it) => it.subOrderId === where.subOrderId);
            }
            return list;
          },
          update: async ({ where, data }: any) => {
            for (const list of reservationItems.values()) {
              const found = list.find((it) => it.id === where.id);
              if (found) Object.assign(found, data);
            }
          },
          updateMany: async ({ where, data }: any) => {
            const list = reservationItems.get(where.reservationId) || [];
            for (const it of list) Object.assign(it, data);
            return { count: list.length };
          },
        },
      };

      try {
        return await fn(tx);
      } catch (err) {
        initial.products = snapshotProducts;
        initial.variants = snapshotVariants;
        reservations.clear();
        for (const [k, v] of snapshotReservations) reservations.set(k, v);
        reservationItems.clear();
        for (const [k, v] of snapshotItems) reservationItems.set(k, v);
        throw err;
      }
    },
  };

  return { prisma, reservations, reservationItems };
}

void describe('StockReservationService', () => {
  void it('reserves multi-variant product atomically, preserves physicalStock, and is idempotent per orderId', async () => {
    const store = {
      products: {
        'prod-1': { id: 'prod-1', name: 'MacBook', stock: 5, reservedStock: 0, isActive: true, deletedAt: null },
      },
      variants: {
        'var-1': { id: 'var-1', productId: 'prod-1', name: 'Space Gray', stock: 3, reservedStock: 0 },
        'var-2': { id: 'var-2', productId: 'prod-1', name: 'Silver', stock: 2, reservedStock: 0 },
      },
    };
    const { prisma } = createInMemoryProductPrisma(store);
    let cacheInvalidated = 0;
    const service = new StockReservationService(prisma, {
      invalidateCatalogCache: () => {
        cacheInvalidated += 1;
      },
    } as any);

    const expiresAt = new Date(Date.now() + 15 * 60_000);
    const first = await service.reserveForOrder({
      orderId: 'ord-1',
      expiresAt,
      items: [
        { subOrderId: 'sub-1', productId: 'prod-1', variantId: 'var-1', quantity: 2 },
        { subOrderId: 'sub-1', productId: 'prod-1', variantId: 'var-2', quantity: 1 },
      ],
    });

    assert.equal(first.reserved, true);
    assert.equal(store.products['prod-1'].stock, 2);
    assert.equal(store.products['prod-1'].reservedStock, 3);
    assert.equal(store.variants['var-1'].stock, 1);
    assert.equal(store.variants['var-1'].reservedStock, 2);
    assert.equal(store.variants['var-2'].stock, 1);
    assert.equal(store.variants['var-2'].reservedStock, 1);
    assert.equal(cacheInvalidated, 1);

    // Idempotent retry for same orderId
    const second = await service.reserveForOrder({
      orderId: 'ord-1',
      expiresAt,
      items: [
        { subOrderId: 'sub-1', productId: 'prod-1', variantId: 'var-1', quantity: 2 },
      ],
    });
    assert.equal(second.reserved, true);
    assert.equal(second.idempotentHit, true);
    assert.equal(store.products['prod-1'].stock, 2);
  });

  void it('rolls back completely and returns availableStock when variant stock is insufficient', async () => {
    const store = {
      products: {
        'prod-1': { id: 'prod-1', name: 'MacBook', stock: 5, reservedStock: 0, isActive: true, deletedAt: null },
      },
      variants: {
        'var-1': { id: 'var-1', productId: 'prod-1', name: 'Space Gray', stock: 3, reservedStock: 0 },
        'var-2': { id: 'var-2', productId: 'prod-1', name: 'Silver', stock: 1, reservedStock: 0 },
      },
    };
    const { prisma } = createInMemoryProductPrisma(store);
    const service = new StockReservationService(prisma);

    const result = await service.reserveForOrder({
      orderId: 'ord-fail',
      expiresAt: new Date(Date.now() + 900_000),
      items: [
        { subOrderId: 'sub-1', productId: 'prod-1', variantId: 'var-1', quantity: 2 },
        { subOrderId: 'sub-1', productId: 'prod-1', variantId: 'var-2', quantity: 2 },
      ],
    });

    assert.equal(result.reserved, false);
    assert.equal(result.failedItem?.reason, 'VARIANT_INSUFFICIENT_STOCK');
    assert.equal(result.failedItem?.availableStock, 1);
    // var-1 must be rolled back!
    assert.equal(store.variants['var-1'].stock, 3);
    assert.equal(store.variants['var-1'].reservedStock, 0);
    assert.equal(store.products['prod-1'].stock, 5);
  });

  void it('releases SubOrder stock idempotently without double-restock and restores variant stock', async () => {
    const store = {
      products: {
        'prod-1': { id: 'prod-1', name: 'MacBook', stock: 5, reservedStock: 0, isActive: true, deletedAt: null },
      },
      variants: {
        'var-1': { id: 'var-1', productId: 'prod-1', name: 'Space Gray', stock: 5, reservedStock: 0 },
      },
    };
    const { prisma } = createInMemoryProductPrisma(store);
    const service = new StockReservationService(prisma);

    await service.reserveForOrder({
      orderId: 'ord-2',
      expiresAt: new Date(Date.now() + 900_000),
      items: [
        { subOrderId: 'sub-1', productId: 'prod-1', variantId: 'var-1', quantity: 2 },
      ],
    });

    const r1 = await service.releaseSubOrderStock({
      orderId: 'ord-2',
      subOrderId: 'sub-1',
      isPaid: false,
      reason: 'BUYER_CANCELLED',
    });
    const r2 = await service.releaseSubOrderStock({
      orderId: 'ord-2',
      subOrderId: 'sub-1',
      isPaid: false,
      reason: 'BUYER_CANCELLED',
    });

    assert.equal(r1.released, true);
    assert.equal(r2.released, false);
    assert.equal(store.products['prod-1'].stock, 5);
    assert.equal(store.products['prod-1'].reservedStock, 0);
    assert.equal(store.variants['var-1'].stock, 5);
    assert.equal(store.variants['var-1'].reservedStock, 0);
  });

  void it('confirms reservation and handles late-payment re-reserve success & exhaustion', async () => {
    const store = {
      products: {
        'prod-1': { id: 'prod-1', name: 'MacBook', stock: 1, reservedStock: 0, isActive: true, deletedAt: null },
      },
      variants: {
        'var-1': { id: 'var-1', productId: 'prod-1', name: 'Space Gray', stock: 1, reservedStock: 0 },
      },
    };
    const { prisma } = createInMemoryProductPrisma(store);
    const service = new StockReservationService(prisma);

    await service.reserveForOrder({
      orderId: 'ord-late',
      expiresAt: new Date(Date.now() - 10_000),
      items: [{ subOrderId: 'sub-1', productId: 'prod-1', variantId: 'var-1', quantity: 1 }],
    });
    await service.releaseReservation('ord-late', 'EXPIRED', 'sweeper');
    assert.equal(store.products['prod-1'].stock, 1);

    // Another buyer takes the last unit
    store.products['prod-1'].stock = 0;
    store.variants['var-1'].stock = 0;

    const exhausted = await service.tryReReserveAndConfirm('ord-late');
    assert.equal(exhausted.confirmed, false);
    assert.equal(exhausted.reason, 'STOCK_EXHAUSTED_AFTER_EXPIRY');

    // If stock becomes available again, re-reserve succeeds
    store.products['prod-1'].stock = 1;
    store.variants['var-1'].stock = 1;
    const recovered = await service.tryReReserveAndConfirm('ord-late');
    assert.equal(recovered.confirmed, true);
    assert.equal(store.products['prod-1'].stock, 0);
    assert.equal(store.variants['var-1'].stock, 0);
  });
});
