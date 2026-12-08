import { IsString, IsInt, IsNotEmpty, Min, IsOptional } from 'class-validator';

export class CreateCartItemDto {
  @IsString()
  @IsNotEmpty()
  productId!: string;

  @IsString()
  @IsNotEmpty()
  shopId!: string;

  @IsInt({ message: 'Jumlah produk harus berupa bilangan bulat' })
  @Min(1)
  quantity!: number;

  @IsInt({ message: 'Harga harus berupa bilangan bulat Rupiah' })
  @Min(0)
  price!: number;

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
  quantity!: number;
  price!: number;
  createdAt!: Date;
  updatedAt!: Date;
}

export class CartResponseDto {
  id!: string;
  userId!: string;
  items!: CartItemResponseDto[];
  createdAt!: Date;
  updatedAt!: Date;
}

export class CheckoutCartDto {
  shippingAddressId?: string;
  shippingCourier!: string; // 'jne' | 'pos' | 'tiki'
}
