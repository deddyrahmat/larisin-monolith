import {
  IsString,
  IsOptional,
  IsEnum,
  IsInt,
  IsDateString,
} from 'class-validator';
import { BannerStatus } from '@prisma/client-product-catalog';

export class CreateBannerDto {
  @IsString()
  title!: string;

  @IsOptional()
  @IsString()
  description?: string;

  @IsString()
  imageUrl!: string;

  @IsOptional()
  @IsString()
  mobileImageUrl?: string;

  @IsString()
  clickUrl!: string;

  @IsOptional()
  @IsInt()
  sequence?: number;

  @IsOptional()
  @IsDateString()
  startDate?: string;

  @IsOptional()
  @IsDateString()
  endDate?: string;

  @IsOptional()
  @IsEnum(BannerStatus)
  status?: BannerStatus;
}

import { PartialType } from '@nestjs/mapped-types';
export class UpdateBannerDto extends PartialType(CreateBannerDto) {}

export class BannerQueryDto {
  @IsOptional()
  page?: number | string;

  @IsOptional()
  limit?: number | string;

  @IsOptional()
  @IsString()
  search?: string;

  @IsOptional()
  @IsString()
  status?: string;

  @IsOptional()
  @IsString()
  sortBy?: string;

  @IsOptional()
  @IsString()
  sortOrder?: 'asc' | 'desc';
}

export enum BannerReorderDirection {
  UP = 'UP',
  DOWN = 'DOWN',
}

export class ReorderBannerSequenceDto {
  @IsEnum(BannerReorderDirection, {
    message: 'Arah perubahan urutan harus berupa UP (naik) atau DOWN (turun).',
  })
  direction!: BannerReorderDirection;
}
