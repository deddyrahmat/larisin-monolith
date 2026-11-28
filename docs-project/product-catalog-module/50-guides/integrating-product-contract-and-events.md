---
title: Integrating Product Contract & Domain Events
module: product-catalog-module
doc_type: how-to
status: stable
owner: "@team-catalog"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/product-catalog/product-catalog.module.ts
  - src/modules/product-catalog/contract/product.contract.ts
  - src/modules/product-catalog/contract/product-contract.impl.ts
  - src/modules/product-catalog/service/product-catalog.service.ts
  - src/modules/product-catalog/service/product-event.listener.ts
  - src/modules/product-catalog/service/category.service.ts
  - src/core/audit/shop-audit.publisher.ts
  - src/modules/vendor/service/shop-activity-audit.listener.ts
  - src/modules/wishlist/service/wishlist.service.ts
  - src/modules/order/service/cart.service.ts
  - src/modules/order/service/parent-order.service.ts
  - src/modules/blog/service/blog.service.ts
---

# Integrating Product Contract & Domain Events

Panduan ini menjelaskan cara yang benar dan aman untuk berintegrasi dengan `ProductCatalogModule` dari modul lain (`OrderModule`, `WishlistModule`, `BlogModule`, `VendorModule`) serta pola perbaikan untuk **atomic stock reservation**, **audit payload alignment**, dan **cache invalidation**.

## 1. Mengonsumsi `PRODUCT_CONTRACT` dari Modul Lain

**Aturan Keras Arsitektur Modular Monolith:** Modul luar **DILARANG** mengimpor atau menginjeksi `ProductPrismaService`. `ProductCatalogModule` (`src/modules/product-catalog/product-catalog.module.ts` baris 45) hanya mengekspor token `PRODUCT_CONTRACT`. *(Catatan konteks lintas modul: `ProductCatalogModule` menegakkan aturan nol ekspor `PrismaService` secara ketat; satu-satunya pengecualian warisan di seluruh monolith saat ini hanyalah `OrderModule` yang masih mengekspor `OrderPrismaService` khusus untuk `ChatModule`.)*

### Pola Integrasi yang Sudah Berjalan (`OrderModule` & `WishlistModule`)

1. Import `ProductCatalogModule` (pakai `forwardRef` hanya bila ada siklus dependensi) di modul konsumen.
2. Injeksi `@Inject(PRODUCT_CONTRACT) private readonly productContract: IProductContract`.
3. Pilih method batch yang tepat:
   - **`getProductsBatch(productIds)`** — dipakai `CartService` dan `ParentOrderService` untuk mengambil entitas mentah + `category.parent` (perhitungan biaya admin kategori & checkout).
   - **`getPublicProductsBatch(productIds)`** — dipakai `WishlistService` untuk hidrasi `MappedProduct` seragam via `toPublicProduct()` (tetap mengembalikan produk nonaktif/soft-deleted agar UI bisa menampilkan badge *"Tidak Tersedia"*).

### Pola Integrasi yang Direkomendasikan untuk `BlogModule` (`productEmbeds`)

Saat ini `BlogService` (`src/modules/blog/service/blog.service.ts` baris 134) hanya mengembalikan array `productId` mentah pada `productEmbeds: string[]`. Bila ingin melakukan server-side hydration kartu produk di artikel blog tanpa N+1 query:

```typescript
import { Inject, Injectable } from '@nestjs/common';
import { PRODUCT_CONTRACT } from '../../product-catalog/contract/product.contract.js';
import type { IProductContract } from '../../product-catalog/contract/product.contract.js';
import { isProductPurchasable } from '../../product-catalog/presenter/product.presenter.js';

@Injectable()
export class BlogProductHydrator {
  constructor(
    @Inject(PRODUCT_CONTRACT)
    private readonly productContract: IProductContract,
  ) {}

  async hydrateEmbeddedProducts(productIds: string[]) {
    if (productIds.length === 0) return [];
    const productMap = await this.productContract.getPublicProductsBatch(productIds);

    return productIds
      .map((id) => productMap.get(id))
      .filter((product) => isProductPurchasable(product));
  }
}
```

## 2. Mengimplementasikan Reservasi Stok & Varian Atomik Sinkron (Solusi P0-5)

Saat ini `ProductEventListener.handleParentOrderCreated` mengurangi `products.stock` secara asinkron tanpa `WHERE stock >= qty` dan mengabaikan `ProductVariant.stock`, sehingga flash sale berisiko menghasilkan stok negatif (*overselling*).

### Langkah Implementasi

1. Tambahkan metode `reserveStockAtomic()` dan `releaseStockAtomic()` ke `IProductContract` (`src/modules/product-catalog/contract/product.contract.ts`).
2. Jalankan `updateMany` bersyarat di dalam `this.prisma.$transaction()` pada `ProductContractImpl`:

```typescript
// Tambahkan pada ProductContractImpl (src/modules/product-catalog/contract/product-contract.impl.ts)
async reserveStockAtomic(
  items: Array<{ productId: string; variantId?: string; quantity: number }>,
): Promise<void> {
  // Urutkan berdasarkan productId untuk mencegah deadlock PostgreSQL saat multi-item checkout
  const sortedItems = [...items].sort((a, b) =>
    `${a.productId}:${a.variantId ?? ''}`.localeCompare(
      `${b.productId}:${b.variantId ?? ''}`,
    ),
  );

  await this.prisma.$transaction(async (tx) => {
    for (const item of sortedItems) {
      if (item.quantity <= 0) {
        throw new BadRequestAppException('Kuantitas harus lebih dari 0', ErrorCode.BAD_REQUEST);
      }

      // 1. Jika membeli varian spesifik, kunci & kurangi stok varian terlebih dahulu
      if (item.variantId) {
        const variantRes = await tx.productVariant.updateMany({
          where: {
            id: item.variantId,
            productId: item.productId,
            stock: { gte: item.quantity },
          },
          data: { stock: { decrement: item.quantity } },
        });
        if (variantRes.count === 0) {
          throw new ConflictAppException(
            'Stok varian produk tidak mencukupi',
            ErrorCode.CONFLICT,
            { productId: item.productId, variantId: item.variantId, requested: item.quantity },
          );
        }
      }

      // 2. Kurangi stok induk secara atomik (hanya bila aktif, tidak dihapus, dan stok >= qty)
      const productRes = await tx.product.updateMany({
        where: {
          id: item.productId,
          isActive: true,
          deletedAt: null,
          stock: { gte: item.quantity },
        },
        data: { stock: { decrement: item.quantity } },
      });

      if (productRes.count === 0) {
        throw new ConflictAppException(
          'Produk tidak tersedia atau stok tidak mencukupi',
          ErrorCode.CONFLICT,
          { productId: item.productId, requested: item.quantity },
        );
      }
    }
  });
}
```

3. Panggil `await this.productContract.reserveStockAtomic(...)` **secara sinkron** di `ParentOrderService` sebelum menyimpan order, dan hapus pengurangan stok ganda di `ProductEventListener.handleParentOrderCreated` (cukup pertahankan `releaseStockAtomic` pada kompensasi `suborder.cancelled` dengan `variantId` ikut dikembalikan!).

> [!IMPORTANT]
> Pastikan payload event `suborder.cancelled` dari `ParentOrderService` turut menyertakan `variantId` per item sehingga pemulihan stok saat pembatalan mengembalikan `product_variants.stock` dan `products.stock` secara konsisten.

## 3. Menyelaraskan Payload `ShopAuditPublisher` dengan `ShopActivityAuditListener` (Solusi P2-1)

Pada kode aktual, terjadi ketidaksesuaian nama field antara pengirim (`ProductCatalogService`) dan penerima (`ShopActivityAuditListener` di `src/modules/vendor/service/shop-activity-audit.listener.ts` baris 15–46):

| Field yang Dikirim `ProductCatalogService` (Saat Ini) | Field yang Dibaca `ShopActivityAuditListener` | Dampak Aktual |
| --- | --- | --- |
| *(tidak dikirim)* | `targetType` | Tersimpan `null` di DB |
| `targetName` | `targetLabel` | Tersimpan `null` di DB |
| `diff` | `changes` | Tersimpan `undefined` — **data before/after hilang!** |
| `summary` | *(tidak dibaca listener)* | Terabaikan |

### Pola Pemanggilan `shopAuditPublisher.emit()` yang Benar

```typescript
// Pada ProductCatalogService.create(), update(), dan remove():
const productChanges = this.shopAuditPublisher.computeDiff(
  {
    name: product.name,
    price: Number(product.price),
    stock: product.stock,
    isActive: product.isActive,
    discountPercent: product.discountPercent,
  },
  {
    name: updated.name,
    price: Number(updated.price),
    stock: updated.stock,
    isActive: updated.isActive,
    discountPercent: updated.discountPercent,
  },
);

if (productChanges) {
  this.shopAuditPublisher.emit({
    shopId: effectiveShopId,
    actor,
    category: 'PRODUCT',
    action: 'PRODUCT_UPDATED',
    targetType: 'PRODUCT',          // Dibaca ShopActivityAuditListener
    targetId: updated.id,
    targetLabel: updated.name,      // Dibaca ShopActivityAuditListener
    changes: productChanges,        // { before: {...}, after: {...} }
  });
}
```

## 4. Invalidasi `catalogCache` dari `ProductEventListener` & `CategoriesService` (Solusi P2-3)

Saat ini `ProductCatalogService.invalidateCatalogCache()` hanya dipanggil saat `create()`, `update()`, dan `remove()` produk, **tidak** saat rating/stok/`totalSold` berubah via event maupun saat admin mengubah kategori.

### Pola Perbaikan

1. Injeksi `ProductCatalogService` ke dalam `ProductEventListener` dan `CategoriesService` (semuanya berada di modul yang sama — tidak melanggar batas modul):

```typescript
// src/modules/product-catalog/service/product-event.listener.ts
@Injectable()
export class ProductEventListener {
  constructor(
    private readonly prisma: ProductPrismaService,
    private readonly catalogService: ProductCatalogService,
  ) {}

  @OnEvent('review.rating.updated')
  async handleReviewRatingUpdated(payload: {
    productId: string;
    newAverageRating: number;
    newBayesianScore: number;
    totalReviews: number;
  }) {
    await this.prisma.product.update({
      where: { id: payload.productId },
      data: {
        rating: payload.newAverageRating,
        ratingScore: payload.newBayesianScore,
        reviewCount: payload.totalReviews,
      },
    });
    this.catalogService.invalidateCatalogCache();
  }
}
```

2. Lakukan hal yang sama pada akhir `CategoriesService.create()`, `update()`, dan `remove()` (`src/modules/product-catalog/service/category.service.ts`) dengan memanggil `this.catalogService.invalidateCatalogCache()` setelah transaksi Prisma sukses.

## Dokumen Terkait

- [Internal Contract & Events Reference](../30-api-reference/internal-contract-and-events.md)
- [Rating & Inventory Sync](../20-business-flows/rating-and-inventory-sync.md)
- [Caching & In-Memory Cache Keys](../10-data-model/caching-and-redis-keys.md)
- [Common Pitfalls](./common-pitfalls.md)
