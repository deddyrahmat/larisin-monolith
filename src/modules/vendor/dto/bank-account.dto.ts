import { IsString, IsNotEmpty, Length, Matches, IsOptional } from 'class-validator';

export class CreateBankAccountDto {
  @IsString()
  @IsNotEmpty()
  bankCode!: string;

  @IsString()
  @IsNotEmpty()
  @Length(6, 20)
  @Matches(/^[0-9]+$/, { message: 'Nomor rekening hanya boleh berisi angka' })
  bankAccountNumber!: string;

  @IsString()
  @IsNotEmpty()
  @Length(3, 100)
  bankAccountName!: string;
}

export class VerifyOtpDto {
  @IsString()
  @IsNotEmpty()
  @Length(6, 6)
  @Matches(/^[0-9]+$/, { message: 'OTP harus 6 digit angka' })
  otp!: string;
}

export class BlockBankAccountDto {
  @IsString()
  @IsNotEmpty()
  reason!: string;
}
