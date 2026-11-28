import { Injectable } from '@nestjs/common';
import { ProductPrismaService } from '../repository/product-prisma.service.js';
import { CreateBannerDto, UpdateBannerDto, BannerQueryDto } from '../dto/banner.dto.js';
import { NotFoundAppException, BadRequestAppException } from '../../../core/exceptions/app.exception.js';
import { ErrorCode } from '../../../core/exceptions/error-codes.js';
import { createPaginationMeta } from '../../../core/utils/pagination.js';

@Injectable()
export class BannersService {
  private cachedActiveBanners: { data: any[]; expiresAt: number } | null = null;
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
      let activeBanners: any[];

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
          orderBy: { sequence: 'asc' },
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
        orderBy: { sequence: 'asc' },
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

    const where: any = {};

    if (query.status && query.status !== 'all') {
      where.status = query.status;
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
    } catch (error) {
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

    // Jika urutan tidak disertakan, otomatis ambil urutan terakhir dari hero aktif + 1
    if (createBannerDto.sequence === undefined || createBannerDto.sequence === null) {
      const { nextSequence } = await this.getNextSequence();
      createBannerDto.sequence = nextSequence;
    } else {
      createBannerDto.sequence = Number(createBannerDto.sequence);
    }

    // Validasi Integritas: Batalkan simpan jika ada urutan yang sama pada status aktif keduanya
    if (targetStatus === 'ACTIVE') {
      const conflicting = await this.prisma.banner.findFirst({
        where: {
          status: 'ACTIVE',
          sequence: createBannerDto.sequence,
        },
        select: { id: true, title: true, sequence: true },
      });

      if (conflicting) {
        throw new BadRequestAppException(
          `Proses simpan dibatalkan: Urutan ${createBannerDto.sequence} sudah digunakan oleh promo aktif "${conflicting.title}". Promo berstatus aktif tidak boleh memiliki urutan yang sama.`,
          ErrorCode.BAD_REQUEST,
          {
            sequence: createBannerDto.sequence,
            conflictingBannerId: conflicting.id,
            conflictingTitle: conflicting.title,
          },
        );
      }
    }

    const banner = await this.prisma.banner.create({
      data: createBannerDto,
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
    const where: any = {};
    if (status) {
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
        orderBy: { sequence: 'asc' },
      }),
      this.prisma.banner.count({ where }),
    ]);

    return {
      data,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  async update(id: string, updateBannerDto: UpdateBannerDto) {
    const banner = await this.prisma.banner.findUnique({ where: { id } });
    if (!banner) {
      throw new NotFoundAppException(
        `Banner with ID ${id} not found`,
        ErrorCode.NOT_FOUND,
        { bannerId: id },
      );
    }

    const targetStatus = updateBannerDto.status ?? banner.status;
    const targetSequence =
      updateBannerDto.sequence !== undefined
        ? Number(updateBannerDto.sequence)
        : banner.sequence;

    if (updateBannerDto.sequence !== undefined) {
      updateBannerDto.sequence = targetSequence;
    }

    // Validasi Integritas: Batalkan simpan jika ada urutan yang sama pada status aktif keduanya
    if (targetStatus === 'ACTIVE') {
      const conflicting = await this.prisma.banner.findFirst({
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
          ErrorCode.BAD_REQUEST,
          {
            sequence: targetSequence,
            conflictingBannerId: conflicting.id,
            conflictingTitle: conflicting.title,
          },
        );
      }
    }

    const updated = await this.prisma.banner.update({
      where: { id },
      data: updateBannerDto,
    });
    this.invalidateCache();
    return updated;
  }

  async remove(id: string) {
    const banner = await this.prisma.banner.findUnique({ where: { id } });
    if (!banner) {
      throw new NotFoundAppException(
        `Banner with ID ${id} not found`,
        ErrorCode.NOT_FOUND,
        { bannerId: id },
      );
    }
    const deleted = await this.prisma.banner.delete({
      where: { id },
    });
    this.invalidateCache();
    return deleted;
  }
}
