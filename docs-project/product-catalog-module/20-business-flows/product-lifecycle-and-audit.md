---
title: Siklus Hidup Produk, Varian Dinamis & Audit Aktivitas Staf
module: product-catalog-module
doc_type: explanation
status: stable
owner: "@team-catalog"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/product-catalog/controller/product-catalog.controller.ts
  - src/modules/product-catalog/service/product-catalog.service.ts
  - src/modules/product-catalog/dto/product.dto.ts
  - src/modules/product-catalog/presenter/product.presenter.ts
  - src/prisma/product-catalog/schema.prisma
  - src/core/guards/permissions.guard.ts
  - src/core/decorators/current-actor.decorator.ts
  - src/core/audit/shop-audit.publisher.ts
  - src/modules/vendor/service/shop-activity-audit.listener.ts
  - src/modules/vendor/contract/vendor.contract.ts
---

# Siklus Hidup Produk, Varian Dinamis & Audit Aktivitas Staf

## 1. Ringkasan, Aktor & Prasyarat

Alur ini menjelaskan siklus hidup penuh entitas `Product` pada `product-catalog-module`, mulai dari pembuatan produk baru beserta varian dinamis (`POST /api/v1/products`), pembaruan atribut/harga/diskon/varian (`PATCH /api/v1/products/:id`), pergantian status aktif/arsip (`PATCH /api/v1/products/:id/status`), hingga penghapusan lunak atau *soft delete* (`DELETE /api/v1/products/:id`). Setiap mutasi mencatat atribusi staf pada 8 kolom audit produk, menginvalidasi `catalogCache`, serta memancarkan *domain events* dan *shop audit events* ke modul Vendor.

- **Tujuan Bisnis**: Memungkinkan *Vendor Owner* dan *Vendor Staff* mengelola katalog toko secara mandiri (termasuk produk multi-varian dan diskon) dengan validasi kelayakan toko lintas modul, pelacakan akuntabilitas staf per aksi, serta pengarsipan aman tanpa merusak riwayat pesanan historis.
- **Aktor Terlibat**:
  - **Vendor Owner**: Pemilik toko dengan izin tenant lengkap (`product:create`, `product:update`, `product:delete`, `promotion:manage`).
  - **Vendor Staff**: Staf toko yang diberi izin tenant spesifik (misalnya `product:create` dan `product:update` tanpa `product:delete`).
  - **Sistem (`VendorModule` & `EventEmitter2`)**: Memvalidasi status toko lewat `VENDOR_CONTRACT.getShopById()` dan menyimpan log audit ke `shop_activity_logs` melalui `ShopActivityAuditListener`.
- **Prasyarat**:
  - Aktor telah terautentikasi dengan *Access Token* JWT valid (`JwtAuthGuard`).
  - Aktor memiliki izin tenant yang sesuai pada `user.tenant_permissions[shopId]` (`PermissionsGuard` dengan `isTenantSpecific: true`).
  - Toko berstatus `ACTIVE_VERIFIED` atau `ACTIVE_BASIC` di `VendorModule`.
  - Kategori target (`categoryId`) sudah tersedia pada tabel `categories` di database `larisin_products`.
  - Media gambar/video (bila ada) telah diunggah terlebih dahulu ke File Gateway sehingga payload produk hanya mengirim JSON berisi array URL (`images[]`).

---

## 2. Diagram Alur (Sequence Diagram)

Diagram berikut menggambarkan alur pembuatan produk (`POST`), pembaruan/toggle status (`PATCH`), dan *soft delete* (`DELETE`) beserta interaksi lintas modul ke `VENDOR_CONTRACT` dan `ShopAuditPublisher`.

```mermaid
sequenceDiagram
    autonumber
    actor Seller as "Vendor Owner / Staff"
    participant Ctrl as "ProductCatalogController & Guards"
    participant Svc as "ProductCatalogService"
    participant Vendor as "VENDOR_CONTRACT (VendorModule)"
    participant DB as "PostgreSQL (larisin_products)"
    participant Cache as "In-Memory catalogCache"
    participant Audit as "ShopAuditPublisher & EventEmitter2"
    participant Listener as "ShopActivityAuditListener (Vendor DB)"

    rect rgb(235, 245, 255)
        note over Seller,Listener: "Alur 1: Pembuatan Produk (POST /api/v1/products)"
        Seller->>Ctrl: "POST /api/v1/products (JSON + JWT + X-Shop-Id)"
        Ctrl->>Ctrl: "JwtAuthGuard -> PermissionsGuard (product:create, tenant)"
        Ctrl->>Svc: "create(vendorId, createProductDto, actor)"
        Svc->>Svc: "Cek createProductDto.shopId === vendorId"
        Svc->>Vendor: "getShopById(vendorId)"
        Vendor-->>Svc: "Shop { id, name, status: ACTIVE_VERIFIED | ACTIVE_BASIC }"
        Svc->>DB: "category.findUnique(categoryId)"
        DB-->>Svc: "Category valid"
        Svc->>Svc: "Hitung fallback finalStock/finalPrice & validasi >= 1000 / >= 0"
        Svc->>DB: "product.create (+ images, variants, shopName, 8 kolom atribusi)"
        DB-->>Svc: "Product + images + variants + category"
        Svc->>Audit: "emit('product.created') [Orphan — Belum Ada Listener]"
        Svc->>Cache: "invalidateCatalogCache() -> Map.clear()"
        Svc->>Audit: "shopAuditPublisher.emit(PRODUCT_CREATED [+ PROMO_DISCOUNT_SET])"
        Audit--)Listener: "Async @OnEvent('vendor.activity.logged')"
        Listener->>Listener: "Insert ke shop_activity_logs"
        Svc-->>Ctrl: "toPublicProduct(product)"
        Ctrl-->>Seller: "201 Created (ResponseInterceptor Envelope)"
    end

    rect rgb(245, 250, 235)
        note over Seller,Listener: "Alur 2: Pembaruan & Toggle Status (PATCH /:id & /:id/status)"
        Seller->>Ctrl: "PATCH /api/v1/products/:id atau /:id/status"
        Ctrl->>Ctrl: "JwtAuthGuard -> PermissionsGuard (product:update, tenant)"
        Ctrl->>Svc: "update(id, dto, vendorId, userRole, actor)"
        Svc->>DB: "findOne(id, { internal: true })"
        DB-->>Svc: "Existing Product"
        Svc->>Svc: "Verifikasi product.shopId === vendorId (atau isPlatformAdmin)"
        Svc->>DB: "product.update (images/variants deleteMany + create, promoUpdated*)"
        DB-->>Svc: "Updated Product"
        Svc->>Audit: "emit('product.updated', { productId, isActive }) [Orphan — Belum Ada Listener]"
        Svc->>Cache: "invalidateCatalogCache()"
        Svc->>Audit: "shopAuditPublisher.emit(PRODUCT_UPDATED [+ PROMO_DISCOUNT_*])"
        Svc-->>Ctrl: "toPublicProduct(updated)"
        Ctrl-->>Seller: "200 OK"
    end

    rect rgb(255, 240, 240)
        note over Seller,Listener: "Alur 3: Soft Delete (DELETE /api/v1/products/:id)"
        Seller->>Ctrl: "DELETE /api/v1/products/:id"
        Ctrl->>Ctrl: "JwtAuthGuard -> PermissionsGuard (product:delete, tenant)"
        Ctrl->>Svc: "remove(id, vendorId, userRole, actor)"
        Svc->>DB: "findOne(id, { internal: true }) & cek kepemilikan"
        Svc->>DB: "product.update({ isActive: false, deletedAt: now, deletedByUserId })"
        Svc->>Audit: "emit('product.deleted', { productId }) [Orphan — Belum Ada Listener]"
        Svc->>Cache: "invalidateCatalogCache()"
        Svc->>Audit: "shopAuditPublisher.emit(PRODUCT_DELETED)"
        Svc-->>Ctrl: "{ message: 'Product deleted successfully' }"
        Ctrl-->>Seller: "200 OK"
    end
```

---

## 3. Langkah-Langkah Detail & Alur Eksekusi

### 3.1 Pembuatan Produk Baru (`POST /api/v1/products`)

1. **Autentikasi & Otorisasi Tenant**: `JwtAuthGuard` memverifikasi JWT, lalu `PermissionsGuard` memeriksa izin `{ action: 'product:create', isTenantSpecific: true }` berdasarkan `shopId` yang diekstrak dari `params.shopId`, `body.shopId`, atau header `x-shop-id`.
2. **Resolusi `vendorId` di Controller**: `ProductCatalogController.create()` menyelesaikan `vendorId` dengan urutan prioritas:
   `actor.shopId || createProductDto.shopId || req.headers?.['x-shop-id'] || req.headers?.['x-tenant-id'] || req.query?.shopId || actor.userId`.
3. **Verifikasi Kepemilikan Toko & Status Toko**:
   - Service memastikan `createProductDto.shopId === vendorId` (jika berbeda → `403 FORBIDDEN`).
   - Memanggil `VENDOR_CONTRACT.getShopById(vendorId)`. Jika toko tidak ditemukan → `404 SHOP_NOT_FOUND`.
   - Status toko wajib salah satu dari **`ACTIVE_VERIFIED`** atau **`ACTIVE_BASIC`** (toko dasar maupun terverifikasi keduanya diizinkan membuat produk; status lain seperti `PENDING`, `SUSPENDED`, atau `REJECTED` ditolak dengan `400 BAD_REQUEST`).
4. **Verifikasi Kategori**: Query `prisma.category.findUnique({ where: { id: createProductDto.categoryId } })`; bila tidak ditemukan → `404 CATEGORY_NOT_FOUND`.
5. **Resolusi Harga & Stok dari Varian**:
   - Jika `variants` berisi ≥ 1 elemen dan `stock` tidak diisi (`undefined`/`null`), `finalStock` dihitung otomatis sebagai penjumlahan `v.stock` seluruh varian.
   - Jika `variants` berisi ≥ 1 elemen dan `price` kosong atau `0`, `finalPrice` mengambil nilai minimum `v.priceOffset` yang positif, atau fallback `1000`.
   - Validasi akhir memastikan `finalPrice ≥ 1000` dan `finalStock ≥ 0`.
6. **Persistensi & Denormalisasi**:
   - `prisma.product.create()` menyimpan produk beserta `shopName: shop.name` (denormalisasi untuk mencegah N+1 saat listing katalog), `weight: createProductDto.weight || 300`, `variantTypes` (JSON), nested `images` (`url` & `publicId: url`), dan nested `variants`.
   - Status `isActive` ditentukan dari `createProductDto.isActive`, atau fallback dari `createProductDto.status.toUpperCase() === 'ACTIVE'`, atau default `true`.
   - Kolom atribusi staf diisi: `createdByUserId`, `createdByName` (`actor.name || actor.email`), `updatedByUserId`, `updatedByName`. Jika `discountPercent > 0`, turut diisi `promoUpdatedByUserId`, `promoUpdatedByName`, dan `promoUpdatedAt`.
7. **Invalidasi Cache, Event & Audit**:
   - Memancarkan `product.created` `[Orphan — Belum Ada Listener]` (`{ productId }`) via `EventEmitter2`.
   - Memanggil `invalidateCatalogCache()` untuk mengosongkan seluruh `catalogCache` *in-memory*.
   - Memancarkan event `PRODUCT_CREATED` ke `ShopAuditPublisher` (serta `PROMO_DISCOUNT_SET` bila `discountPercent > 0`).
   - Mengembalikan hasil transformasi `toPublicProduct(product)`.

### 3.2 Pembaruan Produk & Toggle Status (`PATCH /api/v1/products/:id` dan `PATCH /api/v1/products/:id/status`)

1. **Otorisasi**: Keduanya dilindungi `JwtAuthGuard` dan `PermissionsGuard` dengan `{ action: 'product:update', isTenantSpecific: true }`.
2. **Delegasi Tunggal**: Baik `update()` maupun `updateStatus()` di controller memanggil method yang sama, yakni `ProductCatalogService.update(id, dto, vendorId, userRole, actor)`.
3. **Cek Eksistensi & Kepemilikan**: Service mengambil produk via `findOne(id, { internal: true })` (menolak `404 PRODUCT_NOT_FOUND` bila tidak ada atau sudah *soft-deleted*), lalu memeriksa `isPlatformAdmin || product.shopId === vendorId`.
4. **Kalkulasi Varian, Status & Diskon**:
   - Bila `variants` dikirim tanpa `stock`, `updatedStock` dihitung ulang dari jumlah stok varian.
   - `resolvedIsActive` diambil dari `isActive` atau konversi `status.toUpperCase() === 'ACTIVE'`.
   - `isDiscountChanged` bernilai `true` apabila `updateProductDto.discountPercent !== undefined` dan nilainya berbeda dari `product.discountPercent`.
5. **Mutasi Database**:
   - Memperbarui kolom produk, `updatedByUserId`, `updatedByName`, serta `promoUpdatedByUserId`/`promoUpdatedByName`/`promoUpdatedAt` (jika `isDiscountChanged`).
   - Jika `images` dikirim, seluruh baris `ProductImage` lama dihapus (`deleteMany: {}`) lalu dibuat ulang (`create`).
   - Jika `variants` dikirim, seluruh baris `ProductVariant` lama dihapus (`deleteMany: {}`) lalu dibuat ulang (`create`).
6. **Efek Samping & Audit Diff**:
   - Memancarkan `product.updated` `[Orphan — Belum Ada Listener]` (`{ productId, isActive }`) dan memanggil `invalidateCatalogCache()`.
   - Menghitung selisih field `name`, `price`, `stock`, `isActive`, dan `description` via `shopAuditPublisher.computeDiff()`. Jika ada perubahan, memancarkan `PRODUCT_UPDATED`.
   - Jika `isDiscountChanged`, memancarkan `PROMO_DISCOUNT_UPDATED` (jika diskon baru `> 0`) atau `PROMO_DISCOUNT_REMOVED` (jika diskon baru `= 0`).

### 3.3 Penghapusan Lunak / Soft Delete (`DELETE /api/v1/products/:id`)

1. **Otorisasi**: Dilindungi `JwtAuthGuard` dan `PermissionsGuard` dengan `{ action: 'product:delete', isTenantSpecific: true }`.
2. **Validasi Kepemilikan**: Memuat produk dengan `findOne(id, { internal: true })` dan memverifikasi `product.shopId === vendorId` (atau `isPlatformAdmin`).
3. **Soft Delete**: Menjalankan `prisma.product.update()` untuk mengatur `isActive: false`, `deletedAt: new Date()`, dan `deletedByUserId: actor?.userId`. Baris fisik tetap dipertahankan di tabel `products` demi integritas riwayat pesanan.
4. **Efek Samping**: Memancarkan `product.deleted` `[Orphan — Belum Ada Listener]` (`{ productId }`), memanggil `invalidateCatalogCache()`, memancarkan `PRODUCT_DELETED` ke `ShopAuditPublisher`, dan mengembalikan `{ message: 'Product deleted successfully' }`.

---

## 4. Aturan Bisnis & Validasi

### 4.1 Validasi Input DTO (`CreateProductDto`, `UpdateProductDto`, `VariantDto`)

| Field | Aturan Validasi (`class-validator`) | Keterangan Bisnis |
|---|---|---|
| `name` | `@IsString()`, `@MaxLength(255)` (wajib pada Create) | Nama produk yang tampil di katalog & PDP |
| `slug` | `@IsString()`, `@MaxLength(255)`, `@Matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)` | Unik secara global (`@unique` di DB), format kebab-case huruf kecil |
| `description` | `@IsString()`, `@MaxLength(5000)` (wajib pada Create) | Deskripsi produk; turut dicari oleh endpoint `search` |
| `price` | Opsional, `@IsNumber({ maxDecimalPlaces: 2 })`, `@Min(1000)` | Minimal Rp 1.000; disimpan sebagai `Decimal` |
| `stock` | Opsional, `@IsInt()`, `@Min(0)` | Dapat dihitung otomatis dari total `variants[].stock` |
| `discountPercent` | Opsional, `@IsInt()`, `@Min(0)`, `@Max(100)` | Persentase diskon produk (`0` = tanpa diskon) |
| `categoryId` | `@IsString()` (wajib pada Create) | Harus merujuk ke baris valid pada tabel `categories` |
| `shopId` | `@IsString()` (wajib pada Create) | Harus cocok dengan `vendorId` milik aktor |
| `weight`, `length`, `width`, `height` | Opsional, `@IsInt()`, `@Min(0)` | Berat dalam gram (default 300g), dimensi dalam cm |
| `variantTypes` | Opsional, auto `JSON.parse` jika string | Metadata grup varian, mis. `[{ name: "RAM", options: ["16GB", "32GB"] }]` |
| `variants` | Opsional, `@IsArray()`, `@ValidateNested({ each: true })` | Tiap elemen wajib punya `stock` (`@IsInt()`, `@Min(0)`); opsional `name`, `color`, `size`, `attributes`, `priceOffset`, `sku` |
| `isActive` / `status` | Boolean (auto-transform `'true'`/`'false'`) atau string `'ACTIVE'`/`'INACTIVE'` | Mengatur visibilitas produk di katalog publik |
| `images` | Opsional, `@IsArray()`, `@IsString({ each: true })` | Daftar URL gambar hasil unggah File Gateway |

### 4.2 Matriks 8 Kolom Atribusi Staf pada Tabel `products`

| Kolom | Diisi Saat | Sumber Nilai |
|---|---|---|
| `createdByUserId` | `POST /products` | `actor?.userId` |
| `createdByName` | `POST /products` | `actor?.name \|\| actor?.email` |
| `updatedByUserId` | `POST /products`, `PATCH /products/:id`, `PATCH /products/:id/status` | `actor?.userId` |
| `updatedByName` | `POST /products`, `PATCH /products/:id`, `PATCH /products/:id/status` | `actor?.name \|\| actor?.email` |
| `deletedByUserId` | `DELETE /products/:id` | `actor?.userId` |
| `promoUpdatedByUserId` | Create (`discountPercent > 0`) atau Update (`isDiscountChanged`) | `actor?.userId` |
| `promoUpdatedByName` | Create (`discountPercent > 0`) atau Update (`isDiscountChanged`) | `actor?.name \|\| actor?.email` |
| `promoUpdatedAt` | Create (`discountPercent > 0`) atau Update (`isDiscountChanged`) | `new Date()` |

### 4.3 Daftar Event `ShopAuditPublisher` dari Siklus Hidup Produk

| `category` | `action` | Kondisi Pemicu |
|---|---|---|
| `PRODUCT` | `PRODUCT_CREATED` | Setiap `create()` berhasil dengan `actor` |
| `PROMOTION` | `PROMO_DISCOUNT_SET` | `create()` berhasil dengan `discountPercent > 0` |
| `PRODUCT` | `PRODUCT_UPDATED` | `update()` mengubah salah satu dari `name`, `price`, `stock`, `isActive`, `description` |
| `PROMOTION` | `PROMO_DISCOUNT_UPDATED` | `update()` mengubah `discountPercent` menjadi nilai `> 0` |
| `PROMOTION` | `PROMO_DISCOUNT_REMOVED` | `update()` mengubah `discountPercent` menjadi `0` |
| `PRODUCT` | `PRODUCT_DELETED` | `remove()` melakukan *soft delete* |

---

## 5. Edge Cases & Error Handling

### 5.1 Matriks Penanganan Error

| Skenario / Edge Case | Perilaku Sistem | HTTP Status & `error.code` | Dampak / Rollback |
|---|---|---|---|
| Payload DTO tidak valid (`slug` huruf besar, `price < 1000`, dll.) | Ditolak oleh global `ValidationPipe({ whitelist: true, transform: true })` | `400 VALIDATION_ERROR` | Tidak ada mutasi DB |
| Token tidak valid / hilang | Ditolak oleh `JwtAuthGuard` | `401 UNAUTHORIZED` | Tidak ada mutasi DB |
| Staf tidak punya izin `product:create` / `update` / `delete` pada `shopId` target, atau Platform Admin mengakses endpoint tenant | Ditolak oleh `PermissionsGuard` | `403 INSUFFICIENT_PERMISSION` | Tidak ada mutasi DB |
| `createProductDto.shopId !== vendorId` atau `product.shopId !== vendorId` | Ditolak oleh `ProductCatalogService` | `403 FORBIDDEN` | Tidak ada mutasi DB |
| Toko tidak ditemukan lewat `VENDOR_CONTRACT.getShopById()` | Service melempar `NotFoundAppException` | `404 SHOP_NOT_FOUND` | Tidak ada mutasi DB |
| Status toko bukan `ACTIVE_VERIFIED` maupun `ACTIVE_BASIC` | Service melempar `BadRequestAppException` | `400 BAD_REQUEST` | Tidak ada mutasi DB |
| `categoryId` tidak ada di tabel `categories` | Service melempar `NotFoundAppException` | `404 CATEGORY_NOT_FOUND` | Tidak ada mutasi DB |
| Produk tidak ada atau sudah di-*soft delete* (`deletedAt !== null`) | `findOne()` melempar `NotFoundAppException` | `404 PRODUCT_NOT_FOUND` | Tidak ada mutasi DB |
| `slug` sudah dipakai produk lain (termasuk produk yang di-*soft delete*) | Prisma melempar `P2002` (tidak ditangkap service) | `500 INTERNAL_SERVER_ERROR` | Transaksi query dibatalkan DB |
| Gagal simpan audit log di `ShopActivityAuditListener` | Ditangkap `try/catch` asinkron dan dicatat ke logger | Mutasi produk tetap `200`/`201` | Produk tersimpan, entri log hilang |

### 5.2 Concurrency & Race Conditions

- **Pembaruan Paralel (Lost Update)**: Tidak ada *optimistic locking* (`version` atau cek `updatedAt`). Dua staf toko yang mengedit produk yang sama secara bersamaan akan menimpa perubahan satu sama lain (*last-write-wins*).
- **Penggantian Varian/Gambar Paralel**: Nested `deleteMany: {}` diikuti `create` pada `prisma.product.update()` berjalan dalam transaksi implisit Prisma, tetapi dua request `PATCH` paralel tetap menghasilkan regenerasi penuh seluruh ID varian dan urutan akhir yang non-deterministik.
- **Duplicate Slug Race**: Constraint `@unique` pada `products.slug` melindungi integritas data di PostgreSQL, namun benturan paralel menghasilkan `500 INTERNAL_SERVER_ERROR` karena `P2002` belum dipetakan menjadi `409 CONFLICT`.

---

## 6. Catatan Implementasi Aktual (Implementation Notes)

> [!WARNING] Implementation Note — Celah Validasi, Mutasi & Audit pada Kode Aktual
> Hasil verifikasi langsung pada `src/modules/product-catalog/` dan `src/modules/vendor/` menemukan 8 ketidaksesuaian implementasi yang wajib diketahui tim engineering sebelum melakukan modifikasi atau integrasi:
>
> 1. **`PATCH /api/v1/products/:id/status` Melewati `ValidationPipe` (Mass-Assignment Risk)**: Parameter `@Body() body: { isActive?: boolean; status?: string; shopId?: string }` pada `ProductCatalogController.updateStatus()` menggunakan tipe inline TypeScript, bukan kelas DTO. Akibatnya `ValidationPipe({ whitelist: true, transform: true })` tidak memvalidasi maupun menghapus properti tambahan — body diteruskan langsung sebagai `body as UpdateProductDto` ke `productsService.update()`, sehingga field seperti `price`, `discountPercent`, atau `stock` ikut termutasi bila disisipkan dalam payload.
> 2. **`update()` Mengabaikan `categoryId`**: Walaupun `UpdateProductDto` mendeklarasikan `categoryId?: string`, method `ProductCatalogService.update()` tidak memetakan `categoryId` ke objek `data` pada `prisma.product.update()`. Vendor saat ini tidak dapat memindahkan kategori produk lewat `PATCH /api/v1/products/:id`.
> 3. **Destruktif `ProductVariant.id` Saat Update Varian**: Mengirim array `variants` pada `PATCH /api/v1/products/:id` menjalankan `variants: { deleteMany: {}, create: [...] }`. Seluruh `ProductVariant.id` lama terhapus dan diganti CUID baru, yang berisiko memutus referensi `variantId` pada keranjang belanja aktif atau analitik.
> 4. **`publicId` Diset ke URL & Tidak Ada Cleanup File Gateway**: Baik `create()` maupun `update()` menyimpan `publicId: url` alih-alih `file_id` dari File Gateway. Selain itu, saat gambar diganti di `update()` atau produk dihapus di `remove()`, file lama di File Gateway/MinIO tidak pernah dihapus (*orphan object leak*).
> 5. **Kebocoran Prisma `P2002` sebagai HTTP 500**: Tidak ada pemeriksaan duplikasi `slug` sebelum `create()`/`update()` dan tidak ada handler `P2002` di `GlobalExceptionFilter`, sehingga bentrok `slug` mengembalikan `500 INTERNAL_SERVER_ERROR` alih-alih `409 CONFLICT`.
> 6. **Ketidakcocokan Skema Payload `ShopAuditPublisher` ↔ `ShopActivityAuditListener`**: `ProductCatalogService` mengirim field `targetName`, `summary`, dan `diff` ke `shopAuditPublisher.emit()`. Namun, `ShopActivityAuditListener` (`src/modules/vendor/service/shop-activity-audit.listener.ts` baris 15–42) hanya membaca `targetType`, `targetLabel`, dan `changes`. Akibatnya kolom `targetType`, `targetLabel`, dan `changes` di tabel `shop_activity_logs` selalu tersimpan `null`/`undefined` untuk seluruh event produk!
> 7. **Dead Code `isPlatformAdmin` Moderation Path**: `ProductCatalogService.update()` dan `remove()` memiliki logika `isPlatformAdmin` (`['SUPER_ADMIN', 'ADMIN', 'Super Admin']`) agar admin platform bisa memoderasi/menghapus produk. Namun, dekorator rute memakai `@RequirePermissions({ action: 'product:update'|'product:delete', isTenantSpecific: true })`, dan `PermissionsGuard` baris 73 secara eksplisit menolak `isPlatformAdminOrStaff` ketika `isTenantSpecific === true` (kebijakan *Portal Segregation*). Jalur moderasi admin di endpoint ini tidak pernah bisa dijangkau.
> 8. **Bug `weight || 300`**: Pada `ProductCatalogService.create()` baris 154, ekspresi `createProductDto.weight || 300` memperlakukan nilai eksplisit `0` sebagai *falsy* dan diam-diam menggantinya menjadi `300` gram. Untuk produk digital/tanpa berat fisik, seharusnya digunakan *nullish coalescing* (`?? 300`).

---

## 7. Observability, Domain Events & Referensi Silang

### 7.1 Domain Events & Audit Trail

- **Audit Log Persisten**: Disimpan secara asinkron di database `VendorModule` (`shop_activity_logs`) melalui event `vendor.activity.logged` yang dipublikasikan oleh `ShopAuditPublisher`.
- **Orphan Domain Events (`EventEmitter2`)**:
  - `product.created` `[Orphan — Belum Ada Listener]` → payload `{ productId: string }`
  - `product.updated` `[Orphan — Belum Ada Listener]` → payload `{ productId: string, isActive: boolean }`
  - `product.deleted` `[Orphan — Belum Ada Listener]` → payload `{ productId: string }`
  - *(Catatan: Per audit kode 2026-11-24, belum ada `@OnEvent` listener di seluruh modul monolith yang berlangganan ketiga event ini.)*
- **Sinyal Monitoring yang Disarankan**:
  - Lonjakan HTTP `500` pada `POST/PATCH /api/v1/products` (indikasi bentrok `slug` `P2002` atau kegagalan koneksi `larisin_products`).
  - Log `[SHOP_AUDIT]` dan error `Failed to persist shop activity log` pada `ShopActivityAuditListener`.
  - Latensi panggilan sinkron `VENDOR_CONTRACT.getShopById()` pada path `POST /api/v1/products`.

### 7.2 Referensi Silang

- Kontrak API Produk & Pencarian: [products-and-search.md](../30-api-reference/products-and-search.md)
- Kamus Data & Indeks Tabel `products`: [erd-and-data-dictionary.md](../10-data-model/erd-and-data-dictionary.md)
- Strategi Cache In-Memory: [caching-and-redis-keys.md](../10-data-model/caching-and-redis-keys.md)
- Katalog Izin RBAC & Portal Segregation: [permission-catalog.md](../40-security/permission-catalog.md)
- Alur Media Produk & Banner: [product-and-banner-media.md](./product-and-banner-media.md)
- Integrasi UI Seller Center: [b2b-vendor-catalog-and-promo-ui.md](../60-frontend-integration/b2b-vendor-catalog-and-promo-ui.md)
