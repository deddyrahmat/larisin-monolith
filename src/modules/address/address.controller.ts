import { JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import {
  Controller,
  Get,
  Post,
  Body,
  Patch,
  Put,
  Param,
  Delete,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Request } from 'express';

import { AddressService } from './address.service.js';
import {
  CreateAddressDto,
  UpdateAddressDto,
} from './dto/create-address.dto.js';
import { AddressEntity } from './entities/address.entity.js';

@UseGuards(JwtAuthGuard)
@Controller('address')
export class AddressController {
  constructor(private readonly addressService: AddressService) {}

  @Post()
  async create(
    @Req() req: any,
    @Body() createAddressDto: CreateAddressDto,
  ): Promise<AddressEntity> {
    const userId = (req.user as any).sub || (req.user as any).userId;
    return this.addressService.create(userId, createAddressDto);
  }

  @Get()
  async findAll(@Req() req: any): Promise<AddressEntity[]> {
    const userId = (req.user as any).sub || (req.user as any).userId;
    return this.addressService.findAll(userId);
  }

  @Get('default')
  async findDefault(@Req() req: any): Promise<AddressEntity | null> {
    const userId = (req.user as any).sub || (req.user as any).userId;
    return this.addressService.findDefaultAddress(userId);
  }

  @Get(':id')
  async findOne(
    @Req() req: any,
    @Param('id') id: string,
  ): Promise<AddressEntity> {
    const userId = (req.user as any).sub || (req.user as any).userId;
    return this.addressService.findOne(id, userId);
  }

  @Patch(':id')
  async update(
    @Req() req: any,
    @Param('id') id: string,
    @Body() updateAddressDto: UpdateAddressDto,
  ): Promise<AddressEntity> {
    const userId = (req.user as any).sub || (req.user as any).userId;
    return this.addressService.update(id, userId, updateAddressDto);
  }

  @Put(':id')
  async updatePut(
    @Req() req: any,
    @Param('id') id: string,
    @Body() updateAddressDto: UpdateAddressDto,
  ): Promise<AddressEntity> {
    const userId = (req.user as any).sub || (req.user as any).userId;
    return this.addressService.update(id, userId, updateAddressDto);
  }

  @Patch(':id/default')
  async setPrimary(
    @Req() req: any,
    @Param('id') id: string,
  ): Promise<AddressEntity> {
    const userId = (req.user as any).sub || (req.user as any).userId;
    return this.addressService.setPrimaryAddress(id, userId);
  }

  @Delete(':id')
  async remove(
    @Req() req: any,
    @Param('id') id: string,
  ): Promise<{ message: string }> {
    const userId = (req.user as any).sub || (req.user as any).userId;
    return this.addressService.remove(id, userId);
  }
}
