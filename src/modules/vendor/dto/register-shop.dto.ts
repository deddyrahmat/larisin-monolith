import { IsString, Length, IsIn, Matches, IsOptional, MaxLength } from 'class-validator';
import { IsSafeStorageUrl } from '../../../core/validators/safe-storage-url.validator.js';

const SHOP_CATEGORIES = ['ELECTRONICS', 'FASHION', 'FOOD', 'HOME', 'BEAUTY', 'OTHER'];
const SUPPORTED_BANK_CODES = ['BCA', 'MANDIRI', 'BNI', 'BRI', 'BSI', 'PERMATA', 'CIMB'];

export class RegisterShopDto {
  @IsString()
  @Length(3, 60)
  name!: string;

  @IsString()
  @Length(20, 1000)
  description!: string;

  @IsIn(SHOP_CATEGORIES)
  category!: string;

  @IsIn(SUPPORTED_BANK_CODES)
  bankCode!: string;

  @Matches(/^\d{8,20}$/)
  bankAccountNumber!: string;

  @IsString()
  @Length(3, 100)
  bankAccountName!: string;

  @IsString()
  @Length(2, 100)
  addressCity!: string;

  @IsOptional()
  @IsString()
  addressProvince?: string;

  @IsOptional()
  @IsString()
  addressStreet?: string;

  @IsOptional()
  @Matches(/^\d{5}$/)
  addressPostalCode?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  @IsSafeStorageUrl({ allowUuid: true })
  ktpFileId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  @IsSafeStorageUrl()
  ktpUrl?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  @IsSafeStorageUrl()
  documentUrl?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  @IsSafeStorageUrl()
  documentKtpUrl?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  @IsSafeStorageUrl({ allowUuid: true })
  logoFileId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  @IsSafeStorageUrl()
  logoUrl?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  @IsSafeStorageUrl({ allowUuid: true })
  bannerFileId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  @IsSafeStorageUrl()
  bannerUrl?: string;
}
