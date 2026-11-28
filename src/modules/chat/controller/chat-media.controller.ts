import {
  Controller,
  Post,
  Param,
  Req,
  UseGuards,
  BadRequestException,
} from '@nestjs/common';
import { FileUploaderService } from '../../../core/infrastructure/file-gateway/file-uploader.service.js';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';

@Controller('chats/:chatId/media')
@UseGuards(JwtAuthGuard)
export class ChatMediaController {
  constructor(private readonly uploaderService: FileUploaderService) {}

  @Post('attachment')
  async uploadAttachment(@Param('chatId') chatId: string, @Req() req: any) {
    const res = await this.uploaderService.uploadGenericFileFromRequest(
      req,
      `chats/${chatId}/attachments`,
    );
    const data = res.data as any;
    const isVideo = (data.mime_type || '').startsWith('video/');
    const isImage = (data.mime_type || '').startsWith('image/');
    const type = isVideo ? 'VIDEO' : isImage ? 'IMAGE' : 'DOCUMENT';

    return {
      success: true,
      message: 'Attachment berhasil diunggah',
      data: {
        url: data.public_url || data.url,
        type,
        metadata: {
          filename: data.original_name,
          size: data.size,
          mimeType: data.mime_type,
          fileId: data.file_id,
        },
      },
    };
  }
}

