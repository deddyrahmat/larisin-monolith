import { IsArray, IsBoolean, IsEnum, IsInt, IsNotEmpty, IsOptional, IsString } from 'class-validator';
import { ArticleStatus } from '@prisma/client-blog';

export class CreateArticleDto {
  @IsString() @IsNotEmpty() title!: string;
  @IsString() @IsNotEmpty() slug!: string;
  @IsString() @IsNotEmpty() excerpt!: string;
  @IsString() @IsNotEmpty() content!: string;
  @IsString() @IsNotEmpty() thumbnailUrl!: string;
  @IsInt() @IsOptional() readingTime?: number;
  @IsBoolean() @IsOptional() isFeatured?: boolean;
  @IsEnum(ArticleStatus) @IsOptional() status?: ArticleStatus;
  @IsString() @IsOptional() metaTitle?: string;
  @IsString() @IsOptional() metaDesc?: string;
  @IsString() @IsNotEmpty() categoryId!: string;
  @IsArray() @IsString({ each: true }) @IsOptional() tags?: string[];
  @IsArray() @IsString({ each: true }) @IsOptional() productEmbeds?: string[];
}