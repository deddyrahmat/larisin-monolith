import { Type } from 'class-transformer';
import { IsInt, IsOptional, Max, Min } from 'class-validator';

export const WISHLIST_DEFAULT_PAGE_SIZE = 20;
export const WISHLIST_MAX_PAGE_SIZE = 100;

/** Query untuk GET /api/v1/wishlist (paginasi standar `{ data, meta }`). */
export class ListWishlistQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(WISHLIST_MAX_PAGE_SIZE)
  limit: number = WISHLIST_DEFAULT_PAGE_SIZE;
}
