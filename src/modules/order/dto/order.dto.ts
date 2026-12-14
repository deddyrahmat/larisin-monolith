import {
  IsString,
  IsNumber,
  IsOptional,
  IsNotEmpty,
  IsArray,
  ValidateNested,
  IsIn,
  Min,
  IsInt,
} from 'class-validator';
import { Type } from 'class-transformer';
import {
  OrderStatus,
  PaymentStatus,
  ParentOrderStatus,
  SubOrderStatus,
} from '@prisma/client-order';

// ========== MULTI-VENDOR PARENT ORDER DTOs ==========

export class CreateParentOrderItemDto {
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

  @IsString()
  @IsNotEmpty()
  productName!: string;

  @IsString()
  @IsOptional()
  productImage?: string;

  @IsString()
  @IsOptional()
  imageUrl?: string;

  @IsOptional()
  @IsNumber()
  weight?: number;

  @IsOptional()
  @IsString()
  variantId?: string;

  @IsOptional()
  @IsString()
  variantName?: string;
}

export class ShippingSelectionDto {
  @IsString()
  @IsNotEmpty()
  shopId!: string;

  @IsString()
  @IsNotEmpty()
  @IsIn(['jne', 'pos', 'tiki', 'jnt', 'sicepat', 'anteraja', 'standard'], {
    message:
      'Kurir tidak valid. Pilih dari: jne, pos, tiki, jnt, sicepat, anteraja, standard',
  })
  courierName!: string;

  @IsInt({ message: 'Ongkos kirim harus berupa bilangan bulat Rupiah' })
  @Min(0)
  shippingCost!: number;

  @IsString()
  @IsNotEmpty()
  estimate!: string;
}

export class CreateParentOrderDto {
  @IsString()
  @IsOptional()
  userId?: string;

  @IsString()
  @IsNotEmpty()
  customerName!: string;

  @IsString()
  @IsNotEmpty()
  customerEmail!: string;

  @IsString()
  @IsOptional()
  shippingAddressId?: string;

  @IsString()
  @IsOptional()
  shippingAddressStreet?: string;

  @IsString()
  @IsOptional()
  shippingAddressCity?: string;

  @IsString()
  @IsOptional()
  shippingAddressCityCode?: string;

  @IsString()
  @IsOptional()
  shippingAddressProvince?: string;

  @IsString()
  @IsOptional()
  shippingAddressPostalCode?: string;

  @IsString()
  @IsOptional()
  shippingAddressPhone?: string;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CreateParentOrderItemDto)
  items!: CreateParentOrderItemDto[];

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ShippingSelectionDto)
  selectedShipping!: ShippingSelectionDto[];

  @IsString()
  @IsOptional()
  voucherId?: string;
}

export class SubOrderItemResponseDto {
  id!: string;
  subOrderId!: string;
  productId!: string;
  variantId?: string | null;
  variantName?: string | null;
  productName!: string;
  productImage?: string | null;
  imageUrl?: string | null;
  price!: number;
  quantity!: number;
  subtotal!: number;
  allocatedDiscount?: number;
  categoryId?: string | null;
}

export class SubOrderResponseDto {
  id!: string;
  parentOrderId!: string;
  shopId!: string;
  shopName?: string;
  userId!: string;
  customerName?: string;
  customerEmail?: string;
  customerPhone?: string;
  shippingAddress?:
    | {
        recipientName: string;
        phoneNumber: string;
        fullAddress: string;
        city: string;
        province: string;
        postalCode: string;
      }
    | string;
  subtotal!: number;
  shippingCost!: number;
  adminFeePercent!: number;
  adminFeeAmount!: number;
  totalAmount!: number;
  netPayoutAmount?: number;
  discountAmount?: number;
  voucherId?: string | null;
  voucherCode?: string | null;
  voucherDescription?: string | null;
  platformSubsidy?: number;
  buyerPaidAmount?: number;
  parentOrderSummary?: {
    id: string;
    subtotal: number;
    totalShippingCost: number;
    totalAdminFee: number;
    discountAmount: number;
    voucherId?: string | null;
    voucherCode?: string | null;
    totalAmount: number;
  };
  courierName?: string;
  trackingNumber?: string;
  shippingEstimate?: string;
  status!: SubOrderStatus;
  paymentStatus!: PaymentStatus;
  paymentExpiresAt?: string | null;
  items!: SubOrderItemResponseDto[];
  productImages?: string[];
  statusLogs?: any[];
  cancellationInfo?: {
    reasonCode: string | null;
    reason: string | null;
    note: string | null;
    cancelledBy: 'BUYER' | 'SELLER' | 'ADMIN' | 'SYSTEM' | null;
    cancelledAt: string | null;
    cancelRequestedAt: string | null;
    isCancelPendingSellerApproval: boolean;
  };
  refundInfo?: {
    isRefundable: boolean;
    refundAmount: number;
    paymentMethod: string | null;
    bankCode?: string | null;
    refundStatus: 'NONE' | 'PENDING' | 'PROCESSED' | 'FAILED';
    destinationLabel: string;
    estimatedSla: string;
    transactionId?: string | null;
    processedAt?: string | null;
    breakdown?: {
      subtotal: number;
      shippingCost: number;
      discountAmount: number;
      voucherCode?: string | null;
      courierName?: string | null;
      buyerPaidAmount: number;
    };
  };
  dispute?: any;
  isDisputable?: boolean;
  createdAt!: Date;
  updatedAt!: Date;
}

export class CancelSubOrderDto {
  @IsOptional()
  @IsString()
  reasonCode?: string;

  @IsOptional()
  @IsString()
  reason?: string;

  @IsOptional()
  @IsString()
  note?: string;
}

export class ParentOrderResponseDto {
  id!: string;
  userId!: string;
  customerName!: string;
  customerEmail!: string;
  shippingAddressStreet?: string;
  shippingAddressCity?: string;
  shippingAddressCityCode?: string;
  shippingAddressProvince?: string;
  shippingAddressPostalCode?: string;
  shippingAddressPhone?: string;
  subtotal!: number;
  totalShippingCost!: number;
  totalAdminFee!: number;
  discountAmount?: number;
  voucherId?: string | null;
  voucherCode?: string | null;
  totalAmount!: number;
  status!: ParentOrderStatus;
  paymentStatus!: PaymentStatus;
  paymentExpiresAt?: string | null;
  reservationStatus?: 'ACTIVE' | 'CONFIRMED' | 'RELEASED' | 'EXPIRED';
  subOrders!: SubOrderResponseDto[];
  productImages?: string[];
  createdAt!: Date;
  updatedAt!: Date;
}

export class UpdateSubOrderCourierDto {
  @IsString()
  @IsNotEmpty()
  courierName!: string;

  @IsInt({ message: 'Ongkos kirim harus berupa bilangan bulat Rupiah' })
  @Min(0)
  shippingCost!: number;

  @IsString()
  @IsNotEmpty()
  estimate!: string;
}

// ========== LEGACY ORDER DTOs (For Backward Compatibility) ==========

export class CreateOrderDto {
  @IsString()
  shippingCourier!: string; // 'jne' | 'pos' | 'tiki'

  @IsOptional()
  @IsString()
  shippingAddressId?: string;
}

export class OrderItemResponseDto {
  id!: string;
  orderId!: string;
  productId!: string;
  variantId?: string | null;
  variantName?: string | null;
  productName!: string;
  productImage?: string | null;
  imageUrl?: string | null;
  price!: number;
  quantity!: number;
  subtotal!: number;
  createdAt!: Date;
  updatedAt!: Date;
}

export class OrderResponseDto {
  id!: string;
  userId!: string;
  customerName!: string;
  customerEmail!: string;
  shippingAddressStreet?: string;
  shippingAddressCity?: string;
  shippingAddressProvince?: string;
  shippingAddressPostalCode?: string;
  shippingAddressPhone?: string;
  shippingCost!: number;
  shippingCourier?: string;
  shippingEstimate?: string;
  subtotal!: number;
  taxAmount!: number;
  totalAmount!: number;
  status!: OrderStatus;
  paymentStatus!: PaymentStatus;
  paymentExpiresAt?: string | null;
  items!: OrderItemResponseDto[];
  createdAt!: Date;
  updatedAt!: Date;
}

export class UpdateOrderStatusDto {
  @IsString()
  @IsNotEmpty()
  status!: string;
}

export class UpdatePaymentStatusDto {
  @IsString()
  @IsNotEmpty()
  paymentStatus!: string;
}
