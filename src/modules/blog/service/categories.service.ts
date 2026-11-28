import { Injectable } from '@nestjs/common';
import { BlogPrismaService } from '../repository/blog-prisma.service.js';
import { CreateCategoryDto } from '../dto/create-category.dto.js';
import { UpdateCategoryDto } from '../dto/update-category.dto.js';
import {
  ConflictAppException,
  NotFoundAppException,
} from '../../../core/exceptions/app.exception.js';
import { ErrorCode } from '../../../core/exceptions/error-codes.js';

@Injectable()
export class CategoriesService {
  constructor(private readonly prisma: BlogPrismaService) {}

  findAll() { return this.prisma.blogCategory.findMany({ orderBy: { name: 'asc' } }); }

  async findOne(id: string) {
    const category = await this.prisma.blogCategory.findUnique({ where: { id } });
    if (!category) throw new NotFoundAppException('Kategori tidak ditemukan', ErrorCode.NOT_FOUND, { categoryId: id });
    return category;
  }

  async create(dto: CreateCategoryDto) {
    const existing = await this.prisma.blogCategory.findFirst({ where: { OR: [{ name: dto.name }, { slug: dto.slug }] } });
    if (existing) throw new ConflictAppException('Nama atau Slug kategori sudah digunakan', ErrorCode.CONFLICT, { name: dto.name, slug: dto.slug });
    return this.prisma.blogCategory.create({ data: dto });
  }

  async update(id: string, dto: UpdateCategoryDto) {
    await this.findOne(id);
    if (dto.name || dto.slug) {
      const existing = await this.prisma.blogCategory.findFirst({ where: { NOT: { id }, OR: [dto.name ? { name: dto.name } : {}, dto.slug ? { slug: dto.slug } : {}].filter(item => Object.keys(item).length > 0) as any } });
      if (existing) throw new ConflictAppException('Nama atau Slug kategori sudah digunakan oleh kategori lain', ErrorCode.CONFLICT, { name: dto.name, slug: dto.slug, categoryId: id });
    }
    return this.prisma.blogCategory.update({ where: { id }, data: dto });
  }
}