import { IsIn, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

export class SsoHandoffDto {
  @IsOptional()
  @IsIn(['seller-center'])
  target?: 'seller-center';

  @IsOptional()
  @IsString()
  @MaxLength(200)
  @IsIn(['/', '/onboarding', '/settings/verification'])
  next?: string;
}

export class SsoVerifyDto {
  @IsString()
  @MinLength(32)
  @MaxLength(256)
  ssoToken!: string;
}
