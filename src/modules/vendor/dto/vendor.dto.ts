import { IsString, IsNotEmpty, IsOptional, IsEnum, MaxLength } from 'class-validator';
import { ShopStatus, CourierName } from '@prisma/client-vendor';
import { IsSafeStorageUrl } from '../../../core/validators/safe-storage-url.validator.js';

export class CreateShopDto {
  @IsString()
  @IsOptional()
  userId?: string;

  @IsString()
  @IsOptional()
  targetUserEmail?: string;

  @IsString()
  @IsOptional()
  name?: string;

  @IsString()
  @IsOptional()
  storeName?: string;

  @IsString()
  @IsOptional()
  category?: string | null;

  @IsString()
  @IsOptional()
  bankAccountName?: string | null;

  @IsString()
  @IsOptional()
  bankAccountNumber?: string | null;

  @IsString()
  @IsOptional()
  bankCode?: string | null;

  @IsString()
  @IsOptional()
  description?: string | null;

  @IsString()
  @IsOptional()
  documentUrl?: string | null;

  // Alamat Asal Pengiriman
  @IsString()
  @IsOptional()
  addressStreet?: string | null;

  @IsString()
  @IsOptional()
  addressCity?: string | null;

  @IsString()
  @IsOptional()
  addressProvince?: string | null;

  @IsString()
  @IsOptional()
  addressPostalCode?: string | null;

  @IsString()
  @IsOptional()
  addressPhone?: string | null;

  @IsString()
  @IsOptional()
  logoUrl?: string | null;

  @IsString()
  @IsOptional()
  bannerUrl?: string | null;
}

export class UpdateShopDto {
  @IsString()
  @IsOptional()
  name?: string;

  @IsString()
  @IsOptional()
  description?: string;

  @IsString()
  @IsOptional()
  category?: string;

  @IsString()
  @IsOptional()
  address?: string;

  @IsString()
  @IsOptional()
  city?: string;

  @IsString()
  @IsOptional()
  province?: string;

  @IsString()
  @IsOptional()
  postalCode?: string;

  @IsString()
  @IsOptional()
  @MaxLength(1000)
  @IsSafeStorageUrl()
  logoUrl?: string;

  @IsString()
  @IsOptional()
  @MaxLength(1000)
  @IsSafeStorageUrl()
  bannerUrl?: string;

  @IsString()
  @IsOptional()
  bankCode?: string;

  @IsString()
  @IsOptional()
  bankAccountNumber?: string;

  @IsString()
  @IsOptional()
  bankAccountName?: string;
}

export class ApproveShopDto {
  @IsEnum(ShopStatus)
  status!: ShopStatus;

  @IsString()
  @IsOptional()
  approvalNotes?: string | null;

  @IsString()
  @IsNotEmpty()
  adminId!: string;
}

export class SetupCourierDto {
  @IsEnum(CourierName)
  @IsNotEmpty()
  courierName!: CourierName;

  @IsOptional()
  isActive?: boolean;
}

export class GetShopCourierDto {
  @IsString()
  @IsNotEmpty()
  shopId!: string;
}

export class VerifyShopDto {
  @IsEnum(['APPROVE', 'REJECT'])
  action!: 'APPROVE' | 'REJECT';

  @IsString()
  @IsOptional()
  reason?: string;
}
