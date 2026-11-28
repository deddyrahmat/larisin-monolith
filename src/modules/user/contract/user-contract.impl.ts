import { Injectable } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { IUserContract, TenantCustomRoleResult } from './user.contract.js';
import { UserPrismaService } from '../repository/user-prisma.service.js';
import { UserEntity } from '../entities/user.entity.js';
import { normalizeEmail } from '../../../common/utils/email.normalizer.js';
import { ConflictAppException, NotFoundAppException } from '../../../core/exceptions/app.exception.js';
import { ErrorCode } from '../../../core/exceptions/error-codes.js';
import { isPlatformAdminOrStaff as checkPlatformAdminRole, normalizeRoleName } from '../../../core/auth/portal-policy.js';
import * as bcryptjs from 'bcryptjs';
import { randomBytes } from 'crypto';

const SYSTEM_RESERVED_ROLE_NAMES = [
  'Vendor Owner',
  'Vendor Staff',
  'Admin Toko',
  'Operasional Gudang',
  'Layanan Pelanggan',
  'Keuangan Toko',
  'Super Admin',
  'Customer',
];

@Injectable()
export class UserContractImpl implements IUserContract {
  constructor(
    private readonly prisma: UserPrismaService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  async getUserById(id: string): Promise<UserEntity | null> {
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
    return user ? new UserEntity(user) : null;
  }

  async getUserByEmail(email: string): Promise<UserEntity | null> {
    const user = await this.prisma.user.findFirst({
      where: { email: normalizeEmail(email), deletedAt: null },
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
    return user ? new UserEntity(user) : null;
  }

  async getUserDefaultAddress(userId: string): Promise<any | null> {
    return this.prisma.address.findFirst({
      where: { userId, isDefault: true },
    });
  }

  async validateUser(userId: string) {
    const user = await this.prisma.user.findFirst({
      where: { id: userId, deletedAt: null },
      select: { id: true, email: true, name: true, role: true, isActive: true },
    });

    if (!user) {
      return {
        exists: false,
        user_id: userId,
        email: '',
        name: '',
        role: '',
        is_active: false,
      };
    }

    return {
      exists: true,
      user_id: user.id,
      email: user.email,
      name: user.name,
      role: user.role || 'CUSTOMER',
      is_active: user.isActive,
    };
  }

  async getUser(userId: string) {
    const user = await this.prisma.user.findFirst({
      where: { id: userId, deletedAt: null },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        createdAt: true,
        updatedAt: true,
        profile: { select: { phoneNumber: true, profileImage: true } },
      },
    });

    if (!user) {
      return {
        user_id: userId,
        email: '',
        name: '',
        role: '',
        avatar: '',
        phone: '',
        created_at: 0,
        updated_at: 0,
      };
    }

    return {
      user_id: user.id,
      email: user.email,
      name: user.name,
      role: user.role || 'CUSTOMER',
      avatar: user.profile?.profileImage || '',
      phone: user.profile?.phoneNumber || '',
      created_at: user.createdAt.getTime(),
      updated_at: user.updatedAt.getTime(),
    };
  }

  async checkEmailExists(email: string) {
    const user = await this.prisma.user.findFirst({
      where: { email: normalizeEmail(email), deletedAt: null },
      select: { id: true, name: true },
    });

    return user
      ? { exists: true, user_id: user.id, name: user.name }
      : { exists: false, user_id: '', name: '' };
  }

  async getUserRole(userId: string) {
    const user = await this.prisma.user.findFirst({
      where: { id: userId, deletedAt: null },
      select: { id: true, role: true },
    });
    if (!user) return { user_id: userId, role: '', permissions: [] };

    const userRoles = await this.prisma.userRole.findMany({
      where: { userId },
      include: { role: { include: { permissions: { include: { permission: true } } } } },
    });
    const permissions = new Set<string>();
    for (const userRole of userRoles) {
      for (const rolePermission of userRole.role.permissions) {
        permissions.add(rolePermission.permission.name);
      }
    }

    return {
      user_id: user.id,
      role: user.role || 'CUSTOMER',
      permissions: [...permissions],
    };
  }

  async validateUserPermissions(
    userId: string,
    requiredPermissions: string[],
    tenantId?: string,
  ) {
    const userRoles = await this.prisma.userRole.findMany({
      where: { userId, user: { deletedAt: null } },
      include: { role: { include: { permissions: { include: { permission: true } } } } },
    });
    const userPermissions = new Set<string>();
    for (const userRole of userRoles) {
      const isGlobal = userRole.role.type === 'GLOBAL' || !userRole.tenantId;
      if (isGlobal || userRole.tenantId === tenantId) {
        // Multi-tenant security isolation: if role has tenantId, it MUST match tenantId
        if (userRole.role.tenantId && userRole.role.tenantId !== tenantId) {
          continue;
        }
        for (const rolePermission of userRole.role.permissions) {
          userPermissions.add(rolePermission.permission.name);
        }
      }
    }
    return {
      is_authorized: requiredPermissions.every((permission) =>
        userPermissions.has(permission),
      ),
    };
  }

  async assignUserRoleToTenant(email: string, roleName: string, tenantId: string) {
    const normalizedEmail = normalizeEmail(email);
    let user = await this.prisma.user.findFirst({
      where: { email: normalizedEmail, deletedAt: null },
    });
    if (user && (await this.isPlatformAdminOrStaff(user.id))) {
      return {
        success: false,
        message: 'Akun Admin/Staf Platform tidak diperbolehkan memiliki peran toko.',
      };
    }
    // Multi-tenant security isolation: prioritize custom role of this tenant, fallback to system tenant role
    let role = await this.prisma.role.findFirst({
      where: {
        name: { equals: roleName, mode: 'insensitive' },
        type: 'TENANT',
        tenantId,
      },
    });
    if (!role) {
      role = await this.prisma.role.findFirst({
        where: {
          name: { equals: roleName, mode: 'insensitive' },
          type: 'TENANT',
          tenantId: null,
        },
      });
    }
    if (!role) return { success: false, message: `Role ${roleName} not found or not accessible for tenant ${tenantId}` };

    if (!user) {
      const password = await bcryptjs.hash(
        process.env.DEFAULT_STAFF_PASSWORD || `${randomBytes(12).toString('hex')}!`,
        10,
      );
      user = await this.prisma.user.create({
        data: { email: normalizedEmail, name: normalizedEmail.split('@')[0], password, role: 'CUSTOMER' },
      });
      this.eventEmitter.emit('user.staff_invited', {
        userId: user.id,
        email: normalizedEmail,
        roleName,
        shopId: tenantId,
        timestamp: new Date().toISOString(),
      });
    }

    await this.prisma.userRole.upsert({
      where: {
        userId_roleId_tenantId: { userId: user.id, roleId: role.id, tenantId },
      },
      update: {},
      create: { userId: user.id, roleId: role.id, tenantId },
    });

    return {
      success: true,
      message: `Assigned user ${normalizedEmail} to role ${roleName} for tenant ${tenantId}`,
    };
  }

  async assignTenantRole(data: { userId: string; roleName: string; tenantId: string }) {
    // Multi-tenant security isolation: strictly prioritize custom role of this tenant, fallback to system tenant role
    let role = await this.prisma.role.findFirst({
      where: {
        name: { equals: data.roleName, mode: 'insensitive' },
        type: 'TENANT',
        tenantId: data.tenantId,
      },
    });
    if (!role) {
      role = await this.prisma.role.findFirst({
        where: {
          name: { equals: data.roleName, mode: 'insensitive' },
          type: 'TENANT',
          tenantId: null,
        },
      });
    }
    if (!role) return { success: false, reason: 'ROLE_NOT_FOUND_OR_FORBIDDEN' };
    
    const user = await this.prisma.user.findUnique({ where: { id: data.userId } });
    if (!user || user.deletedAt) return { success: false, reason: 'USER_NOT_FOUND' };
    if (await this.isPlatformAdminOrStaff(user.id)) {
      return { success: false, reason: 'PLATFORM_ADMIN_FORBIDDEN' };
    }

    await this.prisma.userRole.upsert({
      where: {
        userId_roleId_tenantId: { userId: data.userId, roleId: role.id, tenantId: data.tenantId },
      },
      update: {},
      create: { userId: data.userId, roleId: role.id, tenantId: data.tenantId },
    });
    return { success: true };
  }

  async hasTenantRole(userId: string, roleName: string, tenantId: string) {
    let role = await this.prisma.role.findFirst({
      where: {
        name: { equals: roleName, mode: 'insensitive' },
        type: 'TENANT',
        tenantId,
      },
    });
    if (!role) {
      role = await this.prisma.role.findFirst({
        where: {
          name: { equals: roleName, mode: 'insensitive' },
          type: 'TENANT',
          tenantId: null,
        },
      });
    }
    if (!role) return false;
    
    const ur = await this.prisma.userRole.findUnique({
      where: {
        userId_roleId_tenantId: { userId, roleId: role.id, tenantId },
      }
    });
    return !!ur;
  }

  async revokeTenantRole(userId: string, roleName: string, tenantId: string) {
    let role = await this.prisma.role.findFirst({
      where: {
        name: { equals: roleName, mode: 'insensitive' },
        type: 'TENANT',
        tenantId,
      },
    });
    if (!role) {
      role = await this.prisma.role.findFirst({
        where: {
          name: { equals: roleName, mode: 'insensitive' },
          type: 'TENANT',
          tenantId: null,
        },
      });
    }
    if (!role) return { success: false, reason: 'ROLE_NOT_FOUND_OR_FORBIDDEN' };
    
    await this.prisma.userRole.deleteMany({
      where: { userId, roleId: role.id, tenantId },
    });
    return { success: true };
  }

  async getTenantCustomRoles(tenantId: string): Promise<TenantCustomRoleResult[]> {
    if (!tenantId) return [];
    const roles = await this.prisma.role.findMany({
      where: {
        type: 'TENANT',
        tenantId, // STRICT MULTI-TENANT ISOLATION: ONLY this vendor's tenantId!
        isSystem: false,
      },
      include: {
        permissions: {
          include: { permission: true },
        },
      },
      orderBy: { name: 'asc' },
    });

    return roles.map((r) => ({
      id: r.id,
      name: r.name,
      description: undefined,
      type: r.type,
      tenantId: r.tenantId!,
      isSystem: r.isSystem,
      permissions: r.permissions.map((rp) => rp.permission.name),
    }));
  }

  async createTenantCustomRole(data: {
    tenantId: string;
    name: string;
    description?: string;
    permissions: string[];
  }): Promise<TenantCustomRoleResult> {
    const trimmedName = data.name.trim();

    // 1. Prevent using reserved system role names
    if (SYSTEM_RESERVED_ROLE_NAMES.some((r) => r.toLowerCase() === trimmedName.toLowerCase())) {
      throw new ConflictAppException(
        `Nama peran "${trimmedName}" adalah nama peran sistem yang dilindungi dan tidak dapat digunakan.`,
        ErrorCode.CONFLICT,
      );
    }

    // 2. Multi-tenant isolation: check collision strictly within THIS tenant
    const existing = await this.prisma.role.findFirst({
      where: {
        name: { equals: trimmedName, mode: 'insensitive' },
        type: 'TENANT',
        tenantId: data.tenantId,
      },
    });
    if (existing) {
      throw new ConflictAppException(
        `Nama peran "${trimmedName}" sudah digunakan di toko Anda. Silakan gunakan nama peran lain.`,
        ErrorCode.CONFLICT,
      );
    }

    const perms = await this.prisma.permission.findMany({
      where: { name: { in: data.permissions } },
    });

    const role = await this.prisma.role.create({
      data: {
        name: trimmedName,
        type: 'TENANT',
        tenantId: data.tenantId, // STRICT ISOLATION
        isSystem: false,
        permissions: {
          create: perms.map((p) => ({
            permissionId: p.id,
          })),
        },
      },
      include: {
        permissions: { include: { permission: true } },
      },
    });

    return {
      id: role.id,
      name: role.name,
      description: data.description,
      type: role.type,
      tenantId: role.tenantId!,
      isSystem: role.isSystem,
      permissions: role.permissions.map((rp) => rp.permission.name),
    };
  }

  async updateTenantCustomRole(
    tenantId: string,
    roleIdOrName: string,
    data: {
      name?: string;
      description?: string;
      permissions?: string[];
    },
  ): Promise<TenantCustomRoleResult> {
    const role = await this.prisma.role.findFirst({
      where: {
        OR: [{ id: roleIdOrName }, { name: roleIdOrName }],
        tenantId, // STRICT ISOLATION: Must belong strictly to THIS tenant!
        isSystem: false,
      },
      include: {
        permissions: { include: { permission: true } },
      },
    });

    if (!role) {
      throw new NotFoundAppException(
        'Peran kustom tidak ditemukan pada toko Anda atau bukan milik toko ini.',
        ErrorCode.NOT_FOUND,
      );
    }

    let trimmedName = role.name;
    if (data.name && data.name.trim() !== role.name) {
      trimmedName = data.name.trim();

      // 1. Prevent renaming to reserved system role names
      if (SYSTEM_RESERVED_ROLE_NAMES.some((r) => r.toLowerCase() === trimmedName.toLowerCase())) {
        throw new ConflictAppException(
          `Nama peran "${trimmedName}" adalah nama peran sistem yang dilindungi dan tidak dapat digunakan.`,
          ErrorCode.CONFLICT,
        );
      }

      // 2. Multi-tenant isolation: check collision strictly within THIS tenant
      const existing = await this.prisma.role.findFirst({
        where: {
          id: { not: role.id },
          name: { equals: trimmedName, mode: 'insensitive' },
          type: 'TENANT',
          tenantId,
        },
      });
      if (existing) {
        throw new ConflictAppException(
          `Nama peran "${trimmedName}" sudah digunakan di toko Anda. Silakan gunakan nama peran lain.`,
          ErrorCode.CONFLICT,
        );
      }
    }

    // Update permissions if provided
    if (data.permissions && Array.isArray(data.permissions)) {
      const perms = await this.prisma.permission.findMany({
        where: { name: { in: data.permissions } },
      });

      await this.prisma.rolePermission.deleteMany({
        where: { roleId: role.id },
      });

      await this.prisma.rolePermission.createMany({
        data: perms.map((p) => ({
          roleId: role.id,
          permissionId: p.id,
        })),
      });
    }

    const updatedRole = await this.prisma.role.update({
      where: { id: role.id },
      data: {
        name: trimmedName,
      },
      include: {
        permissions: { include: { permission: true } },
      },
    });

    return {
      id: updatedRole.id,
      name: updatedRole.name,
      previousName: role.name,
      description: data.description,
      type: updatedRole.type,
      tenantId: updatedRole.tenantId!,
      isSystem: updatedRole.isSystem,
      permissions: updatedRole.permissions.map((rp) => rp.permission.name),
    };
  }

  async deleteTenantCustomRole(tenantId: string, roleIdOrName: string): Promise<{ success: boolean; reason?: string }> {
    const role = await this.prisma.role.findFirst({
      where: {
        OR: [{ id: roleIdOrName }, { name: roleIdOrName }],
        tenantId, // STRICT ISOLATION: Must belong strictly to THIS tenant!
        isSystem: false,
      },
    });
    if (!role) {
      return { success: false, reason: 'ROLE_NOT_FOUND_OR_FORBIDDEN' };
    }

    await this.prisma.role.delete({
      where: { id: role.id },
    });
    return { success: true };
  }

  async validateTenantRole(
    tenantId: string,
    roleName: string,
  ): Promise<{ valid: boolean; permissions: string[]; isCustom: boolean }> {
    let role = await this.prisma.role.findFirst({
      where: {
        name: { equals: roleName, mode: 'insensitive' },
        type: 'TENANT',
        tenantId,
      },
      include: {
        permissions: { include: { permission: true } },
      },
    });
    if (!role) {
      role = await this.prisma.role.findFirst({
        where: {
          name: { equals: roleName, mode: 'insensitive' },
          type: 'TENANT',
          tenantId: null,
        },
        include: {
          permissions: { include: { permission: true } },
        },
      });
    }
    if (!role) {
      return { valid: false, permissions: [], isCustom: false };
    }
    return {
      valid: true,
      permissions: role.permissions.map((rp) => rp.permission.name),
      isCustom: role.tenantId === tenantId,
    };
  }

  async createStaffUser(data: {
    email: string;
    name: string;
    passwordHash: string;
    phoneNumber?: string;
  }): Promise<UserEntity> {
    const normalizedEmail = normalizeEmail(data.email);
    const existing = await this.prisma.user.findFirst({
      where: { email: normalizedEmail, deletedAt: null },
    });
    if (existing) {
      throw new ConflictAppException('Pengguna dengan email ini sudah terdaftar');
    }

    const user = await this.prisma.user.create({
      data: {
        email: normalizedEmail,
        name: data.name.trim(),
        password: data.passwordHash,
        role: 'CUSTOMER',
        isActive: true,
        profile: data.phoneNumber
          ? {
              create: {
                phoneNumber: data.phoneNumber.trim(),
              },
            }
          : undefined,
      },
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

    const customerRole = await this.prisma.role.findFirst({ where: { name: 'Customer' } });
    if (customerRole) {
      await this.prisma.userRole.create({
        data: { userId: user.id, roleId: customerRole.id, tenantId: null },
      });
    }

    return new UserEntity(user);
  }

  async isPlatformAdminOrStaff(userId: string): Promise<boolean> {
    const user = await this.prisma.user.findFirst({
      where: { id: userId, deletedAt: null },
      select: {
        role: true,
        roles: {
          include: {
            role: {
              select: { name: true, type: true, permissions: { select: { permissionId: true } } },
            },
          },
        },
      },
    });
    if (!user) return false;

    const hasGlobalStaffRole = user.roles.some(
      (ur) =>
        ur.role.type === 'GLOBAL' &&
        (normalizeRoleName(ur.role.name) !== 'CUSTOMER' || ur.role.permissions.length > 0),
    );
    if (hasGlobalStaffRole) return true;

    return checkPlatformAdminRole(user.role, []);
  }

  async countUsers(): Promise<number> {
    return this.prisma.user.count({ where: { deletedAt: null } });
  }
}
