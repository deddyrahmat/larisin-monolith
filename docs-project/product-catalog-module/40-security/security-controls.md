---
title: Security Controls & Technical Debt Backlog
module: product-catalog-module
doc_type: reference
status: stable
owner: "@team-catalog"
last_reviewed: 2026-11-24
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
- **Global `ValidationPipe`**: Terpasang di `src/main.ts` (baris 97) dengan `{ whitelist: true, transform: true }`. Catatan: `forbidNonWhitelisted` tidak aktif dan tidak ada `exceptionFactory` kustom, sehingga DTO class mentah tetap aman dari field tambahan, **tetapi** parameter `@Body()` bertipe inline object (seperti `PATCH /products/:id/status`) melewati `whitelist` sepenuhnya!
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
  - **Gap**: `MediaUploadRateLimiter` (15 req/60 detik per user di `src/core/infrastructure/file-gateway/media-upload-rate-limiter.service.ts`) **belum dipasang** di `ProductMediaController` maupun `BannersController.uploadMedia()`.

### Layer 3: Autentikasi, RBAC & Portal Segregation

- **`JwtAuthGuard` & `OptionalJwtAuthGuard`**: Memverifikasi HS256 JWT Access Token (`JWT_SECRET`, `typ='access'`, `aud`).
- **`PermissionsGuard`** (`src/core/guards/permissions.guard.ts`): Menegakkan Strict Portal Segregation (`isTenantSpecific && isPlatformAdminOrStaff → false`). Detail lengkap celah P0-2 (`promotion:manage` fallback) dan P0-4 (Shop A/B confusion) dibahas di [Permission Catalog](./permission-catalog.md).

### Layer 4: Domain Integrity (`VENDOR_CONTRACT`, Vendor Sovereignty & `Decimal`)

- **Verifikasi Status Toko (`VENDOR_CONTRACT.getShopById`)**: Saat `ProductCatalogService.create()` (baris 80–95), sistem memanggil `vendorContract.getShopById(vendorId)` secara sinkron dan hanya mengizinkan pembuatan produk bila `shop.status === 'ACTIVE_VERIFIED' || shop.status === 'ACTIVE_BASIC'`. Toko yang `PENDING`, `SUSPENDED`, atau `REJECTED` ditolak dengan `400 BAD_REQUEST`.
- **Vendor Sovereignty**: Produk nonaktif (`isActive: false`) tidak ditampilkan di katalog publik maupun panel admin marketplace, dan mengembalikan `404 PRODUCT_NOT_FOUND` pada `findBySlug()` / `findOne()` kecuali pemanggil adalah `isOwnerVendor` (terkena celah P0-3 spoofing `X-Shop-Id`).
- **Presisi Harga (`Decimal`)**: Kolom `Product.price` dan `ProductVariant.priceOffset` disimpan sebagai `Decimal` PostgreSQL (`src/prisma/product-catalog/schema.prisma` baris 34, 112), sementara presentasi publik di `toPublicProduct()` (`src/modules/product-catalog/presenter/product.presenter.ts` baris 25–26) mengonversi ke `Number` Rupiah bulat (`Math.round(basePrice - (basePrice * discountPercent) / 100)`).

### Layer 5: File Gateway Token Isolation & Fallback Caveat

- `ProductCatalogModule` mendaftarkan `FileGatewayModule.register('PRODUCT_FILE_GATEWAY_TOKEN')` (`src/modules/product-catalog/product-catalog.module.ts` baris 25) agar upload produk/banner memakai token khusus modul katalog ke `FILE_GATEWAY_BASE_URL` (`http://127.0.0.1:8001/api/v1`).

> [!WARNING] Implementation Note
> Pada `src/core/infrastructure/file-gateway/file-gateway.module.ts` (baris 22–25), jika env `tokenEnvKey` kosong, factory diam-diam melakukan fallback:
> `configService.get(tokenEnvKey) || configService.get('CHAT_FILE_GATEWAY_TOKEN') || configService.get('PRODUCT_FILE_GATEWAY_TOKEN')`.
> Artinya: (1) jika `PRODUCT_FILE_GATEWAY_TOKEN` lupa diisi, katalog akan memakai token chat secara diam-diam (lihat [Media Attachments & Chunked Video Chat Module](../../chat-module/20-business-flows/media-attachments-and-chunked-video.md)); dan (2) jika modul lain (`blog`, `review`, `order`) lupa mengisi tokennya sendiri, modul tersebut bisa memakai `PRODUCT_FILE_GATEWAY_TOKEN`. Di lingkungan Staging/Production, pastikan **seluruh** variabel `*_FILE_GATEWAY_TOKEN` diisi nilai unik per modul dan hapus fallback lintas-modul ini.

## Daftar Lengkap Security & Technical Debt Backlog (23 Temuan Terverifikasi)

Seluruh 23 temuan berikut diprioritaskan berdasarkan dampak bisnis, eksploitabilitas, dan integritas data:

| ID | Prioritas | Judul Temuan | File Sumber & Baris Aktual | Risiko / Dampak Bisnis | Rekomendasi Remediasi |
| --- | --- | --- | --- | --- | --- |
| **P0-1** | **P0** | `ProductMediaController` sepenuhnya tanpa Guard autentikasi, ownership check, sanitasi `:productId`, magic-byte check, maupun `MediaUploadRateLimiter` | `src/modules/product-catalog/controller/product-media.controller.ts` (L12–L64) | Siapa pun di internet dapat membanjiri MinIO (hingga 50MB/req), mengunggah file polyglot/XSS, atau melakukan path traversal via `:productId` | Pasang `JwtAuthGuard`, `PermissionsGuard`, validasi kepemilikan `productId`, regex `^[a-zA-Z0-9_-]{8,64}$`, `MediaUploadRateLimiter`, dan migrasi ke `uploadWithPolicy()` |
| **P0-2** | **P0** | Vendor Banner Takeover pada `/admin/banners*` akibat fallback tenant permission `promotion:manage` | `src/modules/product-catalog/controller/banner.controller.ts` (L58–L149); `src/core/guards/permissions.guard.ts` (L108–L110); `scripts/seed/seed-user.ts` (L1926, L1956, L1976, L1994) | Setiap `Vendor Owner` & `Admin Toko` dapat membaca, membuat, mengubah, mengunggah gambar, atau menghapus Hero Banner global homepage | Tambah opsi `isGlobalOnly: true` di `PermissionsGuard` (blokir non-platform staff & nonaktifkan fallback `tenantPermissions`); pertimbangkan rename izin ke `banner:manage` |
| **P0-3** | **P0** | Spoofing header `X-Shop-Id` / `X-Tenant-Id` membobol `isOwnerVendor` di 5 endpoint `GET /products*` | `src/modules/product-catalog/controller/product-catalog.controller.ts` (L53–L59, L76–L82, L89–L95, L102–L108, L115–L121); `src/modules/product-catalog/service/product-catalog.service.ts` (L278–L287, L562–L570, L602–L610) | Akun `CUSTOMER` terautentikasi dapat mengintip produk draft/nonaktif pesaing, `meta.statusCounts`, dan meracuni `catalogCache` key `vendor:<shopId>` | Hapus pembacaan header `x-shop-id`/`x-tenant-id` untuk `userContext.shopId`; tentukan `isOwnerVendor` **hanya** dari klaim JWT `tenant_permissions[shopId]` |
| **P0-4** | **P0** | Multi-Tenant Shop A/B Confusion akibat ketidaksinkronan `extractShopId()` di Guard vs resolusi `vendorId` di Controller | `src/modules/product-catalog/controller/product-catalog.controller.ts` (L40–L46, L139–L145, L165–L171, L190–L195); `src/core/guards/permissions.guard.ts` (L80–L90, L108–L121); `src/core/decorators/current-actor.decorator.ts` (L33–L44) | Jika `extractShopId()` menghasilkan `undefined`, guard fallback ke *sembarang* toko di `tenantPermissions`; `req.query.shopId` & `x-tenant-id` lolos ke controller tanpa dicek guard | Wajibkan verifikasi `actor.tenantPermissions[targetShopId]` untuk aksi spesifik (`product:create/update/delete`), hapus fallback `req.query.shopId` & `actor.userId` |
| **P0-5** | **P0** | Pengurangan stok asinkron tanpa `WHERE stock >= qty`, mengabaikan `ProductVariant.stock`, dan `checkStockAvailability` TOCTOU | `src/modules/product-catalog/service/product-event.listener.ts` (L53–L94); `src/modules/product-catalog/contract/product-contract.impl.ts` (L44–L67) | Overselling saat flash sale, stok menjadi negatif (`stock < 0`), stok varian tidak pernah berkurang saat checkout atau kembali saat cancel | Sediakan metode kontrak sinkron `reserveStockAtomic()` memakai `updateMany({ where: { id, stock: { gte: qty }, isActive: true, deletedAt: null } })` + dukungan `variantId` dalam transaksi |
| **P1-1** | **P1** | `PATCH /products/:id/status` memakai inline object type sehingga melewati `ValidationPipe({ whitelist: true })` | `src/modules/product-catalog/controller/product-catalog.controller.ts` (L130–L154) | Mass-assignment: caller dapat menyisipkan `price`, `discountPercent`, `stock`, `name` pada endpoint toggle status | Ganti inline type dengan class `UpdateProductStatusDto` (`isActive`, `status`, `shopId`) dan kirim hanya field status ke service |
| **P1-2** | **P1** | `CreateBannerDto.description` tidak ada di model Prisma `Banner` → memicu HTTP 500 | `src/modules/product-catalog/dto/banner.dto.ts` (L14–L16); `src/modules/product-catalog/service/banner.service.ts` (L208–L210, L295–L298); `src/prisma/product-catalog/schema.prisma` (L130–L149) | Setiap request admin/API yang menyertakan `description` crash dengan `PrismaClientValidationError` (HTTP 500) | Hapus `description` dari `CreateBannerDto` atau tambahkan kolom `description String?` di `schema.prisma` + migrasi DB, dan bangun objek `data` secara eksplisit |
| **P1-3** | **P1** | Tidak ada validasi `@IsSafeStorageUrl()` / skema URL pada `Product.images` dan `Banner` (`imageUrl`, `mobileImageUrl`, `clickUrl`) | `src/modules/product-catalog/dto/product.dto.ts` (L134–L140, L203–L209); `src/modules/product-catalog/dto/banner.dto.ts` (L18–L26) | Potensi Stored XSS (`javascript:` pada `clickUrl`), Open Redirect, dan hotlinking/SSRF URL eksternal tak tepercaya | Pasang `@IsSafeStorageUrl({ each: true })` pada `images`, `@IsSafeStorageUrl()` pada `imageUrl`/`mobileImageUrl`, dan validator skema path relatif / `https:` untuk `clickUrl` |
| **P1-4** | **P1** | Hard-delete `Category` dengan `onDelete: Cascade` menghapus permanen seluruh produk di bawahnya | `src/prisma/product-catalog/schema.prisma` (L68); `src/modules/product-catalog/service/category.service.ts` (L139–L162) | Penghapusan 1 kategori secara tidak sengaja memusnahkan puluhan–ratusan produk & merusak referensi historis order/wishlist | Ubah `onDelete: Cascade` menjadi `onDelete: Restrict` di Prisma dan tambahkan pengecekan `productCount > 0 \|\| childrenCount > 0` sebelum delete di `CategoriesService.remove()` |
| **P1-5** | **P1** | `ProductCatalogService.update()` mengabaikan `categoryId` & melakukan `deleteMany` destruktif pada `ProductVariant` | `src/modules/product-catalog/service/product-catalog.service.ts` (L698–L748) | Vendor gagal memindahkan kategori produk (silent ignore), dan edit varian mengganti seluruh CUID `ProductVariant.id` sehingga memutus referensi keranjang/order | Petakan `categoryId` (dengan validasi eksistensi kategori) dan ubah update varian menjadi diff/upsert berdasarkan `id`/`sku` |
| **P1-6** | **P1** | `FileGatewayModule.register()` fallback token lintas-modul (`CHAT_FILE_GATEWAY_TOKEN` / `PRODUCT_FILE_GATEWAY_TOKEN`) | `src/core/infrastructure/file-gateway/file-gateway.module.ts` (L22–L25) | Pelanggaran *least-privilege token isolation* antar-modul bila satu variabel env tidak terset | Fail-fast saat env `tokenEnvKey` kosong tanpa fallback ke token modul lain |
| **P2-1** | **P2** | `ShopAuditPublisher` payload key mismatch (`diff` & `targetName` vs `changes` & `targetLabel`) | `src/modules/product-catalog/service/product-catalog.service.ts` (L205–L234, L778–L808, L847–L859); `src/modules/vendor/service/shop-activity-audit.listener.ts` (L15–L46) | Jejak audit mutasi produk/promo di `shop_activity_logs` kehilangan `targetType`, `targetLabel`, dan data `changes` (*before/after*) | Ubah pemanggilan `shopAuditPublisher.emit()` agar mengirim `targetType: 'PRODUCT'`, `targetLabel: product.name`, dan `changes` (sesuai struktur `computeDiff`) |
| **P2-2** | **P2** | Cache key collision pada `catalogCache` (parameter `minRating` & `slug` terlewat; vendor key melewatkan filter harga/stok/diskon) | `src/modules/product-catalog/service/product-catalog.service.ts` (L290–L292) | Pengguna mendapat hasil filter katalog yang salah selama 15–30 detik (mis. filter `minRating=5` mengembalikan cache tanpa `minRating`) | Sertakan seluruh field `FindProductsDto` secara deterministik (`JSON.stringify` sorted entries / canonical key builder) |
| **P2-3** | **P2** | Stale `catalogCache` pasca event listener & mutasi kategori + cache in-memory tidak terdistribusi antar replika | `src/modules/product-catalog/service/product-event.listener.ts` (L11–L94); `src/modules/product-catalog/service/category.service.ts` (L18–L162); `src/modules/product-catalog/service/product-catalog.service.ts` (L31–L56); `src/modules/product-catalog/service/banner.service.ts` (L10–L17) | Stok habis, rating baru, atau kategori berubah tetap tampil basi hingga 30–60 detik dan tidak konsisten di deployment multi-replica | Panggil `invalidateCatalogCache()` dari listener & `CategoriesService`; migrasikan cache ke Redis dengan pub/sub invalidation saat horizontal scaling |
| **P2-4** | **P2** | Race condition (TOCTOU) urutan banner `ACTIVE` & belum tersedianya endpoint reorder atomik (RFC v1.0) | `src/modules/product-catalog/service/banner.service.ts` (L178–L206, L272–L293); `src/prisma/product-catalog/schema.prisma` (L130–L149) | Dua request admin bersamaan bisa menciptakan dua banner `ACTIVE` dengan `sequence` sama; belum ada drag-and-drop atomic reorder | Implementasikan RFC `promo-banner-ordering-2026`: partial unique index + `pg_advisory_xact_lock(735202601)` + `PATCH /api/v1/admin/banners/:id/sequence` |
| **P2-5** | **P2** | Dead code `isPlatformAdmin` di `ProductCatalogService.update()`/`remove()` & 2 global permissions unused (`product:manage_all`, `category:read`) | `src/modules/product-catalog/service/product-catalog.service.ts` (L663, L821); `src/core/guards/permissions.guard.ts` (L72–L75); `scripts/seed/seed-user.ts` (L1922–L1923) | Kebingungan engineer bahwa admin dapat memoderasi produk lewat `PATCH/DELETE /products/:id` padahal terblokir di guard | Bersihkan dead branch `isPlatformAdmin` dari method tenant dan bangun endpoint moderasi terpisah di `AdminProductsController` dengan `product:manage_all` |
| **P2-6** | **P2** | Kebocoran error mentah Prisma (`P2002`, `P2003`, `P2025`) ke HTTP 500 & inkonsistensi `AdminProductsController.getDiscountedProducts()` | `src/modules/product-catalog/service/product-catalog.service.ts` (L143, L698, L866–L907); `src/modules/product-catalog/service/category.service.ts` (L31, L122) | Duplikasi `slug` memunculkan 500 alih-alih `409 CONFLICT`; `/admin/products/discounts` tidak menyaring `deletedAt: null`, melewatkan `toPublicProduct()`, dan mengembalikan `{ items, total }` alih-alih `{ data, meta }` | Petakan `PrismaClientKnownRequestError` (`P2002 → 409`, `P2025 → 404`) di service/filter; tambahkan `deletedAt: null` dan standardisasi envelope `{ data, meta }` |
| **P2-7** | **P2** | Tidak ada event listener sinkronisasi `shopName` saat vendor mengubah nama toko | `src/prisma/product-catalog/schema.prisma` (L63); `src/modules/product-catalog/service/product-event.listener.ts` (L1–L95) | Nama toko pada etalase & kartu produk tetap menampilkan nama lama (*stale denormalized `shopName`*) | Emit `vendor.shop.updated` dari `VendorModule` dan tambahkan handler `updateMany({ where: { shopId }, data: { shopName } })` + `invalidateCatalogCache()` |
| **P3-1** | **P3** | Kolom `searchVector` (`tsvector`) belum dimanfaatkan; pencarian masih memakai `ILIKE` (`contains`) | `src/prisma/product-catalog/schema.prisma` (L66); `src/modules/product-catalog/service/product-catalog.service.ts` (L349–L354, L625–L639) | Penurunan latensi pencarian (full scan) saat jumlah produk melampaui puluhan ribu baris | Aktifkan DB trigger `tsvector` + GIN index dan alihkan kueri `search` ke `plainto_tsquery('indonesian', ...)` atau `pg_trgm` |
| **P3-2** | **P3** | Tidak ada deduplikasi pada `POST/PATCH /banners/:id/click` & double-prefix legacy aliases (`/api/v1/api/...`) | `src/modules/product-catalog/controller/banner.controller.ts` (L35–L50, L58–L144); `src/modules/product-catalog/service/banner.service.ts` (L150–L159) | Click inflation merusak metrik CTR; alias `api/*` membingungkan integrasi klien baru | Tambah deduplikasi Redis per `(bannerId, ipHash)` (TTL 60s) dan jadwalkan depresiasi alias legacy `api/*` & `promos/*` |
| **P3-3** | **P3** | `BannersController.uploadMedia()` masih memanggil `uploadImageFromRequest()` legacy (tanpa magic-byte & dimensi check) | `src/modules/product-catalog/controller/banner.controller.ts` (L58–L76); `src/core/infrastructure/file-gateway/file-uploader.service.ts` (L160–L210) | MIME header bisa dipalsukan dan gambar resolusi ekstrem (decompression bomb) tidak ditolak sebelum diteruskan ke File Gateway | Migrasikan ke `uploadWithPolicy()` + `MediaUploadRateLimiter` |
| **P3-4** | **P3** | 0% Automated Test Coverage (`0 *.spec.ts` di `src/modules/product-catalog/`) | `src/modules/product-catalog/` | Risiko regresi tinggi pada kalkulasi diskon, vendor sovereignty, dan aturan urutan banner | Mulai dengan 2 template unit test siap jalan di [Testing Guide](../50-guides/testing.md) |
| **P3-5** | **P3** | `ProductImage.publicId` menyimpan `url` mentah (orphan files di MinIO) & `getRelated()` melakukan over-fetch tanpa cache | `src/modules/product-catalog/service/product-catalog.service.ts` (L177–L180, L641–L654, L724–L732) | File gambar lama di MinIO sulit dibersihkan saat produk diedit; `getRelated()` memuat seluruh relasi produk induk padahal hanya butuh `categoryId` | Terima `{ url, fileId }` atau ekstrak `fileId` untuk `publicId`; ubah `getRelated()` memakai `select: { categoryId: true, isActive: true, deletedAt: true }` + cache 60s |

> [!NOTE] Status: Planned / RFC v1.0
> Remediasi temuan **P2-4** telah dirancang secara penuh dalam spesifikasi **`promo-banner-ordering-2026`** (lihat [ADR-0007](../90-decisions/ADR-0007-planned-banner-sequence-ordering-advisory-lock.md)): endpoint `PATCH /api/v1/admin/banners/:id/sequence` akan memperoleh `pg_advisory_xact_lock(735202601)` di dalam transaksi Prisma, memvalidasi rentang urutan, dan mengembalikan kode error spesifik `BANNER_NOT_FOUND`, `BANNER_SEQUENCE_OUT_OF_BOUNDS`, atau `BANNER_SEQUENCE_CONFLICT`.

## Dokumen Terkait

- [Permission Catalog & Endpoint Protection Matrix](./permission-catalog.md)
- [Data Privacy, Observability & Production Runbooks](./data-privacy-and-operations.md)
- [Protecting a Catalog Endpoint](../50-guides/protecting-a-catalog-endpoint.md)
- [Common Pitfalls](../50-guides/common-pitfalls.md)
- [ADR-0007 Planned Banner Sequence Ordering](../90-decisions/ADR-0007-planned-banner-sequence-ordering-advisory-lock.md)
