import { Injectable, Logger, Optional } from '@nestjs/common';
import type {
  ConfirmReservationResult,
  OrderStockReservationResult,
  ReleaseSubOrderStockCommand,
  ReserveOrderStockCommand,
  StockReservationFailure,
  StockReservationItem,
  StockReservationResult,
} from '../contract/product.contract.js';
import {
  canTransitionReservationStatus,
  computeProductTotalsFromItems,
  normalizeAndSortReservationItems,
  type NormalizedReservationItem,
  type StockReservationState,
} from '../domain/stock-reservation.policy.js';
import { ProductPrismaService } from '../repository/product-prisma.service.js';
import { ProductCatalogService } from './product-catalog.service.js';

class StockReservationRollbackError extends Error {
  constructor(public readonly failure: StockReservationFailure) {
    super(`Stock reservation rollback for product=${failure.productId}`);
  }
}

interface LockedReservationRow {
  id: string;
  orderId: string;
  status: StockReservationState;
  expiresAt: Date;
}

interface VariantKeyRequirement {
  productId: string;
  variantId: string;
  quantity: number;
}

@Injectable()
export class StockReservationService {
  private readonly logger = new Logger(StockReservationService.name);

  constructor(
    private readonly prisma: ProductPrismaService,
    @Optional() private readonly productCatalogService?: ProductCatalogService,
  ) {}

  /**
   * Reserves stock atomically for an order and persists an idempotent `StockReservation` ledger.
   * Guarantees `physicalStock = stock + reservedStock` remains constant on checkout.
   */
  async reserveForOrder(
    command: ReserveOrderStockCommand,
  ): Promise<OrderStockReservationResult> {
    const orderId = command.orderId?.trim();
    if (!orderId) {
      throw new Error('orderId is required for stock reservation');
    }

    const normalizedItems = normalizeAndSortReservationItems(command.items);
    if (normalizedItems.length === 0) {
      return { reserved: true, expiresAt: command.expiresAt };
    }

    const existing = await this.prisma.stockReservation.findUnique({
      where: { orderId },
      select: { id: true, status: true, expiresAt: true },
    });

    if (existing) {
      if (existing.status === 'ACTIVE') {
        return {
          reserved: true,
          reservationId: existing.id,
          expiresAt: existing.expiresAt,
          idempotentHit: true,
        };
      }
      return {
        reserved: false,
      };
    }

    const variantRequirements = this.aggregateVariantRequirements(normalizedItems);
    const productTotals = computeProductTotalsFromItems(normalizedItems);

    try {
      const created = await this.prisma.$transaction(async (tx) => {
        for (const vReq of variantRequirements) {
          const variantUpdated = await tx.productVariant.updateMany({
            where: {
              id: vReq.variantId,
              productId: vReq.productId,
              stock: { gte: vReq.quantity },
              product: { isActive: true, deletedAt: null },
            },
            data: {
              stock: { decrement: vReq.quantity },
              reservedStock: { increment: vReq.quantity },
            },
          });

          if (variantUpdated.count === 0) {
            const failure = await this.buildVariantFailureDetails(tx, vReq);
            throw new StockReservationRollbackError(failure);
          }
        }

        for (const pReq of productTotals) {
          const productUpdated = await tx.product.updateMany({
            where: {
              id: pReq.productId,
              isActive: true,
              deletedAt: null,
              stock: { gte: pReq.totalQuantity },
            },
            data: {
              stock: { decrement: pReq.totalQuantity },
              reservedStock: { increment: pReq.totalQuantity },
            },
          });

          if (productUpdated.count === 0) {
            const failure = await this.buildProductFailureDetails(
              tx,
              pReq.productId,
              pReq.totalQuantity,
            );
            throw new StockReservationRollbackError(failure);
          }
        }

        return tx.stockReservation.create({
          data: {
            orderId,
            orderType: command.orderType || 'PARENT_ORDER',
            userId: command.userId || null,
            status: 'ACTIVE',
            reason: command.reason || 'checkout',
            expiresAt: command.expiresAt,
            items: {
              create: normalizedItems.map((item) => ({
                subOrderId: item.subOrderId || null,
                productId: item.productId,
                variantId: item.variantId || null,
                quantity: item.quantity,
                releasedQty: 0,
              })),
            },
          },
          select: { id: true, expiresAt: true },
        });
      });

      this.productCatalogService?.invalidateCatalogCache();
      this.logger.log(
        `[STOCK_RESERVATION_ACTIVE] orderId=${orderId} reservationId=${created.id} items=${normalizedItems.length} expiresAt=${created.expiresAt.toISOString()}`,
      );

      return {
        reserved: true,
        reservationId: created.id,
        expiresAt: created.expiresAt,
      };
    } catch (error: any) {
      if (error instanceof StockReservationRollbackError) {
        this.logger.warn(
          `[STOCK_RESERVATION_REJECTED] orderId=${orderId} product=${error.failure.productId} variant=${error.failure.variantId || '-'} reason=${error.failure.reason} available=${error.failure.availableStock ?? '-'}`,
        );
        return {
          reserved: false,
          failedItem: error.failure,
        };
      }

      // Idempotent handling if two parallel threads raced past the initial findUnique check
      if (error?.code === 'P2002') {
        const raced = await this.prisma.stockReservation.findUnique({
          where: { orderId },
          select: { id: true, status: true, expiresAt: true },
        });
        if (raced?.status === 'ACTIVE') {
          return {
            reserved: true,
            reservationId: raced.id,
            expiresAt: raced.expiresAt,
            idempotentHit: true,
          };
        }
      }

      throw error;
    }
  }

  /**
   * Extends active reservation expiration (e.g. when `/payments/charge` issues a VA with longer SLA).
   */
  async extendReservation(
    orderId: string,
    newExpiresAt: Date,
  ): Promise<{ extended: boolean; expiresAt?: Date }> {
    const updated = await this.prisma.stockReservation.updateMany({
      where: {
        orderId,
        status: 'ACTIVE',
        expiresAt: { lt: newExpiresAt },
      },
      data: { expiresAt: newExpiresAt },
    });

    if (updated.count > 0) {
      this.logger.log(
        `[STOCK_RESERVATION_EXTENDED] orderId=${orderId} newExpiresAt=${newExpiresAt.toISOString()}`,
      );
      return { extended: true, expiresAt: newExpiresAt };
    }

    return { extended: false };
  }

  /**
   * Confirms an ACTIVE reservation upon payment settlement (`reservedStock -= qty`).
   * Idempotent: repeated calls when already CONFIRMED are safe no-ops.
   */
  async confirmReservation(orderId: string): Promise<ConfirmReservationResult> {
    const result = await this.prisma.$transaction(async (tx) => {
      const locked = await this.lockReservationForUpdate(tx, orderId);
      if (!locked) {
        return { confirmed: false, reason: 'RESERVATION_NOT_FOUND' };
      }

      if (locked.status === 'CONFIRMED') {
        return { confirmed: true, alreadyConfirmed: true, status: 'CONFIRMED' };
      }

      if (!canTransitionReservationStatus(locked.status, 'CONFIRMED') || locked.status !== 'ACTIVE') {
        return {
          confirmed: false,
          status: locked.status,
          reason: `INVALID_STATUS_${locked.status}`,
        };
      }

      const items = await tx.stockReservationItem.findMany({
        where: { reservationId: locked.id },
      });

      const unconfirmedItems: NormalizedReservationItem[] = items
        .map((item) => ({
          productId: item.productId,
          ...(item.variantId ? { variantId: item.variantId } : {}),
          quantity: Math.max(0, item.quantity - item.releasedQty),
        }))
        .filter((item) => item.quantity > 0);

      const variantReqs = this.aggregateVariantRequirements(unconfirmedItems);
      const productTotals = computeProductTotalsFromItems(unconfirmedItems);

      for (const vReq of variantReqs) {
        await this.decrementVariantReservedStockInTx(tx, vReq.variantId, vReq.productId, vReq.quantity);
      }
      for (const pReq of productTotals) {
        await this.decrementProductReservedStockInTx(tx, pReq.productId, pReq.totalQuantity);
      }

      await tx.stockReservation.update({
        where: { id: locked.id },
        data: {
          status: 'CONFIRMED',
          confirmedAt: new Date(),
        },
      });

      return { confirmed: true, status: 'CONFIRMED' };
    });

    if (result.confirmed && !result.alreadyConfirmed) {
      this.logger.log(`[STOCK_RESERVATION_CONFIRMED] orderId=${orderId}`);
    }

    return result;
  }

  /**
   * Late-Payment Safety Net (Option A):
   * When a `settlement` webhook arrives after the reservation EXPIRED, attempts an atomic
   * re-reservation directly against available `stock`. Rolls back cleanly if stock is sold out.
   */
  async tryReReserveAndConfirm(orderId: string): Promise<ConfirmReservationResult> {
    try {
      const result = await this.prisma.$transaction(async (tx) => {
        const locked = await this.lockReservationForUpdate(tx, orderId);
        if (!locked) {
          return { confirmed: false, reason: 'RESERVATION_NOT_FOUND' };
        }
        if (locked.status === 'CONFIRMED') {
          return { confirmed: true, alreadyConfirmed: true, status: 'CONFIRMED' };
        }
        if (locked.status !== 'EXPIRED') {
          return {
            confirmed: false,
            status: locked.status,
            reason: `INVALID_STATUS_${locked.status}`,
          };
        }

        const items = await tx.stockReservationItem.findMany({
          where: { reservationId: locked.id },
        });
        const itemsToReReserve = normalizeAndSortReservationItems(
          items.map((item) => ({
            subOrderId: item.subOrderId || undefined,
            productId: item.productId,
            variantId: item.variantId || undefined,
            quantity: item.quantity,
          })),
        );

        const variantReqs = this.aggregateVariantRequirements(itemsToReReserve);
        const productTotals = computeProductTotalsFromItems(itemsToReReserve);

        for (const vReq of variantReqs) {
          const updated = await tx.productVariant.updateMany({
            where: {
              id: vReq.variantId,
              productId: vReq.productId,
              stock: { gte: vReq.quantity },
              product: { isActive: true, deletedAt: null },
            },
            data: { stock: { decrement: vReq.quantity } },
          });
          if (updated.count === 0) {
            throw new StockReservationRollbackError({
              productId: vReq.productId,
              variantId: vReq.variantId,
              requestedQuantity: vReq.quantity,
              reason: 'VARIANT_INSUFFICIENT_STOCK',
            });
          }
        }

        for (const pReq of productTotals) {
          const updated = await tx.product.updateMany({
            where: {
              id: pReq.productId,
              isActive: true,
              deletedAt: null,
              stock: { gte: pReq.totalQuantity },
            },
            data: { stock: { decrement: pReq.totalQuantity } },
          });
          if (updated.count === 0) {
            throw new StockReservationRollbackError({
              productId: pReq.productId,
              requestedQuantity: pReq.totalQuantity,
              reason: 'INSUFFICIENT_STOCK',
            });
          }
        }

        await tx.stockReservationItem.updateMany({
          where: { reservationId: locked.id },
          data: { releasedQty: 0 },
        });

        await tx.stockReservation.update({
          where: { id: locked.id },
          data: {
            status: 'CONFIRMED',
            confirmedAt: new Date(),
            reason: 'late_payment_re_reserved',
          },
        });

        return { confirmed: true, status: 'CONFIRMED' };
      });

      if (result.confirmed && !result.alreadyConfirmed) {
        this.productCatalogService?.invalidateCatalogCache();
        this.logger.log(`[STOCK_RESERVATION_RE_RESERVED] orderId=${orderId}`);
      }

      return result;
    } catch (error) {
      if (error instanceof StockReservationRollbackError) {
        this.logger.warn(
          `[STOCK_RERESERVE_EXHAUSTED] orderId=${orderId} product=${error.failure.productId} variant=${error.failure.variantId || '-'}`,
        );
        return {
          confirmed: false,
          status: 'EXPIRED',
          reason: 'STOCK_EXHAUSTED_AFTER_EXPIRY',
        };
      }
      throw error;
    }
  }

  /**
   * Releases an ACTIVE reservation back into available `stock` (`stock += qty`, `reservedStock -= qty`).
   */
  async releaseReservation(
    orderId: string,
    targetStatus: 'RELEASED' | 'EXPIRED',
    reason = 'release',
  ): Promise<{ released: boolean; restoredItemCount: number }> {
    const result = await this.prisma.$transaction(async (tx) => {
      const locked = await this.lockReservationForUpdate(tx, orderId);
      if (!locked || locked.status !== 'ACTIVE') {
        return { released: false, restoredItemCount: 0 };
      }

      const items = await tx.stockReservationItem.findMany({
        where: { reservationId: locked.id },
      });

      const pendingItems: NormalizedReservationItem[] = items
        .map((item) => ({
          productId: item.productId,
          ...(item.variantId ? { variantId: item.variantId } : {}),
          quantity: Math.max(0, item.quantity - item.releasedQty),
        }))
        .filter((item) => item.quantity > 0);

      if (pendingItems.length > 0) {
        await this.restoreItemsInTx(tx, pendingItems, true);
      }

      for (const item of items) {
        if (item.releasedQty < item.quantity) {
          await tx.stockReservationItem.update({
            where: { id: item.id },
            data: { releasedQty: item.quantity },
          });
        }
      }

      await tx.stockReservation.update({
        where: { id: locked.id },
        data: {
          status: targetStatus,
          reason,
          releasedAt: new Date(),
        },
      });

      return { released: true, restoredItemCount: pendingItems.length };
    });

    if (result.released) {
      this.productCatalogService?.invalidateCatalogCache();
      this.logger.log(
        `[STOCK_RESERVATION_${targetStatus}] orderId=${orderId} reason=${reason} restored=${result.restoredItemCount}`,
      );
    }

    return result;
  }

  /**
   * Idempotently releases stock for a single cancelled SubOrder (multi-vendor partial cancel).
   * Handles both unpaid (`ACTIVE`: restores `stock` & decrements `reservedStock`) and
   * paid (`CONFIRMED`: restores `stock` only) reservations without double-restocking.
   */
  async releaseSubOrderStock(
    command: ReleaseSubOrderStockCommand,
  ): Promise<{ released: boolean; restoredItemCount: number }> {
    const result = await this.prisma.$transaction(async (tx) => {
      const locked = await this.lockReservationForUpdate(tx, command.orderId);
      if (!locked) {
        return { missingLedger: true as const, released: false, restoredItemCount: 0 };
      }

      if (locked.status === 'RELEASED' || locked.status === 'EXPIRED') {
        return { missingLedger: false as const, released: false, restoredItemCount: 0 };
      }

      const items = await tx.stockReservationItem.findMany({
        where: {
          reservationId: locked.id,
          subOrderId: command.subOrderId,
        },
      });

      const itemsToRestore: NormalizedReservationItem[] = [];
      for (const item of items) {
        const delta = Math.max(0, item.quantity - item.releasedQty);
        if (delta <= 0) continue;
        itemsToRestore.push({
          productId: item.productId,
          ...(item.variantId ? { variantId: item.variantId } : {}),
          quantity: delta,
        });
      }

      if (itemsToRestore.length === 0) {
        return { missingLedger: false as const, released: false, restoredItemCount: 0 };
      }

      const shouldDecrementReserved = locked.status === 'ACTIVE' && !command.isPaid;
      await this.restoreItemsInTx(tx, itemsToRestore, shouldDecrementReserved);

      for (const item of items) {
        if (item.releasedQty < item.quantity) {
          await tx.stockReservationItem.update({
            where: { id: item.id },
            data: { releasedQty: item.quantity },
          });
        }
      }

      if (locked.status === 'ACTIVE') {
        const allItems = await tx.stockReservationItem.findMany({
          where: { reservationId: locked.id },
          select: { quantity: true, releasedQty: true },
        });
        const hasPendingItems = allItems.some(
          (entry: { quantity: number; releasedQty: number }) =>
            entry.releasedQty < entry.quantity,
        );

        if (!hasPendingItems) {
          await tx.stockReservation.update({
            where: { id: locked.id },
            data: {
              status: 'RELEASED',
              reason: command.reason || 'suborder_cancelled',
              releasedAt: new Date(),
            },
          });
        }
      }

      return {
        missingLedger: false as const,
        released: true,
        restoredItemCount: itemsToRestore.length,
      };
    });

    if (result.missingLedger && command.fallbackItems && command.fallbackItems.length > 0) {
      await this.releaseStockAtomic(command.fallbackItems, command.reason || 'legacy_suborder_cancelled');
      return { released: true, restoredItemCount: command.fallbackItems.length };
    }

    if (result.released) {
      this.productCatalogService?.invalidateCatalogCache();
      this.logger.log(
        `[SUBORDER_STOCK_RELEASED] orderId=${command.orderId} subOrderId=${command.subOrderId} isPaid=${command.isPaid} restored=${result.restoredItemCount}`,
      );
    }

    return { released: result.released, restoredItemCount: result.restoredItemCount };
  }

  /**
   * Safety net for orphan reservations left ACTIVE if the order service crashed mid-Saga.
   */
  async sweepOrphanExpiredReservations(
    graceSeconds = 60,
    limit = 50,
  ): Promise<{ sweptCount: number }> {
    const safeGrace = Math.max(0, Math.floor(graceSeconds));
    const safeLimit = Math.max(1, Math.min(limit, 200));
    const cutoff = new Date(Date.now() - safeGrace * 1000);

    const expired = await this.prisma.stockReservation.findMany({
      where: {
        status: 'ACTIVE',
        expiresAt: { lte: cutoff },
      },
      select: { orderId: true },
      orderBy: { expiresAt: 'asc' },
      take: safeLimit,
    });

    let sweptCount = 0;
    for (const row of expired) {
      const res = await this.releaseReservation(
        row.orderId,
        'EXPIRED',
        'orphan_reservation_sweeper',
      );
      if (res.released) {
        sweptCount += 1;
      }
    }

    if (sweptCount > 0) {
      this.logger.warn(
        `[ORPHAN_RESERVATION_SWEPT] count=${sweptCount} cutoff=${cutoff.toISOString()}`,
      );
    }

    return { sweptCount };
  }

  /**
   * Backward-compatible wrapper for callers without an `orderId` ledger key.
   */
  async reserveStockAtomic(
    items: StockReservationItem[],
    reason = 'checkout',
  ): Promise<StockReservationResult> {
    const normalized = normalizeAndSortReservationItems(items);
    if (normalized.length === 0) {
      return { reserved: true };
    }

    const variantReqs = this.aggregateVariantRequirements(normalized);
    const productTotals = computeProductTotalsFromItems(normalized);

    try {
      await this.prisma.$transaction(async (tx) => {
        for (const vReq of variantReqs) {
          const variantUpdated = await tx.productVariant.updateMany({
            where: {
              id: vReq.variantId,
              productId: vReq.productId,
              stock: { gte: vReq.quantity },
              product: { isActive: true, deletedAt: null },
            },
            data: { stock: { decrement: vReq.quantity } },
          });

          if (variantUpdated.count === 0) {
            throw new StockReservationRollbackError(
              await this.buildVariantFailureDetails(tx, vReq),
            );
          }
        }

        for (const pReq of productTotals) {
          const productUpdated = await tx.product.updateMany({
            where: {
              id: pReq.productId,
              isActive: true,
              deletedAt: null,
              stock: { gte: pReq.totalQuantity },
            },
            data: { stock: { decrement: pReq.totalQuantity } },
          });

          if (productUpdated.count === 0) {
            throw new StockReservationRollbackError(
              await this.buildProductFailureDetails(tx, pReq.productId, pReq.totalQuantity),
            );
          }
        }
      });

      this.productCatalogService?.invalidateCatalogCache();
      this.logger.log(`[STOCK_RESERVED] reason=${reason} items=${normalized.length}`);
      return { reserved: true };
    } catch (error) {
      if (error instanceof StockReservationRollbackError) {
        this.logger.warn(
          `[STOCK_RESERVATION_REJECTED] reason=${reason} product=${error.failure.productId} variant=${error.failure.variantId || '-'} code=${error.failure.reason}`,
        );
        return {
          reserved: false,
          failedItem: error.failure,
        };
      }
      throw error;
    }
  }

  /**
   * Backward-compatible atomic release wrapper for legacy orders without a `StockReservation` row.
   */
  async releaseStockAtomic(
    items: StockReservationItem[],
    reason = 'release',
  ): Promise<void> {
    const normalized = normalizeAndSortReservationItems(items);
    if (normalized.length === 0) {
      return;
    }

    await this.prisma.$transaction(async (tx) => {
      await this.restoreItemsInTx(tx, normalized, false);
    });

    this.productCatalogService?.invalidateCatalogCache();
    this.logger.log(`[STOCK_RELEASED] reason=${reason} items=${normalized.length}`);
  }

  private async lockReservationForUpdate(
    tx: any,
    orderId: string,
  ): Promise<LockedReservationRow | null> {
    if (typeof tx.$queryRaw === 'function') {
      const rows = (await tx.$queryRaw`
        SELECT id, "orderId", status, "expiresAt"
        FROM stock_reservations
        WHERE "orderId" = ${orderId}
        FOR UPDATE
      `) as LockedReservationRow[];
      if (Array.isArray(rows) && rows.length > 0) {
        return rows[0];
      }
      if (Array.isArray(rows)) {
        return null;
      }
    }

    const fallback = await tx.stockReservation.findUnique({
      where: { orderId },
      select: { id: true, orderId: true, status: true, expiresAt: true },
    });
    return fallback || null;
  }

  private aggregateVariantRequirements(
    items: readonly NormalizedReservationItem[],
  ): VariantKeyRequirement[] {
    const map = new Map<string, VariantKeyRequirement>();

    for (const item of items) {
      if (!item.variantId) continue;
      const key = `${item.productId}\u0000${item.variantId}`;
      const existing = map.get(key);
      if (existing) {
        existing.quantity += item.quantity;
      } else {
        map.set(key, {
          productId: item.productId,
          variantId: item.variantId,
          quantity: item.quantity,
        });
      }
    }

    return Array.from(map.values()).sort((a, b) => {
      const byProd = a.productId.localeCompare(b.productId);
      if (byProd !== 0) return byProd;
      return a.variantId.localeCompare(b.variantId);
    });
  }

  private async buildVariantFailureDetails(
    tx: any,
    req: VariantKeyRequirement,
  ): Promise<StockReservationFailure> {
    if (typeof tx.product?.findUnique !== 'function') {
      return {
        productId: req.productId,
        variantId: req.variantId,
        requestedQuantity: req.quantity,
        reason: 'VARIANT_INSUFFICIENT_STOCK',
      };
    }

    const product = await tx.product.findUnique({
      where: { id: req.productId },
      select: {
        name: true,
        stock: true,
        isActive: true,
        deletedAt: true,
        variants: {
          where: { id: req.variantId },
          select: { id: true, name: true, color: true, size: true, stock: true },
        },
      },
    });

    const variant = Array.isArray(product?.variants) ? product.variants[0] : undefined;
    const productActive = Boolean(product && product.isActive && !product.deletedAt);
    const variantAvailable = Boolean(productActive && variant);
    const availableStock = variantAvailable
      ? Math.max(0, Math.min(Number(product.stock) || 0, Number(variant.stock) || 0))
      : 0;
    const variantName =
      variant?.name ||
      [variant?.color, variant?.size].filter(Boolean).join(', ') ||
      undefined;

    return {
      productId: req.productId,
      productName: product?.name,
      variantId: req.variantId,
      ...(variantName ? { variantName } : {}),
      requestedQuantity: req.quantity,
      availableStock,
      reason: variantAvailable ? 'VARIANT_INSUFFICIENT_STOCK' : 'PRODUCT_UNAVAILABLE',
    };
  }

  private async buildProductFailureDetails(
    tx: any,
    productId: string,
    requestedQuantity: number,
  ): Promise<StockReservationFailure> {
    const product =
      typeof tx.product?.findUnique === 'function'
        ? await tx.product.findUnique({
            where: { id: productId },
            select: { name: true, stock: true, isActive: true, deletedAt: true },
          })
        : typeof tx.product?.findFirst === 'function'
          ? await tx.product.findFirst({
              where: { id: productId, isActive: true, deletedAt: null },
              select: { id: true, name: true, stock: true, isActive: true, deletedAt: true },
            })
          : null;

    const isAvailable = Boolean(
      product && (product.isActive === undefined || (product.isActive && !product.deletedAt)),
    );
    return {
      productId,
      ...(product?.name ? { productName: product.name } : {}),
      requestedQuantity,
      availableStock: isAvailable && typeof product?.stock === 'number'
        ? Math.max(0, Number(product.stock))
        : undefined,
      reason: isAvailable ? 'INSUFFICIENT_STOCK' : 'PRODUCT_UNAVAILABLE',
    };
  }

  private async restoreItemsInTx(
    tx: any,
    items: readonly NormalizedReservationItem[],
    decrementReservedStock: boolean,
  ): Promise<void> {
    const variantReqs = this.aggregateVariantRequirements(items);
    const productTotals = computeProductTotalsFromItems(items);

    for (const vReq of variantReqs) {
      if (decrementReservedStock) {
        const decremented = await tx.productVariant.updateMany({
          where: {
            id: vReq.variantId,
            productId: vReq.productId,
            reservedStock: { gte: vReq.quantity },
          },
          data: {
            stock: { increment: vReq.quantity },
            reservedStock: { decrement: vReq.quantity },
          },
        });
        if (decremented.count === 0) {
          this.logger.warn(
            `[STOCK_CLAMP_VARIANT] variantId=${vReq.variantId} reservedStock < ${vReq.quantity}; clamping reservedStock to 0.`,
          );
          await tx.productVariant.updateMany({
            where: { id: vReq.variantId, productId: vReq.productId },
            data: {
              stock: { increment: vReq.quantity },
              reservedStock: 0,
            },
          });
        }
      } else {
        await tx.productVariant.updateMany({
          where: { id: vReq.variantId, productId: vReq.productId },
          data: { stock: { increment: vReq.quantity } },
        });
      }
    }

    for (const pReq of productTotals) {
      if (decrementReservedStock) {
        const decremented = await tx.product.updateMany({
          where: {
            id: pReq.productId,
            reservedStock: { gte: pReq.totalQuantity },
          },
          data: {
            stock: { increment: pReq.totalQuantity },
            reservedStock: { decrement: pReq.totalQuantity },
          },
        });
        if (decremented.count === 0) {
          this.logger.warn(
            `[STOCK_CLAMP_PRODUCT] productId=${pReq.productId} reservedStock < ${pReq.totalQuantity}; clamping reservedStock to 0.`,
          );
          await tx.product.updateMany({
            where: { id: pReq.productId },
            data: {
              stock: { increment: pReq.totalQuantity },
              reservedStock: 0,
            },
          });
        }
      } else {
        await tx.product.updateMany({
          where: { id: pReq.productId },
          data: { stock: { increment: pReq.totalQuantity } },
        });
      }
    }
  }

  private async decrementProductReservedStockInTx(
    tx: any,
    productId: string,
    qty: number,
  ): Promise<void> {
    const updated = await tx.product.updateMany({
      where: { id: productId, reservedStock: { gte: qty } },
      data: { reservedStock: { decrement: qty } },
    });
    if (updated.count === 0) {
      this.logger.warn(
        `[CONFIRM_CLAMP_PRODUCT] productId=${productId} reservedStock < ${qty}; clamping reservedStock to 0.`,
      );
      await tx.product.updateMany({
        where: { id: productId },
        data: { reservedStock: 0 },
      });
    }
  }

  private async decrementVariantReservedStockInTx(
    tx: any,
    variantId: string,
    productId: string,
    qty: number,
  ): Promise<void> {
    const updated = await tx.productVariant.updateMany({
      where: { id: variantId, productId, reservedStock: { gte: qty } },
      data: { reservedStock: { decrement: qty } },
    });
    if (updated.count === 0) {
      this.logger.warn(
        `[CONFIRM_CLAMP_VARIANT] variantId=${variantId} reservedStock < ${qty}; clamping reservedStock to 0.`,
      );
      await tx.productVariant.updateMany({
        where: { id: variantId, productId },
        data: { reservedStock: 0 },
      });
    }
  }
}
