export const FILE_STORAGE_PORT = Symbol('FILE_STORAGE_PORT');

export interface IFile {
  buffer: Buffer;
  originalname: string;
  mimetype: string;
  size?: number;
}

export interface FileGatewayUploadResult {
  file_id: string;
  public_url: string;
  original_name: string;
  mime_type: string;
  size: number;
  is_optimized: boolean;
}

export interface IFileStoragePort {
  /**
   * Mengunggah file ke File Gateway
   * @param file Objek file standar
   * @param targetFolder Sub-folder opsional (contoh: 'products/images/')
   */
  uploadFile(
    file: IFile,
    targetFolder?: string,
  ): Promise<FileGatewayUploadResult>;

  /**
   * Mengambil detail/metadata file berdasarkan fileId
   * @param fileId ID file
   */
  getFileMetadata(fileId: string): Promise<any>;

  /**
   * Menghapus file secara permanen
   * @param fileId ID file
   */
  deleteFile(fileId: string): Promise<boolean>;

  /**
   * Menghapus banyak file sekaligus
   * @param fileIds Array of ID file
   */
  deleteFiles(fileIds: string[]): Promise<any>;

  /**
   * Inisiasi proses multipart upload untuk video besar (hingga 50MB)
   * @param filename Nama file
   * @param contentType Mime Type
   * @param targetFolder Sub-folder target
   */
  initiateMultipartUpload(
    filename: string,
    contentType: string,
    fileSize: number,
    targetFolder?: string,
  ): Promise<any>;

  /**
   * Upload satu part/chunk video multipart ke File Gateway
   * @param uploadId ID Multipart Upload
   * @param filePath Path target file di storage
   * @param partNumber Nomor urut part
   * @param file File buffer atau IFile
   */
  uploadMultipartPart(
    uploadId: string,
    filePath: string,
    partNumber: number,
    file: IFile,
  ): Promise<{ part_number: number; etag: string }>;

  /**
   * Selesaikan multipart upload setelah semua parts berhasil diunggah
   * @param uploadId ID Multipart Upload
   * @param parts Data part yang sudah diunggah
   */
  completeMultipartUpload(
    uploadId: string,
    filePath: string,
    originalName: string,
    size: number,
    mimeType: string,
    parts: any[],
  ): Promise<any>;

  /**
   * Membatalkan proses multipart upload
   * @param uploadId ID Multipart Upload
   */
  abortMultipartUpload(uploadId: string, filePath: string): Promise<any>;
}
