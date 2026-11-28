import { Body, Controller, Delete, Get, Param, ParseIntPipe, Patch, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import { BlogService } from '../service/blog.service.js';
import { CreateArticleDto } from '../dto/create-article.dto.js';
import { UpdateArticleDto } from '../dto/update-article.dto.js';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../../core/guards/permissions.guard.js';
import { RequirePermissions } from '../../../core/guards/require-permissions.decorator.js';

@Controller()
export class BlogController {
  constructor(private readonly blogService: BlogService) {}

  @Get('blog/articles') findAllPublic(@Query('page', new ParseIntPipe({ optional: true })) page?: number, @Query('limit', new ParseIntPipe({ optional: true })) limit?: number, @Query('category') category?: string, @Query('tag') tag?: string, @Query('search') search?: string, @Query('isFeatured') isFeatured?: string) { return this.blogService.findAllPublic({ page: page || 1, limit: limit || 10, category, tag, search, isFeatured: isFeatured ? isFeatured === 'true' : undefined }); }
  @Get('blog/articles/featured') findFeatured(@Query('limit', new ParseIntPipe({ optional: true })) limit?: number) { return this.blogService.findFeatured(limit || 3); }
  @Get('blog/articles/:slug') findOnePublic(@Param('slug') slug: string) { return this.blogService.findOnePublic(slug); }
  @Get('blog/articles/:slug/related') findRelated(@Param('slug') slug: string, @Query('limit', new ParseIntPipe({ optional: true })) limit?: number) { return this.blogService.findRelated(slug, limit || 3); }
  @Patch('blog/articles/:slug/views') incrementViews(@Param('slug') slug: string) { return this.blogService.incrementViews(slug); }

  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions({ action: 'blog:read_all' }, { action: 'blog:manage' })
  @Get('admin/blog/articles')
  findAllAdmin(
    @Query('page', new ParseIntPipe({ optional: true })) page?: number,
    @Query('limit', new ParseIntPipe({ optional: true })) limit?: number,
    @Query('search') search?: string,
    @Query('status') status?: any,
    @Query('category') category?: string,
  ) {
    return this.blogService.findAllAdmin(page || 1, limit || 10, {
      search,
      status,
      category,
    });
  }

  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions({ action: 'blog:read_all' }, { action: 'blog:manage' })
  @Get('admin/blog/articles/:id')
  findOneAdmin(@Param('id') id: string) {
    return this.blogService.findOneAdmin(id);
  }

  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions({ action: 'blog:create' }, { action: 'blog:manage' })
  @Post('admin/blog/articles')
  create(@Body() dto: CreateArticleDto, @Req() req: any) {
    const userId =
      req.user?.userId || req.user?.id || req.user?.sub || 'usr_admin_system';
    const authorName =
      req.user?.name ||
      req.user?.username ||
      req.user?.email ||
      'Admin Editorial';
    return this.blogService.create(dto, { userId, name: authorName });
  }
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions({ action: 'blog:update' }, { action: 'blog:manage' })
  @Put('admin/blog/articles/:id') update(@Param('id') id: string, @Body() dto: UpdateArticleDto) { return this.blogService.update(id, dto); }
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions({ action: 'blog:delete' }, { action: 'blog:manage' })
  @Delete('admin/blog/articles/:id') delete(@Param('id') id: string) { return this.blogService.delete(id); }
}
