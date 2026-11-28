import { IsOptional, IsString, IsDateString, MaxLength } from 'class-validator';
import { IsSafeStorageUrl } from '../../../core/validators/safe-storage-url.validator.js';

export class CreateProfileDto {
  @IsOptional()
  @IsString()
  @MaxLength(100)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  phoneNumber?: string;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  phone?: string; // Alias for phoneNumber

  @IsOptional()
  @IsDateString()
  birthDate?: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  gender?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  @IsSafeStorageUrl()
  profileImage?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  @IsSafeStorageUrl()
  avatar?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  bio?: string;
}

export class UpdateProfileDto {
  @IsOptional()
  @IsString()
  @MaxLength(100)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  phoneNumber?: string;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  phone?: string; // Alias for phoneNumber

  @IsOptional()
  @IsDateString()
  birthDate?: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  gender?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  @IsSafeStorageUrl()
  profileImage?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  @IsSafeStorageUrl()
  avatar?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  bio?: string;
}
