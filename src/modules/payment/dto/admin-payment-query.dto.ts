import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

export const ADMIN_PAYMENT_STATUSES = [
  'ALL',
  'UNPAID',
  'PENDING',
  'PAID',
  'FAILED',
  'EXPIRED',
  'REFUNDED',
] as const;

export const ADMIN_PAYMENT_SORT_FIELDS = [
  'createdAt',
  'updatedAt',
  'paidAt',
  'amount',
  'status',
  'paymentMethod',
] as const;

export class AdminPaymentQueryDto {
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
  paymentMethod?: string;

  @IsOptional()
  @IsString()
  startDate?: string;

  @IsOptional()
  @IsString()
  endDate?: string;

  @IsOptional()
  @IsIn(ADMIN_PAYMENT_SORT_FIELDS)
  sortBy?: (typeof ADMIN_PAYMENT_SORT_FIELDS)[number] = 'createdAt';

  @IsOptional()
  @IsIn(['asc', 'desc'])
  sortOrder?: 'asc' | 'desc' = 'desc';
}

export const ADMIN_REFUND_STATUSES = [
  'ALL',
  'PENDING',
  'APPROVED',
  'PROCESSED',
  'REJECTED',
  'FAILED',
] as const;

export const ADMIN_REFUND_SORT_FIELDS = [
  'createdAt',
  'updatedAt',
  'amount',
  'status',
] as const;

export class AdminRefundQueryDto {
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
  startDate?: string;

  @IsOptional()
  @IsString()
  endDate?: string;

  @IsOptional()
  @IsIn(ADMIN_REFUND_SORT_FIELDS)
  sortBy?: (typeof ADMIN_REFUND_SORT_FIELDS)[number] = 'createdAt';

  @IsOptional()
  @IsIn(['asc', 'desc'])
  sortOrder?: 'asc' | 'desc' = 'desc';
}

export class ReconcilePaymentDto {
  @IsNotEmpty({ message: 'Catatan audit rekonsiliasi wajib diisi' })
  @IsString()
  @MinLength(5, { message: 'Catatan audit minimal 5 karakter' })
  notes: string;
}

export class CreateAdminRefundDto {
  @IsNotEmpty({ message: 'Payment ID wajib diisi' })
  @IsString()
  paymentId: string;

  @Type(() => Number)
  @IsNumber({}, { message: 'Nominal refund harus berupa angka' })
  @IsInt({ message: 'Nominal harus bilangan bulat Rupiah tanpa desimal' })
  @Min(1000, { message: 'Nominal refund minimal Rp 1.000' })
  amount: number;

  @IsNotEmpty({ message: 'Kategori alasan refund wajib dipilih' })
  @IsString()
  reasonCategory: string;

  @IsNotEmpty({ message: 'Detail alasan refund wajib diisi' })
  @IsString()
  @MinLength(5, { message: 'Detail alasan refund minimal 5 karakter' })
  reasonDetails: string;
}
