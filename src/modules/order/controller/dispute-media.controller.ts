import {
  Controller,
  Post,
  Param,
  Req,
  Body,
  UseGuards,
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { FileUploaderService } from '../../../core/infrastructure/file-gateway/file-uploader.service.js';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { OrderPrismaService } from '../repository/order-prisma.service.js';

@Controller('orders/suborder/:subOrderId/dispute/media')
export class DisputeMediaController {
  constructor(
    private readonly uploaderService: FileUploaderService,
    private readonly prisma: OrderPrismaService,
  ) {}

  /**
   * Helper internal untuk memvalidasi kepemilikan atau hak akses SubOrder
   */
  private async validateAccess(subOrderId: string, user: any) {
    const subOrder = await this.prisma.subOrder.findUnique({
      where: { id: subOrderId },
      include: { parentOrder: true },
    });

    if (!subOrder) {
      throw new NotFoundException('SubOrder tidak ditemukan');
    }

    const userId = user?.id || user?.userId;
    const isBuyer = subOrder.userId === userId || subOrder.parentOrder?.userId === userId;
    const isSeller = subOrder.shopId === user?.shopId;
    const isAdmin =
      user?.roles?.includes('admin') ||
      user?.roles?.includes('superadmin') ||
      user?.global_permissions?.includes('order:manage_all');

    if (!isBuyer && !isSeller && !isAdmin) {
      throw new ForbiddenException('Akses ditolak: Anda tidak memiliki akses ke pesanan ini');
    }

    return { subOrder, isBuyer, isSeller, isAdmin };
  }

  /**
   * Upload foto bukti kendala (Pembeli) atau foto bukti sanggahan/packing (Penjual)
   * Terhubung ke File Gateway MinIO (Auto-compress WebP kualitas 80, Max 10MB)
   */
  @UseGuards(JwtAuthGuard)
  @Post('photo')
  async uploadPhoto(
    @Param('subOrderId') subOrderId: string,
    @Req() req: any,
  ) {
    await this.validateAccess(subOrderId, req.user);

    const targetFolder = `orders/disputes/${subOrderId}/photos`;
    const res = await this.uploaderService.uploadImageFromRequest(req, targetFolder);
    const data = res.data as any;

    return {
      success: true,
      message: 'Foto bukti berhasil diunggah ke File Gateway',
      data: {
        fileId: data.file_id || data.fileId,
        url: data.public_url || data.url,
        type: 'IMAGE',
        originalName: data.original_name,
        mimeType: data.mime_type,
        size: data.size,
      },
    };
  }

  /**
   * Upload media serbaguna (Foto atau Video pendek hingga 50MB)
   * Otomatis memicu multipart background jika file video > 10MB
   */
  @UseGuards(JwtAuthGuard)
  @Post('upload')
  async uploadMedia(
    @Param('subOrderId') subOrderId: string,
    @Req() req: any,
  ) {
    await this.validateAccess(subOrderId, req.user);

    const targetFolder = `orders/disputes/${subOrderId}/media`;
    const allowedTypes = [
      'image/jpeg',
      'image/png',
      'image/webp',
      'video/mp4',
      'video/webm',
      'video/quicktime',
    ];

    const res = await this.uploaderService.uploadGenericFileFromRequest(
      req,
      targetFolder,
      allowedTypes,
    );
    const data = res.data as any;
    const isVideo = (data.mime_type || '').startsWith('video/');

    return {
      success: true,
      message: `${isVideo ? 'Video' : 'Foto'} bukti berhasil diunggah`,
      data: {
        fileId: data.file_id || data.fileId,
        url: data.public_url || data.url,
        type: isVideo ? 'VIDEO' : 'IMAGE',
        originalName: data.original_name,
        mimeType: data.mime_type,
        size: data.size,
      },
    };
  }

  /**
   * Inisiasi Multipart Video Unboxing (File Gateway MinIO, Maks 50MB)
   */
  @UseGuards(JwtAuthGuard)
  @Post('video/initiate')
  async initiateVideoUpload(
    @Param('subOrderId') subOrderId: string,
    @Body() body: { fileName: string; mimeType: string; fileSize: number },
    @Req() req: any,
  ) {
    if (!body.fileName || !body.mimeType || !body.fileSize) {
      throw new BadRequestException('fileName, mimeType, dan fileSize wajib diisi');
    }

    if (body.fileSize > 50 * 1024 * 1024) {
      throw new BadRequestException('Ukuran video unboxing maksimal adalah 50MB');
    }

    await this.validateAccess(subOrderId, req.user);

    const targetFolder = `orders/disputes/${subOrderId}/videos`;
    const initiateRes = await this.uploaderService.initiateVideoUpload(
      body.fileName,
      body.mimeType,
      body.fileSize,
      targetFolder,
    );

    const initiateData = initiateRes.data as any;
    const totalParts = Math.ceil(body.fileSize / (5 * 1024 * 1024));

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
      message: 'Multipart video upload diinisiasi',
      data: {
        uploadId: initiateData.upload_id || initiateData.uploadId,
        filePath: initiateData.file_path || initiateData.filePath,
        parts: mappedParts,
        totalParts,
      },
    };
  }

  /**
   * Upload pecahan part video (Stream chunk ke File Gateway)
   */
  @UseGuards(JwtAuthGuard)
  @Post('video/part')
  async uploadVideoPart(
    @Param('subOrderId') subOrderId: string,
    @Req() req: any,
  ) {
    await this.validateAccess(subOrderId, req.user);

    if (!req.isMultipart || !req.isMultipart()) {
      throw new BadRequestException('Request harus berupa multipart/form-data');
    }

    const partsIterator = req.parts();
    let uploadId: string | null = null;
    let filePath: string | null = null;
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
        if (part.fieldname === 'uploadId' || part.fieldname === 'upload_id') {
          uploadId = part.value as string;
        }
        if (part.fieldname === 'filePath' || part.fieldname === 'file_path') {
          filePath = part.value as string;
        }
        if (part.fieldname === 'partNumber' || part.fieldname === 'part_number') {
          partNumber = parseInt(part.value as string, 10);
        }
      }
    }

    if (!uploadId || !filePath || !partNumber || !chunkBuffer) {
      throw new BadRequestException('uploadId, filePath, partNumber, dan file part wajib dikirim');
    }

    const res = await this.uploaderService.uploadVideoPart(
      uploadId,
      filePath,
      partNumber,
      chunkBuffer,
      filename,
      mimetype,
    );

    return res;
  }

  /**
   * Selesaikan multipart upload video dan gabungkan di MinIO
   */
  @UseGuards(JwtAuthGuard)
  @Post('video/complete')
  async completeVideoUpload(
    @Param('subOrderId') subOrderId: string,
    @Body()
    body: {
      uploadId: string;
      filePath: string;
      originalName: string;
      size: number;
      mimeType: string;
      parts: Array<{ partNumber?: number; part_number?: number; etag: string }>;
    },
    @Req() req: any,
  ) {
    if (!body.uploadId || !body.filePath || !body.originalName || !body.size || !body.parts) {
      throw new BadRequestException('Informasi penyelesaian multipart tidak lengkap');
    }

    await this.validateAccess(subOrderId, req.user);

    const normalizedParts = body.parts.map((p) => ({
      part_number: Number(p.part_number || p.partNumber),
      etag: p.etag,
    }));

    const completeRes = await this.uploaderService.completeVideoUpload(
      body.uploadId,
      body.filePath,
      body.originalName,
      body.size,
      body.mimeType,
      normalizedParts,
    );

    const data = completeRes as any;

    return {
      success: true,
      message: 'Video unboxing berhasil digabungkan dan disimpan',
      data: {
        fileId: data.file_id || data.fileId,
        url: data.public_url || data.url,
        type: 'VIDEO',
        size: data.size,
      },
    };
  }

  /**
   * Batalkan multipart upload video
   */
  @UseGuards(JwtAuthGuard)
  @Post('video/abort')
  async abortVideoUpload(
    @Param('subOrderId') subOrderId: string,
    @Body() body: { uploadId: string; filePath: string },
    @Req() req: any,
  ) {
    if (!body.uploadId || !body.filePath) {
      throw new BadRequestException('uploadId dan filePath wajib dikirim');
    }

    await this.validateAccess(subOrderId, req.user);
    await this.uploaderService.abortVideoUpload(body.uploadId, body.filePath);

    return {
      success: true,
      message: 'Multipart video upload dibatalkan',
    };
  }
}
