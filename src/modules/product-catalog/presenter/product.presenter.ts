/**
 * Product Presenter — Single Source of Truth untuk bentuk `MappedProduct`
 * yang dikonsumsi storefront (lihat docs/product-catalog-module/03-api-reference.md).
 *
 * Dipakai oleh:
 * - ProductCatalogService (listing, detail, search, related)
 * - ProductContractImpl.getPublicProductsBatch (hydration lintas modul, mis. Wishlist)
 *
 * Pure function: tanpa I/O, tanpa dependency NestJS → mudah di-test & dipakai ulang.
 */
export const PRODUCT_IMAGE_PLACEHOLDER =
  'https://placehold.co/300x300/f3f4f6/9ca3af?text=Gadget';

export interface PresentProductOptions {
  isFlashSale?: boolean;
}

export function toPublicProduct<T>(
  product: T,
  options: PresentProductOptions = {},
): any {
  if (!product) return product as any;
  const p = product as any;
  const discountPercent = Number(p.discountPercent) || 0;
  const basePrice = Number(p.price) || 0;
  const finalPrice = Math.round(basePrice - (basePrice * discountPercent) / 100);

  const images = Array.isArray(p.images) ? p.images : [];
  const imageUrl =
    images.length > 0 && images[0]?.url ? images[0].url : PRODUCT_IMAGE_PLACEHOLDER;

  const badges: string[] = [];
  const totalSold = Number(p.totalSold) || 0;
  if (totalSold >= 100) badges.push('Best Seller');
  else if (totalSold >= 50) badges.push('Hot');
  if (discountPercent >= 20) badges.push('Sale');

  return {
    ...p,
    status: p.status || (p.isActive ? 'ACTIVE' : 'INACTIVE'),
    basePrice,
    finalPrice,
    discountPercent,
    discountPercentage: discountPercent,
    sold: totalSold,
    shopName: p.shopName || 'Toko',
    imageUrl,
    badges,
    isFlashSale: options.isFlashSale ?? discountPercent > 0,
    variants: p.variants ?? [],
  };
}

/** Produk dianggap bisa dibeli bila aktif & tidak soft-deleted. */
export function isProductPurchasable(product: any): boolean {
  return Boolean(product && product.isActive && !product.deletedAt);
}
