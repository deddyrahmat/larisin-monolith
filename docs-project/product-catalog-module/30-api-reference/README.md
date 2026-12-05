---
title: API Reference — Product Catalog Module
module: product-catalog-module
doc_type: reference
status: stable
owner: "@team-catalog"
last_reviewed: 2026-11-24
source_of_truth:
  - src/main.ts
  - .env.example
  - src/core/interceptors/ResponseInterceptor.ts
  - src/core/exceptions/GlobalExceptionFilter.ts
  - src/core/security/api-rate-limit.guard.ts
  - src/modules/product-catalog/product-catalog.module.ts
  - src/modules/product-catalog/presenter/product.presenter.ts
  - src/modules/product-catalog/controller/product-catalog.controller.ts
  - src/modules/product-catalog/controller/admin-product.controller.ts
  - src/modules/product-catalog/controller/category.controller.ts
  - src/modules/product-catalog/controller/banner.controller.ts
  - src/modules/product-catalog/controller/product-media.controller.ts
---

# API Reference — Product Catalog Module

Dokumen ini menjadi pintu masuk utama seluruh kontrak REST HTTP dan kontrak internal DI milik `product-catalog-module` pada Larisin Monolith. Seluruh rute, payload, status code, rate limit, dan perilaku edge-case di bawah ini diverifikasi langsung dari kode sumber aktual.

## Konvensi Global dan Base URL

Seluruh endpoint REST dijalankan oleh aplikasi NestJS dengan adapter Fastify (`FastifyAdapter({ trustProxy: true })`) dan global prefix `api/v1` (`src/main.ts`).

| Properti | Nilai Aktual | Sumber Konfigurasi |
| --- | --- | --- |
| Base URL Lokal (`.env.example`) | `http://localhost:8010/api/v1` | `PORT=8010` pada `.env.example` |
| Fallback Port Bootstrap | `http://localhost:8000/api/v1` | `process.env.PORT \|\| 8000` pada `src/main.ts` |
| Validation Pipe Global | `ValidationPipe({ whitelist: true, transform: true })` | `src/main.ts` (`forbidNonWhitelisted` tidak diaktifkan; field asing dihapus diam-diam) |
| Batas Upload Multipart Global | `50 * 1024 * 1024` bytes (50 MB) | `@fastify/multipart` pada `src/main.ts` |
| Autentikasi | `Authorization: Bearer <Access Token>` atau HttpOnly Cookie sesi (`AuthCookieService`) | `JwtAuthGuard` & `OptionalJwtAuthGuard` |
| Header Kustom yang Diizinkan CORS | `Content-Type`, `Authorization`, `X-Request-ID`, `Idempotency-Key`, `X-Idempotency-Key`, `X-Shop-Id`, `X-Tenant-Id`, `X-Client-App`, `X-Client-Type`, `X-Device-Id` | `app.enableCors` pada `src/main.ts` |
| Header Response yang Diekspos CORS | `Retry-After`, `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset`, `X-Trace-Id`, `X-Request-ID` | `app.enableCors` pada `src/main.ts` |

## Standardized Response Envelopes

Setiap HTTP response (kecuali `204 No Content`, stream SSE, atau `StreamableFile`/`Buffer`) dibungkus otomatis oleh interceptor dan exception filter global.

### Success Envelope (`ResponseInterceptor`)

Diterapkan oleh `src/core/interceptors/ResponseInterceptor.ts`. Interceptor juga menyisipkan header `x-trace-id` dan `x-response-time`, serta mencatat log `[SLOW REQUEST]` di konsol apabila `durationMs >= 1000`.

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": {},
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T12:00:00.000Z",
    "path": "/api/v1/products?page=1&limit=20",
    "requestId": "req-1a2b3c",
    "durationMs": 14
  }
}
```

Untuk endpoint berpaginasi (seperti `GET /products`, `GET /banners?page=1`, dan `GET /admin/banners`), properti paginasi digabung langsung ke dalam objek `meta`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": [],
  "error": null,
  "meta": {
    "total": 42,
    "page": 1,
    "limit": 20,
    "totalPages": 3,
    "statusCounts": {
      "all": 42,
      "active": 35,
      "inactive": 7,
      "promo": 12
    },
    "timestamp": "2026-11-24T12:00:00.000Z",
    "path": "/api/v1/products?shopId=shop_01&page=1&limit=20",
    "requestId": "req-1a2b3c",
    "durationMs": 22
  }
}
```

> [!NOTE]
> `meta.statusCounts` hanya dikirim pada `GET /api/v1/products` ketika pemanggil teridentifikasi sebagai **pemilik toko (owner vendor)** sesuai aturan Vendor Sovereignty. Katalog publik dan Admin Platform tidak menerima `meta.statusCounts`.

### Error Envelope (`GlobalExceptionFilter`)

Diterapkan oleh `src/core/exceptions/GlobalExceptionFilter.ts`. Pada status `429 Too Many Requests`, filter memastikan header standar RFC 9110 `Retry-After` selalu terpasang.

```json
{
  "success": false,
  "statusCode": 404,
  "message": "Product not found",
  "data": null,
  "error": {
    "code": "PRODUCT_NOT_FOUND",
    "details": {
      "productId": "prod_invalid"
    }
  },
  "meta": {
    "timestamp": "2026-11-24T12:00:00.000Z",
    "path": "/api/v1/products/prod_invalid",
    "requestId": "req-9z8y7x"
  }
}
```

> [!WARNING] Implementation Note
> `GlobalExceptionFilter` hanya memeriksa `exception instanceof HttpException` (`src/core/exceptions/GlobalExceptionFilter.ts` baris 120–126). Error mentah dari Prisma (`PrismaClientKnownRequestError` seperti `P2002` unique constraint, `P2003` foreign key constraint, `P2025` record not found, maupun `PrismaClientValidationError`) **tidak dipetakan** ke 400/404/409, sehingga akan keluar sebagai **HTTP `500 Internal Server Error`** dengan `error.code: "INTERNAL_SERVER_ERROR"`. Di environment non-production (`NODE_ENV !== 'production'`), `error.details` menyertakan `{ name, stack }`. Lihat daftar lengkap di [Error Codes](./error-codes.md).

## Rate Limiting (`ApiRateLimitGuard`)

Larisin menggunakan guard global `ApiRateLimitGuard` (`src/core/security/api-rate-limit.guard.ts`) dengan Redis atomic `INCR`/`EXPIRE` sebagai primary store dan fallback in-memory FIFO (`FALLBACK_MAX_KEYS = 20_000`) apabila Redis tidak siap.

Setiap response yang dikenai rate limit menyertakan header:

- `X-RateLimit-Limit` — kuota maksimal pada window aktif
- `X-RateLimit-Remaining` — sisa kuota
- `X-RateLimit-Reset` — Unix timestamp (detik) saat kuota reset
- `Retry-After` — jumlah detik tunggu (khusus saat `429 Too Many Requests`)

| Tier | Default Kuota | Window | Env Override | Endpoint Catalog yang Cocok |
| --- | --- | --- | --- | --- |
| `public_read` | `240` req | `60s` | `API_RATE_LIMIT_PUBLIC_READ_MAX` | Semua `GET` publik & terautentikasi (`/products*`, `/categories*`, `/banners`, `/promos`, `/admin/banners*`, `/admin/products/discounts`) |
| `mutation` | `90` req | `60s` | `API_RATE_LIMIT_MUTATION_MAX` | Semua `POST`/`PUT`/`PATCH`/`DELETE` di `/products*`, `/categories*`, `/banners/:id/click`, `/admin/banners*` |
| `transactional_write` | `30` req | `60s` | `API_RATE_LIMIT_TRANSACTIONAL_MAX` | Semua write method (`POST`/`PUT`/`PATCH`/`DELETE`) yang path-nya mengandung substring `/promos` |

> [!WARNING] Implementation Note
> Perhatikan **Rate Limit Quirk pada alias `/promos`**: fungsi `classifyApiRateLimitTier()` di `src/core/security/api-rate-limit.guard.ts` baris 87–98 mengelompokkan seluruh write request yang mengandung `/promos` ke tier `transactional_write` (`30 req / 60s`). Akibatnya, `POST /api/v1/promos/:id/click` dan `PATCH /api/v1/promos/:id/click` terkena batas **30 req/menit**, sedangkan path kanonik `POST /api/v1/banners/:id/click` terkena batas `mutation` (**90 req/menit**). Storefront disarankan menggunakan path kanonik `/api/v1/banners/:id/click`.

## Representasi Produk Publik (`MappedProduct`)

Seluruh endpoint produk storefront (`GET /products`, `GET /products/search`, `GET /products/by-slug/:slug`, `GET /products/:id`, `GET /products/:id/related`, `POST /products`, `PATCH /products/:id`) serta `PRODUCT_CONTRACT.getPublicProductsBatch()` menormalisasi entitas Prisma melalui pure function `toPublicProduct()` pada `src/modules/product-catalog/presenter/product.presenter.ts`.

```typescript
export interface MappedProduct {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  price: string | number;          // Nilai Decimal mentah dari Prisma
  basePrice: number;               // Number(price) || 0
  finalPrice: number;              // Math.round(basePrice - (basePrice * discountPercent) / 100)
  discountPercent: number;         // 0..100
  discountPercentage: number;      // Alias backward-compatible untuk discountPercent
  stock: number;
  totalSold: number;
  sold: number;                    // Alias untuk totalSold
  rating: number;
  ratingScore: number;             // Bayesian score untuk sorting
  reviewCount: number;
  categoryId: string;
  shopId: string | null;
  shopName: string;                // Fallback "Toko" jika null/kosong
  weight: number;                  // Gram (default 300)
  length: number | null;
  width: number | null;
  height: number | null;
  isActive: boolean;
  status: 'ACTIVE' | 'INACTIVE' | string; // p.status || (p.isActive ? 'ACTIVE' : 'INACTIVE')
  deletedAt: string | null;
  imageUrl: string;                // images[0].url atau placeholder https://placehold.co/300x300/f3f4f6/9ca3af?text=Gadget
  badges: string[];                // "Best Seller" (totalSold >= 100) | "Hot" (totalSold >= 50), plus "Sale" (discountPercent >= 20)
  isFlashSale: boolean;            // options.isFlashSale ?? discountPercent > 0
  variantTypes: Array<{ name: string; options: string[] }> | null;
  images: Array<{ id: string; productId: string; url: string; publicId: string; createdAt: string; updatedAt: string }>;
  variants: Array<{
    id: string;
    productId: string;
    name: string | null;
    color: string | null;
    size: string | null;
    attributes: Record<string, unknown> | null;
    priceOffset: string | number;
    stock: number;
    sku: string | null;
  }>;
  category?: {
    id: string;
    name: string;
    slug: string;
    description: string | null;
    parentId: string | null;
  };
  createdByUserId?: string | null;
  createdByName?: string | null;
  updatedByUserId?: string | null;
  updatedByName?: string | null;
  deletedByUserId?: string | null;
  promoUpdatedByUserId?: string | null;
  promoUpdatedByName?: string | null;
  promoUpdatedAt?: string | null;
  createdAt: string;
  updatedAt: string;
}
```

## Master Index: 5 Controllers, 31 Handler Methods, 45 Registered Route Paths

Tabel berikut merangkum seluruh endpoint aktif pada `ProductCatalogModule` beserta guard, izin RBAC, tier rate limit, dan tautan ke dokumentasi detail.

### 1. `ProductCatalogController` (`@Controller('products')` — 11 Handler / 11 Route)

| Method | Path (`/api/v1/...`) | Auth Guard | Permission | Rate Limit | Detail |
| --- | --- | --- | --- | --- | --- |
| `POST` | `/products` | `JwtAuthGuard`, `PermissionsGuard` | `product:create` (tenant) | `mutation` (90/m) | [Products & Search](./products-and-search.md#post-apiv1products) |
| `GET` | `/products` | `OptionalJwtAuthGuard` | Public / Vendor Sovereignty | `public_read` (240/m) | [Products & Search](./products-and-search.md#get-apiv1products) |
| `GET` | `/products/search` | None (Public) | Public | `public_read` (240/m) | [Products & Search](./products-and-search.md#get-apiv1productssearch) |
| `GET` | `/products/by-slug/:slug` | `OptionalJwtAuthGuard` | Public / Vendor Sovereignty | `public_read` (240/m) | [Products & Search](./products-and-search.md#get-apiv1productsby-slugslug-dan-get-apiv1productsslugslug) |
| `GET` | `/products/slug/:slug` | `OptionalJwtAuthGuard` | Public / Vendor Sovereignty | `public_read` (240/m) | [Products & Search](./products-and-search.md#get-apiv1productsby-slugslug-dan-get-apiv1productsslugslug) |
| `GET` | `/products/:id` | `OptionalJwtAuthGuard` | Public / Vendor Sovereignty | `public_read` (240/m) | [Products & Search](./products-and-search.md#get-apiv1productsid-dan-get-apiv1productsidid) |
| `GET` | `/products/id/:id` | `OptionalJwtAuthGuard` | Public / Vendor Sovereignty | `public_read` (240/m) | [Products & Search](./products-and-search.md#get-apiv1productsid-dan-get-apiv1productsidid) |
| `GET` | `/products/:id/related` | None (Public) | Public | `public_read` (240/m) | [Products & Search](./products-and-search.md#get-apiv1productsidrelated) |
| `PATCH` | `/products/:id/status` | `JwtAuthGuard`, `PermissionsGuard` | `product:update` (tenant) | `mutation` (90/m) | [Products & Search](./products-and-search.md#patch-apiv1productsidstatus) |
| `PATCH` | `/products/:id` | `JwtAuthGuard`, `PermissionsGuard` | `product:update` (tenant) | `mutation` (90/m) | [Products & Search](./products-and-search.md#patch-apiv1productsid) |
| `DELETE` | `/products/:id` | `JwtAuthGuard`, `PermissionsGuard` | `product:delete` (tenant) | `mutation` (90/m) | [Products & Search](./products-and-search.md#delete-apiv1productsid) |

### 2. `AdminProductsController` (`@Controller('admin/products')` — 1 Handler / 1 Route)

| Method | Path (`/api/v1/...`) | Auth Guard | Permission | Rate Limit | Detail |
| --- | --- | --- | --- | --- | --- |
| `GET` | `/admin/products/discounts` | `JwtAuthGuard`, `PermissionsGuard` | `product:read_all` | `public_read` (240/m) | [Products & Search](./products-and-search.md#get-apiv1adminproductsdiscounts) |

### 3. `CategoriesController` (`@Controller('categories')` — 6 Handler / 6 Route)

| Method | Path (`/api/v1/...`) | Auth Guard | Permission | Rate Limit | Detail |
| --- | --- | --- | --- | --- | --- |
| `POST` | `/categories` | `JwtAuthGuard`, `PermissionsGuard` | `category:manage` | `mutation` (90/m) | [Categories](./categories.md#post-apiv1categories) |
| `GET` | `/categories` | None (Public) | Public | `public_read` (240/m) | [Categories](./categories.md#get-apiv1categories) |
| `GET` | `/categories/tree` | None (Public) | Public | `public_read` (240/m) | [Categories](./categories.md#get-apiv1categoriestree) |
| `GET` | `/categories/:id` | None (Public) | Public | `public_read` (240/m) | [Categories](./categories.md#get-apiv1categoriesid) |
| `PATCH` | `/categories/:id` | `JwtAuthGuard`, `PermissionsGuard` | `category:manage` | `mutation` (90/m) | [Categories](./categories.md#patch-apiv1categoriesid) |
| `DELETE` | `/categories/:id` | `JwtAuthGuard`, `PermissionsGuard` | `category:manage` | `mutation` (90/m) | [Categories](./categories.md#delete-apiv1categoriesid) |

### 4. `BannersController` (`@Controller()` — 10 Handler / 24 Registered Route Paths)

| Method | Path Kanonik (`/api/v1/...`) | Alias Terdaftar | Auth Guard | Permission | Rate Limit | Detail |
| --- | --- | --- | --- | --- | --- | --- |
| `GET` | `/banners` | `/promos`, `/api/banners`, `/api/promos` | None (Public) | Public | `public_read` (240/m) | [Banners & Promos](./banners-and-promos.md#get-apiv1banners) |
| `PATCH` | `/banners/:id/click` | `/promos/:id/click`, `/api/banners/:id/click` | None (Public) | Public | `mutation` (90/m) / `transactional_write` (30/m pada `/promos`) | [Banners & Promos](./banners-and-promos.md#patch-dan-post-apiv1bannersidclick) |
| `POST` | `/banners/:id/click` | `/promos/:id/click`, `/api/banners/:id/click` | None (Public) | Public | `mutation` (90/m) / `transactional_write` (30/m pada `/promos`) | [Banners & Promos](./banners-and-promos.md#patch-dan-post-apiv1bannersidclick) |
| `POST` | `/admin/banners/media` | `/api/admin/banners/media` | `JwtAuthGuard`, `PermissionsGuard` | `promotion:manage` (`isGlobalOnly`) | `mutation` (90/m) + `MediaUploadRateLimiter` (15/m) | [Media Uploads](./media-uploads.md#post-apiv1adminbannersmedia) |
| `POST` | `/admin/banners` | `/api/admin/banners` | `JwtAuthGuard`, `PermissionsGuard` | `promotion:manage` | `mutation` (90/m) | [Banners & Promos](./banners-and-promos.md#post-apiv1adminbanners) |
| `GET` | `/admin/banners/next-sequence` | `/api/admin/banners/next-sequence` | `JwtAuthGuard`, `PermissionsGuard` | `promotion:read` | `public_read` (240/m) | [Banners & Promos](./banners-and-promos.md#get-apiv1adminbannersnext-sequence) |
| `GET` | `/admin/banners` | `/api/admin/banners` | `JwtAuthGuard`, `PermissionsGuard` | `promotion:read` | `public_read` (240/m) | [Banners & Promos](./banners-and-promos.md#get-apiv1adminbanners) |
| `PUT` | `/admin/banners/:id` | `/api/admin/banners/:id` | `JwtAuthGuard`, `PermissionsGuard` | `promotion:manage` | `mutation` (90/m) | [Banners & Promos](./banners-and-promos.md#put-dan-patch-apiv1adminbannersid) |
| `PATCH` | `/admin/banners/:id` | `/api/admin/banners/:id` | `JwtAuthGuard`, `PermissionsGuard` | `promotion:manage` | `mutation` (90/m) | [Banners & Promos](./banners-and-promos.md#put-dan-patch-apiv1adminbannersid) |
| `DELETE` | `/admin/banners/:id` | `/api/admin/banners/:id` | `JwtAuthGuard`, `PermissionsGuard` | `promotion:manage` | `mutation` (90/m) | [Banners & Promos](./banners-and-promos.md#delete-apiv1adminbannersid) |

> [!NOTE]
> Terdapat 1 endpoint terencana (`PATCH /api/v1/admin/banners/:id/sequence`, Status: Planned / RFC v1.0 `promo-banner-ordering-2026`) yang didokumentasikan secara terpisah di [Banners & Promos](./banners-and-promos.md#planned-rfc-v10-atomic-banner-sequence-reordering) dan [ADR-0007](../90-decisions/ADR-0007-planned-banner-sequence-ordering-advisory-lock.md).

### 5. `ProductMediaController` (`@Controller('products/:productId/media')` — 3 Handler / 3 Route)

| Method | Path (`/api/v1/...`) | Auth Guard | Permission | Rate Limit | Detail |
| --- | --- | --- | --- | --- | --- |
| `POST` | `/products/:productId/media/image` | `JwtAuthGuard`, `PermissionsGuard` | `product:update` / `product:create` (tenant + DB owner) | `mutation` (90/m) + `MediaUploadRateLimiter` (`product-catalog`, 30/m) | [Media Uploads](./media-uploads.md#post-apiv1productsproductidmediaimage) |
| `POST` | `/products/:productId/media/video/initiate` | `JwtAuthGuard`, `PermissionsGuard` | `product:update` / `product:create` (tenant + DB owner) | `mutation` (90/m) + `MediaUploadRateLimiter` (`product-catalog`, 30/m) | [Media Uploads](./media-uploads.md#post-apiv1productsproductidmediavideoinitiate) |
| `POST` | `/products/:productId/media/video/complete` | `JwtAuthGuard`, `PermissionsGuard` | `product:update` / `product:create` (tenant + DB owner) | `mutation` (90/m) + `MediaUploadRateLimiter` (`product-catalog`, 30/m) | [Media Uploads](./media-uploads.md#post-apiv1productsproductidmediavideocomplete) |

## Daftar Dokumen dalam Bagian Ini

- [Products & Search API](./products-and-search.md) — CRUD produk, discovery, Vendor Sovereignty, filter/sort, dan admin discounts.
- [Categories API](./categories.md) — CRUD kategori dan pohon taksonomi 3 level.
- [Banners & Promos API](./banners-and-promos.md) — Hero carousel publik, click analytics, manajemen admin, dan RFC atomic sequence reordering.
- [Media Uploads API](./media-uploads.md) — Upload gambar produk, multipart video, dan media banner via File Gateway.
- [Error Codes Reference](./error-codes.md) — Katalog seluruh `ErrorCode`, raw NestJS/Prisma leaks, dan panduan recovery UI.
- [Internal Contract & Events](./internal-contract-and-events.md) — `PRODUCT_CONTRACT`, `isProductPurchasable()`, audit publisher, emitted/listened events.

## Dokumen Terkait

- [Module Overview & Architecture](../00-overview/architecture.md)
- [ERD & Data Dictionary](../10-data-model/erd-and-data-dictionary.md)
- [Permission Catalog](../40-security/permission-catalog.md)
- [Security Controls](../40-security/security-controls.md)
