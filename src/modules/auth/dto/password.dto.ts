import { IsEmail, IsIn, IsNotEmpty, IsOptional, IsString, Length, Matches, MaxLength, MinLength } from 'class-validator';
import { PASSWORD_POLICY } from '../utils/password-policy.util.js';

export class RequestStepUpOtpDto {
  @IsOptional()
  @IsString()
  @IsIn(['EMAIL', 'WHATSAPP'])
  channel?: 'EMAIL' | 'WHATSAPP';
}

export class ChangePasswordDto {
  @IsOptional()
  @IsString()
  oldPassword?: string;

  @IsOptional()
  @IsString()
  currentPassword?: string;

  @IsNotEmpty({ message: 'Password baru wajib diisi' })
  @IsString()
  @MinLength(PASSWORD_POLICY.MIN_LENGTH, { message: 'Password baru minimal 8 karakter' })
  @MaxLength(PASSWORD_POLICY.MAX_LENGTH, { message: 'Password baru maksimal 72 karakter' })
  newPassword!: string;

  @IsOptional()
  @IsString()
  @Length(6, 6, { message: 'Kode OTP harus 6 digit angka' })
  @Matches(/^[0-9]{6}$/, { message: 'Kode OTP harus berupa 6 digit angka' })
  otpCode?: string;

  @IsOptional()
  @IsString()
  @Length(6, 6, { message: 'Kode OTP harus 6 digit angka' })
  @Matches(/^[0-9]{6}$/, { message: 'Kode OTP harus berupa 6 digit angka' })
  otp?: string;
}

export class ForgotPasswordDto {
  @IsNotEmpty({ message: 'Email wajib diisi' })
  @IsEmail({}, { message: 'Format email tidak valid' })
  email!: string;

  @IsOptional()
  @IsString()
  @IsIn(['EMAIL', 'WHATSAPP'])
  channel?: 'EMAIL' | 'WHATSAPP';
}

export class VerifyResetPasswordOtpDto {
  @IsNotEmpty({ message: 'Email wajib diisi' })
  @IsEmail({}, { message: 'Format email tidak valid' })
  email!: string;

  @IsNotEmpty({ message: 'Kode OTP wajib diisi' })
  @IsString()
  @Length(6, 6, { message: 'Kode OTP harus 6 digit angka' })
  @Matches(/^[0-9]{6}$/, { message: 'Kode OTP harus berupa 6 digit angka' })
  otp!: string;
}

export class VerifyResetTokenDto {
  @IsNotEmpty({ message: 'Token reset wajib disertakan' })
  @IsString()
  @Length(64, 64, { message: 'Token reset tidak valid' })
  @Matches(/^[a-f0-9]{64}$/i, { message: 'Token reset tidak valid' })
  token!: string;
}

export class ResendResetPasswordOtpDto {
  @IsNotEmpty({ message: 'Email wajib diisi' })
  @IsEmail({}, { message: 'Format email tidak valid' })
  email!: string;

  @IsOptional()
  @IsString()
  @IsIn(['EMAIL', 'WHATSAPP'])
  channel?: 'EMAIL' | 'WHATSAPP';
}

export class ResetPasswordDto {
  @IsOptional()
  @IsEmail({}, { message: 'Format email tidak valid' })
  email?: string;

  @IsNotEmpty({ message: 'Token reset wajib disertakan' })
  @IsString()
  token!: string;

  @IsNotEmpty({ message: 'Password baru wajib diisi' })
  @IsString()
  @MinLength(PASSWORD_POLICY.MIN_LENGTH, { message: 'Password baru minimal 8 karakter' })
  @MaxLength(PASSWORD_POLICY.MAX_LENGTH, { message: 'Password baru maksimal 72 karakter' })
  password!: string;
}