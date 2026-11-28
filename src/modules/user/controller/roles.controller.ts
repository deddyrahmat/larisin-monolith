import { Body, Controller, Get, Param, Post, Put, Query, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../../core/guards/permissions.guard.js';
import { RequirePermissions } from '../../../core/guards/require-permissions.decorator.js';
import { AssignRoleDto, CreateRoleDto, PermissionQueryDto, UpdateRoleDto } from '../dto/roles.dto.js';
import { RolesService } from '../service/roles.service.js';

@Controller()
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class RolesController {
  constructor(private readonly rolesService: RolesService) {}

  @Get(['permissions', 'api/permissions'])
  @RequirePermissions({ action: 'role:read' }, { action: 'role:manage' })
  async getPermissions(@Query() query: PermissionQueryDto) {
    return this.rolesService.findAllPermissions(query);
  }

  @Post(['roles', 'api/roles'])
  @RequirePermissions({ action: 'role:create' }, { action: 'role:manage' })
  createRole(@Body() dto: CreateRoleDto) {
    return this.rolesService.createRole(dto.name, dto.type, dto.permissions, dto.tenantId || null);
  }

  @Get(['roles', 'api/roles'])
  @RequirePermissions({ action: 'role:read' }, { action: 'role:manage' })
  async getRoles(@Query('tenantId') tenantId?: string) {
    return { success: true, data: await this.rolesService.findTenantRoles(tenantId || '') };
  }

  @Put(['roles/:id', 'api/roles/:id'])
  @RequirePermissions({ action: 'role:update' }, { action: 'role:manage' })
  updateRole(@Param('id') id: string, @Body() dto: UpdateRoleDto) {
    return this.rolesService.updateRolePermissions(id, dto.name, dto.permissions);
  }

  @Post(['users/assign-role', 'api/users/assign-role'])
  @RequirePermissions({ action: 'role:manage' }, { action: 'user:manage' }, { action: 'user:update' })
  assignRole(@Body() dto: AssignRoleDto) {
    return this.rolesService.assignRoleToUser(dto.userId, dto.roleId, dto.tenantId || null);
  }
}
