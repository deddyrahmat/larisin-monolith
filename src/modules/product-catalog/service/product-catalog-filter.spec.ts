import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { ProductCatalogService } from './product-catalog.service.js';
import { ProductCatalogController } from '../controller/product-catalog.controller.js';
import { AdminProductsController } from '../controller/admin-product.controller.js';
import {
  CreateProductDto,
  FindProductsDto,
  SortOption,
  UpdateProductDto,
  VariantDto,
} from '../dto/product.dto.js';
import {
  BadRequestAppException,
  NotFoundAppException,
} from '../../../core/exceptions/app.exception.js';
import { ErrorCode } from '../../../core/exceptions/error-codes.js';

function createSampleProduct(overrides: Record<string, any> = {}) {
  return {
    id: 'prod_1',
    name: 'Headphone Wireless Pro X',
    slug: 'headphone-wireless-pro-x',
    description: 'ANC headphones',
    price: 1_000_000,
    stock: 15,
    discountPercent: 20,
    totalSold: 120,
    rating: 4.8,
    ratingScore: 4.75,
    reviewCount: 40,
    categoryId: 'cat_l3',
    shopId: 'shp_vendor_1',
    shopName: 'Audio Nusantara',
    isActive: true,
    deletedAt: null,
    images: [{ id: 'img_1', url: 'https://cdn.larisin.local/p1.webp', publicId: 'p1' }],
    variants: [],
    category: { id: 'cat_l3', name: 'Headphone', slug: 'headphone' },
    ...overrides,
  };
}

function createHarness() {
  const calls: {
    findManyArgs: any[];
    countArgs: any[];
    groupByArgs: any[];
    findUniqueArgs: any[];
    categoryFindFirstArgs: any[];
  } = {
    findManyArgs: [],
    countArgs: [],
    groupByArgs: [],
    findUniqueArgs: [],
    categoryFindFirstArgs: [],
  };

  let mockFindManyResult: any[] = [createSampleProduct()];
  let mockCountResult = 1;
  let mockGroupByResult: any[] = [
    { isActive: true, _count: { _all: 10 } },
    { isActive: false, _count: { _all: 3 } },
  ];
  let mockFindUniqueResult: any = createSampleProduct();
  let mockCategoryResult: any = null;

  const prismaMock = {
    product: {
      findMany: async (args: any) => {
        calls.findManyArgs.push(args);
        return mockFindManyResult;
      },
      count: async (args: any) => {
        calls.countArgs.push(args);
        return mockCountResult;
      },
      groupBy: async (args: any) => {
        calls.groupByArgs.push(args);
        return mockGroupByResult;
      },
      findUnique: async (args: any) => {
        calls.findUniqueArgs.push(args);
        return mockFindUniqueResult;
      },
    },
    category: {
      findFirst: async (args: any) => {
        calls.categoryFindFirstArgs.push(args);
        return mockCategoryResult;
      },
    },
  };

  const eventEmitterMock = { emit: () => true };
  const vendorContractMock = { getShopById: async () => null };
  const shopAuditMock = { emit: () => undefined, computeDiff: () => ({}) };

  const service = new ProductCatalogService(
    prismaMock as any,
    eventEmitterMock as any,
    vendorContractMock as any,
    shopAuditMock as any,
  );
  const controller = new ProductCatalogController(service);
  const adminController = new AdminProductsController(service);

  return {
    service,
    controller,
    adminController,
    calls,
    setFindManyResult: (items: any[]) => {
      mockFindManyResult = items;
    },
    setCountResult: (count: number) => {
      mockCountResult = count;
    },
    setGroupByResult: (rows: any[]) => {
      mockGroupByResult = rows;
    },
    setFindUniqueResult: (item: any) => {
      mockFindUniqueResult = item;
    },
    setCategoryResult: (cat: any) => {
      mockCategoryResult = cat;
    },
  };
}

void describe('ProductCatalogService & Controllers — Cross-Repo Filter Sync (SYNC-01..SYNC-06)', () => {
  void it('SYNC-01: Customer dengan header X-Shop-Id palsu TIDAK bisa membobol Vendor Sovereignty', async () => {
    const h = createHarness();
    const forgedReq = {
      user: {
        sub: 'cust_01',
        primaryRole: 'CUSTOMER',
        tenant_permissions: {},
      },
      headers: {
        'x-shop-id': 'shp_vendor_1',
        'x-tenant-id': 'shp_vendor_1',
      },
    };

    const res = await h.controller.findAll(
      { shopId: 'shp_vendor_1', status: 'INACTIVE', page: 1, limit: 20 } as any,
      forgedReq,
    );

    // Wajib dipaksa isActive: true dan TIDAK menyertakan statusCounts
    assert.equal(h.calls.findManyArgs[0].where.isActive, true);
    assert.equal(res.meta.statusCounts, undefined);
    assert.equal(h.calls.groupByArgs.length, 0);
  });

  void it('SYNC-01: Vendor Owner dengan klaim JWT tenant_permissions sah mendapat mode Vendor Sovereignty & statusCounts', async () => {
    const h = createHarness();
    const vendorReq = {
      user: {
        sub: 'vendor_01',
        primaryRole: 'VENDOR_OWNER',
        tenant_permissions: {
          shp_vendor_1: ['product:read', 'product:create', 'product:update', 'promotion:manage'],
        },
      },
      headers: {},
    };

    const res = await h.controller.findAll(
      { shopId: 'shp_vendor_1', status: 'INACTIVE', page: 1, limit: 20 } as any,
      vendorReq,
    );

    assert.equal(h.calls.findManyArgs[0].where.isActive, false);
    assert.deepEqual(res.meta.statusCounts, {
      all: 13,
      active: 10,
      inactive: 3,
      promo: 1,
    });
  });

  void it('SYNC-01: getRelated() menolak produk draft (isActive=false) dengan 404 PRODUCT_NOT_FOUND', async () => {
    const h = createHarness();
    h.setFindUniqueResult({ categoryId: 'cat_1', isActive: false, deletedAt: null });

    await assert.rejects(
      () => h.service.getRelated('prod_draft', 8),
      (err: unknown) => {
        assert.ok(err instanceof NotFoundAppException);
        const body = err.getResponse() as Record<string, any>;
        assert.equal(body.code ?? body.error, ErrorCode.PRODUCT_NOT_FOUND);
        return true;
      },
    );
  });

  void it('SYNC-02: Perubahan minRating memicu cache miss terpisah di catalogCache publik', async () => {
    const h = createHarness();

    await h.service.findAll({ page: 1, limit: 20 } as any);
    await h.service.findAll({ page: 1, limit: 20, minRating: 4 } as any);
    await h.service.findAll({ page: 1, limit: 20, minRating: 5 } as any);
    // Repeat minRating: 5 -> harus cache hit (tidak menambah query findMany)
    await h.service.findAll({ page: 1, limit: 20, minRating: 5 } as any);

    assert.equal(h.calls.findManyArgs.length, 3);
    assert.equal(h.calls.findManyArgs[0].where.rating, undefined);
    assert.deepEqual(h.calls.findManyArgs[1].where.rating, { gte: 4 });
    assert.deepEqual(h.calls.findManyArgs[2].where.rating, { gte: 5 });
  });

  void it('SYNC-03: resolveCategoryIds memperluas kategori hingga 3 tingkat (L1 + L2 + L3)', async () => {
    const h = createHarness();
    h.setCategoryResult({
      id: 'cat_l1',
      children: [
        {
          id: 'cat_l2_a',
          children: [{ id: 'cat_l3_a1' }, { id: 'cat_l3_a2' }],
        },
        {
          id: 'cat_l2_b',
          children: [],
        },
      ],
    });

    await h.service.findAll({ categorySlug: 'elektronik', page: 1, limit: 12 } as any);

    assert.deepEqual(h.calls.findManyArgs[0].where.categoryId, {
      in: ['cat_l1', 'cat_l2_a', 'cat_l3_a1', 'cat_l3_a2', 'cat_l2_b'],
    });
  });

  void it('SYNC-04: productType=_deals tanpa sort -> discountPercent DESC; dengan sort=price_asc -> price ASC + tetap discountPercent > 0', async () => {
    const h = createHarness();

    await h.service.findAll({ productType: '_deals', page: 1, limit: 12 } as any);
    await h.service.findAll({
      productType: '_deals',
      sort: SortOption.PRICE_ASC,
      page: 1,
      limit: 12,
    } as any);
    await h.service.findAll({
      sort: SortOption.DISCOUNT_ASC,
      page: 1,
      limit: 12,
    } as any);

    assert.deepEqual(h.calls.findManyArgs[0].orderBy, { discountPercent: 'desc' });
    assert.deepEqual(h.calls.findManyArgs[0].where.discountPercent, { gt: 0 });

    assert.deepEqual(h.calls.findManyArgs[1].orderBy, { price: 'asc' });
    assert.deepEqual(h.calls.findManyArgs[1].where.discountPercent, { gt: 0 });

    assert.deepEqual(h.calls.findManyArgs[2].orderBy, { discountPercent: 'asc' });
  });

  void it('SYNC-05: minPrice > maxPrice melempar BadRequestAppException (VALIDATION_ERROR) tanpa menyentuh DB', async () => {
    const h = createHarness();

    await assert.rejects(
      () => h.service.findAll({ minPrice: 500_000, maxPrice: 100_000 } as any),
      (err: unknown) => {
        assert.ok(err instanceof BadRequestAppException);
        const body = err.getResponse() as Record<string, any>;
        assert.equal(body.code ?? body.error, ErrorCode.VALIDATION_ERROR);
        return true;
      },
    );
    assert.equal(h.calls.findManyArgs.length, 0);
  });

  void it('SYNC-05: /products/search & /:id/related melindungi limit NaN/negatif/over-max dan search > 100 char', async () => {
    const h = createHarness();

    await h.controller.search('headphone', 'abc');
    assert.equal(h.calls.findManyArgs[0].take, 10);

    await h.controller.search('headphone', '-5');
    assert.equal(h.calls.findManyArgs[1].take, 10);

    await h.controller.search('headphone', '999');
    assert.equal(h.calls.findManyArgs[2].take, 50);

    await assert.rejects(
      () => h.controller.search('x'.repeat(101), '10'),
      BadRequestAppException,
    );

    h.setFindUniqueResult({ categoryId: 'cat_1', isActive: true, deletedAt: null });
    await h.controller.getRelated('prod_1', 'invalid');
    assert.equal(h.calls.findManyArgs[3].take, 8);
  });

  void it('SYNC-06: Vendor filter gabungan (status=ACTIVE&hasDiscount=true) & hasDiscount=false menghitung meta.total akurat via count({ where })', async () => {
    const h = createHarness();
    h.setCountResult(4);

    const vendorCtx = {
      id: 'v1',
      tenant_permissions: { shp_vendor_1: ['product:read'] },
    };

    const resCombined = await h.service.findAll(
      { shopId: 'shp_vendor_1', status: 'ACTIVE', hasDiscount: true, page: 1, limit: 10 } as any,
      vendorCtx,
    );
    assert.equal(resCombined.meta.total, 4);
    // 1x promoCount + 1x exact count({ where })
    assert.equal(h.calls.countArgs.length, 2);

    h.setCountResult(6);
    const resNormal = await h.service.findAll(
      { shopId: 'shp_vendor_1', hasDiscount: false, page: 1, limit: 10 } as any,
      vendorCtx,
    );
    assert.equal(resNormal.meta.total, 6);
    assert.equal(h.calls.countArgs.length, 4);
  });

  void it('SYNC-06 (Admin Fix): GET /admin/products/discounts mengembalikan format standar { data: MappedProduct[], meta } + deletedAt: null + guard limit', async () => {
    const h = createHarness();
    h.setCountResult(1);

    const res = await h.adminController.getDiscountedProducts('abc', '999', '  headphone  ');

    assert.equal(h.calls.findManyArgs[0].where.deletedAt, null);
    assert.equal(h.calls.findManyArgs[0].where.isActive, true);
    assert.equal(h.calls.findManyArgs[0].include.category, true);
    assert.equal(h.calls.findManyArgs[0].take, 100);
    assert.equal(h.calls.findManyArgs[0].skip, 0);

    assert.ok(Array.isArray(res.data));
    assert.equal(res.data[0].finalPrice, 800_000);
    assert.equal(res.data[0].basePrice, 1_000_000);
    assert.equal(res.data[0].category.name, 'Headphone');
    assert.deepEqual(res.meta, {
      total: 1,
      page: 1,
      limit: 100,
      totalPages: 1,
    });
  });

  void it('HARDEN-BE-02: FindProductsDto menolak float page/limit, overflow page/maxPrice, dan menangani string kosong serta inStock secara konsisten', async () => {
    const floatDto = plainToInstance(FindProductsDto, { page: '1.5', limit: '10.5' });
    const floatErrors = await validate(floatDto);
    const floatProps = floatErrors.map((e) => e.property).sort();
    assert.deepEqual(floatProps, ['limit', 'page']);

    const overflowDto = plainToInstance(FindProductsDto, {
      page: '999999',
      maxPrice: '2000000000',
      sortBy: 'invalid_random_col',
    });
    const overflowErrors = await validate(overflowDto);
    const overflowProps = overflowErrors.map((e) => e.property).sort();
    assert.deepEqual(overflowProps, ['maxPrice', 'page', 'sortBy']);

    const emptyDto = plainToInstance(FindProductsDto, {
      page: '',
      limit: '',
      minPrice: '',
      maxPrice: '',
      minRating: '',
      sort: '',
      status: '',
      inStock: 'abc',
    });
    const emptyErrors = await validate(emptyDto);
    assert.equal(emptyErrors.length, 0);
    assert.equal(emptyDto.page, 1);
    assert.equal(emptyDto.limit, 20);
    assert.equal(emptyDto.minPrice, undefined);
    assert.equal(emptyDto.maxPrice, undefined);
    assert.equal(emptyDto.minRating, undefined);
    assert.equal(emptyDto.inStock, undefined);
  });

  void it('AUDIT-02: harga DTO membaca ceiling env saat validasi dan membatasi priceOffset varian', async () => {
    const originalCeiling = process.env.MAX_CATALOG_PRICE;
    process.env.MAX_CATALOG_PRICE = '50000000';
    try {
      const tooExpensiveFilter = await validate(
        plainToInstance(FindProductsDto, {
          minPrice: '60000000',
          maxPrice: '60000000',
        }),
      );
      assert.deepEqual(
        tooExpensiveFilter.map((error) => error.property).sort(),
        ['maxPrice', 'minPrice'],
      );

      const tooExpensiveVariant = await validate(
        plainToInstance(VariantDto, { stock: 5, priceOffset: 60000000 }),
      );
      assert.ok(tooExpensiveVariant.some((error) => error.property === 'priceOffset'));
      const tooCheapVariant = await validate(
        plainToInstance(VariantDto, { stock: 5, priceOffset: -60000000 }),
      );
      assert.ok(tooCheapVariant.some((error) => error.property === 'priceOffset'));

      const tooExpensiveProduct = await validate(
        plainToInstance(CreateProductDto, {
          name: 'Product',
          slug: 'product',
          description: 'Description',
          price: 60000000,
          categoryId: 'category_1',
          shopId: 'shop_1',
        }),
      );
      assert.ok(tooExpensiveProduct.some((error) => error.property === 'price'));

      const tooExpensiveUpdate = await validate(
        plainToInstance(UpdateProductDto, { price: 60000000 }),
      );
      assert.ok(tooExpensiveUpdate.some((error) => error.property === 'price'));
    } finally {
      if (originalCeiling === undefined) delete process.env.MAX_CATALOG_PRICE;
      else process.env.MAX_CATALOG_PRICE = originalCeiling;
    }
  });

  void it('HARDEN-BE-04: search() autocomplete tidak meng-include variants, hanya ambil 1 thumbnail utama, dan mengurutkan secara deterministik', async () => {
    const h = createHarness();
    h.setFindManyResult([createSampleProduct({ variants: undefined })]);

    const results = await h.service.search('headphone', 5);

    const queryArg = h.calls.findManyArgs[0];
    assert.equal(queryArg.take, 5);
    assert.equal(queryArg.include.variants, undefined);
    assert.equal(queryArg.include.images.take, 1);
    assert.deepEqual(queryArg.include.images.orderBy, { createdAt: 'asc' });
    assert.deepEqual(queryArg.orderBy, [
      { totalSold: 'desc' },
      { ratingScore: 'desc' },
      { createdAt: 'desc' },
    ]);
    // Kontrak JSON tetap kompatibel (`variants: []`)
    assert.deepEqual(results[0].variants, []);
  });
});
