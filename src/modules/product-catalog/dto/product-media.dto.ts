import {
  IsArray,
  IsInt,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { Type } from 'class-transformer';
import {
  MAX_PRODUCT_VIDEO_BYTES,
  SAFE_VIDEO_MIME_REGEX,
} from '../domain/catalog-query.policy.js';

export class InitiateProductVideoUploadDto {
  @IsString()
  @MaxLength(255)
  fileName!: string;

  @IsString()
  @Matches(SAFE_VIDEO_MIME_REGEX, {
    message: 'Format video harus berupa video/mp4, video/webm, atau video/quicktime',
  })
  mimeType!: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_PRODUCT_VIDEO_BYTES, {
    message: 'Ukuran video maksimal 50MB',
  })
  fileSize!: number;
}

export class CompleteProductVideoUploadDto {
  @IsString()
  @MaxLength(255)
  uploadId!: string;

  @IsString()
  @MaxLength(512)
  filePath!: string;

  @IsString()
  @MaxLength(255)
  originalName!: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_PRODUCT_VIDEO_BYTES, {
    message: 'Ukuran video maksimal 50MB',
  })
  size!: number;

  @IsString()
  @Matches(SAFE_VIDEO_MIME_REGEX, {
    message: 'Format video harus berupa video/mp4, video/webm, atau video/quicktime',
  })
  mimeType!: string;

  @IsArray()
  parts!: Array<Record<string, unknown>>;
}
