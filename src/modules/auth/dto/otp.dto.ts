import { IsBoolean, IsEmail, IsIn, IsNotEmpty, IsOptional, IsString, Length, Matches } from 'class-validator';

export class RequestLoginOtpDto {
  @IsEmail({}, { message: 'Format email tidak valid' })
  @IsNotEmpty({ message: 'Email tidak boleh kosong' })
  email!: string;

  @IsOptional()
  @IsString()
  @IsIn(['EMAIL', 'WHATSAPP'])
  channel?: 'EMAIL' | 'WHATSAPP';
}

export class VerifyOtpDto {
  @IsOptional()
  @IsEmail({}, { message: 'Format email tidak valid' })
  email?: string;

  @IsOptional()
  @IsEmail({}, { message: 'Format identifier email tidak valid' })
  identifier?: string;

  @IsString({ message: 'Kode OTP harus berupa string' })
  @IsNotEmpty({ message: 'Kode OTP tidak boleh kosong' })
  @Length(6, 6, { message: 'Kode OTP harus 6 digit angka' })
  @Matches(/^[0-9]{6}$/, { message: 'Kode OTP harus berupa 6 digit angka' })
  otp!: string;

  @IsOptional()
  @IsBoolean()
  trustDevice?: boolean;

  @IsOptional()
  @IsString()
  deviceName?: string;
}

export class ResendOtpDto {
  @IsOptional()
  @IsEmail({}, { message: 'Format email tidak valid' })
  email?: string;

  @IsOptional()
  @IsEmail({}, { message: 'Format identifier email tidak valid' })
  identifier?: string;

  @IsOptional()
  @IsString()
  @IsIn(['EMAIL', 'WHATSAPP'])
  channel?: 'EMAIL' | 'WHATSAPP';
}