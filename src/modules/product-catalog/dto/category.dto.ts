import { IsString, IsOptional, Matches, MaxLength } from 'class-validator';
import { SAFE_CATEGORY_SLUG_REGEX } from '../domain/catalog-query.policy.js';

export class CreateCategoryDto {
  @IsString()
  @MaxLength(100)
  name!: string;

  @IsString()
  @MaxLength(100)
  @Matches(SAFE_CATEGORY_SLUG_REGEX, {
    message: 'Slug kategori hanya boleh berisi huruf kecil, angka, dan tanda hubung (-)',
  })
  slug!: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  parentId?: string;
}

export class UpdateCategoryDto {
  @IsOptional()
  @IsString()
  @MaxLength(100)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  @Matches(SAFE_CATEGORY_SLUG_REGEX, {
    message: 'Slug kategori hanya boleh berisi huruf kecil, angka, dan tanda hubung (-)',
  })
  slug?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  parentId?: string | null;
}
