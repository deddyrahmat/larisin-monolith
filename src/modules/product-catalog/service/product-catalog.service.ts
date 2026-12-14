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
  ConflictAppException,
  ForbiddenAppException,
  NotFoundAppException,
} from '../../../core/exceptions/app.exception.js';
import { ErrorCode } from '../../../core/exceptions/error-codes.js';
import { toPublicProduct } from '../presenter/product.presenter.js';
import type { ActorContext } from '../../../core/decorators/current-actor.decorator.js';
import { ShopAuditPublisher } from '../../../core/audit/shop-audit.publisher.js';
import { LruTtlCache } from '../domain/lru-ttl-cache.js';
import {
  CATALOG_CACHE_MAX_ENTRIES,
  buildCatalogCacheKey,
  computeVariantUpdatePlan,
  isAuthorizedForShopAction,
  isAuthorizedShopCatalogReader,
  isInvalidPriceRange,
  resolveCatalogOrderBy,
  resolveVendorTotalStrategy,
  sanitizeProductDescriptionHtml,
  type PublicReadUserContext,
} from '../domain/catalog-query.policy.js';

const PRODUCT_DETAIL_INCLUDE = {
  images: { orderBy: { createdAt: 'asc' as const } },
  variants: { orderBy: { createdAt: 'asc' as const } },
  category: true,
} as const;

export interface CatalogListResponse {
  data: any[];
  meta: {
    total: number;
    page: number;
    limit: number;
    totalPages: number;
    statusCounts?: {
      all: number;
      active: number;
      inactive: number;
      promo: number;
    };
  };
}

@Injectable()
export class ProductCatalogService {
  private readonly logger = new Logger(ProductCatalogService.name);

  // Bounded In-Memory LRU + TTL Catalog Cache (SYNC-02 / CAT-15):
  // Evicts only the oldest/expired entry at capacity instead of `.clear()` stampede.
  private readonly catalogCache = new LruTtlCache<CatalogListResponse>(
    CATALOG_CACHE_MAX_ENTRIES,
  );

  private getCache(key: string): CatalogListResponse | null {
    return this.catalogCache.get(key);
  }

  private setCache(key: string, data: CatalogListResponse, ttlSeconds = 30): void {
    this.catalogCache.set(key, data, ttlSeconds);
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
      where: { shopId: vendorId, deletedAt: null },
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

    // Separation of Duties (Shopee Seller Centre Standard):
    // Setting product discounts requires explicit `promotion:manage` (or `shop:manage`) permission.
    if (
      hasDiscount &&
      actor?.tenantPermissions &&
      Object.keys(actor.tenantPermissions).length > 0 &&
      !isAuthorizedForShopAction(actor.tenantPermissions, vendorId, ['promotion:manage'])
    ) {
      throw new ForbiddenAppException(
        'Akses ditolak: izin "promotion:manage" diperlukan untuk mengatur diskon produk',
        ErrorCode.INSUFFICIENT_PERMISSION,
        { requiredAction: 'promotion:manage', shopId: vendorId },
      );
    }

    const sanitizedDescription = sanitizeProductDescriptionHtml(createProductDto.description);

    let product: any;
    try {
      product = await this.prisma.product.create({
        data: {
          name: createProductDto.name,
          slug: createProductDto.slug,
          description: sanitizedDescription,
          price: finalPrice,
          stock: finalStock,
          discountPercent: createProductDto.discountPercent || 0,
          categoryId: createProductDto.categoryId,
          shopId: createProductDto.shopId,
          shopName: shop.name,
          weight: createProductDto.weight ?? 300,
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
          images: { orderBy: { createdAt: 'asc' } },
          variants: true,
          category: true,
        },
      });
    } catch (error: any) {
      if (error?.code === 'P2002') {
        throw new ConflictAppException(
          'Slug produk sudah digunakan. Silakan gunakan nama atau slug yang berbeda.',
          ErrorCode.CONFLICT,
          { slug: createProductDto.slug },
        );
      }
      throw error;
    }

    this.eventEmitter.emit('product.created', { productId: product.id });
    this.invalidateCatalogCache();

    if (actor) {
      this.shopAuditPublisher.emit({
        shopId: vendorId,
        actor,
        category: 'PRODUCT',
        action: 'PRODUCT_CREATED',
        targetType: 'PRODUCT',
        targetId: product.id,
        targetLabel: product.name,
        summary: `Menambahkan produk baru "${product.name}"`,
        changes: {
          before: null,
          after: {
            name: product.name,
            price: Number(product.price),
            stock: product.stock,
            categoryId: product.categoryId,
            discountPercent: product.discountPercent,
          },
        },
      });

      if (product.discountPercent > 0) {
        this.shopAuditPublisher.emit({
          shopId: vendorId,
          actor,
          category: 'PROMOTION',
          action: 'PROMO_DISCOUNT_SET',
          targetType: 'PRODUCT',
          targetId: product.id,
          targetLabel: product.name,
          summary: `Mengatur diskon awal ${product.discountPercent}% untuk produk "${product.name}"`,
          changes: {
            before: { discountPercent: 0 },
            after: { discountPercent: product.discountPercent },
          },
        });
      }
    }

    return this.formatProductResponse(product, { includeInventoryBreakdown: true });
  }

  private async resolveCategoryIds(identifier: string): Promise<string[]> {
    if (!identifier) return [];
    try {
      // SYNC-03: Expand full 3-level category tree (Level 1 -> Level 2 -> Level 3)
      // matching `CategoriesService.getTree()`.
      const cat = await this.prisma.category.findFirst({
        where: {
          OR: [
            { id: identifier },
            { slug: identifier },
          ],
        },
        include: {
          children: {
            select: {
              id: true,
              children: {
                select: { id: true },
              },
            },
          },
        },
      });

      if (cat) {
        const ids = new Set<string>([cat.id]);
        for (const child of cat.children ?? []) {
          ids.add(child.id);
          for (const grandChild of child.children ?? []) {
            ids.add(grandChild.id);
          }
        }
        return Array.from(ids);
      }
    } catch (err: any) {
      this.logger.warn('Error resolving category IDs:', err?.message || err);
    }
    return [identifier];
  }

  async findAll(filters: FindProductsDto, userContext?: PublicReadUserContext) {
    // SYNC-05: Fail fast on invalid price bounds before cache lookup or DB query
    if (isInvalidPriceRange(filters.minPrice, filters.maxPrice)) {
      throw new BadRequestAppException(
        'Harga minimum tidak boleh lebih besar dari harga maksimum',
        ErrorCode.VALIDATION_ERROR,
        { minPrice: filters.minPrice, maxPrice: filters.maxPrice },
      );
    }

    const page = filters.page || 1;
    const limit = filters.limit || 20;
    const skip = (page - 1) * limit;
    const where: any = { deletedAt: null };

    // Vendor Sovereignty & Separation of Concerns (SYNC-01 / CAT-04):
    // 1. Hak Eksklusif Vendor: Hanya pemilik/staf toko berizin katalog (`product:*`, `promotion:manage`, `shop:manage`)
    //    berdasarkan klaim JWT terverifikasi yang dapat melihat produk non-aktif & `meta.statusCounts`.
    // 2. Platform Admin, Staf Keuangan tanpa izin katalog, Customer, dan Guest:
    //    SELALU hanya melihat produk berstatus AKTIF (`isActive: true`).
    const isOwnerVendor = isAuthorizedShopCatalogReader(userContext, filters.shopId);

    const cacheKey = buildCatalogCacheKey(filters, isOwnerVendor, userContext?.shopId);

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
    const normalizedSearch = filters.search?.trim();
    if (normalizedSearch) {
      where.OR = [
        { name: { contains: normalizedSearch, mode: 'insensitive' } },
        { description: { contains: normalizedSearch, mode: 'insensitive' } },
      ];
    }

    // SYNC-04: Explicit `sortBy` -> explicit `sort` -> natural `productType` fallback -> `createdAt desc`
    const orderBy = resolveCatalogOrderBy(filters);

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
      include: { images: { orderBy: { createdAt: 'asc' } }, category: true, variants: true },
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

      // SYNC-06: Accurate pagination metadata for combined & `hasDiscount=false` vendor filters
      const totalStrategy = resolveVendorTotalStrategy(filters);
      switch (totalStrategy) {
        case 'EXACT_COUNT':
          total = await this.prisma.product.count({ where });
          break;
        case 'STATUS_ACTIVE':
          total = totalActive;
          break;
        case 'STATUS_INACTIVE':
          total = totalInactive;
          break;
        case 'STATUS_PROMO':
          total = totalPromo;
          break;
        case 'STATUS_ALL':
        default:
          total = totalAll;
          break;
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
          includeInventoryBreakdown: isOwnerVendor,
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

  async findBySlug(slug: string, userContext?: PublicReadUserContext) {
    const product = await this.prisma.product.findUnique({
      where: { slug },
      include: PRODUCT_DETAIL_INCLUDE,
    });
    if (!product || product.deletedAt) {
      throw new NotFoundAppException(
        'Product not found',
        ErrorCode.PRODUCT_NOT_FOUND,
        { slug },
      );
    }

    const isOwnerVendor = isAuthorizedShopCatalogReader(userContext, product.shopId ?? undefined);

    // Vendor Sovereignty: Produk non-aktif hanya dapat dilihat oleh vendor pemiliknya.
    // Admin dan publik akan menerima 404 jika produk tidak aktif (karena admin hanya mengawasi produk aktif).
    if (!product.isActive && !isOwnerVendor) {
      throw new NotFoundAppException(
        'Product not found or has been archived',
        ErrorCode.PRODUCT_NOT_FOUND,
        { slug },
      );
    }

    return this.formatProductResponse(product, {
      includeInventoryBreakdown: isOwnerVendor,
    });
  }

  async findOne(id: string, userContext?: PublicReadUserContext) {
    const product = await this.prisma.product.findUnique({
      where: { id },
      include: PRODUCT_DETAIL_INCLUDE,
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

    const isOwnerVendor = isAuthorizedShopCatalogReader(userContext, product.shopId ?? undefined);

    // Vendor Sovereignty: Produk non-aktif hanya dapat dilihat oleh vendor pemiliknya.
    // Admin dan publik akan menerima 404 jika produk tidak aktif (karena admin hanya mengawasi produk aktif).
    if (!product.isActive && !isOwnerVendor) {
      throw new NotFoundAppException(
        'Product not found or has been archived',
        ErrorCode.PRODUCT_NOT_FOUND,
        { productId: id },
      );
    }

    return this.formatProductResponse(product, {
      includeInventoryBreakdown: isOwnerVendor,
    });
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
      orderBy: [{ totalSold: 'desc' }, { ratingScore: 'desc' }, { createdAt: 'desc' }],
      take: limit,
      include: {
        images: {
          take: 1,
          orderBy: { createdAt: 'asc' },
          select: { id: true, url: true, publicId: true },
        },
        category: {
          select: { id: true, name: true, slug: true },
        },
      },
    });
    return products.map((p) => this.formatProductResponse(p));
  }

  async getRelated(productId: string, limit: number) {
    // Lightweight projection + strict active-only guard (no draft leakage & zero over-fetch)
    const product = await this.prisma.product.findUnique({
      where: { id: productId },
      select: {
        categoryId: true,
        isActive: true,
        deletedAt: true,
      },
    });
    if (!product || product.deletedAt || !product.isActive) {
      throw new NotFoundAppException(
        'Product not found',
        ErrorCode.PRODUCT_NOT_FOUND,
        { productId },
      );
    }
    const related = await this.prisma.product.findMany({
      where: {
        categoryId: product.categoryId,
        id: { not: productId },
        isActive: true,
        deletedAt: null,
      },
      take: limit,
      include: { images: { orderBy: { createdAt: 'asc' } }, category: true, variants: true },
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
    // P2-5: Tenant-scoped mutation strictly requires shop ownership (Admin moderation lives on AdminProductsController)
    const product = await this.findOne(id, { shopId: vendorId, role: userRole, internal: true });

    if (!vendorId || product.shopId !== vendorId) {
      throw new ForbiddenAppException(
        'Not authorized to update this product',
        ErrorCode.FORBIDDEN,
        { productId: id, vendorId },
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

    // Separation of Duties (Shopee Seller Centre Standard):
    // Warehouse staff (`product:update` only) cannot mutate `discountPercent` without `promotion:manage`.
    if (
      isDiscountChanged &&
      actor?.tenantPermissions &&
      Object.keys(actor.tenantPermissions).length > 0 &&
      !isAuthorizedForShopAction(actor.tenantPermissions, vendorId, ['promotion:manage'])
    ) {
      throw new ForbiddenAppException(
        'Akses ditolak: izin "promotion:manage" diperlukan untuk mengubah diskon produk',
        ErrorCode.INSUFFICIENT_PERMISSION,
        { requiredAction: 'promotion:manage', productId: id, shopId: vendorId },
      );
    }

    // P1-5: Validate and persist categoryId updates instead of silently dropping them
    let validatedCategoryId: string | undefined;
    if (
      updateProductDto.categoryId !== undefined &&
      updateProductDto.categoryId !== product.categoryId
    ) {
      const targetCategory = await this.prisma.category.findUnique({
        where: { id: updateProductDto.categoryId },
        select: { id: true },
      });
      if (!targetCategory) {
        throw new NotFoundAppException(
          'Kategori tidak ditemukan',
          ErrorCode.CATEGORY_NOT_FOUND,
          { categoryId: updateProductDto.categoryId },
        );
      }
      validatedCategoryId = targetCategory.id;
    }

    // P1-5: Non-destructive diff/upsert for variants so existing ProductVariant.id CUIDs
    // referenced by active carts and historical orders remain intact.
    const variantMutation =
      updateProductDto.variants !== undefined
        ? (() => {
            const plan = computeVariantUpdatePlan(
              product.variants || [],
              updateProductDto.variants,
            );
            return {
              ...(plan.idsToDelete.length > 0
                ? { deleteMany: { id: { in: plan.idsToDelete } } }
                : {}),
              ...(plan.toUpdate.length > 0
                ? {
                    update: plan.toUpdate.map((entry) => ({
                      where: { id: entry.id },
                      data: entry.data,
                    })),
                  }
                : {}),
              ...(plan.toCreate.length > 0 ? { create: plan.toCreate } : {}),
            };
          })()
        : undefined;

    let updated: any;
    try {
      updated = await this.prisma.product.update({
        where: { id },
        data: {
          name: updateProductDto.name,
          slug: updateProductDto.slug,
          ...(updateProductDto.description !== undefined && {
            description: sanitizeProductDescriptionHtml(updateProductDto.description),
          }),
          price: updatedPrice,
          stock: updatedStock,
          discountPercent: updateProductDto.discountPercent,
          ...(validatedCategoryId !== undefined && { categoryId: validatedCategoryId }),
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
          ...(variantMutation && Object.keys(variantMutation).length > 0
            ? { variants: variantMutation }
            : {}),
        },
        include: { images: true, variants: true, category: true },
      });
    } catch (error: any) {
      if (error?.code === 'P2002') {
        throw new ConflictAppException(
          'Slug produk sudah digunakan. Silakan gunakan nama atau slug yang berbeda.',
          ErrorCode.CONFLICT,
          { slug: updateProductDto.slug },
        );
      }
      throw error;
    }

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
            categoryId: product.categoryId,
            isActive: product.isActive,
            description: product.description,
          },
          {
            name: updated.name,
            price: Number(updated.price),
            stock: updated.stock,
            categoryId: updated.categoryId,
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
            targetType: 'PRODUCT',
            targetId: updated.id,
            targetLabel: updated.name,
            summary: `Memperbarui data produk "${updated.name}"`,
            changes: productDiff,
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
            targetType: 'PRODUCT',
            targetId: updated.id,
            targetLabel: updated.name,
            summary:
              newDiscount > 0
                ? `Mengubah diskon produk "${updated.name}" dari ${oldDiscount}% menjadi ${newDiscount}%`
                : `Menghapus diskon produk "${updated.name}" (sebelumnya ${oldDiscount}%)`,
            changes: {
              before: { discountPercent: oldDiscount },
              after: { discountPercent: newDiscount },
            },
          });
        }
      }
    }

    return this.formatProductResponse(updated, { includeInventoryBreakdown: true });
  }

  private formatProductResponse<T extends any>(
    product: T,
    options: { isFlashSale?: boolean; includeInventoryBreakdown?: boolean } = {},
  ): any {
    // Delegasi ke presenter bersama agar bentuk MappedProduct konsisten lintas modul (Catalog, Wishlist, dll).
    return toPublicProduct(product, options);
  }

  async remove(id: string, vendorId?: string, userRole?: string, actor?: ActorContext) {
    // P2-5: Tenant-scoped deletion strictly requires shop ownership (Admin takedown lives on AdminProductsController)
    const product = await this.findOne(id, { shopId: vendorId, role: userRole, internal: true });

    if (!vendorId || product.shopId !== vendorId) {
      throw new ForbiddenAppException(
        'Not authorized to delete this product',
        ErrorCode.FORBIDDEN,
        { productId: id, vendorId },
      );
    }

    const deletedAt = new Date();
    await this.prisma.product.update({
      where: { id },
      data: {
        isActive: false,
        deletedAt,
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
          targetType: 'PRODUCT',
          targetId: product.id,
          targetLabel: product.name,
          summary: `Menghapus (soft delete) produk "${product.name}"`,
          changes: {
            before: { isActive: product.isActive, deletedAt: null },
            after: { isActive: false, deletedAt: deletedAt.toISOString() },
          },
        });
      }
    }

    return { message: 'Product deleted successfully' };
  }

  /**
   * P2-5: Platform Admin moderation status update (activate / deactivate product).
   */
  async adminUpdateProductStatus(
    id: string,
    dto: { isActive?: boolean; status?: string },
    actor: ActorContext,
  ) {
    const product = await this.prisma.product.findUnique({
      where: { id },
      include: { images: true, variants: true, category: true },
    });

    if (!product || product.deletedAt) {
      throw new NotFoundAppException(
        'Produk tidak ditemukan',
        ErrorCode.PRODUCT_NOT_FOUND,
        { productId: id },
      );
    }

    let resolvedIsActive = dto.isActive;
    if (resolvedIsActive === undefined && dto.status !== undefined) {
      resolvedIsActive = dto.status.toUpperCase() === 'ACTIVE';
    }
    if (resolvedIsActive === undefined) {
      throw new BadRequestAppException(
        'Status produk (isActive atau status) wajib diisi',
        ErrorCode.VALIDATION_ERROR,
      );
    }

    const updated = await this.prisma.product.update({
      where: { id },
      data: {
        isActive: resolvedIsActive,
        updatedByUserId: actor.userId,
        updatedByName: actor.name || actor.email,
      },
      include: { images: true, variants: true, category: true },
    });

    this.eventEmitter.emit('product.updated', {
      productId: id,
      isActive: updated.isActive,
    });
    this.invalidateCatalogCache();

    if (product.shopId) {
      this.shopAuditPublisher.emit({
        shopId: product.shopId,
        actor,
        category: 'PRODUCT',
        action: 'PRODUCT_ADMIN_STATUS_UPDATED',
        targetType: 'PRODUCT',
        targetId: updated.id,
        targetLabel: updated.name,
        summary: `Moderasi Admin mengubah status produk "${updated.name}" menjadi ${updated.isActive ? 'AKTIF' : 'NONAKTIF'}`,
        changes: {
          before: { isActive: product.isActive },
          after: { isActive: updated.isActive },
        },
      });
    }

    return this.formatProductResponse(updated);
  }

  /**
   * P2-5: Platform Admin compliance takedown (soft-delete) for catalog moderation.
   */
  async adminTakedownProduct(
    id: string,
    actor: ActorContext,
    reason?: string,
  ) {
    const product = await this.prisma.product.findUnique({
      where: { id },
      select: { id: true, name: true, shopId: true, isActive: true, deletedAt: true },
    });

    if (!product || product.deletedAt) {
      throw new NotFoundAppException(
        'Produk tidak ditemukan atau sudah diturunkan',
        ErrorCode.PRODUCT_NOT_FOUND,
        { productId: id },
      );
    }

    const deletedAt = new Date();
    await this.prisma.product.update({
      where: { id },
      data: {
        isActive: false,
        deletedAt,
        deletedByUserId: actor.userId,
      },
    });

    this.eventEmitter.emit('product.deleted', {
      productId: id,
      moderatedByAdmin: true,
      reason: reason || undefined,
    });
    this.invalidateCatalogCache();

    if (product.shopId) {
      this.shopAuditPublisher.emit({
        shopId: product.shopId,
        actor,
        category: 'PRODUCT',
        action: 'PRODUCT_ADMIN_TAKEDOWN',
        targetType: 'PRODUCT',
        targetId: product.id,
        targetLabel: product.name,
        summary: reason
          ? `Moderasi Admin menurunkan produk "${product.name}" (Alasan: ${reason})`
          : `Moderasi Admin menurunkan (takedown) produk "${product.name}"`,
        changes: {
          before: { isActive: product.isActive, deletedAt: null },
          after: {
            isActive: false,
            deletedAt: deletedAt.toISOString(),
            ...(reason ? { moderationReason: reason } : {}),
          },
        },
      });
    }

    return {
      id: product.id,
      message: 'Produk berhasil diturunkan (takedown) oleh moderasi platform',
    };
  }

  async getDiscountedProducts(page: number, limit: number, search?: string) {
    const skip = (page - 1) * limit;
    const where: Prisma.ProductWhereInput = {
      discountPercent: { gt: 0 },
      isActive: true,
      deletedAt: null,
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
          images: { orderBy: { createdAt: 'asc' } },
          variants: true,
          category: true,
        },
        orderBy: {
          discountPercent: 'desc',
        },
      }),
      this.prisma.product.count({ where }),
    ]);

    return {
      data: items.map((item) =>
        this.formatProductResponse(item, { isFlashSale: true }),
      ),
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    };
  }
}
