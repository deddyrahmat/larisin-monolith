---
title: Categories API Reference
module: product-catalog-module
doc_type: reference
status: stable
owner: "@team-catalog"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/product-catalog/controller/category.controller.ts
  - src/modules/product-catalog/dto/category.dto.ts
  - src/modules/product-catalog/service/category.service.ts
  - src/prisma/product-catalog/schema.prisma
---

# Categories API Reference

Dokumen ini merinci seluruh **6 endpoint** pada `CategoriesController` (`@Controller('categories')`, prefix global `/api/v1/categories`). Endpoint baca bersifat publik (`public_read`, 240 req/menit), sedangkan endpoint mutasi (`POST`, `PATCH`, `DELETE`) dilindungi `JwtAuthGuard` + `PermissionsGuard` dengan izin `category:manage` (`mutation`, 90 req/menit).

## Skema DTO

### `CreateCategoryDto`

Didefinisikan pada `src/modules/product-catalog/dto/category.dto.ts`.

| Field | Tipe | Wajib | Validasi (`class-validator`) | Keterangan |
| --- | --- | --- | --- | --- |
| `name` | `string` | Ya | `@IsString()` | Nama kategori (kolom `categories.name` bersifat `@unique`; dicek sebelum insert) |
| `slug` | `string` | Ya | `@IsString()` | Slug URL unik (kolom `categories.slug` bersifat `@unique`) |
| `description` | `string` | Tidak | `@IsOptional() @IsString()` | Deskripsi singkat kategori |
| `parentId` | `string` | Tidak | `@IsOptional() @IsString()` | ID kategori induk (`categories.id`) untuk menyusun hierarki parent-child |

### `UpdateCategoryDto`

Seluruh field bersifat `@IsOptional()` dengan aturan validasi `@IsString()`.

| Field | Tipe | Wajib | Keterangan |
| --- | --- | --- | --- |
| `name` | `string` | Tidak | Jika berubah dari nilai lama, service memeriksa keunikan `name` sebelum update |
| `slug` | `string` | Tidak | Mengubah slug kategori (harus unik pada kolom `categories.slug`) |
| `description` | `string` | Tidak | Memperbarui deskripsi kategori |
| `parentId` | `string` | Tidak | Mengubah parent kategori (harus merujuk ID kategori yang valid) |

> [!NOTE]
> Tabel `categories` pada `src/prisma/product-catalog/schema.prisma` **tidak memiliki kolom `iconUrl`** ataupun kolom urutan (`sequence`). Seluruh tampilan ikon kategori di storefront ditangani pada layer frontend melalui pemetaan `slug`.

## Endpoint `CategoriesController`

### `POST /api/v1/categories`

Membuat kategori baru (root maupun subkategori).

- **Auth & Permission**: `JwtAuthGuard`, `PermissionsGuard`, `@RequirePermissions({ action: 'category:manage' })`
- **Rate Limit**: `mutation` (`90 req / 60s`)
- **Validasi Bisnis**: Memeriksa `prisma.category.findUnique({ where: { name } })`. Jika nama sudah ada → `400 BAD_REQUEST`.
- **Side Effects**: Memancarkan event `category.created` `[Orphan — Belum Ada Listener]` via `EventEmitter2` (lihat [Internal Contract & Events](./internal-contract-and-events.md)).

```bash
curl -X POST "http://localhost:8010/api/v1/categories" \
  -H "Authorization: Bearer <ADMIN_ACCESS_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "Headphone & Earphone",
    "slug": "headphone-earphone",
    "description": "Perangkat audio personal berkabel dan nirkabel",
    "parentId": "clxcat_audio"
  }'
```

**Response (`201 Created`):**

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Success",
  "data": {
    "id": "clxcat_headphone",
    "name": "Headphone & Earphone",
    "slug": "headphone-earphone",
    "description": "Perangkat audio personal berkabel dan nirkabel",
    "parentId": "clxcat_audio",
    "createdAt": "2026-11-24T12:00:00.000Z",
    "updatedAt": "2026-11-24T12:00:00.000Z"
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T12:00:00.000Z",
    "path": "/api/v1/categories",
    "requestId": "req-cat-01",
    "durationMs": 12
  }
}
```

### `GET /api/v1/categories`

Mengambil daftar seluruh kategori dalam format flat dengan 1 level `children`, atau dalam format pohon 3 level bila query `?tree=true` atau `?tree=1` diberikan.

- **Auth & Permission**: Publik (tanpa guard)
- **Rate Limit**: `public_read` (`240 req / 60s`)

| Query Param | Tipe | Default | Keterangan |
| --- | --- | --- | --- |
| `tree` | `'true' \| '1' \| string` | `undefined` | Jika `'true'` atau `'1'`, mendelegasikan langsung ke `CategoriesService.getTree()` (pohon 3 level mulai dari `parentId: null`). Jika tidak, mengembalikan semua baris kategori (root + child) secara flat dengan relasi `children` 1 level, terurut `name ASC` |

```bash
curl -X GET "http://localhost:8010/api/v1/categories"
```

**Response Flat Default (`200 OK` — 1 Level `children`):**

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": [
    {
      "id": "clxcat_audio",
      "name": "Audio",
      "slug": "audio",
      "description": "Perangkat audio rumah dan personal",
      "parentId": "clxcat_elektronik",
      "createdAt": "2026-11-24T10:00:00.000Z",
      "updatedAt": "2026-11-24T10:00:00.000Z",
      "children": [
        {
          "id": "clxcat_headphone",
          "name": "Headphone & Earphone",
          "slug": "headphone-earphone",
          "description": "Perangkat audio personal berkabel dan nirkabel",
          "parentId": "clxcat_audio",
          "createdAt": "2026-11-24T12:00:00.000Z",
          "updatedAt": "2026-11-24T12:00:00.000Z"
        }
      ]
    },
    {
      "id": "clxcat_elektronik",
      "name": "Elektronik",
      "slug": "elektronik",
      "description": "Gadget dan perangkat elektronik",
      "parentId": null,
      "createdAt": "2026-11-24T09:00:00.000Z",
      "updatedAt": "2026-11-24T09:00:00.000Z",
      "children": [
        {
          "id": "clxcat_audio",
          "name": "Audio",
          "slug": "audio",
          "description": "Perangkat audio rumah dan personal",
          "parentId": "clxcat_elektronik",
          "createdAt": "2026-11-24T10:00:00.000Z",
          "updatedAt": "2026-11-24T10:00:00.000Z"
        }
      ]
    },
    {
      "id": "clxcat_headphone",
      "name": "Headphone & Earphone",
      "slug": "headphone-earphone",
      "description": "Perangkat audio personal berkabel dan nirkabel",
      "parentId": "clxcat_audio",
      "createdAt": "2026-11-24T12:00:00.000Z",
      "updatedAt": "2026-11-24T12:00:00.000Z",
      "children": []
    }
  ],
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T12:05:00.000Z",
    "path": "/api/v1/categories",
    "requestId": "req-cat-02",
    "durationMs": 8
  }
}
```

### `GET /api/v1/categories/tree`

Mengambil pohon kategori berjenjang hingga **3 level** (Level 1 Root `parentId: null` → Level 2 `children` → Level 3 `children.children`), masing-masing level diurutkan `name ASC`.

- **Auth & Permission**: Publik (tanpa guard)
- **Rate Limit**: `public_read` (`240 req / 60s`)
- **Ekivalen**: `GET /api/v1/categories?tree=true` dan `GET /api/v1/categories?tree=1`

```bash
curl -X GET "http://localhost:8010/api/v1/categories/tree"
```

**Response (`200 OK` — Pohon 3 Level):**

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": [
    {
      "id": "clxcat_elektronik",
      "name": "Elektronik",
      "slug": "elektronik",
      "description": "Gadget dan perangkat elektronik",
      "parentId": null,
      "createdAt": "2026-11-24T09:00:00.000Z",
      "updatedAt": "2026-11-24T09:00:00.000Z",
      "children": [
        {
          "id": "clxcat_audio",
          "name": "Audio",
          "slug": "audio",
          "description": "Perangkat audio rumah dan personal",
          "parentId": "clxcat_elektronik",
          "createdAt": "2026-11-24T10:00:00.000Z",
          "updatedAt": "2026-11-24T10:00:00.000Z",
          "children": [
            {
              "id": "clxcat_headphone",
              "name": "Headphone & Earphone",
              "slug": "headphone-earphone",
              "description": "Perangkat audio personal berkabel dan nirkabel",
              "parentId": "clxcat_audio",
              "createdAt": "2026-11-24T12:00:00.000Z",
              "updatedAt": "2026-11-24T12:00:00.000Z"
            }
          ]
        }
      ]
    }
  ],
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T12:06:00.000Z",
    "path": "/api/v1/categories/tree",
    "requestId": "req-cat-03",
    "durationMs": 6
  }
}
```

### `GET /api/v1/categories/:id`

Mengambil detail satu kategori beserta daftar 1 level `children` miliknya (tanpa urutan khusus pada `children`).

- **Auth & Permission**: Publik (tanpa guard)
- **Rate Limit**: `public_read` (`240 req / 60s`)
- **Error**: `404 CATEGORY_NOT_FOUND` jika ID tidak ditemukan.

```bash
curl -X GET "http://localhost:8010/api/v1/categories/clxcat_audio"
```

**Response (`200 OK`):**

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": {
    "id": "clxcat_audio",
    "name": "Audio",
    "slug": "audio",
    "description": "Perangkat audio rumah dan personal",
    "parentId": "clxcat_elektronik",
    "createdAt": "2026-11-24T10:00:00.000Z",
    "updatedAt": "2026-11-24T10:00:00.000Z",
    "children": [
      {
        "id": "clxcat_headphone",
        "name": "Headphone & Earphone",
        "slug": "headphone-earphone",
        "description": "Perangkat audio personal berkabel dan nirkabel",
        "parentId": "clxcat_audio",
        "createdAt": "2026-11-24T12:00:00.000Z",
        "updatedAt": "2026-11-24T12:00:00.000Z"
      }
    ]
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T12:07:00.000Z",
    "path": "/api/v1/categories/clxcat_audio",
    "requestId": "req-cat-04",
    "durationMs": 5
  }
}
```

### `PATCH /api/v1/categories/:id`

Memperbarui metadata atau relasi induk kategori.

- **Auth & Permission**: `JwtAuthGuard`, `PermissionsGuard`, `@RequirePermissions({ action: 'category:manage' })`
- **Rate Limit**: `mutation` (`90 req / 60s`)
- **Validasi Bisnis**:
  1. Memeriksa keberadaan kategori (`404 CATEGORY_NOT_FOUND`).
  2. Jika `name` baru berbeda dari `name` lama, memeriksa konflik nama (`400 BAD_REQUEST`).
- **Side Effects**: Memancarkan event `category.updated` `[Orphan — Belum Ada Listener]` via `EventEmitter2`.

```bash
curl -X PATCH "http://localhost:8010/api/v1/categories/clxcat_headphone" \
  -H "Authorization: Bearer <ADMIN_ACCESS_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "Headphone, Earphone & TWS",
    "description": "Perangkat audio personal berkabel, nirkabel, dan TWS"
  }'
```

**Response (`200 OK`):**

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": {
    "id": "clxcat_headphone",
    "name": "Headphone, Earphone & TWS",
    "slug": "headphone-earphone",
    "description": "Perangkat audio personal berkabel, nirkabel, dan TWS",
    "parentId": "clxcat_audio",
    "createdAt": "2026-11-24T12:00:00.000Z",
    "updatedAt": "2026-11-24T12:10:00.000Z"
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T12:10:00.000Z",
    "path": "/api/v1/categories/clxcat_headphone",
    "requestId": "req-cat-05",
    "durationMs": 9
  }
}
```

### `DELETE /api/v1/categories/:id`

Menghapus kategori secara permanen (**hard delete**).

- **Auth & Permission**: `JwtAuthGuard`, `PermissionsGuard`, `@RequirePermissions({ action: 'category:manage' })`
- **Rate Limit**: `mutation` (`90 req / 60s`)
- **Error**: `404 CATEGORY_NOT_FOUND` jika ID tidak ditemukan.
- **Side Effects**: Menjalankan `prisma.category.delete({ where: { id } })` dan memancarkan event `category.deleted` `[Orphan — Belum Ada Listener]`.

```bash
curl -X DELETE "http://localhost:8010/api/v1/categories/clxcat_headphone" \
  -H "Authorization: Bearer <ADMIN_ACCESS_TOKEN>"
```

**Response (`200 OK`):**

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": {
    "message": "Kategori clxcat_headphone berhasil dihapus"
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T12:15:00.000Z",
    "path": "/api/v1/categories/clxcat_headphone",
    "requestId": "req-cat-06",
    "durationMs": 11
  }
}
```

## Catatan Implementasi dan Keterbatasan Aktual

> [!WARNING] Implementation Note
> Terdapat beberapa perilaku aktual pada `CategoriesService` dan skema Prisma yang wajib diwaspadai oleh tim Backend dan Frontend Admin:
>
> 1. **Bahaya `onDelete: Cascade` pada Produk (Data Loss Risk)**: Relasi `Product.category` di `src/prisma/product-catalog/schema.prisma` (baris 68) didefinisikan sebagai `@relation(fields: [categoryId], references: [id], onDelete: Cascade)`. Menjalankan `DELETE /api/v1/categories/:id` akan melakukan **hard delete permanen terhadap seluruh produk, gambar produk, dan varian produk** di bawah kategori tersebut tanpa konfirmasi dan tanpa soft delete! Sementara itu, bila kategori masih memiliki subkategori (`children`), self-relation `CategoryToParent` tidak memiliki cascade sehingga PostgreSQL melempar error foreign key `P2003` yang keluar sebagai HTTP `500`.
> 2. **Duplikasi `slug` Bocor sebagai HTTP `500` (`P2002`)**: `CategoriesService.create()` dan `update()` hanya memeriksa keunikan `name` sebelum query write, tidak memeriksa keunikan `slug`. Jika `slug` sudah dipakai kategori lain, Prisma melempar `P2002` yang tidak dipetakan oleh `GlobalExceptionFilter` → keluar sebagai `500 INTERNAL_SERVER_ERROR`.
> 3. **`parentId` Tidak Ditemukan Bocor sebagai HTTP `500` (`P2003`)**: Service tidak memverifikasi apakah `parentId` eksis di tabel `categories` sebelum `create()` atau `update()`. Mengirim `parentId` yang tidak valid memicu foreign key violation `P2003` → keluar sebagai `500 INTERNAL_SERVER_ERROR`.
> 4. **Tidak Ada Deteksi Circular `parentId` maupun Batas Kedalaman**: `PATCH /api/v1/categories/:id` tidak menolak `parentId === id` (self-parent) maupun siklus `A → B → A`. Kategori yang menjadi bagian siklus atau berada di kedalaman ≥ 4 tidak akan muncul pada `GET /api/v1/categories/tree` (yang hanya mengambil `parentId: null` hingga 3 level).
> 5. **Tidak Ada Kolom `iconUrl` dan Tidak Ada Cache Invalidation Produk**: Model `Category` tidak menyimpan `iconUrl`. Selain itu, mutasi kategori tidak memanggil `ProductCatalogService.invalidateCatalogCache()`, sehingga cache listing produk dapat menyimpan nama/slug kategori lama hingga TTL 30 detik habis.

## Dokumen Terkait

- [API Reference Overview](./README.md)
- [Category Hierarchy Management Flow](../20-business-flows/category-hierarchy-management.md)
- [Error Codes Reference](./error-codes.md)
- [B2B Admin Banner & Category UI](../60-frontend-integration/b2b-admin-banner-and-category-ui.md)
