import { Injectable, Inject } from '@nestjs/common';

import { UserPrismaService } from '../user/repository/user-prisma.service.js';
import {
  CreateAddressDto,
  UpdateAddressDto,
} from './dto/create-address.dto.js';
import { AddressEntity } from './entities/address.entity.js';
import {
  BadRequestAppException,
  NotFoundAppException,
} from '../../core/exceptions/app.exception.js';
import { ErrorCode } from '../../core/exceptions/error-codes.js';

@Injectable()
export class AddressService {
  constructor(private prisma: UserPrismaService) {}

  async create(
    userId: string,
    createAddressDto: CreateAddressDto,
  ): Promise<AddressEntity> {
    // Check if user exists
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
    });

    if (!user) {
      throw new BadRequestAppException(
        `User dengan ID ${userId} tidak ditemukan`,
        ErrorCode.USER_NOT_FOUND,
        { userId },
      );
    }

    // If isDefault = true, set other addresses isDefault to false
    if (createAddressDto.isDefault) {
      await this.prisma.address.updateMany({
        where: { userId, isDefault: true },
        data: { isDefault: false },
      });
    }

    const address = await this.prisma.address.create({
      data: {
        userId,
        ...createAddressDto,
      },
    });

    // Emit Kafka event

    return new AddressEntity(address);
  }

  async findAll(userId: string): Promise<AddressEntity[]> {
    const addresses = await this.prisma.address.findMany({
      where: { userId },
      orderBy: { isDefault: 'desc' },
    });

    return addresses.map((addr: any) => new AddressEntity(addr));
  }

  async findOne(id: string, userId: string): Promise<AddressEntity> {
    const address = await this.prisma.address.findFirst({
      where: { id, userId },
    });

    if (!address) {
      throw new NotFoundAppException(
        `Alamat dengan ID ${id} tidak ditemukan`,
        ErrorCode.NOT_FOUND,
        { addressId: id, userId },
      );
    }

    return new AddressEntity(address);
  }

  async update(
    id: string,
    userId: string,
    updateAddressDto: UpdateAddressDto,
  ): Promise<AddressEntity> {
    const address = await this.prisma.address.findFirst({
      where: { id, userId },
    });

    if (!address) {
      throw new NotFoundAppException(
        `Alamat dengan ID ${id} tidak ditemukan`,
        ErrorCode.NOT_FOUND,
        { addressId: id, userId },
      );
    }

    // If isDefault = true, set other addresses isDefault to false
    if (updateAddressDto.isDefault) {
      await this.prisma.address.updateMany({
        where: { userId, isDefault: true, id: { not: id } },
        data: { isDefault: false },
      });
    }

    const updatedAddress = await this.prisma.address.update({
      where: { id },
      data: updateAddressDto,
    });

    // Emit Kafka event

    return new AddressEntity(updatedAddress);
  }

  async remove(id: string, userId: string): Promise<{ message: string }> {
    const address = await this.prisma.address.findFirst({
      where: { id, userId },
    });

    if (!address) {
      throw new NotFoundAppException(
        `Alamat dengan ID ${id} tidak ditemukan`,
        ErrorCode.NOT_FOUND,
        { addressId: id, userId },
      );
    }

    await this.prisma.address.delete({
      where: { id },
    });

    // Emit Kafka event

    return { message: 'Alamat berhasil dihapus' };
  }

  async findDefaultAddress(userId: string): Promise<AddressEntity | null> {
    const address = await this.prisma.address.findFirst({
      where: { userId, isDefault: true },
    });

    return address ? new AddressEntity(address) : null;
  }

  async setPrimaryAddress(id: string, userId: string): Promise<AddressEntity> {
    const address = await this.prisma.address.findFirst({
      where: { id, userId },
    });

    if (!address) {
      throw new NotFoundAppException(
        `Alamat dengan ID ${id} tidak ditemukan`,
        ErrorCode.NOT_FOUND,
        { addressId: id, userId },
      );
    }

    // Set other addresses isDefault to false
    await this.prisma.address.updateMany({
      where: { userId, isDefault: true },
      data: { isDefault: false },
    });

    // Set this address isDefault to true
    const updatedAddress = await this.prisma.address.update({
      where: { id },
      data: { isDefault: true },
    });

    // Emit Kafka event

    return new AddressEntity(updatedAddress);
  }
}
