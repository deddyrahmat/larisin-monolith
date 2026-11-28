import { Inject, Injectable } from '@nestjs/common';
import { PRODUCT_CONTRACT } from '../../product-catalog/contract/product.contract.js';
import type { IProductContract } from '../../product-catalog/contract/product.contract.js';
import { isProductPurchasable } from '../../product-catalog/presenter/product.presenter.js';
import {
  ConflictAppException,
  NotFoundAppException,
} from '../../../core/exceptions/app.exception.js';
import { ErrorCode } from '../../../core/exceptions/error-codes.js';
import { createPaginationMeta } from '../../../core/utils/pagination.js';
import { WishlistRepository } from '../repository/wishlist.repository.js';
import { ListWishlistQueryDto } from '../dto/wishlist.dto.js';
import {
  toWishlistItemView,
  toWishlistStateView,
} from '../presenter/wishlist.presenter.js';

/** Batas wajar per akun — mencegah abuse & menjaga query hydration tetap ringan. */
export const WISHLIST_MAX_ITEMS = 500;

@Injectable()
export class WishlistService {
  constructor(
    private readonly repository: WishlistRepository,
    @Inject(PRODUCT_CONTRACT)
    private readonly productContract: IProductContract,
  ) {}

  /**
   * Daftar wishlist terhidrasi (paginasi). Detail produk diambil dalam SATU batch call
   * via PRODUCT_CONTRACT — tanpa N+1 dan tanpa join lintas database.
   */
  async list(userId: string, query: ListWishlistQueryDto) {
    const { page, limit } = query;
    const [records, total] = await Promise.all([
      this.repository.findPageByUser(userId, (page - 1) * limit, limit),
      this.repository.countByUser(userId),
    ]);

    const productMap = await this.productContract.getPublicProductsBatch(
      records.map((record) => record.productId),
    );

    return {
      data: records.map((record) => toWishlistItemView(record, productMap.get(record.productId))),
      meta: createPaginationMeta(total, page, limit),
    };
  }

  /**
   * Daftar ID produk saja — payload ringan untuk menandai state tombol Love
   * di seluruh ProductCard / PDP setelah login.
   */
  async listProductIds(userId: string) {
    const productIds = await this.repository.findProductIdsByUser(userId);
    return { data: productIds, meta: { total: productIds.length } };
  }

  /** Idempotent: menambahkan produk yang sudah ada di wishlist tidak dianggap error. */
  async add(userId: string, productId: string) {
    const existing = await this.repository.findOne(userId, productId);
    if (existing) {
      return {
        message: 'Produk sudah ada di Wishlist',
        data: toWishlistStateView(productId, existing),
      };
    }

    const product = await this.productContract.getProductById(productId);
    if (!isProductPurchasable(product)) {
      throw new NotFoundAppException(
        'Produk tidak ditemukan atau sudah tidak tersedia',
        ErrorCode.PRODUCT_NOT_FOUND,
        { productId },
      );
    }

    const total = await this.repository.countByUser(userId);
    if (total >= WISHLIST_MAX_ITEMS) {
      throw new ConflictAppException(
        `Wishlist sudah penuh (maksimal ${WISHLIST_MAX_ITEMS} produk). Hapus beberapa produk terlebih dahulu.`,
        ErrorCode.WISHLIST_LIMIT_REACHED,
        { limit: WISHLIST_MAX_ITEMS },
      );
    }

    const record = await this.repository.upsert(userId, productId);
    return {
      message: 'Produk disimpan ke Wishlist',
      data: toWishlistStateView(productId, record),
    };
  }

  /** Idempotent: menghapus item yang tidak ada tetap sukses (state akhir sama). */
  async remove(userId: string, productId: string) {
    await this.repository.delete(userId, productId);
    return {
      message: 'Produk dihapus dari Wishlist',
      data: toWishlistStateView(productId, null),
    };
  }
}
