import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { VendorPrismaService } from '../repository/vendor-prisma.service.js';
import type { ShopActivityEventPayload } from '../../../core/audit/shop-audit.publisher.js';

@Injectable()
export class ShopActivityAuditListener {
  private readonly logger = new Logger(ShopActivityAuditListener.name);

  constructor(private readonly prisma: VendorPrismaService) {}

  @OnEvent('vendor.activity.logged', { async: true })
  async handleActivityLogged(payload: ShopActivityEventPayload): Promise<void> {
    try {
      const {
        shopId,
        actor,
        category,
        action,
        targetType,
        targetId,
        targetLabel,
        targetName,
        changes,
        diff,
      } = payload;

      if (!shopId) {
        return;
      }

      const resolvedTargetLabel = targetLabel || targetName || null;
      const resolvedChanges = changes ?? diff ?? undefined;

      await this.prisma.shopActivityLog.create({
        data: {
          shopId,
          actorUserId: actor.userId || 'system',
          actorNameSnapshot: actor.name || 'System',
          actorEmailSnapshot: actor.email || 'system@larisin.com',
          actorRoleSnapshot: actor.roleName || 'System',
          category: category as any,
          action,
          targetType: targetType || null,
          targetId: targetId || null,
          targetLabel: resolvedTargetLabel,
          changes: resolvedChanges ? (resolvedChanges as any) : undefined,
          ipAddress: actor.ipAddress || null,
          userAgent: actor.userAgent || null,
          traceId: actor.traceId || null,
        },
      });

      this.logger.log(
        `[SHOP_AUDIT] shop=${shopId} action=${action} actor=${actor.email} target=${targetType}:${targetId || '-'}`,
      );
    } catch (err: any) {
      this.logger.error(
        `Failed to persist shop activity log for action=${payload?.action}: ${err?.message}`,
        err?.stack,
      );
    }
  }
}
