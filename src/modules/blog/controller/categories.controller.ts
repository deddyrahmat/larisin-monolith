import { Body, Controller, Get, Param, Post, Put, UseGuards } from '@nestjs/common';
import { CategoriesService } from '../service/categories.service.js';
import { CreateCategoryDto } from '../dto/create-category.dto.js';
import { UpdateCategoryDto } from '../dto/update-category.dto.js';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../../core/guards/permissions.guard.js';
import { RequirePermissions } from '../../../core/guards/require-permissions.decorator.js';

@Controller()
export class CategoriesController {
  constructor(private readonly categoriesService: CategoriesService) {}
  @Get('blog/categories') findAll() { return this.categoriesService.findAll(); }
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions({ action: 'blog:create' }, { action: 'blog:manage' })
  @Post('admin/blog/categories') create(@Body() dto: CreateCategoryDto) { return this.categoriesService.create(dto); }
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions({ action: 'blog:update' }, { action: 'blog:manage' })
  @Put('admin/blog/categories/:id') update(@Param('id') id: string, @Body() dto: UpdateCategoryDto) { return this.categoriesService.update(id, dto); }
}