export const PRODUCT_CONTRACT = 'PRODUCT_CONTRACT';

export interface IProductContract {
  getProductById(productId: string): Promise<any | null>;
  getProductsBatch(productIds: string[]): Promise<Map<string, any>>;
  /**
   * Batch hydration dalam bentuk publik (`MappedProduct`, sama dengan GET /products).
   * Mengembalikan produk termasuk yang nonaktif/soft-deleted agar konsumen
   * (mis. Wishlist) dapat menampilkan status "tidak tersedia" alih-alih menghilangkan item.
   */
  getPublicProductsBatch(productIds: string[]): Promise<Map<string, any>>;
  checkStockAvailability(productId: string, quantity: number): Promise<boolean>;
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
