import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';

export class LogoutDto {
  @IsOptional()
  @IsIn(['current', 'all'])
  scope?: 'current' | 'all';

  @IsOptional()
  @IsString()
  @MaxLength(2048)
  refreshToken?: string;
}
