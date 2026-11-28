import { Injectable, NotFoundException } from '@nestjs/common';
import { OrderPrismaService } from '../repository/order-prisma.service.js';
import { InternalShippingService } from './internal-shipping.service.js';
import {
  CreateShippingDetailsDto,
  UpdateShippingStatusDto,
} from '../dto/shipping.dto.js';

@Injectable()
export class ShippingService {
  constructor(
    private readonly prisma: OrderPrismaService,
    private shippingGatewayClient: InternalShippingService,
  ) {}

  async getProvinces() {
    const response = await this.shippingGatewayClient.getProvinces();
    return response?.cekongkir?.results || [];
  }

  async getCities(provinceId: string) {
    const response = await this.shippingGatewayClient.getCities(provinceId);
    return response?.cekongkir?.results || [];
  }

  async getShippingCost(
    origin: string,
    destination: string,
    weight: number,
    courier: string,
  ) {
    const response = await this.shippingGatewayClient.getShippingCost({
      origin,
      destination,
      weight,
      courier: courier.toLowerCase(),
    });

    return (
      response.costs?.map((cost) => ({
        courier: courier.toLowerCase(),
        description: cost.description,
        services: cost.cost.map((c: any) => ({
          service: c.service || cost.service,
          cost: c.value,
          etd: c.etd,
          note: c.note,
        })),
      })) || []
    );
  }

  async createShippingDetails(
    createShippingDetailsDto: CreateShippingDetailsDto,
  ) {
    // Check if order exists
    const order = await this.prisma.order.findUnique({
      where: { id: createShippingDetailsDto.orderId },
    });

    if (!order) {
      throw new NotFoundException('Order not found');
    }

    // Check if shipping details already exist
    const existingShipping = await this.prisma.shippingDetails.findUnique({
      where: { orderId: createShippingDetailsDto.orderId },
    });

    if (existingShipping) {
      // Update existing shipping details
      return await this.prisma.shippingDetails.update({
        where: { orderId: createShippingDetailsDto.orderId },
        data: {
          courierName: createShippingDetailsDto.courierName,
          trackingNumber: createShippingDetailsDto.trackingNumber,
          estimatedDelivery: createShippingDetailsDto.estimatedDelivery,
        },
      });
    }

    // Create new shipping details
    return await this.prisma.shippingDetails.create({
      data: createShippingDetailsDto as any,
    });
  }

  async updateShippingStatus(
    orderId: string,
    updateShippingStatusDto: UpdateShippingStatusDto,
  ) {
    const shippingDetails = await this.prisma.shippingDetails.findUnique({
      where: { orderId },
    });

    if (!shippingDetails) {
      throw new NotFoundException('Shipping details not found');
    }

    return await this.prisma.shippingDetails.update({
      where: { orderId },
      data: { status: updateShippingStatusDto.status as any },
    });
  }

  async getShippingDetails(orderId: string) {
    const shippingDetails = await this.prisma.shippingDetails.findUnique({
      where: { orderId },
    });

    if (!shippingDetails) {
      throw new NotFoundException('Shipping details not found');
    }

    return shippingDetails;
  }
}
