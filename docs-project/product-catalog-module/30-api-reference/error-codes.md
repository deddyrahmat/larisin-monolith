---
title: Error Codes Reference
module: product-catalog-module
doc_type: reference
status: stable
owner: "@team-catalog"
last_reviewed: 2026-11-24
source_of_truth:
  - src/core/exceptions/error-codes.ts
  - src/core/exceptions/app.exception.ts
  - src/core/exceptions/GlobalExceptionFilter.ts
  - src/core/guards/permissions.guard.ts
  - src/core/security/api-rate-limit.guard.ts
  - src/core/infrastructure/file-gateway/file-uploader.service.ts
  - src/core/infrastructure/file-gateway/file-gateway.adapter.ts
  - src/modules/product-catalog/service/product-catalog.service.ts
  - src/modules/product-catalog/service/category.service.ts
  - src/modules/product-catalog/service/banner.service.ts
  - src/modules/product-catalog/controller/product-catalog.controller.ts
  - src/modules/product-catalog/controller/product-media.controller.ts
---

# Error Codes Reference

Dokumen ini menjadi katalog terpusat seluruh kode error HTTP yang dapat dikembalikan oleh `product-catalog-module`, mencakup error terstruktur `AppException`, exception mentah NestJS dari `ValidationPipe` dan `FileUploaderService`, kebocoran error Prisma 500, kode error terencana RFC v1.0, serta panduan aksi pemulihan di sisi UI (*UI Recovery Actions*).

## Format Error Envelope Standar

Seluruh error HTTP diproses oleh `GlobalExceptionFilter` (`src/core/exceptions/GlobalExceptionFilter.ts`):

```json
{
  "success": false,
  "statusCode": 404,
  "message": "Product not found",
  "data": null,
  "error": {
    "code": "PRODUCT_NOT_FOUND",
    "details": {
      "productId": "clxprod_invalid"
    }
  },
  "meta": {
    "timestamp": "2026-11-24T12:00:00.000Z",
    "path": "/api/v1/products/clxprod_invalid",
    "requestId": "req-err-01"
  }
}
```

Khusus untuk respons `429 Too Many Requests`, filter otomatis memastikan header standar RFC 9110 `Retry-After` (dalam detik) terpasang jika belum diset oleh guard.

## Katalog `AppException` (`ErrorCode` Enum Aktual)

Kode berikut berasal dari enum `ErrorCode` (`src/core/exceptions/error-codes.ts`) dan benar-benar dilempar pada jalur eksekusi `product-catalog-module`:

| `error.code` | HTTP Status | Sumber Kode Aktual | Kondisi Pemicu | Bentuk `error.details` |
| --- | --- | --- | --- | --- |
| `PRODUCT_NOT_FOUND` | `404` | `ProductCatalogService.findBySlug()`, `findOne()`, `getRelated()`, `update()`, `remove()` | Produk tidak ada, sudah soft-deleted (`deletedAt != null`), atau `isActive: false` dan pemanggil bukan owner vendor | `{ productId }` atau `{ slug }` |
| `CATEGORY_NOT_FOUND` | `404` | `CategoriesService.findOne()`, `update()`, `remove()`; `ProductCatalogService.create()` | `categoryId` tidak ditemukan pada tabel `categories` | `{ categoryId }` |
| `SHOP_NOT_FOUND` | `404` | `ProductCatalogService.create()` | `VENDOR_CONTRACT.getShopById(vendorId)` mengembalikan `null` saat membuat produk | `{ vendorId }` |
| `NOT_FOUND` | `404` | `BannersService.update()`, `remove()` | ID banner tidak ditemukan (kode generik sebelum RFC `BANNER_NOT_FOUND`) | `{ bannerId }` |
| `BAD_REQUEST` | `400` | `ProductCatalogController.search()`; `ProductCatalogService.create()`; `CategoriesService.create()`/`update()`; `BannersService.create()`/`update()`; `ProductMediaController.initiateVideoUpload()` | Parameter `q` kosong; toko belum `ACTIVE_VERIFIED`/`ACTIVE_BASIC`; `price < 1000` atau `stock < 0`; duplikasi `category.name`; bentrok `sequence` banner `ACTIVE`; field wajib `video/initiate` kosong | Bervariasi (`{ shopId, status }`, `{ price }`, `{ name }`, `{ sequence, conflictingBannerId, conflictingTitle }`, `{ body }`) |
| `CONFLICT` | `409` | `ConflictAppException` (`src/core/exceptions/app.exception.ts`) | Konflik state resource (saat ini belum dilempar langsung oleh service catalog; duplikasi nama kategori memakai `BAD_REQUEST`, sedangkan duplikasi slug bocor ke Prisma 500) | Objek konteks konflik |
| `FORBIDDEN` | `403` | `ProductCatalogService.create()`, `update()`, `remove()`; `PermissionsGuard` | `createProductDto.shopId !== vendorId`; vendor mencoba mengubah/menghapus produk milik toko lain; atau `request.user` tidak terpasang saat melewati `PermissionsGuard` | `{ vendorId, shopId }` atau `{ productId, vendorId, userRole }` |
| `INSUFFICIENT_PERMISSION` | `403` | `PermissionsGuard.canActivate()` | Aktor tidak memiliki izin RBAC (`product:*`, `category:manage`, `promotion:read`, `promotion:manage`, `product:read_all`), atau Platform Admin/Staff mengakses endpoint `isTenantSpecific: true` | `{ required: string \| string[] }` |
| `UNAUTHORIZED` | `401` | `JwtAuthGuard` | Access Token / HttpOnly cookie sesi hilang, tidak valid, atau kedaluwarsa | `null` atau detail token |
| `VALIDATION_ERROR` | `400` | `ValidationAppException` / fallback `GlobalExceptionFilter` | Dilempar oleh `ValidationAppException` atau `HttpException(400)` tanpa properti `error`/`code` bertipe string (lihat catatan `ValidationPipe` di bawah!) | Detail validasi / `null` |
| `RATE_LIMIT_EXCEEDED` | `429` | `ApiRateLimitGuard` | Kuota window 60 detik terlampaui (`public_read`: 240/m, `mutation`: 90/m, `transactional_write`: 30/m pada `/promos`) | `{ tier, limit, retryAfterSeconds }` |
| `INTERNAL_SERVER_ERROR` | `500` | `GlobalExceptionFilter` | Exception non-`HttpException` (error runtime tak terduga dan seluruh kebocoran error Prisma) | Prod: `{ name }`; Non-prod: `{ name, stack }` |

> [!NOTE]
> Enum `ErrorCode` juga mendefinisikan `MEDIA_TYPE_NOT_ALLOWED` dan `MEDIA_TOO_LARGE` yang dipakai oleh `FileUploaderService.uploadWithPolicy()`. Namun kedua kode tersebut **belum aktif** pada `ProductMediaController` dan `BannersController.uploadMedia()` karena keduanya masih memanggil metode legacy `uploadImageFromRequest()`.

## Exception Mentah NestJS (`ValidationPipe`, `FileUploaderService`, `FileGatewayAdapter`)

> [!WARNING] Implementation Note
> Fungsi `resolveErrorCode()` pada `src/core/exceptions/GlobalExceptionFilter.ts` (baris 16–25) memeriksa `typeof payload.error === 'string'` **sebelum** `payload.code` dan **sebelum** fallback status HTTP! Karena `BadRequestException` dan `InternalServerErrorException` bawaan NestJS menghasilkan objek `{ message, error: 'Bad Request' | 'Internal Server Error', statusCode }`, nilai `error.code` yang keluar ke klien berupa string Title Case berspasi — **bukan** konstanta `UPPER_SNAKE_CASE`.

| Sumber Exception Mentah | HTTP Status | Nilai Aktual `error.code` | Contoh `message` |
| --- | --- | --- | --- |
| `ValidationPipe` global (`src/main.ts` baris 97, tanpa `exceptionFactory`) | `400` | `"Bad Request"` | `"price must not be less than 1000, slug must match ..."` (array pesan digabung `', '`) |
| `FileUploaderService.uploadImageFromRequest()` | `400` | `"Bad Request"` | `"Request harus berupa multipart/form-data"`, `"File tidak ditemukan dalam form-data"`, `"Hanya file gambar yang diperbolehkan"`, `"Format gambar tidak didukung. Gunakan: ..."`, `"Ukuran file gambar melebihi batas maksimal 5MB"` |
| `FileUploaderService.initiateVideoUpload()` | `400` | `"Bad Request"` | `"Hanya file video yang diperbolehkan"` |
| `FileGatewayAdapter` (respons `success: false` dari upstream `:8001`) | `400` | `"Bad Request"` | Pesan error upstream atau `"Failed to upload file to File Gateway"` |
| `FileGatewayAdapter.handleError()` (timeout / ECONNREFUSED ke `:8001`) | `500` | `"Internal Server Error"` | `"Gagal mengunggah file ke File Gateway"`, `"Gagal inisiasi multipart upload"`, `"Gagal menyelesaikan multipart upload"` |

## Kebocoran Error Mentah Prisma (`HTTP 500`)

> [!WARNING] Implementation Note
> `GlobalExceptionFilter` hanya memeriksa `exception instanceof HttpException`. Seluruh error Prisma (`PrismaClientKnownRequestError`, `PrismaClientValidationError`) jatuh ke cabang fallback HTTP `500` dengan `message: "Internal server error"` dan `error.code: "INTERNAL_SERVER_ERROR"`.

| Error Prisma Asli | Endpoint Pemicu | Penyebab Spesifik | Respons Aktual ke Klien |
| --- | --- | --- | --- |
| `P2002` (Unique constraint failed) | `POST /products`, `PATCH /products/:id`, `POST /categories`, `PATCH /categories/:id` | Duplikasi nilai kolom `@unique` pada `products.slug` atau `categories.slug` (service belum memeriksa `slug` sebelum write) | `500 INTERNAL_SERVER_ERROR` (`details.name = "PrismaClientKnownRequestError"`) |
| `P2003` (Foreign key constraint failed) | `POST /categories`, `PATCH /categories/:id`, `DELETE /categories/:id` | `parentId` merujuk ID kategori yang tidak eksis, atau mencoba menghapus kategori induk yang masih memiliki `children` | `500 INTERNAL_SERVER_ERROR` (`details.name = "PrismaClientKnownRequestError"`) |
| `PrismaClientValidationError` (`Unknown argument 'description'`) | `POST /admin/banners`, `PUT /admin/banners/:id`, `PATCH /admin/banners/:id` | Mengirim field `description` yang ada di `CreateBannerDto`/`UpdateBannerDto` tetapi tidak ada di `model Banner` | `500 INTERNAL_SERVER_ERROR` (`details.name = "PrismaClientValidationError"`) |
| `PrismaClientValidationError` (Invalid enum / `NaN` / negative `skip`) | `GET /banners?status=INVALID`, `GET /admin/banners?status=INVALID`, `GET /admin/banners?page=0`, `GET /admin/banners?page=abc` | Nilai `status` di luar `BannerStatus` atau `page`/`limit` tidak ter-clamping | `500 INTERNAL_SERVER_ERROR` (`details.name = "PrismaClientValidationError"`) |

## Kode Error Terencana (`promo-banner-ordering-2026`)

> [!NOTE] Status: Planned / RFC v1.0 (`promo-banner-ordering-2026`)
> Ketiga `ErrorCode` di bawah ini berstatus **Terencana (Frozen RFC v1.0)** untuk ditambahkan di `src/core/exceptions/error-codes.ts` tepat di bawah `CATEGORY_NOT_FOUND`, dan **belum ada di kode produksi saat ini**. Setelah RFC diimplementasikan, cukup hapus callout status ini untuk mempromosikan tabel ke katalog aktif.

| `error.code` | HTTP Status | Endpoint Target | Kondisi Pemicu | `message` Backend |
| --- | --- | --- | --- | --- |
| `BANNER_NOT_FOUND` | `404` | `PATCH /admin/banners/:id/sequence`, `PUT/PATCH /admin/banners/:id`, `DELETE /admin/banners/:id` | ID banner tidak ditemukan atau telah dihapus oleh admin lain secara konkuren | `"Banner promo tidak ditemukan atau telah dihapus."` |
| `BANNER_SEQUENCE_OUT_OF_BOUNDS` | `400` | `PATCH /admin/banners/:id/sequence` | Mengirim `direction: "UP"` pada banner urutan teratas (`index 0`) atau `direction: "DOWN"` pada banner urutan terbawah (`index N-1`) | `"Banner promo sudah berada di urutan paling atas/bawah dan tidak dapat digeser lagi."` |
| `BANNER_SEQUENCE_CONFLICT` | `400` / `409` | `POST /admin/banners`, `PUT/PATCH /admin/banners/:id` | Menggantikan `BAD_REQUEST` generik saat nomor `sequence` bentrok dengan banner `ACTIVE` lain | `"Proses simpan dibatalkan: Urutan X sudah digunakan oleh promo aktif \"...\"."` |

## Panduan Aksi Pemulihan UI (*UI Recovery Actions*)

Tabel ini memandu engineer B2C Storefront, B2B Portal (Seller Centre & Admin), dan Mobile App dalam menerjemahkan `error.code` menjadi pengalaman pengguna yang tangguh:

| `error.code` / Kondisi | Aksi Pemulihan UI yang Disarankan |
| --- | --- |
| `PRODUCT_NOT_FOUND` | Pada PDP: tampilkan halaman *404 / Produk Tidak Tersedia* beserta rekomendasi produk populer. Pada Wishlist/Cart: tandai kartu sebagai *"Tidak Tersedia"* alih-alih crash |
| `CATEGORY_NOT_FOUND` | Reset filter kategori aktif ke *"Semua Kategori"* dan tampilkan toast peringatan ringan |
| `SHOP_NOT_FOUND` | Arahkan vendor ke halaman status verifikasi toko atau muat ulang konteks sesi toko (`X-Shop-Id`) |
| `NOT_FOUND` / `BANNER_NOT_FOUND` | Pada tabel admin banner: rollback optimistic UI, tampilkan toast *"Banner sudah dihapus"*, lalu `invalidateQueries(['admin-banners'])` |
| `BAD_REQUEST` / `"Bad Request"` / `VALIDATION_ERROR` | Tampilkan `error.message` pada banner form/toast; jangan retry otomatis. Jika `details.conflictingTitle` ada (konflik sequence banner), sorot input `sequence` dan tawarkan tombol *"Gunakan urutan otomatis"* |
| `BANNER_SEQUENCE_OUT_OF_BOUNDS` *(RFC v1.0)* | Rollback optimistic UI, sinkronkan ulang list (`invalidateQueries`), dan nonaktifkan sementara tombol `▲` / `▼` di ujung daftar |
| `BANNER_SEQUENCE_CONFLICT` *(RFC v1.0)* | Tampilkan pesan bentrok beserta judul banner konflik, panggil `GET /admin/banners/next-sequence` untuk menyarankan nomor kosong berikutnya |
| `UNAUTHORIZED` | Jalankan alur silent token refresh sekali; jika refresh gagal, bersihkan state auth dan arahkan ke halaman login |
| `FORBIDDEN` / `INSUFFICIENT_PERMISSION` | Sembunyikan atau nonaktifkan kontrol mutasi, tampilkan state *"Anda tidak memiliki izin untuk aksi ini"* tanpa melakukan retry |
| `RATE_LIMIT_EXCEEDED` (`429`) | Baca header `Retry-After` (detik), tampilkan countdown/toast *"Terlalu banyak permintaan, coba lagi dalam X detik"*, dan tahan tombol submit hingga timer selesai |
| `INTERNAL_SERVER_ERROR` / `"Internal Server Error"` (`500`) | Tampilkan pesan generik ramah (*"Terjadi kendala pada server, silakan coba lagi"*), tampilkan `meta.requestId` sebagai kode referensi dukungan, dan sediakan tombol *Coba Lagi* |

## Dokumen Terkait

- [API Reference Overview](./README.md)
- [Products & Search API Reference](./products-and-search.md)
- [Banners & Promos API Reference](./banners-and-promos.md)
- [Media Uploads API Reference](./media-uploads.md)
- [Common Pitfalls Guide](../50-guides/common-pitfalls.md)
