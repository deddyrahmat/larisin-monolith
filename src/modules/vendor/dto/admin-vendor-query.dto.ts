import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export const ADMIN_SHOP_STATUSES = [
  'ALL',
  'ACTIVE_BASIC',
  'ACTIVE_VERIFIED',
  'SUSPENDED',
  'INACTIVE',
  'PENDING_APPROVAL',
  'PENDING_REVIEW',
] as const;

export const ADMIN_SHOP_VERIFICATION_STATUSES = [
  'ALL',
  'UNVERIFIED',
  'PENDING_REVIEW',
  'VERIFIED',
  'REJECTED',
] as const;

export const ADMIN_SHOP_SORT_FIELDS = [
  'name',
  'category',
  'status',
  'verificationStatus',
  'createdAt',
  'updatedAt',
] as const;

export class AdminShopQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit: number = 20;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;

  @IsOptional()
  @IsString()
  status?: string;

  @IsOptional()
  @IsString()
  verificationStatus?: string;

  @IsOptional()
  @IsIn(ADMIN_SHOP_SORT_FIELDS)
  sortBy: string = 'createdAt';

  @IsOptional()
  @IsIn(['asc', 'desc'])
  sortOrder: 'asc' | 'desc' = 'desc';
}

export const ADMIN_WITHDRAWAL_STATUSES = [
  'ALL',
  'PENDING',
  'PENDING_REVIEW',
  'APPROVED',
  'PROCESSING',
  'SUCCESS',
  'REJECTED',
  'CANCELLED',
] as const;

export const ADMIN_WITHDRAWAL_SORT_FIELDS = [
  'amount',
  'status',
  'bankCode',
  'createdAt',
  'updatedAt',
] as const;

export class AdminWithdrawalQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit: number = 20;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;

  @IsOptional()
  @IsString()
  status?: string;

  @IsOptional()
  @IsIn(ADMIN_WITHDRAWAL_SORT_FIELDS)
  sortBy: string = 'createdAt';

  @IsOptional()
  @IsIn(['asc', 'desc'])
  sortOrder: 'asc' | 'desc' = 'desc';
}
