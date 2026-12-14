import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger, Optional, forwardRef } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { OrderPrismaService } from '../repository/order-prisma.service.js';
import { ParentOrderService } from './parent-order.service.js';
import { OrderService } from './order.service.js';
import { PRODUCT_CONTRACT } from '../../product-catalog/contract/product.contract.js';
import type { IProductContract } from '../../product-catalog/contract/product.contract.js';
import { PAYMENT_CONTRACT } from '../../payment/contract/payment.contract.js';
import type { IPaymentContract } from '../../payment/contract/payment.contract.js';
import { RedisService } from '../../notification/service/redis.service.js';
import {
  computeLegacyFallbackCutoffDate,
  computeSweeperCutoffDate,
  resolveOrderExpiryGraceSeconds,
} from '../domain/order-expiration.policy.js';

const SWEEPER_LOCK_KEY = 'lock:order:reservation-sweeper';
const SWEEPER_LOCK_TTL_SEC = 55;
const SWEEPER_BATCH_SIZE = 50;

const RELEASE_LOCK_LUA = `
if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("del", KEYS[1])
else
  return 0
end
`;

@Injectable()
export class OrderReservationSweeperScheduler {
  private readonly logger = new Logger(OrderReservationSweeperScheduler.name);

  constructor(
    private readonly prisma: OrderPrismaService,
    private readonly parentOrderService: ParentOrderService,
    private readonly orderService: OrderService,
    @Inject(PRODUCT_CONTRACT)
    private readonly productContract: IProductContract,
    @Optional()
    @Inject(forwardRef(() => PAYMENT_CONTRACT))
    private readonly paymentContract?: IPaymentContract,
    @Optional() private readonly redis?: RedisService,
  ) {}

  @Cron(CronExpression.EVERY_MINUTE)
  async sweepExpiredReservations(): Promise<{
    sweptParentOrders: number;
    sweptLegacyOrders: number;
    sweptOrphans: number;
    skippedByLock: boolean;
  }> {
    const redisClient = this.getRedisClientSafe();
    const lockToken = randomUUID();

    if (redisClient) {
      const acquired = await redisClient
        .set(SWEEPER_LOCK_KEY, lockToken, 'EX', SWEEPER_LOCK_TTL_SEC, 'NX')
        .catch(() => null);
      if (acquired !== 'OK') {
        return {
          sweptParentOrders: 0,
          sweptLegacyOrders: 0,
          sweptOrphans: 0,
          skippedByLock: true,
        };
      }
    }

    let sweptParentOrders = 0;
    let sweptLegacyOrders = 0;
    let sweptOrphans = 0;

    try {
      const now = new Date();
      const graceSeconds = resolveOrderExpiryGraceSeconds();
      const cutoff = computeSweeperCutoffDate(now, graceSeconds);
      const legacyFallbackCutoff = computeLegacyFallbackCutoffDate(now, 24);

      const expiredParentOrders = await this.prisma.parentOrder.findMany({
        where: {
          status: 'PENDING',
          paymentStatus: { in: ['UNPAID', 'PENDING'] },
          OR: [
            { paymentExpiresAt: { lte: cutoff } },
            { paymentExpiresAt: null, createdAt: { lte: legacyFallbackCutoff } },
          ],
        },
        select: { id: true },
        orderBy: { createdAt: 'asc' },
        take: SWEEPER_BATCH_SIZE,
      });

      for (const order of expiredParentOrders) {
        try {
          if (this.paymentContract) {
            const payCancel =
              await this.paymentContract.cancelPendingPaymentIfExists(
                order.id,
                'PAYMENT_EXPIRED',
              );
            if (payCancel.outcome === 'ALREADY_PAID') {
              this.logger.log(
                `[ReservationSweeper] Skipping ParentOrder=${order.id}: payment ALREADY_PAID at gateway`,
              );
              continue;
            }
          }

          const res =
            await this.parentOrderService.cancelUnpaidParentOrderFromPaymentEvent(
              order.id,
              'EXPIRED',
              'Batas waktu pembayaran telah berakhir (auto-expire)',
            );
          if (res.cancelled) {
            sweptParentOrders += 1;
          }
        } catch (err) {
          this.logger.error(
            `[ReservationSweeper] Failed sweeping ParentOrder=${order.id}: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }

      const expiredLegacyOrders = await this.prisma.order.findMany({
        where: {
          status: 'PENDING',
          paymentStatus: { in: ['UNPAID', 'PENDING'] },
          OR: [
            { paymentExpiresAt: { lte: cutoff } },
            { paymentExpiresAt: null, createdAt: { lte: legacyFallbackCutoff } },
          ],
        },
        select: { id: true },
        orderBy: { createdAt: 'asc' },
        take: SWEEPER_BATCH_SIZE,
      });

      for (const legacyOrder of expiredLegacyOrders) {
        try {
          if (this.paymentContract) {
            const payCancel =
              await this.paymentContract.cancelPendingPaymentIfExists(
                legacyOrder.id,
                'PAYMENT_EXPIRED',
              );
            if (payCancel.outcome === 'ALREADY_PAID') {
              continue;
            }
          }

          const res =
            await this.orderService.cancelUnpaidLegacyOrderFromPaymentEvent(
              legacyOrder.id,
              'EXPIRED',
              'Batas waktu pembayaran telah berakhir (auto-expire)',
            );
          if (res.cancelled) {
            sweptLegacyOrders += 1;
          }
        } catch (err) {
          this.logger.error(
            `[ReservationSweeper] Failed sweeping LegacyOrder=${legacyOrder.id}: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }

      const orphanResult =
        await this.productContract.sweepOrphanExpiredReservations(
          graceSeconds,
          SWEEPER_BATCH_SIZE,
        );
      sweptOrphans = orphanResult.sweptCount;

      if (sweptParentOrders > 0 || sweptLegacyOrders > 0 || sweptOrphans > 0) {
        this.logger.log(
          `[ReservationSweeper] Swept parentOrders=${sweptParentOrders}, legacyOrders=${sweptLegacyOrders}, orphanReservations=${sweptOrphans}`,
        );
      }
    } finally {
      if (redisClient) {
        await this.releaseLockSafe(redisClient, lockToken);
      }
    }

    return {
      sweptParentOrders,
      sweptLegacyOrders,
      sweptOrphans,
      skippedByLock: false,
    };
  }

  private async releaseLockSafe(redisClient: any, lockToken: string) {
    try {
      if (typeof redisClient.eval === 'function') {
        await redisClient.eval(RELEASE_LOCK_LUA, 1, SWEEPER_LOCK_KEY, lockToken);
      } else {
        const current = await redisClient.get(SWEEPER_LOCK_KEY);
        if (current === lockToken) {
          await redisClient.del(SWEEPER_LOCK_KEY);
        }
      }
    } catch {
      // Lock naturally expires after TTL
    }
  }

  private getRedisClientSafe() {
    try {
      const client = this.redis?.getClient?.();
      if (client && client.status === 'ready') {
        return client;
      }
    } catch {
      // Redis optional fallback
    }
    return null;
  }
}
