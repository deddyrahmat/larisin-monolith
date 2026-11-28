import {
  IsInt,
  IsOptional,
  IsString,
  Min,
  Max,
  MinLength,
  MaxLength,
  IsBoolean,
  IsArray,
} from 'class-validator';

export class UpdateReviewDto {
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(5)
  rating?: number;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  title?: string;

  @IsOptional()
  @IsString()
  @MinLength(10, { message: 'Deskripsi ulasan minimal 10 karakter' })
  @MaxLength(1000, { message: 'Deskripsi ulasan maksimal 1000 karakter' })
  body?: string;

  @IsOptional()
  @IsString()
  content?: string;

  @IsOptional()
  @IsBoolean()
  isAnonymous?: boolean;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  mediaToRemove?: string[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  mediaToAdd?: string[];
}
