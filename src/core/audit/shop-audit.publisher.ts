import { Injectable, Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import type { ActorContext } from '../decorators/current-actor.decorator.js';

export type ActivityLogCategory =
  | 'PRODUCT'
  | 'PROMOTION'
  | 'ORDER'
  | 'STAFF'
  | 'SHOP'
  | 'FINANCE';

export interface ShopActivityEventPayload {
  shopId: string;
  actor: ActorContext;
  category: ActivityLogCategory;
  action: string;
  targetType?: string;
  targetId?: string;
  targetLabel?: string;
  targetName?: string;
  summary?: string;
  changes?: {
    before?: Record<string, any> | null;
    after?: Record<string, any> | null;
  } | Record<string, any> | null;
  diff?: Record<string, any> | null;
  timestamp?: string;
}

@Injectable()
export class ShopAuditPublisher {
  private readonly logger = new Logger(ShopAuditPublisher.name);

  constructor(private readonly eventEmitter: EventEmitter2) {}

  /**
   * Helper untuk menghitung perbedaan antara state sebelum dan sesudah mutasi.
   * Hanya menyimpan field yang nilainya benar-benar berubah.
   */
  public computeDiff(
    before: Record<string, any> | null | undefined,
    after: Record<string, any> | null | undefined,
    watchedKeys?: string[],
  ): { before: Record<string, any>; after: Record<string, any> } | null {
    if (!before && !after) return null;
    if (!before && after) return { before: {}, after };
    if (before && !after) return { before, after: {} };

    const keys = watchedKeys || Array.from(new Set([...Object.keys(before!), ...Object.keys(after!)]));
    const diffBefore: Record<string, any> = {};
    const diffAfter: Record<string, any> = {};
    let hasChanges = false;

    for (const key of keys) {
      const valBefore = before![key];
      const valAfter = after![key];

      if (JSON.stringify(valBefore) !== JSON.stringify(valAfter)) {
        diffBefore[key] = valBefore;
        diffAfter[key] = valAfter;
        hasChanges = true;
      }
    }

    return hasChanges ? { before: diffBefore, after: diffAfter } : null;
  }

  /**
   * Memancarkan event audit log secara asinkron (non-blocking).
   */
  public emit(payload: ShopActivityEventPayload): void {
    if (!payload.shopId) {
      this.logger.warn(`Skipping audit event for action=${payload.action}: shopId is missing`);
      return;
    }

    try {
      this.eventEmitter.emit('vendor.activity.logged', {
        ...payload,
        timestamp: payload.timestamp || new Date().toISOString(),
      });
    } catch (err: any) {
      this.logger.error(`Failed to emit audit event ${payload.action}: ${err?.message}`);
    }
  }
}
