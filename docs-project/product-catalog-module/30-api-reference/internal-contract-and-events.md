---
title: Internal Contract & Events Reference
module: product-catalog-module
doc_type: reference
status: stable
owner: "@team-catalog"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/product-catalog/contract/product.contract.ts
  - src/modules/product-catalog/contract/product-contract.impl.ts
  - src/modules/product-catalog/presenter/product.presenter.ts
  - src/modules/product-catalog/product-catalog.module.ts
  - src/modules/product-catalog/service/product-catalog.service.ts
  - src/modules/product-catalog/service/category.service.ts
  - src/modules/product-catalog/service/product-event.listener.ts
  - src/core/audit/shop-audit.publisher.ts
  - src/modules/vendor/contract/vendor.contract.ts
  - src/modules/vendor/service/shop-activity-audit.listener.ts
  - src/modules/order/service/cart.service.ts
  - src/modules/order/service/order.service.ts
  - src/modules/order/service/parent-order.service.ts
  - src/modules/order/controller/vendor.dashboard.controller.ts
  - src/modules/wishlist/service/wishlist.service.ts
  - src/modules/wishlist/presenter/wishlist.presenter.ts
  - src/modules/review/service/review.service.ts
---

# Internal Contract & Events Reference

Dalam arsitektur Modular Monolith Larisin, komunikasi lintas modul **tidak boleh** mengakses tabel database modul lain secara langsung. Seluruh integrasi antar-modul dengan `product-catalog-module` berjalan melalui **Dependency Injection Contract (`PRODUCT_CONTRACT` & `VENDOR_CONTRACT`)**, pure presenter helper (`isProductPurchasable()`), dan event asinkron dalam proses melalui `EventEmitter2`.

## Peta Integrasi Lintas Modul

```mermaid
flowchart LR
    ORD["OrderModule (CartService, OrderService, ParentOrderService)"]
    WSH["WishlistModule (WishlistService, WishlistPresenter)"]
    REV["ReviewModule (ReviewService)"]
    VND["VendorModule (VENDOR_CONTRACT, ShopActivityAuditListener)"]
    CAT["ProductCatalogModule (PRODUCT_CONTRACT, ProductEventListener)"]

    ORD -->|"DI: PRODUCT_CONTRACT"| CAT
    WSH -->|"DI: PRODUCT_CONTRACT + isProductPurchasable()"| CAT
    CAT -->|"DI: VENDOR_CONTRACT.getShopById()"| VND
    CAT -->|"Event: vendor.activity.logged"| VND
    ORD -->|"Events: parent_order.created, suborder.completed, suborder.cancelled"| CAT
    REV -->|"Event: review.rating.updated"| CAT
```

## Exported Contract: `PRODUCT_CONTRACT`

Token DI `PRODUCT_CONTRACT` didefinisikan pada `src/modules/product-catalog/contract/product.contract.ts`, diimplementasikan oleh `ProductContractImpl` (`src/modules/product-catalog/contract/product-contract.impl.ts`), dan diekspor oleh `ProductCatalogModule`.

### Definisi TypeScript Aktual

```typescript
export const PRODUCT_CONTRACT = 'PRODUCT_CONTRACT';

export interface IProductContract {
  getProductById(productId: string): Promise<any | null>;
  getProductsBatch(productIds: string[]): Promise<Map<string, any>>;
  /**
   * Batch hydration dalam bentuk publik (`MappedProduct`, sama dengan GET /products).
   * Mengembalikan produk termasuk yang nonaktif/soft-deleted agar konsumen
   * (mis. Wishlist) dapat menampilkan status "tidak tersedia" alih-alih menghilangkan item.
   */
  getPublicProductsBatch(productIds: string[]): Promise<Map<string, any>>;
  checkStockAvailability(productId: string, quantity: number, variantId?: string): Promise<boolean>;
  reserveStockForOrder(command: ReserveOrderStockCommand): Promise<OrderStockReservationResult>;
  extendOrderReservation(orderId: string, newExpiresAt: Date): Promise<{ extended: boolean; expiresAt?: Date }>;
  confirmOrderReservation(orderId: string): Promise<ConfirmReservationResult>;
  tryReReserveAndConfirmOrder(orderId: string): Promise<ConfirmReservationResult>;
  releaseOrderReservation(orderId: string, targetStatus: 'RELEASED' | 'EXPIRED', reason?: string): Promise<{ released: boolean; restoredItemCount: number }>;
  releaseSubOrderStock(command: ReleaseSubOrderStockCommand): Promise<{ released: boolean; restoredItemCount: number }>;
  sweepOrphanExpiredReservations(graceSeconds: number, limit?: number): Promise<{ sweptCount: number }>;
  updateProductStock(
    productId: string,
    quantityDelta: number,
    reason: string,
  ): Promise<void>;
  countProductsByVendor(vendorId: string): Promise<number>;
  getProductIdsByVendorAndCategory(
    shopId: string,
    categoryId?: string,
  ): Promise<string[]>;
  getVendorCategories(
    shopId: string,
  ): Promise<Array<{ id: string; name: string; slug: string; productCount: number }>>;
}
```

### Matriks 8 Method `PRODUCT_CONTRACT` & Pemanggil Aktual

| Method | Return Shape & Query Relasi | Pemanggil Aktual di Codebase | Catatan & Caveat |
| --- | --- | --- | --- |
| `getProductById(productId)` | Raw Prisma `Product \| null` dengan `{ images: true, category: { include: { parent: true } } }` | `OrderService` (`src/modules/order/service/order.service.ts:80`), `WishlistService.add()` (`src/modules/wishlist/service/wishlist.service.ts:69`) | Tidak menyaring `isActive`/`deletedAt`; pemanggil wajib memverifikasi sendiri (mis. memakai `isProductPurchasable()`) |
| `getProductsBatch(productIds)` | `Map<string, RawPrismaProduct>` dengan `{ images: true, category: { include: { parent: true } } }` | `CartService` (`src/modules/order/service/cart.service.ts:35`), `ParentOrderService` (`src/modules/order/service/parent-order.service.ts` baris 481, 879, 1917, 2129, 2516, 4079, 4215, 6228) | Tidak menyertakan `variants` dan tidak mengecek `productIds.length === 0` sebelum query |
| `getPublicProductsBatch(productIds)` | `Map<string, MappedProduct>` via `toPublicProduct()` dengan `{ images: true, category: true, variants: true }` | `WishlistService.list()` (`src/modules/wishlist/service/wishlist.service.ts:40`) | Short-circuit `new Map()` bila `productIds` kosong; sengaja mengembalikan produk nonaktif/soft-deleted untuk tampilan status unavailable |
| `checkStockAvailability(productId, quantity)` | `boolean` (`product ? product.stock >= quantity : false`) | `CartService` (`cart.service.ts` baris 58, 121), `OrderService` (`order.service.ts:92`) | **Lihat Implementation Note**: tidak dipanggil oleh `ParentOrderService`, dan mengabaikan `isActive` maupun `deletedAt` |
| `updateProductStock(productId, quantityDelta, reason)` | `Promise<void>` (`stock: { increment: quantityDelta }`) | **Tidak ada (0 pemanggil — Dead Method)** | Parameter `reason` tidak digunakan dan tidak dicatat; mutasi stok checkout/cancel berjalan lewat `ProductEventListener` |
| `countProductsByVendor(vendorId)` | `number` (`prisma.product.count({ where: { shopId: vendorId } })`) | `ParentOrderService` (`parent-order.service.ts:1595`) | **Lihat Implementation Note**: mengabaikan `isActive` dan `deletedAt` |
| `getProductIdsByVendorAndCategory(shopId, categoryId?)` | `string[]` (filter `shopId`, `deletedAt: null`; jika `categoryId` diisi, memperluas 1 level `children`) | `ParentOrderService` (`parent-order.service.ts` baris 1787, 2031) | Tidak memfilter `isActive` dan hanya memperluas kategori hingga 1 level anak (bukan cucu level 3) |
| `getVendorCategories(shopId)` | `Array<{ id, name, slug, productCount }>` terurut `productCount DESC` | `ParentOrderService.getVendorCategories()` (`parent-order.service.ts:1727`, diekspos oleh `VendorDashboardController` baris 90) | Filter `deletedAt: null` (tanpa filter `isActive`); agregasi dilakukan in-memory setelah memuat seluruh produk toko |

> [!WARNING] Implementation Note
> Terdapat beberapa keterbatasan penting pada implementasi `ProductContractImpl`:
>
> 1. **`ParentOrderService` Tidak Memanggil `checkStockAvailability()`**: Jalur checkout multi-vendor aktif (`ParentOrderService`) hanya mengambil data via `getProductsBatch()` dan tidak memanggil `checkStockAvailability()`. Selain itu, `checkStockAvailability()` pada `ProductContractImpl` hanya memeriksa `product.stock >= quantity` **tanpa mengecek `product.isActive === true` maupun `product.deletedAt === null`** — sehingga produk yang sudah diarsipkan atau soft-deleted dengan sisa stok > 0 tetap mengembalikan `true` pada `CartService` dan `OrderService`.
> 2. **`updateProductStock()` adalah Dead Code**: Tidak ada satu pun modul yang memanggil `updateProductStock()`, dan parameter `reason` sama sekali tidak dipakai.
> 3. **`countProductsByVendor()` Menghitung Produk Soft-Deleted & Nonaktif**: Query hanya memakai `{ where: { shopId: vendorId } }` tanpa `deletedAt: null` maupun `isActive: true`, sehingga angka jumlah produk pada ringkasan dashboard vendor bisa lebih tinggi daripada katalog aktif toko.

## Pure Helper: `isProductPurchasable()` dan `toPublicProduct()`

Selain DI token `PRODUCT_CONTRACT`, `src/modules/product-catalog/presenter/product.presenter.ts` mengekspor dua pure function (nol I/O, nol dependency NestJS):

```typescript
export function isProductPurchasable(product: any): boolean {
  return Boolean(product && product.isActive && !product.deletedAt);
}
```

| Helper | Konsumen Lintas Modul | Kegunaan |
| --- | --- | --- |
| `isProductPurchasable(product)` | `WishlistService.add()` (`src/modules/wishlist/service/wishlist.service.ts:70`) | Menolak penambahan produk nonaktif atau soft-deleted ke wishlist dengan `404 PRODUCT_NOT_FOUND` |
| `isProductPurchasable(product)` | `toWishlistItemView()` (`src/modules/wishlist/presenter/wishlist.presenter.ts:26`) | Menghitung flag `isAvailable` pada setiap kartu wishlist |
| `toPublicProduct(product, options)` | `ProductCatalogService` & `ProductContractImpl.getPublicProductsBatch()` | Single Source of Truth untuk normalisasi objek `MappedProduct` (lihat [API Reference Overview](./README.md#representasi-produk-publik-mappedproduct)) |

## Kontrak & Publisher yang Dikonsumsi oleh `ProductCatalogModule`

### 1. `VENDOR_CONTRACT.getShopById()`

`ProductCatalogModule` mengimpor `forwardRef(() => VendorModule)` (`src/modules/product-catalog/product-catalog.module.ts` baris 23) untuk menginjeksi `VENDOR_CONTRACT` ke `ProductCatalogService`.

- **Method yang Dipanggil**: `this.vendorContract.getShopById(vendorId)` di `ProductCatalogService.create()` (`product-catalog.service.ts:80`).
- **Tujuan**:
  1. Memastikan toko ada (`404 SHOP_NOT_FOUND` jika `null`).
  2. Memastikan `shop.status` bernilai `'ACTIVE_VERIFIED'` atau `'ACTIVE_BASIC'` (`400 BAD_REQUEST` selain itu).
  3. Menyalin `shop.name` ke kolom denormalisasi `products.shopName` untuk menghindari query lintas modul saat listing katalog.

### 2. `ShopAuditPublisher` (`vendor.activity.logged`)

`ProductCatalogService` menginjeksi `ShopAuditPublisher` (`src/core/audit/shop-audit.publisher.ts`) untuk memancarkan event `'vendor.activity.logged'` setiap kali aktor (`ActorContext`) memutasi produk atau diskon toko:

| Method Service | Category | Action Emitted | Kondisi |
| --- | --- | --- | --- |
| `create()` | `'PRODUCT'` | `'PRODUCT_CREATED'` | Selalu bila `actor` ada |
| `create()` | `'PROMOTION'` | `'PROMO_DISCOUNT_SET'` | Bila `product.discountPercent > 0` |
| `update()` | `'PRODUCT'` | `'PRODUCT_UPDATED'` | Bila `computeDiff()` pada `name`, `price`, `stock`, `isActive`, `description` mendeteksi perubahan |
| `update()` | `'PROMOTION'` | `'PROMO_DISCOUNT_UPDATED'` / `'PROMO_DISCOUNT_REMOVED'` | Bila `discountPercent` berubah |
| `remove()` | `'PRODUCT'` | `'PRODUCT_DELETED'` | Selalu bila `actor` ada |

> [!WARNING] Implementation Note
> **Schema Mismatch antara `ProductCatalogService` dan `ShopActivityAuditListener`!**
> `ProductCatalogService` memanggil `this.shopAuditPublisher.emit(...)` dengan properti **`targetName`**, **`summary`**, dan **`diff`** (`src/modules/product-catalog/service/product-catalog.service.ts` baris 211–233, 784–806, 853–858).
> Namun consumer-nya di `VendorModule`, yaitu `ShopActivityAuditListener.handleActivityLogged()` (`src/modules/vendor/service/shop-activity-audit.listener.ts` baris 15–47), hanya membaca dan menyimpan properti **`targetType`**, **`targetLabel`**, dan **`changes`** ke tabel `shop_activity_logs`!
> Akibatnya, seluruh log audit mutasi produk dan promo tersimpan di database vendor dengan **`targetType: null`, `targetLabel: null`, dan `changes: undefined`**, sementara nilai `targetName`, `summary`, dan `diff` terbuang diam-diam.

## Event yang Dipancarkan (*Emitted Events* — 6 Orphan Events)

Selain `'vendor.activity.logged'` (yang dipancarkan lewat `ShopAuditPublisher` dan didengarkan oleh `ShopActivityAuditListener`), `product-catalog-module` memancarkan **6 domain event langsung** via `EventEmitter2` yang saat ini berstatus **orphan (0 `@OnEvent` listener di seluruh repositori — lihat peta lengkapnya di [Katalog Notifikasi Lintas Modul](../../notification-module/20-business-flows/cross-module-notification-catalog.md))**:

| Nama Event | Pengirim (`Source`) | Payload Aktual | Status Listener |
| --- | --- | --- | --- |
| `product.created` | `ProductCatalogService.create()` (`product-catalog.service.ts:201`) | `{ productId: string }` | **Orphan (0 listener)** |
| `product.updated` | `ProductCatalogService.update()` (`product-catalog.service.ts:751`) | `{ productId: string, isActive: boolean }` | **Orphan (0 listener)** |
| `product.deleted` | `ProductCatalogService.remove()` (`product-catalog.service.ts:841`) | `{ productId: string }` | **Orphan (0 listener)** |
| `category.created` | `CategoriesService.create()` (`category.service.ts:35`) | `{ categoryId: string, name: string, slug: string, description: string \| null, parentId: string \| null, timestamp: string }` | **Orphan (0 listener)** |
| `category.updated` | `CategoriesService.update()` (`category.service.ts:127`) | `{ categoryId: string, name: string, slug: string, description: string \| null, parentId: string \| null, timestamp: string }` | **Orphan (0 listener)** |
| `category.deleted` | `CategoriesService.remove()` (`category.service.ts:156`) | `{ categoryId: string, timestamp: string }` | **Orphan (0 listener)** |

## Event yang Didengarkan (*Listened Events* — 4 Handlers)

Seluruh event masuk ditangani oleh `ProductEventListener` (`src/modules/product-catalog/service/product-event.listener.ts`).

| Nama Event | Producer Aktual | Payload yang Dikonsumsi | Aksi Database pada `larisin_products` |
| --- | --- | --- | --- |
| `review.rating.updated` | `ReviewService` (`src/modules/review/service/review.service.ts:388`) | `{ productId: string, newAverageRating: number, newBayesianScore: number, totalReviews: number }` | `product.update`: set `rating`, `ratingScore`, `reviewCount` |
| `suborder.completed` | `ParentOrderService` (`src/modules/order/service/parent-order.service.ts:4411` via `emitAsync`) | `{ subOrderId: string, items: Array<{ productId: string, variantId?: string, quantity: number }> }` | Loop per item: `product.update`: `totalSold: { increment: item.quantity }` |
| `parent_order.created` | `ParentOrderService` (`src/modules/order/service/parent-order.service.ts:781`) | `{ parentOrderId: string, subOrders: Array<{ subOrderId: string, items: Array<{ productId: string, quantity: number }> }> }` | Nested loop per subOrder & item: `product.update`: `stock: { decrement: item.quantity }` |
| `suborder.cancelled` | `ParentOrderService` (`src/modules/order/service/parent-order.service.ts:2933, 3072`) | `{ subOrderId: string, items: Array<{ productId: string, quantity: number }> }` | Loop per item: `product.update`: `stock: { increment: item.quantity }` |

> [!WARNING] Implementation Note
> Perilaku aktual pada `ProductEventListener` memiliki 5 celah konsistensi data yang wajib dipahami saat debugging stok atau rating:
>
> 1. **Potensi Stok Negatif (Overselling)**: `handleParentOrderCreated()` langsung mengeksekusi `stock: { decrement: item.quantity }` tanpa guard `stock >= quantity` dan tanpa transaksi lintas item. Pada concurrent checkout, stok produk dapat turun menjadi angka negatif (`< 0`).
> 2. **Stok Varian (`ProductVariant.stock`) Tidak Tersinkron**: Meskipun `suborder.completed` menerima `variantId?` dan tabel `product_variants` memiliki kolom `stock`, `ProductEventListener` **hanya** mengubah `Product.stock` dan `Product.totalSold` — tidak pernah memperbarui `ProductVariant.stock`.
> 3. **Tidak Ada Idempotency Guard**: Pengiriman ulang event (mis. retry manual) akan memicu pengurangan/penambahan stok atau `totalSold` ganda.
> 4. **Error Ditelan `try/catch` Tanpa Retry/DLQ**: Jika salah satu item gagal diupdate (mis. produk tidak ditemukan), error hanya dicatat ke logger dan loop berhenti sehingga item berikutnya pada suborder/order yang sama tidak diproses.
> 5. **Tidak Memanggil `invalidateCatalogCache()`**: `ProductEventListener` hanya menginjeksi `ProductPrismaService` (bukan `ProductCatalogService`). Perubahan `stock`, `totalSold`, dan `rating` tidak membersihkan `catalogCache`, sehingga hasil `GET /api/v1/products` bisa menampilkan angka lama hingga TTL 30 detik (publik) atau 15 detik (vendor) berakhir.

## Scheduled Jobs (`@Cron`)

`product-catalog-module` memiliki **0 `@Cron` scheduler** (diverifikasi pada seluruh direktori `src/modules/product-catalog/`).

- Penayangan banner berstatus `SCHEDULED` dievaluasi secara **on-read** pada `BannersService.getActiveBanners()` dengan kondisi `startDate <= now && endDate >= now` (bukan oleh cron job transisi status).
- Kedaluwarsa cache in-memory (`ProductCatalogService.catalogCache` 30s/15s dan `BannersService.cachedActiveBanners` 60s) dilakukan secara **lazy** pada saat pembacaan berikutnya.

## Dokumen Terkait

- [API Reference Overview](./README.md)
- [Module Overview & Architecture](../00-overview/architecture.md)
- [Rating & Inventory Sync Flow](../20-business-flows/rating-and-inventory-sync.md)
- [Caching & Redis Keys](../10-data-model/caching-and-redis-keys.md)
- [Integrating Product Contract & Events Guide](../50-guides/integrating-product-contract-and-events.md)
- [ADR-0001: Product Contract & Presenter Boundary](../90-decisions/ADR-0001-product-contract-and-presenter-boundary.md)
