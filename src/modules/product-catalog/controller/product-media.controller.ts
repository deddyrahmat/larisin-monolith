import {
  Controller,
  Post,
  Param,
  Req,
  Body,
} from '@nestjs/common';
import { FileUploaderService } from '../../../core/infrastructure/file-gateway/file-uploader.service.js';
import { BadRequestAppException } from '../../../core/exceptions/app.exception.js';
import { ErrorCode } from '../../../core/exceptions/error-codes.js';

@Controller('products/:productId/media')
export class ProductMediaController {
  constructor(private readonly uploaderService: FileUploaderService) {}

  @Post('image')
  async uploadImage(@Param('productId') productId: string, @Req() req: any) {
    const targetFolder = `products/${productId}/images`;
    return this.uploaderService.uploadImageFromRequest(req, targetFolder);
  }

  @Post('video/initiate')
  async initiateVideoUpload(
    @Param('productId') productId: string,
    @Body() body: { fileName: string; mimeType: string; fileSize: number },
  ) {
    if (!body.fileName || !body.mimeType || !body.fileSize) {
      throw new BadRequestAppException(
        'fileName, mimeType, dan fileSize wajib diisi',
        ErrorCode.BAD_REQUEST,
        { body },
      );
    }
    const targetFolder = `products/${productId}/videos`;
    return this.uploaderService.initiateVideoUpload(
      body.fileName,
      body.mimeType,
      body.fileSize,
      targetFolder,
    );
  }

  @Post('video/complete')
  async completeVideoUpload(
    @Body()
    body: {
      uploadId: string;
      filePath: string;
      originalName: string;
      size: number;
      mimeType: string;
      parts: any[];
    },
  ) {
    return this.uploaderService.completeVideoUpload(
      body.uploadId,
      body.filePath,
      body.originalName,
      body.size,
      body.mimeType,
      body.parts,
    );
  }
}
