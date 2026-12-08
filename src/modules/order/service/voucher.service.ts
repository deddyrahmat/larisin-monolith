import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  Prisma,
  VoucherDiscountType,
  VoucherMinPurchaseBasis,
  VoucherScopeType,
  VoucherVisibility,
} from '@prisma/client-order';
import { Decimal } from 'decimal.js';
import { OrderPrismaService } from '../repository/order-prisma.service.js';
import { PRODUCT_CONTRACT } from '../../product-catalog/contract/product.contract.js';
import type {
  CategorySummaryWithDescendants,
  IProductContract,
} from '../../product-catalog/contract/product.contract.js';
import type { ActorContext } from '../../../core/decorators/current-actor.decorator.js';
import {
  BadRequestAppException,
  ConflictAppException,
  NotFoundAppException,
} from '../../../core/exceptions/app.exception.js';
import { ErrorCode } from '../../../core/exceptions/error-codes.js';
import { createPaginationMeta } from '../../../core/utils/pagination.js';
import {
  AdminVoucherQueryDto,
  CreateVoucherDto,
  PublicVoucherQueryDto,
  UpdateVoucherDto,
  ValidateVoucherDto,
} from '../dto/voucher.dto.js';
import {
  buildVoucherTermsSummary,
  computeVoucherDerivedStatus,
  evaluateVoucherDeletePolicy,
  evaluateVoucherUpdatePolicy,
  validateVoucherFinancialGuardrails,
  validateVoucherSchedule,
  type VoucherDiscountTypeValue,
  type VoucherMinPurchaseBasisValue,
  type VoucherScopeTypeValue,
  type VoucherVisibilityValue,
} from '../domain/voucher-lifecycle.policy.js';
import {
  evaluateVoucherEligibility,
  type VoucherEvaluationCartItem,
} from '../domain/voucher-eligibility.policy.js';
import {
  allocateVoucherDiscountProrata,
  type ProrataAllocationItemInput,
} from '../domain/voucher-allocation.policy.js';
import {
  presentVoucher,
  type PresentedVoucher,
} from '../presenter/voucher.presenter.js';

export interface AdminVoucherSummary {
  statusCounts: {
    all: number;
    active: number;
    upcoming: number;
    paused: number;
    exhausted: number;
    expired: number;
    ended: number;
  };
  publicCount: number;
  privateCount: number;
  totalQuota: number;
  totalClaimed: number;
  totalUsed: number;
  activeMaxSubsidyExposure: number;
}

interface RawSummaryRow {
  all_count: number;
  active_count: number;
  upcoming_count: number;
  paused_count: number;
  exhausted_count: number;
  expired_count: number;
  ended_count: number;
  public_count: number;
  private_count: number;
  total_quota: number;
  total_claimed: number;
  total_used: number;
  active_max_subsidy_exposure: string | number | null;
}

interface LockedVoucherRow {
  id: string;
  name: string;
  code: string;
  description: string;
  discountType: string;
  discountAmount: string | number;
  discountPercent: number | null;
  maxDiscountAmount: string | number | null;
  minPurchase: string | number;
  minPurchaseBasis: string;
  quota: number;
  claimQuota: number | null;
  claimedCount: number;
  usedCount: number;
  maxUsagePerUser: number;
  visibility: string;
  scopeType: string;
  targetCategoryIds: string[];
  isActive: boolean;
  startsAt: Date;
  expiresAt: Date;
  endedAt: Date | null;
  endedByUserId: string | null;
  deletedAt: Date | null;
  createdByUserId: string | null;
  createdByName: string | null;
  updatedByUserId: string | null;
  updatedByName: string | null;
  createdAt: Date;
  updatedAt: Date;
}

function mapDomainErrorToException(
  errorCode: string | undefined,
  message: string | undefined,
  details?: Record<string, unknown>,
): Error {
  const safeMessage = message || 'Ketentuan voucher tidak valid.';
  switch (errorCode) {
    case 'VOUCHER_FIELD_LOCKED':
      return new ConflictAppException(safeMessage, ErrorCode.VOUCHER_FIELD_LOCKED, details);
    case 'VOUCHER_CANNOT_DELETE_CLAIMED':
      return new ConflictAppException(
        safeMessage,
        ErrorCode.VOUCHER_CANNOT_DELETE_CLAIMED,
        details,
      );
    case 'VOUCHER_ALREADY_ENDED':
      return new ConflictAppException(safeMessage, ErrorCode.VOUCHER_ALREADY_ENDED, details);
    case 'VOUCHER_QUOTA_BELOW_CLAIMED':
      return new BadRequestAppException(
        safeMessage,
        ErrorCode.VOUCHER_QUOTA_BELOW_CLAIMED,
        details,
      );
    case 'VOUCHER_QUOTA_BELOW_USED':
      return new BadRequestAppException(
        safeMessage,
        ErrorCode.VOUCHER_QUOTA_BELOW_USED,
        details,
      );
    case 'VOUCHER_CLAIM_QUOTA_BELOW_REDEEM':
      return new BadRequestAppException(
        safeMessage,
        ErrorCode.VOUCHER_CLAIM_QUOTA_BELOW_REDEEM,
        details,
      );
    case 'VOUCHER_INVALID_SCHEDULE':
      return new BadRequestAppException(safeMessage, ErrorCode.VOUCHER_INVALID_SCHEDULE, details);
    case 'VOUCHER_INVALID_CATEGORIES':
      return new BadRequestAppException(
        safeMessage,
        ErrorCode.VOUCHER_INVALID_CATEGORIES,
        details,
      );
    case 'VOUCHER_INVALID_DISCOUNT_CONFIG':
    default:
      return new BadRequestAppException(
        safeMessage,
        ErrorCode.VOUCHER_INVALID_DISCOUNT_CONFIG,
        details,
      );
  }
}

function formatWibDate(date: Date): string {
  return new Intl.DateTimeFormat('id-ID', {
    timeZone: 'Asia/Jakarta',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

@Injectable()
export class VoucherService {
  private readonly logger = new Logger(VoucherService.name);

  constructor(
    private readonly prisma: OrderPrismaService,
    @Inject(PRODUCT_CONTRACT) private readonly productContract: IProductContract,
  ) {}

  // =========================================================================
  // Shared Helpers
  // =========================================================================

  private async hydrateCategoriesForVouchers(
    vouchers: ReadonlyArray<{ targetCategoryIds?: string[] | null }>,
  ): Promise<Map<string, CategorySummaryWithDescendants>> {
    const allCategoryIds: string[] = [];
    for (const v of vouchers) {
      if (Array.isArray(v.targetCategoryIds)) {
        for (const id of v.targetCategoryIds) {
          if (id) allCategoryIds.push(id);
        }
      }
    }
    if (allCategoryIds.length === 0) {
      return new Map();
    }
    try {
      return await this.productContract.getCategoriesByIds(allCategoryIds);
    } catch (error) {
      this.logger.warn(
        `Failed to hydrate voucher categories from PRODUCT_CONTRACT: ${error instanceof Error ? error.message : String(error)}`,
      );
      return new Map();
    }
  }

  private async validateTargetCategoriesExist(
    scopeType: VoucherScopeTypeValue,
    targetCategoryIds: string[],
  ): Promise<Map<string, CategorySummaryWithDescendants>> {
    if (scopeType !== 'CATEGORY') {
      return new Map();
    }
    const uniqueIds = Array.from(new Set(targetCategoryIds.map((id) => id.trim()).filter(Boolean)));
    if (uniqueIds.length === 0) {
      throw new BadRequestAppException(
        'Pilih minimal satu kategori produk yang valid untuk voucher ini.',
        ErrorCode.VOUCHER_INVALID_CATEGORIES,
      );
    }

    const categoryMap = await this.productContract.getCategoriesByIds(uniqueIds);
    const missingIds = uniqueIds.filter((id) => !categoryMap.has(id));
    if (missingIds.length > 0) {
      throw new BadRequestAppException(
        'Satu atau lebih kategori yang dipilih tidak ditemukan di katalog.',
        ErrorCode.VOUCHER_INVALID_CATEGORIES,
        { missingCategoryIds: missingIds },
      );
    }
    return categoryMap;
  }

  private expandAllowedCategories(
    targetCategoryIds: readonly string[],
    categoryMap: ReadonlyMap<string, CategorySummaryWithDescendants>,
  ): { allowedIds: Set<string>; categoryNames: string[] } {
    const allowedIds = new Set<string>();
    const categoryNames: string[] = [];

    for (const id of targetCategoryIds) {
      allowedIds.add(id);
      const summary = categoryMap.get(id);
      if (summary) {
        categoryNames.push(summary.name);
        for (const descId of summary.descendantIds) {
          allowedIds.add(descId);
        }
      }
    }

    return { allowedIds, categoryNames };
  }

  private async computeAdminSummary(now: Date): Promise<AdminVoucherSummary> {
    // AUDIT-05: Single-Pass PostgreSQL Aggregation (< 3ms across entire vouchers table)
    const rows = await this.prisma.$queryRaw<RawSummaryRow[]>`
      SELECT
        COUNT(*)::int AS all_count,
        COUNT(*) FILTER (
          WHERE "endedAt" IS NULL
            AND "isActive" = true
            AND "startsAt" <= ${now}
            AND "expiresAt" > ${now}
            AND "usedCount" < "quota"
        )::int AS active_count,
        COUNT(*) FILTER (
          WHERE "endedAt" IS NULL
            AND "isActive" = true
            AND "startsAt" > ${now}
            AND "expiresAt" > ${now}
        )::int AS upcoming_count,
        COUNT(*) FILTER (
          WHERE "endedAt" IS NULL
            AND "isActive" = false
            AND "expiresAt" > ${now}
        )::int AS paused_count,
        COUNT(*) FILTER (
          WHERE "endedAt" IS NULL
            AND "isActive" = true
            AND "startsAt" <= ${now}
            AND "expiresAt" > ${now}
            AND "usedCount" >= "quota"
        )::int AS exhausted_count,
        COUNT(*) FILTER (
          WHERE "endedAt" IS NULL
            AND "expiresAt" <= ${now}
        )::int AS expired_count,
        COUNT(*) FILTER (
          WHERE "endedAt" IS NOT NULL
        )::int AS ended_count,
        COUNT(*) FILTER (WHERE "visibility" = 'PUBLIC')::int AS public_count,
        COUNT(*) FILTER (WHERE "visibility" = 'PRIVATE')::int AS private_count,
        COALESCE(SUM("quota"), 0)::int AS total_quota,
        COALESCE(SUM("claimedCount"), 0)::int AS total_claimed,
        COALESCE(SUM("usedCount"), 0)::int AS total_used,
        COALESCE(
          SUM(
            CASE
              WHEN "endedAt" IS NULL
                AND "isActive" = true
                AND "startsAt" <= ${now}
                AND "expiresAt" > ${now}
                AND "usedCount" < "quota"
              THEN
                CASE
                  WHEN "discountType" = 'PERCENTAGE' THEN COALESCE("maxDiscountAmount", 0) * "quota"
                  ELSE COALESCE("discountAmount", 0) * "quota"
                END
              ELSE 0
            END
          ),
          0
        ) AS active_max_subsidy_exposure
      FROM vouchers
      WHERE "deletedAt" IS NULL
    `;

    const r = rows[0];
    return {
      statusCounts: {
        all: Number(r?.all_count || 0),
        active: Number(r?.active_count || 0),
        upcoming: Number(r?.upcoming_count || 0),
        paused: Number(r?.paused_count || 0),
        exhausted: Number(r?.exhausted_count || 0),
        expired: Number(r?.expired_count || 0),
        ended: Number(r?.ended_count || 0),
      },
      publicCount: Number(r?.public_count || 0),
      privateCount: Number(r?.private_count || 0),
      totalQuota: Number(r?.total_quota || 0),
      totalClaimed: Number(r?.total_claimed || 0),
      totalUsed: Number(r?.total_used || 0),
      activeMaxSubsidyExposure: Number(r?.active_max_subsidy_exposure || 0),
    };
  }

  private async resolveQuotaFilteredIds(
    mode: 'active' | 'exhausted',
    now: Date,
  ): Promise<string[]> {
    const rows =
      mode === 'exhausted'
        ? await this.prisma.$queryRaw<Array<{ id: string }>>`
            SELECT id FROM vouchers
            WHERE "deletedAt" IS NULL
              AND "endedAt" IS NULL
              AND "isActive" = true
              AND "startsAt" <= ${now}
              AND "expiresAt" > ${now}
              AND "usedCount" >= "quota"
          `
        : await this.prisma.$queryRaw<Array<{ id: string }>>`
            SELECT id FROM vouchers
            WHERE "deletedAt" IS NULL
              AND "endedAt" IS NULL
              AND "isActive" = true
              AND "startsAt" <= ${now}
              AND "expiresAt" > ${now}
              AND "usedCount" < "quota"
          `;
    return rows.map((row) => row.id);
  }

  // =========================================================================
  // Admin Operations (AdminVoucherController — isGlobalOnly: true)
  // =========================================================================

  async getAdminVouchers(query: AdminVoucherQueryDto) {
    const now = new Date();
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 10));
    const skip = (page - 1) * limit;

    const where: Prisma.VoucherWhereInput = {
      deletedAt: null,
    };

    if (query.search) {
      where.OR = [
        { code: { contains: query.search, mode: 'insensitive' } },
        { name: { contains: query.search, mode: 'insensitive' } },
        { description: { contains: query.search, mode: 'insensitive' } },
      ];
    }

    if (query.discountType) {
      where.discountType = query.discountType as VoucherDiscountType;
    }

    if (query.visibility) {
      where.visibility = query.visibility as VoucherVisibility;
    }

    if (query.scopeType) {
      where.scopeType = query.scopeType as VoucherScopeType;
    }

    const status = query.status || 'all';
    if (status === 'ended') {
      where.endedAt = { not: null };
    } else if (status === 'expired') {
      where.endedAt = null;
      where.expiresAt = { lte: now };
    } else if (status === 'paused') {
      where.endedAt = null;
      where.isActive = false;
      where.expiresAt = { gt: now };
    } else if (status === 'upcoming') {
      where.endedAt = null;
      where.isActive = true;
      where.startsAt = { gt: now };
      where.expiresAt = { gt: now };
    } else if (status === 'active' || status === 'exhausted') {
      const matchingIds = await this.resolveQuotaFilteredIds(status, now);
      where.id = { in: matchingIds };
    }

    const allowedSortColumns = new Set([
      'createdAt',
      'expiresAt',
      'startsAt',
      'code',
      'name',
      'discountAmount',
      'minPurchase',
      'quota',
      'claimedCount',
      'usedCount',
    ]);
    const sortBy = query.sortBy && allowedSortColumns.has(query.sortBy) ? query.sortBy : 'createdAt';
    const sortOrder: 'asc' | 'desc' = query.sortOrder === 'asc' ? 'asc' : 'desc';

    const [vouchers, total, summary] = await Promise.all([
      this.prisma.voucher.findMany({
        where,
        skip,
        take: limit,
        orderBy: [{ [sortBy]: sortOrder }, { id: 'desc' }],
      }),
      this.prisma.voucher.count({ where }),
      this.computeAdminSummary(now),
    ]);

    const categoryMap = await this.hydrateCategoriesForVouchers(vouchers);
    const data = vouchers.map((v) =>
      presentVoucher(v, { audience: 'ADMIN', categoryMap, now }),
    );

    return {
      data,
      meta: createPaginationMeta(total, page, limit),
      summary,
    };
  }

  async getAdminVoucherById(id: string): Promise<PresentedVoucher> {
    const voucher = await this.prisma.voucher.findFirst({
      where: { id, deletedAt: null },
    });
    if (!voucher) {
      throw new NotFoundAppException(
        'Voucher tidak ditemukan atau sudah tidak berlaku.',
        ErrorCode.VOUCHER_NOT_FOUND,
        { voucherId: id },
      );
    }
    const categoryMap = await this.hydrateCategoriesForVouchers([voucher]);
    return presentVoucher(voucher, { audience: 'ADMIN', categoryMap });
  }

  async createVoucher(dto: CreateVoucherDto, actor: ActorContext): Promise<PresentedVoucher> {
    const now = new Date();
    const code = dto.code.trim().toUpperCase();
    const name = dto.name?.trim() || `Promo ${code}`;
    const discountType: VoucherDiscountTypeValue = dto.discountType || 'FIXED_AMOUNT';
    const visibility: VoucherVisibilityValue = dto.visibility || 'PUBLIC';
    const scopeType: VoucherScopeTypeValue = dto.scopeType || 'ALL_PRODUCTS';
    const targetCategoryIds =
      scopeType === 'CATEGORY'
        ? Array.from(new Set((dto.targetCategoryIds || []).map((id) => id.trim()).filter(Boolean)))
        : [];

    const discountAmount = discountType === 'PERCENTAGE' ? 0 : Number(dto.discountAmount ?? 0);
    const discountPercent =
      discountType === 'PERCENTAGE' ? (dto.discountPercent ?? null) : null;
    const maxDiscountAmount =
      discountType === 'PERCENTAGE' && dto.maxDiscountAmount != null
        ? Number(dto.maxDiscountAmount)
        : null;
    const minPurchase = Number(dto.minPurchase ?? 0);
    const minPurchaseBasis: VoucherMinPurchaseBasisValue =
      scopeType === 'CATEGORY' && dto.minPurchaseBasis === 'CART_TOTAL'
        ? 'CART_TOTAL'
        : 'ELIGIBLE_ITEMS';
    const quota = Number(dto.quota ?? 100);
    const claimQuota =
      dto.claimQuota === undefined || dto.claimQuota === null ? null : Number(dto.claimQuota);
    const startsAt = dto.startsAt ? new Date(dto.startsAt) : now;
    const expiresAt = dto.expiresAt
      ? new Date(dto.expiresAt)
      : new Date(startsAt.getTime() + 30 * 24 * 60 * 60 * 1000);

    const scheduleCheck = validateVoucherSchedule(startsAt, expiresAt, now, 'CREATE');
    if (!scheduleCheck.allowed) {
      throw mapDomainErrorToException(
        scheduleCheck.errorCode,
        scheduleCheck.message,
        scheduleCheck.details,
      );
    }

    const financialCheck = validateVoucherFinancialGuardrails({
      discountType,
      discountAmount,
      discountPercent,
      maxDiscountAmount,
      minPurchase,
      minPurchaseBasis,
      quota,
      claimQuota,
      scopeType,
      targetCategoryIds,
    });
    if (!financialCheck.allowed) {
      throw mapDomainErrorToException(
        financialCheck.errorCode,
        financialCheck.message,
        financialCheck.details,
      );
    }

    const categoryMap = await this.validateTargetCategoriesExist(scopeType, targetCategoryIds);

    try {
      const created = await this.prisma.voucher.create({
        data: {
          name,
          code,
          // Optional supplementary notes; primary offer summary is deterministically auto-generated by presenter
          description: dto.description?.trim() ?? '',
          discountType: discountType as VoucherDiscountType,
          discountAmount: new Decimal(discountAmount),
          discountPercent,
          maxDiscountAmount: maxDiscountAmount !== null ? new Decimal(maxDiscountAmount) : null,
          minPurchase: new Decimal(minPurchase),
          minPurchaseBasis: minPurchaseBasis as VoucherMinPurchaseBasis,
          quota,
          claimQuota,
          maxUsagePerUser: dto.maxUsagePerUser ?? 1,
          visibility: visibility as VoucherVisibility,
          scopeType: scopeType as VoucherScopeType,
          targetCategoryIds,
          isActive: dto.isActive ?? true,
          startsAt,
          expiresAt,
          createdByUserId: actor.userId,
          createdByName: actor.name || actor.email,
          updatedByUserId: actor.userId,
          updatedByName: actor.name || actor.email,
        },
      });

      return presentVoucher(created, { audience: 'ADMIN', categoryMap, now });
    } catch (error: any) {
      if (error?.code === 'P2002') {
        throw new ConflictAppException(
          `Kode voucher "${code}" sudah digunakan. Gunakan kode unik lainnya.`,
          ErrorCode.VOUCHER_CODE_DUPLICATE,
          { code },
        );
      }
      throw error;
    }
  }

  async updateVoucher(
    id: string,
    dto: UpdateVoucherDto,
    actor: ActorContext,
  ): Promise<PresentedVoucher> {
    const now = new Date();
    const normalizedTargetCategories =
      dto.targetCategoryIds !== undefined
        ? Array.from(new Set(dto.targetCategoryIds.map((c) => c.trim()).filter(Boolean)))
        : undefined;

    // Pre-validate external catalog categories BEFORE opening the DB FOR UPDATE lock
    let prefetchedCategoryMap: Map<string, CategorySummaryWithDescendants> | null = null;
    if (normalizedTargetCategories && normalizedTargetCategories.length > 0) {
      prefetchedCategoryMap = await this.validateTargetCategoriesExist(
        'CATEGORY',
        normalizedTargetCategories,
      );
    }

    const patch = {
      ...(dto.name !== undefined && { name: dto.name.trim() }),
      ...(dto.code !== undefined && { code: dto.code.trim().toUpperCase() }),
      ...(dto.description !== undefined && { description: dto.description.trim() }),
      ...(dto.discountType !== undefined && { discountType: dto.discountType }),
      ...(dto.discountAmount !== undefined && { discountAmount: Number(dto.discountAmount) }),
      ...(dto.discountPercent !== undefined && { discountPercent: dto.discountPercent }),
      ...(dto.maxDiscountAmount !== undefined && {
        maxDiscountAmount: dto.maxDiscountAmount === null ? null : Number(dto.maxDiscountAmount),
      }),
      ...(dto.minPurchase !== undefined && { minPurchase: Number(dto.minPurchase) }),
      ...(dto.minPurchaseBasis !== undefined && { minPurchaseBasis: dto.minPurchaseBasis }),
      ...(dto.quota !== undefined && { quota: Number(dto.quota) }),
      ...(dto.claimQuota !== undefined && {
        claimQuota: dto.claimQuota === null ? null : Number(dto.claimQuota),
      }),
      ...(dto.maxUsagePerUser !== undefined && { maxUsagePerUser: dto.maxUsagePerUser }),
      ...(dto.visibility !== undefined && { visibility: dto.visibility }),
      ...(dto.scopeType !== undefined && { scopeType: dto.scopeType }),
      ...(normalizedTargetCategories !== undefined && {
        targetCategoryIds: normalizedTargetCategories,
      }),
      ...(dto.isActive !== undefined && { isActive: dto.isActive }),
      ...(dto.startsAt !== undefined && { startsAt: new Date(dto.startsAt) }),
      ...(dto.expiresAt !== undefined && { expiresAt: new Date(dto.expiresAt) }),
    };

    let updatedVoucher: any;
    try {
      // Anti-TOCTOU Hardening: Lock voucher row FOR UPDATE so edit cannot race against first buyer claim
      updatedVoucher = await this.prisma.$transaction(async (tx) => {
        const lockedRows = await tx.$queryRaw<LockedVoucherRow[]>`
          SELECT * FROM vouchers
          WHERE id = ${id} AND "deletedAt" IS NULL
          FOR UPDATE
        `;

        if (lockedRows.length === 0) {
          throw new NotFoundAppException(
            'Voucher tidak ditemukan atau sudah tidak berlaku.',
            ErrorCode.VOUCHER_NOT_FOUND,
            { voucherId: id },
          );
        }

        const existing = lockedRows[0];
        const existingMinPurchaseBasis: VoucherMinPurchaseBasisValue =
          existing.scopeType === 'CATEGORY' && existing.minPurchaseBasis === 'CART_TOTAL'
            ? 'CART_TOTAL'
            : 'ELIGIBLE_ITEMS';

        const policyCheck = evaluateVoucherUpdatePolicy(
          {
            id: existing.id,
            name: existing.name,
            code: existing.code,
            description: existing.description,
            discountType: existing.discountType as VoucherDiscountTypeValue,
            discountAmount: Number(existing.discountAmount),
            discountPercent: existing.discountPercent,
            maxDiscountAmount:
              existing.maxDiscountAmount !== null ? Number(existing.maxDiscountAmount) : null,
            minPurchase: Number(existing.minPurchase),
            minPurchaseBasis: existingMinPurchaseBasis,
            quota: Number(existing.quota),
            claimQuota:
              existing.claimQuota !== undefined && existing.claimQuota !== null
                ? Number(existing.claimQuota)
                : null,
            claimedCount: Number(existing.claimedCount),
            usedCount: Number(existing.usedCount),
            maxUsagePerUser: Number(existing.maxUsagePerUser),
            visibility: existing.visibility as VoucherVisibilityValue,
            scopeType: existing.scopeType as VoucherScopeTypeValue,
            targetCategoryIds: existing.targetCategoryIds || [],
            isActive: Boolean(existing.isActive),
            startsAt: new Date(existing.startsAt),
            expiresAt: new Date(existing.expiresAt),
            endedAt: existing.endedAt ? new Date(existing.endedAt) : null,
          },
          patch,
          now,
        );

        if (!policyCheck.allowed) {
          throw mapDomainErrorToException(
            policyCheck.errorCode,
            policyCheck.message,
            policyCheck.details,
          );
        }

        const nextScopeType: VoucherScopeTypeValue =
          patch.scopeType ?? (existing.scopeType as VoucherScopeTypeValue);
        const nextCategoryIds =
          nextScopeType === 'ALL_PRODUCTS'
            ? []
            : (patch.targetCategoryIds ?? existing.targetCategoryIds ?? []);
        const nextMinPurchaseBasis: VoucherMinPurchaseBasisValue =
          nextScopeType === 'ALL_PRODUCTS'
            ? 'ELIGIBLE_ITEMS'
            : (patch.minPurchaseBasis ?? existingMinPurchaseBasis);
        const nextDiscountType: VoucherDiscountTypeValue =
          patch.discountType ?? (existing.discountType as VoucherDiscountTypeValue);

        return tx.voucher.update({
          where: { id },
          data: {
            ...(patch.name !== undefined && { name: patch.name }),
            ...(patch.code !== undefined && { code: patch.code }),
            ...(patch.description !== undefined && { description: patch.description }),
            ...(patch.discountType !== undefined && {
              discountType: patch.discountType as VoucherDiscountType,
            }),
            ...(nextDiscountType === 'PERCENTAGE'
              ? {
                  discountAmount: new Decimal(0),
                  ...(patch.discountPercent !== undefined && {
                    discountPercent: patch.discountPercent,
                  }),
                  ...(patch.maxDiscountAmount !== undefined && {
                    maxDiscountAmount:
                      patch.maxDiscountAmount !== null
                        ? new Decimal(patch.maxDiscountAmount)
                        : null,
                  }),
                }
              : {
                  ...(patch.discountAmount !== undefined && {
                    discountAmount: new Decimal(patch.discountAmount),
                  }),
                  discountPercent: null,
                  maxDiscountAmount: null,
                }),
            ...(patch.minPurchase !== undefined && {
              minPurchase: new Decimal(patch.minPurchase),
            }),
            ...((patch.minPurchaseBasis !== undefined || patch.scopeType !== undefined) && {
              minPurchaseBasis: nextMinPurchaseBasis as VoucherMinPurchaseBasis,
            }),
            ...(patch.quota !== undefined && { quota: patch.quota }),
            ...(patch.claimQuota !== undefined && { claimQuota: patch.claimQuota }),
            ...(patch.visibility !== undefined && {
              visibility: patch.visibility as VoucherVisibility,
            }),
            ...(patch.scopeType !== undefined && {
              scopeType: patch.scopeType as VoucherScopeType,
            }),
            ...((patch.scopeType !== undefined || patch.targetCategoryIds !== undefined) && {
              targetCategoryIds: nextCategoryIds,
            }),
            ...(patch.isActive !== undefined && { isActive: patch.isActive }),
            ...(patch.startsAt !== undefined && { startsAt: patch.startsAt }),
            ...(patch.expiresAt !== undefined && { expiresAt: patch.expiresAt }),
            updatedByUserId: actor.userId,
            updatedByName: actor.name || actor.email,
          },
        });
      });
    } catch (error: any) {
      if (error?.code === 'P2002') {
        throw new ConflictAppException(
          `Kode voucher "${patch.code}" sudah digunakan. Gunakan kode unik lainnya.`,
          ErrorCode.VOUCHER_CODE_DUPLICATE,
          { code: patch.code },
        );
      }
      throw error;
    }

    const categoryMap =
      updatedVoucher.scopeType === 'CATEGORY'
        ? prefetchedCategoryMap ?? (await this.hydrateCategoriesForVouchers([updatedVoucher]))
        : new Map<string, CategorySummaryWithDescendants>();

    return presentVoucher(updatedVoucher, { audience: 'ADMIN', categoryMap, now });
  }

  async updateVoucherStatus(
    id: string,
    isActive: boolean,
    actor: ActorContext,
  ): Promise<PresentedVoucher> {
    const now = new Date();
    const existing = await this.prisma.voucher.findFirst({
      where: { id, deletedAt: null },
    });
    if (!existing) {
      throw new NotFoundAppException(
        'Voucher tidak ditemukan atau sudah tidak berlaku.',
        ErrorCode.VOUCHER_NOT_FOUND,
        { voucherId: id },
      );
    }

    const status = computeVoucherDerivedStatus(existing, now);
    if (status === 'ENDED' || status === 'EXPIRED') {
      throw new ConflictAppException(
        'Voucher ini sudah berakhir dan bersifat arsip (read-only). Gunakan "Duplikat" untuk membuat kampanye baru.',
        ErrorCode.VOUCHER_ALREADY_ENDED,
        { voucherId: id, lifecycleStatus: status },
      );
    }

    const updated = await this.prisma.voucher.update({
      where: { id },
      data: {
        isActive,
        updatedByUserId: actor.userId,
        updatedByName: actor.name || actor.email,
      },
    });

    const categoryMap = await this.hydrateCategoriesForVouchers([updated]);
    return presentVoucher(updated, { audience: 'ADMIN', categoryMap, now });
  }

  async endVoucherNow(id: string, actor: ActorContext): Promise<PresentedVoucher> {
    const now = new Date();
    const existing = await this.prisma.voucher.findFirst({
      where: { id, deletedAt: null },
    });
    if (!existing) {
      throw new NotFoundAppException(
        'Voucher tidak ditemukan atau sudah tidak berlaku.',
        ErrorCode.VOUCHER_NOT_FOUND,
        { voucherId: id },
      );
    }

    const status = computeVoucherDerivedStatus(existing, now);
    if (status === 'ENDED' || status === 'EXPIRED') {
      throw new ConflictAppException(
        'Voucher ini sudah berakhir dan tidak perlu diakhiri lagi.',
        ErrorCode.VOUCHER_ALREADY_ENDED,
        { voucherId: id, lifecycleStatus: status },
      );
    }

    const updated = await this.prisma.voucher.update({
      where: { id },
      data: {
        isActive: false,
        endedAt: now,
        endedByUserId: actor.userId,
        expiresAt: existing.expiresAt.getTime() < now.getTime() ? existing.expiresAt : now,
        updatedByUserId: actor.userId,
        updatedByName: actor.name || actor.email,
      },
    });

    const categoryMap = await this.hydrateCategoriesForVouchers([updated]);
    return presentVoucher(updated, { audience: 'ADMIN', categoryMap, now });
  }

  async deleteVoucher(id: string): Promise<{ id: string; code: string; deleted: true }> {
    const existing = await this.prisma.voucher.findFirst({
      where: { id, deletedAt: null },
    });
    if (!existing) {
      throw new NotFoundAppException(
        'Voucher tidak ditemukan atau sudah tidak berlaku.',
        ErrorCode.VOUCHER_NOT_FOUND,
        { voucherId: id },
      );
    }

    const [realClaims, realUsed] = await Promise.all([
      this.prisma.userVoucher.count({ where: { voucherId: id } }),
      this.prisma.userVoucher.count({ where: { voucherId: id, isUsed: true } }),
    ]);

    const deleteCheck = evaluateVoucherDeletePolicy({
      claimedCount: Math.max(existing.claimedCount, realClaims),
      usedCount: Math.max(existing.usedCount, realUsed),
    });

    if (!deleteCheck.allowed) {
      throw mapDomainErrorToException(
        deleteCheck.errorCode,
        deleteCheck.message,
        deleteCheck.details,
      );
    }

    await this.prisma.voucher.delete({ where: { id } });
    return { id: existing.id, code: existing.code, deleted: true };
  }

  // =========================================================================
  // Public & Buyer Operations (VoucherController)
  // =========================================================================

  async getPublicVouchers(query: PublicVoucherQueryDto) {
    const now = new Date();
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 20));
    const skip = (page - 1) * limit;

    // RC-03 Hard Security Lock: Public endpoint NEVER returns PRIVATE, PAUSED, ENDED, or deleted vouchers
    const where: Prisma.VoucherWhereInput = {
      visibility: VoucherVisibility.PUBLIC,
      isActive: true,
      endedAt: null,
      deletedAt: null,
    };

    if (query.search) {
      where.OR = [
        { code: { contains: query.search, mode: 'insensitive' } },
        { name: { contains: query.search, mode: 'insensitive' } },
        { description: { contains: query.search, mode: 'insensitive' } },
      ];
    }

    const status = query.status || 'active';
    if (status === 'active') {
      where.startsAt = { lte: now };
      where.expiresAt = { gt: now };
    } else if (status === 'upcoming') {
      where.startsAt = { gt: now };
      where.expiresAt = { gt: now };
    } else if (status === 'expired') {
      where.expiresAt = { lte: now };
    }

    const allowedSortColumns = new Set([
      'createdAt',
      'expiresAt',
      'startsAt',
      'code',
      'name',
      'discountAmount',
      'minPurchase',
      'quota',
      'claimedCount',
    ]);
    const sortBy = query.sortBy && allowedSortColumns.has(query.sortBy) ? query.sortBy : 'createdAt';
    const sortOrder: 'asc' | 'desc' = query.sortOrder === 'asc' ? 'asc' : 'desc';

    const [vouchers, total] = await Promise.all([
      this.prisma.voucher.findMany({
        where,
        skip,
        take: limit,
        orderBy: [{ [sortBy]: sortOrder }, { id: 'desc' }],
      }),
      this.prisma.voucher.count({ where }),
    ]);

    const categoryMap = await this.hydrateCategoriesForVouchers(vouchers);
    const data = vouchers.map((v) =>
      presentVoucher(v, { audience: 'PUBLIC', categoryMap, now }),
    );

    return {
      data,
      meta: createPaginationMeta(total, page, limit),
    };
  }

  async getPublicVoucherById(id: string): Promise<PresentedVoucher> {
    const voucher = await this.prisma.voucher.findFirst({
      where: {
        id,
        visibility: VoucherVisibility.PUBLIC,
        deletedAt: null,
      },
    });
    if (!voucher) {
      throw new NotFoundAppException(
        'Voucher tidak ditemukan atau sudah tidak berlaku.',
        ErrorCode.VOUCHER_NOT_FOUND,
        { voucherId: id },
      );
    }
    const categoryMap = await this.hydrateCategoriesForVouchers([voucher]);
    return presentVoucher(voucher, { audience: 'PUBLIC', categoryMap });
  }

  async getUserClaimedVouchers(
    userId: string,
    includeUsed = false,
  ): Promise<PresentedVoucher[]> {
    const now = new Date();
    const userVouchers = await this.prisma.userVoucher.findMany({
      where: {
        userId,
        ...(includeUsed
          ? { voucher: { deletedAt: null } }
          : {
              isUsed: false,
              voucher: {
                deletedAt: null,
                endedAt: null,
                isActive: true,
                startsAt: { lte: now },
                expiresAt: { gt: now },
              },
            }),
      },
      include: { voucher: true },
      orderBy: { createdAt: 'desc' },
    });

    const categoryMap = await this.hydrateCategoriesForVouchers(
      userVouchers.map((uv) => uv.voucher),
    );

    return userVouchers.map((uv) =>
      presentVoucher(uv.voucher, {
        audience: 'BUYER_WALLET',
        categoryMap,
        now,
        walletMeta: {
          userVoucherId: uv.id,
          isUsed: uv.isUsed,
          claimedAt: uv.createdAt,
          usedAt: uv.usedAt,
        },
      }),
    );
  }

  /**
   * Concurrency-safe atomic voucher claim under `SELECT * FROM vouchers ... FOR UPDATE` (RC-07).
   */
  private async executeAtomicClaim(
    userId: string,
    lookup: { by: 'id'; value: string } | { by: 'code'; value: string },
    allowIdempotentAlreadyClaimed: boolean,
  ): Promise<{ alreadyClaimed: boolean; voucher: PresentedVoucher }> {
    const now = new Date();
    const normalizedLookupValue =
      lookup.by === 'code' ? lookup.value.trim().toUpperCase() : lookup.value.trim();

    const txResult = await this.prisma.$transaction(async (tx) => {
      // Single-query pessimistic row lock (prevents race condition over-claiming)
      const lockedRows =
        lookup.by === 'id'
          ? await tx.$queryRaw<LockedVoucherRow[]>`
              SELECT * FROM vouchers
              WHERE id = ${normalizedLookupValue} AND "deletedAt" IS NULL
              FOR UPDATE
            `
          : await tx.$queryRaw<LockedVoucherRow[]>`
              SELECT * FROM vouchers
              WHERE UPPER(code) = ${normalizedLookupValue} AND "deletedAt" IS NULL
              FOR UPDATE
            `;

      if (lockedRows.length === 0) {
        throw new NotFoundAppException(
          'Voucher tidak ditemukan atau sudah tidak berlaku.',
          ErrorCode.VOUCHER_NOT_FOUND,
        );
      }

      const voucher = lockedRows[0];
      const startsAt = new Date(voucher.startsAt);
      const expiresAt = new Date(voucher.expiresAt);
      const endedAt = voucher.endedAt ? new Date(voucher.endedAt) : null;

      // For PRIVATE vouchers, return generic VOUCHER_NOT_FOUND when paused/ended/expired to avoid enumeration
      const isPrivate = voucher.visibility === 'PRIVATE';

      if (endedAt !== null || !voucher.isActive) {
        if (isPrivate) {
          throw new NotFoundAppException(
            'Voucher tidak ditemukan atau sudah tidak berlaku.',
            ErrorCode.VOUCHER_NOT_FOUND,
          );
        }
        throw new BadRequestAppException(
          `Voucher ${voucher.code} sedang tidak aktif.`,
          ErrorCode.VOUCHER_INACTIVE,
        );
      }

      if (expiresAt.getTime() <= now.getTime()) {
        if (isPrivate) {
          throw new NotFoundAppException(
            'Voucher tidak ditemukan atau sudah tidak berlaku.',
            ErrorCode.VOUCHER_NOT_FOUND,
          );
        }
        throw new BadRequestAppException(
          `Masa berlaku voucher ${voucher.code} telah berakhir.`,
          ErrorCode.VOUCHER_EXPIRED,
        );
      }

      if (startsAt.getTime() > now.getTime()) {
        if (isPrivate) {
          throw new NotFoundAppException(
            'Voucher tidak ditemukan atau sudah tidak berlaku.',
            ErrorCode.VOUCHER_NOT_FOUND,
          );
        }
        throw new BadRequestAppException(
          `Voucher ${voucher.code} baru aktif pada ${formatWibDate(startsAt)} WIB.`,
          ErrorCode.VOUCHER_NOT_STARTED,
          { startsAt: startsAt.toISOString() },
        );
      }

      if (Number(voucher.usedCount) >= Number(voucher.quota)) {
        if (isPrivate) {
          throw new NotFoundAppException(
            'Voucher tidak ditemukan atau sudah tidak berlaku.',
            ErrorCode.VOUCHER_NOT_FOUND,
          );
        }
        throw new ConflictAppException(
          `Kuota pemakaian voucher ${voucher.code} sudah habis.`,
          ErrorCode.VOUCHER_QUOTA_EXHAUSTED,
          { voucherId: voucher.id, code: voucher.code },
        );
      }

      const existingClaim = await tx.userVoucher.findUnique({
        where: {
          userId_voucherId: {
            userId,
            voucherId: voucher.id,
          },
        },
      });

      if (existingClaim) {
        if (existingClaim.isUsed) {
          throw new ConflictAppException(
            `Voucher ${voucher.code} sudah pernah Anda gunakan pada transaksi sebelumnya (maks. 1x per akun).`,
            ErrorCode.VOUCHER_ALREADY_USED,
            { voucherId: voucher.id, code: voucher.code },
          );
        }
        if (allowIdempotentAlreadyClaimed) {
          return {
            alreadyClaimed: true,
            voucher,
            userVoucher: existingClaim,
          };
        }
        throw new ConflictAppException(
          `Voucher ${voucher.code} sudah tersimpan di akun Anda dan siap digunakan saat checkout.`,
          ErrorCode.VOUCHER_ALREADY_CLAIMED,
          { voucherId: voucher.id, code: voucher.code },
        );
      }

      // Optional claim quota cap (default claimQuota === null -> Unlimited claim gaya Shopee)
      if (
        voucher.claimQuota !== undefined &&
        voucher.claimQuota !== null &&
        Number(voucher.claimedCount) >= Number(voucher.claimQuota)
      ) {
        throw new ConflictAppException(
          `Kuota klaim voucher ${voucher.code} sudah penuh.`,
          ErrorCode.VOUCHER_CLAIM_QUOTA_EXHAUSTED,
          { voucherId: voucher.id, code: voucher.code },
        );
      }

      try {
        const createdClaim = await tx.userVoucher.create({
          data: {
            userId,
            voucherId: voucher.id,
            isUsed: false,
          },
        });
        const updatedVoucher = await tx.voucher.update({
          where: { id: voucher.id },
          data: { claimedCount: { increment: 1 } },
        });
        return {
          alreadyClaimed: false,
          voucher: updatedVoucher,
          userVoucher: createdClaim,
        };
      } catch (error: any) {
        if (error?.code === 'P2002') {
          throw new ConflictAppException(
            `Voucher ${voucher.code} sudah tersimpan di akun Anda.`,
            ErrorCode.VOUCHER_ALREADY_CLAIMED,
            { voucherId: voucher.id, code: voucher.code },
          );
        }
        throw error;
      }
    });

    const categoryMap = await this.hydrateCategoriesForVouchers([txResult.voucher]);
    const presented = presentVoucher(txResult.voucher, {
      audience: 'BUYER_WALLET',
      categoryMap,
      now,
      walletMeta: {
        userVoucherId: txResult.userVoucher.id,
        isUsed: txResult.userVoucher.isUsed,
        claimedAt: txResult.userVoucher.createdAt,
        usedAt: txResult.userVoucher.usedAt,
      },
    });

    return {
      alreadyClaimed: txResult.alreadyClaimed,
      voucher: presented,
    };
  }

  async claimVoucher(userId: string, voucherId: string) {
    const result = await this.executeAtomicClaim(
      userId,
      { by: 'id', value: voucherId },
      false,
    );
    return {
      message: `Voucher ${result.voucher.code} berhasil diklaim dan siap digunakan saat checkout!`,
      voucherId: result.voucher.id,
      discountAmount: result.voucher.discountAmount,
      voucher: result.voucher,
    };
  }

  async claimVoucherByCode(userId: string, code: string) {
    const result = await this.executeAtomicClaim(
      userId,
      { by: 'code', value: code },
      true,
    );
    return {
      message: result.alreadyClaimed
        ? `Voucher ${result.voucher.code} sudah tersimpan di akun Anda dan siap digunakan.`
        : `Voucher ${result.voucher.code} berhasil diklaim dan siap digunakan saat checkout!`,
      alreadyClaimed: result.alreadyClaimed,
      voucher: result.voucher,
    };
  }

  /**
   * AUDIT-03 & AUDIT-06: Zero-Trust cart validation using authoritative catalog prices
   * and blocking anonymous enumeration of PRIVATE vouchers.
   */
  async validateVoucherForCart(dto: ValidateVoucherDto, userId?: string) {
    const now = new Date();
    const voucher = await this.prisma.voucher.findFirst({
      where: { id: dto.voucherId, deletedAt: null },
    });

    if (!voucher) {
      throw new NotFoundAppException(
        'Voucher tidak ditemukan atau sudah tidak berlaku.',
        ErrorCode.VOUCHER_NOT_FOUND,
        { voucherId: dto.voucherId },
      );
    }

    let userVoucher: { id: string; isUsed: boolean } | null = null;
    if (userId) {
      userVoucher = await this.prisma.userVoucher.findUnique({
        where: {
          userId_voucherId: { userId, voucherId: voucher.id },
        },
        select: { id: true, isUsed: true },
      });
    }

    // AUDIT-06 Anti-Enumeration: PRIVATE vouchers cannot be probed unless claimed by the authenticated caller
    if (voucher.visibility === VoucherVisibility.PRIVATE && !userVoucher) {
      throw new NotFoundAppException(
        'Voucher tidak ditemukan atau sudah tidak berlaku.',
        ErrorCode.VOUCHER_NOT_FOUND,
        { voucherId: dto.voucherId },
      );
    }

    const categoryMap = await this.hydrateCategoriesForVouchers([voucher]);
    const { allowedIds, categoryNames } = this.expandAllowedCategories(
      voucher.targetCategoryIds,
      categoryMap,
    );
    const categoryDisplayName =
      voucher.scopeType === VoucherScopeType.CATEGORY && categoryNames.length > 0
        ? categoryNames.join(', ')
        : voucher.scopeType === VoucherScopeType.CATEGORY
          ? 'Kategori Tertentu'
          : 'Semua Produk';

    const minPurchaseBasis: VoucherMinPurchaseBasisValue =
      voucher.scopeType === VoucherScopeType.CATEGORY &&
      voucher.minPurchaseBasis === VoucherMinPurchaseBasis.CART_TOTAL
        ? 'CART_TOTAL'
        : 'ELIGIBLE_ITEMS';
    const usagePercent =
      voucher.quota > 0
        ? Math.min(100, Math.round((voucher.usedCount / voucher.quota) * 100))
        : 100;
    const { termsSummary } = buildVoucherTermsSummary({
      discountType: voucher.discountType as VoucherDiscountTypeValue,
      discountAmount: Number(voucher.discountAmount || 0),
      discountPercent: voucher.discountPercent,
      maxDiscountAmount:
        voucher.maxDiscountAmount !== null ? Number(voucher.maxDiscountAmount) : null,
      minPurchase: Number(voucher.minPurchase || 0),
    });

    if (userVoucher?.isUsed) {
      return {
        isEligible: false,
        isUsed: true,
        errorCode: ErrorCode.VOUCHER_ALREADY_USED,
        discountType: voucher.discountType,
        discountPercent: voucher.discountPercent,
        maxDiscountAmount:
          voucher.maxDiscountAmount !== null ? Number(voucher.maxDiscountAmount) : null,
        discountAmount: 0,
        qualifyingSubtotal: 0,
        minPurchase: Number(voucher.minPurchase),
        minPurchaseBasis,
        shortfallAmount: 0,
        scopeType: voucher.scopeType,
        categoryDisplayName,
        usagePercent,
        termsSummary,
        message: `Voucher ${voucher.code} sudah pernah Anda gunakan pada transaksi sebelumnya.`,
      };
    }

    const rawItems = dto.items || [];
    const productIds = Array.from(
      new Set(rawItems.map((item) => item.productId).filter(Boolean)),
    );
    const productMap =
      productIds.length > 0
        ? await this.productContract.getProductsBatch(productIds)
        : new Map<string, any>();

    // AUDIT-03 Zero-Trust: Always compute authoritative unit price from catalog DB
    const evaluatedItems: VoucherEvaluationCartItem[] = [];
    for (const item of rawItems) {
      const catalogProd = productMap.get(item.productId);
      if (!catalogProd || catalogProd.deletedAt || catalogProd.isActive === false) {
        continue;
      }
      let authoritativePrice = new Decimal(catalogProd.price || 0);
      if (catalogProd.discountPercent && Number(catalogProd.discountPercent) > 0) {
        authoritativePrice = authoritativePrice
          .times(100 - Number(catalogProd.discountPercent))
          .dividedBy(100);
      }
      evaluatedItems.push({
        productId: item.productId,
        quantity: item.quantity,
        unitPrice: authoritativePrice,
        categoryId: catalogProd.categoryId ?? catalogProd.category?.id ?? null,
        parentCategoryId: catalogProd.category?.parentId ?? null,
      });
    }

    const result = evaluateVoucherEligibility({
      voucher: {
        id: voucher.id,
        code: voucher.code,
        discountType: voucher.discountType as VoucherDiscountTypeValue,
        discountAmount: voucher.discountAmount,
        discountPercent: voucher.discountPercent,
        maxDiscountAmount: voucher.maxDiscountAmount,
        minPurchase: voucher.minPurchase,
        minPurchaseBasis,
        scopeType: voucher.scopeType as VoucherScopeTypeValue,
        targetCategoryIds: voucher.targetCategoryIds,
        quota: voucher.quota,
        usedCount: voucher.usedCount,
        isActive: voucher.isActive,
        startsAt: voucher.startsAt,
        expiresAt: voucher.expiresAt,
        endedAt: voucher.endedAt,
      },
      items: evaluatedItems,
      resolvedAllowedCategoryIds: allowedIds,
      targetCategoryNames: categoryNames,
      fallbackSubtotal: evaluatedItems.length === 0 ? dto.subtotal : undefined,
      now,
    });

    return {
      isEligible: result.eligible,
      isUsed: false,
      ...(result.errorCode ? { errorCode: result.errorCode } : {}),
      discountType: voucher.discountType,
      discountPercent: voucher.discountPercent,
      maxDiscountAmount:
        voucher.maxDiscountAmount !== null ? Number(voucher.maxDiscountAmount) : null,
      discountAmount: result.discountAmount.toNumber(),
      qualifyingSubtotal: result.qualifyingSubtotal.toNumber(),
      minPurchase: result.minPurchase.toNumber(),
      minPurchaseBasis: result.minPurchaseBasis,
      shortfallAmount: result.shortfallAmount.toNumber(),
      scopeType: voucher.scopeType,
      categoryDisplayName: result.categoryDisplayName,
      usagePercent,
      termsSummary,
      message: result.message,
    };
  }

  // =========================================================================
  // Checkout & Cancellation Hooks (Delegated by ParentOrderService)
  // =========================================================================

  /**
   * AUDIT-08: Runs BEFORE `reserveStockAtomic()` so invalid/exhausted vouchers fail fast without touching stock.
   * Also computes exact item-level & shop-level prorata allocation via Largest Remainder Method.
   */
  async prepareCheckoutVoucher(params: {
    userId: string;
    voucherId: string;
    items: Array<{ productId: string; shopId?: string; price: number; quantity: number }>;
    productMap: ReadonlyMap<string, any>;
    subtotal: Decimal;
  }): Promise<{
    voucherId: string;
    userVoucherId: string;
    discountAmount: Decimal;
    itemDiscounts: Map<string, Decimal>;
    shopDiscounts: Map<string, Decimal>;
  }> {
    const { userId, voucherId, items, productMap, subtotal } = params;

    const userVoucher = await this.prisma.userVoucher.findUnique({
      where: {
        userId_voucherId: { userId, voucherId },
      },
      include: { voucher: true },
    });

    if (!userVoucher || !userVoucher.voucher || userVoucher.voucher.deletedAt) {
      throw new BadRequestAppException(
        'Voucher promo tidak ditemukan pada akun Anda atau belum diklaim.',
        ErrorCode.VOUCHER_NOT_FOUND,
        { voucherId },
      );
    }

    if (userVoucher.isUsed) {
      throw new ConflictAppException(
        `Voucher ${userVoucher.voucher.code} sudah pernah digunakan pada transaksi lain.`,
        ErrorCode.VOUCHER_ALREADY_USED,
        { voucherId, code: userVoucher.voucher.code },
      );
    }

    const voucher = userVoucher.voucher;
    const minPurchaseBasis: VoucherMinPurchaseBasisValue =
      voucher.scopeType === VoucherScopeType.CATEGORY &&
      voucher.minPurchaseBasis === VoucherMinPurchaseBasis.CART_TOTAL
        ? 'CART_TOTAL'
        : 'ELIGIBLE_ITEMS';

    const categoryMap = await this.hydrateCategoriesForVouchers([voucher]);
    const { allowedIds, categoryNames } = this.expandAllowedCategories(
      voucher.targetCategoryIds,
      categoryMap,
    );

    const evaluationItems: VoucherEvaluationCartItem[] = items.map((item) => {
      const prod = productMap.get(item.productId);
      return {
        productId: item.productId,
        quantity: item.quantity,
        unitPrice: item.price,
        categoryId: prod?.categoryId ?? prod?.category?.id ?? null,
        parentCategoryId: prod?.category?.parentId ?? null,
      };
    });

    const result = evaluateVoucherEligibility({
      voucher: {
        id: voucher.id,
        code: voucher.code,
        discountType: voucher.discountType as VoucherDiscountTypeValue,
        discountAmount: voucher.discountAmount,
        discountPercent: voucher.discountPercent,
        maxDiscountAmount: voucher.maxDiscountAmount,
        minPurchase: voucher.minPurchase,
        minPurchaseBasis,
        scopeType: voucher.scopeType as VoucherScopeTypeValue,
        targetCategoryIds: voucher.targetCategoryIds,
        quota: voucher.quota,
        usedCount: voucher.usedCount,
        isActive: voucher.isActive,
        startsAt: voucher.startsAt,
        expiresAt: voucher.expiresAt,
        endedAt: voucher.endedAt,
      },
      items: evaluationItems,
      resolvedAllowedCategoryIds: allowedIds,
      targetCategoryNames: categoryNames,
      fallbackSubtotal: subtotal,
    });

    if (!result.eligible) {
      if (result.errorCode === 'VOUCHER_QUOTA_EXHAUSTED') {
        throw new ConflictAppException(result.message, ErrorCode.VOUCHER_QUOTA_EXHAUSTED, {
          voucherId,
          code: voucher.code,
        });
      }
      const errorCode =
        result.errorCode === 'VOUCHER_EXPIRED'
          ? ErrorCode.VOUCHER_EXPIRED
          : result.errorCode === 'VOUCHER_NOT_STARTED'
            ? ErrorCode.VOUCHER_NOT_STARTED
            : result.errorCode === 'VOUCHER_INACTIVE'
              ? ErrorCode.VOUCHER_INACTIVE
              : ErrorCode.VOUCHER_NOT_ELIGIBLE;
      throw new BadRequestAppException(result.message, errorCode, {
        voucherId,
        shortfallAmount: result.shortfallAmount.toNumber(),
      });
    }

    const matchedIndexSet = new Set(result.matchedItemIndices);
    const allocationInputs: ProrataAllocationItemInput[] = items.map((item, idx) => ({
      key: `${item.shopId || 'default'}:${idx}`,
      shopId: item.shopId || 'default',
      subtotal: new Decimal(item.price || 0).times(item.quantity),
      isEligible: matchedIndexSet.has(idx),
    }));

    const allocation = allocateVoucherDiscountProrata({
      items: allocationInputs,
      totalDiscount: result.discountAmount,
    });

    return {
      voucherId: voucher.id,
      userVoucherId: userVoucher.id,
      discountAmount: allocation.totalAllocated,
      itemDiscounts: allocation.itemDiscounts,
      shopDiscounts: allocation.shopDiscounts,
    };
  }

  /**
   * Anti-Double-Spending & Anti-Over-Redemption atomic redemption inside checkout `$transaction`.
   * Enforces First-Pay, First-Served redeem quota (`usedCount < quota`) directly in PostgreSQL.
   */
  async markVoucherRedeemedInTx(
    tx: Prisma.TransactionClient,
    userVoucherId: string,
    voucherId: string,
  ): Promise<void> {
    const now = new Date();
    const updated = await tx.userVoucher.updateMany({
      where: { id: userVoucherId, isUsed: false },
      data: { isUsed: true, usedAt: now },
    });

    if (updated.count === 0) {
      throw new ConflictAppException(
        'Voucher ini sudah digunakan pada transaksi lain.',
        ErrorCode.VOUCHER_ALREADY_USED,
        { voucherId },
      );
    }

    const updatedQuotaRows = await tx.$executeRaw`
      UPDATE vouchers
      SET "usedCount" = "usedCount" + 1, "updatedAt" = ${now}
      WHERE id = ${voucherId}
        AND "deletedAt" IS NULL
        AND "endedAt" IS NULL
        AND "isActive" = true
        AND "startsAt" <= ${now}
        AND "expiresAt" > ${now}
        AND "usedCount" < "quota"
    `;

    if (Number(updatedQuotaRows) === 0) {
      throw new ConflictAppException(
        'Maaf, kuota pemakaian voucher ini baru saja habis digunakan pembeli lain.',
        ErrorCode.VOUCHER_QUOTA_EXHAUSTED,
        { voucherId },
      );
    }
  }

  /**
   * Restores UserVoucher & decrements `usedCount` inside a cancellation `$transaction`.
   *
   * - `requireStillValid = false` (default): Used for unpaid cancels & `payment.expired`/`payment.failed`
   *   so ghost-quota locks are ALWAYS released cleanly.
   * - `requireStillValid = true`: Used for 100% SELLER cancellations after payment (Shopee flow),
   *   restoring the buyer's voucher only if the campaign is still active and unexpired.
   */
  async restoreVoucherOnCancelInTx(
    tx: Prisma.TransactionClient,
    userId: string,
    voucherId: string,
    options?: { requireStillValid?: boolean },
  ): Promise<boolean> {
    if (options?.requireStillValid) {
      const now = new Date();
      const voucher = await tx.voucher.findFirst({
        where: {
          id: voucherId,
          deletedAt: null,
          endedAt: null,
          isActive: true,
          expiresAt: { gt: now },
        },
        select: { id: true },
      });
      if (!voucher) {
        return false;
      }
    }

    const restored = await tx.userVoucher.updateMany({
      where: {
        userId,
        voucherId,
        isUsed: true,
      },
      data: {
        isUsed: false,
        usedAt: null,
      },
    });

    if (restored.count > 0) {
      await tx.$executeRaw`
        UPDATE vouchers
        SET "usedCount" = "usedCount" - 1
        WHERE id = ${voucherId} AND "usedCount" > 0
      `;
      return true;
    }

    return false;
  }

  /**
   * Batch lookup for order invoices & details (intentionally includes ended/deleted vouchers
   * so historical invoices always display `voucherCode` & `voucherDescription`).
   */
  async getVouchersMap(
    voucherIds: ReadonlyArray<string | null | undefined>,
  ): Promise<Map<string, any>> {
    const validIds = Array.from(
      new Set(voucherIds.filter((id): id is string => Boolean(id))),
    );
    const map = new Map<string, any>();
    if (validIds.length === 0) {
      return map;
    }

    const dbVouchers = await this.prisma.voucher.findMany({
      where: { id: { in: validIds } },
    });
    for (const v of dbVouchers) {
      map.set(v.id, v);
    }
    return map;
  }
}
