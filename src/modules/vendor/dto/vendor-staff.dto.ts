import {
  IsEmail,
  IsNotEmpty,
  IsString,
  IsOptional,
  IsArray,
  IsEnum,
  IsNumber,
  Min,
  Max,
  ArrayMinSize,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ShopMemberStatus, ActivityLogCategory } from '@prisma/client-vendor';

export class CreateStaffInvitationDto {
  @IsEmail({}, { message: 'Format email tidak valid' })
  @IsNotEmpty({ message: 'Email calon pegawai wajib diisi' })
  email!: string;

  @IsString()
  @IsOptional()
  name?: string;

  @IsString({ message: 'Role wajib berupa string' })
  @IsNotEmpty({ message: 'Role pegawai wajib dipilih' })
  roleName!: string;

  @IsString()
  @IsOptional()
  jobTitle?: string;

  @IsArray({ message: 'Daftar permission harus berupa array' })
  @IsOptional()
  permissionsList?: string[];
}

export class AcceptStaffInvitationDto {
  @IsString()
  @IsNotEmpty({ message: 'Token undangan wajib disertakan' })
  token!: string;

  @IsString()
  @IsOptional()
  password?: string;
}

export class ActivateStaffInvitationDto {
  @IsString()
  @IsNotEmpty({ message: 'Token undangan wajib disertakan' })
  token!: string;

  @IsString()
  @IsNotEmpty({ message: 'Kata sandi wajib diisi' })
  password!: string;

  @IsString()
  @IsOptional()
  name?: string;

  @IsString()
  @IsOptional()
  phoneNumber?: string;
}

export class UpdateStaffMemberDto {
  @IsString()
  @IsOptional()
  roleName?: string;

  @IsEnum(ShopMemberStatus, { message: 'Status anggota tidak valid' })
  @IsOptional()
  status?: ShopMemberStatus;

  @IsArray()
  @IsOptional()
  permissionsList?: string[];
}

export class StaffQueryDto {
  @Type(() => Number)
  @IsNumber()
  @Min(1)
  @IsOptional()
  page?: number = 1;

  @Type(() => Number)
  @IsNumber()
  @Min(1)
  @Max(100)
  @IsOptional()
  limit?: number = 20;

  @IsEnum(ShopMemberStatus)
  @IsOptional()
  status?: ShopMemberStatus;

  @IsString()
  @IsOptional()
  search?: string;
}

export class CreateCustomRoleDto {
  @IsString({ message: 'Nama peran khusus wajib diisi' })
  @IsNotEmpty({ message: 'Nama peran khusus wajib diisi' })
  name!: string;

  @IsArray({ message: 'Permissions harus berupa array' })
  @ArrayMinSize(1, { message: 'Permissions wajib dipilih minimal 1' })
  @IsString({ each: true, message: 'Setiap izin harus berupa string' })
  permissions!: string[];

  @IsString()
  @IsOptional()
  description?: string;
}

export class UpdateCustomRoleDto {
  @IsString()
  @IsOptional()
  name?: string;

  @IsArray()
  @IsOptional()
  permissions?: string[];

  @IsString()
  @IsOptional()
  description?: string;
}

export class ActivityLogQueryDto {
  @Type(() => Number)
  @IsNumber()
  @Min(1)
  @IsOptional()
  page?: number = 1;

  @Type(() => Number)
  @IsNumber()
  @Min(1)
  @Max(100)
  @IsOptional()
  limit?: number = 20;

  @IsEnum(ActivityLogCategory)
  @IsOptional()
  category?: ActivityLogCategory;

  @IsString()
  @IsOptional()
  actorUserId?: string;

  @IsString()
  @IsOptional()
  startDate?: string;

  @IsString()
  @IsOptional()
  endDate?: string;

  @IsString()
  @IsOptional()
  search?: string;
}
