import {
  IsString,
  IsNumber,
  IsBoolean,
  IsOptional,
  IsDateString,
  Min,
  Matches,
} from 'class-validator';
import { Type } from 'class-transformer';
import { PartialType } from '@nestjs/mapped-types';

export class CreateVoucherDto {
  @IsString()
  @Matches(/^[A-Za-z0-9_-]+$/, {
    message:
      'Kode voucher hanya boleh berisi karakter alfanumerik, underscore (_), atau strip (-)',
  })
  code!: string;

  @IsOptional()
  @IsString()
  description?: string;

  @Type(() => Number)
  @IsNumber()
  @Min(1000, { message: 'Nominal potongan minimal Rp 1.000' })
  discountAmount!: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0, { message: 'Syarat minimal belanja minimal Rp 0' })
  minPurchase?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(1, { message: 'Kuota penerbitan minimal 1' })
  quota?: number;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @IsOptional()
  @IsDateString({}, { message: 'Format tanggal mulai aktif harus ISO-8601 yang valid' })
  startsAt?: string;

  @IsOptional()
  @IsDateString({}, { message: 'Format tanggal kedaluwarsa harus ISO-8601 yang valid' })
  expiresAt?: string;
}

export class UpdateVoucherDto extends PartialType(CreateVoucherDto) {}

export class VoucherQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(1)
  page?: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(1)
  limit?: number = 20;

  @IsOptional()
  @IsString()
  search?: string;

  @IsOptional()
  @IsString()
  status?: string;

  @IsOptional()
  @IsString()
  sortBy?: string = 'createdAt';

  @IsOptional()
  @IsString()
  sortOrder?: 'asc' | 'desc' = 'desc';

  @IsOptional()
  all?: string;

  @IsOptional()
  includeAll?: string;
}
