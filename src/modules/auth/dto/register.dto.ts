import {
  IsEmail,
  IsNotEmpty,
  IsString,
  IsBoolean,
  IsOptional,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';
import { Transform } from 'class-transformer';
import { normalizeEmail } from '../../../common/utils/email.normalizer.js';
import { PASSWORD_POLICY } from '../utils/password-policy.util.js';

export class RegisterDto {
  @IsEmail({}, { message: 'Email tidak valid' })
  @IsNotEmpty({ message: 'Email tidak boleh kosong' })
  @MaxLength(255)
  @Transform(({ value }) => normalizeEmail(value))
  email!: string;

  @IsString()
  @IsNotEmpty({ message: 'Nama tidak boleh kosong' })
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @MinLength(2, { message: 'Nama minimal 2 karakter' })
  @MaxLength(100)
  name!: string;

  @IsString()
  @IsNotEmpty({ message: 'Password tidak boleh kosong' })
  @MinLength(PASSWORD_POLICY.MIN_LENGTH, { message: 'Password minimal 8 karakter' })
  @MaxLength(PASSWORD_POLICY.MAX_LENGTH, { message: 'Password maksimal 72 karakter' })
  @Matches(PASSWORD_POLICY.COMPLEXITY_REGEX, {
    message: 'Password harus mengandung huruf besar, huruf kecil, dan angka/simbol',
  })
  password!: string;

  @IsOptional()
  @IsBoolean()
  trustDevice?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  deviceName?: string;
}