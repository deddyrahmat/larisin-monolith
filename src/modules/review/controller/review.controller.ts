import {
  Controller,
  Get,
  Post,
  Patch,
  Body,
  Param,
  UseGuards,
  Req,
  Query,
  ParseIntPipe,
  DefaultValuePipe,
} from '@nestjs/common';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { ReviewService } from '../service/review.service.js';
import { UpdateReviewDto } from '../dto/update-review.dto.js';
import { BadRequestAppException } from '../../../core/exceptions/app.exception.js';
import { ErrorCode } from '../../../core/exceptions/error-codes.js';

@Controller('reviews')
export class ReviewController {
  constructor(private readonly reviewService: ReviewService) {}

  @UseGuards(JwtAuthGuard)
  @Get('eligibilities')
  async getEligibilities(
    @Req() req: any,
    @Query('subOrderId') subOrderId?: string,
    @Query('status') status?: string,
  ) {
    const userId = req.user.userId;
    return this.reviewService.getReviewEligibilities(
      userId,
      subOrderId,
      status,
    );
  }

  @UseGuards(JwtAuthGuard)
  @Get('eligibility')
  async getEligibility(
    @Req() req: any,
    @Query('subOrderId') subOrderId?: string,
    @Query('status') status?: string,
  ) {
    const userId = req.user.userId;
    return this.reviewService.getReviewEligibilities(
      userId,
      subOrderId,
      status,
    );
  }

  @UseGuards(JwtAuthGuard)
  @Post()
  async createReview(@Body() body: any, @Req() req: any) {
    const userId = req.user.userId;
    return this.reviewService.createReview(userId, body);
  }

  @UseGuards(JwtAuthGuard)
  @Patch(':id')
  async updateReview(
    @Param('id') id: string,
    @Body() body: UpdateReviewDto,
    @Req() req: any,
  ) {
    const userId = req.user.userId;
    return this.reviewService.updateReview(userId, id, body);
  }

  @UseGuards(JwtAuthGuard)
  @Post(':id/vote')
  async toggleVote(@Param('id') id: string, @Req() req: any) {
    const userId = req.user.userId;
    return this.reviewService.toggleHelpfulVote(id, userId);
  }

  @UseGuards(JwtAuthGuard)
  @Get(':id')
  async getReviewById(@Param('id') id: string, @Req() req: any) {
    const userId = req.user?.userId;
    return this.reviewService.getReviewById(id, userId);
  }

  @Get()
  async getReviews(
    @Query('productId') productId?: string,
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number = 1,
    @Query('limit', new DefaultValuePipe(10), ParseIntPipe) limit: number = 10,
    @Query('rating') rating?: number,
    @Query('withMedia') withMedia?: string,
    @Query('hasMedia') hasMedia?: string,
    @Query('sortBy') sortBy?: 'latest' | 'helpful',
    @Query('sort') sort?: 'recent' | 'helpful' | 'highest' | 'lowest',
  ) {
    if (!productId) {
      throw new BadRequestAppException(
        'Query parameter "productId" is required',
        ErrorCode.BAD_REQUEST,
      );
    }
    const filters = {
      rating: rating ? Number(rating) : undefined,
      withMedia: withMedia === 'true' || hasMedia === 'true',
      sortBy: (sortBy || (sort === 'helpful' ? 'helpful' : 'latest')) as
        'latest' | 'helpful',
    };
    return this.reviewService.getProductReviews(
      productId,
      filters,
      page,
      limit,
    );
  }

  @Get('product/:productId')
  async getProductReviews(
    @Param('productId') productId: string,
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
    @Query('limit', new DefaultValuePipe(10), ParseIntPipe) limit: number,
    @Query('rating') rating?: number,
    @Query('withMedia') withMedia?: string,
    @Query('sortBy') sortBy?: 'latest' | 'helpful',
  ) {
    const filters = {
      rating: rating ? Number(rating) : undefined,
      withMedia: withMedia === 'true',
      sortBy: sortBy || 'latest',
    };
    return this.reviewService.getProductReviews(
      productId,
      filters,
      page,
      limit,
    );
  }
}
