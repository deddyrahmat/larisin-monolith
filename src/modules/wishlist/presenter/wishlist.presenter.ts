import { isProductPurchasable } from '../../product-catalog/presenter/product.presenter.js';
import type { WishlistRecord } from '../repository/wishlist.repository.js';

/** Item wishlist terhidrasi untuk halaman Akun → Daftar Keinginan. */
export interface WishlistItemView {
  id: string;
  productId: string;
  wishlistedAt: Date;
  /** false bila produk dinonaktifkan / dihapus vendor → UI menampilkan badge "Tidak tersedia". */
  isAvailable: boolean;
  product: any | null;
}

/** Status kepemilikan wishlist untuk satu produk (respons mutasi PUT/DELETE). */
export interface WishlistStateView {
  productId: string;
  isWishlisted: boolean;
  wishlistedAt: Date | null;
}

export function toWishlistItemView(record: WishlistRecord, product: any | undefined): WishlistItemView {
  return {
    id: record.id,
    productId: record.productId,
    wishlistedAt: record.createdAt,
    isAvailable: isProductPurchasable(product),
    product: product ?? null,
  };
}

export function toWishlistStateView(productId: string, record: WishlistRecord | null): WishlistStateView {
  return {
    productId,
    isWishlisted: Boolean(record),
    wishlistedAt: record?.createdAt ?? null,
  };
}
