import {
  InternalServerErrorException,
  BadRequestException,
  Logger,
} from '@nestjs/common';
import { HttpService } from '@nestjs/axios';
import { firstValueFrom } from 'rxjs';
import {
  IFileStoragePort,
  IFile,
  FileGatewayUploadResult,
} from '../../ports/file-storage.port.js';

export class FileGatewayAdapter implements IFileStoragePort {
  private readonly logger = new Logger(FileGatewayAdapter.name);

  constructor(
    private readonly baseUrl: string,
    private readonly token: string,
    private readonly httpService: HttpService,
  ) {}

  private get headers() {
    return {
      Authorization: `Bearer ${this.token}`,
    };
  }

  async uploadFile(
    file: IFile,
    targetFolder?: string,
  ): Promise<FileGatewayUploadResult> {
    const formData = new FormData();
    const blob = new Blob([file.buffer as any], { type: file.mimetype });
    formData.append('file', blob, file.originalname);

    if (targetFolder) {
      formData.append('target_folder', targetFolder);
    }

    try {
      const response = await firstValueFrom(
        this.httpService.post(`${this.baseUrl}/files/upload`, formData, {
          headers: this.headers,
          timeout: 60_000,
        }),
      );

      const result = response.data;

      if (!result.success) {
        throw new BadRequestException(
          result.message || 'Failed to upload file to File Gateway',
        );
      }

      return result.data as FileGatewayUploadResult;
    } catch (error: any) {
      if (error.response && error.response.data && !error.response.data.success) {
         throw new BadRequestException(error.response.data.message || 'Failed to upload file to File Gateway');
      }
      this.handleError(error, 'Gagal mengunggah file ke File Gateway');
    }
  }

  async getFileMetadata(fileId: string): Promise<any> {
    try {
      const response = await fetch(`${this.baseUrl}/files/${fileId}`, {
        method: 'GET',
        headers: this.headers,
      });

      const result = await response.json();
      if (!response.ok || !result.success) {
        throw new BadRequestException(result.message || 'File not found');
      }

      return result.data;
    } catch (error: any) {
      this.handleError(error, 'Gagal mengambil metadata file');
    }
  }

  async deleteFile(fileId: string): Promise<boolean> {
    try {
      const response = await fetch(`${this.baseUrl}/files/${fileId}`, {
        method: 'DELETE',
        headers: this.headers,
      });

      const result = await response.json();
      if (!response.ok || !result.success) {
        throw new BadRequestException(
          result.message || 'Failed to delete file',
        );
      }

      return true;
    } catch (error: any) {
      this.handleError(error, 'Gagal menghapus file di File Gateway');
    }
  }

  async deleteFiles(fileIds: string[]): Promise<any> {
    if (!fileIds || fileIds.length === 0) {
      return {
        success: true,
        message: 'No files to delete',
        deleted_count: 0,
        failed_count: 0,
      };
    }

    try {
      const response = await fetch(`${this.baseUrl}/files/batch-delete`, {
        method: 'POST',
        headers: {
          ...this.headers,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ file_ids: fileIds }),
      });

      const result = await response.json();
      if (!response.ok || !result.success) {
        throw new BadRequestException(
          result.message || 'Failed to batch delete files',
        );
      }

      return result;
    } catch (error: any) {
      this.handleError(error, 'Gagal menghapus batch file di File Gateway');
    }
  }

  async initiateMultipartUpload(
    filename: string,
    contentType: string,
    fileSize: number,
    targetFolder?: string,
  ): Promise<any> {
    try {
      const response = await fetch(
        `${this.baseUrl}/files/video/multipart/initiate`,
        {
          method: 'POST',
          headers: {
            ...this.headers,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            file_name: filename,
            mime_type: contentType,
            target_folder: targetFolder,
            file_size: fileSize,
          }),
          signal: AbortSignal.timeout(60_000),
        },
      );

      const result = await response.json();
      if (!response.ok || !result.success) {
        throw new BadRequestException(
          result.message || 'Failed to initiate multipart upload',
        );
      }
      return result.data;
    } catch (error: any) {
      this.handleError(error, 'Gagal inisiasi multipart upload');
    }
  }

  async uploadMultipartPart(
    uploadId: string,
    filePath: string,
    partNumber: number,
    file: IFile,
  ): Promise<{ part_number: number; etag: string }> {
    const formData = new FormData();
    const blob = new Blob([file.buffer as any], { type: file.mimetype });
    formData.append('file', blob, file.originalname || `part-${partNumber}`);
    formData.append('upload_id', uploadId);
    formData.append('file_path', filePath);
    formData.append('part_number', partNumber.toString());

    try {
      const response = await firstValueFrom(
        this.httpService.post(
          `${this.baseUrl}/files/video/multipart/part`,
          formData,
          {
            headers: this.headers,
            timeout: 120_000,
          },
        ),
      );

      const result = response.data;
      if (!result.success) {
        throw new BadRequestException(
          result.message || 'Failed to upload part to File Gateway',
        );
      }

      return result.data;
    } catch (error: any) {
      if (error.response && error.response.data && !error.response.data.success) {
        throw new BadRequestException(
          error.response.data.message || 'Failed to upload part to File Gateway',
        );
      }
      this.handleError(error, 'Gagal mengunggah part ke File Gateway');
    }
  }

  async completeMultipartUpload(
    uploadId: string,
    filePath: string,
    originalName: string,
    size: number,
    mimeType: string,
    parts: any[],
  ): Promise<any> {
    try {
      const response = await fetch(
        `${this.baseUrl}/files/video/multipart/complete`,
        {
          method: 'POST',
          headers: {
            ...this.headers,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            upload_id: uploadId,
            file_path: filePath,
            original_name: originalName,
            size,
            mime_type: mimeType,
            parts,
          }),
          signal: AbortSignal.timeout(120_000),
        },
      );

      const result = await response.json();
      if (!response.ok || !result.success) {
        throw new BadRequestException(
          result.message || 'Failed to complete multipart upload',
        );
      }
      return result.data;
    } catch (error: any) {
      this.handleError(error, 'Gagal menyelesaikan multipart upload');
    }
  }

  async abortMultipartUpload(uploadId: string, filePath: string): Promise<any> {
    try {
      const response = await fetch(
        `${this.baseUrl}/files/video/multipart/abort`,
        {
          method: 'POST',
          headers: {
            ...this.headers,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            upload_id: uploadId,
            file_path: filePath,
          }),
        },
      );

      const result = await response.json();
      if (!response.ok || !result.success) {
        throw new BadRequestException(
          result.message || 'Failed to abort multipart upload',
        );
      }
      return result.data;
    } catch (error: any) {
      this.handleError(error, 'Gagal membatalkan multipart upload');
    }
  }

  private handleError(error: any, defaultMessage: string): never {
    if (error instanceof BadRequestException) {
      throw error; // Re-throw our mapped exceptions
    }

    this.logger.error(`${defaultMessage}: ${error.message}`, error.stack);
    throw new InternalServerErrorException(defaultMessage);
  }
}
