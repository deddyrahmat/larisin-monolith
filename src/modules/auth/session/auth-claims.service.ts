import { Injectable } from '@nestjs/common';
import { UserPrismaService } from '../../user/repository/user-prisma.service.js';
import { UnauthorizedAppException } from '../../../core/exceptions/app.exception.js';
import { ErrorCode } from '../../../core/exceptions/error-codes.js';
import {
  isPlatformAdminOrStaff,
  isVendorRoleName,
  normalizeRoleName,
} from '../../../core/auth/portal-policy.js';

export interface SessionClaims {
  sub: string;
  email: string;
  primaryRole: string;
  global_permissions: string[];
  tenant_permissions: Record<string, string[]>;
}

export interface UserWithAuthRelations {
  id: string;
  name: string;
  email: string;
  password: string;
  role: string;
  isActive: boolean;
  deletedAt: Date | null;
  profile?: { profileImage: string | null } | null;
  roles: Array<{
    tenantId: string | null;
    role: {
      name: string;
      tenantId: string | null;
      permissions: Array<{
        permission: {
          name: string;
        };
      }>;
    };
  }>;
}

export const USER_WITH_AUTH_RELATIONS_INCLUDE = {
  profile: {
    select: { profileImage: true },
  },
  roles: {
    include: {
      role: {
        include: {
          permissions: {
            include: {
              permission: true,
            },
          },
        },
      },
    },
  },
} as const;

@Injectable()
export class AuthClaimsService {
  private static ROLE_PRIORITY = [
    'SUPER_ADMIN',
    'ADMIN',
    'CS',
    'STAFF_PROMO',
    'VENDOR_OWNER',
    'VENDOR_STAFF',
    'CUSTOMER',
  ];

  constructor(private prisma: UserPrismaService) {}

  async loadUserWithClaims(
    userId: string,
  ): Promise<{ user: UserWithAuthRelations; claims: SessionClaims } | null> {
    const user = (await this.prisma.user.findFirst({
      where: { id: userId, deletedAt: null, isActive: true },
      include: USER_WITH_AUTH_RELATIONS_INCLUDE,
    })) as UserWithAuthRelations | null;

    if (!user) return null;
    return {
      user,
      claims: this.buildFromUser(user),
    };
  }

  async loadUserWithClaimsByEmail(
    normalizedEmail: string,
  ): Promise<{ user: UserWithAuthRelations; claims: SessionClaims } | null> {
    const user = (await this.prisma.user.findUnique({
      where: { email: normalizedEmail },
      include: USER_WITH_AUTH_RELATIONS_INCLUDE,
    })) as UserWithAuthRelations | null;

    if (!user || !user.isActive || user.deletedAt) return null;
    return {
      user,
      claims: this.buildFromUser(user),
    };
  }

  async build(userId: string): Promise<SessionClaims> {
    const loaded = await this.loadUserWithClaims(userId);
    if (!loaded) {
      throw new UnauthorizedAppException('Sesi login tidak valid', ErrorCode.UNAUTHORIZED);
    }
    return loaded.claims;
  }

  buildFromUser(user: UserWithAuthRelations): SessionClaims {
    const globalPermissions = new Set<string>();
    const tenantPermissions: Record<string, Set<string>> = {};
    const globalRoles = new Set<string>();
    const tenantRoles = new Set<string>();

    for (const userRole of user.roles) {
      const roleName = normalizeRoleName(userRole.role.name);
      if (userRole.tenantId) {
        if (userRole.role.tenantId && userRole.role.tenantId !== userRole.tenantId) {
          continue;
        }
        tenantRoles.add(roleName);
      } else if (userRole.role.tenantId) {
        continue;
      } else {
        globalRoles.add(roleName);
      }

      for (const rolePerm of userRole.role.permissions) {
        const permName = rolePerm.permission.name;
        if (userRole.tenantId) {
          if (!tenantPermissions[userRole.tenantId]) {
            tenantPermissions[userRole.tenantId] = new Set();
          }
          tenantPermissions[userRole.tenantId].add(permName);
        } else {
          globalPermissions.add(permName);
        }
      }
    }

    const globalPermsList = Array.from(globalPermissions);
    const globalRoleList = Array.from(globalRoles);
    const tenantRoleList = Array.from(tenantRoles);
    const isPlatformStaff =
      globalRoleList.some((role) => isPlatformAdminOrStaff(role, [])) ||
      globalPermsList.length > 0;
    const hasTenantAccess =
      tenantRoleList.length > 0 || Object.keys(tenantPermissions).length > 0;

    let primaryRole = 'CUSTOMER';
    if (isPlatformStaff) {
      primaryRole =
        AuthClaimsService.ROLE_PRIORITY.find((role) => globalRoles.has(role)) ||
        globalRoleList.find((role) => role !== 'CUSTOMER') ||
        normalizeRoleName(user.role) ||
        'CUSTOMER';
    } else if (hasTenantAccess) {
      primaryRole = tenantRoles.has('VENDOR_OWNER') ? 'VENDOR_OWNER' : 'VENDOR_STAFF';
    } else if (user.role && normalizeRoleName(user.role) !== 'CUSTOMER') {
      const fallbackRole = normalizeRoleName(user.role);
      primaryRole = isVendorRoleName(fallbackRole)
        ? fallbackRole === 'VENDOR_OWNER'
          ? 'VENDOR_OWNER'
          : 'VENDOR_STAFF'
        : fallbackRole;
    }

    // Strict Portal Segregation: Platform Admin/Staff MUST NEVER carry tenant vendor permissions
    const formattedTenantPermissions: Record<string, string[]> = {};
    if (!isPlatformStaff) {
      for (const [tenantId, perms] of Object.entries(tenantPermissions)) {
        formattedTenantPermissions[tenantId] = Array.from(perms);
      }
    }

    return {
      sub: user.id,
      email: user.email,
      primaryRole,
      global_permissions: globalPermsList,
      tenant_permissions: formattedTenantPermissions,
    };
  }
}
