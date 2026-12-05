import { Injectable } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ProductPrismaService } from '../repository/product-prisma.service.js';
import { CreateCategoryDto, UpdateCategoryDto } from '../dto/category.dto.js';
import {
  BadRequestAppException,
  ConflictAppException,
  NotFoundAppException,
} from '../../../core/exceptions/app.exception.js';
import { ErrorCode } from '../../../core/exceptions/error-codes.js';
import { MAX_CATEGORY_TREE_DEPTH } from '../domain/catalog-query.policy.js';

@Injectable()
export class CategoriesService {
  constructor(
    private prisma: ProductPrismaService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  /**
   * Computes depth of a category subtree below `categoryId` (0 for leaf, 1 for 1 child level, etc.)
   */
  private async getSubtreeHeight(categoryId: string): Promise<number> {
    const level1 = await this.prisma.category.findMany({
      where: { parentId: categoryId },
      select: { id: true },
    });
    if (level1.length === 0) return 0;

    const level2 = await this.prisma.category.findMany({
      where: { parentId: { in: level1.map((c) => c.id) } },
      select: { id: true },
    });
    if (level2.length === 0) return 1;

    return 2;
  }

  /**
   * P1-4: Validates `parentId` existence, prevents self-parent/cycles, and enforces
   * the 3-level hierarchy cap (`MAX_CATEGORY_TREE_DEPTH = 3`).
   */
  private async validateParentAndDepth(
    parentId: string,
    currentCategoryId?: string,
  ): Promise<void> {
    if (currentCategoryId && parentId === currentCategoryId) {
      throw new BadRequestAppException(
        'Kategori tidak dapat menjadi induk bagi dirinya sendiri.',
        ErrorCode.BAD_REQUEST,
        { categoryId: currentCategoryId, parentId },
      );
    }

    const visited = new Set<string>(currentCategoryId ? [currentCategoryId] : []);
    let cursorId: string | null = parentId;
    let parentDepth = 0;

    while (cursorId) {
      if (visited.has(cursorId)) {
        throw new BadRequestAppException(
          'Hierarki kategori tidak boleh membentuk siklus melingkar.',
          ErrorCode.BAD_REQUEST,
          { categoryId: currentCategoryId, parentId },
        );
      }
      visited.add(cursorId);

      const node: { id: string; parentId: string | null } | null =
        await this.prisma.category.findUnique({
          where: { id: cursorId },
          select: { id: true, parentId: true },
        });

      if (!node) {
        if (parentDepth === 0) {
          throw new NotFoundAppException(
            'Kategori induk tidak ditemukan.',
            ErrorCode.CATEGORY_NOT_FOUND,
            { parentId },
          );
        }
        break;
      }

      parentDepth += 1;
      cursorId = node.parentId;

      if (parentDepth > MAX_CATEGORY_TREE_DEPTH + 2) {
        break;
      }
    }

    const subtreeHeight = currentCategoryId
      ? await this.getSubtreeHeight(currentCategoryId)
      : 0;
    const resultingMaxDepth = parentDepth + 1 + subtreeHeight;

    if (resultingMaxDepth > MAX_CATEGORY_TREE_DEPTH) {
      throw new BadRequestAppException(
        `Hierarki kategori maksimal ${MAX_CATEGORY_TREE_DEPTH} tingkat (Root › Sub › Leaf).`,
        ErrorCode.BAD_REQUEST,
        { parentId, resultingMaxDepth, maxDepth: MAX_CATEGORY_TREE_DEPTH },
      );
    }
  }

  async create(createCategoryDto: CreateCategoryDto) {
    const normalizedName = createCategoryDto.name.trim();
    const normalizedSlug = createCategoryDto.slug.trim().toLowerCase();

    const [existingByName, existingBySlug] = await Promise.all([
      this.prisma.category.findUnique({ where: { name: normalizedName } }),
      this.prisma.category.findUnique({ where: { slug: normalizedSlug } }),
    ]);

    if (existingByName) {
      throw new ConflictAppException(
        'Kategori dengan nama ini sudah ada.',
        ErrorCode.CONFLICT,
        { name: normalizedName },
      );
    }

    if (existingBySlug) {
      throw new ConflictAppException(
        'Slug kategori sudah digunakan. Silakan gunakan slug lain.',
        ErrorCode.CONFLICT,
        { slug: normalizedSlug },
      );
    }

    if (createCategoryDto.parentId) {
      await this.validateParentAndDepth(createCategoryDto.parentId);
    }

    const category = await this.prisma.category.create({
      data: {
        name: normalizedName,
        slug: normalizedSlug,
        description: createCategoryDto.description?.trim(),
        parentId: createCategoryDto.parentId || null,
      },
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

    const normalizedName = updateCategoryDto.name?.trim();
    const normalizedSlug = updateCategoryDto.slug?.trim().toLowerCase();

    if (normalizedName && normalizedName !== category.name) {
      const existingCategory = await this.prisma.category.findUnique({
        where: { name: normalizedName },
      });

      if (existingCategory) {
        throw new ConflictAppException(
          'Nama kategori sudah digunakan.',
          ErrorCode.CONFLICT,
          { name: normalizedName },
        );
      }
    }

    if (normalizedSlug && normalizedSlug !== category.slug) {
      const existingSlug = await this.prisma.category.findUnique({
        where: { slug: normalizedSlug },
      });

      if (existingSlug) {
        throw new ConflictAppException(
          'Slug kategori sudah digunakan.',
          ErrorCode.CONFLICT,
          { slug: normalizedSlug },
        );
      }
    }

    if (
      updateCategoryDto.parentId !== undefined &&
      updateCategoryDto.parentId !== null &&
      updateCategoryDto.parentId !== category.parentId
    ) {
      await this.validateParentAndDepth(updateCategoryDto.parentId, id);
    }

    const updatedCategory = await this.prisma.category.update({
      where: { id },
      data: {
        ...(normalizedName !== undefined && { name: normalizedName }),
        ...(normalizedSlug !== undefined && { slug: normalizedSlug }),
        ...(updateCategoryDto.description !== undefined && {
          description: updateCategoryDto.description?.trim(),
        }),
        ...(updateCategoryDto.parentId !== undefined && {
          parentId: updateCategoryDto.parentId,
        }),
      },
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

    // P1-4: Prevent catastrophic cascade deletion when sub-categories or products exist
    const [childrenCount, productCount] = await Promise.all([
      this.prisma.category.count({ where: { parentId: id } }),
      this.prisma.product.count({ where: { categoryId: id } }),
    ]);

    if (childrenCount > 0) {
      throw new BadRequestAppException(
        `Kategori "${category.name}" tidak dapat dihapus karena masih memiliki ${childrenCount} sub-kategori. Hapus atau pindahkan sub-kategori terlebih dahulu.`,
        ErrorCode.BAD_REQUEST,
        { categoryId: id, childrenCount },
      );
    }

    if (productCount > 0) {
      throw new BadRequestAppException(
        `Kategori "${category.name}" tidak dapat dihapus karena masih terhubung dengan ${productCount} produk. Pindahkan produk ke kategori lain terlebih dahulu.`,
        ErrorCode.BAD_REQUEST,
        { categoryId: id, productCount },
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
