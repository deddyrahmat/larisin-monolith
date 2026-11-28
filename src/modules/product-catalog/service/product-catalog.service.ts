import {
  Injectable,
  Inject,
  Logger,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Prisma } from '@prisma/client-product-catalog';
import { ProductPrismaService } from '../repository/product-prisma.service.js';
import {
  CreateProductDto,
  UpdateProductDto,
  FindProductsDto,
  SortOption,
} from '../dto/product.dto.js';
import { VENDOR_CONTRACT } from '../../vendor/contract/vendor.contract.js';
import type { IVendorContract } from '../../vendor/contract/vendor.contract.js';
import {
  BadRequestAppException,
  ForbiddenAppException,
  NotFoundAppException,
} from '../../../core/exceptions/app.exception.js';
import { ErrorCode } from '../../../core/exceptions/error-codes.js';
import { toPublicProduct } from '../presenter/product.presenter.js';
import type { ActorContext } from '../../../core/decorators/current-actor.decorator.js';
import { ShopAuditPublisher } from '../../../core/audit/shop-audit.publisher.js';

@Injectable()
export class ProductCatalogService {
  private readonly logger = new Logger(ProductCatalogService.name);

  // In-Memory Catalog Cache (30s TTL, max 200 keys) for high-frequency public reads
  private readonly catalogCache = new Map<string, { data: any; expiresAt: number }>();

  private getCache(key: string): any | null {
    const entry = this.catalogCache.get(key);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
      this.catalogCache.delete(key);
      return null;
    }
    return entry.data;
  }

  private setCache(key: string, data: any, ttlSeconds = 30): void {
    if (this.catalogCache.size > 200) {
      this.catalogCache.clear();
    }
    this.catalogCache.set(key, {
      data,
      expiresAt: Date.now() + ttlSeconds * 1000,
    });
  }

  public invalidateCatalogCache(): void {
    this.catalogCache.clear();
  }

  constructor(
    private readonly prisma: ProductPrismaService,
    private readonly eventEmitter: EventEmitter2,
    @Inject(VENDOR_CONTRACT) private readonly vendorContract: IVendorContract,
    private readonly shopAuditPublisher: ShopAuditPublisher,
  ) {}

  async countProductsByVendor(vendorId: string): Promise<number> {
    return this.prisma.product.count({
      where: { shopId: vendorId },
    });
  }

  async create(vendorId: string, createProductDto: CreateProductDto, actor?: ActorContext) {
    if (createProductDto.shopId !== vendorId) {
      throw new ForbiddenAppException(
        'Shop ID does not match vendor ID',
        ErrorCode.FORBIDDEN,
        { vendorId, shopId: createProductDto.shopId },
      );
    }

    const shop = await this.vendorContract.getShopById(vendorId);
    if (!shop) {
      throw new NotFoundAppException(
        'Shop not found',
        ErrorCode.SHOP_NOT_FOUND,
        { vendorId },
      );
    }

    if (shop.status !== 'ACTIVE_VERIFIED' && shop.status !== 'ACTIVE_BASIC') {
      throw new BadRequestAppException(
        'Shop is not active',
        ErrorCode.BAD_REQUEST,
        { shopId: vendorId, status: shop.status },
      );
    }

    const category = await this.prisma.category.findUnique({
      where: { id: createProductDto.categoryId },
    });
    if (!category) {
      throw new NotFoundAppException(
        'Category not found',
        ErrorCode.CATEGORY_NOT_FOUND,
        { categoryId: createProductDto.categoryId },
      );
    }

    let finalPrice = createProductDto.price;
    let finalStock = createProductDto.stock;

    if (createProductDto.variants && createProductDto.variants.length > 0) {
      if (finalStock === undefined || finalStock === null) {
        finalStock = createProductDto.variants.reduce(
          (sum, v) => sum + (Number(v.stock) || 0),
          0,
        );
      }
      if (finalPrice === undefined || finalPrice === null || finalPrice === 0) {
        const offsets = createProductDto.variants.map((v) => Number(v.priceOffset) || 0);
        const minOffset = Math.min(...offsets);
        finalPrice = minOffset > 0 ? minOffset : 1000;
      }
    }

    if (finalPrice === undefined || finalPrice < 1000) {
      throw new BadRequestAppException(
        'Harga produk wajib diisi dan minimal Rp 1.000',
        ErrorCode.BAD_REQUEST,
        { price: finalPrice },
      );
    }

    if (finalStock === undefined || finalStock < 0) {
      throw new BadRequestAppException(
        'Stok produk wajib diisi dan minimal 0',
        ErrorCode.BAD_REQUEST,
        { stock: finalStock },
      );
    }

    const hasDiscount = (createProductDto.discountPercent || 0) > 0;

    const product = await this.prisma.product.create({
      data: {
        name: createProductDto.name,
        slug: createProductDto.slug,
        description: createProductDto.description,
        price: finalPrice,
        stock: finalStock,
        discountPercent: createProductDto.discountPercent || 0,
        categoryId: createProductDto.categoryId,
        shopId: createProductDto.shopId,
        shopName: shop.name,
        weight: createProductDto.weight || 300,
        length: createProductDto.length,
        width: createProductDto.width,
        height: createProductDto.height,
        variantTypes: createProductDto.variantTypes as any,
        isActive:
          createProductDto.isActive !== undefined
            ? createProductDto.isActive
            : createProductDto.status !== undefined
              ? createProductDto.status.toUpperCase() === 'ACTIVE'
              : true,
        createdByUserId: actor?.userId,
        createdByName: actor?.name || actor?.email,
        updatedByUserId: actor?.userId,
        updatedByName: actor?.name || actor?.email,
        ...(hasDiscount
          ? {
              promoUpdatedByUserId: actor?.userId,
              promoUpdatedByName: actor?.name || actor?.email,
              promoUpdatedAt: new Date(),
            }
          : {}),
        images: {
          create: (createProductDto.images || []).map((url) => ({
            url,
            publicId: url,
          })),
        },
        variants: {
          create: (createProductDto.variants || []).map((v) => ({
            name: v.name,
            color: v.color,
            size: v.size,
            attributes: v.attributes,
            priceOffset: v.priceOffset || 0,
            stock: v.stock || 0,
            sku: v.sku,
          })),
        },
      },
      include: {
        images: true,
        variants: true,
        category: true,
      },
    });

    this.eventEmitter.emit('product.created', { productId: product.id });
    this.invalidateCatalogCache();

    if (actor) {
      this.shopAuditPublisher.emit({
        shopId: vendorId,
        actor,
        category: 'PRODUCT',
        action: 'PRODUCT_CREATED',
        targetId: product.id,
        targetName: product.name,
        summary: `Menambahkan produk baru "${product.name}"`,
        diff: {
          name: { before: null, after: product.name },
          price: { before: null, after: product.price },
          stock: { before: null, after: product.stock },
          discountPercent: { before: null, after: product.discountPercent },
        },
      });

      if (product.discountPercent > 0) {
        this.shopAuditPublisher.emit({
          shopId: vendorId,
          actor,
          category: 'PROMOTION',
          action: 'PROMO_DISCOUNT_SET',
          targetId: product.id,
          targetName: product.name,
          summary: `Mengatur diskon awal ${product.discountPercent}% untuk produk "${product.name}"`,
          diff: {
            discountPercent: { before: 0, after: product.discountPercent },
          },
        });
      }
    }

    return this.formatProductResponse(product);
  }

  private async resolveCategoryIds(identifier: string): Promise<string[]> {
    if (!identifier) return [];
    try {
      const cat = await this.prisma.category.findFirst({
        where: {
          OR: [
            { id: identifier },
            { slug: identifier },
          ],
        },
        include: {
          children: { select: { id: true } },
        },
      });

      if (cat) {
        if (cat.children && cat.children.length > 0) {
          return [cat.id, ...cat.children.map((c) => c.id)];
        }
        return [cat.id];
      }
    } catch (err: any) {
      this.logger.warn('Error resolving category IDs:', err?.message || err);
    }
    return [identifier];
  }

  async findAll(filters: FindProductsDto, userContext?: any) {
    const page = filters.page || 1;
    const limit = filters.limit || 20;
    const skip = (page - 1) * limit;
    const where: any = { deletedAt: null };

    // Vendor Sovereignty & Separation of Concerns (Dokumentasi Larisin Standar 2026):
    // 1. Hak Eksklusif Vendor: Hanya vendor pemilik toko yang mengelola tokonya sendiri (userShopId === filters.shopId)
    //    yang dapat mengakses produk non-aktif (draft/unlisted/arsip) pada Seller Centre toko mereka.
    // 2. Platform Admin & Katalog Publik: Admin marketplace dan katalog publik HANYA melihat produk yang berstatus AKTIF.
    //    Admin bertugas mengawasi & men-takedown produk aktif; admin tidak ikut campur dalam draft/katalog nonaktif vendor.
    const userShopId = userContext?.shopId;
    const hasShopPermission = Boolean(
      userContext?.tenant_permissions &&
        filters.shopId &&
        filters.shopId in userContext.tenant_permissions,
    );
    const isOwnerVendor = Boolean(
      (userShopId && filters.shopId && userShopId === filters.shopId) ||
        hasShopPermission,
    );

    const effectiveSortKey = filters.sort || (filters.sortBy ? `${filters.sortBy}_${filters.sortOrder || 'asc'}` : '');
    const cacheKey = !isOwnerVendor
      ? `cat:${page}:${limit}:${effectiveSortKey}:${filters.productType || ''}:${filters.category || filters.categoryId || filters.categorySlug || ''}:${filters.search || ''}:${filters.shopId || ''}:${filters.inStock || ''}:${filters.minPrice || ''}:${filters.maxPrice || ''}:${filters.hasDiscount ?? ''}`
      : `vendor:${filters.shopId || userShopId}:${page}:${limit}:${effectiveSortKey}:${filters.status || ''}:${filters.isActive ?? ''}:${filters.category || filters.categoryId || filters.categorySlug || ''}:${filters.search || ''}`;

    if (cacheKey) {
      const cached = this.getCache(cacheKey);
      if (cached) {
        return cached;
      }
    }

    if (isOwnerVendor) {
      // Vendor Seller Centre: hormati filter tab aktif/nonaktif
      if (filters.isActive !== undefined) {
        where.isActive = filters.isActive;
      } else if (filters.status) {
        const upper = filters.status.toUpperCase();
        if (upper === 'ACTIVE') {
          where.isActive = true;
        } else if (upper === 'INACTIVE') {
          where.isActive = false;
        }
        // Jika filters.status === 'ALL', tampilkan semua (aktif + nonaktif)
      }
      // Jika vendor tidak memfilter status/isActive, tampilkan semua produk toko (aktif + nonaktif)
    } else {
      // Platform Admin, Katalog Publik (B2C), dan pemilih promo:
      // SELALU wajib hanya menyaring produk yang berstatus AKTIF!
      where.isActive = true;
    }

    const rawCategory = filters.categoryId || filters.category || filters.categorySlug;
    if (rawCategory) {
      const resolvedCategoryIds = await this.resolveCategoryIds(rawCategory);
      if (resolvedCategoryIds.length === 1) {
        where.categoryId = resolvedCategoryIds[0];
      } else if (resolvedCategoryIds.length > 1) {
        where.categoryId = { in: resolvedCategoryIds };
      }
    }

    if (filters.shopId) where.shopId = filters.shopId;
    if (filters.slug) where.slug = filters.slug;
    if (filters.minPrice !== undefined)
      where.price = { ...where.price, gte: filters.minPrice };
    if (filters.maxPrice !== undefined)
      where.price = { ...where.price, lte: filters.maxPrice };
    if (filters.minRating !== undefined)
      where.rating = { gte: filters.minRating };
    if (filters.inStock) where.stock = { gt: 0 };
    if (filters.hasDiscount !== undefined) {
      if (filters.hasDiscount) {
        where.discountPercent = { gt: 0 };
      } else {
        where.discountPercent = { lte: 0 };
      }
    } else if (filters.productType === '_deals') {
      where.discountPercent = { gt: 0 };
    }
    if (filters.search) {
      where.OR = [
        { name: { contains: filters.search, mode: 'insensitive' } },
        { description: { contains: filters.search, mode: 'insensitive' } },
      ];
    }

    let orderBy: any = { createdAt: 'desc' };
    if (filters.sortBy) {
      const isDesc =
        filters.sortOrder?.toLowerCase().startsWith('desc') ||
        filters.sortOrder === 'descend';
      switch (filters.sortBy) {
        case 'price':
          orderBy = { price: isDesc ? 'desc' : 'asc' };
          break;
        case 'stock':
          orderBy = { stock: isDesc ? 'desc' : 'asc' };
          break;
        case 'name':
          orderBy = { name: isDesc ? 'desc' : 'asc' };
          break;
        case 'createdAt':
        case 'created':
          orderBy = { createdAt: isDesc ? 'desc' : 'asc' };
          break;
        case 'sold':
        case 'totalSold':
          orderBy = { totalSold: isDesc ? 'desc' : 'asc' };
          break;
        case 'rating':
        case 'ratingScore':
          orderBy = { ratingScore: isDesc ? 'desc' : 'asc' };
          break;
        default:
          orderBy = { createdAt: 'desc' };
          break;
      }
    } else if (filters.sort) {
      switch (filters.sort) {
        case SortOption.PRICE_ASC:
          orderBy = { price: 'asc' };
          break;
        case SortOption.PRICE_DESC:
          orderBy = { price: 'desc' };
          break;
        case SortOption.NAME_ASC:
          orderBy = { name: 'asc' };
          break;
        case SortOption.NAME_DESC:
          orderBy = { name: 'desc' };
          break;
        case SortOption.STOCK_ASC:
          orderBy = { stock: 'asc' };
          break;
        case SortOption.STOCK_DESC:
          orderBy = { stock: 'desc' };
          break;
        case SortOption.OLDEST:
          orderBy = { createdAt: 'asc' };
          break;
        case SortOption.POPULAR:
          orderBy = { totalSold: 'desc' };
          break;
        case SortOption.RATING:
          orderBy = { ratingScore: 'desc' };
          break;
        case SortOption.DISCOUNT_DESC:
          orderBy = { discountPercent: 'desc' };
          break;
        case SortOption.LATEST:
        default:
          orderBy = { createdAt: 'desc' };
          break;
      }
    }
    if (filters.productType === '_deals') orderBy = { discountPercent: 'desc' };
    if (filters.productType === '_new_arrivals') orderBy = { createdAt: 'desc' };
    if (filters.productType === '_featured_products') orderBy = { totalSold: 'desc' };
    if (filters.productType === '_trending_products') {
      orderBy = [{ ratingScore: 'desc' }, { totalSold: 'desc' }, { createdAt: 'desc' }];
    }

    const countWhereWithoutActive = { ...where };
    delete countWhereWithoutActive.isActive;
    delete countWhereWithoutActive.discountPercent;

    let items: any[];
    let total = 0;
    let totalActive = 0;
    let totalInactive = 0;
    let totalPromo = 0;

    const itemsPromise = this.prisma.product.findMany({
      where,
      skip,
      take: limit,
      orderBy,
      include: { images: true, category: true, variants: true },
    });

    if (isOwnerVendor) {
      // 2026 High-Performance Separation of Concerns:
      // GroupBy consolidates active and inactive counts into a single SQL pass,
      // preventing connection pool starvation (pool max = 6) and N+1 table scans.
      const [fetchedItems, statusGroups, promoCount] = await Promise.all([
        itemsPromise,
        this.prisma.product.groupBy({
          by: ['isActive'],
          where: countWhereWithoutActive,
          _count: { _all: true },
        }),
        this.prisma.product.count({
          where: { ...countWhereWithoutActive, discountPercent: { gt: 0 } },
        }),
      ]);

      items = fetchedItems;
      totalPromo = promoCount;

      for (const group of statusGroups) {
        if (group.isActive === true) {
          totalActive = group._count._all;
        } else if (group.isActive === false) {
          totalInactive = group._count._all;
        }
      }

      const totalAll = totalActive + totalInactive;

      // Calculate total for pagination metadata without redundant COUNT(*) queries when tab filters match status counts
      const hasSpecificFilter =
        filters.minPrice !== undefined ||
        filters.maxPrice !== undefined ||
        filters.inStock ||
        filters.minRating !== undefined ||
        filters.slug !== undefined;

      if (hasSpecificFilter) {
        total = await this.prisma.product.count({ where });
      } else if (
        filters.isActive === true ||
        (filters.status && filters.status.toUpperCase() === 'ACTIVE')
      ) {
        total = totalActive;
      } else if (
        filters.isActive === false ||
        (filters.status && filters.status.toUpperCase() === 'INACTIVE')
      ) {
        total = totalInactive;
      } else if (filters.productType === '_deals' || filters.hasDiscount) {
        total = totalPromo;
      } else {
        total = totalAll;
      }
    } else {
      const [fetchedItems, fetchedTotal] = await Promise.all([
        itemsPromise,
        this.prisma.product.count({ where }),
      ]);

      items = fetchedItems;
      total = fetchedTotal;
    }

    const totalAll = totalActive + totalInactive;

    const responsePayload = {
      data: items.map((item) =>
        this.formatProductResponse(item, {
          isFlashSale:
            (filters.productType === '_deals' || filters.sort === SortOption.DISCOUNT_DESC) &&
            ((item as any).discountPercent ?? 0) > 0,
        }),
      ),
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
        ...(isOwnerVendor
          ? {
              statusCounts: {
                all: totalAll,
                active: totalActive,
                inactive: totalInactive,
                promo: totalPromo,
              },
            }
          : {}),
      },
    };

    if (cacheKey) {
      this.setCache(cacheKey, responsePayload, isOwnerVendor ? 15 : 30);
    }

    return responsePayload;
  }

  async findBySlug(slug: string, userContext?: any) {
    const product = await this.prisma.product.findUnique({
      where: { slug },
      include: { images: true, variants: true, category: true },
    });
    if (!product || product.deletedAt) {
      throw new NotFoundAppException(
        'Product not found',
        ErrorCode.PRODUCT_NOT_FOUND,
        { slug },
      );
    }

    const hasShopPermission = Boolean(
      userContext?.tenant_permissions &&
        product.shopId &&
        product.shopId in userContext.tenant_permissions,
    );
    const isOwnerVendor = Boolean(
      (userContext?.shopId && product.shopId && userContext.shopId === product.shopId) ||
        hasShopPermission,
    );

    // Vendor Sovereignty: Produk non-aktif hanya dapat dilihat oleh vendor pemiliknya.
    // Admin dan publik akan menerima 404 jika produk tidak aktif (karena admin hanya mengawasi produk aktif).
    if (!product.isActive && !isOwnerVendor) {
      throw new NotFoundAppException(
        'Product not found or has been archived',
        ErrorCode.PRODUCT_NOT_FOUND,
        { slug },
      );
    }

    return this.formatProductResponse(product);
  }

  async findOne(id: string, userContext?: any) {
    const product = await this.prisma.product.findUnique({
      where: { id },
      include: { images: true, variants: true, category: true },
    });
    if (!product || product.deletedAt) {
      throw new NotFoundAppException(
        'Product not found',
        ErrorCode.PRODUCT_NOT_FOUND,
        { productId: id },
      );
    }

    if (userContext?.internal) {
      return product;
    }

    const hasShopPermission = Boolean(
      userContext?.tenant_permissions &&
        product.shopId &&
        product.shopId in userContext.tenant_permissions,
    );
    const isOwnerVendor = Boolean(
      (userContext?.shopId && product.shopId && userContext.shopId === product.shopId) ||
        hasShopPermission,
    );

    // Vendor Sovereignty: Produk non-aktif hanya dapat dilihat oleh vendor pemiliknya.
    // Admin dan publik akan menerima 404 jika produk tidak aktif (karena admin hanya mengawasi produk aktif).
    if (!product.isActive && !isOwnerVendor) {
      throw new NotFoundAppException(
        'Product not found or has been archived',
        ErrorCode.PRODUCT_NOT_FOUND,
        { productId: id },
      );
    }

    return this.formatProductResponse(product);
  }

  async search(query: string, limit: number) {
    const products = await this.prisma.product.findMany({
      where: {
        isActive: true,
        deletedAt: null,
        OR: [
          { name: { contains: query, mode: 'insensitive' } },
          { description: { contains: query, mode: 'insensitive' } },
        ],
      },
      take: limit,
      include: { images: true, category: true, variants: true },
    });
    return products.map((p) => this.formatProductResponse(p));
  }

  async getRelated(productId: string, limit: number) {
    const product = await this.findOne(productId, { internal: true });
    const related = await this.prisma.product.findMany({
      where: {
        categoryId: product.categoryId,
        id: { not: productId },
        isActive: true,
        deletedAt: null,
      },
      take: limit,
      include: { images: true, category: true, variants: true },
    });
    return related.map((p) => this.formatProductResponse(p));
  }

  async update(
    id: string,
    updateProductDto: UpdateProductDto,
    vendorId?: string,
    userRole?: string,
    actor?: ActorContext,
  ) {
    const isPlatformAdmin = ['SUPER_ADMIN', 'ADMIN', 'Super Admin'].includes(userRole || '');
    const product = await this.findOne(id, { shopId: vendorId, role: userRole, internal: true });

    if (!isPlatformAdmin && product.shopId !== vendorId) {
      throw new ForbiddenAppException(
        'Not authorized to update this product',
        ErrorCode.FORBIDDEN,
        { productId: id, vendorId, userRole },
      );
    }

    let updatedPrice = updateProductDto.price;
    let updatedStock = updateProductDto.stock;

    if (updateProductDto.variants && updateProductDto.variants.length > 0) {
      if (updatedStock === undefined || updatedStock === null) {
        updatedStock = updateProductDto.variants.reduce(
          (sum, v) => sum + (Number(v.stock) || 0),
          0,
        );
      }
      if (updatedPrice === undefined && product.price) {
        updatedPrice = Number(product.price);
      }
    }

    let resolvedIsActive = updateProductDto.isActive;
    if (resolvedIsActive === undefined && updateProductDto.status !== undefined) {
      resolvedIsActive = updateProductDto.status.toUpperCase() === 'ACTIVE';
    }

    const isDiscountChanged =
      updateProductDto.discountPercent !== undefined &&
      Number(updateProductDto.discountPercent) !== Number(product.discountPercent);

    const updated = await this.prisma.product.update({
      where: { id },
      data: {
        name: updateProductDto.name,
        slug: updateProductDto.slug,
        description: updateProductDto.description,
        price: updatedPrice,
        stock: updatedStock,
        discountPercent: updateProductDto.discountPercent,
        weight: updateProductDto.weight,
        length: updateProductDto.length,
        width: updateProductDto.width,
        height: updateProductDto.height,
        ...(resolvedIsActive !== undefined && { isActive: resolvedIsActive }),
        ...(updateProductDto.variantTypes !== undefined && {
          variantTypes: updateProductDto.variantTypes as any,
        }),
        updatedByUserId: actor?.userId,
        updatedByName: actor?.name || actor?.email,
        ...(isDiscountChanged
          ? {
              promoUpdatedByUserId: actor?.userId,
              promoUpdatedByName: actor?.name || actor?.email,
              promoUpdatedAt: new Date(),
            }
          : {}),
        ...(updateProductDto.images && {
          images: {
            deleteMany: {},
            create: updateProductDto.images.map((url) => ({
              url,
              publicId: url,
            })),
          },
        }),
        ...(updateProductDto.variants && {
          variants: {
            deleteMany: {},
            create: updateProductDto.variants.map((v) => ({
              name: v.name,
              color: v.color,
              size: v.size,
              attributes: v.attributes,
              priceOffset: v.priceOffset || 0,
              stock: v.stock || 0,
              sku: v.sku,
            })),
          },
        }),
      },
      include: { images: true, variants: true, category: true },
    });

    this.eventEmitter.emit('product.updated', {
      productId: id,
      isActive: updated.isActive,
    });
    this.invalidateCatalogCache();

    if (actor) {
      const effectiveShopId = product.shopId || vendorId || actor.shopId;
      if (effectiveShopId) {
        const productDiff = this.shopAuditPublisher.computeDiff(
          {
            name: product.name,
            price: Number(product.price),
            stock: product.stock,
            isActive: product.isActive,
            description: product.description,
          },
          {
            name: updated.name,
            price: Number(updated.price),
            stock: updated.stock,
            isActive: updated.isActive,
            description: updated.description,
          },
        );

        if (productDiff && Object.keys(productDiff).length > 0) {
          this.shopAuditPublisher.emit({
            shopId: effectiveShopId,
            actor,
            category: 'PRODUCT',
            action: 'PRODUCT_UPDATED',
            targetId: updated.id,
            targetName: updated.name,
            summary: `Memperbarui data produk "${updated.name}"`,
            diff: productDiff,
          });
        }

        if (isDiscountChanged) {
          const newDiscount = Number(updated.discountPercent || 0);
          const oldDiscount = Number(product.discountPercent || 0);
          this.shopAuditPublisher.emit({
            shopId: effectiveShopId,
            actor,
            category: 'PROMOTION',
            action: newDiscount > 0 ? 'PROMO_DISCOUNT_UPDATED' : 'PROMO_DISCOUNT_REMOVED',
            targetId: updated.id,
            targetName: updated.name,
            summary:
              newDiscount > 0
                ? `Mengubah diskon produk "${updated.name}" dari ${oldDiscount}% menjadi ${newDiscount}%`
                : `Menghapus diskon produk "${updated.name}" (sebelumnya ${oldDiscount}%)`,
            diff: {
              discountPercent: { before: oldDiscount, after: newDiscount },
            },
          });
        }
      }
    }

    return this.formatProductResponse(updated);
  }

  private formatProductResponse<T extends any>(product: T, options: { isFlashSale?: boolean } = {}): any {
    // Delegasi ke presenter bersama agar bentuk MappedProduct konsisten lintas modul (Catalog, Wishlist, dll).
    return toPublicProduct(product, options);
  }

  async remove(id: string, vendorId?: string, userRole?: string, actor?: ActorContext) {
    const isPlatformAdmin = ['SUPER_ADMIN', 'ADMIN', 'Super Admin'].includes(userRole || '');
    const product = await this.findOne(id, { shopId: vendorId, role: userRole, internal: true });

    if (!isPlatformAdmin && product.shopId !== vendorId) {
      throw new ForbiddenAppException(
        'Not authorized to delete this product',
        ErrorCode.FORBIDDEN,
        { productId: id, vendorId, userRole },
      );
    }

    await this.prisma.product.update({
      where: { id },
      data: {
        isActive: false,
        deletedAt: new Date(),
        deletedByUserId: actor?.userId,
      },
    });

    this.eventEmitter.emit('product.deleted', { productId: id });
    this.invalidateCatalogCache();

    if (actor) {
      const effectiveShopId = product.shopId || vendorId || actor.shopId;
      if (effectiveShopId) {
        this.shopAuditPublisher.emit({
          shopId: effectiveShopId,
          actor,
          category: 'PRODUCT',
          action: 'PRODUCT_DELETED',
          targetId: product.id,
          targetName: product.name,
          summary: `Menghapus (soft delete) produk "${product.name}"`,
          diff: {
            isActive: { before: product.isActive, after: false },
            deletedAt: { before: null, after: new Date().toISOString() },
          },
        });
      }
    }

    return { message: 'Product deleted successfully' };
  }

  async getDiscountedProducts(page: number, limit: number, search?: string) {
    const skip = (page - 1) * limit;
    const where: Prisma.ProductWhereInput = {
      discountPercent: { gt: 0 },
      isActive: true,
    };

    if (search) {
      where.OR = [
        { name: { contains: search, mode: 'insensitive' } },
        {
          variants: {
            some: { sku: { contains: search, mode: 'insensitive' } },
          },
        },
      ];
    }

    const [items, total] = await Promise.all([
      this.prisma.product.findMany({
        where,
        skip,
        take: limit,
        include: {
          images: true,
          variants: true,
        },
        orderBy: {
          discountPercent: 'desc',
        },
      }),
      this.prisma.product.count({ where }),
    ]);

    return {
      items,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    };
  }
}
