import {
  IsString,
  IsOptional,
  IsEnum,
  IsInt,
  IsDateString,
  Matches,
  MaxLength,
  Min,
  IsIn,
} from 'class-validator';
import { Type } from 'class-transformer';
import { BannerStatus } from '@prisma/client-product-catalog';
import { IsSafeStorageUrl } from '../../../core/validators/safe-storage-url.validator.js';
import { SAFE_BANNER_CLICK_URL_REGEX } from '../domain/catalog-query.policy.js';

export class CreateBannerDto {
  @IsString()
  @MaxLength(200)
  title!: string;

  @IsString()
  @IsSafeStorageUrl()
  imageUrl!: string;

  @IsOptional()
  @IsString()
  @IsSafeStorageUrl()
  mobileImageUrl?: string;

  @IsString()
  @MaxLength(500)
  @Matches(SAFE_BANNER_CLICK_URL_REGEX, {
    message: 'URL tujuan harus berupa path internal (/...) atau URL https:// yang valid',
  })
  clickUrl!: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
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

export const PUBLIC_BANNER_STATUS_FILTERS = ['all', 'ACTIVE', 'SCHEDULED'] as const;
export type PublicBannerStatusFilter = (typeof PUBLIC_BANNER_STATUS_FILTERS)[number];

export class BannerQueryDto {
  @IsOptional()
  page?: number | string;

  @IsOptional()
  limit?: number | string;

  @IsOptional()
  @IsString()
  search?: string;

  @IsOptional()
  @IsIn(PUBLIC_BANNER_STATUS_FILTERS)
  status?: PublicBannerStatusFilter;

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
