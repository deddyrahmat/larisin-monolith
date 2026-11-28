import {
  Controller,
  Post,
  Param,
  Req,
  Body,
  Delete,
  UseGuards,
} from '@nestjs/common';
import { FileUploaderService } from '../../../core/infrastructure/file-gateway/file-uploader.service.js';
import { 
  BadRequestAppException, 
  ForbiddenAppException, 
  NotFoundAppException 
} from '../../../core/exceptions/app.exception.js';
import { ErrorCode } from '../../../core/exceptions/error-codes.js';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { ReviewPrismaService } from '../repository/review-prisma.service.js';

@Controller('reviews/:reviewId/media')
export class ReviewMediaController {
  constructor(
    private readonly uploaderService: FileUploaderService,
    private readonly prisma: ReviewPrismaService,
  ) {}

  @UseGuards(JwtAuthGuard)
  @Post('photo')
  async uploadPhoto(@Param('reviewId') reviewId: string, @Req() req: any) {
    const review = await this.prisma.review.findUnique({
      where: { id: reviewId },
    });

    if (!review) {
      throw new NotFoundAppException('Ulasan tidak ditemukan.', ErrorCode.REVIEW_NOT_FOUND, { reviewId });
    }

    if (review.userId !== req.user.userId) {
      throw new ForbiddenAppException('Bukan pemilik ulasan.', ErrorCode.FORBIDDEN, { reviewId });
    }

    const uploadResult = await this.uploaderService.uploadImageFromRequest(
      req,
      `reviews/${reviewId}/photos`,
    );

    const mediaData = uploadResult.data;

    const reviewMedia = await this.prisma.reviewMedia.create({
      data: {
        reviewId,
        type: 'IMAGE',
        url: (mediaData as any).public_url || (mediaData as any).url,
        fileId: (mediaData as any).file_id || (mediaData as any).fileId,
      },
    });

    return {
      success: true,
      message: 'Foto berhasil diunggah',
      data: {
        id: reviewMedia.id,
        reviewId: reviewMedia.reviewId,
        type: reviewMedia.type,
        url: reviewMedia.url,
        fileId: reviewMedia.fileId,
        createdAt: reviewMedia.createdAt,
      },
    };
  }

  @UseGuards(JwtAuthGuard)
  @Post('video/initiate')
  async initiateVideoUpload(
    @Param('reviewId') reviewId: string,
    @Body() body: { fileName: string; mimeType: string; fileSize: number },
    @Req() req: any,
  ) {
    if (!body.fileName || !body.mimeType || !body.fileSize) {
      throw new BadRequestAppException(
        'fileName, mimeType, dan fileSize wajib diisi',
        ErrorCode.BAD_REQUEST,
        { body },
      );
    }

    const review = await this.prisma.review.findUnique({
      where: { id: reviewId },
    });

    if (!review || review.userId !== req.user.userId) {
      throw new ForbiddenAppException('Akses ditolak.', ErrorCode.FORBIDDEN, { reviewId });
    }

    const targetFolder = `reviews/${reviewId}/videos`;
    const initiateResponse = await this.uploaderService.initiateVideoUpload(
      body.fileName,
      body.mimeType,
      body.fileSize,
      targetFolder,
    );

    const initiateData = initiateResponse.data;
    const totalParts = Math.ceil(body.fileSize / (5 * 1024 * 1024));

    const session = await this.prisma.videoUploadSession.create({
      data: {
        userId: req.user.userId,
        reviewId,
        uploadId: initiateData.uploadId || initiateData.upload_id,
        filePath: initiateData.filePath || initiateData.file_path,
        fileName: body.fileName,
        fileSize: body.fileSize,
        mimeType: body.mimeType,
        totalParts,
        completedParts: [],
        status: 'INITIATED',
        expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000), // 24 hours
      },
    });

    // Mapping File Gateway snake_case to Frontend camelCase standardization.
    // Jika File Gateway tidak mengembalikan list parts (hanya upload_id & file_path),
    // generate fallback parts secara deterministik agar loop chunk frontend selalu berjalan.
    const mappedParts =
      Array.isArray(initiateData.parts) && initiateData.parts.length > 0
        ? initiateData.parts.map((p: any, idx: number) => ({
            partNumber: Number(p.part_number || p.partNumber || idx + 1),
            uploadUrl: p.upload_url || p.uploadUrl || '',
          }))
        : Array.from({ length: totalParts }, (_, idx) => ({
            partNumber: idx + 1,
            uploadUrl: '',
          }));

    return {
      success: true,
      data: {
        sessionId: session.id,
        uploadId: session.uploadId,
        filePath: session.filePath,
        parts: mappedParts,
        totalParts: session.totalParts,
        expiresAt: session.expiresAt,
      },
    };
  }

  @UseGuards(JwtAuthGuard)
  @Post('video/part')
  async uploadVideoPart(@Param('reviewId') reviewId: string, @Req() req: any) {
    if (!req.isMultipart || !req.isMultipart()) {
      throw new BadRequestAppException(
        'Request harus berupa multipart/form-data',
        ErrorCode.BAD_REQUEST,
        {},
      );
    }

    const partsIterator = req.parts();
    let sessionId: string | null = null;
    let partNumber: number | null = null;
    let chunkBuffer: Buffer | null = null;
    let filename = 'chunk';
    let mimetype = 'application/octet-stream';

    for await (const part of partsIterator) {
      if (part.type === 'file') {
        filename = part.filename;
        mimetype = part.mimetype;
        chunkBuffer = await part.toBuffer();
      } else {
        if (part.fieldname === 'sessionId') sessionId = part.value as string;
        if (part.fieldname === 'partNumber') partNumber = parseInt(part.value as string, 10);
      }
    }

    if (!sessionId || !partNumber || !chunkBuffer) {
      throw new BadRequestAppException(
        'sessionId, partNumber, dan file part wajib dikirim',
        ErrorCode.BAD_REQUEST,
        { sessionId, partNumber },
      );
    }

    const session = await this.prisma.videoUploadSession.findUnique({
      where: { id: sessionId },
    });

    if (!session || session.userId !== req.user.userId || session.reviewId !== reviewId) {
      throw new ForbiddenAppException('Sesi tidak valid.', ErrorCode.FORBIDDEN, { sessionId });
    }

    if (session.status !== 'INITIATED' && session.status !== 'UPLOADING') {
      throw new BadRequestAppException('Status sesi tidak mengizinkan upload part.', ErrorCode.BAD_REQUEST, {});
    }

    if (session.status === 'INITIATED') {
      await this.prisma.videoUploadSession.update({
        where: { id: session.id },
        data: { status: 'UPLOADING' },
      });
    }

    return this.uploaderService.uploadVideoPart(
      session.uploadId,
      session.filePath,
      partNumber,
      chunkBuffer,
      filename,
      mimetype,
    );
  }

  @UseGuards(JwtAuthGuard)
  @Post('video/abort')
  async abortVideoUpload(
    @Param('reviewId') reviewId: string,
    @Body() body: { sessionId: string },
    @Req() req: any,
  ) {
    if (!body?.sessionId) {
      throw new BadRequestAppException('sessionId wajib diisi', ErrorCode.BAD_REQUEST, {});
    }

    const session = await this.prisma.videoUploadSession.findUnique({
      where: { id: body.sessionId },
    });

    if (!session || session.userId !== req.user.userId || session.reviewId !== reviewId) {
      throw new ForbiddenAppException('Sesi tidak valid.', ErrorCode.FORBIDDEN, { sessionId: body.sessionId });
    }

    await this.uploaderService.abortVideoUpload(session.uploadId, session.filePath);

    await this.prisma.videoUploadSession.update({
      where: { id: session.id },
      data: { status: 'ABORTED' },
    });

    return {
      success: true,
      message: 'Sesi upload video berhasil dibatalkan.',
    };
  }

  @UseGuards(JwtAuthGuard)
  @Post('video/complete')
  async completeVideoUpload(
    @Param('reviewId') reviewId: string,
    @Body()
    body: {
      sessionId: string;
      parts: any[];
      thumbnail?: string;
      thumbnailUrl?: string;
      duration?: number;
    },
    @Req() req: any,
  ) {
    const session = await this.prisma.videoUploadSession.findUnique({
      where: { id: body.sessionId },
    });

    if (!session || session.userId !== req.user.userId || session.reviewId !== reviewId) {
      throw new ForbiddenAppException('Sesi tidak valid.', ErrorCode.FORBIDDEN, { sessionId: body.sessionId });
    }

    // Idempotent recovery: jika sesi sudah berstatus COMPLETED sebelumnya, kembalikan media yang sudah tersimpan
    if (session.status === 'COMPLETED' && session.publicUrl) {
      const existingMedia = await this.prisma.reviewMedia.findFirst({
        where: {
          reviewId,
          type: 'VIDEO',
          url: session.publicUrl,
        },
      });

      if (existingMedia) {
        return {
          success: true,
          message: 'Video sudah berhasil diunggah sebelumnya (idempoten)',
          data: {
            id: existingMedia.id,
            reviewId: existingMedia.reviewId,
            type: existingMedia.type,
            url: existingMedia.url,
            thumbnail: existingMedia.thumbnail,
            thumbnailUrl: existingMedia.thumbnail,
            duration: body.duration ?? null,
            fileId: existingMedia.fileId,
            sessionId: session.id,
          },
        };
      }
    }

    if (session.status === 'ABORTED') {
      throw new BadRequestAppException('Sesi upload video telah dibatalkan.', ErrorCode.BAD_REQUEST, { sessionId: body.sessionId });
    }

    if (!Array.isArray(body.parts) || body.parts.length === 0) {
      throw new BadRequestAppException(
        'Daftar parts wajib dikirim dan tidak boleh kosong untuk menyelesaikan upload video.',
        ErrorCode.BAD_REQUEST,
        { sessionId: body.sessionId },
      );
    }

    await this.prisma.videoUploadSession.update({
      where: { id: session.id },
      data: { status: 'COMPLETING' },
    });

    try {
      // Mapping Frontend camelCase to File Gateway snake_case standardization
      const mappedParts = body.parts?.map((p: any) => ({
        part_number: p.partNumber || p.part_number,
        etag: p.etag,
      })) || [];

      const completeResponse = await this.uploaderService.completeVideoUpload(
        session.uploadId,
        session.filePath,
        session.fileName,
        session.fileSize,
        session.mimeType,
        mappedParts,
      );

      const completeData = completeResponse.data;

      const reviewMedia = await this.prisma.$transaction(async (prisma) => {
        const media = await prisma.reviewMedia.create({
          data: {
            reviewId: session.reviewId,
            type: 'VIDEO',
            url: completeData.public_url || completeData.publicUrl || completeData.url,
            fileId: completeData.file_id || completeData.fileId,
            thumbnail: body.thumbnail || body.thumbnailUrl || null,
          },
        });

        await prisma.videoUploadSession.update({
          where: { id: session.id },
          data: {
            status: 'COMPLETED',
            fileId: media.fileId,
            publicUrl: media.url,
            completedParts: body.parts,
          },
        });

        return media;
      });

      return {
        success: true,
        message: 'Video berhasil diunggah',
        data: {
          id: reviewMedia.id,
          reviewId: reviewMedia.reviewId,
          type: reviewMedia.type,
          url: reviewMedia.url,
          thumbnail: reviewMedia.thumbnail,
          thumbnailUrl: reviewMedia.thumbnail,
          duration: body.duration ?? null,
          fileId: reviewMedia.fileId,
          sessionId: session.id,
        },
      };
    } catch (error: any) {
      await this.prisma.videoUploadSession.update({
        where: { id: session.id },
        data: { status: 'FAILED', failReason: error.message },
      });
      throw error;
    }
  }

  @UseGuards(JwtAuthGuard)
  @Delete(':mediaId')
  async deleteMedia(
    @Param('reviewId') reviewId: string,
    @Param('mediaId') mediaId: string,
    @Req() req: any,
  ) {
    const review = await this.prisma.review.findUnique({
      where: { id: reviewId },
      include: { media: true },
    });

    if (!review || review.userId !== req.user.userId) {
      throw new ForbiddenAppException('Akses ditolak.', ErrorCode.FORBIDDEN, { reviewId });
    }

    const now = new Date();
    if (review.editableUntil && review.editableUntil < now) {
      throw new BadRequestAppException('Waktu edit sudah berakhir.', ErrorCode.BAD_REQUEST, { reviewId });
    }

    const media = review.media.find(m => m.id === mediaId);
    if (!media) {
      throw new NotFoundAppException('Media tidak ditemukan.', ErrorCode.NOT_FOUND, { mediaId });
    }

    // In a real scenario, we would also call FileGateway to delete the physical file.
    // For now, we clean up the database record.
    await this.prisma.reviewMedia.delete({
      where: { id: media.id },
    });

    return {
      success: true,
      message: 'Media berhasil dihapus.',
    };
  }
}
