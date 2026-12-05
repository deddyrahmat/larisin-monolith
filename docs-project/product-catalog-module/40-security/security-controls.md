---
title: Security Controls & Technical Debt Backlog
module: product-catalog-module
doc_type: reference
status: stable
owner: "@team-catalog"
last_reviewed: 2026-12-05
source_of_truth:
  - src/main.ts
  - src/app.module.ts
  - src/core/guards/permissions.guard.ts
  - src/core/security/api-rate-limit.guard.ts
  - src/core/infrastructure/file-gateway/file-gateway.module.ts
  - src/core/infrastructure/file-gateway/file-uploader.service.ts
  - src/core/infrastructure/file-gateway/media-upload.policy.ts
  - src/core/validators/safe-storage-url.validator.ts
  - src/modules/product-catalog/controller/product-catalog.controller.ts
  - src/modules/product-catalog/controller/product-media.controller.ts
  - src/modules/product-catalog/controller/category.controller.ts
  - src/modules/product-catalog/controller/banner.controller.ts
  - src/modules/product-catalog/controller/admin-product.controller.ts
  - src/modules/product-catalog/service/product-catalog.service.ts
  - src/modules/product-catalog/service/banner.service.ts
  - src/modules/product-catalog/service/category.service.ts
  - src/modules/product-catalog/service/product-event.listener.ts
  - src/modules/product-catalog/contract/product-contract.impl.ts
  - src/modules/product-catalog/dto/product.dto.ts
  - src/modules/product-catalog/dto/banner.dto.ts
  - src/prisma/product-catalog/schema.prisma
---

# Security Controls & Technical Debt Backlog

Dokumen ini memetakan seluruh kontrol pertahanan berlapis (*Defense-in-Depth*) yang saat ini beroperasi di `ProductCatalogModule`, mengidentifikasi celah implementasi secara jujur, serta menyediakan daftar **23 temuan Security & Technical Debt (P0–P3)** yang seluruhnya terverifikasi hingga ke path file dan nomor baris kode sumber.

## Arsitektur Defense-in-Depth

```mermaid
flowchart LR
    CLIENT["Klien (Web / Mobile / Seller / Admin)"] --> L1["Layer 1: CORS & Fastify Multipart (50MB) + ValidationPipe"]
    L1 --> L2["Layer 2: ApiRateLimitGuard (Redis / Bounded Memory FIFO)"]
    L2 --> L3["Layer 3: JwtAuthGuard & PermissionsGuard (Portal Segregation)"]
    L3 --> L4["Layer 4: Business Rules (VENDOR_CONTRACT, Vendor Sovereignty, Decimal)"]
    L4 --> L5["Layer 5: Persistence & File Gateway (PRODUCT_FILE_GATEWAY_TOKEN)"]
```

### Layer 1: Transport, CORS & Input Validation (`src/main.ts`)

- **CORS Allowlist**: Dikonfigurasi pada `src/main.ts` (baris 38–95) dengan `credentials: true` dan `allowedHeaders` mencakup `X-Shop-Id`, `X-Tenant-Id`, `Authorization`, `Idempotency-Key`, serta `exposedHeaders` mencakup `Retry-After`, `X-RateLimit-*`, `X-Trace-Id`.
- **Global `ValidationPipe`**: Terpasang di `src/main.ts` (baris 97) dengan `{ whitelist: true, transform: true }`. Seluruh endpoint mutasi di `ProductCatalogModule` (termasuk `PATCH /products/:id/status` yang telah dimigrasi ke class DTO `UpdateProductStatusDto` pada **`P1-1 FIXED`**) kini melalui `whitelist` dan validasi `class-validator` secara penuh.
- **Multipart Global Limit**: `@fastify/multipart` di `src/main.ts` (baris 26–30) menetapkan batas 50MB secara global untuk kebutuhan upload video/dokumen. Controller gambar **wajib** membatasi ulang per-endpoint via `FileUploaderService.uploadWithPolicy()`.

### Layer 2: Distributed Tiered Rate Limiting (`ApiRateLimitGuard`)

Terdaftar sebagai `APP_GUARD` di `src/app.module.ts` (baris 49) dan diimplementasikan di `src/core/security/api-rate-limit.guard.ts`:

- **Primary Store**: Redis atomic `INCR`/`EXPIRE` (DB 0) agar kuota konsisten lintas instance.
- **Fallback Store**: Bounded FIFO in-memory `Map` (maks. `20.000` key, eviksi 10% tertua tanpa `.clear()` global) sehingga tidak pernah *fail-open* saat Redis restart.
- **Anti-IP-Spoofing**: Memakai `resolveTrustedClientIp()` (prioritas `cf-connecting-ip`, mengabaikan leftmost `X-Forwarded-For` palsu).
- **Klasifikasi Tier pada Route Katalog**:
  - `GET /api/v1/products*`, `/categories*`, `/banners`, `/admin/*` → **`public_read`** (default **240 req/60 detik**).
  - `POST/PUT/PATCH/DELETE /api/v1/products*`, `/categories*`, `/admin/banners*`, `/banners/:id/click` → **`mutation`** (default **90 req/60 detik**).
  - `POST/PATCH /api/v1/promos/:id/click` → **`transactional_write`** (default **30 req/60 detik**) karena path mengandung `/promos` (baris 90).
  - **Media Upload Rate Limiting (`MediaUploadRateLimiter`) — ✅ AKTIF**: Terpasang di `ProductMediaController` (`scope = 'product-catalog'`, key `ratelimit:media-upload:product-catalog:{userId}`, default **30 req/60s**, konfigurabel via `MEDIA_UPLOAD_RATE_LIMIT_PRODUCT_MAX`) dan `BannersController.uploadMedia()` (`scope = 'default'`, key `ratelimit:media-upload:{userId}`, default **15 req/60s**, konfigurabel via `MEDIA_UPLOAD_RATE_LIMIT_MAX` & `MEDIA_UPLOAD_RATE_LIMIT_WINDOW_SEC`). Menggunakan Redis atomic `INCR`/`EXPIRE` + fallback in-memory terbatas 10.000 key FIFO.

### Layer 3: Autentikasi, RBAC & Portal Segregation

- **`JwtAuthGuard` & `OptionalJwtAuthGuard`**: Memverifikasi HS256 JWT Access Token (`JWT_SECRET`, `typ='access'`, `aud`).
- **`PermissionsGuard`** (`src/core/guards/permissions.guard.ts`): Menegakkan Strict Portal Segregation dua arah — Direction 1 (`isTenantSpecific && isPlatformAdminOrStaff → false`) dan Direction 2 (`isGlobalOnly: true` → wajib Platform Admin/Staff, tidak pernah fallback ke `tenant_permissions`, **`P0-2 FIXED`**) serta verifikasi ketat `resolveVerifiedMutationShopId()` untuk multi-shop vendor (**`P0-4 FIXED`**). Lihat matriks lengkap di [Permission Catalog](./permission-catalog.md).

### Layer 4: Domain Integrity (`VENDOR_CONTRACT`, Vendor Sovereignty & `Decimal`)

- **Verifikasi Status Toko (`VENDOR_CONTRACT.getShopById`)**: Saat `ProductCatalogService.create()` (baris 80–95), sistem memanggil `vendorContract.getShopById(vendorId)` secara sinkron dan hanya mengizinkan pembuatan produk bila `shop.status === 'ACTIVE_VERIFIED' || shop.status === 'ACTIVE_BASIC'`. Toko yang `PENDING`, `SUSPENDED`, atau `REJECTED` ditolak dengan `400 BAD_REQUEST`.
- **Vendor Sovereignty (`P0-3 FIXED`)**: Produk nonaktif (`isActive: false`) tidak ditampilkan di katalog publik maupun panel admin marketplace, dan mengembalikan `404 PRODUCT_NOT_FOUND` pada `findBySlug()`, `findOne()`, serta `getRelated()` kecuali pemanggil lulus `isAuthorizedShopCatalogReader()` berbasis klaim JWT murni (`buildPublicReadUserContext()` — tanpa pernah membaca header klien `X-Shop-Id`/`X-Tenant-Id`).
- **Presisi Harga (`Decimal`)**: Kolom `Product.price` dan `ProductVariant.priceOffset` disimpan sebagai `Decimal` PostgreSQL (`src/prisma/product-catalog/schema.prisma` baris 34, 112), sementara presentasi publik di `toPublicProduct()` (`src/modules/product-catalog/presenter/product.presenter.ts` baris 25–26) mengonversi ke `Number` Rupiah bulat (`Math.round(basePrice - (basePrice * discountPercent) / 100)`).

### Layer 5: File Gateway Token Isolation & Fallback Caveat

- `ProductCatalogModule` mendaftarkan `FileGatewayModule.register('PRODUCT_FILE_GATEWAY_TOKEN')` (`src/modules/product-catalog/product-catalog.module.ts` baris 25) agar upload produk/banner memakai token khusus modul katalog ke `FILE_GATEWAY_BASE_URL` (`http://127.0.0.1:8001/api/v1`).

> [!NOTE] Status Remediasi (2026-12-05)
> Fallback token lintas-modul pada `src/core/infrastructure/file-gateway/file-gateway.module.ts` telah **DIHAPUS (P1-6 FIXED)**. Kini `FileGatewayModule.register(tokenEnvKey)` menerapkan *strict least-privilege token isolation* dan melakukan *fail-fast* saat startup apabila env `tokenEnvKey` milik modul terkait belum dikonfigurasi.

## Daftar Lengkap Security & Technical Debt Backlog (23 Temuan Terverifikasi)

Seluruh 23 temuan berikut diprioritaskan berdasarkan dampak bisnis, eksploitabilitas, dan integritas data (status remediasi diperbarui per 2026-12-05):

| ID | Prioritas | Status | Judul Temuan | File Sumber & Remediasi Aktual | Risiko / Dampak Bisnis |
| --- | --- | --- | --- | --- | --- |
| **P0-1** | **P0** | **FIXED** | `ProductMediaController` tanpa Guard autentikasi, ownership check, sanitasi `:productId`, magic-byte check, maupun `MediaUploadRateLimiter` | `product-media.controller.ts`, `product-media.dto.ts`, `media-upload.policy.ts` — Dipasang `JwtAuthGuard`, `PermissionsGuard` (`product:update` / `product:create` tenant-specific), regex `SAFE_PRODUCT_ID_REGEX`, cek kepemilikan DB, `MediaUploadRateLimiter`, class DTO video, dan migrasi ke `uploadWithPolicy()` | Mencegah banjir MinIO (50MB/req), polyglot/XSS upload, dan path traversal `:productId` |
| **P0-2** | **P0** | **FIXED** | Vendor Banner Takeover pada `/admin/banners*` akibat fallback tenant permission `promotion:manage` | `require-permissions.decorator.ts`, `permissions.guard.ts`, `banner.controller.ts`, `category.controller.ts`, `admin-product.controller.ts` — Ditambahkan `isGlobalOnly: true` (Strict Portal Segregation Direction 2: wajib Platform Admin/Staff, tidak pernah fallback ke `tenant_permissions`) | Mencegah `Vendor Owner` & `Admin Toko` memodifikasi Hero Banner global / kategori / endpoint admin |
| **P0-3** | **P0** | **FIXED** | Spoofing header `X-Shop-Id` / `X-Tenant-Id` membobol `isOwnerVendor` di 5 endpoint `GET /products*` | `product-catalog.controller.ts`, `catalog-query.policy.ts` (`SYNC-01`) — `buildPublicReadUserContext()` hanya memakai klaim JWT + least-privilege `CATALOG_READ_PERMISSIONS` (staf Keuangan Toko diblokir) | Mencegah kebocoran produk draft/nonaktif, `meta.statusCounts`, dan cache poisoning |
| **P0-4** | **P0** | **FIXED** | Multi-Tenant Shop A/B Confusion pada mutasi produk | `permissions.guard.ts`, `catalog-query.policy.ts`, `product-catalog.controller.ts` — Multi-shop vendor tanpa `x-shop-id`/`body.shopId` ditolak di Guard; `resolveVerifiedMutationShopId()` memverifikasi aksi spesifik di `tenantPermissions` serta menghapus fallback `x-tenant-id`, `req.query.shopId`, dan `actor.userId` | Mencegah mutasi lintas toko pada akun staf multi-toko |
| **P0-5** | **P0** | **FIXED** | Pengurangan stok asinkron tanpa `WHERE stock >= qty`, mengabaikan `ProductVariant.stock`, dan `checkStockAvailability` TOCTOU | `product.contract.ts`, `product-contract.impl.ts`, `parent-order.service.ts`, `order.service.ts`, `product-event.listener.ts` — Diimplementasikan `reserveStockAtomic()` & `releaseStockAtomic()` sinkron dalam transaksi Prisma (deadlock-safe sorting + dukungan `variantId` + Saga rollback saat transaksi order gagal), `stockReserved: true` mencegah double-decrement di listener, dan `checkStockAvailability` memvalidasi `isActive`, `deletedAt`, & `variantId` | Mencegah overselling flash sale, stok negatif (`stock < 0`), dan menjaga konsistensi stok varian |
| **P1-1** | **P1** | **FIXED** | `PATCH /products/:id/status` memakai inline object type melewati `ValidationPipe({ whitelist: true })` | `product.dto.ts` (`UpdateProductStatusDto`), `product-catalog.controller.ts` — Meneruskan hanya `{ isActive, status }` ke `productsService.update()` | Mencegah mass-assignment `price`, `discountPercent`, `stock` via toggle status |
| **P1-2** | **P1** | **FIXED** | `CreateBannerDto.description` tidak ada di model Prisma `Banner` → memicu HTTP 500 | `banner.dto.ts`, `banner.service.ts` — Field `description` dihapus dan objek `data` Prisma di `create()`/`update()` dibangun secara eksplisit | Menghilangkan crash HTTP 500 akibat properti tidak dikenal |
| **P1-3** | **P1** | **FIXED** | Tidak ada validasi `@IsSafeStorageUrl()` / skema URL pada `Product.images` dan `Banner` (`imageUrl`, `mobileImageUrl`, `clickUrl`) | `product.dto.ts`, `banner.dto.ts`, `PromosPage.tsx` — Dipasang `@IsSafeStorageUrl({ each: true })`, `@IsSafeStorageUrl()`, dan regex `SAFE_BANNER_CLICK_URL_REGEX` (`/^(?:\/(?!\/)[^\s]*\|https:\/\/[^\s]+)$/`) | Mencegah Stored XSS (`javascript:`), Open Redirect (`//evil.com`), dan SSRF/hotlinking |
| **P1-4** | **P1** | **FIXED** | Hard-delete `Category` dengan `onDelete: Cascade` menghapus permanen seluruh produk di bawahnya | `schema.prisma` (`onDelete: Restrict`), `category.service.ts`, `category.dto.ts`, `CategoriesPage.tsx` — Menolak hapus kategori jika `childrenCount > 0 \|\| productCount > 0`, validasi unik `slug` (`409`), anti-cycle, dan batas kedalaman max 3 level | Mencegah penghapusan massal produk secara tidak sengaja *(Jalankan migrasi DB `prisma db push` / `migrate` pada environment DB target)* |
| **P1-5** | **P1** | **FIXED** | `ProductCatalogService.update()` mengabaikan `categoryId` & melakukan `deleteMany` destruktif pada `ProductVariant` | `product-catalog.service.ts`, `catalog-query.policy.ts` (`computeVariantUpdatePlan`), `product.dto.ts`, `ProductFormPage.tsx` — Memvalidasi & menyimpan perubahan `categoryId`, serta menerapkan diff/upsert non-destruktif yang mempertahankan CUID `ProductVariant.id` | Memperbaiki pemindahan kategori & mencegah referensi keranjang/order putus saat edit produk |
| **P1-6** | **P1** | **FIXED** | `FileGatewayModule.register()` fallback token lintas-modul | `file-gateway.module.ts` — Fallback `CHAT_FILE_GATEWAY_TOKEN` & `PRODUCT_FILE_GATEWAY_TOKEN` dihapus; fail-fast saat token modul kosong | Menegakkan isolasi token least-privilege antar-modul |
| **P2-1** | **P2** | **FIXED** | `ShopAuditPublisher` payload key mismatch (`diff` & `targetName` vs `changes` & `targetLabel`) | `product-catalog.service.ts`, `vendor.service.ts`, `shop-activity-audit.listener.ts` — Seluruh emitter produk & toko mengirim `targetType`, `targetLabel`, dan `changes: { before, after }`; listener juga memiliki normalisasi defensif untuk fallback legacy | Jejak audit mutasi produk, promo, & profil toko terekam utuh di `shop_activity_logs` |
| **P2-2** | **P2** | **FIXED** | Cache key collision pada `catalogCache` | `catalog-query.policy.ts`, `lru-ttl-cache.ts` (`SYNC-02`) — Canonical cache key 13 field + bounded `LruTtlCache` | Mencegah hasil filter katalog basi/tercampur |
| **P2-3** | **P2** | **PARTIAL** | Stale `catalogCache` pasca event listener & mutasi kategori + multi-replica Redis cache | `product-event.listener.ts` (`SYNC-02`) — Event-driven invalidation aktif untuk rating, order, stok, & kategori *(migrasi ke Redis pub/sub saat horizontal scaling)* | Menjaga cache tetap segar pasca mutasi |
| **P2-4** | **P2** | **FIXED** | Race condition (TOCTOU) urutan banner `ACTIVE` & reorder atomik | `banner.service.ts`, `banner.controller.ts` — `pg_advisory_xact_lock(735202601)` + `PATCH /api/v1/admin/banners/:id/sequence` | Mencegah konflik urutan banner `ACTIVE` pada akses paralel |
| **P2-5** | **P2** | **FIXED** | Dead code `isPlatformAdmin` di `ProductCatalogService.update()`/`remove()` & endpoint moderasi produk admin | `product-catalog.service.ts`, `admin-product.controller.ts`, `remote-admin/src/services/adminCatalog.service.ts` — Dead branch `isPlatformAdmin` dihapus dari method tenant; ditambahkan `DELETE /api/v1/admin/products/:id` & `PATCH /api/v1/admin/products/:id/status` dengan `product:manage_all` + `isGlobalOnly: true` | Moderasi/takedown produk oleh Platform Admin berjalan bersih tanpa melanggar Strict Portal Segregation |
| **P2-6** | **P2** | **FIXED** | Kebocoran error mentah Prisma (`P2002`) & inkonsistensi `AdminProductsController.getDiscountedProducts()` | `product-catalog.service.ts` (`SYNC-06` + catch `P2002` → `409 ConflictAppException`), `category.service.ts` | Envelope `{ data, meta }` seragam + `409 CONFLICT` bersih untuk slug duplikat |
| **P2-7** | **P2** | **FIXED** | Tidak ada event listener sinkronisasi `shopName` saat vendor mengubah nama toko | `vendor.service.ts` (`vendor.shop.updated`), `product-event.listener.ts` (`handleVendorShopUpdated`) — Memperbarui `products.shopName` secara massal & menginvalidasi `catalogCache` | Etalase & kartu produk otomatis menampilkan nama toko terbaru tanpa data basi |
| **P3-1** | **P3** | Open | Kolom `searchVector` (`tsvector`) belum dimanfaatkan | `product-catalog.service.ts`, `schema.prisma` | Optimasi pencarian full-text skala besar |
| **P3-2** | **P3** | Open | Deduplikasi `banners/:id/click` & depresiasi alias legacy `api/*` | `banner.controller.ts`, `banner.service.ts` | Mencegah click inflation & merapikan routing legacy |
| **P3-3** | **P3** | **FIXED** | `BannersController.uploadMedia()` masih memakai `uploadImageFromRequest()` legacy | `banner.controller.ts`, `media-upload.policy.ts` — Migrasi ke `uploadWithPolicy()` + `MediaUploadRateLimiter` | Magic-byte, dimensi anti-bomb, dan rate limit aktif untuk upload banner |
| **P3-4** | **P3** | **FIXED** | 0% Automated Test Coverage di `src/modules/product-catalog/` | `catalog-query.policy.spec.ts` (24), `product-catalog-filter.spec.ts` (13), `product-security-backlog.spec.ts` (22), `banner-sequence.policy.spec.ts` (9), `media-upload-rate-limiter.service.spec.ts` (4) | **72 automated unit tests** aktif & hijau (`oxlint --type-aware` 0 errors, `typecheck` 0 errors) |
| **P3-5** | **P3** | **PARTIAL** | `ProductImage.publicId` menyimpan URL mentah & `getRelated()` over-fetch | `product-catalog.service.ts` (`SYNC-01`) — `getRelated()` sudah memakai proyeksi ringan + blokir draft *(orphan MinIO cleanup via `fileId` tersisa)* | Mengurangi over-fetch dan mencegah kebocoran produk draft |

> [!NOTE] Status Implementasi `P2-4` (`promo-banner-ordering-2026` — FIXED)
> Remediasi temuan **P2-4** telah diimplementasikan penuh dan diverifikasi oleh `banner-sequence.policy.spec.ts` (9 unit tests): endpoint `PATCH /api/v1/admin/banners/:id/sequence` memperoleh `pg_advisory_xact_lock(735202601)` di dalam transaksi Prisma, memvalidasi rentang urutan secara atomik, dan mengembalikan kode error terstandar `BANNER_NOT_FOUND`, `BANNER_SEQUENCE_OUT_OF_BOUNDS`, atau `BANNER_SEQUENCE_CONFLICT` (lihat catatan desain di [ADR-0007](../90-decisions/ADR-0007-planned-banner-sequence-ordering-advisory-lock.md)).

## Dokumen Terkait

- [Permission Catalog & Endpoint Protection Matrix](./permission-catalog.md)
- [Data Privacy, Observability & Production Runbooks](./data-privacy-and-operations.md)
- [Protecting a Catalog Endpoint](../50-guides/protecting-a-catalog-endpoint.md)
- [Common Pitfalls](../50-guides/common-pitfalls.md)
- [ADR-0007 Planned Banner Sequence Ordering](../90-decisions/ADR-0007-planned-banner-sequence-ordering-advisory-lock.md)
