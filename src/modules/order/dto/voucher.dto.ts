import {
  IsArray,
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';
import { PartialType } from '@nestjs/mapped-types';

const VOUCHER_DISCOUNT_TYPES = ['FIXED_AMOUNT', 'PERCENTAGE'] as const;
const VOUCHER_VISIBILITIES = ['PUBLIC', 'PRIVATE'] as const;
const VOUCHER_SCOPE_TYPES = ['ALL_PRODUCTS', 'CATEGORY'] as const;
const VOUCHER_MIN_PURCHASE_BASES = ['ELIGIBLE_ITEMS', 'CART_TOTAL'] as const;
const ADMIN_VOUCHER_STATUSES = [
  'all',
  'active',
  'upcoming',
  'paused',
  'exhausted',
  'expired',
  'ended',
] as const;
const PUBLIC_VOUCHER_STATUSES = ['active', 'upcoming', 'expired', 'all'] as const;
const ADMIN_VOUCHER_SORT_FIELDS = [
  'createdAt',
  'expiresAt',
  'startsAt',
  'code',
  'name',
  'discountAmount',
  'minPurchase',
  'quota',
  'claimedCount',
  'usedCount',
] as const;

export class CreateVoucherDto {
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MaxLength(120, { message: 'Nama kampanye voucher maksimal 120 karakter' })
  name?: string;

  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toUpperCase() : value))
  @IsString()
  @MaxLength(32, { message: 'Kode voucher maksimal 32 karakter' })
  @Matches(/^[A-Za-z0-9_-]{3,32}$/, {
    message:
      'Kode voucher harus 3–32 karakter (huruf, angka, underscore _, atau tanda hubung -)',
  })
  code!: string;

  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MaxLength(500, { message: 'Deskripsi voucher maksimal 500 karakter' })
  description?: string;

  @IsOptional()
  @IsIn(VOUCHER_DISCOUNT_TYPES, {
    message: 'Tipe diskon harus FIXED_AMOUNT atau PERCENTAGE',
  })
  discountType?: (typeof VOUCHER_DISCOUNT_TYPES)[number];

  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: 'Nominal potongan harus berupa bilangan bulat Rupiah' })
  @Min(0, { message: 'Nominal potongan tidak boleh negatif' })
  discountAmount?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: 'Persentase diskon harus berupa bilangan bulat' })
  @Min(1, { message: 'Persentase diskon minimal 1%' })
  @Max(90, { message: 'Persentase diskon maksimal 90%' })
  discountPercent?: number | null;

  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: 'Batas maksimal potongan harus berupa bilangan bulat Rupiah' })
  @Min(1000, { message: 'Batas maksimal potongan minimal Rp 1.000' })
  maxDiscountAmount?: number | null;

  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: 'Syarat minimal belanja harus berupa bilangan bulat Rupiah' })
  @Min(0, { message: 'Syarat minimal belanja minimal Rp 0' })
  minPurchase?: number;

  @IsOptional()
  @IsIn(VOUCHER_MIN_PURCHASE_BASES, {
    message: 'Basis minimal belanja harus ELIGIBLE_ITEMS atau CART_TOTAL',
  })
  minPurchaseBasis?: (typeof VOUCHER_MIN_PURCHASE_BASES)[number];

  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: 'Kuota pakai (redeem) harus berupa bilangan bulat' })
  @Min(1, { message: 'Kuota pakai minimal 1' })
  quota?: number;

  @IsOptional()
  @Transform(({ value }) => {
    if (value === '' || value === null || value === undefined) return null;
    return Number(value);
  })
  @IsInt({ message: 'Batas kuota klaim harus berupa bilangan bulat' })
  @Min(1, { message: 'Batas kuota klaim minimal 1' })
  claimQuota?: number | null;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1)
  maxUsagePerUser?: number;

  @IsOptional()
  @IsIn(VOUCHER_VISIBILITIES, {
    message: 'Visibilitas voucher harus PUBLIC atau PRIVATE',
  })
  visibility?: (typeof VOUCHER_VISIBILITIES)[number];

  @IsOptional()
  @IsIn(VOUCHER_SCOPE_TYPES, {
    message: 'Cakupan produk harus ALL_PRODUCTS atau CATEGORY',
  })
  scopeType?: (typeof VOUCHER_SCOPE_TYPES)[number];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  targetCategoryIds?: string[];

  @IsOptional()
  @Transform(({ value }) => {
    if (value === 'true' || value === true) return true;
    if (value === 'false' || value === false) return false;
    return value;
  })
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

export class UpdateVoucherStatusDto {
  @Transform(({ value }) => {
    if (value === 'true' || value === true) return true;
    if (value === 'false' || value === false) return false;
    return value;
  })
  @IsBoolean({ message: 'isActive wajib berupa boolean' })
  isActive!: boolean;
}

export class AdminVoucherQueryDto {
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
  limit?: number = 10;

  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MaxLength(100)
  search?: string;

  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toLowerCase() : value))
  @IsIn(ADMIN_VOUCHER_STATUSES)
  status?: (typeof ADMIN_VOUCHER_STATUSES)[number] = 'all';

  @IsOptional()
  @IsIn(VOUCHER_DISCOUNT_TYPES)
  discountType?: (typeof VOUCHER_DISCOUNT_TYPES)[number];

  @IsOptional()
  @IsIn(VOUCHER_VISIBILITIES)
  visibility?: (typeof VOUCHER_VISIBILITIES)[number];

  @IsOptional()
  @IsIn(VOUCHER_SCOPE_TYPES)
  scopeType?: (typeof VOUCHER_SCOPE_TYPES)[number];

  @IsOptional()
  @IsIn(ADMIN_VOUCHER_SORT_FIELDS)
  sortBy?: (typeof ADMIN_VOUCHER_SORT_FIELDS)[number] = 'createdAt';

  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toLowerCase() : value))
  @IsIn(['asc', 'desc'])
  sortOrder?: 'asc' | 'desc' = 'desc';
}

export class PublicVoucherQueryDto {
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
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MaxLength(100)
  search?: string;

  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toLowerCase() : value))
  @IsIn(PUBLIC_VOUCHER_STATUSES)
  status?: (typeof PUBLIC_VOUCHER_STATUSES)[number] = 'active';

  @IsOptional()
  @IsIn(ADMIN_VOUCHER_SORT_FIELDS)
  sortBy?: (typeof ADMIN_VOUCHER_SORT_FIELDS)[number] = 'createdAt';

  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toLowerCase() : value))
  @IsIn(['asc', 'desc'])
  sortOrder?: 'asc' | 'desc' = 'desc';
}

export class ClaimVoucherByCodeDto {
  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toUpperCase() : value))
  @IsString()
  @MaxLength(32)
  @Matches(/^[A-Za-z0-9_-]{3,32}$/, {
    message: 'Format kode voucher tidak valid',
  })
  code!: string;
}

export class ValidateVoucherItemDto {
  @IsString()
  productId!: string;

  /** Optional: server always recomputes authoritative catalog price from PRODUCT_CONTRACT */
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  price?: number;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  quantity!: number;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  productName?: string;
}

export class ValidateVoucherDto {
  @IsString()
  voucherId!: string;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ValidateVoucherItemDto)
  items?: ValidateVoucherItemDto[];

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  subtotal?: number;
}

/** @deprecated Backward-compatible alias for PublicVoucherQueryDto */
export class VoucherQueryDto extends PublicVoucherQueryDto {}
