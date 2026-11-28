import { Injectable } from '@nestjs/common';
import { UserPrismaService } from '../../user/repository/user-prisma.service.js';
import { UnauthorizedAppException } from '../../../core/exceptions/app.exception.js';
import { ErrorCode } from '../../../core/exceptions/error-codes.js';
import { isPlatformAdminOrStaff } from '../../../core/auth/portal-policy.js';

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
    const roles: string[] = [];

    for (const userRole of user.roles) {
      const roleNameUpper = userRole.role.name.toUpperCase().replace(/\s+/g, '_');
      roles.push(roleNameUpper);

      for (const rolePerm of userRole.role.permissions) {
        const permName = rolePerm.permission.name;
        if (userRole.tenantId) {
          // Multi-tenant security isolation: verify role.tenantId matches userRole.tenantId if role is tenant-specific
          if (userRole.role.tenantId && userRole.role.tenantId !== userRole.tenantId) {
            continue; // Mismatched tenant role, do not leak permissions across tenants
          }
          if (!tenantPermissions[userRole.tenantId]) {
            tenantPermissions[userRole.tenantId] = new Set();
          }
          tenantPermissions[userRole.tenantId].add(permName);
        } else {
          // If userRole.tenantId is null but role itself has a tenantId, do NOT grant global permission!
          if (userRole.role.tenantId) {
            continue;
          }
          globalPermissions.add(permName);
        }
      }
    }

    // Determine primary role based on priority
    let primaryRole = 'CUSTOMER';
    for (const priorityRole of AuthClaimsService.ROLE_PRIORITY) {
      if (roles.includes(priorityRole)) {
        primaryRole = priorityRole;
        break;
      }
    }

    // If not matching predefined priority but user has roles, pick first non-customer role
    if (primaryRole === 'CUSTOMER' && roles.length > 0) {
      const nonCustomerRole = roles.find((r) => r !== 'CUSTOMER');
      if (nonCustomerRole) {
        primaryRole = nonCustomerRole;
      }
    }

    // Fallback to user.role in database if defined and not customer
    if (primaryRole === 'CUSTOMER' && user.role && user.role.toUpperCase() !== 'CUSTOMER') {
      primaryRole = user.role.toUpperCase().replace(/\s+/g, '_');
    }

    const globalPermsList = Array.from(globalPermissions);
    const isPlatformStaff = isPlatformAdminOrStaff(primaryRole, globalPermsList);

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
