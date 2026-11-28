import {
  IsEmail,
  IsEnum,
  IsOptional,
  IsString,
  Length,
  Matches,
} from 'class-validator';

export enum OtpPurpose {
  REGISTRATION = 'REGISTRATION',
  PASSWORD_RESET = 'PASSWORD_RESET',
  LOGIN_2FA = 'LOGIN_2FA',
  PHONE_CHANGE = 'PHONE_CHANGE',
  WITHDRAWAL = 'WITHDRAWAL',
  CRITICAL_OPERATION = 'CRITICAL_OPERATION',
}

export class SendOtpDto {
  @IsEmail({}, { message: 'Format identifier email tidak valid' })
  identifier!: string;
  @IsOptional()
  @IsEnum(OtpPurpose)
  purpose?: OtpPurpose = OtpPurpose.REGISTRATION;
  @IsOptional()
  @IsString()
  name?: string;
  @IsOptional()
  @IsString()
  channel?: 'EMAIL' | 'WHATSAPP';
}

export class VerifyOtpDto {
  @IsEmail({}, { message: 'Format identifier email tidak valid' })
  identifier!: string;
  @IsString()
  @Length(6, 6, { message: 'Kode OTP harus 6 digit angka' })
  @Matches(/^[0-9]{6}$/, { message: 'Kode OTP harus berupa 6 digit angka' })
  otp!: string;
  @IsOptional()
  @IsEnum(OtpPurpose)
  purpose?: OtpPurpose = OtpPurpose.REGISTRATION;
}

export class ResendOtpDto {
  @IsEmail({}, { message: 'Format identifier email tidak valid' })
  identifier!: string;
  @IsOptional()
  @IsEnum(OtpPurpose)
  purpose?: OtpPurpose = OtpPurpose.REGISTRATION;
  @IsOptional()
  @IsString()
  channel?: 'EMAIL' | 'WHATSAPP';
}
