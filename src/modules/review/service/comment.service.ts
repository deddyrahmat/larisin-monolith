import { Injectable } from '@nestjs/common';
import { ReviewPrismaService } from '../repository/review-prisma.service.js';
import {
  BadRequestAppException,
  NotFoundAppException,
} from '../../../core/exceptions/app.exception.js';
import { ErrorCode } from '../../../core/exceptions/error-codes.js';

@Injectable()
export class CommentService {
  constructor(private readonly prisma: ReviewPrismaService) {}

  async addComment(
    userId: string,
    role: any,
    reviewId: string,
    content: string,
    parentId?: string,
  ) {
    const review = await this.prisma.review.findUnique({
      where: { id: reviewId },
    });

    if (!review) {
      throw new NotFoundAppException(
        'Review not found',
        ErrorCode.REVIEW_NOT_FOUND,
        { reviewId },
      );
    }

    if (parentId) {
      const parentComment = await this.prisma.reviewComment.findUnique({
        where: { id: parentId },
      });
      if (!parentComment || parentComment.reviewId !== reviewId) {
        throw new BadRequestAppException(
          'Invalid parent comment',
          ErrorCode.BAD_REQUEST,
          { reviewId, parentId },
        );
      }
      if (parentComment.parentId) {
        throw new BadRequestAppException(
          'Nested replies are limited to 1 level deep (Reply to top level only)',
          ErrorCode.BAD_REQUEST,
          { reviewId, parentId },
        );
      }
    }

    return this.prisma.reviewComment.create({
      data: {
        userId,
        role,
        reviewId,
        content,
        parentId,
      },
    });
  }

  async deleteComment(commentId: string, userId: string, role: any) {
    const comment = await this.prisma.reviewComment.findUnique({
      where: { id: commentId },
    });

    if (!comment) {
      throw new NotFoundAppException(
        'Comment not found',
        ErrorCode.COMMENT_NOT_FOUND,
        { commentId },
      );
    }

    if (comment.userId !== userId && role !== 'ADMIN') {
      throw new BadRequestAppException(
        'Unauthorized to delete this comment',
        ErrorCode.FORBIDDEN,
        { commentId, userId, role },
      );
    }

    return this.prisma.reviewComment.update({
      where: { id: commentId },
      data: { isDeleted: true },
    });
  }
}
