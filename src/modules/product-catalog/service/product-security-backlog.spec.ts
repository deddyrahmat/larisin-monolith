import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { ActorContext } from '../../../core/decorators/current-actor.decorator.js';
import {
  BadRequestAppException,
  ConflictAppException,
  ForbiddenAppException,
  NotFoundAppException,
} from '../../../core/exceptions/app.exception.js';
import { FileGatewayModule } from '../../../core/infrastructure/file-gateway/file-gateway.module.js';
import {
  SAFE_BANNER_CLICK_URL_REGEX,
  computeVariantUpdatePlan,
  resolveVerifiedMutationShopId,
} from '../domain/catalog-query.policy.js';
import { ProductMediaController } from '../controller/product-media.controller.js';
import { BannersController } from '../controller/banner.controller.js';
import { ProductCatalogController } from '../controller/product-catalog.controller.js';
import { BannersService } from './banner.service.js';
import { CategoriesService } from './category.service.js';
import { ProductCatalogService } from './product-catalog.service.js';
import { ProductEventListener } from './product-event.listener.js';
import { ProductContractImpl } from '../contract/product-contract.impl.js';
import { AdminProductsController } from '../controller/admin-product.controller.js';
import { ShopActivityAuditListener } from '../../vendor/service/shop-activity-audit.listener.js';

function makeActor(overrides: Partial<ActorContext> = {}): ActorContext {
  return {
    userId: 'usr_vendor_01',
    name: 'Vendor Owner',
    email: 'owner@toko.id',
    roleName: 'VENDOR_OWNER',
    tenantPermissions: {
      shop_alpha: ['product:create', 'product:update', 'product:delete'],
    },
    ...overrides,
  };
}

void describe('Product Catalog Security Backlog (P0 & P1)', () => {
  void describe('P0-1: ProductMediaController Auth, Ownership, Path Traversal & Rate Limiter', () => {
    void it('rejects path-traversal productId before hitting database or uploader', async () => {
      let dbCalled = false;
      const controller = new ProductMediaController(
        { uploadWithPolicy: async () => ({}) } as any,
        { enforce: () => undefined } as any,
        {
          product: {
            findUnique: async () => {
              dbCalled = true;
              return null;
            },
          },
        } as any,
      );

      await assert.rejects(
        () => controller.uploadImage('../users/victim', makeActor(), {}),
        BadRequestAppException,
      );
      assert.equal(dbCalled, false);
    });

    void it('rejects cross-tenant upload and finance-only staff without product write permission', async () => {
      const controller = new ProductMediaController(
        { uploadWithPolicy: async () => ({}) } as any,
        { enforce: () => undefined } as any,
        {
          product: {
            findUnique: async () => ({
              id: 'prod_12345678',
              shopId: 'shop_beta',
              deletedAt: null,
            }),
          },
        } as any,
      );

      // Owner of shop_alpha attempting upload on shop_beta product
      await assert.rejects(
        () => controller.uploadImage('prod_12345678', makeActor(), {}),
        ForbiddenAppException,
      );

      // Finance staff of shop_beta has no product:create / product:update
      const financeActor = makeActor({
        roleName: 'VENDOR_STAFF',
        tenantPermissions: { shop_beta: ['finance:read', 'order:read'] },
      });
      await assert.rejects(
        () => controller.uploadImage('prod_12345678', financeActor, {}),
        ForbiddenAppException,
      );
    });

    void it('enforces rate limiter and delegates to uploadWithPolicy on owned product', async () => {
      let rateLimitedUser: string | null = null;
      let resolvedFolder: string | null = null;

      const controller = new ProductMediaController(
        {
          uploadWithPolicy: async (_req: any, folder: string, policy: any) => {
            resolvedFolder = folder;
            assert.equal(policy.tokenEnvKey, 'PRODUCT_FILE_GATEWAY_TOKEN');
            return {
              fileId: 'file_01',
              url: 'https://cdn.larisin.com/products/prod_12345678/images/a.webp',
              public_url: 'https://cdn.larisin.com/products/prod_12345678/images/a.webp',
            };
          },
        } as any,
        {
          enforce: async (userId: string) => {
            rateLimitedUser = userId;
          },
        } as any,
        {
          product: {
            findUnique: async () => ({
              id: 'prod_12345678',
              shopId: 'shop_alpha',
              deletedAt: null,
            }),
          },
        } as any,
      );

      const res = await controller.uploadImage('prod_12345678', makeActor(), {});
      assert.equal(rateLimitedUser, 'usr_vendor_01');
      assert.equal(resolvedFolder, 'products/prod_12345678/images');
      assert.equal(res.public_url, 'https://cdn.larisin.com/products/prod_12345678/images/a.webp');
    });

    void it('rejects completeVideoUpload with mismatched or traversal filePath', async () => {
      const controller = new ProductMediaController(
        { completeVideoUpload: async () => ({ ok: true }) } as any,
        { enforce: () => undefined } as any,
        {
          product: {
            findUnique: async () => ({
              id: 'prod_12345678',
              shopId: 'shop_alpha',
              deletedAt: null,
            }),
          },
        } as any,
      );

      await assert.rejects(
        () =>
          controller.completeVideoUpload(
            'prod_12345678',
            {
              uploadId: 'up_1',
              filePath: 'products/other_prod/videos/demo.mp4',
              originalName: 'demo.mp4',
              size: 1024,
              mimeType: 'video/mp4',
              parts: [],
            },
            makeActor(),
          ),
        BadRequestAppException,
      );
    });
  });

  void describe('P0-2 / P1-2 / P1-3 / P3-3: BannersController & BannersService Hardening', () => {
    void it('uploads banner via uploadWithPolicy + rate limiter and preserves public_url', async () => {
      let rateLimitedUser: string | null = null;
      let folderUsed: string | null = null;

      const controller = new BannersController(
        {} as any,
        {
          uploadWithPolicy: async (_req: any, folder: string, policy: any) => {
            folderUsed = folder;
            assert.equal(policy.context, 'promo-banner-mobile');
            return {
              fileId: 'bn_1',
              url: 'https://cdn.larisin.com/banners/mobile/hero.webp',
              public_url: 'https://cdn.larisin.com/banners/mobile/hero.webp',
            };
          },
        } as any,
        {
          enforce: async (userId: string) => {
            rateLimitedUser = userId;
          },
        } as any,
      );

      const adminActor = makeActor({
        userId: 'usr_admin_01',
        roleName: 'SUPER_ADMIN',
        tenantPermissions: undefined,
      });

      const res = await controller.uploadMedia({}, adminActor, 'mobile');
      assert.equal(rateLimitedUser, 'usr_admin_01');
      assert.equal(folderUsed, 'banners/mobile');
      assert.equal(res.target, 'mobile');
      assert.equal(res.recommendedAspectRatio, '2:1');
      assert.equal(res.public_url, 'https://cdn.larisin.com/banners/mobile/hero.webp');
    });

    void it('clamps invalid pagination params on admin findAll', async () => {
      let capturedArgs: any[] = [];
      const controller = new BannersController(
        {
          findAll: async (...args: any[]) => {
            capturedArgs = args;
            return { data: [], meta: {} };
          },
        } as any,
        {} as any,
        { enforce: () => undefined } as any,
      );

      await controller.findAll('abc', '99999', 'ACTIVE', 'flash');
      assert.deepEqual(capturedArgs, [1, 100, 'ACTIVE', 'flash']);
    });

    void it('maps explicit columns in BannersService.create without leaking unknown properties', async () => {
      let capturedPrismaData: Record<string, any> | undefined;

      const prismaMock = {
        $transaction: async (cb: (tx: any) => Promise<any>) =>
          cb({
            $executeRaw: async () => 1,
            banner: {
              findFirst: async () => null,
              create: async ({ data }: any) => {
                capturedPrismaData = data;
                return { id: 'bn_01', ...data };
              },
            },
          }),
      };

      const service = new BannersService(prismaMock as any);
      await service.create({
        title: 'Mega Sale 2026',
        imageUrl: 'https://cdn.larisin.com/banners/desktop/sale.webp',
        clickUrl: '/promo',
        description: 'legacy-unknown-column',
        maliciousField: true,
      } as any);

      assert.ok(capturedPrismaData);
      assert.equal(capturedPrismaData.title, 'Mega Sale 2026');
      assert.equal('description' in capturedPrismaData, false);
      assert.equal('maliciousField' in capturedPrismaData, false);
    });

    void it('validates clickUrl strictly against XSS and protocol-relative open redirects', () => {
      assert.equal(SAFE_BANNER_CLICK_URL_REGEX.test('/product/laptop-pro'), true);
      assert.equal(SAFE_BANNER_CLICK_URL_REGEX.test('/shop?category=laptop&hasDiscount=true'), true);
      assert.equal(SAFE_BANNER_CLICK_URL_REGEX.test('https://larisin.com/promo'), true);

      assert.equal(SAFE_BANNER_CLICK_URL_REGEX.test('javascript:alert(1)'), false);
      assert.equal(SAFE_BANNER_CLICK_URL_REGEX.test('data:text/html,<script>alert(1)</script>'), false);
      assert.equal(SAFE_BANNER_CLICK_URL_REGEX.test('//evil.example/phish'), false);
      assert.equal(SAFE_BANNER_CLICK_URL_REGEX.test('http://insecure.example/promo'), false);
    });
  });

  void describe('P0-4 & P1-1: Multi-Tenant Mutation ShopId & Status Mass-Assignment Guard', () => {
    void it('resolves shopId strictly from verified tenantPermissions and blocks Shop A/B confusion', () => {
      const multiShopActor = makeActor({
        tenantPermissions: {
          shop_a: ['product:update'],
          shop_b: ['finance:read'],
        },
      });

      assert.equal(
        resolveVerifiedMutationShopId(multiShopActor, 'shop_a', 'product:update'),
        'shop_a',
      );
      assert.equal(
        resolveVerifiedMutationShopId(multiShopActor, 'shop_b', 'product:update'),
        null,
      );
      assert.equal(
        resolveVerifiedMutationShopId(multiShopActor, undefined, 'product:update'),
        null,
      );
    });

    void it('ignores x-tenant-id / req.query.shopId / actor.userId fallback in ProductCatalogController', async () => {
      const controller = new ProductCatalogController({
        update: async () => ({ ok: true }),
      } as any);

      const actorWithoutAccess = makeActor({
        userId: 'usr_attacker',
        shopId: undefined,
        tenantPermissions: { shop_a: ['finance:read'] },
      });

      await assert.rejects(
        () =>
          controller.update(
            'prod_1',
            { name: 'Tampered' },
            actorWithoutAccess,
            {
              headers: { 'x-tenant-id': 'shop_a' },
              query: { shopId: 'shop_a' },
            },
          ),
        ForbiddenAppException,
      );
    });

    void it('P1-1: forwards only allow-listed isActive/status fields on PATCH /:id/status', async () => {
      let forwardedPayload: Record<string, any> | undefined;
      const controller = new ProductCatalogController({
        update: async (_id: string, payload: Record<string, any>) => {
          forwardedPayload = payload;
          return { ok: true };
        },
      } as any);

      await controller.updateStatus(
        'prod_1',
        {
          isActive: false,
          status: 'INACTIVE',
          price: 1000,
          discountPercent: 99,
        } as any,
        makeActor(),
        { headers: { 'x-shop-id': 'shop_alpha' } },
      );

      assert.deepEqual(forwardedPayload, { isActive: false, status: 'INACTIVE' });
    });
  });

  void describe('P1-4: CategoriesService Delete Guard, Slug Uniqueness & 3-Level Depth Cap', () => {
    void it('blocks category deletion when sub-categories or linked products exist', async () => {
      const eventEmitter = { emit: () => undefined } as any;

      const withChildrenService = new CategoriesService(
        {
          category: {
            findUnique: async () => ({ id: 'cat_root', name: 'Elektronik' }),
            count: async () => 2,
          },
          product: { count: async () => 0 },
        } as any,
        eventEmitter,
      );

      await assert.rejects(
        () => withChildrenService.remove('cat_root'),
        BadRequestAppException,
      );

      const withProductsService = new CategoriesService(
        {
          category: {
            findUnique: async () => ({ id: 'cat_leaf', name: 'Laptop Gaming' }),
            count: async () => 0,
          },
          product: { count: async () => 14 },
        } as any,
        eventEmitter,
      );

      await assert.rejects(
        () => withProductsService.remove('cat_leaf'),
        BadRequestAppException,
      );
    });

    void it('blocks duplicate slug (409) and enforces max 3-level hierarchy depth', async () => {
      const eventEmitter = { emit: () => undefined } as any;

      const duplicateSlugService = new CategoriesService(
        {
          category: {
            findUnique: async ({ where }: any) =>
              where.slug === 'laptop' ? { id: 'cat_1', slug: 'laptop' } : null,
          },
        } as any,
        eventEmitter,
      );

      await assert.rejects(
        () => duplicateSlugService.create({ name: 'Laptop Baru', slug: 'laptop' }),
        ConflictAppException,
      );

      const depthNodes: Record<string, { id: string; parentId: string | null }> = {
        cat_l1: { id: 'cat_l1', parentId: null },
        cat_l2: { id: 'cat_l2', parentId: 'cat_l1' },
        cat_l3: { id: 'cat_l3', parentId: 'cat_l2' },
      };

      const depthService = new CategoriesService(
        {
          category: {
            findUnique: async ({ where }: any) =>
              where.id ? (depthNodes[where.id] ?? null) : null,
          },
        } as any,
        eventEmitter,
      );

      await assert.rejects(
        () =>
          depthService.create({
            name: 'Too Deep Level 4',
            slug: 'too-deep-level-4',
            parentId: 'cat_l3',
          }),
        BadRequestAppException,
      );
    });
  });

  void describe('P1-5: Non-Destructive Variant Upsert & Category Update Persistence', () => {
    void it('preserves existing variant CUIDs, ignores cross-product IDs, and deletes only removed ones', () => {
      const plan = computeVariantUpdatePlan(
        [
          { id: 'var_keep_by_id', sku: 'SKU-1', name: 'Hitam - 8GB' },
          { id: 'var_keep_by_sku', sku: 'SKU-2', name: 'Silver - 8GB' },
          { id: 'var_removed', sku: 'SKU-OLD', name: 'Merah - 8GB' },
        ],
        [
          { id: 'var_keep_by_id', name: 'Hitam - 8GB Pro', stock: 10, priceOffset: 0, sku: 'SKU-1' },
          { name: 'Silver - 8GB', stock: 5, priceOffset: 50000, sku: 'SKU-2' },
          { id: 'var_from_other_product', name: 'Biru - 16GB', stock: 3, priceOffset: 100000, sku: 'SKU-NEW' },
        ],
      );

      assert.deepEqual(
        plan.toUpdate.map((u) => u.id),
        ['var_keep_by_id', 'var_keep_by_sku'],
      );
      assert.equal(plan.toCreate.length, 1);
      assert.equal(plan.toCreate[0].sku, 'SKU-NEW');
      assert.deepEqual(plan.idsToDelete, ['var_removed']);
    });

    void it('validates and persists categoryId change in ProductCatalogService.update', async () => {
      let capturedUpdateData: Record<string, any> | undefined;

      const prismaMock = {
        product: {
          findUnique: async () => ({
            id: 'prod_01',
            shopId: 'shop_alpha',
            categoryId: 'cat_old',
            name: 'Laptop A',
            price: 10000000,
            stock: 5,
            discountPercent: 0,
            isActive: true,
            deletedAt: null,
            images: [],
            variants: [{ id: 'var_1', sku: 'SKU-1', name: 'Hitam' }],
            category: { id: 'cat_old', name: 'Old' },
          }),
          update: async ({ data }: any) => {
            capturedUpdateData = data;
            return {
              id: 'prod_01',
              shopId: 'shop_alpha',
              categoryId: data.categoryId ?? 'cat_old',
              name: data.name ?? 'Laptop A',
              price: 10000000,
              stock: 5,
              discountPercent: 0,
              isActive: true,
              images: [],
              variants: [{ id: 'var_1', sku: 'SKU-1', name: 'Hitam' }],
              category: { id: 'cat_new', name: 'New' },
            };
          },
        },
        category: {
          findUnique: async ({ where }: any) =>
            where.id === 'cat_new' ? { id: 'cat_new' } : null,
        },
      };

      const service = new ProductCatalogService(
        prismaMock as any,
        { emit: () => undefined } as any,
        {} as any,
        { computeDiff: () => ({}), emit: () => undefined } as any,
      );

      await assert.rejects(
        () => service.update('prod_01', { categoryId: 'cat_missing' }, 'shop_alpha', 'VENDOR_OWNER'),
        NotFoundAppException,
      );

      await service.update(
        'prod_01',
        {
          categoryId: 'cat_new',
          variants: [{ id: 'var_1', name: 'Hitam', stock: 8, priceOffset: 0, sku: 'SKU-1' }],
        },
        'shop_alpha',
        'VENDOR_OWNER',
      );

      assert.ok(capturedUpdateData);
      assert.equal(capturedUpdateData.categoryId, 'cat_new');
      assert.equal(capturedUpdateData.variants.deleteMany, undefined);
      assert.equal(capturedUpdateData.variants.update[0].where.id, 'var_1');

      // Separation of Duties: staf Operasional Gudang (product:update tanpa promotion:manage)
      // ditolak mengubah discountPercent, tetapi tetap boleh mengubah stock.
      const warehouseActor = makeActor({
        roleName: 'VENDOR_STAFF',
        tenantPermissions: { shop_alpha: ['product:read', 'product:update'] },
      });
      await assert.rejects(
        () =>
          service.update(
            'prod_01',
            { discountPercent: 25 },
            'shop_alpha',
            'VENDOR_STAFF',
            warehouseActor,
          ),
        ForbiddenAppException,
      );

      // Mengubah stok saja tanpa mengubah discountPercent tetap diizinkan
      await service.update(
        'prod_01',
        { stock: 20, description: '<p>Aman</p><script>alert(1)</script>' },
        'shop_alpha',
        'VENDOR_STAFF',
        warehouseActor,
      );
      assert.equal(capturedUpdateData.stock, 20);
      assert.equal(capturedUpdateData.description, '<p>Aman</p>');
    });
  });

  void describe('P0-5 & P1-6: Atomic Stock Guard & FileGateway Strict Token Isolation', () => {
    void it('uses conditional stock >= quantity decrement for product and variant in ProductEventListener', async () => {
      const productCalls: any[] = [];
      const variantCalls: any[] = [];
      let cacheInvalidated = false;

      const listener = new ProductEventListener(
        {
          product: {
            updateMany: async (args: any) => {
              productCalls.push(args);
              return { count: 1 };
            },
          },
          productVariant: {
            updateMany: async (args: any) => {
              variantCalls.push(args);
              return { count: 1 };
            },
          },
        } as any,
        {
          invalidateCatalogCache: () => {
            cacheInvalidated = true;
          },
        } as any,
      );

      await listener.handleParentOrderCreated({
        parentOrderId: 'ord_01',
        subOrders: [
          {
            subOrderId: 'sub_01',
            items: [{ productId: 'prod_01', variantId: 'var_01', quantity: 2 }],
          },
        ],
      });

      assert.deepEqual(productCalls[0], {
        where: { id: 'prod_01', stock: { gte: 2 } },
        data: { stock: { decrement: 2 } },
      });
      assert.deepEqual(variantCalls[0], {
        where: { id: 'var_01', productId: 'prod_01', stock: { gte: 2 } },
        data: { stock: { decrement: 2 } },
      });
      assert.equal(cacheInvalidated, true);
    });

    void it('fails fast in FileGatewayModule.register when module token is missing despite other tokens set', () => {
      const dynamicModule = FileGatewayModule.register('BLOG_FILE_GATEWAY_TOKEN');
      const provider = (dynamicModule.providers || []).find(
        (p: any) => p && typeof p === 'object' && 'useFactory' in p,
      ) as any;

      assert.ok(provider);

      const mockConfig = {
        get: (key: string) => {
          if (key === 'FILE_GATEWAY_BASE_URL') return 'http://localhost:8001';
          if (key === 'CHAT_FILE_GATEWAY_TOKEN') return 'chat_secret_token';
          if (key === 'PRODUCT_FILE_GATEWAY_TOKEN') return 'product_secret_token';
          return undefined;
        },
      };

      assert.throws(
        () => provider.useFactory(mockConfig, {}),
        /BLOG_FILE_GATEWAY_TOKEN is missing/,
      );
    });

    void it('P0-5: reserveStockAtomic sorts deterministically, decrements variant+product atomically, and rolls back on failure', async () => {
      const updateOrder: string[] = [];
      let invalidated = 0;

      const prismaSuccessMock = {
        $transaction: async (cb: (tx: any) => Promise<any>) =>
          cb({
            productVariant: {
              updateMany: async ({ where }: any) => {
                updateOrder.push(`variant:${where.productId}:${where.id}:${where.stock.gte}`);
                return { count: 1 };
              },
            },
            product: {
              updateMany: async ({ where }: any) => {
                updateOrder.push(`product:${where.id}:${where.stock.gte}`);
                return { count: 1 };
              },
            },
          }),
      };

      const contract = new ProductContractImpl(
        prismaSuccessMock as any,
        { invalidateCatalogCache: () => { invalidated += 1; } } as any,
      );

      // Unsorted & duplicate items should be merged and sorted by productId
      const ok = await contract.reserveStockAtomic([
        { productId: 'prod_b', quantity: 1 },
        { productId: 'prod_a', variantId: 'var_1', quantity: 2 },
        { productId: 'prod_b', quantity: 2 },
      ]);

      assert.equal(ok.reserved, true);
      assert.deepEqual(updateOrder, [
        'variant:prod_a:var_1:2',
        'product:prod_a:2',
        'product:prod_b:3',
      ]);
      assert.equal(invalidated, 1);

      // Failure returns structured failedItem without invalidating cache
      const prismaFailMock = {
        $transaction: async (cb: (tx: any) => Promise<any>) =>
          cb({
            productVariant: { updateMany: async () => ({ count: 0 }) },
            product: {
              updateMany: async () => ({ count: 0 }),
              findFirst: async () => ({ id: 'prod_a' }),
            },
          }),
      };
      const failContract = new ProductContractImpl(prismaFailMock as any);
      const rejected = await failContract.reserveStockAtomic([
        { productId: 'prod_a', variantId: 'var_1', quantity: 99 },
      ]);
      assert.equal(rejected.reserved, false);
      assert.equal(rejected.failedItem?.reason, 'VARIANT_INSUFFICIENT_STOCK');
    });

    void it('P0-5: ProductEventListener skips double-decrement when payload.stockReserved is true', async () => {
      let productUpdateCalled = false;
      let cacheInvalidated = false;

      const listener = new ProductEventListener(
        {
          product: {
            updateMany: async () => {
              productUpdateCalled = true;
              return { count: 1 };
            },
          },
        } as any,
        {
          invalidateCatalogCache: () => {
            cacheInvalidated = true;
          },
        } as any,
      );

      await listener.handleParentOrderCreated({
        parentOrderId: 'ord_reserved_01',
        stockReserved: true,
        subOrders: [
          { subOrderId: 'sub_1', items: [{ productId: 'prod_1', quantity: 2 }] },
        ],
      });

      assert.equal(productUpdateCalled, false);
      assert.equal(cacheInvalidated, true);
    });
  });

  void describe('P2-1, P2-5 & P2-7: Audit Payload Keys, Admin Product Moderation & ShopName Sync', () => {
    void it('P2-1 & P2-5: enforces strict tenant ownership on remove() and exposes dedicated admin takedown with canonical audit payload', async () => {
      const emittedAuditPayloads: any[] = [];
      let cacheInvalidated = 0;

      const prismaMock = {
        product: {
          findUnique: async () => ({
            id: 'prod_mod_1',
            shopId: 'shop_alpha',
            name: 'Produk Uji Moderasi',
            isActive: true,
            deletedAt: null,
            images: [],
            variants: [],
            category: null,
          }),
          update: async ({ data }: any) => ({
            id: 'prod_mod_1',
            shopId: 'shop_alpha',
            name: 'Produk Uji Moderasi',
            price: 100000,
            stock: 5,
            isActive: data.isActive ?? false,
            deletedAt: data.deletedAt ?? null,
            images: [],
            variants: [],
            category: null,
          }),
        },
      };

      const service = new ProductCatalogService(
        prismaMock as any,
        { emit: () => undefined } as any,
        {} as any,
        {
          computeDiff: () => ({}),
          emit: (payload: any) => emittedAuditPayloads.push(payload),
        } as any,
      );
      service.invalidateCatalogCache = () => {
        cacheInvalidated += 1;
      };

      // P2-5: Dead `isPlatformAdmin` bypass is gone — tenant remove() rejects non-owner even with SUPER_ADMIN role
      await assert.rejects(
        () => service.remove('prod_mod_1', 'shop_other', 'SUPER_ADMIN'),
        ForbiddenAppException,
      );

      // P2-5: AdminProductsController dedicated takedown succeeds and emits canonical P2-1 audit fields
      const adminController = new AdminProductsController(service);
      const adminActor = makeActor({
        userId: 'usr_super_admin',
        name: 'Super Admin',
        email: 'admin@larisin.com',
        roleName: 'SUPER_ADMIN',
        tenantPermissions: undefined,
      });

      const takedownRes = await adminController.takedownProduct(
        'prod_mod_1',
        adminActor,
        { reason: 'Barang terlarang' },
      );

      assert.equal(takedownRes.id, 'prod_mod_1');
      assert.equal(cacheInvalidated, 1);
      assert.equal(emittedAuditPayloads.length, 1);
      assert.equal(emittedAuditPayloads[0].action, 'PRODUCT_ADMIN_TAKEDOWN');
      assert.equal(emittedAuditPayloads[0].targetType, 'PRODUCT');
      assert.equal(emittedAuditPayloads[0].targetLabel, 'Produk Uji Moderasi');
      assert.equal(emittedAuditPayloads[0].changes.after.isActive, false);
      assert.equal(emittedAuditPayloads[0].changes.after.moderationReason, 'Barang terlarang');
    });

    void it('P2-1: ShopActivityAuditListener persists canonical targetLabel/changes and safely falls back to legacy targetName/diff', async () => {
      const persistedRows: any[] = [];
      const listener = new ShopActivityAuditListener({
        shopActivityLog: {
          create: async ({ data }: any) => {
            persistedRows.push(data);
            return data;
          },
        },
      } as any);

      await listener.handleActivityLogged({
        shopId: 'shop_alpha',
        actor: makeActor(),
        category: 'PRODUCT',
        action: 'PRODUCT_UPDATED',
        targetType: 'PRODUCT',
        targetId: 'prod_1',
        targetName: 'Legacy Label',
        diff: { before: { price: 100 }, after: { price: 200 } },
      });

      assert.equal(persistedRows[0].targetType, 'PRODUCT');
      assert.equal(persistedRows[0].targetLabel, 'Legacy Label');
      assert.deepEqual(persistedRows[0].changes, {
        before: { price: 100 },
        after: { price: 200 },
      });
    });

    void it('P2-7: ProductEventListener syncs denormalized shopName on vendor.shop.updated and invalidates cache', async () => {
      let updateArgs: any;
      let cacheInvalidated = false;

      const listener = new ProductEventListener(
        {
          product: {
            updateMany: async (args: any) => {
              updateArgs = args;
              return { count: 12 };
            },
          },
        } as any,
        {
          invalidateCatalogCache: () => {
            cacheInvalidated = true;
          },
        } as any,
      );

      await listener.handleVendorShopUpdated({
        shopId: 'shop_alpha',
        shopName: 'GadgetOn Official Store 2026',
      });

      assert.deepEqual(updateArgs, {
        where: { shopId: 'shop_alpha' },
        data: { shopName: 'GadgetOn Official Store 2026' },
      });
      assert.equal(cacheInvalidated, true);
    });
  });
});
