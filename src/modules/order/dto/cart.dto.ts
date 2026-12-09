import { IsString, IsInt, IsNotEmpty, Min, IsOptional } from 'class-validator';

export class CreateCartItemDto {
  @IsString()
  @IsNotEmpty()
  productId!: string;

  @IsInt({ message: 'Jumlah produk harus berupa bilangan bulat' })
  @Min(1)
  quantity!: number;

  @IsOptional()
  @IsString()
  shopId?: string;

  @IsOptional()
  @IsInt({ message: 'Harga harus berupa bilangan bulat Rupiah' })
  @Min(0)
  price?: number;

  @IsOptional()
  @IsString()
  variantId?: string;

  @IsOptional()
  @IsString()
  variantName?: string;
}

export class UpdateCartItemDto {
  @IsInt({ message: 'Jumlah produk harus berupa bilangan bulat' })
  @Min(1)
  quantity!: number;
}

export class CartItemResponseDto {
  id!: string;
  cartId!: string;
  productId!: string;
  shopId!: string;
  shopName!: string;
  variantId!: string | null;
  variantName!: string | null;
  quantity!: number;
  price!: number;
  unitPrice!: number;
  addedPrice!: number;
  priceDelta!: number;
  priceDirection!: 'UNCHANGED' | 'INCREASED' | 'DECREASED';
  priceChanged!: boolean;
  availableStock!: number;
  availabilityStatus!:
    | 'AVAILABLE'
    | 'INSUFFICIENT_STOCK'
    | 'OUT_OF_STOCK'
    | 'PRODUCT_INACTIVE'
    | 'PRODUCT_DELETED'
    | 'SHOP_UNAVAILABLE'
    | 'VARIANT_UNAVAILABLE';
  section!: 'ACTIVE' | 'UNAVAILABLE';
  isPurchasable!: boolean;
  unavailableReason!: string | null;
  productName!: string;
  productSlug!: string | null;
  productImage!: string | null;
  weight!: number;
  categoryId!: string | null;
  categorySlug!: string | null;
  categoryName!: string | null;
  product!: Record<string, unknown> | null;
  createdAt!: Date;
  updatedAt!: Date;
}

export class CartSummaryResponseDto {
  totalItemCount!: number;
  activeItemCount!: number;
  purchasableItemCount!: number;
  insufficientStockCount!: number;
  unavailableItemCount!: number;
  priceChangedCount!: number;
}

export class CartResponseDto {
  id!: string;
  userId!: string;
  summary!: CartSummaryResponseDto;
  items!: CartItemResponseDto[];
  createdAt!: Date;
  updatedAt!: Date;
}

export class RemoveUnavailableCartItemsResponseDto {
  deletedCount!: number;
  deletedItemIds!: string[];
  cart!: CartResponseDto;
}

export class CheckoutCartDto {
  shippingAddressId?: string;
  shippingCourier!: string; // 'jne' | 'pos' | 'tiki'
}
