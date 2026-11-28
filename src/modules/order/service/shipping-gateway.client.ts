import { Injectable } from '@nestjs/common';
import { HttpService } from '@nestjs/axios';
import { firstValueFrom } from 'rxjs';
const shippingGatewayConfig = {
  baseUrl:
    process.env.SHIPPING_GATEWAY_BASE_URL ||
    'https://api.rajaongkir.com/starter',
  apiKey: process.env.SHIPPING_GATEWAY_API_KEY || '',
};

export interface ShippingCostResponse {
  costs: Array<{
    service: string;
    description: string;
    cost: Array<{
      value: number;
      etd: string;
      note: string;
    }>;
  }>;
}

export interface ShippingCostRequest {
  origin: string; // City ID
  destination: string; // City ID
  weight: number; // Grams
  courier: string; // 'jne' | 'pos' | 'tiki'
}

@Injectable()
export class ShippingGatewayClient {
  constructor(private readonly httpService: HttpService) {}

  async getShippingCost(
    request: ShippingCostRequest,
  ): Promise<ShippingCostResponse> {
    try {
      const response = await firstValueFrom(
        this.httpService.post<ShippingCostResponse>(
          `${shippingGatewayConfig.baseUrl}/cost`,
          {
            origin: request.origin,
            destination: request.destination,
            weight: request.weight,
            courier: request.courier,
          },
          {
            headers: { key: shippingGatewayConfig.apiKey },
          },
        ),
      );
      return response.data;
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Unknown error';
      throw new Error(
        `Failed to fetch shipping cost from Shipping Gateway: ${msg}`,
      );
    }
  }

  async getProvinces(): Promise<any> {
    try {
      const response = await firstValueFrom(
        this.httpService.get(`${shippingGatewayConfig.baseUrl}/province`, {
          headers: { key: shippingGatewayConfig.apiKey },
        }),
      );
      return response.data;
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Unknown error';
      throw new Error(
        `Failed to fetch provinces from Shipping Gateway: ${msg}`,
      );
    }
  }

  async getCities(provinceId: string): Promise<any> {
    try {
      const response = await firstValueFrom(
        this.httpService.get(
          `${shippingGatewayConfig.baseUrl}/city?province=${provinceId}`,
          { headers: { key: shippingGatewayConfig.apiKey } },
        ),
      );
      return response.data;
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Unknown error';
      throw new Error(`Failed to fetch cities from Shipping Gateway: ${msg}`);
    }
  }
}
