import { IsString, IsNotEmpty, IsOptional, IsEnum, IsArray, IsNumber, IsInt, Min } from 'class-validator';

export enum DisputeSolutionTypeDto {
  REFUND_ONLY = 'REFUND_ONLY',
  RETURN_AND_REFUND = 'RETURN_AND_REFUND',
}

export enum DisputeStatusDto {
  PENDING_SELLER_REVIEW = 'PENDING_SELLER_REVIEW',
  SELLER_APPROVED = 'SELLER_APPROVED',
  BUYER_SHIPPED_BACK = 'BUYER_SHIPPED_BACK',
  SELLER_RECEIVED = 'SELLER_RECEIVED',
  REJECTED_BY_SELLER = 'REJECTED_BY_SELLER',
  ADMIN_MEDIATION = 'ADMIN_MEDIATION',
  RESOLVED_REFUNDED = 'RESOLVED_REFUNDED',
  RESOLVED_REJECTED = 'RESOLVED_REJECTED',
  CANCELLED_BY_BUYER = 'CANCELLED_BY_BUYER',
}

export class CreateSubOrderDisputeDto {
  @IsString()
  @IsOptional()
  reasonCode?: string; // DAMAGED, WRONG_ITEM, INCOMPLETE, NOT_AS_DESCRIBED, DEFECTIVE, OTHER

  @IsString()
  @IsOptional()
  reason?: string; // Fallback untuk backward-compatibility dengan frontend lama

  @IsString()
  @IsOptional()
  reasonDescription?: string;

  @IsString()
  @IsOptional()
  description?: string; // Fallback jika frontend mengirim description

  @IsString()
  @IsOptional()
  buyerNote?: string;

  @IsEnum(DisputeSolutionTypeDto)
  @IsOptional()
  solutionType?: DisputeSolutionTypeDto = DisputeSolutionTypeDto.REFUND_ONLY;

  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  evidenceImageUrls?: string[] = [];

  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  evidenceImages?: string[]; // Fallback jika frontend mengirim evidenceImages

  @IsString()
  @IsOptional()
  evidenceVideoUrl?: string;

  @IsNumber()
  @IsInt({ message: 'Nominal refund harus berupa bilangan bulat Rupiah' })
  @Min(0)
  @IsOptional()
  requestedRefundAmount?: number;

  @IsNumber()
  @IsInt({ message: 'Nominal refund harus berupa bilangan bulat Rupiah' })
  @Min(0)
  @IsOptional()
  requestedAmount?: number; // Fallback jika frontend mengirim requestedAmount
}

export class RespondSubOrderDisputeDto {
  @IsString()
  @IsNotEmpty()
  action!: 'ACCEPT' | 'REJECT' | 'ACCEPT_REFUND' | 'ACCEPT_RETURN_GOODS';

  @IsString()
  @IsOptional()
  rejectReason?: string;

  @IsString()
  @IsOptional()
  returnAddress?: string;

  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  counterProofUrls?: string[] = [];
}

export class ShipSubOrderReturnDto {
  @IsString()
  @IsNotEmpty()
  courierName!: string;

  @IsString()
  @IsNotEmpty()
  trackingNumber!: string;
}

export class MediateSubOrderDisputeDto {
  @IsString()
  @IsNotEmpty()
  winner!: 'BUYER' | 'SELLER';

  @IsString()
  @IsOptional()
  notes?: string;
}
