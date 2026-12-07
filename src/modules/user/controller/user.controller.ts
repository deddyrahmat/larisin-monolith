import {
  Controller,
  Get,
  Post,
  Body,
  Patch,
  Param,
  Delete,
  Query,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../../core/guards/permissions.guard.js';
import { RequirePermissions } from '../../../core/guards/require-permissions.decorator.js';
import { UserService } from '../service/user.service.js';
import { CreateUserDto, UpdateUserDto } from '../dto/create-user.dto.js';
import { UserEntity } from '../entities/user.entity.js';

@Controller('users')
export class UserController {
  constructor(private readonly userService: UserService) {}

  @Post()
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions(
    { action: 'user:create', isGlobalOnly: true },
    { action: 'user:manage', isGlobalOnly: true },
  )
  async create(@Body() createUserDto: CreateUserDto): Promise<UserEntity> {
    return this.userService.create(createUserDto);
  }

  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions(
    { action: 'user:read', isGlobalOnly: true },
    { action: 'user:manage', isGlobalOnly: true },
  )
  @Get()
  async findAll(
    @Query('page') page = '1',
    @Query('limit') limit = '20',
  ): Promise<{ data: UserEntity[]; meta: any }> {
    return this.userService.findAll(+page, Math.min(+limit, 100));
  }

  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions(
    { action: 'user:read', isGlobalOnly: true },
    { action: 'user:manage', isGlobalOnly: true },
  )
  @Get(':id')
  async findOne(@Param('id') id: string): Promise<UserEntity> {
    return this.userService.findOne(id);
  }

  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions(
    { action: 'user:update', isGlobalOnly: true },
    { action: 'user:manage', isGlobalOnly: true },
  )
  @Patch(':id')
  async update(
    @Param('id') id: string,
    @Body() updateUserDto: UpdateUserDto,
  ): Promise<UserEntity> {
    return this.userService.update(id, updateUserDto);
  }

  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions(
    { action: 'user:delete', isGlobalOnly: true },
    { action: 'user:manage', isGlobalOnly: true },
  )
  @Delete(':id')
  async remove(@Param('id') id: string): Promise<{ message: string }> {
    return this.userService.remove(id);
  }
}
