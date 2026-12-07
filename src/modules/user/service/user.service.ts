import { Injectable } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import * as bcryptjs from 'bcryptjs';
import { UserPrismaService } from '../repository/user-prisma.service.js';
import { CreateUserDto, UpdateUserDto } from '../dto/create-user.dto.js';
import { UserEntity } from '../entities/user.entity.js';
import { normalizeEmail } from '../../../common/utils/email.normalizer.js';
import {
  BadRequestAppException,
  NotFoundAppException,
} from '../../../core/exceptions/app.exception.js';
import { ErrorCode } from '../../../core/exceptions/error-codes.js';

@Injectable()
export class UserService {
  constructor(
    private readonly prisma: UserPrismaService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  async create(createUserDto: CreateUserDto): Promise<UserEntity> {
    const normalizedEmail = normalizeEmail(createUserDto.email);

    const existingUser = await this.prisma.user.findUnique({
      where: { email: normalizedEmail },
    });

    if (existingUser) {
      throw new BadRequestAppException(
        'Email sudah terdaftar. Silakan login atau gunakan fitur pemulihan akun.',
        ErrorCode.USER_ALREADY_EXISTS,
        { email: normalizedEmail },
      );
    }

    const hashedPassword = await bcryptjs.hash(createUserDto.password, 10);

    const user = await this.prisma.user.create({
      data: {
        email: normalizedEmail,
        name: createUserDto.name,
        password: hashedPassword,
      },
    });

    const customerRole = await this.prisma.role.findFirst({
      where: { name: 'Customer' },
    });
    if (customerRole) {
      await this.prisma.userRole.create({
        data: {
          userId: user.id,
          roleId: customerRole.id,
          tenantId: null,
        },
      });
    }

    this.eventEmitter.emit('user.created', {
      userId: user.id,
      email: user.email,
      name: user.name,
      timestamp: new Date().toISOString(),
    });

    return new UserEntity(user);
  }

  async findAll(
    page = 1,
    limit = 20,
    search?: string,
    role?: string,
    options?: {
      excludeRole?: string;
      isStaff?: boolean;
      status?: string;
      isActive?: boolean;
      sortBy?: string;
      sortOrder?: string;
    },
  ): Promise<{ data: UserEntity[]; meta: any }> {
    const skip = (page - 1) * limit;
    const where: any = { deletedAt: null };

    if (search && search.trim()) {
      const q = search.trim();
      where.OR = [
        { name: { contains: q, mode: 'insensitive' } },
        { email: { contains: q, mode: 'insensitive' } },
      ];
    }

    if (role && role !== 'ALL') {
      where.role = role;
    } else if (options?.isStaff) {
      where.role = { notIn: ['CUSTOMER', 'Customer', 'VENDOR', 'Vendor', 'Vendor Owner', 'Vendor Staff'] };
    } else if (options?.excludeRole) {
      where.role = { not: options.excludeRole };
    }

    let targetIsActive: boolean | undefined = options?.isActive;
    if (targetIsActive === undefined && options?.status && options.status !== 'ALL') {
      const s = options.status.toUpperCase();
      if (s === 'ACTIVE') targetIsActive = true;
      else if (s === 'INACTIVE' || s === 'SUSPENDED') targetIsActive = false;
    }
    if (targetIsActive !== undefined) {
      where.isActive = targetIsActive;
    }

    const sortFieldMap: Record<string, string> = {
      id: 'id',
      name: 'name',
      email: 'email',
      role: 'role',
      isActive: 'isActive',
      status: 'isActive',
      createdAt: 'createdAt',
      updatedAt: 'updatedAt',
    };
    const sortField = options?.sortBy && sortFieldMap[options.sortBy] ? sortFieldMap[options.sortBy] : 'createdAt';
    const orderDirection = options?.sortOrder === 'asc' || options?.sortOrder === 'ascend' ? 'asc' : 'desc';
    const orderBy = { [sortField]: orderDirection };

    const baseWhere = { ...where };
    delete baseWhere.isActive;

    const [users, total, countActive, countInactive] = await Promise.all([
      this.prisma.user.findMany({
        skip,
        take: limit,
        where,
        select: {
          id: true,
          email: true,
          name: true,
          role: true,
          isActive: true,
          createdAt: true,
          updatedAt: true,
        },
        orderBy,
      }),
      this.prisma.user.count({ where }),
      this.prisma.user.count({ where: { ...baseWhere, isActive: true } }),
      this.prisma.user.count({ where: { ...baseWhere, isActive: false } }),
    ]);

    const countAll = countActive + countInactive;

    return {
      data: users.map(
        (user) => new UserEntity({ ...user, isActive: user.isActive ?? true }),
      ),
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
        hasNext: page * limit < total,
        hasPrev: page > 1,
        statusCounts: {
          all: countAll,
          active: countActive,
          inactive: countInactive,
          suspended: countInactive,
        },
      },
    };
  }

  async updateStatus(id: string, isActive: boolean) {
    const user = await this.prisma.user.findFirst({ where: { id, deletedAt: null } });
    if (!user) {
      throw new NotFoundAppException(
        `User dengan ID ${id} tidak ditemukan`,
        ErrorCode.USER_NOT_FOUND,
        { userId: id },
      );
    }

    const updatedUser = await this.prisma.user.update({
      where: { id },
      data: { isActive },
      select: { id: true, email: true, name: true, role: true, isActive: true },
    });
    await this.eventEmitter.emitAsync('user.status_updated', {
      userId: updatedUser.id,
      isActive: updatedUser.isActive,
      timestamp: new Date().toISOString(),
    });
    return updatedUser;
  }

  async createVerifiedUser(data: { name: string; email: string; password: string }): Promise<UserEntity> {
    const normalizedEmail = normalizeEmail(data.email);
    const existingUser = await this.prisma.user.findUnique({ where: { email: normalizedEmail } });
    if (existingUser) {
      throw new BadRequestAppException(
        'Email sudah terdaftar. Silakan login atau gunakan fitur pemulihan akun.',
        ErrorCode.USER_ALREADY_EXISTS,
        { email: normalizedEmail },
      );
    }

    const user = await this.prisma.user.create({
      data: { email: normalizedEmail, name: data.name, password: data.password },
    });
    const customerRole = await this.prisma.role.findFirst({ where: { name: 'Customer' } });
    if (customerRole) {
      await this.prisma.userRole.create({ data: { userId: user.id, roleId: customerRole.id, tenantId: null } });
    }
    this.eventEmitter.emit('user.created', {
      userId: user.id,
      email: user.email,
      name: user.name,
      timestamp: new Date().toISOString(),
    });
    return new UserEntity(user);
  }

  async createStaff(data: { name: string; email: string; password: string; roleId: string }): Promise<UserEntity> {
    const normalizedEmail = normalizeEmail(data.email);
    const existingUser = await this.prisma.user.findUnique({ where: { email: normalizedEmail } });
    if (existingUser) throw new BadRequestAppException('Email sudah terdaftar.', ErrorCode.USER_ALREADY_EXISTS);
    const role = await this.prisma.role.findUnique({ where: { id: data.roleId } });
    if (!role) throw new NotFoundAppException(`Role dengan ID ${data.roleId} tidak ditemukan`, ErrorCode.ROLE_NOT_FOUND);
    const hashedPassword = await bcryptjs.hash(data.password, 10);

    return this.prisma.$transaction(async (transaction) => {
      const user = await transaction.user.create({
        data: { email: normalizedEmail, name: data.name, password: hashedPassword, role: role.name },
      });
      await transaction.userRole.create({ data: { userId: user.id, roleId: role.id, tenantId: null } });
      this.eventEmitter.emit('user.created', {
        userId: user.id,
        email: user.email,
        name: user.name,
        timestamp: new Date().toISOString(),
      });
      return new UserEntity(user);
    });
  }

  async findOne(id: string): Promise<UserEntity> {
    const user = await this.prisma.user.findFirst({
      where: { id, deletedAt: null },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        isActive: true,
        createdAt: true,
        updatedAt: true,
      },
    });

    if (!user) {
      throw new NotFoundAppException(
        `User dengan ID ${id} tidak ditemukan`,
        ErrorCode.USER_NOT_FOUND,
        { userId: id },
      );
    }

    return new UserEntity(user);
  }

  async update(id: string, updateUserDto: UpdateUserDto): Promise<UserEntity> {
    const user = await this.prisma.user.findFirst({
      where: { id, deletedAt: null },
    });

    if (!user) {
      throw new NotFoundAppException(
        `User dengan ID ${id} tidak ditemukan`,
        ErrorCode.USER_NOT_FOUND,
        { userId: id },
      );
    }

    const updateData: any = { ...updateUserDto };
    if (updateUserDto.email) {
      updateData.email = normalizeEmail(updateUserDto.email);
    }

    const updatedUser = await this.prisma.user.update({
      where: { id },
      data: updateData,
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        isActive: true,
        createdAt: true,
        updatedAt: true,
      },
    });

    this.eventEmitter.emit('user.updated', {
      userId: updatedUser.id,
      email: updatedUser.email,
      name: updatedUser.name,
      timestamp: new Date().toISOString(),
    });

    return new UserEntity(updatedUser);
  }

  async remove(id: string): Promise<{ message: string }> {
    const user = await this.prisma.user.findFirst({
      where: { id, deletedAt: null },
    });

    if (!user) {
      throw new NotFoundAppException(
        `User dengan ID ${id} tidak ditemukan`,
        ErrorCode.USER_NOT_FOUND,
        { userId: id },
      );
    }

    await this.prisma.user.update({
      where: { id },
      data: {
        deletedAt: new Date(),
        isActive: false,
      },
    });

    await this.eventEmitter.emitAsync('user.deleted', {
      userId: id,
      timestamp: new Date().toISOString(),
    });

    return { message: `User ${id} berhasil dihapus` };
  }
}
