import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ConflictAppException } from '../../../core/exceptions/app.exception.js';
import { ErrorCode } from '../../../core/exceptions/error-codes.js';
import { CheckoutIdempotencyService } from './checkout-idempotency.service.js';
import { OrderReservationSweeperScheduler } from './order-reservation-sweeper.scheduler.js';
import { ParentOrderService } from './parent-order.service.js';
import { OrderService } from './order.service.js';

function getExceptionCode(error: unknown): string | undefined {
  if (!(error instanceof ConflictAppException)) return undefined;
  const res = error.getResponse() as any;
  return res?.code;
}

function getExceptionDetails(error: unknown): any {
  if (!(error instanceof ConflictAppException)) return undefined;
  const res = error.getResponse() as any;
  return res?.details;
}

void describe('CheckoutIdempotencyService', () => {
  void it('deduplicates identical payload retries and rejects mismatched payload with same key', async () => {
    const kv = new Map<string, string>();
    const redisClient: any = {
      status: 'ready',
      get: async (k: string) => kv.get(k) ?? null,
      set: async (k: string, v: string, _ex: string, _ttl: number, nx: string) => {
        if (nx === 'NX' && kv.has(k)) return null;
        kv.set(k, v);
        return 'OK';
      },
      setex: async (k: string, _ttl: number, v: string) => {
        kv.set(k, v);
        return 'OK';
      },
      eval: async (_lua: string, _n: number, k: string, token: string) => {
        if (kv.get(k) === token) {
          kv.delete(k);
          return 1;
        }
        return 0;
      },
    };

    const service = new CheckoutIdempotencyService({
      getClient: () => redisClient,
    } as any);

    let executions = 0;
    const payload = { items: [{ productId: 'p1', quantity: 1 }] };

    const first = await service.execute('user-1', 'key-1', payload, async () => {
      executions += 1;
      return { id: 'ord-1' };
    });
    const second = await service.execute('user-1', 'key-1', payload, async () => {
      executions += 1;
      return { id: 'ord-2' };
    });

    assert.equal(executions, 1);
    assert.deepEqual(first, { id: 'ord-1' });
    assert.deepEqual(second, { id: 'ord-1' });

    await assert.rejects(
      () =>
        service.execute(
          'user-1',
          'key-1',
          { items: [{ productId: 'p1', quantity: 2 }] },
          async () => ({ id: 'ord-3' }),
        ),
      (err) => getExceptionCode(err) === ErrorCode.CONFLICT,
    );
  });

  void it('returns IDEMPOTENCY_IN_PROGRESS when another replica holds the lock', async () => {
    const redisClient: any = {
      status: 'ready',
      get: async () => null,
      set: async () => null,
    };
    const service = new CheckoutIdempotencyService({
      getClient: () => redisClient,
    } as any);

    await assert.rejects(
      () =>
        service.execute('user-1', 'key-busy', { items: [] }, async () => ({ id: 'ord-x' })),
      (err) => getExceptionCode(err) === ErrorCode.IDEMPOTENCY_IN_PROGRESS,
    );
  });
});

void describe('OrderReservationSweeperScheduler', () => {
  void it('skips execution when Redis distributed lock is held by another instance', async () => {
    const redisClient: any = {
      status: 'ready',
      set: async () => null,
    };
    const scheduler = new OrderReservationSweeperScheduler(
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      undefined,
      { getClient: () => redisClient } as any,
    );

    const res = await scheduler.sweepExpiredReservations();
    assert.equal(res.skippedByLock, true);
    assert.equal(res.sweptParentOrders, 0);
  });

  void it('cancels expired unpaid orders, skips ALREADY_PAID orders, and sweeps orphan reservations', async () => {
    const cancelledOrders: string[] = [];
    let orphanSwept = 0;

    const prisma: any = {
      parentOrder: {
        findMany: async () => [{ id: 'ord-paid' }, { id: 'ord-expired' }],
      },
      order: {
        findMany: async () => [],
      },
    };
    const parentOrderService: any = {
      cancelUnpaidParentOrderFromPaymentEvent: async (id: string) => {
        cancelledOrders.push(id);
        return { cancelled: true, voucherRestored: false };
      },
    };
    const paymentContract: any = {
      cancelPendingPaymentIfExists: async (id: string) => ({
        outcome: id === 'ord-paid' ? 'ALREADY_PAID' : 'CANCELLED',
      }),
    };
    const productContract: any = {
      sweepOrphanExpiredReservations: async () => {
        orphanSwept = 2;
        return { sweptCount: 2 };
      },
    };

    const scheduler = new OrderReservationSweeperScheduler(
      prisma,
      parentOrderService,
      {} as any,
      productContract,
      paymentContract,
      undefined,
    );

    const res = await scheduler.sweepExpiredReservations();
    assert.equal(res.skippedByLock, false);
    assert.deepEqual(cancelledOrders, ['ord-expired']);
    assert.equal(res.sweptParentOrders, 1);
    assert.equal(orphanSwept, 2);
  });
});

function createParentOrderHarness(options?: {
  initialStock?: number;
  activeUnpaidOrderIds?: string[];
  txError?: Error;
  lockedOrder?: { id: string; status: string; paymentStatus: string; userId: string; totalAmount: number };
  reReserveConfirmed?: boolean;
}) {
  let stock = options?.initialStock ?? 1;
  const releasedCalls: Array<{ orderId: string; status: string; reason?: string }> = [];
  const emittedEvents: Array<{ event: string; payload: any }> = [];
  const storedOrders = new Map<string, any>();

  const prisma: any = {
    parentOrder: {
      findMany: async () =>
        (options?.activeUnpaidOrderIds ?? []).map((id) => ({ id })),
      findUnique: async ({ where }: any) => storedOrders.get(where.id) || null,
    },
    subOrder: {
      findUnique: async () => null,
    },
    platformSettings: {
      findUnique: async () => ({ id: 'global', commissionRate: 2 }),
    },
    voucher: {
      findMany: async () => [],
    },
    $transaction: async (fn: any) => {
      if (options?.txError) {
        throw options.txError;
      }
      const tx: any = {
        $queryRaw: async () => (options?.lockedOrder ? [options.lockedOrder] : []),
        parentOrder: {
          create: async ({ data }: any) => {
            const record = { ...data, subOrders: [], createdAt: new Date(), updatedAt: new Date() };
            storedOrders.set(data.id, record);
            return record;
          },
          findUniqueOrThrow: async ({ where }: any) =>
            storedOrders.get(where.id) || {
              ...(options?.lockedOrder || { id: where.id, status: 'PAID', paymentStatus: 'PAID' }),
              subtotal: 100000,
              totalShippingCost: 10000,
              totalAdminFee: 2000,
              discountAmount: 0,
              totalAmount: 110000,
              customerName: 'Buyer',
              customerEmail: 'buyer@test.com',
              subOrders: [],
              createdAt: new Date(),
              updatedAt: new Date(),
            },
          update: async ({ where, data }: any) => ({
            id: where.id,
            ...data,
            subtotal: 100000,
            totalShippingCost: 10000,
            totalAdminFee: 2000,
            discountAmount: 0,
            totalAmount: 110000,
            customerName: 'Buyer',
            customerEmail: 'buyer@test.com',
            subOrders: [],
            createdAt: new Date(),
            updatedAt: new Date(),
          }),
        },
        subOrder: {
          create: async ({ data }: any) => {
            const parent = storedOrders.get(data.parentOrderId);
            const sub = {
              ...data,
              items: data.items?.create || [],
              createdAt: new Date(),
              updatedAt: new Date(),
            };
            if (parent) parent.subOrders.push(sub);
            return sub;
          },
        },
      };
      return fn(tx);
    },
  };

  const productContract: any = {
    getProductsBatch: async () =>
      new Map([
        [
          'prod-1',
          {
            id: 'prod-1',
            name: 'Flash Gadget',
            price: 100000,
            discountPercent: 0,
            stock,
            isActive: true,
            deletedAt: null,
            categoryId: 'cat-1',
            variants: [],
            images: [{ url: 'https://img.test/1.jpg' }],
          },
        ],
      ]),
    reserveStockForOrder: async (cmd: any) => {
      const qty = cmd.items.reduce((s: number, it: any) => s + it.quantity, 0);
      if (stock < qty) {
        return {
          reserved: false,
          failedItem: {
            productId: 'prod-1',
            productName: 'Flash Gadget',
            requestedQuantity: qty,
            availableStock: stock,
            reason: 'INSUFFICIENT_STOCK',
          },
        };
      }
      stock -= qty;
      return { reserved: true, reservationId: `res-${cmd.orderId}`, expiresAt: cmd.expiresAt };
    },
    releaseOrderReservation: async (orderId: string, status: string, reason?: string) => {
      releasedCalls.push({ orderId, status, reason });
      return { released: true, restoredItemCount: 1 };
    },
    confirmOrderReservation: async () => ({ confirmed: true, status: 'CONFIRMED' }),
    tryReReserveAndConfirmOrder: async () => ({
      confirmed: Boolean(options?.reReserveConfirmed),
      reason: options?.reReserveConfirmed ? undefined : 'STOCK_EXHAUSTED_AFTER_EXPIRY',
    }),
  };

  const vendorContract: any = {
    getShopDetails: async () => ({
      id: 'shop-1',
      name: 'Toko Resmi',
      status: 'ACTIVE_VERIFIED',
      shippingGatewayCityId: '153',
    }),
    getShopsDetailsBatch: async () =>
      new Map([['shop-1', { id: 'shop-1', name: 'Toko Resmi', status: 'ACTIVE_VERIFIED' }]]),
  };

  const shippingClient: any = {
    getShippingCost: async () => ({
      costs: [{ service: 'REG', cost: [{ value: 10000, etd: '1-2' }] }],
    }),
  };

  const eventEmitter: any = {
    emit: (event: string, payload: any) => {
      emittedEvents.push({ event, payload });
    },
  };

  const service = new ParentOrderService(
    prisma,
    eventEmitter,
    vendorContract,
    productContract,
    {} as any,
    shippingClient,
    {} as any,
    { getVouchersMap: async () => new Map() } as any,
  );

  const sampleDto: any = {
    userId: 'user-1',
    customerName: 'Buyer',
    customerEmail: 'buyer@test.com',
    shippingAddressCityCode: '153',
    items: [
      {
        productId: 'prod-1',
        shopId: 'shop-1',
        quantity: 1,
        price: 100000,
        productName: 'Flash Gadget',
      },
    ],
    selectedShipping: [
      { shopId: 'shop-1', courierName: 'jne', shippingCost: 10000, estimate: '1-2 hari' },
    ],
  };

  return {
    service,
    sampleDto,
    releasedCalls,
    emittedEvents,
    getStock: () => stock,
  };
}

void describe('ParentOrderService Soft-Reservation & Concurrency', () => {
  void it('prevents TOCTOU overselling on concurrent checkout when stock is 1', async () => {
    const h = createParentOrderHarness({ initialStock: 1 });
    const [r1, r2] = await Promise.allSettled([
      h.service.createParentOrder({ ...h.sampleDto, userId: 'user-a' }),
      h.service.createParentOrder({ ...h.sampleDto, userId: 'user-b' }),
    ]);

    const fulfilled = [r1, r2].filter((r) => r.status === 'fulfilled');
    const rejected = [r1, r2].filter((r): r is PromiseRejectedResult => r.status === 'rejected');

    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);
    assert.equal(getExceptionCode(rejected[0].reason), ErrorCode.ORDER_INSUFFICIENT_STOCK);
    assert.equal(getExceptionDetails(rejected[0].reason)?.items?.[0]?.availableStock, 0);
    assert.equal(h.getStock(), 0);
  });

  void it('enforces anti-hoarding limit (ORDER_UNPAID_LIMIT_EXCEEDED)', async () => {
    const h = createParentOrderHarness({
      initialStock: 10,
      activeUnpaidOrderIds: ['ord-1', 'ord-2', 'ord-3'],
    });

    await assert.rejects(
      () => h.service.createParentOrder(h.sampleDto),
      (err) =>
        getExceptionCode(err) === ErrorCode.ORDER_UNPAID_LIMIT_EXCEEDED &&
        getExceptionDetails(err)?.maxActiveUnpaidOrders === 3 &&
        getExceptionDetails(err)?.activeOrderIds?.length === 3,
    );
  });

  void it('triggers Saga compensating stock release when order transaction fails', async () => {
    const h = createParentOrderHarness({
      initialStock: 5,
      txError: new ConflictAppException('Quota habis', ErrorCode.VOUCHER_QUOTA_EXHAUSTED),
    });

    await assert.rejects(
      () => h.service.createParentOrder(h.sampleDto),
      (err) => getExceptionCode(err) === ErrorCode.VOUCHER_QUOTA_EXHAUSTED,
    );

    assert.equal(h.releasedCalls.length, 1);
    assert.equal(h.releasedCalls[0].status, 'RELEASED');
    assert.equal(h.releasedCalls[0].reason, 'checkout_parent_order_rollback');
  });

  void it('markParentOrderAsPaid is idempotent when PAID and emits late_payment_refund_required when CANCELLED & sold out', async () => {
    const paidHarness = createParentOrderHarness({
      lockedOrder: {
        id: 'ord-paid',
        status: 'PAID',
        paymentStatus: 'PAID',
        userId: 'user-1',
        totalAmount: 110000,
      },
    });
    await paidHarness.service.markParentOrderAsPaid('ord-paid');
    assert.equal(paidHarness.emittedEvents.length, 0);

    const lateHarness = createParentOrderHarness({
      lockedOrder: {
        id: 'ord-expired',
        status: 'CANCELLED',
        paymentStatus: 'EXPIRED',
        userId: 'user-1',
        totalAmount: 110000,
      },
      reReserveConfirmed: false,
    });
    await lateHarness.service.markParentOrderAsPaid('ord-expired');
    assert.equal(lateHarness.emittedEvents.length, 1);
    assert.equal(lateHarness.emittedEvents[0].event, 'order.late_payment_refund_required');
    assert.equal(lateHarness.emittedEvents[0].payload.orderId, 'ord-expired');
  });
});

void describe('OrderService Legacy Parity', () => {
  void it('forwards variantId to reserveStockForOrder and releases reservation on cancelOrder', async () => {
    const reservedCommands: any[] = [];
    const releasedOrders: any[] = [];
    const orders = new Map<string, any>();

    const prisma: any = {
      parentOrder: { count: async () => 0 },
      order: {
        count: async () => 0,
        findFirst: async ({ where }: any) => orders.get(where.id) || null,
        updateMany: async ({ where, data }: any) => {
          const ord = orders.get(where.id);
          if (!ord || ord.status === 'CANCELLED') return { count: 0 };
          Object.assign(ord, data);
          return { count: 1 };
        },
        findUniqueOrThrow: async ({ where }: any) => orders.get(where.id),
      },
      $transaction: async (fn: any) => {
        const tx: any = {
          order: {
            create: async ({ data }: any) => {
              const ord = { ...data, items: [], createdAt: new Date(), updatedAt: new Date() };
              orders.set(data.id, ord);
              return ord;
            },
            findUniqueOrThrow: async ({ where }: any) => orders.get(where.id),
          },
          orderItem: {
            createMany: async ({ data }: any) => {
              const ord = orders.get(data[0].orderId);
              if (ord) ord.items = data;
              return { count: data.length };
            },
          },
        };
        return fn(tx);
      },
    };

    const productContract: any = {
      getProductById: async () => ({
        id: 'prod-v',
        name: 'Varian Gadget',
        price: 50000,
        discountPercent: 0,
        stock: 3,
        isActive: true,
        deletedAt: null,
        variants: [{ id: 'var-9', name: 'Hitam', stock: 3, priceOffset: 5000 }],
        images: [],
      }),
      reserveStockForOrder: async (cmd: any) => {
        reservedCommands.push(cmd);
        return { reserved: true, reservationId: 'res-legacy', expiresAt: cmd.expiresAt };
      },
      releaseOrderReservation: async (orderId: string, status: string, reason?: string) => {
        releasedOrders.push({ orderId, status, reason });
        return { released: true, restoredItemCount: 1 };
      },
    };

    const orderService = new OrderService(
      prisma,
      {
        getCartByUserId: async () => ({
          items: [{ productId: 'prod-v', variantId: 'var-9', variantName: 'Hitam', quantity: 2 }],
        }),
        clearCart: async () => {},
      } as any,
      {
        getUserById: async () => ({ id: 'u1', name: 'User', email: 'u@test.com' }),
        getUserDefaultAddress: async () => ({
          id: 'addr-1',
          street: 'Jl. Test',
          city: '153',
          province: 'DKI',
          postalCode: '12345',
          phoneNumber: '08123',
        }),
      } as any,
      productContract,
      {
        getShippingCost: async () => ({
          costs: [{ service: 'REG', cost: [{ value: 12000, etd: '2 hari' }] }],
        }),
      } as any,
      { emit: () => {} } as any,
    );

    const created = await orderService.createOrderFromCart('u1', {
      shippingCourier: 'jne',
    });
    assert.equal(reservedCommands.length, 1);
    assert.equal(reservedCommands[0].orderType, 'LEGACY_ORDER');
    assert.equal(reservedCommands[0].items[0].variantId, 'var-9');
    assert.equal(created.items[0].variantId, 'var-9');

    await orderService.cancelOrder('u1', created.id);
    assert.equal(releasedOrders.length, 1);
    assert.equal(releasedOrders[0].orderId, created.id);
    assert.equal(releasedOrders[0].status, 'RELEASED');
  });
});
