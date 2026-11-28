import {
  Controller,
  Post,
  Delete,
  Param,
  Body,
  UseGuards,
  Req,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { CommentService } from '../service/comment.service.js';

@Controller('reviews/:reviewId/comments')
@UseGuards(JwtAuthGuard)
export class CommentController {
  constructor(private readonly commentService: CommentService) {}

  @Post()
  async addComment(
    @Param('reviewId') reviewId: string,
    @Body() body: { content: string; parentId?: string },
    @Req() req: any,
  ) {
    const userId = req.user.userId;
    const role =
      req.user.primaryRole === 'VENDOR'
        ? 'SELLER'
        : req.user.primaryRole === 'ADMIN'
          ? 'ADMIN'
          : 'BUYER';
    return this.commentService.addComment(
      userId,
      role as any,
      reviewId,
      body.content,
      body.parentId,
    );
  }

  @Delete(':commentId')
  @HttpCode(HttpStatus.OK)
  async deleteComment(@Param('commentId') commentId: string, @Req() req: any) {
    const userId = req.user.userId;
    const role = req.user.role;

    await this.commentService.deleteComment(commentId, userId, role);
    return { message: 'Komentar berhasil dihapus' };
  }
}
