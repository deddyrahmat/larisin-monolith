import {
  IsString,
  IsOptional,
  IsNumber,
  IsArray,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';

export class ShopShippingRequest {
  @IsString()
  shopId!: string;

  @IsOptional()
  @IsString()
  originCityId?: string;

  @IsNumber()
  weight!: number;
}

export class GetShippingOptionsDto {
  @IsString()
  destinationCityId!: string;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ShopShippingRequest)
  shops!: ShopShippingRequest[];
}

export class CreateShippingDetailsDto {
  @IsString()
  orderId!: string;

  @IsString()
  courierName!: string;

  @IsOptional()
  @IsString()
  trackingNumber?: string;

  @IsOptional()
  @IsString()
  estimatedDelivery?: string;
}

export class UpdateShippingStatusDto {
  @IsString()
  status!: string; // 'PENDING' | 'IN_TRANSIT' | 'OUT_FOR_DELIVERY' | 'DELIVERED' | 'FAILED'
}

export class ProvinceResponseDto {
  id!: string;
  name!: string;
}

export class CityResponseDto {
  id!: string;
  provinceId!: string;
  name!: string;
  type!: string;
}

export class ShippingCostResponseDto {
  courier!: string;
  description!: string;
  services!: Array<{
    service: string;
    cost: number;
    etd: string;
    note: string;
  }>;
}
