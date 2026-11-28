import {
  Controller,
  Get,
  Post,
  Param,
  Query,
  Req,
  Body,
  UseGuards,
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';
import { MessageService } from '../service/message.service.js';
import { RoomService } from '../service/room.service.js';
import { FileUploaderService } from '../../../core/infrastructure/file-gateway/file-uploader.service.js';
import { RedisService } from '../../notification/service/redis.service.js';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';

@Controller('chat/rooms/:roomId')
@UseGuards(JwtAuthGuard)
export class MessageController {
  constructor(
    private readonly messageService: MessageService,
    private readonly roomService: RoomService,
    private readonly uploaderService: FileUploaderService,
    private readonly redisService: RedisService,
  ) {}

  @Get('messages')
  async getMessages(
    @Param('roomId') roomId: string,
    @Req() request: any,
    @Query('cursor') cursor?: string,
    @Query('limit') limit = '30',
  ) {
    const userId = request.user?.sub || request.user?.id;
    const hasAccess = await this.roomService.validateRoomAccess(roomId, userId);
    if (!hasAccess) {
      throw new ForbiddenException({
        code: 'ACCESS_DENIED',
        message: 'Tidak memiliki akses ke percakapan ini',
      });
    }

    const room = await this.roomService.findDetailById(roomId);
    const parsedLimit = Math.min(50, Math.max(1, parseInt(limit, 10) || 30));
    const result = await this.messageService.getMessageHistory(
      roomId,
      userId,
      cursor,
      parsedLimit,
      room?.shopId,
    );
    return {
      data: {
        messages: result.messages,
        pagination: {
          hasMore: result.hasMore,
          nextCursor: result.nextCursor,
          limit: parsedLimit,
        },
      },
      meta: { cursor, limit: parsedLimit },
    };
  }

  /**
   * Endpoint resmi Upload File Chat (Single / Small File / Video Auto-Chunk)
   * POST /api/v1/chat/rooms/:roomId/upload
   */
  @Post('upload')
  async uploadFile(@Param('roomId') roomId: string, @Req() req: any) {
    const userId = req.user?.sub;
    const hasAccess = await this.roomService.validateRoomAccess(roomId, userId);
    if (!hasAccess) {
      throw new ForbiddenException({
        code: 'ACCESS_DENIED',
        message: 'Tidak memiliki akses ke room ini',
      });
    }

    if (!req.isMultipart || !req.isMultipart()) {
      throw new BadRequestException('Request harus berupa multipart/form-data');
    }

    const data = await req.file();
    if (!data) {
      throw new BadRequestException('File tidak ditemukan dalam form-data');
    }

    const allowedMimes = [
      'image/jpeg',
      'image/png',
      'image/webp',
      'image/gif',
      'video/mp4',
      'video/webm',
      'video/quicktime',
      'video/x-msvideo',
      'video/x-matroska',
      'application/pdf',
    ];

    if (!allowedMimes.includes(data.mimetype)) {
      throw new BadRequestException(
        `Tipe file tidak didukung (${data.mimetype}). Gunakan JPG, PNG, WebP, GIF, MP4, WebM, MOV, atau PDF.`,
      );
    }

    const buffer = await data.toBuffer();
    const isVideo = data.mimetype.startsWith('video/');
    const isImage = data.mimetype.startsWith('image/');
    const isPdf = data.mimetype === 'application/pdf';

    // Validasi ukuran spesifik per tipe file sesuai standar industri
    if (isVideo && buffer.length > 50 * 1024 * 1024) {
      throw new BadRequestException('Ukuran video maksimal 50MB');
    }
    if (isImage && buffer.length > 10 * 1024 * 1024) {
      throw new BadRequestException('Ukuran gambar maksimal 10MB');
    }
    if (isPdf && buffer.length > 20 * 1024 * 1024) {
      throw new BadRequestException('Ukuran PDF maksimal 20MB');
    }

    const filePayload = {
      buffer,
      originalname: data.filename,
      mimetype: data.mimetype,
    };

    const uploadResponse = await this.uploaderService.uploadFilePayload(
      filePayload,
      `chats/${roomId}/attachments`,
    );
    const uploadResult = uploadResponse.data as any;

    const mediaType = isVideo ? 'VIDEO' : isImage ? 'IMAGE' : 'DOCUMENT';

    return {
      success: true,
      message: 'File berhasil diunggah',
      data: {
        url: uploadResult.public_url || uploadResult.url,
        type: mediaType,
        metadata: {
          filename: uploadResult.original_name || data.filename,
          size: uploadResult.size || buffer.length,
          mimeType: uploadResult.mime_type || data.mimetype,
          fileId: uploadResult.file_id,
        },
      },
    };
  }

  /**
   * Langkah 1 Multipart Video Chat: Inisiasi
   * POST /api/v1/chat/rooms/:roomId/upload/video/initiate
   */
  @Post('upload/video/initiate')
  async initiateVideoUpload(
    @Param('roomId') roomId: string,
    @Body() body: { fileName: string; mimeType: string; fileSize: number },
    @Req() req: any,
  ) {
    const userId = req.user?.sub;
    const hasAccess = await this.roomService.validateRoomAccess(roomId, userId);
    if (!hasAccess) {
      throw new ForbiddenException({
        code: 'ACCESS_DENIED',
        message: 'Tidak memiliki akses ke room ini',
      });
    }

    if (!body.fileName || !body.mimeType || !body.fileSize) {
      throw new BadRequestException('fileName, mimeType, dan fileSize wajib diisi');
    }

    if (body.fileSize > 50 * 1024 * 1024) {
      throw new BadRequestException('Ukuran video maksimal 50MB');
    }

    const targetFolder = `chats/${roomId}/videos`;
    const initRes = await this.uploaderService.initiateVideoUpload(
      body.fileName,
      body.mimeType,
      body.fileSize,
      targetFolder,
    );

    const initData = initRes.data;
    const sessionId = crypto.randomUUID();
    const totalParts = Math.ceil(body.fileSize / (5 * 1024 * 1024));

    const sessionPayload = {
      sessionId,
      userId,
      roomId,
      uploadId: initData.uploadId || initData.upload_id,
      filePath: initData.filePath || initData.file_path,
      fileName: body.fileName,
      fileSize: body.fileSize,
      mimeType: body.mimeType,
      totalParts,
    };

    // Simpan sesi di Redis selama 24 jam (86400 detik)
    await this.redisService.set(
      `chat_video_session:${sessionId}`,
      JSON.stringify(sessionPayload),
      86400,
    );

    const mappedParts =
      initData.parts?.map((p: any) => ({
        partNumber: p.part_number || p.partNumber,
        uploadUrl: p.upload_url || p.uploadUrl,
      })) || [];

    return {
      success: true,
      data: {
        sessionId,
        uploadId: sessionPayload.uploadId,
        filePath: sessionPayload.filePath,
        parts: mappedParts,
        totalParts,
        expiresAt: new Date(Date.now() + 86400 * 1000).toISOString(),
      },
    };
  }

  /**
   * Langkah 1.5 Multipart Video Chat: Upload Part
   * POST /api/v1/chat/rooms/:roomId/upload/video/part
   */
  @Post('upload/video/part')
  async uploadVideoPart(@Param('roomId') roomId: string, @Req() req: any) {
    const userId = req.user?.sub;
    const hasAccess = await this.roomService.validateRoomAccess(roomId, userId);
    if (!hasAccess) {
      throw new ForbiddenException({
        code: 'ACCESS_DENIED',
        message: 'Tidak memiliki akses ke room ini',
      });
    }

    if (!req.isMultipart || !req.isMultipart()) {
      throw new BadRequestException('Request harus berupa multipart/form-data');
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
        if (part.fieldname === 'partNumber')
          partNumber = parseInt(part.value as string, 10);
      }
    }

    if (!sessionId || !partNumber || !chunkBuffer) {
      throw new BadRequestException(
        'sessionId, partNumber, dan file part wajib dikirim',
      );
    }

    const rawSession = await this.redisService.get(
      `chat_video_session:${sessionId}`,
    );
    if (!rawSession) {
      throw new BadRequestException('Sesi upload video tidak valid atau kadaluarsa');
    }

    const session = JSON.parse(rawSession);
    if (session.roomId !== roomId || session.userId !== userId) {
      throw new ForbiddenException('Akses sesi tidak valid');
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

  /**
   * Langkah 2 Multipart Video Chat: Complete
   * POST /api/v1/chat/rooms/:roomId/upload/video/complete
   */
  @Post('upload/video/complete')
  async completeVideoUpload(
    @Param('roomId') roomId: string,
    @Body() body: { sessionId: string; parts: any[] },
    @Req() req: any,
  ) {
    const userId = req.user?.sub;
    const hasAccess = await this.roomService.validateRoomAccess(roomId, userId);
    if (!hasAccess) {
      throw new ForbiddenException({
        code: 'ACCESS_DENIED',
        message: 'Tidak memiliki akses ke room ini',
      });
    }

    const rawSession = await this.redisService.get(
      `chat_video_session:${body.sessionId}`,
    );
    if (!rawSession) {
      throw new BadRequestException('Sesi upload video tidak valid atau kadaluarsa');
    }

    const session = JSON.parse(rawSession);
    if (session.roomId !== roomId || session.userId !== userId) {
      throw new ForbiddenException('Akses sesi tidak valid');
    }

    const mappedParts =
      body.parts?.map((p: any) => ({
        part_number: p.partNumber || p.part_number,
        etag: p.etag,
      })) || [];

    const completeRes = await this.uploaderService.completeVideoUpload(
      session.uploadId,
      session.filePath,
      session.fileName,
      session.fileSize,
      session.mimeType,
      mappedParts,
    );

    const completeData = completeRes.data;
    await this.redisService.del(`chat_video_session:${body.sessionId}`);

    return {
      success: true,
      message: 'Video berhasil diunggah',
      data: {
        url: completeData.public_url || completeData.url,
        type: 'VIDEO',
        metadata: {
          filename: session.fileName,
          size: session.fileSize,
          mimeType: session.mimeType,
          fileId: completeData.file_id,
        },
      },
    };
  }

  /**
   * Langkah Batal Multipart Video Chat: Abort
   * POST /api/v1/chat/rooms/:roomId/upload/video/abort
   */
  @Post('upload/video/abort')
  async abortVideoUpload(
    @Param('roomId') roomId: string,
    @Body() body: { sessionId: string },
    @Req() req: any,
  ) {
    const userId = req.user?.sub;
    const rawSession = await this.redisService.get(
      `chat_video_session:${body.sessionId}`,
    );
    if (rawSession) {
      const session = JSON.parse(rawSession);
      if (session.roomId === roomId && session.userId === userId) {
        await this.uploaderService
          .abortVideoUpload(session.uploadId, session.filePath)
          .catch(() => null);
        await this.redisService.del(`chat_video_session:${body.sessionId}`);
      }
    }

    return {
      success: true,
      message: 'Sesi upload video berhasil dibatalkan',
    };
  }
}