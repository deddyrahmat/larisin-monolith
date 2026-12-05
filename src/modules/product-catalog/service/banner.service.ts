import { Injectable } from '@nestjs/common';
import { BannerStatus, type Banner, type Prisma } from '@prisma/client-product-catalog';
import { ProductPrismaService } from '../repository/product-prisma.service.js';
import { CreateBannerDto, UpdateBannerDto, BannerQueryDto } from '../dto/banner.dto.js';
import { NotFoundAppException, BadRequestAppException } from '../../../core/exceptions/app.exception.js';
import { ErrorCode } from '../../../core/exceptions/error-codes.js';
import { createPaginationMeta } from '../../../core/utils/pagination.js';
import {
  computeBannerSequenceSwap,
  normalizeContiguousBannerSequences,
  type ReorderDirection,
  type SequenceUpdateInstruction,
} from '../domain/banner-sequence.policy.js';

export interface ReorderBannerUseCaseResult {
  movedBanner: SequenceUpdateInstruction;
  swappedWithBanner: SequenceUpdateInstruction;
  updatedCount: number;
}

const BANNER_SEQUENCE_LOCK_KEY = 735202601;
const DETERMINISTIC_BANNER_ORDER: Prisma.BannerOrderByWithRelationInput[] = [
  { sequence: 'asc' },
  { createdAt: 'asc' },
  { id: 'asc' },
];

const VALID_BANNER_STATUSES: readonly string[] = Object.values(BannerStatus);

function isBannerStatus(value: string): value is BannerStatus {
  return VALID_BANNER_STATUSES.includes(value);
}

@Injectable()
export class BannersService {
  private cachedActiveBanners: { data: Banner[]; expiresAt: number } | null = null;
  private readonly CACHE_TTL_MS = 60_000; // In-memory cache 60s untuk public hero banners

  constructor(private readonly prisma: ProductPrismaService) {}

  public invalidateCache(): void {
    this.cachedActiveBanners = null;
  }

  async getActiveBanners(query?: BannerQueryDto) {
    const isPaginated =
      query &&
      (query.page !== undefined ||
        query.limit !== undefined ||
        query.search !== undefined ||
        query.status !== undefined ||
        query.sortBy !== undefined ||
        query.sortOrder !== undefined);

    const nowMs = Date.now();
    const now = new Date(nowMs);

    const isDefaultPublicActive =
      !query?.search?.trim() &&
      (!query?.status || query.status === 'ACTIVE') &&
      (!query?.sortBy || query.sortBy === 'sequence') &&
      (!query?.sortOrder || query.sortOrder.toLowerCase() === 'asc');

    // High-performance path: Public Homepage Hero Carousels served directly from warm in-memory cache
    if (isDefaultPublicActive) {
      let activeBanners: Banner[];

      if (this.cachedActiveBanners && nowMs < this.cachedActiveBanners.expiresAt) {
        activeBanners = this.cachedActiveBanners.data;
      } else {
        activeBanners = await this.prisma.banner.findMany({
          where: {
            OR: [
              { status: 'ACTIVE' },
              {
                status: 'SCHEDULED',
                startDate: { lte: now },
                endDate: { gte: now },
              },
            ],
          },
          orderBy: DETERMINISTIC_BANNER_ORDER,
        });

        this.cachedActiveBanners = {
          data: activeBanners,
          expiresAt: nowMs + this.CACHE_TTL_MS,
        };
      }

      if (!isPaginated) {
        return activeBanners;
      }

      const page = Math.max(1, Number(query?.page) || 1);
      const limit = Math.max(1, Math.min(100, Number(query?.limit) || 20));
      const skip = (page - 1) * limit;
      const sliced = activeBanners.slice(skip, skip + limit);

      return {
        data: sliced,
        meta: createPaginationMeta(activeBanners.length, page, limit),
      };
    }

    if (!isPaginated) {
      if (this.cachedActiveBanners && nowMs < this.cachedActiveBanners.expiresAt) {
        return this.cachedActiveBanners.data;
      }

      const banners = await this.prisma.banner.findMany({
        where: {
          OR: [
            { status: 'ACTIVE' },
            {
              status: 'SCHEDULED',
              startDate: { lte: now },
              endDate: { gte: now },
            },
          ],
        },
        orderBy: DETERMINISTIC_BANNER_ORDER,
      });

      this.cachedActiveBanners = {
        data: banners,
        expiresAt: nowMs + this.CACHE_TTL_MS,
      };

      return banners;
    }

    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.max(1, Math.min(100, Number(query.limit) || 20));
    const skip = (page - 1) * limit;

    const where: Prisma.BannerWhereInput = {};

    if (query.status && query.status !== 'all') {
      if (isBannerStatus(query.status)) {
        where.status = query.status;
      }
    } else if (!query.status) {
      where.OR = [
        { status: 'ACTIVE' },
        {
          status: 'SCHEDULED',
          startDate: { lte: now },
          endDate: { gte: now },
        },
      ];
    }

    if (query.search && query.search.trim()) {
      where.title = { contains: query.search.trim(), mode: 'insensitive' };
    }

    const allowedSortFields = ['sequence', 'createdAt', 'startDate', 'endDate', 'title', 'clickCount'];
    const sortField = query.sortBy && allowedSortFields.includes(query.sortBy) ? query.sortBy : 'sequence';
    const sortOrder = query.sortOrder?.toLowerCase() === 'desc' ? 'desc' : 'asc';

    const [banners, total] = await Promise.all([
      this.prisma.banner.findMany({
        where,
        orderBy: { [sortField]: sortOrder },
        skip,
        take: limit,
      }),
      this.prisma.banner.count({ where }),
    ]);

    return {
      data: banners,
      meta: createPaginationMeta(total, page, limit),
    };
  }

  async trackClick(id: string) {
    try {
      await this.prisma.banner.update({
        where: { id },
        data: { clickCount: { increment: 1 } },
      });
    } catch {
      // Ignore error if banner not found
    }
  }

  async getNextSequence(): Promise<{ nextSequence: number; lastActiveSequence: number }> {
    const lastActiveBanner = await this.prisma.banner.findFirst({
      where: { status: 'ACTIVE' },
      orderBy: { sequence: 'desc' },
      select: { sequence: true },
    });
    const lastActiveSequence = lastActiveBanner?.sequence ?? 0;
    return {
      lastActiveSequence,
      nextSequence: lastActiveSequence + 1,
    };
  }

  async create(createBannerDto: CreateBannerDto) {
    const targetStatus = createBannerDto.status || 'ACTIVE';

    const banner = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${BANNER_SEQUENCE_LOCK_KEY})`;

      let sequence: number;
      if (createBannerDto.sequence === undefined || createBannerDto.sequence === null) {
        const lastActiveBanner = await tx.banner.findFirst({
          where: { status: 'ACTIVE' },
          orderBy: { sequence: 'desc' },
          select: { sequence: true },
        });
        sequence = (lastActiveBanner?.sequence ?? 0) + 1;
      } else {
        sequence = Number(createBannerDto.sequence);
      }

      // Validasi Integritas: Batalkan simpan jika ada urutan yang sama pada status aktif keduanya
      if (targetStatus === 'ACTIVE') {
        const conflicting = await tx.banner.findFirst({
          where: {
            status: 'ACTIVE',
            sequence,
          },
          select: { id: true, title: true, sequence: true },
        });

        if (conflicting) {
          throw new BadRequestAppException(
            `Proses simpan dibatalkan: Urutan ${sequence} sudah digunakan oleh promo aktif "${conflicting.title}". Promo berstatus aktif tidak boleh memiliki urutan yang sama.`,
            ErrorCode.BANNER_SEQUENCE_CONFLICT,
            {
              sequence,
              conflictingBannerId: conflicting.id,
              conflictingTitle: conflicting.title,
            },
          );
        }
      }

      // P1-2: Explicit column allow-list mapping (never spread raw DTO into Prisma)
      const createData: Prisma.BannerCreateInput = {
        title: createBannerDto.title,
        imageUrl: createBannerDto.imageUrl,
        mobileImageUrl: createBannerDto.mobileImageUrl,
        clickUrl: createBannerDto.clickUrl,
        status: targetStatus,
        sequence,
        ...(createBannerDto.startDate ? { startDate: new Date(createBannerDto.startDate) } : {}),
        ...(createBannerDto.endDate ? { endDate: new Date(createBannerDto.endDate) } : {}),
      };

      return tx.banner.create({
        data: createData,
      });
    });

    this.invalidateCache();
    return banner;
  }

  async findAll(
    page: number = 1,
    limit: number = 10,
    status?: string,
    search?: string,
  ) {
    const skip = (page - 1) * limit;
    const where: Prisma.BannerWhereInput = {};
    if (status && isBannerStatus(status)) {
      where.status = status;
    }
    if (search) {
      where.title = { contains: search, mode: 'insensitive' };
    }

    const [data, total] = await Promise.all([
      this.prisma.banner.findMany({
        where,
        skip,
        take: limit,
        orderBy: DETERMINISTIC_BANNER_ORDER,
      }),
      this.prisma.banner.count({ where }),
    ]);

    return {
      data,
      meta: createPaginationMeta(total, page, limit),
    };
  }

  async reorderSequence(
    id: string,
    direction: ReorderDirection,
  ): Promise<ReorderBannerUseCaseResult> {
    const result = await this.prisma.$transaction(async (tx) => {
      // Serialisasi akses paralel multi-admin sebelum membaca data (anti race-condition)
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${BANNER_SEQUENCE_LOCK_KEY})`;

      const orderedBanners = await tx.banner.findMany({
        orderBy: DETERMINISTIC_BANNER_ORDER,
        select: { id: true, title: true, sequence: true },
      });

      const decision = computeBannerSequenceSwap(orderedBanners, id, direction);

      if (!decision.allowed) {
        if (decision.errorCode === 'BANNER_NOT_FOUND') {
          throw new NotFoundAppException(
            decision.userMessage,
            ErrorCode.BANNER_NOT_FOUND,
            { bannerId: id },
          );
        }

        throw new BadRequestAppException(
          decision.userMessage,
          ErrorCode.BANNER_SEQUENCE_OUT_OF_BOUNDS,
          {
            bannerId: id,
            direction,
            currentSequence: decision.currentSequence,
          },
        );
      }

      for (const mutation of decision.mutations) {
        await tx.banner.update({
          where: { id: mutation.id },
          data: { sequence: mutation.newSequence },
        });
      }

      return {
        movedBanner: decision.movedBanner,
        swappedWithBanner: decision.swappedWithBanner,
        updatedCount: decision.mutations.length,
      };
    });

    this.invalidateCache();
    return result;
  }

  async update(id: string, updateBannerDto: UpdateBannerDto) {
    const updated = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${BANNER_SEQUENCE_LOCK_KEY})`;

      const banner = await tx.banner.findUnique({ where: { id } });
      if (!banner) {
        throw new NotFoundAppException(
          'Banner promo tidak ditemukan atau telah dihapus.',
          ErrorCode.BANNER_NOT_FOUND,
          { bannerId: id },
        );
      }

      const targetStatus = updateBannerDto.status ?? banner.status;
      const targetSequence =
        updateBannerDto.sequence !== undefined
          ? Number(updateBannerDto.sequence)
          : banner.sequence;

      // Validasi Integritas: Batalkan simpan jika ada urutan yang sama pada status aktif keduanya
      if (targetStatus === 'ACTIVE') {
        const conflicting = await tx.banner.findFirst({
          where: {
            id: { not: id },
            status: 'ACTIVE',
            sequence: targetSequence,
          },
          select: { id: true, title: true, sequence: true },
        });

        if (conflicting) {
          throw new BadRequestAppException(
            `Proses simpan dibatalkan: Urutan ${targetSequence} sudah digunakan oleh promo aktif "${conflicting.title}". Promo berstatus aktif tidak boleh memiliki urutan yang sama.`,
            ErrorCode.BANNER_SEQUENCE_CONFLICT,
            {
              sequence: targetSequence,
              conflictingBannerId: conflicting.id,
              conflictingTitle: conflicting.title,
            },
          );
        }
      }

      // P1-2: Explicit column allow-list mapping (never spread raw DTO into Prisma)
      const updateData: Prisma.BannerUpdateInput = {
        ...(updateBannerDto.title !== undefined && { title: updateBannerDto.title }),
        ...(updateBannerDto.imageUrl !== undefined && { imageUrl: updateBannerDto.imageUrl }),
        ...(updateBannerDto.mobileImageUrl !== undefined && {
          mobileImageUrl: updateBannerDto.mobileImageUrl,
        }),
        ...(updateBannerDto.clickUrl !== undefined && { clickUrl: updateBannerDto.clickUrl }),
        ...(updateBannerDto.status !== undefined && { status: updateBannerDto.status }),
        ...(updateBannerDto.sequence !== undefined && { sequence: targetSequence }),
        ...(updateBannerDto.startDate !== undefined && {
          startDate: updateBannerDto.startDate ? new Date(updateBannerDto.startDate) : null,
        }),
        ...(updateBannerDto.endDate !== undefined && {
          endDate: updateBannerDto.endDate ? new Date(updateBannerDto.endDate) : null,
        }),
      };

      return tx.banner.update({
        where: { id },
        data: updateData,
      });
    });

    this.invalidateCache();
    return updated;
  }

  async remove(id: string) {
    const deleted = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${BANNER_SEQUENCE_LOCK_KEY})`;

      const banner = await tx.banner.findUnique({ where: { id } });
      if (!banner) {
        throw new NotFoundAppException(
          'Banner promo tidak ditemukan atau telah dihapus.',
          ErrorCode.BANNER_NOT_FOUND,
          { bannerId: id },
        );
      }

      const removedBanner = await tx.banner.delete({
        where: { id },
      });

      const remainingBanners = await tx.banner.findMany({
        orderBy: DETERMINISTIC_BANNER_ORDER,
        select: { id: true, title: true, sequence: true },
      });

      const mutations = normalizeContiguousBannerSequences(remainingBanners);
      for (const mutation of mutations) {
        await tx.banner.update({
          where: { id: mutation.id },
          data: { sequence: mutation.newSequence },
        });
      }

      return removedBanner;
    });

    this.invalidateCache();
    return deleted;
  }
}
