---
title: Testing Guide & QA Security Acceptance Matrix
module: product-catalog-module
doc_type: how-to
status: stable
owner: "@team-catalog"
last_reviewed: 2026-12-05
source_of_truth:
  - package.json
  - src/core/security/api-rate-limit.guard.spec.ts
  - src/core/infrastructure/file-gateway/media-upload-rate-limiter.service.spec.ts
  - src/modules/product-catalog/domain/banner-sequence.policy.spec.ts
  - src/modules/product-catalog/domain/catalog-query.policy.spec.ts
  - src/modules/product-catalog/service/product-catalog-filter.spec.ts
  - src/modules/product-catalog/service/product-security-backlog.spec.ts
  - src/modules/product-catalog/presenter/product.presenter.ts
  - src/modules/product-catalog/service/product-catalog.service.ts
  - src/modules/product-catalog/service/banner.service.ts
  - src/modules/product-catalog/service/category.service.ts
  - src/modules/product-catalog/controller/product-catalog.controller.ts
  - src/modules/product-catalog/controller/product-media.controller.ts
  - src/modules/product-catalog/controller/banner.controller.ts
---

# Testing Guide & QA Security Acceptance Matrix

Dokumen ini menyajikan status pengujian otomatis `ProductCatalogModule` yang terverifikasi kode, perintah eksekusi test runner & linter pada Bash maupun Windows PowerShell, **2 template Unit Test referensi (Arrange-Act-Assert)** menggunakan `node:test`, serta **16-Case QA & Security Acceptance Matrix (`CAT-01` s.d. `CAT-16`)**.

## Status Pengujian Aktual

> [!NOTE] Status Terverifikasi (2026-12-05 — `P3-4 FIXED`)
> `larisin-monolith` menggunakan **Node.js built-in test runner (`node:test` + `node:assert/strict`)** yang dijalankan melalui `tsx --test` (bukan Jest). Per `2026-12-05`, terdapat **4 berkas `*.spec.ts` aktif di `src/modules/product-catalog/` (68 unit tests)** ditambah **1 berkas terkait upload media (`media-upload-rate-limiter.service.spec.ts`, 4 unit tests)** — total **72 / 72 tests PASS**, bersama **`pnpm run typecheck` (0 error)** dan **`pnpm run lint` (`oxlint --type-aware`, 0 error pada 285 file)**:
> - `src/modules/product-catalog/domain/catalog-query.policy.spec.ts` — **24 tests** (cache key anti-collision, strict RBAC sovereignty, price ceiling, sort priority, safe int parser, & HTML sanitizer)
> - `src/modules/product-catalog/service/product-security-backlog.spec.ts` — **22 tests** (P0-1..P0-5, P1-1..P1-6, P2-1..P2-7 regression coverage)
> - `src/modules/product-catalog/service/product-catalog-filter.spec.ts` — **13 tests** (multi-filter `FindProductsDto`, 3-level category expansion, autocomplete optimization, & `getRelated` draft guard)
> - `src/modules/product-catalog/domain/banner-sequence.policy.spec.ts` — **9 tests** (atomic banner sequence reorder & boundary validation `P2-4`)
> - `src/core/infrastructure/file-gateway/media-upload-rate-limiter.service.spec.ts` — **4 tests** (Redis/fallback rate limiter upload media)

## Perintah Menjalankan Test, Typecheck & Lint

### Bash (Linux / macOS / Git Bash)

```bash
# Jalankan unit test spesifik dengan tsx + node:test
npx tsx --test src/modules/product-catalog/**/*.spec.ts

# Jalankan typecheck TypeScript tanpa emit
pnpm run typecheck

# Jalankan static analysis linter (oxlint type-aware)
pnpm run lint
```

### Windows PowerShell

```powershell
# Jalankan unit test spesifik (gunakan npx.cmd di PowerShell)
npx.cmd tsx --test src/modules/product-catalog/presenter/product.presenter.spec.ts

# Jalankan seluruh spec di product-catalog setelah file dibuat
Get-ChildItem -Path src/modules/product-catalog -Recurse -Filter "*.spec.ts" | ForEach-Object { npx.cmd tsx --test $_.FullName }

# Typecheck & oxlint
pnpm run typecheck
pnpm run lint
```

---

## Template 1: Unit Test `toPublicProduct()` & `isProductPurchasable()`

Simpan sebagai `src/modules/product-catalog/presenter/product.presenter.spec.ts`. Template ini menguji pure functions di `src/modules/product-catalog/presenter/product.presenter.ts` tanpa memerlukan koneksi database atau NestJS DI container.

```typescript
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  toPublicProduct,
  isProductPurchasable,
  PRODUCT_IMAGE_PLACEHOLDER,
} from './product.presenter.js';

void describe('ProductPresenter (toPublicProduct & isProductPurchasable)', () => {
  void it('menghitung finalPrice, badge Best Seller + Sale, dan imageUrl utama secara akurat', () => {
    // Arrange
    const rawProduct = {
      id: 'prd_001',
      name: 'Headphone Studio Pro',
      price: '1000000', // Simulasi Prisma Decimal ter-serialisasi
      discountPercent: 25,
      totalSold: 120,
      isActive: true,
      deletedAt: null,
      shopName: 'AudioPro Official',
      images: [{ url: 'https://cdn.larisin.com/products/prd_001/main.webp' }],
      variants: [{ id: 'var_1', name: 'Black', stock: 10 }],
    };

    // Act
    const result = toPublicProduct(rawProduct);

    // Assert
    assert.equal(result.basePrice, 1000000);
    assert.equal(result.finalPrice, 750000);
    assert.equal(result.discountPercent, 25);
    assert.equal(result.discountPercentage, 25);
    assert.equal(result.status, 'ACTIVE');
    assert.equal(result.shopName, 'AudioPro Official');
    assert.equal(result.imageUrl, 'https://cdn.larisin.com/products/prd_001/main.webp');
    assert.deepEqual(result.badges, ['Best Seller', 'Sale']);
    assert.equal(result.isFlashSale, true);
  });

  void it('menggunakan fallback placeholder, shopName "Toko", dan badge Hot untuk totalSold 50-99', () => {
    // Arrange
    const rawProduct = {
      id: 'prd_002',
      name: 'Kabel USB-C Braided',
      price: 55000,
      discountPercent: 0,
      totalSold: 75,
      isActive: false,
      deletedAt: null,
      shopName: '',
      images: [],
    };

    // Act
    const result = toPublicProduct(rawProduct, { isFlashSale: false });

    // Assert
    assert.equal(result.finalPrice, 55000);
    assert.equal(result.status, 'INACTIVE');
    assert.equal(result.shopName, 'Toko');
    assert.equal(result.imageUrl, PRODUCT_IMAGE_PLACEHOLDER);
    assert.deepEqual(result.badges, ['Hot']);
    assert.equal(result.isFlashSale, false);
    assert.deepEqual(result.variants, []);
  });

  void it('isProductPurchasable hanya bernilai true jika isActive=true dan deletedAt=null', () => {
    // Arrange & Act & Assert
    assert.equal(isProductPurchasable({ isActive: true, deletedAt: null }), true);
    assert.equal(isProductPurchasable({ isActive: false, deletedAt: null }), false);
    assert.equal(isProductPurchasable({ isActive: true, deletedAt: new Date() }), false);
    assert.equal(isProductPurchasable(null), false);
  });
});
```

---

## Template 2: Unit Test `BannersService` Sequence Collision & `ProductCatalogService` Vendor Sovereignty + Cache

Simpan sebagai `src/modules/product-catalog/service/catalog-and-banner.spec.ts`. Template ini menggunakan lightweight stub untuk `ProductPrismaService`, `EventEmitter2`, `VENDOR_CONTRACT`, dan `ShopAuditPublisher` agar berjalan dalam hitungan milidetik.

```typescript
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { BannersService } from './banner.service.js';
import { ProductCatalogService } from './product-catalog.service.js';
import {
  BadRequestAppException,
  NotFoundAppException,
} from '../../../core/exceptions/app.exception.js';

void describe('BannersService - Active Sequence Integrity', () => {
  void it('menolak pembuatan banner ACTIVE jika sequence sudah dipakai banner ACTIVE lain', async () => {
    // Arrange
    const prismaStub = {
      banner: {
        findFirst: async () => ({
          id: 'bnr_existing',
          title: 'Mega Gadget Fair 2026',
          sequence: 1,
        }),
        create: async () => {
          throw new Error('Tidak boleh dipanggil saat terjadi bentrok sequence');
        },
      },
    } as any;

    const service = new BannersService(prismaStub);

    // Act & Assert
    await assert.rejects(
      () =>
        service.create({
          title: 'Promo Kembar',
          imageUrl: 'https://cdn.larisin.com/banners/desktop/promo.webp',
          clickUrl: '/shop?category=elektronik-gadget',
          status: 'ACTIVE' as any,
          sequence: 1,
        }),
      (err: unknown) => {
        assert.ok(err instanceof BadRequestAppException);
        assert.match(err.message, /Urutan 1 sudah digunakan/);
        return true;
      },
    );
  });
});

void describe('ProductCatalogService - Vendor Sovereignty & Cache Isolation', () => {
  void it('mengembalikan 404 PRODUCT_NOT_FOUND saat publik mengakses produk isActive=false', async () => {
    // Arrange
    const prismaStub = {
      product: {
        findUnique: async () => ({
          id: 'prd_draft_1',
          slug: 'draft-laptop',
          shopId: 'shp_vendor_001',
          isActive: false,
          deletedAt: null,
          images: [],
          variants: [],
          category: null,
        }),
      },
    } as any;

    const service = new ProductCatalogService(
      prismaStub,
      { emit: () => true } as any,
      { getShopById: async () => null } as any,
      { emit: () => undefined, computeDiff: () => null } as any,
    );

    // Act & Assert (Publik / Customer bukan pemilik shp_vendor_001)
    await assert.rejects(
      () => service.findBySlug('draft-laptop', { role: 'CUSTOMER' }),
      (err: unknown) => {
        assert.ok(err instanceof NotFoundAppException);
        return true;
      },
    );

    // Act (Pemilik sah dengan klaim JWT tenant_permissions[shp_vendor_001])
    const ownerRes = await service.findBySlug('draft-laptop', {
      tenant_permissions: { shp_vendor_001: ['product:read'] },
    });

    // Assert
    assert.equal(ownerRes.id, 'prd_draft_1');
    assert.equal(ownerRes.status, 'INACTIVE');
  });

  void it('memisahkan hasil cache antara permintaan publik dan permintaan owner vendor pada shopId yang sama', async () => {
    // Arrange
    let findManyCalls = 0;
    const prismaStub = {
      product: {
        findMany: async ({ where }: any) => {
          findManyCalls += 1;
          return [
            {
              id: where.isActive === true ? 'prd_active' : 'prd_all',
              name: 'Sample',
              price: 100000,
              discountPercent: 0,
              totalSold: 0,
              isActive: where.isActive ?? false,
              images: [],
              variants: [],
            },
          ];
        },
        count: async () => 1,
        groupBy: async () => [{ isActive: true, _count: { _all: 1 } }],
      },
    } as any;

    const service = new ProductCatalogService(
      prismaStub,
      { emit: () => true } as any,
      { getShopById: async () => null } as any,
      { emit: () => undefined, computeDiff: () => null } as any,
    );

    // Act
    const publicRes = await service.findAll({ shopId: 'shp_vendor_001', page: 1, limit: 10 });
    const vendorRes = await service.findAll(
      { shopId: 'shp_vendor_001', page: 1, limit: 10 },
      { tenant_permissions: { shp_vendor_001: ['product:read'] } },
    );

    // Assert
    assert.equal(findManyCalls, 2);
    assert.equal(publicRes.meta.statusCounts, undefined);
    assert.ok(vendorRes.meta.statusCounts);
  });
});
```

---

## 16-Case QA & Security Acceptance Matrix (`CAT-01` s.d. `CAT-16`)

Gunakan matriks ini sebagai gerbang validasi (*release sign-off*) setiap kali mengubah kode `ProductCatalogModule`.

| Case ID | Kategori | Skenario Uji | Expected Result (Standar Target) | Status Kode Aktual (2026-12-05) |
| --- | --- | --- | --- | --- |
| **CAT-01** | Discovery | `GET /api/v1/products?category=elektronik-gadget` (parent slug) | Mengembalikan produk dari parent + hierarki anak 3 level (`L1 → L2 → L3`) | **PASS (`SYNC-03`)** |
| **CAT-02** | Pricing | Produk `price=1000000`, `discountPercent=20`, `totalSold=150` | `finalPrice=800000`, `badges=['Best Seller','Sale']`, `isFlashSale=true` | **PASS** |
| **CAT-03** | Sovereignty | Publik/Admin mengakses `GET /api/v1/products/by-slug/:slug` untuk produk `isActive=false` | `404 PRODUCT_NOT_FOUND` | **PASS** |
| **CAT-04** | **Security (P0-3)** | Akun `CUSTOMER` mengirim `GET /api/v1/products?shopId=shp_vendor_001` + header palsu `X-Shop-Id: shp_vendor_001` | Hanya melihat produk `ACTIVE`; `meta.statusCounts` tidak muncul | **PASS (`P0-3 / SYNC-01 FIXED`)** |
| **CAT-05** | **Security (P0-1)** | Request anonim (tanpa JWT) ke `POST /api/v1/products/prd_1/media/image` | Ditolak `401 UNAUTHORIZED` | **PASS (`P0-1 FIXED`)** |
| **CAT-06** | **Security (P0-2)** | Akun `Vendor Owner` (punya tenant `promotion:manage`) memanggil `POST /api/v1/admin/banners` atau `DELETE /api/v1/admin/banners/:id` | Ditolak `403 INSUFFICIENT_PERMISSION` | **PASS (`P0-2 FIXED`)** |
| **CAT-07** | Portal Segregation | Akun `SUPER_ADMIN` memanggil `POST /api/v1/products` atau `PATCH /api/v1/products/:id` | Ditolak `403 INSUFFICIENT_PERMISSION` oleh `PermissionsGuard` | **PASS** |
| **CAT-08** | **Security (P0-4)** | Staf Toko A mengirim `PATCH /api/v1/products/:idTokoB` dengan manipulasi `req.query.shopId` / tanpa header `X-Shop-Id` | Ditolak `403 FORBIDDEN` / `INSUFFICIENT_PERMISSION` | **PASS (`P0-4 FIXED`)** |
| **CAT-09** | **Security (P1-1)** | Vendor mengirim `{ "isActive": false, "price": 1000, "discountPercent": 99 }` ke `PATCH /api/v1/products/:id/status` | Field `price` & `discountPercent` di-strip; hanya `isActive` yang berubah | **PASS (`P1-1 FIXED`)** |
| **CAT-10** | Validation (P1-2) | Admin mengirim `POST /api/v1/admin/banners` dengan field opsional `description` | Field tak dikenal di-strip oleh `ValidationPipe` dan tersimpan sukses (bukan `500` Prisma crash) | **PASS (`P1-2 FIXED`)** |
| **CAT-11** | **Security (P1-3)** | Vendor/Admin mengirim `clickUrl: "javascript:alert(1)"` atau `images: ["https://evil.test/x.png"]` | Ditolak `400` oleh `@IsSafeStorageUrl()` / URL validator | **PASS (`P1-3 FIXED`)** |
| **CAT-12** | Inventory (P0-5) | 2 checkout konkuren membeli 3 unit masing-masing pada produk berstok 4 | 1 sukses (stok akhir 1), 1 ditolak `409 CONFLICT` — stok tidak pernah negatif & varian ikut berkurang | **PASS (`P0-5 FIXED`)** |
| **CAT-13** | Integrity (P1-4) | Admin memanggil `DELETE /api/v1/categories/:id` untuk kategori yang masih memiliki produk | Ditolak `400/409` (tidak melakukan cascade hard-delete produk) | **PASS (`P1-4 FIXED`)** |
| **CAT-14** | Update (P1-5) | Vendor memanggil `PATCH /api/v1/products/:id` untuk mengubah `categoryId` dan mengedit stok varian | `categoryId` berubah dan `ProductVariant.id` yang tidak dihapus tetap stabil | **PASS (`P1-5 FIXED`)** |
| **CAT-15** | Cache (P2-2) | Panggil `GET /api/v1/products?minRating=4` lalu `GET /api/v1/products?minRating=5` dalam 5 detik | Hasil kedua berbeda (tidak terkena cache hit dari `minRating=4`) | **PASS (`P2-2 / SYNC-02 FIXED`)** |
| **CAT-16** | Banner Reorder (`P2-4`) | Reorder atomik `PATCH /api/v1/admin/banners/:id/sequence` dengan 2 request admin konkuren | Serialized via `pg_advisory_xact_lock(735202601)`; out-of-bounds → `BANNER_SEQUENCE_OUT_OF_BOUNDS` | **PASS (`P2-4 FIXED`)** |

> [!NOTE] Status Verifikasi Matriks (`CAT-01` s.d. `CAT-16`)
> Seluruh 16 skenario di atas (**16 / 16 PASS**) telah terverifikasi pada implementasi aktual dan dilindungi regresi otomatis melalui 4 berkas unit test `src/modules/product-catalog/**/*.spec.ts` (68 tests) + `media-upload-rate-limiter.service.spec.ts` (4 tests). Untuk skenario **CAT-13** (`onDelete: Restrict`), pastikan migrasi Prisma (`prisma db push` / `migrate deploy`) telah dijalankan pada database target.

## Dokumen Terkait

- [Local Setup & Configuration](./local-setup-and-configuration.md)
- [Protecting a Catalog Endpoint](./protecting-a-catalog-endpoint.md)
- [Security Controls & Technical Debt Backlog](../40-security/security-controls.md)
- [Common Pitfalls](./common-pitfalls.md)
