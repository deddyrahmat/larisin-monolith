import { IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';
import { IsSafeStorageUrl } from '../../../core/validators/safe-storage-url.validator.js';

export class SubmitVerificationDto {
  @IsString()
  @IsNotEmpty({ message: 'Dokumen KTP wajib diunggah' })
  @MaxLength(1000)
  @IsSafeStorageUrl()
  ktpUrl!: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  @IsSafeStorageUrl()
  npwpUrl?: string;
}
