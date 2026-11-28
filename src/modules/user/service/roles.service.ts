import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { RoleType } from '@prisma/client-user';
import { UserPrismaService } from '../repository/user-prisma.service.js';
import { PermissionQueryDto } from '../dto/roles.dto.js';
import { normalizeRoleName } from '../../../core/auth/portal-policy.js';

@Injectable()
export class RolesService {
  constructor(private readonly prisma: UserPrismaService) {}

  async findAllPermissions(query?: PermissionQueryDto) {
    const where: any = {};

    if (query?.search && query.search.trim()) {
      const s = query.search.trim();
      where.OR = [
        { name: { contains: s, mode: 'insensitive' } },
        { description: { contains: s, mode: 'insensitive' } },
      ];
    }

    if (query?.category && query.category.trim() && query.category.toUpperCase() !== 'ALL') {
      const cat = query.category.trim().toLowerCase();
      if (cat === 'vendor' || cat === 'shop') {
        const vendorOrShopConditions = [
          { name: { startsWith: 'vendor:' } },
          { name: { startsWith: 'shop:' } },
        ];
        if (where.OR) {
          where.AND = [
            { OR: where.OR },
            { OR: vendorOrShopConditions },
          ];
          delete where.OR;
        } else {
          where.OR = vendorOrShopConditions;
        }
      } else if (cat === 'system') {
        const systemConditions = [
          { name: { startsWith: 'manage_' } },
          { name: { startsWith: 'setting:' } },
        ];
        if (where.OR) {
          where.AND = [
            { OR: where.OR },
            { OR: systemConditions },
          ];
          delete where.OR;
        } else {
          where.OR = systemConditions;
        }
      } else {
        where.name = { startsWith: `${cat}:` };
      }
    }

    const allowedSortFields = ['name', 'description', 'id'];
    const sortBy = allowedSortFields.includes(query?.sortBy || '') ? query!.sortBy! : 'name';
    const sortOrder = query?.sortOrder === 'desc' ? 'desc' : 'asc';
    const orderBy = { [sortBy]: sortOrder };

    const page = Math.max(1, Number(query?.page) || 1);
    const limit = Math.max(1, Math.min(100, Number(query?.limit) || 20));
    const skip = (page - 1) * limit;

    const [total, rawPermissions] = await Promise.all([
      this.prisma.permission.count({ where }),
      this.prisma.permission.findMany({
        where,
        skip,
        take: limit,
        orderBy,
        select: { id: true, name: true, description: true },
      }),
    ]);

    const data = rawPermissions.map((p) => ({
      ...p,
      category: this.extractPermissionCategory(p.name),
    }));

    return {
      data,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  private extractPermissionCategory(name: string): string {
    if (name.includes(':')) {
      return name.split(':')[0];
    }
    if (name.startsWith('manage_')) {
      return 'system';
    }
    if (name.startsWith('shop')) {
      return 'vendor';
    }
    return 'other';
  }

  async createRole(
    name: string,
    type: 'TENANT' | 'GLOBAL',
    permissionNames: string[],
    tenantId?: string | null,
  ) {
    const permissions = await this.prisma.permission.findMany({
      where: { name: { in: permissionNames } },
    });
    if (permissions.length !== permissionNames.length) {
      const foundNames = permissions.map((permission) => permission.name);
      const invalidNames = permissionNames.filter((permission) => !foundNames.includes(permission));
      throw new BadRequestException(`Invalid permissions: ${invalidNames.join(', ')}`);
    }

    return this.prisma.$transaction(async (transaction) => {
      const role = await transaction.role.create({
        data: {
          name,
          type: type as RoleType,
          isSystem: false,
          tenantId: type === 'GLOBAL' ? null : tenantId || null,
        },
      });
      if (permissions.length > 0) {
        await transaction.rolePermission.createMany({
          data: permissions.map((permission) => ({ roleId: role.id, permissionId: permission.id })),
        });
      }
      return transaction.role.findUnique({
        where: { id: role.id },
        include: { permissions: { include: { permission: true } } },
      });
    });
  }

  findTenantRoles(tenantId: string) {
    return this.prisma.role.findMany({
      where: {
        OR: [
          { type: 'GLOBAL' },
          { type: 'TENANT', OR: [{ tenantId: null }, { tenantId }] },
        ],
      },
      include: { permissions: { include: { permission: true } } },
    });
  }

  async updateRolePermissions(id: string, name: string | undefined, permissionNames: string[]) {
    const role = await this.prisma.role.findUnique({ where: { id } });
    if (!role) throw new NotFoundException(`Role with ID ${id} not found`);
    if (role.isSystem) throw new BadRequestException('Cannot modify system roles');

    const permissions = await this.prisma.permission.findMany({ where: { name: { in: permissionNames } } });
    if (permissions.length !== permissionNames.length) {
      const foundNames = permissions.map((permission) => permission.name);
      const invalidNames = permissionNames.filter((permission) => !foundNames.includes(permission));
      throw new BadRequestException(`Invalid permissions: ${invalidNames.join(', ')}`);
    }

    return this.prisma.$transaction(async (transaction) => {
      await transaction.role.update({ where: { id }, data: { name: name ?? role.name } });
      await transaction.rolePermission.deleteMany({ where: { roleId: id } });
      if (permissions.length > 0) {
        await transaction.rolePermission.createMany({
          data: permissions.map((permission) => ({ roleId: id, permissionId: permission.id })),
        });
      }
      return transaction.role.findUnique({
        where: { id },
        include: { permissions: { include: { permission: true } } },
      });
    });
  }

  async assignRoleToUser(userId: string, roleId: string, tenantId: string | null) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new NotFoundException(`User with ID ${userId} not found`);
    const role = await this.prisma.role.findUnique({ where: { id: roleId } });
    if (!role) throw new NotFoundException(`Role with ID ${roleId} not found`);
    if (role.type === RoleType.TENANT && !tenantId) {
      throw new BadRequestException('Tenant roles require a tenantId');
    }
    const targetTenantId = role.type === RoleType.GLOBAL ? null : tenantId;

    // Strict Portal Segregation (Anti-Conflict-of-Interest Policy)
    const userRoles = await this.prisma.userRole.findMany({
      where: { userId },
      include: { role: { select: { name: true, type: true } } },
    });
    if (role.type === RoleType.GLOBAL && normalizeRoleName(role.name) !== 'CUSTOMER') {
      const hasTenantRole = userRoles.some(
        (ur) => ur.tenantId !== null || ur.role.type === RoleType.TENANT,
      );
      if (hasTenantRole) {
        throw new BadRequestException(
          'Pengguna yang terdaftar sebagai pemilik/staf toko tidak dapat diberikan peran Admin/Staf Platform. Gunakan akun terpisah.',
        );
      }
    }
    if (role.type === RoleType.TENANT) {
      const hasGlobalStaffRole = userRoles.some(
        (ur) =>
          ur.role.type === RoleType.GLOBAL &&
          normalizeRoleName(ur.role.name) !== 'CUSTOMER',
      );
      if (hasGlobalStaffRole) {
        throw new BadRequestException(
          'Akun Admin/Staf Platform tidak diperbolehkan memiliki peran toko (Vendor/Staf).',
        );
      }
    }

    return this.prisma.$transaction(async (transaction) => {
      if (role.type === RoleType.GLOBAL) {
        // Clear previous global role mapping so the newly assigned role is effective immediately
        await transaction.userRole.deleteMany({
          where: { userId, tenantId: null },
        });
      }

      let userRole = await transaction.userRole.findFirst({
        where: { userId, roleId, tenantId: targetTenantId },
        include: { role: true, user: { select: { id: true, email: true, name: true } } },
      });
      if (!userRole) {
        userRole = await transaction.userRole.create({
          data: { userId, roleId, tenantId: targetTenantId },
          include: { role: true, user: { select: { id: true, email: true, name: true } } },
        });
      }

      if (role.type === RoleType.GLOBAL) {
        await transaction.user.update({ where: { id: userId }, data: { role: role.name } });
      }
      return userRole;
    });
  }
}
