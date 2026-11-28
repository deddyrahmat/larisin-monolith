import { Controller, Post, Param, Req } from '@nestjs/common';
import { FileUploaderService } from '../../../core/infrastructure/file-gateway/file-uploader.service.js';

@Controller()
export class BlogMediaController {
  constructor(private readonly uploaderService: FileUploaderService) {}

  @Post('blogs/:blogId/media/cover')
  async uploadCover(@Param('blogId') blogId: string, @Req() req: any) {
    const safeBlogId = blogId || 'temp';
    return this.uploaderService.uploadImageFromRequest(
      req,
      `blogs/${safeBlogId}/cover`,
    );
  }

  @Post('blogs/:blogId/media/inline')
  async uploadInlineImage(@Param('blogId') blogId: string, @Req() req: any) {
    // Digunakan untuk gambar di dalam konten artikel (WYSIWYG TipTap editor)
    const safeBlogId = blogId || 'temp';
    return this.uploaderService.uploadImageFromRequest(
      req,
      `blogs/${safeBlogId}/inline`,
    );
  }

  @Post('admin/blog/upload')
  async uploadGeneric(@Req() req: any) {
    // Standard endpoint sesuai dokumen 03-api-reference.md
    return this.uploaderService.uploadImageFromRequest(
      req,
      'blogs/uploads',
    );
  }
}

