import {
  Controller,
  Get,
  Param,
  Put,
  UseGuards,
  Req,
  Query,
  ParseIntPipe,
  DefaultValuePipe,
} from '@nestjs/common';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { createPaginationMeta } from '../../../core/utils/pagination.js';
import { ReviewPrismaService } from '../repository/review-prisma.service.js';
import {
  BadRequestAppException,
  ForbiddenAppException,
} from '../../../core/exceptions/app.exception.js';
import { ErrorCode } from '../../../core/exceptions/error-codes.js';

@Controller('admin/reviews')
@UseGuards(JwtAuthGuard)
export class AdminReviewController {
  constructor(private readonly prisma: ReviewPrismaService) {}

  @Get()
  async getReviews(
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
    @Query('limit', new DefaultValuePipe(10), ParseIntPipe) limit: number,
    @Req() req: any,
    @Query('status') status?: string,
  ) {
    if (req.user.primaryRole !== 'ADMIN') {
      throw new ForbiddenAppException(
        'Akses ditolak: Hanya admin yang diizinkan',
        ErrorCode.FORBIDDEN,
        { role: req.user?.role },
      );
    }

    const where: any = {};
    if (status) {
      where.status = status;
    }

    const [reviews, total] = await Promise.all([
      this.prisma.review.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
        include: { media: true },
      }),
      this.prisma.review.count({ where }),
    ]);

    return {
      data: reviews,
      meta: createPaginationMeta(total, page, limit),
    };
  }

  @Put(':id/status')
  async updateStatus(
    @Param('id') id: string,
    @Query('status') status: 'PUBLISHED' | 'HIDDEN' | 'DELETED',
    @Req() req: any,
  ) {
    if (req.user.primaryRole !== 'ADMIN') {
      throw new ForbiddenAppException(
        'Akses ditolak: Hanya admin yang diizinkan',
        ErrorCode.FORBIDDEN,
        { role: req.user?.role },
      );
    }

    if (!['PUBLISHED', 'HIDDEN', 'DELETED'].includes(status)) {
      throw new BadRequestAppException(
        'Status tidak valid',
        ErrorCode.BAD_REQUEST,
        { status },
      );
    }

    const updated = await this.prisma.review.update({
      where: { id },
      data: { status },
    });

    return updated;
  }
}
