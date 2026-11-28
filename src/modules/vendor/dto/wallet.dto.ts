import { Type } from 'class-transformer';
import {
  IsString,
  IsNotEmpty,
  IsDecimal,
  IsOptional,
  IsInt,
  Min,
  Max,
  IsIn,
  IsDateString,
} from 'class-validator';

export class GetWalletDto {
  @IsString()
  @IsNotEmpty()
  shopId!: string;
}

export class AddFundsDto {
  @IsString()
  @IsNotEmpty()
  shopId!: string;

  @IsDecimal()
  @IsNotEmpty()
  amount!: number;

  @IsString()
  @IsNotEmpty()
  description!: string;

  @IsString()
  @IsOptional()
  referenceId?: string;
}

export class GetTransactionHistoryDto {
  @IsString()
  @IsNotEmpty()
  shopId!: string;

  @IsOptional()
  limit?: number;

  @IsOptional()
  offset?: number;
}

export const VENDOR_WALLET_TRANSACTION_TYPES = [
  'ALL',
  'CREDIT',
  'DEBIT',
  'HOLD',
  'RELEASE',
] as const;

export const VENDOR_WALLET_SORT_FIELDS = [
  'createdAt',
  'amount',
  'transactionType',
] as const;

export class VendorWalletTransactionQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 20;

  @IsOptional()
  @IsString()
  search?: string;

  @IsOptional()
  @IsString()
  type?: string;

  @IsOptional()
  @IsDateString()
  startDate?: string;

  @IsOptional()
  @IsDateString()
  endDate?: string;

  @IsOptional()
  @IsString()
  sortBy?: string = 'createdAt';

  @IsOptional()
  @IsIn(['asc', 'desc', 'ASC', 'DESC'])
  sortOrder?: 'asc' | 'desc' = 'desc';
}
