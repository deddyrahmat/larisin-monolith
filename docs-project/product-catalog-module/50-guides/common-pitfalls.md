---
title: Common Pitfalls (12 Fatal Catalog, Inventory & Banner Engineering Traps)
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
  - src/modules/product-catalog/service/product-event.listener.ts
  - src/modules/product-catalog/service/banner.service.ts
  - src/modules/product-catalog/service/category.service.ts
  - src/modules/product-catalog/dto/banner.dto.ts
  - src/core/guards/permissions.guard.ts
  - src/prisma/product-catalog/schema.prisma
---

# Common Pitfalls (12 Fatal Catalog, Inventory & Banner Engineering Traps)

Dokumen ini merangkum **12 jebakan rekayasa paling fatal** di `ProductCatalogModule` beserta perbandingan langsung **SALAH (Bad)** vs **BENAR (Good)**. Setiap poin didasarkan pada perilaku aktual kode sumber agar developer tidak mengulangi atau memperparah bug yang sudah teridentifikasi.

---

## 1. Membiarkan `ProductMediaController` Tanpa Guard & Validasi Path

### SALAH (Bad)

```typescript
// Kode aktual di product-media.controller.ts: tanpa JWT, tanpa RBAC, tanpa ownership, tanpa magic-byte
@Controller('products/:productId/media')
export class ProductMediaController {
  @Post('image')
  async uploadImage(@Param('productId') productId: string, @Req() req: any) {
    return this.uploaderService.uploadImageFromRequest(req, `products/${productId}/images`);
  }
}
```

### BENAR (Good)

```typescript
@Controller('products/:productId/media')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class ProductMediaController {
  @Post('image')
  @RequirePermissions({ action: 'product:update', isTenantSpecific: true })
  async uploadImage(@Param('productId') productId: string, @CurrentActor() actor: ActorContext, @Req() req: any) {
    await this.uploadRateLimiter.enforce(actor.userId);
    await this.assertProductMediaAccess(productId, actor); // regex + cek product.shopId di actor.tenantPermissions
    return this.uploaderService.uploadWithPolicy(req, `products/${productId}/images`, PRODUCT_IMAGE_POLICY);
  }
}
```

---

## 2. Mempercayai Header `X-Shop-Id` / `X-Tenant-Id` untuk Menentukan `isOwnerVendor`

### SALAH (Bad)

```typescript
// Setiap Customer login dapat mengirim header X-Shop-Id: shp_vendor_001 untuk mengintip draft pesaing!
const userContext = {
  ...req.user,
  shopId: req.user?.shopId || (req.user && (req.headers?.['x-shop-id'] || req.headers?.['x-tenant-id'])),
};
```

### BENAR (Good)

```typescript
// Hanya percayai klaim JWT bertanda tangan (tenant_permissions)
const isOwnerVendor = Boolean(
  filters.shopId &&
    Array.isArray(req.user?.tenant_permissions?.[filters.shopId]) &&
    req.user.tenant_permissions[filters.shopId].includes('product:read'),
);
```

---

## 3. Memakai `@RequirePermissions({ action: 'promotion:manage' })` Tanpa `isGlobalOnly` pada `/admin/banners*`

### SALAH (Bad)

```typescript
// PermissionsGuard fallback ke Object.values(tenantPermissions) -> Vendor Owner bisa bajak Hero Banner!
@Post(['admin/banners', 'api/admin/banners'])
@UseGuards(JwtAuthGuard, PermissionsGuard)
@RequirePermissions({ action: 'promotion:manage' })
async create(@Body() dto: CreateBannerDto) { ... }
```

### BENAR (Good)

```typescript
// Tegakkan global-only check (isPlatformAdminOrStaff) & pertimbangkan permission khusus banner:manage
@Post('admin/banners')
@UseGuards(JwtAuthGuard, PermissionsGuard)
@RequirePermissions({ action: 'promotion:manage', isGlobalOnly: true })
async create(@Body() dto: CreateBannerDto) { ... }
```

---

## 4. Mengurangi Stok Secara Asinkron Tanpa `stock >= qty` & Mengabaikan `ProductVariant.stock`

### SALAH (Bad)

```typescript
// Kode aktual di product-event.listener.ts: stok bisa tembus negatif & stok varian tidak berkurang
await this.prisma.product.update({
  where: { id: item.productId },
  data: { stock: { decrement: item.quantity } },
});
```

### BENAR (Good)

```typescript
// Reservasi sinkron atomik pada PRODUCT_CONTRACT sebelum order disahkan
const updated = await tx.product.updateMany({
  where: { id: item.productId, isActive: true, deletedAt: null, stock: { gte: item.quantity } },
  data: { stock: { decrement: item.quantity } },
});
if (updated.count === 0) {
  throw new ConflictAppException('Stok produk tidak mencukupi', ErrorCode.CONFLICT);
}
// Jangan lupa updateMany bersyarat pada tx.productVariant bila variantId disertakan!
```

---

## 5. Menggunakan Inline Object Type pada `@Body()` di `PATCH /products/:id/status`

### SALAH (Bad)

```typescript
// ValidationPipe({ whitelist: true }) tidak dapat men-strip field liar tanpa class DTO!
@Patch(':id/status')
async updateStatus(@Body() body: { isActive?: boolean; status?: string; shopId?: string }) {
  return this.productsService.update(id, body as UpdateProductDto, vendorId, userRole, actor);
}
```

### BENAR (Good)

```typescript
// Gunakan class DTO dengan dekorator class-validator dan teruskan hanya field status
@Patch(':id/status')
async updateStatus(@Body() dto: UpdateProductStatusDto, @CurrentActor() actor: ActorContext) {
  return this.productsService.update(id, { isActive: dto.isActive, status: dto.status }, verifiedShopId, actor.roleName, actor);
}
```

---

## 6. Meneruskan `CreateBannerDto` (yang Punya `description`) Langsung ke Prisma `banner.create()`

### SALAH (Bad)

```typescript
// CreateBannerDto memiliki field description?: string, tetapi tabel banners TIDAK punya kolom description -> HTTP 500!
const banner = await this.prisma.banner.create({
  data: createBannerDto,
});
```

### BENAR (Good)

```typescript
// Petakan kolom yang sesuai schema.prisma secara eksplisit (atau hapus description dari DTO)
const banner = await this.prisma.banner.create({
  data: {
    title: createBannerDto.title,
    imageUrl: createBannerDto.imageUrl,
    mobileImageUrl: createBannerDto.mobileImageUrl,
    clickUrl: createBannerDto.clickUrl,
    status: targetStatus,
    startDate: createBannerDto.startDate ? new Date(createBannerDto.startDate) : null,
    endDate: createBannerDto.endDate ? new Date(createBannerDto.endDate) : null,
    sequence: createBannerDto.sequence,
  },
});
```

---

## 7. Mengabaikan `categoryId` & Menjalankan `variants: { deleteMany: {} }` Saat Update Produk

### SALAH (Bad)

```typescript
// Kode aktual di product-catalog.service.ts: categoryId tidak pernah disimpan, dan deleteMany menghancurkan CUID varian lama!
await this.prisma.product.update({
  where: { id },
  data: {
    name: updateProductDto.name,
    // categoryId terlewat!
    variants: { deleteMany: {}, create: updateProductDto.variants.map(...) },
  },
});
```

### BENAR (Good)

```typescript
// 1. Validasi & simpan categoryId bila berubah
// 2. Lakukan upsert/diff varian berdasarkan id atau sku agar variantId di keranjang/order tetap valid
if (updateProductDto.categoryId) {
  await this.assertCategoryExists(updateProductDto.categoryId);
}
```

---

## 8. Mengirim `diff` & `targetName` ke `ShopAuditPublisher` Alih-Alih `changes` & `targetLabel`

### SALAH (Bad)

```typescript
// ShopActivityAuditListener hanya membaca targetType, targetLabel, dan changes -> audit before/after tersimpan kosong!
this.shopAuditPublisher.emit({
  shopId,
  actor,
  category: 'PRODUCT',
  action: 'PRODUCT_UPDATED',
  targetId: updated.id,
  targetName: updated.name,
  diff: productDiff,
});
```

### BENAR (Good)

```typescript
this.shopAuditPublisher.emit({
  shopId,
  actor,
  category: 'PRODUCT',
  action: 'PRODUCT_UPDATED',
  targetType: 'PRODUCT',
  targetId: updated.id,
  targetLabel: updated.name,
  changes: productDiff,
});
```

---

## 9. Melewatkan `minRating`, `slug`, dan Filter Vendor di Key `catalogCache`

### SALAH (Bad)

```typescript
// Kode aktual: GET /products?minRating=4 dan GET /products?minRating=5 menghasilkan cacheKey IDENTIK!
const cacheKey = `cat:${page}:${limit}:${effectiveSortKey}:${filters.productType || ''}:${filters.category || ''}:${filters.search || ''}:${filters.shopId || ''}:${filters.inStock || ''}:${filters.minPrice || ''}:${filters.maxPrice || ''}:${filters.hasDiscount ?? ''}`;
```

### BENAR (Good)

```typescript
// Bangun canonical key yang menyertakan SELURUH parameter FindProductsDto secara terurut
const normalizedFilters = Object.keys(filters)
  .sort()
  .map((k) => `${k}=${String((filters as any)[k] ?? '')}`)
  .join('&');
const cacheKey = isOwnerVendor
  ? `vendor:${filters.shopId}:${normalizedFilters}`
  : `cat:${normalizedFilters}`;
```

---

## 10. Hard-Delete `Category` dengan Constraint `onDelete: Cascade`

### SALAH (Bad)

```typescript
// schema.prisma baris 68 memiliki onDelete: Cascade -> satu panggilan delete kategori memusnahkan seluruh produk di dalamnya!
await this.prisma.category.delete({ where: { id } });
```

### BENAR (Good)

```typescript
// Cek produk & subkategori terlebih dahulu (dan ubah schema menjadi onDelete: Restrict)
const [productCount, childrenCount] = await Promise.all([
  this.prisma.product.count({ where: { categoryId: id, deletedAt: null } }),
  this.prisma.category.count({ where: { parentId: id } }),
]);
if (productCount > 0 || childrenCount > 0) {
  throw new BadRequestAppException(
    'Kategori tidak dapat dihapus karena masih memiliki produk atau subkategori aktif',
    ErrorCode.BAD_REQUEST,
    { productCount, childrenCount },
  );
}
await this.prisma.category.delete({ where: { id } });
```

---

## 11. Berasumsi `searchVector` (FTS) atau Redis Cache Sudah Aktif untuk Katalog

### SALAH (Bad)

- Menulis query atau dokumentasi operasional dengan asumsi pencarian katalog sudah memakai indeks GIN `tsvector` PostgreSQL, atau menghapus key Redis `catalog:*` saat debug cache stale.
- Faktanya: `searchVector` di `schema.prisma` baris 66 **tidak dipakai** di `ProductCatalogService` (masih Prisma `contains` / `ILIKE`), dan seluruh caching katalog (`catalogCache` 30s/15s, `cachedActiveBanners` 60s) bersifat **in-memory `Map`** per proses Node.js (Redis saat ini hanya dipakai oleh `ApiRateLimitGuard`).

### BENAR (Good)

- Selalu ukur query pencarian baru dengan `EXPLAIN ANALYZE` dan pantau log `[SLOW QUERY - ProductCatalog]` (`DB_SLOW_QUERY_THRESHOLD_MS=150`).
- Untuk membersihkan cache secara paksa pada insiden produksi sebelum migrasi ke Redis, lakukan rolling restart atau panggil mutasi yang memicu `invalidateCatalogCache()` / `invalidateCache()`.

---

## 12. Memanggil `PATCH /api/v1/admin/banners/:id/sequence` Sebelum RFC v1.0 Dirilis

### SALAH (Bad)

```typescript
// Endpoint ini BELUM ADA di BannersController -> akan menghasilkan 404 Not Found!
await apiClient.patch(`/api/v1/admin/banners/${bannerId}/sequence`, {
  targetSequence: 1,
});
```

### BENAR (Good)

- Pada implementasi stabil saat ini, ubah urutan banner melalui `PATCH /api/v1/admin/banners/:id` (atau `PUT /api/v1/admin/banners/:id`) dengan payload `{ sequence: <nomor_bebas> }` — pastikan tidak bentrok dengan banner `ACTIVE` lain.

> [!NOTE] Status: Planned / RFC v1.0
> Spesifikasi **`promo-banner-ordering-2026`** merencanakan endpoint khusus `PATCH /api/v1/admin/banners/:id/sequence` dengan `pg_advisory_xact_lock(735202601)`, error code `BANNER_NOT_FOUND` / `BANNER_SEQUENCE_OUT_OF_BOUNDS` / `BANNER_SEQUENCE_CONFLICT`, serta integrasi frontend `<BannerSequenceCell />` + `useReorderBannerSequence`. Gunakan endpoint tersebut **hanya setelah** RFC v1.0 digabungkan (*merged*) ke branch utama.

## Dokumen Terkait

- [Security Controls & Technical Debt Backlog](../40-security/security-controls.md)
- [Protecting a Catalog Endpoint](./protecting-a-catalog-endpoint.md)
- [Integrating Product Contract & Events](./integrating-product-contract-and-events.md)
- [Banner Management & Ordering Flow](../20-business-flows/banner-management-and-ordering.md)
- [ADR-0007 Planned Banner Sequence Ordering](../90-decisions/ADR-0007-planned-banner-sequence-ordering-advisory-lock.md)
