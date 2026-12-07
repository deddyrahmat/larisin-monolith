import { Body, Controller, Get, Param, Post, Put, Query, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../../core/guards/permissions.guard.js';
import { RequirePermissions } from '../../../core/guards/require-permissions.decorator.js';
import { UserService } from '../service/user.service.js';

@Controller('admin/users')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class AdminUsersController {
  constructor(private readonly userService: UserService) {}

  @Get()
  @RequirePermissions(
    { action: 'user:read', isGlobalOnly: true },
    { action: 'user:manage', isGlobalOnly: true },
  )
  findAll(
    @Query('page') page = '1',
    @Query('limit') limit = '20',
    @Query('search') search?: string,
    @Query('role') role?: string,
    @Query('excludeRole') excludeRole?: string,
    @Query('isStaff') isStaff?: string,
    @Query('status') status?: string,
    @Query('isActive') isActive?: string,
    @Query('sortBy') sortBy?: string,
    @Query('sortOrder') sortOrder?: string,
  ) {
    const parsedIsStaff =
      isStaff !== undefined
        ? isStaff === 'true' || isStaff === '1'
        : undefined;

    let parsedIsActive: boolean | undefined = undefined;
    if (isActive !== undefined) {
      parsedIsActive = isActive === 'true' || isActive === '1';
    } else if (status) {
      const s = status.toUpperCase();
      if (s === 'ACTIVE') parsedIsActive = true;
      else if (s === 'INACTIVE' || s === 'SUSPENDED') parsedIsActive = false;
    }

    return this.userService.findAll(
      +page || 1,
      Math.min(+limit || 20, 100),
      search,
      role,
      {
        excludeRole,
        isStaff: parsedIsStaff,
        status,
        isActive: parsedIsActive,
        sortBy,
        sortOrder,
      },
    );
  }

  @Put(':id/status')
  @RequirePermissions(
    { action: 'user:update', isGlobalOnly: true },
    { action: 'user:manage', isGlobalOnly: true },
  )
  updateStatus(@Param('id') id: string, @Body('isActive') isActive: boolean) {
    return this.userService.updateStatus(id, isActive);
  }

  @Post('staff')
  @RequirePermissions(
    { action: 'user:create', isGlobalOnly: true },
    { action: 'user:manage', isGlobalOnly: true },
  )
  createStaff(@Body() data: { name: string; email: string; password?: string; roleId: string }) {
    return this.userService.createStaff({ ...data, password: data.password || 'Larisin@2026' });
  }
}
