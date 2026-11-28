import { UserEntity } from '../entities/user.entity.js';

export const USER_CONTRACT = 'USER_CONTRACT';

export interface ValidateUserResult {
  exists: boolean;
  user_id: string;
  email: string;
  name: string;
  role: string;
  is_active: boolean;
}

export interface GetUserResult {
  user_id: string;
  email: string;
  name: string;
  role: string;
  avatar: string;
  phone: string;
  created_at: number;
  updated_at: number;
}

export interface CheckEmailResult {
  exists: boolean;
  user_id: string;
  name: string;
}

export interface UserRoleResult {
  user_id: string;
  role: string;
  permissions: string[];
}

export interface TenantCustomRoleResult {
  id: string;
  name: string;
  previousName?: string;
  description?: string;
  type: string;
  tenantId: string;
  isSystem: boolean;
  permissions: string[];
}

export interface IUserContract {
  getUserById(id: string): Promise<UserEntity | null>;
  getUserByEmail(email: string): Promise<UserEntity | null>;
  getUserDefaultAddress(userId: string): Promise<any | null>;
  validateUser(userId: string): Promise<ValidateUserResult>;
  getUser(userId: string): Promise<GetUserResult>;
  checkEmailExists(email: string): Promise<CheckEmailResult>;
  getUserRole(userId: string): Promise<UserRoleResult>;
  validateUserPermissions(
    userId: string,
    requiredPermissions: string[],
    tenantId?: string,
  ): Promise<{ is_authorized: boolean }>;
  assignUserRoleToTenant(
    email: string,
    roleName: string,
    tenantId: string,
  ): Promise<{ success: boolean; message: string }>;
  assignTenantRole(data: { userId: string; roleName: string; tenantId: string }): Promise<{ success: boolean; reason?: string }>;
  hasTenantRole(userId: string, roleName: string, tenantId: string): Promise<boolean>;
  revokeTenantRole(userId: string, roleName: string, tenantId: string): Promise<{ success: boolean; reason?: string }>;
  getTenantCustomRoles(tenantId: string): Promise<TenantCustomRoleResult[]>;
  createTenantCustomRole(data: {
    tenantId: string;
    name: string;
    description?: string;
    permissions: string[];
  }): Promise<TenantCustomRoleResult>;
  updateTenantCustomRole(
    tenantId: string,
    roleIdOrName: string,
    data: {
      name?: string;
      description?: string;
      permissions?: string[];
    },
  ): Promise<TenantCustomRoleResult>;
  deleteTenantCustomRole(tenantId: string, roleIdOrName: string): Promise<{ success: boolean; reason?: string }>;
  validateTenantRole(
    tenantId: string,
    roleName: string,
  ): Promise<{ valid: boolean; permissions: string[]; isCustom: boolean }>;
  createStaffUser(data: {
    email: string;
    name: string;
    passwordHash: string;
    phoneNumber?: string;
  }): Promise<UserEntity>;
  isPlatformAdminOrStaff(userId: string): Promise<boolean>;
  countUsers(): Promise<number>;
}
