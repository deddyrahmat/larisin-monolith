import { Injectable } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ProductPrismaService } from '../repository/product-prisma.service.js';
import { CreateCategoryDto, UpdateCategoryDto } from '../dto/category.dto.js';
import {
  BadRequestAppException,
  NotFoundAppException,
} from '../../../core/exceptions/app.exception.js';
import { ErrorCode } from '../../../core/exceptions/error-codes.js';

@Injectable()
export class CategoriesService {
  constructor(
    private prisma: ProductPrismaService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  async create(createCategoryDto: CreateCategoryDto) {
    const existingCategory = await this.prisma.category.findUnique({
      where: { name: createCategoryDto.name },
    });

    if (existingCategory) {
      throw new BadRequestAppException(
        'Kategori dengan nama ini sudah ada',
        ErrorCode.BAD_REQUEST,
        { name: createCategoryDto.name },
      );
    }

    const category = await this.prisma.category.create({
      data: createCategoryDto,
    });

    this.eventEmitter.emit('category.created', {
      categoryId: category.id,
      name: category.name,
      slug: category.slug,
      description: category.description,
      parentId: category.parentId,
      timestamp: new Date().toISOString(),
    });

    return category;
  }

  async findAll(asTree = false) {
    if (asTree) {
      return this.getTree();
    }
    return this.prisma.category.findMany({
      orderBy: { name: 'asc' },
      include: {
        children: {
          orderBy: { name: 'asc' },
        },
      },
    });
  }

  async getTree() {
    return this.prisma.category.findMany({
      where: { parentId: null },
      orderBy: { name: 'asc' },
      include: {
        children: {
          orderBy: { name: 'asc' },
          include: {
            children: {
              orderBy: { name: 'asc' },
            },
          },
        },
      },
    });
  }

  async findOne(id: string) {
    const category = await this.prisma.category.findUnique({
      where: { id },
      include: { children: true },
    });

    if (!category) {
      throw new NotFoundAppException(
        `Kategori dengan ID ${id} tidak ditemukan`,
        ErrorCode.CATEGORY_NOT_FOUND,
        { categoryId: id },
      );
    }

    return category;
  }

  async update(id: string, updateCategoryDto: UpdateCategoryDto) {
    const category = await this.prisma.category.findUnique({
      where: { id },
    });

    if (!category) {
      throw new NotFoundAppException(
        `Kategori dengan ID ${id} tidak ditemukan`,
        ErrorCode.CATEGORY_NOT_FOUND,
        { categoryId: id },
      );
    }

    if (updateCategoryDto.name && updateCategoryDto.name !== category.name) {
      const existingCategory = await this.prisma.category.findUnique({
        where: { name: updateCategoryDto.name },
      });

      if (existingCategory) {
        throw new BadRequestAppException(
          'Nama kategori sudah digunakan',
          ErrorCode.BAD_REQUEST,
          { name: updateCategoryDto.name },
        );
      }
    }

    const updatedCategory = await this.prisma.category.update({
      where: { id },
      data: updateCategoryDto,
    });

    this.eventEmitter.emit('category.updated', {
      categoryId: updatedCategory.id,
      name: updatedCategory.name,
      slug: updatedCategory.slug,
      description: updatedCategory.description,
      parentId: updatedCategory.parentId,
      timestamp: new Date().toISOString(),
    });

    return updatedCategory;
  }

  async remove(id: string) {
    const category = await this.prisma.category.findUnique({
      where: { id },
    });

    if (!category) {
      throw new NotFoundAppException(
        `Kategori dengan ID ${id} tidak ditemukan`,
        ErrorCode.CATEGORY_NOT_FOUND,
        { categoryId: id },
      );
    }

    await this.prisma.category.delete({
      where: { id },
    });

    this.eventEmitter.emit('category.deleted', {
      categoryId: id,
      timestamp: new Date().toISOString(),
    });

    return { message: `Kategori ${id} berhasil dihapus` };
  }
}
