---
title: Permission Catalog & Endpoint Protection Matrix
module: product-catalog-module
doc_type: reference
status: stable
owner: "@team-catalog"
last_reviewed: 2026-12-05
source_of_truth:
  - src/modules/product-catalog/controller/product-catalog.controller.ts
  - src/modules/product-catalog/controller/product-media.controller.ts
  - src/modules/product-catalog/controller/category.controller.ts
  - src/modules/product-catalog/controller/banner.controller.ts
  - src/modules/product-catalog/controller/admin-product.controller.ts
  - src/modules/product-catalog/service/product-catalog.service.ts
  - src/core/guards/permissions.guard.ts
  - src/core/guards/require-permissions.decorator.ts
  - src/core/auth/portal-policy.ts
  - src/core/decorators/current-actor.decorator.ts
  - scripts/seed/seed-user.ts
---

# Permission Catalog & Endpoint Protection Matrix

Dokumen ini menjadi referensi otoritatif untuk seluruh izin (*permissions*), peran (*roles*), pemisahan portal (*Strict Portal Segregation*), serta matriks proteksi endpoint pada kelima controller `ProductCatalogModule`. Seluruh fakta di bawah ini diverifikasi langsung dari kode sumber aktual dan dilengkapi temuan kerentanan prioritas **P0** yang wajib diketahui oleh tim backend maupun keamanan.

## Ringkasan Arsitektur Otorisasi

`ProductCatalogModule` menggunakan rantai otorisasi berlapis milik Larisin Monolith:

1. **`ApiRateLimitGuard`** (`APP_GUARD` global di `src/app.module.ts`) — membatasi kuota request per IP/user sebelum guard route dijalankan.
2. **`JwtAuthGuard` / `OptionalJwtAuthGuard`** — memverifikasi Access Token (header `Authorization: Bearer` atau HttpOnly cookie) dan menempelkan `request.user` (`primaryRole`, `global_permissions`, `tenant_permissions`).
3. **`PermissionsGuard`** (`src/core/guards/permissions.guard.ts`) — mengevaluasi metadata `@RequirePermissions({ action, isTenantSpecific })`, menegakkan **Strict Portal Segregation**, serta memeriksa izin global maupun tenant per `shopId`.
4. **Ownership & Vendor Sovereignty Check** (`ProductCatalogService`) — memverifikasi kesesuaian `product.shopId === vendorId` saat mutasi dan membatasi visibilitas produk nonaktif (`isActive: false`) hanya kepada pemilik toko.

```mermaid
flowchart TD
    REQ["HTTP Request (/api/v1/...)"] --> RL["ApiRateLimitGuard (APP_GUARD)"]
    RL --> AUTH{"Guard Route?"}
    AUTH -->|"JwtAuthGuard"| JWT["Verifikasi JWT Wajib (401 jika gagal)"]
    AUTH -->|"OptionalJwtAuthGuard"| OJWT["Parse JWT Opsional (request.user bisa null)"]
    AUTH -->|"Tanpa Guard"| OPEN["Publik / UNGUARDED (P0 pada ProductMediaController!)"]
    JWT --> PERM["PermissionsGuard"]
    PERM --> SEG{"isTenantSpecific && isPlatformAdminOrStaff?"}
    SEG -->|"Ya"| DENY1["403 INSUFFICIENT_PERMISSION (Strict Portal Segregation)"]
    SEG -->|"Tidak"| TCHECK{"isTenantSpecific && shopId ada?"}
    TCHECK -->|"Ya"| TPERM["Cek tenant_permissions[shopId] (action / domain:manage / shop:manage)"]
    TCHECK -->|"Tidak"| GCHECK["Cek Super Admin -> global_permissions -> Fallback tenant_permissions!"]
    GCHECK -->|"P0 Bug!"| LEAK["Vendor dengan tenant promotion:manage lolos ke /admin/banners!"]
```

## Katalog Izin Katalog & Promosi (`scripts/seed/seed-user.ts`)

Seluruh izin berikut didefinisikan secara resmi pada `scripts/seed/seed-user.ts` (baris 1921–1926 untuk Global dan baris 1945–1956 untuk Tenant).

### 6 Global Permissions (Admin Platform)

| Permission | Deskripsi (`seed-user.ts`) | Dipakai di Controller Aktual | Status Pemakaian |
| --- | --- | --- | --- |
| `product:read_all` | Read all platform products | `AdminProductsController.getDiscountedProducts()` (`GET /api/v1/admin/products/discounts`) | Aktif |
| `product:manage_all` | Manage all platform products | *(Tidak dipakai pada controller mana pun)* | **Unused** (siap untuk endpoint moderasi/takedown admin di masa depan) |
| `category:read` | Read product categories | *(Tidak dipakai; semua `GET /categories*` bersifat publik)* | **Unused** |
| `category:manage` | Manage product categories | `CategoriesController.create()`, `update()`, `remove()` | Aktif |
| `promotion:read` | Read platform promotions | `BannersController.findAll()`, `getNextSequence()` | Aktif |
| `promotion:manage` | Manage platform promotions | `BannersController.uploadMedia()`, `create()`, `updatePut()`, `update()`, `remove()` | Aktif *(terkena P0 Tenant Fallback!)* |

> [!WARNING] Implementation Note
> `PermissionsGuard` (`src/core/guards/permissions.guard.ts` baris 98–106) memberlakukan *domain super-permission*: izin global `<domain>:manage` atau `<domain>:manage_all` otomatis memenuhi `<domain>:read` atau `<domain>:read_all`. Selain itu, peran `SUPER_ADMIN` dan `ADMIN` (`isSuperAdminRole`) melewati seluruh pengecekan izin global, **kecuali** pada route `isTenantSpecific: true` yang diblokir lebih awal oleh *Strict Portal Segregation*.

### 5 Tenant Permissions (Seller Center / Toko)

| Permission | Deskripsi (`seed-user.ts`) | Dipakai di Controller Aktual | Catatan Perilaku Guard |
| --- | --- | --- | --- |
| `product:read` | Read shop products | *(Tidak dipasang di `@RequirePermissions`; `GET /products*` memakai `OptionalJwtAuthGuard`)* | Visibilitas draft dicek via `filters.shopId in userContext.tenant_permissions` |
| `product:create` | Create shop products | `ProductCatalogController.create()` (`POST /api/v1/products`) | `isTenantSpecific: true` |
| `product:update` | Update shop products | `ProductCatalogController.updateStatus()`, `update()` (`PATCH /api/v1/products/:id*`) | `isTenantSpecific: true` |
| `product:delete` | Delete shop products | `ProductCatalogController.remove()` (`DELETE /api/v1/products/:id`) | `isTenantSpecific: true` |
| `promotion:manage` | Manage shop promotions and product discounts | *(Niat awal: kelola diskon toko; tidak dicek khusus saat mengubah `discountPercent`!)* | **P0 Bug**: nama izin identik dengan global `promotion:manage`, sehingga membobol `/api/v1/admin/banners*` |

> [!NOTE] Status Pembaruan (2026-12-05 — Phase 2 Hardening / Separation of Duties)
> `ProductCatalogService.create()` (bila `discountPercent > 0`) dan `ProductCatalogService.update()` (bila nilai `discountPercent` berubah) kini **menegakkan izin tenant `promotion:manage`** (atau `shop:manage`) apabila `actor.tenantPermissions` terisi. Staf `Operasional Gudang` (`product:update` tanpa `promotion:manage`) tetap dapat memperbarui stok, harga dasar, dan deskripsi, namun otomatis ditolak (`403 INSUFFICIENT_PERMISSION`) jika mencoba memodifikasi diskon produk — selaras dengan standar *Shopee Sub-Account Platform*.

## Matriks 5 Vendor Preset Roles (`scripts/seed/seed-user.ts`)

Peran tenant bawaan pada `scripts/seed/seed-user.ts` (baris 1976–2036) memiliki cakupan akses katalog berikut:

| Peran Tenant (Preset) | `product:read` | `product:create` | `product:update` | `product:delete` | `promotion:manage` | Dampak Aktual pada Katalog & P0 Banner |
| --- | --- | --- | --- | --- | --- | --- |
| **Vendor Owner** | Ya | Ya | Ya | Ya | Ya | Akses penuh katalog toko + **terdampak P0 bisa mutasi `/admin/banners*`** |
| **Admin Toko** | Ya | Ya | Ya | Ya | Ya | Akses penuh katalog toko + **terdampak P0 bisa mutasi `/admin/banners*`** |
| **Vendor Staff** | Ya | Ya | Ya | Tidak | Tidak | Bisa buat & ubah produk, tidak bisa soft-delete |
| **Operasional Gudang** | Ya | Tidak | Ya | Tidak | Tidak | Fokus update stok/status produk (catatan: juga bisa ubah harga/diskon via `product:update`) |
| **Layanan Pelanggan** | Ya | Tidak | Tidak | Tidak | Tidak | Hanya baca daftar produk toko (`isOwnerVendor = true`) |
| **Keuangan Toko** *(bonus preset ke-6 di seed)* | Tidak | Tidak | Tidak | Tidak | Tidak | Tidak memiliki izin produk/promo (namun tetap masuk `tenant_permissions[shopId]` sehingga `hasShopPermission` di `findAll` bernilai `true`) |

> [!NOTE]
> `scripts/seed/seed-user.ts` mendaftarkan 5 peran staf/operasional toko (`Vendor Owner`, `Admin Toko`, `Operasional Gudang`, `Layanan Pelanggan`, `Keuangan Toko`) ditambah peran generik `Vendor Staff` (`baris 1977`). Perhatikan bahwa `ProductCatalogService.findAll()` (baris 279–283) hanya mengecek `filters.shopId in userContext.tenant_permissions`, sehingga staf `Keuangan Toko` tetap bisa melihat produk nonaktif milik tokonya meskipun tidak punya `product:read`.

## Strict Portal Segregation & Unreachable `isPlatformAdmin` Code

Kebijakan **Strict Portal Segregation** (Standar Kepatuhan Larisin 2026) ditegakkan di `src/core/guards/permissions.guard.ts` baris 72–75 bersama `src/core/auth/portal-policy.ts`:

```typescript
// src/core/guards/permissions.guard.ts (baris 72-75)
if (isTenantSpecific && isPlatformAdminOrStaff(effectiveRole, user.global_permissions)) {
  return false;
}
```

Konsekuensi langsung pada `ProductCatalogModule`:

1. Setiap akun Platform Admin/Staff (`SUPER_ADMIN`, `ADMIN`, atau pengguna dengan `global_permissions.length > 0`) **otomatis ditolak (`403 INSUFFICIENT_PERMISSION`)** saat memanggil `POST /api/v1/products`, `PATCH /api/v1/products/:id/status`, `PATCH /api/v1/products/:id`, maupun `DELETE /api/v1/products/:id`, karena keempatnya bertanda `isTenantSpecific: true`.
2. Kode pengecekan `const isPlatformAdmin = ['SUPER_ADMIN', 'ADMIN', 'Super Admin'].includes(userRole || '')` pada `ProductCatalogService.update()` (baris 663) dan `ProductCatalogService.remove()` (baris 821) bersifat **dead code / unreachable** dari jalur HTTP eksternal.
3. Jika tim ingin mengaktifkan fitur **Platform Admin Product Takedown / Moderation**, jangan mencabut `isTenantSpecific: true` dari endpoint Seller Center. Buatlah endpoint terpisah di `AdminProductsController` (mis. `PATCH /api/v1/admin/products/:id/takedown`) yang dilindungi izin global `product:manage_all` dengan guard global-only.

## Matriks Proteksi Lengkap (Seluruh 5 Controller)

Seluruh path berada di bawah global prefix `/api/v1` (`src/main.ts` baris 36).

### 1. `ProductCatalogController` (`@Controller('products')`)

| Method & Path | Guard Autentikasi | `@RequirePermissions` | Rate Limit Tier | Ownership / Sovereignty Check | Status Keamanan |
| --- | --- | --- | --- | --- | --- |
| `POST /api/v1/products` | `JwtAuthGuard`, `PermissionsGuard` | `product:create` (`isTenantSpecific: true`) | `mutation` (90/m) | `createProductDto.shopId === vendorId` + `VENDOR_CONTRACT.getShopById` status aktif | **P0-4** (multi-tenant `req.query.shopId` / `x-tenant-id` mismatch) |
| `GET /api/v1/products` | `OptionalJwtAuthGuard` | *(Publik / opsional JWT)* | `public_read` (240/m) | `isOwnerVendor` untuk lihat draft & `statusCounts` | **P0-3** (`X-Shop-Id` / `X-Tenant-Id` spoofing) |
| `GET /api/v1/products/search` | *(Tidak ada)* | *(Publik)* | `public_read` (240/m) | Selalu `isActive: true, deletedAt: null` | Aman (P3: masih `ILIKE`, belum FTS) |
| `GET /api/v1/products/by-slug/:slug` | `OptionalJwtAuthGuard` | *(Publik / opsional JWT)* | `public_read` (240/m) | `isOwnerVendor` jika `isActive: false` | **P0-3** (`X-Shop-Id` spoofing) |
| `GET /api/v1/products/slug/:slug` | `OptionalJwtAuthGuard` | *(Publik / opsional JWT)* | `public_read` (240/m) | Sama seperti `by-slug/:slug` (alias legacy) | **P0-3** (`X-Shop-Id` spoofing) |
| `GET /api/v1/products/:id` | `OptionalJwtAuthGuard` | *(Publik / opsional JWT)* | `public_read` (240/m) | `isOwnerVendor` jika `isActive: false` | **P0-3** (`X-Shop-Id` spoofing) |
| `GET /api/v1/products/id/:id` | `OptionalJwtAuthGuard` | *(Publik / opsional JWT)* | `public_read` (240/m) | Sama seperti `:id` (alias legacy) | **P0-3** (`X-Shop-Id` spoofing) |
| `GET /api/v1/products/:id/related` | *(Tidak ada)* | *(Publik)* | `public_read` (240/m) | Hanya mengembalikan produk terkait `isActive: true, deletedAt: null` | Catatan: bocor jika `:id` sendiri nonaktif (`findOne` pakai `{ internal: true }`) |
| `PATCH /api/v1/products/:id/status` | `JwtAuthGuard`, `PermissionsGuard` | `product:update` (`isTenantSpecific: true`) | `mutation` (90/m) | `product.shopId === vendorId` | **P0-4** + **P1-1** (inline body bypass `ValidationPipe`) |
| `PATCH /api/v1/products/:id` | `JwtAuthGuard`, `PermissionsGuard` | `product:update` (`isTenantSpecific: true`) | `mutation` (90/m) | `product.shopId === vendorId` | **P0-4** + **P1-5** (`categoryId` diabaikan) |
| `DELETE /api/v1/products/:id` | `JwtAuthGuard`, `PermissionsGuard` | `product:delete` (`isTenantSpecific: true`) | `mutation` (90/m) | `product.shopId === vendorId` (soft-delete) | **P0-4** |

### 2. `ProductMediaController` (`@Controller('products/:productId/media')`)

| Method & Path | Guard Autentikasi | `@RequirePermissions` | Rate Limit Tier | Ownership Check | Status Keamanan |
| --- | --- | --- | --- | --- | --- |
| `POST /api/v1/products/:productId/media/image` | **TIDAK ADA** | **TIDAK ADA** | `mutation` (90/m) | **TIDAK ADA** | **P0-1 KRITIS** — Unauthenticated upload + path traversal + 50MB tanpa magic-byte |
| `POST /api/v1/products/:productId/media/video/initiate` | **TIDAK ADA** | **TIDAK ADA** | `mutation` (90/m) | **TIDAK ADA** | **P0-1 KRITIS** — Unauthenticated multipart initiation |
| `POST /api/v1/products/:productId/media/video/complete` | **TIDAK ADA** | **TIDAK ADA** | `mutation` (90/m) | **TIDAK ADA** | **P0-1 KRITIS** — Unauthenticated multipart completion |

### 3. `CategoriesController` (`@Controller('categories')`)

| Method & Path | Guard Autentikasi | `@RequirePermissions` | Rate Limit Tier | Catatan Keamanan |
| --- | --- | --- | --- | --- |
| `GET /api/v1/categories` | *(Tidak ada)* | *(Publik)* | `public_read` (240/m) | Publik |
| `GET /api/v1/categories/tree` | *(Tidak ada)* | *(Publik)* | `public_read` (240/m) | Publik (3 level hirarki) |
| `GET /api/v1/categories/:id` | *(Tidak ada)* | *(Publik)* | `public_read` (240/m) | Publik |
| `POST /api/v1/categories` | `JwtAuthGuard`, `PermissionsGuard` | `category:manage` (global) | `mutation` (90/m) | Aman (tidak ada tenant permission bernama `category:manage`) |
| `PATCH /api/v1/categories/:id` | `JwtAuthGuard`, `PermissionsGuard` | `category:manage` (global) | `mutation` (90/m) | Aman |
| `DELETE /api/v1/categories/:id` | `JwtAuthGuard`, `PermissionsGuard` | `category:manage` (global) | `mutation` (90/m) | **P1-4**: Hard-delete dengan `onDelete: Cascade` menghapus seluruh produk terkait! |

### 4. `BannersController` (`@Controller()`)

| Method & Path (Canonical + Legacy Aliases) | Guard Autentikasi | `@RequirePermissions` | Rate Limit Tier | Status Keamanan |
| --- | --- | --- | --- | --- |
| `GET /api/v1/banners` *(+ `promos`, `api/banners`, `api/promos`)* | *(Tidak ada)* | *(Publik)* | `public_read` (240/m) | Publik (cached 60s in-memory) |
| `PATCH` & `POST /api/v1/banners/:id/click` *(+ `promos/:id/click`, `api/banners/:id/click`)* | *(Tidak ada)* | *(Publik)* | `mutation` (90/m) / `transactional_write` (30/m utk `/promos`) | **P3-2**: Tanpa deduplikasi IP/session (rawan click inflation) |
| `POST /api/v1/admin/banners/media` *(+ `api/admin/banners/media`)* | `JwtAuthGuard`, `PermissionsGuard` | `promotion:manage` | `mutation` (90/m) | **P0-2 KRITIS** (Vendor Takeover) + **P3-3** (legacy uploader tanpa magic-byte) |
| `POST /api/v1/admin/banners` *(+ `api/admin/banners`)* | `JwtAuthGuard`, `PermissionsGuard` | `promotion:manage` | `mutation` (90/m) | **P0-2 KRITIS** (Vendor Takeover) + **P1-2** (`description` 500) + **P1-3** (URL unvalidated) |
| `GET /api/v1/admin/banners/next-sequence` *(+ `api/admin/...`)* | `JwtAuthGuard`, `PermissionsGuard` | `promotion:read` | `public_read` (240/m) | **P0-2** (Vendor dgn `promotion:manage` lolos karena domain fallback `${domain}:manage`!) |
| `GET /api/v1/admin/banners` *(+ `api/admin/banners`)* | `JwtAuthGuard`, `PermissionsGuard` | `promotion:read` | `public_read` (240/m) | **P0-2** (Vendor dgn `promotion:manage` bisa membaca daftar seluruh banner admin!) |
| `PUT` & `PATCH /api/v1/admin/banners/:id` *(+ `api/admin/...`)* | `JwtAuthGuard`, `PermissionsGuard` | `promotion:manage` | `mutation` (90/m) | **P0-2 KRITIS** (Vendor Takeover) |
| `DELETE /api/v1/admin/banners/:id` *(+ `api/admin/...`)* | `JwtAuthGuard`, `PermissionsGuard` | `promotion:manage` | `mutation` (90/m) | **P0-2 KRITIS** (Vendor Takeover) |

> [!NOTE] Status: Planned / RFC v1.0
> **Planned Endpoint (`promo-banner-ordering-2026`)**: `PATCH /api/v1/admin/banners/:id/sequence` akan didaftarkan pada `BannersController` dengan proteksi ketat `@UseGuards(JwtAuthGuard, PermissionsGuard)` dan `@RequirePermissions({ action: 'promotion:manage', isGlobalOnly: true })` (atau permission khusus `banner:manage` setelah mitigasi P0-2), menggunakan `pg_advisory_xact_lock(735202601)` dan error code `BANNER_NOT_FOUND`, `BANNER_SEQUENCE_OUT_OF_BOUNDS`, `BANNER_SEQUENCE_CONFLICT`. Saat ini route ini **belum diimplementasikan** di kode sumber.

### 5. `AdminProductsController` (`@Controller('admin/products')`)

| Method & Path | Guard Autentikasi | `@RequirePermissions` | Rate Limit Tier | Catatan Keamanan |
| --- | --- | --- | --- | --- |
| `GET /api/v1/admin/products/discounts` | `JwtAuthGuard`, `PermissionsGuard` | `product:read_all` (global) | `public_read` (240/m) | Aman dari vendor (tidak ada tenant perm `product:read_all` maupun `product:manage`). Catatan **P2-6**: tidak memfilter `deletedAt: null` & format respons `{ items, total, page, limit, totalPages }`. |

## Peringatan Kerentanan P0 (Wajib Mitigasi Segera)

> [!CAUTION] P0-1: `ProductMediaController` Terbuka Tanpa Autentikasi
> Siapa pun di internet tanpa akun dapat memanggil `POST /api/v1/products/:productId/media/image` dan `video/initiate|complete` menggunakan `PRODUCT_FILE_GATEWAY_TOKEN` milik monolith. Dampak: pengurasan kuota penyimpanan MinIO/S3, upload konten berbahaya (HTML/SVG/polyglot hingga 50MB karena memakai `uploadImageFromRequest`), dan potensi path traversal melalui `:productId` (mis. `../../vendors`).
>
> **Solusi:** Terapkan resep 1 di [Protecting a Catalog Endpoint](../50-guides/protecting-a-catalog-endpoint.md) atau aktifkan blokir WAF sementara di [Data Privacy & Operations Runbook 1](./data-privacy-and-operations.md#runbook-1-mitigasi-darurat-productmediacontroller-tanpa-autentikasi--vendor-banner-takeover).

> [!CAUTION] P0-2: Vendor Banner Takeover melalui Tenant Fallback `promotion:manage`
> Karena `PermissionsGuard` (baris 108–110) mengizinkan tenant permission memenuhi requirement non-tenant, dan `Vendor Owner` serta `Admin Toko` memiliki `promotion:manage` pada `tenant_permissions[shopId]`, **seluruh akun penjual** dapat menghapus, mengubah, atau mengganti Hero Banner utama homepage Larisin (`POST/PUT/PATCH/DELETE /api/v1/admin/banners*`) dengan gambar phishing/redirect berbahaya!
>
> **Solusi:** Tambahkan flag `isGlobalOnly: true` pada `PermissionsGuard` (memeriksa `isPlatformAdminOrStaff` dan menolak fallback `tenantPermissions`) serta pertimbangkan migrasi nama izin banner menjadi `banner:read` & `banner:manage`. Lihat resep 3 di [Protecting a Catalog Endpoint](../50-guides/protecting-a-catalog-endpoint.md).

> [!CAUTION] P0-3: Spoofing Header `X-Shop-Id` / `X-Tenant-Id` pada Endpoint `GET /products*`
> Di `ProductCatalogController` (baris 55–57, 78–80, 91–93, 104–106, 117–119), setiap pengguna login (termasuk `CUSTOMER`) yang mengirim `X-Shop-Id: shp_vendor_001` membuat `userContext.shopId = 'shp_vendor_001'`, sehingga `isOwnerVendor` di `ProductCatalogService` bernilai `true`. Penyerang dapat melihat seluruh katalog draft/nonaktif pesaing beserta `meta.statusCounts` dan meracuni cache `vendor:shp_vendor_001:...`.
>
> **Solusi:** Jangan pernah membaca `x-shop-id`/`x-tenant-id` mentah sebagai identitas pemilik; tentukan `isOwnerVendor` **hanya** melalui `actor.tenantPermissions?.[targetShopId]` yang ditandatangani di dalam JWT. Lihat resep 2 di [Protecting a Catalog Endpoint](../50-guides/protecting-a-catalog-endpoint.md).

> [!CAUTION] P0-4: Multi-Tenant Shop A/B Confusion pada Mutasi Produk
> Jika seorang staf bekerja di Toko A dan Toko B (atau mengirim `req.query.shopId` / `x-tenant-id` berbeda dari `x-shop-id`), `PermissionsGuard.extractShopId()` (baris 113–121) tidak membaca `req.query.shopId` maupun `headers['x-tenant-id']`. Jika `extractShopId()` menghasilkan `undefined`, guard jatuh ke fallback `Object.values(tenantPermissions)` (baris 108) yang hanya memeriksa apakah user punya izin di *salah satu* toko, bukan toko target.
>
> **Solusi:** Sinkronkan ekstraksi `shopId` di `PermissionsGuard` dan controller, tolak `req.query.shopId` untuk mutasi, dan wajibkan verifikasi `actor.tenantPermissions[product.shopId]` terhadap izin aksi terkait sebelum menulis ke database.

## Dokumen Terkait

- [Security Controls & Technical Debt Backlog](./security-controls.md)
- [Data Privacy, Observability & Production Runbooks](./data-privacy-and-operations.md)
- [Protecting a Catalog Endpoint (Copy-Paste Recipes)](../50-guides/protecting-a-catalog-endpoint.md)
- [Error Codes Reference](../30-api-reference/error-codes.md)
