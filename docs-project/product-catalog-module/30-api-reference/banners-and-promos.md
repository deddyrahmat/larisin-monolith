---
title: Banners & Promos API Reference
module: product-catalog-module
doc_type: reference
status: stable
owner: "@team-catalog"
last_reviewed: 2026-12-06
source_of_truth:
  - src/modules/product-catalog/controller/banner.controller.ts
  - src/modules/product-catalog/dto/banner.dto.ts
  - src/modules/product-catalog/service/banner.service.ts
  - src/prisma/product-catalog/schema.prisma
  - src/core/guards/permissions.guard.ts
  - src/core/security/api-rate-limit.guard.ts
  - src/modules/vendor/domain/vendor-preset-roles.ts
  - scripts/seed/seed-user.ts
---

# Banners & Promos API Reference

Dokumen ini merinci seluruh **10 handler method** pada `BannersController` (`@Controller()`, mendaftarkan **24 route path** dengan alias kompatibilitas di bawah global prefix `/api/v1`). Modul ini mengelola hero carousel beranda B2C, pelacakan klik (CTR analytics), upload media banner terpisah (Desktop/Mobile), serta manajemen CRUD banner di portal admin.

## Matriks Seluruh Handler & Multi-Path Aliases

Karena `BannersController` menggunakan `@Controller()` kosong di bawah `app.setGlobalPrefix('api/v1')`, setiap decorator mendaftarkan path kanonik sekaligus alias historis:

| # | Method | Path Kanonik (`/api/v1/...`) | Alias Terdaftar (`/api/v1/...`) | Auth & Permission | Rate Limit |
| --- | --- | --- | --- | --- | --- |
| 1 | `GET` | `/banners` | `/promos`, `/api/banners`, `/api/promos` | Publik | `public_read` (240/m) |
| 2 | `PATCH` | `/banners/:id/click` | `/promos/:id/click`, `/api/banners/:id/click` | Publik | `mutation` (90/m) / `30/m` pada `/promos` |
| 3 | `POST` | `/banners/:id/click` | `/promos/:id/click`, `/api/banners/:id/click` | Publik | `mutation` (90/m) / `30/m` pada `/promos` |
| 4 | `POST` | `/admin/banners/media` | `/api/admin/banners/media` | `JwtAuthGuard` + `promotion:manage` | `mutation` (90/m) — lihat [Media Uploads](./media-uploads.md#post-apiv1adminbannersmedia) |
| 5 | `POST` | `/admin/banners` | `/api/admin/banners` | `JwtAuthGuard` + `promotion:manage` | `mutation` (90/m) |
| 6 | `GET` | `/admin/banners/next-sequence` | `/api/admin/banners/next-sequence` | `JwtAuthGuard` + `promotion:read` | `public_read` (240/m) |
| 7 | `GET` | `/admin/banners` | `/api/admin/banners` | `JwtAuthGuard` + `promotion:read` | `public_read` (240/m) |
| 8 | `PUT` | `/admin/banners/:id` | `/api/admin/banners/:id` | `JwtAuthGuard` + `promotion:manage` | `mutation` (90/m) |
| 9 | `PATCH` | `/admin/banners/:id` | `/api/admin/banners/:id` | `JwtAuthGuard` + `promotion:manage` | `mutation` (90/m) |
| 10 | `DELETE` | `/admin/banners/:id` | `/api/admin/banners/:id` | `JwtAuthGuard` + `promotion:manage` | `mutation` (90/m) |

## Skema DTO dan Enum

### `BannerStatus` Enum

Didefinisikan di `src/prisma/product-catalog/schema.prisma`:

| Nilai | Makna Bisnis |
| --- | --- |
| `ACTIVE` | Banner tayang langsung di homepage hero carousel |
| `INACTIVE` | Banner nonaktif / arsip (seharusnya tidak tampil ke publik) |
| `SCHEDULED` | Banner terjadwal yang tayang otomatis saat `startDate <= NOW() <= endDate` |

### `CreateBannerDto`

Didefinisikan pada `src/modules/product-catalog/dto/banner.dto.ts`.

| Field | Tipe | Wajib | Validasi (`class-validator`) | Keterangan |
| --- | --- | --- | --- | --- |
| `title` | `string` | Ya | `@IsString()` | Judul banner (alt text & SEO) |
| `description` | `string` | Tidak | `@IsOptional() @IsString()` | **JANGAN DIKIRIM!** Tidak ada kolom `description` di tabel `banners` → memicu Prisma 500 (lihat Implementation Note) |
| `imageUrl` | `string` | Ya | `@IsString()` | URL gambar Desktop (rekomendasi rasio `16:6` atau `4:1`) |
| `mobileImageUrl` | `string` | Tidak | `@IsOptional() @IsString()` | URL gambar Mobile opsional (rekomendasi rasio `2:1` atau `1:1`) |
| `clickUrl` | `string` | Ya | `@IsString()` | URL redirect saat banner diklik (internal atau eksternal) |
| `sequence` | `number` | Tidak | `@IsOptional() @IsInt()` | Urutan tampil (`ASC`). Jika kosong, otomatis diisi `lastActiveSequence + 1` |
| `startDate` | `string` | Tidak | `@IsOptional() @IsDateString()` | ISO-8601 datetime mulai tayang (untuk status `SCHEDULED`) |
| `endDate` | `string` | Tidak | `@IsOptional() @IsDateString()` | ISO-8601 datetime selesai tayang (untuk status `SCHEDULED`) |
| `status` | `BannerStatus` | Tidak | `@IsOptional() @IsEnum(BannerStatus)` | Default DB `'ACTIVE'` |

### `UpdateBannerDto`

Didefinisikan sebagai `export class UpdateBannerDto extends PartialType(CreateBannerDto) {}` — seluruh field bersifat opsional dengan aturan validasi identik dengan `CreateBannerDto` (termasuk bug field `description`).

### `BannerQueryDto`

Digunakan pada endpoint publik `GET /api/v1/banners` (dan aliasnya).

| Field | Tipe | Wajib | Validasi | Keterangan |
| --- | --- | --- | --- | --- |
| `page` | `number \| string` | Tidak | `@IsOptional()` | Mengaktifkan mode berpaginasi; nilai diparse aman dengan batas maksimum `10.000` |
| `limit` | `number \| string` | Tidak | `@IsOptional()` | Batas item per halaman (`1..100`, default `20`) |
| `search` | `string` | Tidak | `@IsOptional() @IsString()` | Pencarian case-insensitive pada `title` |
| `status` | `'all' \| 'ACTIVE' \| 'SCHEDULED'` | Tidak | `@IsOptional() @IsIn(PUBLIC_BANNER_STATUS_FILTERS)` | Filter publik; banner `INACTIVE` tidak pernah tersedia pada endpoint ini |
| `sortBy` | `string` | Tidak | `@IsOptional() @IsString()` | Whitelist: `sequence`, `createdAt`, `startDate`, `endDate`, `title`, `clickCount` (default `sequence`) |
| `sortOrder` | `'asc' \| 'desc'` | Tidak | `@IsOptional() @IsString()` | `'desc'` untuk descending; lainnya ascending |

## Endpoint Publik `BannersController`

### `GET /api/v1/banners`

Mengambil daftar banner promo aktif untuk homepage hero carousel B2C.

- **Alias**: `GET /api/v1/promos`, `GET /api/v1/api/banners`, `GET /api/v1/api/promos`
- **Auth & Permission**: Publik (tanpa guard)
- **Rate Limit**: `public_read` (`240 req / 60s`)
- **In-Memory Cache**: `BannersService` menyimpan `cachedActiveBanners` selama **60 detik** (`CACHE_TTL_MS = 60_000`) untuk permintaan default (tanpa `search`, `status` kosong atau `'all'`, `sortBy` kosong atau `'sequence'`, `sortOrder` kosong atau `'asc'`). Cache otomatis dibersihkan saat `create`, `update`, atau `remove` berhasil; banner `SCHEDULED` diperiksa ulang terhadap jendela tayang saat cache dibaca.
- **Visibilitas publik**: status kosong atau `all` mengembalikan `ACTIVE` dan `SCHEDULED` yang sedang berada dalam rentang `startDate..endDate`; `ACTIVE` hanya mengembalikan banner aktif; `SCHEDULED` hanya mengembalikan banner terjadwal yang sedang tayang. `INACTIVE` dan status tidak dikenal tidak dapat dipakai untuk membaca arsip/draf.
- **Perbedaan Bentuk Respons**:
  - **Tanpa query parameter** (`GET /api/v1/banners`): `data` berupa **array `Banner[]`** langsung (tanpa pagination meta).
  - **Dengan salah satu query parameter** (`page`, `limit`, `search`, `status`, `sortBy`, atau `sortOrder`): `data` berupa array `Banner[]` **dan** `meta` menyertakan objek paginasi dari `createPaginationMeta(total, page, limit)` (`total`, `page`, `limit`, `totalPages`, `hasNext`, `hasPrev`).

```bash
curl -X GET "http://localhost:8010/api/v1/banners"
```

**Response Default Tanpa Query (`200 OK`):**

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": [
    {
      "id": "clban_tech_01",
      "title": "Flash Sale Gadget 11.11",
      "imageUrl": "https://cdn.larisin.local/banners/desktop/tech-1111.webp",
      "mobileImageUrl": "https://cdn.larisin.local/banners/mobile/tech-1111.webp",
      "clickUrl": "/promo/flash-sale-gadget",
      "status": "ACTIVE",
      "startDate": null,
      "endDate": null,
      "sequence": 1,
      "clickCount": 1482,
      "createdAt": "2026-11-20T08:00:00.000Z",
      "updatedAt": "2026-11-24T04:00:00.000Z"
    }
  ],
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T12:00:00.000Z",
    "path": "/api/v1/banners",
    "requestId": "req-ban-01",
    "durationMs": 2
  }
}
```

**Response Dengan Query Paginasi (`GET /api/v1/banners?page=1&limit=5`):**

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": [
    {
      "id": "clban_tech_01",
      "title": "Flash Sale Gadget 11.11",
      "imageUrl": "https://cdn.larisin.local/banners/desktop/tech-1111.webp",
      "mobileImageUrl": "https://cdn.larisin.local/banners/mobile/tech-1111.webp",
      "clickUrl": "/promo/flash-sale-gadget",
      "status": "ACTIVE",
      "startDate": null,
      "endDate": null,
      "sequence": 1,
      "clickCount": 1482,
      "createdAt": "2026-11-20T08:00:00.000Z",
      "updatedAt": "2026-11-24T04:00:00.000Z"
    }
  ],
  "error": null,
  "meta": {
    "total": 4,
    "page": 1,
    "limit": 5,
    "totalPages": 1,
    "hasNext": false,
    "hasPrev": false,
    "timestamp": "2026-11-24T12:01:00.000Z",
    "path": "/api/v1/banners?page=1&limit=5",
    "requestId": "req-ban-02",
    "durationMs": 3
  }
}
```

### `PATCH` dan `POST /api/v1/banners/:id/click`

Menambah counter `clickCount` banner secara atomik (`{ increment: 1 }`) untuk pelacakan CTR.

- **Alias**: `PATCH` / `POST` pada `/api/v1/promos/:id/click` dan `/api/v1/api/banners/:id/click`
- **Auth & Permission**: Publik (tanpa guard)
- **HTTP Status**: `204 No Content` (body kosong)
- **Rate Limit**:
  - Path `/api/v1/banners/:id/click` & `/api/v1/api/banners/:id/click` → `mutation` (`90 req / 60s`)
  - Path `/api/v1/promos/:id/click` → `transactional_write` (`30 req / 60s`) — **disarankan selalu memakai path kanonik `/banners/:id/click`**!
- **Perilaku Error**: `BannersService.trackClick()` membungkus `prisma.banner.update()` dalam blok `try { ... } catch {}` yang mengabaikan error (fire-and-forget). ID banner yang tidak eksis tetap mengembalikan `204 No Content`.

```bash
curl -i -X POST "http://localhost:8010/api/v1/banners/clban_tech_01/click"
```

**Response (`204 No Content`):**

```text
HTTP/1.1 204 No Content
x-trace-id: req-ban-03
x-response-time: 4ms
```

## Endpoint Admin `BannersController`

> [!NOTE]
> Endpoint upload media banner (`POST /api/v1/admin/banners/media?target=desktop|mobile`) didokumentasikan secara lengkap pada [Media Uploads API Reference](./media-uploads.md#post-apiv1adminbannersmedia).

### `POST /api/v1/admin/banners`

Membuat banner promo baru menggunakan JSON payload (URL gambar diunggah terlebih dahulu via `POST /api/v1/admin/banners/media`).

- **Alias**: `POST /api/v1/api/admin/banners`
- **Auth & Permission**: `JwtAuthGuard`, `PermissionsGuard`, `@RequirePermissions({ action: 'promotion:manage' })`
- **Rate Limit**: `mutation` (`90 req / 60s`)
- **Resolusi `sequence` & Anti-Duplikasi**:
  - Jika `sequence` tidak dikirim (`undefined`/`null`), service otomatis memanggil `getNextSequence()` dan mengisi `lastActiveSequence + 1`.
  - Jika `status` target adalah `'ACTIVE'` (atau kosong, karena default `'ACTIVE'`), service memeriksa apakah ada banner `ACTIVE` lain dengan `sequence` sama. Jika bentrok → `400 BAD_REQUEST` dengan `details: { sequence, conflictingBannerId, conflictingTitle }`.
- **Side Effects**: Memanggil `this.invalidateCache()`.

```bash
curl -X POST "http://localhost:8010/api/v1/admin/banners" \
  -H "Authorization: Bearer <ADMIN_ACCESS_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{
    "title": "Payday Sale Elektronik",
    "imageUrl": "https://cdn.larisin.local/banners/desktop/payday-elek.webp",
    "mobileImageUrl": "https://cdn.larisin.local/banners/mobile/payday-elek.webp",
    "clickUrl": "/promo/payday-sale",
    "sequence": 2,
    "status": "ACTIVE"
  }'
```

**Response (`201 Created`):**

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Success",
  "data": {
    "id": "clban_payday_02",
    "title": "Payday Sale Elektronik",
    "imageUrl": "https://cdn.larisin.local/banners/desktop/payday-elek.webp",
    "mobileImageUrl": "https://cdn.larisin.local/banners/mobile/payday-elek.webp",
    "clickUrl": "/promo/payday-sale",
    "status": "ACTIVE",
    "startDate": null,
    "endDate": null,
    "sequence": 2,
    "clickCount": 0,
    "createdAt": "2026-11-24T12:10:00.000Z",
    "updatedAt": "2026-11-24T12:10:00.000Z"
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T12:10:00.000Z",
    "path": "/api/v1/admin/banners",
    "requestId": "req-ban-04",
    "durationMs": 14
  }
}
```

### `GET /api/v1/admin/banners/next-sequence`

Mengembalikan nomor urut tertinggi di antara banner berstatus `ACTIVE` beserta rekomendasi nomor urut berikutnya (`lastActiveSequence + 1`). Digunakan form tambah banner untuk pre-fill input `sequence`.

- **Alias**: `GET /api/v1/api/admin/banners/next-sequence`
- **Auth & Permission**: `JwtAuthGuard`, `PermissionsGuard`, `@RequirePermissions({ action: 'promotion:read' })`
- **Rate Limit**: `public_read` (`240 req / 60s`)

```bash
curl -X GET "http://localhost:8010/api/v1/admin/banners/next-sequence" \
  -H "Authorization: Bearer <ADMIN_ACCESS_TOKEN>"
```

**Response (`200 OK`):**

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": {
    "lastActiveSequence": 2,
    "nextSequence": 3
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T12:11:00.000Z",
    "path": "/api/v1/admin/banners/next-sequence",
    "requestId": "req-ban-05",
    "durationMs": 4
  }
}
```

### `GET /api/v1/admin/banners`

Mengambil daftar seluruh banner (semua status: `ACTIVE`, `INACTIVE`, `SCHEDULED`) dengan paginasi, filter status, dan pencarian judul untuk tabel manajemen admin.

- **Alias**: `GET /api/v1/api/admin/banners`
- **Auth & Permission**: `JwtAuthGuard`, `PermissionsGuard`, `@RequirePermissions({ action: 'promotion:read' })`
- **Rate Limit**: `public_read` (`240 req / 60s`)
- **Urutan Aktual**: `orderBy: { sequence: 'asc' }` (hanya 1 tingkat; tanpa tie-breaker `createdAt`/`id`).

| Query Param | Tipe | Default | Keterangan |
| --- | --- | --- | --- |
| `page` | `string` (integer) | `1` | Nomor halaman (`parseInt(page, 10)` tanpa clamping) |
| `limit` | `string` (integer) | `10` | Jumlah baris per halaman (`parseInt(limit, 10)` tanpa clamping) |
| `status` | `BannerStatus` | — | Filter opsional: `ACTIVE`, `INACTIVE`, atau `SCHEDULED` |
| `search` | `string` | — | Pencarian `title` (`contains`, case-insensitive) |

```bash
curl -X GET "http://localhost:8010/api/v1/admin/banners?page=1&limit=10&status=ACTIVE" \
  -H "Authorization: Bearer <ADMIN_ACCESS_TOKEN>"
```

**Response (`200 OK`):**

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": [
    {
      "id": "clban_tech_01",
      "title": "Flash Sale Gadget 11.11",
      "imageUrl": "https://cdn.larisin.local/banners/desktop/tech-1111.webp",
      "mobileImageUrl": "https://cdn.larisin.local/banners/mobile/tech-1111.webp",
      "clickUrl": "/promo/flash-sale-gadget",
      "status": "ACTIVE",
      "startDate": null,
      "endDate": null,
      "sequence": 1,
      "clickCount": 1482,
      "createdAt": "2026-11-20T08:00:00.000Z",
      "updatedAt": "2026-11-24T04:00:00.000Z"
    }
  ],
  "error": null,
  "meta": {
    "total": 2,
    "page": 1,
    "limit": 10,
    "totalPages": 1,
    "timestamp": "2026-11-24T12:12:00.000Z",
    "path": "/api/v1/admin/banners?page=1&limit=10&status=ACTIVE",
    "requestId": "req-ban-06",
    "durationMs": 7
  }
}
```

### `PUT` dan `PATCH /api/v1/admin/banners/:id`

Memperbarui sebagian atau seluruh field banner promo. Kedua HTTP method (`PUT` dan `PATCH`) menjalankan logika identik melalui `BannersService.update(id, updateBannerDto)`.

- **Alias**: `PUT` / `PATCH` pada `/api/v1/api/admin/banners/:id`
- **Auth & Permission**: `JwtAuthGuard`, `PermissionsGuard`, `@RequirePermissions({ action: 'promotion:manage' })`
- **Rate Limit**: `mutation` (`90 req / 60s`)
- **Validasi Bisnis**:
  1. Jika banner tidak ditemukan → `404 NOT_FOUND` (`details: { bannerId: id }`).
  2. Jika status hasil (`updateBannerDto.status ?? banner.status`) adalah `'ACTIVE'`, service memeriksa konflik `sequence` pada banner `ACTIVE` lain (`id: { not: id }`). Jika bentrok → `400 BAD_REQUEST`.
- **Side Effects**: Memanggil `this.invalidateCache()`.

```bash
curl -X PATCH "http://localhost:8010/api/v1/admin/banners/clban_payday_02" \
  -H "Authorization: Bearer <ADMIN_ACCESS_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{
    "title": "Payday Sale Elektronik & Gadget",
    "status": "INACTIVE"
  }'
```

**Response (`200 OK`):**

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": {
    "id": "clban_payday_02",
    "title": "Payday Sale Elektronik & Gadget",
    "imageUrl": "https://cdn.larisin.local/banners/desktop/payday-elek.webp",
    "mobileImageUrl": "https://cdn.larisin.local/banners/mobile/payday-elek.webp",
    "clickUrl": "/promo/payday-sale",
    "status": "INACTIVE",
    "startDate": null,
    "endDate": null,
    "sequence": 2,
    "clickCount": 0,
    "createdAt": "2026-11-24T12:10:00.000Z",
    "updatedAt": "2026-11-24T12:14:00.000Z"
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T12:14:00.000Z",
    "path": "/api/v1/admin/banners/clban_payday_02",
    "requestId": "req-ban-07",
    "durationMs": 10
  }
}
```

### `DELETE /api/v1/admin/banners/:id`

Menghapus banner secara permanen (**hard delete**).

- **Alias**: `DELETE /api/v1/api/admin/banners/:id`
- **Auth & Permission**: `JwtAuthGuard`, `PermissionsGuard`, `@RequirePermissions({ action: 'promotion:manage' })`
- **Rate Limit**: `mutation` (`90 req / 60s`)
- **Error**: `404 NOT_FOUND` jika banner tidak ditemukan.
- **Side Effects**: Memanggil `this.invalidateCache()`. File gambar di File Gateway **tidak** dihapus otomatis.

```bash
curl -X DELETE "http://localhost:8010/api/v1/admin/banners/clban_payday_02" \
  -H "Authorization: Bearer <ADMIN_ACCESS_TOKEN>"
```

**Response (`200 OK`):**

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": {
    "id": "clban_payday_02",
    "title": "Payday Sale Elektronik & Gadget",
    "imageUrl": "https://cdn.larisin.local/banners/desktop/payday-elek.webp",
    "mobileImageUrl": "https://cdn.larisin.local/banners/mobile/payday-elek.webp",
    "clickUrl": "/promo/payday-sale",
    "status": "INACTIVE",
    "startDate": null,
    "endDate": null,
    "sequence": 2,
    "clickCount": 0,
    "createdAt": "2026-11-24T12:10:00.000Z",
    "updatedAt": "2026-11-24T12:14:00.000Z"
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T12:16:00.000Z",
    "path": "/api/v1/admin/banners/clban_payday_02",
    "requestId": "req-ban-08",
    "durationMs": 9
  }
}
```

## Catatan Implementasi dan Kerentanan Aktual

> [!WARNING] Implementation Note
> Catatan audit historis memuat temuan yang telah ditangani maupun yang masih perlu ditinjau:
>
> 1. **[P0 — Vendor Banner Takeover via `promotion:manage`]**: Seluruh endpoint admin banner menggunakan `@RequirePermissions({ action: 'promotion:manage' })` (dan `promotion:read`) **tanpa** restriksi khusus Platform Admin. Pada `PermissionsGuard.checkPermission()` (`src/core/guards/permissions.guard.ts` baris 108–110), fallback terakhir memeriksa `Object.values(tenantPermissions).some(p => p.includes(action) || p.includes('promotion:manage'))`. Sementara itu, role tenant **Vendor Owner** dan **Admin Toko** memiliki izin `promotion:manage` pada `tenant_permissions[shopId]` (`scripts/seed/seed-user.ts` baris 1956, 1976, 1994; `src/modules/vendor/domain/vendor-preset-roles.ts` baris 30, 54). Akibatnya, **setiap vendor dapat mengakses seluruh endpoint `/api/v1/admin/banners*`** — membaca, membuat, mengunggah media, mengubah, hingga menghapus hero banner utama marketplace! Lihat panduan mitigasi di [Security Controls](../40-security/security-controls.md) dan [Permission Catalog](../40-security/permission-catalog.md).
> 2. **[P1 — Public banner visibility leak: FIXED (2026-12-06)]**: `BannerQueryDto.status` kini hanya menerima `all`, `ACTIVE`, atau `SCHEDULED`; nilai lain (termasuk `INACTIVE`) ditolak sebagai validation error. `BannersService.getActiveBanners()` menerapkan filter visibilitas publik secara fail-closed, membatasi `SCHEDULED` ke jendela tayang aktif, membatasi pagination, dan mengurutkan `sequence` secara deterministik. Cache default juga menyaring ulang banner terjadwal pada waktu baca agar banner yang sudah kedaluwarsa tidak tersaji setelah TTL cache.
> 3. **[P1 — `CreateBannerDto.description` Memicu Prisma 500 Crash]**: `CreateBannerDto` (dan `UpdateBannerDto`) mendeklarasikan `@IsOptional() @IsString() description?: string` (`dto/banner.dto.ts` baris 14–16), namun `model Banner` di `src/prisma/product-catalog/schema.prisma` **tidak memiliki kolom `description`**. Karena `BannersService.create()` dan `update()` meneruskan objek DTO langsung ke Prisma (`data: createBannerDto`), menyertakan field `description` pada request body akan selalu gagal dengan **HTTP `500 Internal Server Error`** (`Unknown argument 'description'`).
> 4. **[P2 — Unclamped `page` / `limit` & `NaN` pada `GET /api/v1/admin/banners`]**: `BannersController.findAll()` menggunakan `parseInt(page, 10)` dan `parseInt(limit, 10)` tanpa batas minimum/maksimum dan tanpa fallback `NaN`. Mengirim `?page=0` (menghasilkan `skip = -10`), `?page=abc` (`NaN`), `?limit=100000` (DoS memori), atau `?status=INVALID` akan memicu crash Prisma `500` atau degradasi performa. Selain itu, objek `meta` belum menyertakan `hasNext`/`hasPrev` dari `createPaginationMeta`.
> 5. **[Quirk — Rate Limit `/promos/:id/click` 30 req/menit]**: `ApiRateLimitGuard` mengklasifikasikan setiap write request dengan substring `/promos` ke tier `transactional_write` (`30 req / 60s`), sedangkan path kanonik `/banners/:id/click` masuk tier `mutation` (`90 req / 60s`). Storefront dan mobile app wajib menggunakan `POST /api/v1/banners/:id/click`.

## [Planned / RFC v1.0] Atomic Banner Sequence Reordering

> [!NOTE] Status: Planned / RFC v1.0 (`promo-banner-ordering-2026`)
> Kontrak di bawah ini berstatus **Terencana (Frozen RFC v1.0)** dan **belum diimplementasikan** pada `src/modules/product-catalog/controller/banner.controller.ts`, `service/banner.service.ts`, maupun `src/core/exceptions/error-codes.ts`. Dokumentasi ditulis dalam format siap-promosi: setelah kode RFC ini dirilis ke produksi, engineer cukup menghapus blok callout status ini tanpa menulis ulang spesifikasi kontrak. Lihat keputusan arsitektur lengkap di [ADR-0007](../90-decisions/ADR-0007-planned-banner-sequence-ordering-advisory-lock.md) dan alur bisnis di [Banner Management & Ordering](../20-business-flows/banner-management-and-ordering.md).

### `PATCH /api/v1/admin/banners/:id/sequence`

Menggeser urutan satu banner promo secara atomik terhadap tetangga langsungnya (`UP` atau `DOWN`) sambil menormalisasi seluruh urutan menjadi bilangan rapat `1..N` (auto-healing terhadap celah atau angka duplikat).

- **Alias Kompatibilitas**: `PATCH /api/v1/api/admin/banners/:id/sequence`
- **Auth & Permission**: `JwtAuthGuard`, `PermissionsGuard`, `@RequirePermissions({ action: 'promotion:manage' })` (disarankan dikombinasikan dengan guard Platform Admin untuk menutup P0 Vendor Banner Takeover)
- **Rate Limit**: `mutation` (`90 req / 60s`)
- **Kontrol Konkurensi Database**: Seluruh operasi dibungkus dalam `prisma.$transaction()` yang diawali transaction-level advisory lock PostgreSQL:

```sql
SELECT pg_advisory_xact_lock(735202601);
```

- **Pure Domain Policy**: Perhitungan pertukaran posisi dan normalisasi `1..N` diisolasi pada pure function `computeBannerSequenceSwap()` dan `normalizeContiguousBannerSequences()` di `src/modules/product-catalog/domain/banner-sequence.policy.ts` (nol dependency NestJS/Prisma).
- **Cache Invalidation**: `this.invalidateCache()` dipanggil tepat setelah transaksi `COMMIT` sukses, sehingga `GET /api/v1/banners` menyajikan urutan baru dalam `0 ms`.

#### Request Body (`ReorderBannerSequenceDto`)

| Field | Tipe | Wajib | Validasi | Keterangan |
| --- | --- | --- | --- | --- |
| `direction` | `'UP' \| 'DOWN'` | Ya | `@IsEnum(BannerReorderDirection)` | Arah pergeseran urutan. Dirancang extensible untuk `'TOP' \| 'BOTTOM'` pada v1.1 tanpa breaking change |

```bash
curl -X PATCH "http://localhost:8010/api/v1/admin/banners/clban_fashion/sequence" \
  -H "Authorization: Bearer <ADMIN_ACCESS_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{
    "direction": "UP"
  }'
```

#### Response (`200 OK`)

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": {
    "movedBanner": {
      "id": "clban_fashion",
      "title": "Fashion",
      "previousSequence": 2,
      "currentSequence": 1
    },
    "swappedWithBanner": {
      "id": "clban_tech",
      "title": "Teknologi",
      "previousSequence": 1,
      "currentSequence": 2
    },
    "updatedCount": 2
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T04:30:00.000Z",
    "path": "/api/v1/admin/banners/clban_fashion/sequence",
    "requestId": "req-991a2b",
    "durationMs": 7
  }
}
```

#### Matriks Error Endpoint Reorder

| HTTP Status | `error.code` | Kondisi Pemicu | `message` Backend |
| --- | --- | --- | --- |
| `400` | `VALIDATION_ERROR` | `direction` kosong atau bukan `'UP'` / `'DOWN'` | `"Arah perubahan urutan harus berupa UP (naik) atau DOWN (turun)."` |
| `400` | `BANNER_SEQUENCE_OUT_OF_BOUNDS` | Klik `UP` pada urutan paling atas (`index 0`) | `"Banner promo sudah berada di urutan paling atas dan tidak dapat digeser naik lagi."` |
| `400` | `BANNER_SEQUENCE_OUT_OF_BOUNDS` | Klik `DOWN` pada urutan paling bawah (`index N-1`) | `"Banner promo sudah berada di urutan paling bawah dan tidak dapat digeser turun lagi."` |
| `401` | `UNAUTHORIZED` | Access Token tidak ada / kedaluwarsa | Ditangani `JwtAuthGuard` |
| `403` | `INSUFFICIENT_PERMISSION` | Aktor tidak memiliki izin `promotion:manage` | Ditangani `PermissionsGuard` |
| `404` | `BANNER_NOT_FOUND` | Banner tidak ditemukan atau sudah dihapus admin lain | `"Banner promo tidak ditemukan atau telah dihapus."` |

> [!TIP]
> Kode error tambahan `BANNER_SEQUENCE_CONFLICT` (`HTTP 400` / `409`) juga direncanakan pada `src/core/exceptions/error-codes.ts` untuk menggantikan `ErrorCode.BAD_REQUEST` generik pada validasi bentrok sequence aktif di `POST /api/v1/admin/banners` dan `PATCH/PUT /api/v1/admin/banners/:id`.

### Penyempurnaan Non-Breaking pada Endpoint Eksisting (RFC v1.0)

| Endpoint | Peningkatan Terencana | Dampak Kontrak |
| --- | --- | --- |
| `GET /api/v1/admin/banners` | Ubah `orderBy` menjadi 3 tingkat `[{ sequence: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }]` dan gunakan `createPaginationMeta(total, page, limit)` | 100% backward-compatible (menambah `hasNext`, `hasPrev`) |
| `DELETE /api/v1/admin/banners/:id` | Jalankan di dalam `prisma.$transaction` + `pg_advisory_xact_lock(735202601)`, lalu rapatkan sequence sisa menjadi `1..N` dan panggil `invalidateCache()` | 100% backward-compatible (mencegah celah `1, 2, 4`) |
| `GET /api/v1/banners` | Ubah `orderBy` menjadi 3 tingkat `[{ sequence: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }]` | 100% backward-compatible (urutan storefront identik dengan admin) |

### Kontrak Integrasi Frontend B2B & SLA Propagasi Cache

- **Komponen UI Admin**: `<BannerSequenceCell />` (badge urutan + tombol shortcut `▲` / `▼`), custom hook `useReorderBannerSequence` (TanStack Query Optimistic UI + single-flight lock + rollback otomatis saat gagal), serta `HeroSliderPreview` (live preview terurut eksplisit `sequence ASC`).
- **Target Latensi Propagasi**:
  - Tabel Admin & `HeroSliderPreview`: `0 ms` (Optimistic UI) / `< 300 ms` (refetch lintas halaman).
  - Backend `GET /api/v1/banners`: `0 ms` setelah transaksi `COMMIT` (instant in-memory purge).
  - B2C Storefront Homepage (`ISR revalidate = 60`): `≤ 60 detik` (v1.0).

## Dokumen Terkait

- [API Reference Overview](./README.md)
- [Media Uploads API Reference](./media-uploads.md)
- [Error Codes Reference](./error-codes.md)
- [Banner Management & Ordering Flow](../20-business-flows/banner-management-and-ordering.md)
- [ADR-0007: Planned Banner Sequence Ordering & Advisory Lock](../90-decisions/ADR-0007-planned-banner-sequence-ordering-advisory-lock.md)
- [B2B Admin Banner & Category UI](../60-frontend-integration/b2b-admin-banner-and-category-ui.md)
