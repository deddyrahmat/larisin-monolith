import {
  IsString,
  IsNotEmpty,
  IsOptional,
  Length,
  IsInt,
  Min,
  Max,
  IsIn,
  IsDateString,
} from 'class-validator';
import { Type } from 'class-transformer';

export class CreateWithdrawalDto {
  @IsString()
  @IsNotEmpty()
  shopId!: string;

  @Type(() => Number)
  @IsNotEmpty()
  @IsInt({ message: 'Nominal penarikan harus bilangan bulat Rupiah' })
  @Min(100000)
  amount!: number;

  @IsString()
  @IsOptional()
  shopBankAccountId?: string;

  @IsString()
  @IsNotEmpty()
  @Length(6, 6, { message: 'OTP harus terdiri dari 6 digit' })
  otpCode!: string;

  // --- Legacy Fields (Deprecated) ---
  @IsString()
  @IsOptional()
  bankName?: string;

  @IsString()
  @IsOptional()
  bankCode?: string;

  @IsString()
  @IsOptional()
  bankAccountNumber?: string;

  @IsString()
  @IsOptional()
  accountNumber?: string;

  @IsString()
  @IsOptional()
  bankAccountName?: string;

  @IsString()
  @IsOptional()
  accountName?: string;
}

export class ApproveWithdrawalDto {
  @IsString()
  @IsOptional()
  actionType?: 'AUTO' | 'MANUAL' = 'MANUAL';

  @IsString()
  @IsOptional()
  referenceNumber?: string;

  @IsString()
  @IsOptional()
  proofUrl?: string;

  @IsString()
  @IsOptional()
  adminNotes?: string;

  @IsString()
  @IsOptional()
  adminId?: string;
}

export class RejectWithdrawalDto {
  @IsString()
  @IsNotEmpty()
  reason!: string;

  @IsString()
  @IsOptional()
  adminId?: string;
}

export const VENDOR_WITHDRAWAL_SORT_FIELDS = [
  'createdAt',
  'amount',
  'status',
] as const;

export class VendorWithdrawalQueryDto {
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
  status?: string;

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
