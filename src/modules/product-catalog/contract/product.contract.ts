export const PRODUCT_CONTRACT = 'PRODUCT_CONTRACT';

export interface StockReservationItem {
  productId: string;
  variantId?: string;
  quantity: number;
}

export interface StockReservationFailure {
  productId: string;
  variantId?: string;
  requestedQuantity: number;
  reason: 'PRODUCT_UNAVAILABLE' | 'INSUFFICIENT_STOCK' | 'VARIANT_INSUFFICIENT_STOCK';
}

export interface StockReservationResult {
  reserved: boolean;
  failedItem?: StockReservationFailure;
}

export interface IProductContract {
  getProductById(productId: string): Promise<any>;
  getProductsBatch(productIds: string[]): Promise<Map<string, any>>;
  /**
   * Batch hydration dalam bentuk publik (`MappedProduct`, sama dengan GET /products).
   * Mengembalikan produk termasuk yang nonaktif/soft-deleted agar konsumen
   * (mis. Wishlist) dapat menampilkan status "tidak tersedia" alih-alih menghilangkan item.
   */
  getPublicProductsBatch(productIds: string[]): Promise<Map<string, any>>;
  checkStockAvailability(
    productId: string,
    quantity: number,
    variantId?: string,
  ): Promise<boolean>;
  /**
   * P0-5: Synchronous, deadlock-safe atomic stock reservation executed inside a single
   * database transaction. Rolls back all items if any product or variant fails
   * `WHERE stock >= quantity AND isActive = true AND deletedAt IS NULL`.
   */
  reserveStockAtomic(
    items: StockReservationItem[],
    reason?: string,
  ): Promise<StockReservationResult>;
  /**
   * P0-5: Compensating atomic stock release used on checkout rollback or order cancellation.
   */
  releaseStockAtomic(
    items: StockReservationItem[],
    reason?: string,
  ): Promise<void>;
  updateProductStock(
    productId: string,
    quantityDelta: number,
    reason: string,
  ): Promise<void>;
  countProductsByVendor(vendorId: string): Promise<number>;
  getProductIdsByVendorAndCategory(
    shopId: string,
    categoryId?: string,
  ): Promise<string[]>;
  getVendorCategories(
    shopId: string,
  ): Promise<Array<{ id: string; name: string; slug: string; productCount: number }>>;
}
