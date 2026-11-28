import { IsArray, IsBoolean, IsEnum, IsInt, IsOptional, IsString } from 'class-validator';
import { ArticleStatus } from '@prisma/client-blog';

export class UpdateArticleDto {
  @IsString() @IsOptional() title?: string;
  @IsString() @IsOptional() slug?: string;
  @IsString() @IsOptional() excerpt?: string;
  @IsString() @IsOptional() content?: string;
  @IsString() @IsOptional() thumbnailUrl?: string;
  @IsInt() @IsOptional() readingTime?: number;
  @IsBoolean() @IsOptional() isFeatured?: boolean;
  @IsEnum(ArticleStatus) @IsOptional() status?: ArticleStatus;
  @IsString() @IsOptional() metaTitle?: string;
  @IsString() @IsOptional() metaDesc?: string;
  @IsString() @IsOptional() categoryId?: string;
  @IsArray() @IsString({ each: true }) @IsOptional() tags?: string[];
  @IsArray() @IsString({ each: true }) @IsOptional() productEmbeds?: string[];
}