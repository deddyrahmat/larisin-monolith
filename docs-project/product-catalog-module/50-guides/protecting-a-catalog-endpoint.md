---
title: Protecting a Catalog Endpoint (Security Hardening Recipes)
module: product-catalog-module
doc_type: how-to
status: stable
owner: "@team-catalog"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/product-catalog/controller/product-media.controller.ts
  - src/modules/product-catalog/controller/product-catalog.controller.ts
  - src/modules/product-catalog/controller/banner.controller.ts
  - src/modules/product-catalog/service/product-catalog.service.ts
  - src/modules/product-catalog/dto/product.dto.ts
  - src/modules/product-catalog/dto/banner.dto.ts
  - src/core/guards/permissions.guard.ts
  - src/core/guards/require-permissions.decorator.ts
  - src/core/auth/portal-policy.ts
  - src/core/decorators/current-actor.decorator.ts
  - src/core/infrastructure/file-gateway/file-uploader.service.ts
  - src/core/infrastructure/file-gateway/media-upload-rate-limiter.service.ts
  - src/core/validators/safe-storage-url.validator.ts
---

# Protecting a Catalog Endpoint (Security Hardening Recipes)

Panduan praktis ini berisi **5 resep TypeScript siap pakai (*copy-pasteable*)** untuk menutup kerentanan **P0** dan **P1** yang terverifikasi pada `ProductCatalogModule`. Gunakan resep-resep ini saat memperbaiki temuan audit maupun saat membangun endpoint katalog baru.

---

## Resep 1: Mengamankan 3 Route `ProductMediaController` (Mitigasi P0-1)

Saat ini `src/modules/product-catalog/controller/product-media.controller.ts` sama sekali tidak memiliki guard, ownership check, validasi `:productId`, magic-byte check, maupun `MediaUploadRateLimiter`.

### Pola Implementasi Aman

```typescript
import {
  Controller,
  Post,
  Param,
  Req,
  Body,
  UseGuards,
} from '@nestjs/common';
import { FileUploaderService } from '../../../core/infrastructure/file-gateway/file-uploader.service.js';
import { MediaUploadRateLimiter } from '../../../core/infrastructure/file-gateway/media-upload-rate-limiter.service.js';
import {
  BadRequestAppException,
  ForbiddenAppException,
  NotFoundAppException,
} from '../../../core/exceptions/app.exception.js';
import { ErrorCode } from '../../../core/exceptions/error-codes.js';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard.js';
import { PermissionsGuard } from '../../../core/guards/permissions.guard.js';
import { RequirePermissions } from '../../../core/guards/require-permissions.decorator.js';
import { CurrentActor } from '../../../core/decorators/current-actor.decorator.js';
import type { ActorContext } from '../../../core/decorators/current-actor.decorator.js';
import { ProductPrismaService } from '../repository/product-prisma.service.js';

const SAFE_PRODUCT_ID_REGEX = /^[a-zA-Z0-9_-]{8,64}$/;
const PRODUCT_IMAGE_POLICY = {
  context: 'product-image',
  allowedMimeTypes: ['image/jpeg', 'image/png', 'image/webp', 'image/avif'] as const,
  maxFileSizeBytes: 5 * 1024 * 1024, // 5 MB
  maxDimensionPx: 4096,
  tokenEnvKey: 'VENDOR_FILE_GATEWAY_TOKEN' as const, // metadata policy; adapter memakai PRODUCT_FILE_GATEWAY_TOKEN dari module
};

@Controller('products/:productId/media')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class ProductMediaController {
  constructor(
    private readonly uploaderService: FileUploaderService,
    private readonly uploadRateLimiter: MediaUploadRateLimiter,
    private readonly prisma: ProductPrismaService,
  ) {}

  private async assertProductMediaAccess(
    productId: string,
    actor: ActorContext,
  ): Promise<void> {
    if (!SAFE_PRODUCT_ID_REGEX.test(productId)) {
      throw new BadRequestAppException(
        'Format productId tidak valid',
        ErrorCode.BAD_REQUEST,
        { productId },
      );
    }

    // Dukung 'new' / draft pre-upload hanya bila eksplisit diizinkan & terikat ke actor.shopId terverifikasi
    const product = await this.prisma.product.findUnique({
      where: { id: productId },
      select: { id: true, shopId: true, deletedAt: true },
    });

    if (!product || product.deletedAt) {
      throw new NotFoundAppException(
        'Produk tidak ditemukan',
        ErrorCode.PRODUCT_NOT_FOUND,
        { productId },
      );
    }

    const perms = product.shopId
      ? actor.tenantPermissions?.[product.shopId] ?? []
      : [];
    const canUpload =
      perms.includes('product:update') ||
      perms.includes('product:create') ||
      perms.includes('shop:manage');

    if (!canUpload) {
      throw new ForbiddenAppException(
        'Anda tidak berhak mengunggah media untuk produk toko lain',
        ErrorCode.FORBIDDEN,
        { productId, shopId: product.shopId },
      );
    }
  }

  @Post('image')
  @RequirePermissions({ action: 'product:update', isTenantSpecific: true })
  async uploadImage(
    @Param('productId') productId: string,
    @CurrentActor() actor: ActorContext,
    @Req() req: any,
  ) {
    await this.uploadRateLimiter.enforce(actor.userId);
    await this.assertProductMediaAccess(productId, actor);

    const targetFolder = `products/${productId}/images`;
    return this.uploaderService.uploadWithPolicy(
      req,
      targetFolder,
      PRODUCT_IMAGE_POLICY,
    );
  }

  @Post('video/initiate')
  @RequirePermissions({ action: 'product:update', isTenantSpecific: true })
  async initiateVideoUpload(
    @Param('productId') productId: string,
    @CurrentActor() actor: ActorContext,
    @Body() body: { fileName: string; mimeType: string; fileSize: number },
  ) {
    await this.uploadRateLimiter.enforce(actor.userId);
    await this.assertProductMediaAccess(productId, actor);

    if (!body.fileName || !body.mimeType || !body.fileSize || body.fileSize > 50 * 1024 * 1024) {
      throw new BadRequestAppException(
        'fileName, mimeType, dan fileSize (maks 50MB) wajib diisi',
        ErrorCode.BAD_REQUEST,
      );
    }

    const targetFolder = `products/${productId}/videos`;
    return this.uploaderService.initiateVideoUpload(
      body.fileName,
      body.mimeType,
      body.fileSize,
      targetFolder,
    );
  }

  @Post('video/complete')
  @RequirePermissions({ action: 'product:update', isTenantSpecific: true })
  async completeVideoUpload(
    @Param('productId') productId: string,
    @CurrentActor() actor: ActorContext,
    @Body()
    body: {
      uploadId: string;
      filePath: string;
      originalName: string;
      size: number;
      mimeType: string;
      parts: any[];
    },
  ) {
    await this.uploadRateLimiter.enforce(actor.userId);
    await this.assertProductMediaAccess(productId, actor);

    if (!body.filePath?.startsWith(`products/${productId}/videos/`)) {
      throw new ForbiddenAppException(
        'filePath tidak cocok dengan folder video produk ini',
        ErrorCode.FORBIDDEN,
      );
    }

    return this.uploaderService.completeVideoUpload(
      body.uploadId,
      body.filePath,
      body.originalName,
      body.size,
      body.mimeType,
      body.parts,
    );
  }
}
```

---

## Resep 2: Menghentikan `X-Shop-Id` Header Spoofing & Multi-Tenant Shop A/B Confusion (Mitigasi P0-3 & P0-4)

Jangan pernah menyalin `req.headers['x-shop-id']`, `req.headers['x-tenant-id']`, atau `req.query.shopId` langsung sebagai `userContext.shopId` tanpa memverifikasinya terhadap klaim JWT bertanda tangan (`actor.tenantPermissions`).

### Helper Resolusi Shop Terverifikasi

```typescript
import { ForbiddenAppException } from '../../../core/exceptions/app.exception.js';
import { ErrorCode } from '../../../core/exceptions/error-codes.js';
import type { ActorContext } from '../../../core/decorators/current-actor.decorator.js';

/**
 * Untuk jalur BACA (GET /products*): hanya akui kepemilikan toko jika shopId
 * benar-benar ada di dalam klaim JWT tenant_permissions milik user.
 */
export function hasVerifiedShopReadAccess(
  tenantPermissions: Record<string, string[]> | undefined,
  targetShopId?: string | null,
): boolean {
  if (!tenantPermissions || !targetShopId) return false;
  const perms = tenantPermissions[targetShopId];
  return Array.isArray(perms) && (
    perms.includes('product:read') ||
    perms.includes('product:update') ||
    perms.includes('shop:manage')
  );
}

/**
 * Untuk jalur MUTASI (POST/PATCH/DELETE /products*): pastikan shopId target
 * dimiliki oleh actor dengan izin aksi spesifik (anti Shop A/B confusion).
 */
export function resolveVerifiedMutationShopId(
  actor: ActorContext,
  requestedShopId: string | undefined,
  requiredAction: 'product:create' | 'product:update' | 'product:delete',
): string {
  const tenantMap = actor.tenantPermissions ?? {};
  const candidateShopId =
    requestedShopId ||
    (Object.keys(tenantMap).length === 1 ? Object.keys(tenantMap)[0] : undefined);

  if (!candidateShopId) {
    throw new ForbiddenAppException(
      'Konteks toko (shopId) wajib ditentukan secara eksplisit',
      ErrorCode.SHOP_ACCESS_DENIED,
    );
  }

  const perms = tenantMap[candidateShopId] ?? [];
  const [domain] = requiredAction.split(':');
  const allowed =
    perms.includes(requiredAction) ||
    perms.includes(`${domain}:manage`) ||
    perms.includes('shop:manage');

  if (!allowed) {
    throw new ForbiddenAppException(
      `Akses ditolak: izin "${requiredAction}" tidak tersedia untuk toko ${candidateShopId}`,
      ErrorCode.INSUFFICIENT_PERMISSION,
      { shopId: candidateShopId, requiredAction },
    );
  }

  return candidateShopId;
}
```

> [!IMPORTANT]
> Di `ProductCatalogController` untuk `GET /products`, `GET /products/by-slug/:slug`, dan `GET /products/:id`, kirim `{ tenant_permissions: req.user?.tenant_permissions }` saja ke `ProductCatalogService` — **hapus total** pembacaan `req.headers?.['x-shop-id']` dan `req.headers?.['x-tenant-id']`.

---

## Resep 3: Menutup Celah Platform Admin Banner Takeover (Mitigasi P0-2)

Tambahkan flag `isGlobalOnly?: boolean` pada `PermissionRequirement` (`src/core/guards/require-permissions.decorator.ts`) dan tegakkan di `PermissionsGuard` (`src/core/guards/permissions.guard.ts`), lalu gunakan pada seluruh route `/admin/banners*` (dan pertimbangkan namespace izin `banner:read` / `banner:manage`).

### 1. Perbarui `PermissionRequirement` & `PermissionsGuard`

```typescript
// src/core/guards/require-permissions.decorator.ts
export interface PermissionRequirement {
  action: string;
  isTenantSpecific?: boolean;
  isGlobalOnly?: boolean; // Blokir seluruh vendor & nonaktifkan fallback tenant_permissions
}
```

```typescript
// Di dalam PermissionsGuard.checkPermission() — src/core/guards/permissions.guard.ts
const { action, isTenantSpecific, isGlobalOnly } = requirement;
const effectiveRole = user.primaryRole || (user as any).role || '';
const isPlatformStaff = isPlatformAdminOrStaff(effectiveRole, user.global_permissions);

// Strict Portal Segregation Arah 1: Admin Platform dilarang masuk route Seller Center
if (isTenantSpecific && isPlatformStaff) {
  return false;
}

// Strict Portal Segregation Arah 2: Vendor/Customer dilarang masuk route Admin Platform
if (isGlobalOnly) {
  if (!isPlatformStaff) {
    return false;
  }
  if (isSuperAdminRole(effectiveRole)) {
    return true;
  }
  const [domain] = action.split(':');
  return Boolean(
    user.global_permissions?.includes(action) ||
      (domain &&
        (user.global_permissions?.includes(`${domain}:manage`) ||
          user.global_permissions?.includes(`${domain}:manage_all`))),
  );
}
```

### 2. Terapkan pada `BannersController`

```typescript
@Post(['admin/banners', 'api/admin/banners'])
@UseGuards(JwtAuthGuard, PermissionsGuard)
@RequirePermissions({ action: 'promotion:manage', isGlobalOnly: true })
// Opsional jangka panjang: migrasi nama izin global ke 'banner:manage'
async create(@Body() createBannerDto: CreateBannerDto) {
  return this.bannersService.create(createBannerDto);
}
```

---

## Resep 4: Mengganti Inline Body `PATCH /products/:id/status` dengan `UpdateProductStatusDto` (Mitigasi P1-1)

Jangan pernah menggunakan inline object type pada `@Body()` karena `ValidationPipe({ whitelist: true })` tidak memiliki metadata class `class-validator` untuk melakukan stripping field.

```typescript
// src/modules/product-catalog/dto/product.dto.ts
import { IsBoolean, IsIn, IsOptional, IsString } from 'class-validator';
import { Transform } from 'class-transformer';

export class UpdateProductStatusDto {
  @IsOptional()
  @Transform(({ value }) => {
    if (value === 'true' || value === true) return true;
    if (value === 'false' || value === false) return false;
    return value;
  })
  @IsBoolean()
  isActive?: boolean;

  @IsOptional()
  @IsIn(['ACTIVE', 'INACTIVE'])
  status?: 'ACTIVE' | 'INACTIVE';

  @IsOptional()
  @IsString()
  shopId?: string;
}
```

```typescript
// src/modules/product-catalog/controller/product-catalog.controller.ts
@Patch(':id/status')
@UseGuards(JwtAuthGuard, PermissionsGuard)
@RequirePermissions({ action: 'product:update', isTenantSpecific: true })
async updateStatus(
  @Param('id') id: string,
  @Body() dto: UpdateProductStatusDto,
  @CurrentActor() actor: ActorContext,
) {
  const verifiedShopId = resolveVerifiedMutationShopId(
    actor,
    dto.shopId,
    'product:update',
  );
  // Teruskan HANYA field status (anti mass-assignment)
  return this.productsService.update(
    id,
    { isActive: dto.isActive, status: dto.status },
    verifiedShopId,
    actor.roleName,
    actor,
  );
}
```

---

## Resep 5: Validasi `@IsSafeStorageUrl()` untuk Gambar Produk & URL Banner (Mitigasi P1-3)

Larisin sudah menyediakan validator bawaan `@IsSafeStorageUrl()` di `src/core/validators/safe-storage-url.validator.ts` yang memblokir `javascript:`, `vbscript:`, `data:`, `file:`, path traversal `..`, dan origin di luar allowlist CDN/File Gateway.

```typescript
// src/modules/product-catalog/dto/product.dto.ts
import { IsSafeStorageUrl } from '../../../core/validators/safe-storage-url.validator.js';

export class CreateProductDto {
  // ...field lainnya...

  @IsOptional()
  @Transform(({ value }) => (Array.isArray(value) ? value : value ? [value] : []))
  @IsArray()
  @IsString({ each: true })
  @IsSafeStorageUrl({ each: true })
  images?: string[];
}
```

```typescript
// src/modules/product-catalog/dto/banner.dto.ts
import { Matches } from 'class-validator';
import { IsSafeStorageUrl } from '../../../core/validators/safe-storage-url.validator.js';

export class CreateBannerDto {
  // ...field lainnya...

  @IsString()
  @IsSafeStorageUrl()
  imageUrl!: string;

  @IsOptional()
  @IsString()
  @IsSafeStorageUrl()
  mobileImageUrl?: string;

  /**
   * Hanya izinkan path internal storefront ('/...') atau URL HTTPS valid.
   * Menolak 'javascript:', 'data:', dan skema berbahaya lainnya.
   */
  @IsString()
  @Matches(/^(?:\/(?!\/)[^\s]*|https:\/\/[^\s]+)$/, {
    message: 'clickUrl harus berupa path internal (mis. /shop?category=...) atau URL https:// yang valid',
  })
  clickUrl!: string;
}
```

## Dokumen Terkait

- [Permission Catalog & Endpoint Protection Matrix](../40-security/permission-catalog.md)
- [Security Controls & Technical Debt Backlog](../40-security/security-controls.md)
- [Common Pitfalls](./common-pitfalls.md)
- [Testing Guide](./testing.md)
