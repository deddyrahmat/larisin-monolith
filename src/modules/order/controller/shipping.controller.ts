import {
  Controller,
  Get,
  Post,
  Patch,
  Param,
  Query,
  Body,
  UseGuards,
} from '@nestjs/common';
import { ShippingService } from '../service/shipping.service.js';
import {
  CreateShippingDetailsDto,
  UpdateShippingStatusDto,
  GetShippingOptionsDto,
} from '../dto/shipping.dto.js';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { Inject } from '@nestjs/common';
import { VENDOR_CONTRACT } from '../../vendor/contract/vendor.contract.js';
import type { IVendorContract } from '../../vendor/contract/vendor.contract.js';

@Controller('shipping')
export class ShippingController {
  constructor(
    private readonly shippingService: ShippingService,
    @Inject(VENDOR_CONTRACT) private readonly vendorContract: IVendorContract,
  ) {}

  @Get('provinces')
  async getProvinces() {
    return await this.shippingService.getProvinces();
  }

  @Get('provinces/:provinceId/cities')
  async getCities(@Param('provinceId') provinceId: string) {
    return await this.shippingService.getCities(provinceId);
  }

  @Get('cost')
  async getShippingCost(
    @Query('origin') origin: string,
    @Query('destination') destination: string,
    @Query('weight') weight: string,
    @Query('courier') courier: string,
  ) {
    return await this.shippingService.getShippingCost(
      origin,
      destination,
      parseInt(weight),
      courier,
    );
  }

  @Post('options')
  async getShippingOptions(@Body() dto: GetShippingOptionsDto) {
    const couriers = ['jne', 'pos', 'tiki'];
    const results = [];

    for (const shop of dto.shops) {
      const shopOptions = [];
      let originCity: string = shop.originCityId || '';
      if (!originCity) {
        try {
          const shopData = await this.vendorContract.getShopDetails(
            shop.shopId,
          );
          originCity = (shopData as any)?.shippingGatewayCityId || '501';
        } catch (e) {
          originCity = '501';
        }
      }

      for (const courier of couriers) {
        try {
          const cost = await this.shippingService.getShippingCost(
            originCity,
            dto.destinationCityId,
            shop.weight,
            courier,
          );
          if (cost && cost.length > 0) {
            shopOptions.push(...cost);
          }
        } catch (error) {
          // ignore error for specific courier
        }
      }
      results.push({
        shopId: shop.shopId,
        totalWeight: shop.weight || 1000,
        options: shopOptions,
      });
    }

    return results;
  }

  @Get(':orderId')
  @UseGuards(JwtAuthGuard)
  async getShippingDetails(@Param('orderId') orderId: string) {
    return await this.shippingService.getShippingDetails(orderId);
  }

  @Post()
  @UseGuards(JwtAuthGuard)
  async createShippingDetails(
    @Body() createShippingDetailsDto: CreateShippingDetailsDto,
  ) {
    return await this.shippingService.createShippingDetails(
      createShippingDetailsDto,
    );
  }

  @Patch(':orderId/status')
  @UseGuards(JwtAuthGuard)
  async updateShippingStatus(
    @Param('orderId') orderId: string,
    @Body() updateShippingStatusDto: UpdateShippingStatusDto,
  ) {
    return await this.shippingService.updateShippingStatus(
      orderId,
      updateShippingStatusDto,
    );
  }
}
