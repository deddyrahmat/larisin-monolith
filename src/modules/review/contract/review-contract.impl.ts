import { Injectable } from '@nestjs/common';
import { IReviewContract } from './review.contract.js';
import { ReviewPrismaService } from '../repository/review-prisma.service.js';

@Injectable()
export class ReviewContractImpl implements IReviewContract {
  constructor(private readonly prisma: ReviewPrismaService) {}

  async getProductRatingAggregate(productId: string): Promise<any | null> {
    return this.prisma.productRatingAggregate.findUnique({
      where: { productId },
    });
  }
}
