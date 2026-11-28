import { Injectable, Inject, BadRequestException, HttpStatus } from '@nestjs/common';
import { FILE_STORAGE_PORT } from '../../ports/file-storage.port.js';
import type { IFileStoragePort } from '../../ports/file-storage.port.js';
import { AppException, BadRequestAppException } from '../../exceptions/app.exception.js';
import { ErrorCode } from '../../exceptions/error-codes.js';
import {
  MediaUploadPolicy,
  parseImageDimensions,
  verifyFileMagicBytes,
} from './media-upload.policy.js';

export interface UploadedMediaResult {
  fileId: string;
  url: string;
  public_url: string;
  originalName: string;
  mimeType: string;
  size: number;
  isOptimized: boolean;
}

@Injectable()
export class FileUploaderService {
  constructor(
    @Inject(FILE_STORAGE_PORT)
    private readonly fileStorage: IFileStoragePort,
  ) {}

  /**
   * Policy-driven, stream-limited & magic-byte-verified upload pipeline.
   * Returns a single canonical camelCase + backward-compatible response shape.
   */
  async uploadWithPolicy(
    req: any,
    targetFolder: string,
    policy: Omit<MediaUploadPolicy, 'resolveFolder'>,
    fileStorageOverride?: IFileStoragePort,
  ): Promise<UploadedMediaResult> {
    if (!req.isMultipart || !req.isMultipart()) {
      throw new BadRequestAppException(
        'Request harus berupa multipart/form-data',
        ErrorCode.BAD_REQUEST,
      );
    }

    const maxBytes = policy.maxFileSizeBytes;
    const maxMb = Number((maxBytes / (1024 * 1024)).toFixed(1));

    let data: any;
    let buffer: Buffer;

    try {
      data = await req.file({
        limits: {
          fileSize: maxBytes,
          files: 1,
        },
      });

      if (!data) {
        throw new BadRequestAppException(
          'File tidak ditemukan dalam form-data',
          ErrorCode.BAD_REQUEST,
        );
      }

      buffer = await data.toBuffer();
    } catch (err: any) {
      if (err instanceof AppException) {
        throw err;
      }
      const code = String(err?.code || '');
      const msg = String(err?.message || '').toLowerCase();
      if (
        code === 'FST_REQ_FILE_TOO_LARGE' ||
        msg.includes('file too large') ||
        msg.includes('size limit')
      ) {
        throw new AppException({
          code: ErrorCode.MEDIA_TOO_LARGE,
          message: `Ukuran file melebihi batas maksimal ${maxMb} MB`,
          status: HttpStatus.PAYLOAD_TOO_LARGE,
          details: { maxFileSizeBytes: maxBytes },
        });
      }
      throw new BadRequestAppException(
        'Gagal membaca stream file yang diunggah',
        ErrorCode.BAD_REQUEST,
      );
    }

    if (data.file?.truncated || buffer.length > maxBytes) {
      throw new AppException({
        code: ErrorCode.MEDIA_TOO_LARGE,
        message: `Ukuran file melebihi batas maksimal ${maxMb} MB`,
        status: HttpStatus.PAYLOAD_TOO_LARGE,
        details: { maxFileSizeBytes: maxBytes },
      });
    }

    if (buffer.length === 0) {
      throw new BadRequestAppException(
        'File kosong dan tidak dapat diproses',
        ErrorCode.BAD_REQUEST,
      );
    }

    const detectedMime = verifyFileMagicBytes(
      buffer,
      data.mimetype || '',
      policy.allowedMimeTypes,
    );

    if (detectedMime.startsWith('image/') && policy.maxDimensionPx) {
      const dims = parseImageDimensions(buffer, detectedMime);
      if (
        dims &&
        (dims.width <= 0 ||
          dims.height <= 0 ||
          dims.width > policy.maxDimensionPx ||
          dims.height > policy.maxDimensionPx)
      ) {
        throw new AppException({
          code: ErrorCode.MEDIA_TYPE_NOT_ALLOWED,
          message: `Dimensi gambar (${dims.width}x${dims.height}px) melebihi batas maksimal ${policy.maxDimensionPx}x${policy.maxDimensionPx}px`,
          status: HttpStatus.UNSUPPORTED_MEDIA_TYPE,
          details: { width: dims.width, height: dims.height, maxDimensionPx: policy.maxDimensionPx },
        });
      }
    }

    const safeFilename = String(data.filename || 'upload')
      .replace(/[^\w.-]+/g, '_')
      .slice(0, 120);

    const storage = fileStorageOverride ?? this.fileStorage;
    const uploadResult = await storage.uploadFile(
      {
        buffer,
        originalname: safeFilename,
        mimetype: detectedMime,
      },
      targetFolder,
    );

    return {
      fileId: uploadResult.file_id,
      url: uploadResult.public_url,
      public_url: uploadResult.public_url,
      originalName: uploadResult.original_name || safeFilename,
      mimeType: uploadResult.mime_type || detectedMime,
      size: uploadResult.size ?? buffer.length,
      isOptimized: Boolean(uploadResult.is_optimized),
    };
  }

  /**
   * Ekstrak file dari FastifyRequest dan upload sebagai gambar
   */
  async uploadImageFromRequest(
    req: any,
    targetFolder: string,
    options?: {
      allowedMimeTypes?: string[];
      maxFileSizeBytes?: number;
    },
  ) {
    if (!req.isMultipart || !req.isMultipart()) {
      throw new BadRequestException('Request harus berupa multipart/form-data');
    }

    const data = await req.file();
    if (!data) {
      throw new BadRequestException('File tidak ditemukan dalam form-data');
    }

    if (!data.mimetype.startsWith('image/')) {
      throw new BadRequestException('Hanya file gambar yang diperbolehkan');
    }

    if (
      options?.allowedMimeTypes &&
      options.allowedMimeTypes.length > 0 &&
      !options.allowedMimeTypes.includes(data.mimetype)
    ) {
      throw new BadRequestException(
        `Format gambar tidak didukung. Gunakan: ${options.allowedMimeTypes.join(', ')}`,
      );
    }

    const buffer = await data.toBuffer();
    if (options?.maxFileSizeBytes && buffer.length > options.maxFileSizeBytes) {
      const maxMb = Math.round(options.maxFileSizeBytes / (1024 * 1024));
      throw new BadRequestException(
        `Ukuran file gambar melebihi batas maksimal ${maxMb}MB`,
      );
    }

    const filePayload = {
      buffer,
      originalname: data.filename,
      mimetype: data.mimetype,
    };

    const uploadResult = await this.fileStorage.uploadFile(
      filePayload,
      targetFolder,
    );
    return { data: uploadResult };
  }

  /**
   * Ekstrak file apa saja (Document, Image, Audio) dari FastifyRequest
   */
  async uploadGenericFileFromRequest(
    req: any,
    targetFolder: string,
    allowedMimeTypes?: string[],
  ) {
    if (!req.isMultipart || !req.isMultipart()) {
      throw new BadRequestException('Request harus berupa multipart/form-data');
    }

    const data = await req.file();
    if (!data) {
      throw new BadRequestException('File tidak ditemukan dalam form-data');
    }

    if (allowedMimeTypes && allowedMimeTypes.length > 0) {
      if (!allowedMimeTypes.includes(data.mimetype)) {
        throw new BadRequestException(
          `Tipe file tidak diizinkan. Gunakan: ${allowedMimeTypes.join(', ')}`,
        );
      }
    }

    const buffer = await data.toBuffer();
    const filePayload = {
      buffer,
      originalname: data.filename,
      mimetype: data.mimetype,
    };

    return this.uploadFilePayload(filePayload, targetFolder);
  }

  /**
   * Upload file payload langsung dengan auto-multipart untuk video besar
   */
  async uploadFilePayload(
    filePayload: { buffer: Buffer; originalname: string; mimetype: string },
    targetFolder: string,
  ) {
    // Jika file video berukuran > 10MB, otomatis tangani via Multipart Upload File Gateway
    if (filePayload.mimetype.startsWith('video/') && filePayload.buffer.length > 10 * 1024 * 1024) {
      const uploadResult = await this.uploadVideoThroughMultipart(
        filePayload,
        targetFolder,
      );
      return { data: uploadResult };
    }

    const uploadResult = await this.fileStorage.uploadFile(
      filePayload,
      targetFolder,
    );

    return { data: uploadResult };
  }

  /**
   * Helper internal: Memotong buffer video besar menjadi chunk 5MB dan mengunggahnya via multipart
   */
  async uploadVideoThroughMultipart(
    filePayload: { buffer: Buffer; originalname: string; mimetype: string },
    targetFolder: string,
  ) {
    const CHUNK_SIZE = 5 * 1024 * 1024; // 5MB per chunk
    const fileSize = filePayload.buffer.length;
    const initiateResult = await this.fileStorage.initiateMultipartUpload(
      filePayload.originalname,
      filePayload.mimetype,
      fileSize,
      targetFolder,
    );

    const uploadId = initiateResult.uploadId || initiateResult.upload_id;
    const filePath = initiateResult.filePath || initiateResult.file_path;
    const totalParts = Math.ceil(fileSize / CHUNK_SIZE);
    const completedParts: Array<{ part_number: number; etag: string }> = [];

    try {
      for (let i = 1; i <= totalParts; i++) {
        const start = (i - 1) * CHUNK_SIZE;
        const end = Math.min(start + CHUNK_SIZE, fileSize);
        const chunkBuffer = filePayload.buffer.subarray(start, end);

        const partRes = await this.fileStorage.uploadMultipartPart(
          uploadId,
          filePath,
          i,
          {
            buffer: chunkBuffer,
            originalname: `part-${i}`,
            mimetype: 'application/octet-stream',
          },
        );

        completedParts.push({
          part_number: i,
          etag: partRes.etag,
        });
      }

      return await this.fileStorage.completeMultipartUpload(
        uploadId,
        filePath,
        filePayload.originalname,
        fileSize,
        filePayload.mimetype,
        completedParts,
      );
    } catch (error) {
      await this.fileStorage.abortMultipartUpload(uploadId, filePath).catch(() => null);
      throw error;
    }
  }

  // --- Multipart Video Helper ---

  async initiateVideoUpload(
    fileName: string,
    mimeType: string,
    fileSize: number,
    targetFolder: string,
  ) {
    if (!mimeType.startsWith('video/')) {
      throw new BadRequestException('Hanya file video yang diperbolehkan');
    }
    const initiateResult = await this.fileStorage.initiateMultipartUpload(
      fileName,
      mimeType,
      fileSize,
      targetFolder,
    );
    return {
      success: true,
      message: 'Multipart upload untuk video diinisiasi',
      data: initiateResult,
    };
  }

  async uploadVideoPart(
    uploadId: string,
    filePath: string,
    partNumber: number,
    chunkBuffer: Buffer,
    originalName?: string,
    mimeType?: string,
  ) {
    const result = await this.fileStorage.uploadMultipartPart(
      uploadId,
      filePath,
      partNumber,
      {
        buffer: chunkBuffer,
        originalname: originalName || `part-${partNumber}`,
        mimetype: mimeType || 'application/octet-stream',
      },
    );
    return {
      success: true,
      message: `Part ${partNumber} berhasil diunggah`,
      data: {
        partNumber: result.part_number,
        etag: result.etag,
      },
    };
  }

  async completeVideoUpload(
    uploadId: string,
    filePath: string,
    originalName: string,
    size: number,
    mimeType: string,
    parts: any[],
  ) {
    const completeResult = await this.fileStorage.completeMultipartUpload(
      uploadId,
      filePath,
      originalName,
      size,
      mimeType,
      parts,
    );
    return {
      success: true,
      message: 'Video berhasil diunggah dan digabungkan',
      data: completeResult,
    };
  }

  async abortVideoUpload(uploadId: string, filePath: string) {
    const abortResult = await this.fileStorage.abortMultipartUpload(
      uploadId,
      filePath,
    );
    return {
      success: true,
      message: 'Multipart upload video berhasil dibatalkan',
      data: abortResult,
    };
  }
}
