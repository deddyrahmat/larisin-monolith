import { IsEnum, IsInt, IsNumber, IsOptional, IsString, Min } from 'class-validator';

export enum PaymentMethodEnum {
  GOPAY = 'gopay',
  OVO = 'ovo',
  DANA = 'dana',
  SHOPEEPAY = 'shopeepay',
  LINKAJA = 'linkaja',
  BCA_VA = 'bca_va',
  MANDIRI_VA = 'mandiri_va',
  BNI_VA = 'bni_va',
  BRI_VA = 'bri_va',
  PERMATA_VA = 'permata_va',
  CIMB_VA = 'cimb_va',
  QRIS = 'qris',
  CREDIT_CARD = 'credit_card',
}

export class CreatePaymentDto {
  @IsString()
  orderId!: string;

  @IsOptional()
  @IsString()
  userId?: string;

  @IsOptional()
  @IsNumber()
  @IsInt({ message: 'Nominal harus bilangan bulat Rupiah tanpa desimal' })
  @Min(1000, { message: 'Jumlah pembayaran minimum Rp 1.000' })
  amount?: number;

  @IsOptional()
  @IsEnum(PaymentMethodEnum, { message: 'Metode pembayaran tidak valid' })
  paymentMethod?: string;

  @IsOptional()
  @IsString()
  customerName?: string;

  @IsOptional()
  @IsString()
  customerEmail?: string;
}

export class PaymentCallbackDto {
  order_id!: string;
  transaction_id!: string;
  status_code!: string;
  transaction_status!: string;
  gross_amount!: string;
  payment_type?: string;
  bank?: string;
  signature_key?: string;
  va_number?: string;
  masked_card?: string;
  [key: string]: unknown;
}

export class CreateRefundDto {
  @IsString()
  paymentId!: string;

  @IsNumber()
  @IsInt({ message: 'Nominal harus bilangan bulat Rupiah tanpa desimal' })
  @Min(1000, { message: 'Nominal refund minimal Rp 1.000' })
  amount!: number;

  @IsString()
  reason!: string;
}
