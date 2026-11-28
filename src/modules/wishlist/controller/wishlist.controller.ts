import {
  Controller,
  Delete,
  Get,
  Param,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { WishlistService } from '../service/wishlist.service.js';
import { ListWishlistQueryDto } from '../dto/wishlist.dto.js';

/**
 * Customer Wishlist — AUTH ONLY.
 * Ownership diambil dari JWT (`req.user.id`), tidak pernah dari body/params.
 *
 * Semantik REST idempotent (PUT/DELETE per productId) dipilih ketimbang endpoint
 * "toggle" agar optimistic UI di frontend tidak desync saat user double-click
 * atau saat request di-retry oleh interceptor refresh-token.
 */
@UseGuards(JwtAuthGuard)
@Controller('wishlist')
export class WishlistController {
  constructor(private readonly wishlistService: WishlistService) {}

  /** GET /api/v1/wishlist?page=1&limit=20 — item terhidrasi + meta paginasi. */
  @Get()
  list(@Req() req: any, @Query() query: ListWishlistQueryDto) {
    return this.wishlistService.list(this.userId(req), query);
  }

  /** GET /api/v1/wishlist/ids — daftar productId untuk state tombol Love. */
  @Get('ids')
  listProductIds(@Req() req: any) {
    return this.wishlistService.listProductIds(this.userId(req));
  }

  /** PUT /api/v1/wishlist/:productId — simpan produk (idempotent). */
  @Put(':productId')
  add(@Req() req: any, @Param('productId') productId: string) {
    return this.wishlistService.add(this.userId(req), productId);
  }

  /** DELETE /api/v1/wishlist/:productId — hapus produk (idempotent). */
  @Delete(':productId')
  remove(@Req() req: any, @Param('productId') productId: string) {
    return this.wishlistService.remove(this.userId(req), productId);
  }

  private userId(req: any): string {
    return req.user?.id || req.user?.sub || req.user?.userId;
  }
}
