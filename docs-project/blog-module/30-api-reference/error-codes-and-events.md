---
title: Katalog Kode Error & Internal Events — Blog Module
module: blog-module
doc_type: reference
status: stable
owner: "@team-blog"
last_reviewed: 2026-11-24
source_of_truth:
  - src/core/exceptions/error-codes.ts
  - src/core/exceptions/app.exception.ts
  - src/core/exceptions/GlobalExceptionFilter.ts
  - src/core/security/api-rate-limit.guard.ts
  - src/core/guards/permissions.guard.ts
  - src/modules/auth/jwt-auth.guard.ts
  - src/core/infrastructure/file-gateway/file-uploader.service.ts
  - src/core/infrastructure/file-gateway/file-gateway.adapter.ts
  - src/modules/blog/blog.module.ts
  - src/modules/blog/service/blog.service.ts
  - src/modules/blog/service/categories.service.ts
  - src/modules/blog/service/tags.service.ts
---

# Katalog Kode Error & Internal Events — Blog Module

Dokumen ini terbagi menjadi dua bagian:

- **Bagian A**: Katalog lengkap seluruh `ErrorCode` terstruktur (`AppException`), exception bawaan NestJS, dan kebocoran error Prisma 500 yang dapat muncul pada 17 endpoint `blog-module`, beserta rekomendasi aksi pemulihan UI.
- **Bagian B**: Pemetaan batas modul internal (*module boundaries*), kontrak lintas modul, event `EventEmitter2`, `@OnEvent` listeners, dan `@Cron` schedulers pada `blog-module`.

---

## Bagian A: Katalog Kode Error

> [!NOTE]
> **Nol Kode Error Khusus Blog di `ErrorCode`**: Berdasarkan verifikasi pada `src/core/exceptions/error-codes.ts`, **tidak terdapat** entri enum `ErrorCode` spesifik blog (tidak ada `ARTICLE_NOT_FOUND`, `BLOG_SLUG_CONFLICT`, maupun `BLOG_CATEGORY_NOT_FOUND`). Seluruh service `blog-module` menggunakan kembali kode generik `NOT_FOUND`, `CONFLICT`, dan `BAD_REQUEST`.

### 1. Katalog `AppException` (`ErrorCode` Terstruktur)

Tabel berikut merangkum seluruh nilai `ErrorCode` aktual yang dapat dilempar oleh service, guard autentikasi, guard RBAC, guard rate-limit, dan filter global pada route `blog-module`:

| HTTP Status | `error.code` (`ErrorCode`) | Sumber Pelempar | Pesan Aktual / Contoh `details` | Aksi Pemulihan UI (Frontend / Mobile) |
|---|---|---|---|---|
| `400` | `BAD_REQUEST` | `BlogService.create()`, `BlogService.update()` (`BadRequestAppException`) | `"Kategori yang dipilih tidak valid atau tidak ditemukan"` (`details: null`) | Muat ulang daftar kategori (`GET /blog/categories`), sorot dropdown kategori, minta editor memilih ulang. |
| `400` | `VALIDATION_ERROR` | `GlobalExceptionFilter` fallback (atau `ValidationAppException`) | Fallback HTTP 400 tanpa `payload.error`/`payload.code` *(lihat catatan `ValidationPipe` di bawah)* | Tampilkan pesan kesalahan validasi pada form editor; jangan retry otomatis. |
| `401` | `UNAUTHORIZED` | `JwtAuthGuard` (`UnauthorizedAppException`) | `"Missing authentication token"` | Arahkan pengguna ke halaman login B2B portal atau picu alur refresh token. |
| `401` | `INVALID_TOKEN` | `JwtAuthGuard` (`UnauthorizedAppException`) | `"Wrong token type"` atau `"Invalid or expired token"` | Lakukan silent refresh token 1 kali; jika tetap gagal, bersihkan sesi dan redirect ke login. |
| `401` | `SESSION_AUDIENCE_MISMATCH` | `JwtAuthGuard` (`UnauthorizedAppException`) | `"Token mismatch for client app"` | Pastikan header `x-client-app: b2b-portal` cocok dengan token portal admin; paksa login ulang jika memakai token B2C. |
| `403` | `FORBIDDEN` | `PermissionsGuard` (`ForbiddenAppException`) | `"User tidak terautentikasi"` | Perlakukan setara kehilangan konteks sesi; redirect ke login. |
| `403` | `INSUFFICIENT_PERMISSION` | `PermissionsGuard` (`ForbiddenAppException`) | `"Akses ditolak: izin \"blog:create atau blog:manage\" diperlukan"`, `details: { required: [...] }` | Tampilkan banner akses ditolak (*read-only state*) dan sembunyikan tombol aksi sesuai izin yang dibutuhkan. |
| `404` | `NOT_FOUND` | `BlogService` (`findOnePublic`, `findRelated`, `incrementViews`, `findOneAdmin`, `update`, `delete`), `CategoriesService.findOne()` | `"Artikel tidak ditemukan"` (`details: null`) atau `"Kategori tidak ditemukan"` (`details: { categoryId }`) | Storefront: tampilkan halaman 404 dengan tautan kembali ke daftar blog. CMS: refresh daftar artikel/kategori. |
| `409` | `CONFLICT` | `BlogService` (`create`, `update`), `CategoriesService` (`create`, `update`) | `"Slug artikel sudah digunakan"`, `"Nama atau Slug kategori sudah digunakan"`, `details: { name, slug, categoryId? }` | Sorot input `slug`/`name` dan sarankan suffix unik (mis. `-2026` atau `-2`). |
| `429` | `RATE_LIMIT_EXCEEDED` | `ApiRateLimitGuard` (`TooManyRequestsAppException`) | `"Terlalu banyak permintaan. Silakan coba lagi dalam X detik."`, header `Retry-After`, `details: { retryAfterSeconds, tier }` | Tunda request selama nilai header `Retry-After` (detik) dengan *exponential backoff* + toast peringatan. |
| `500` | `INTERNAL_SERVER_ERROR` | `GlobalExceptionFilter` (unhandled / raw Prisma errors) | `"Internal server error"` (`details: { name }` di prod; `{ name, stack }` di non-prod) | Tampilkan *fallback error state* dengan tombol "Coba Lagi" dan laporkan `meta.requestId` ke observability. |

### Contoh Error Envelope Terstruktur

#### Contoh 403 `INSUFFICIENT_PERMISSION`

```json
{
  "success": false,
  "statusCode": 403,
  "message": "Akses ditolak: izin \"blog:delete atau blog:manage\" diperlukan",
  "data": null,
  "error": {
    "code": "INSUFFICIENT_PERMISSION",
    "details": {
      "required": ["blog:delete", "blog:manage"]
    }
  },
  "meta": {
    "timestamp": "2026-11-24T11:10:00.000Z",
    "path": "/api/v1/admin/blog/articles/art_001",
    "requestId": "req-err-403"
  }
}
```

#### Contoh 429 `RATE_LIMIT_EXCEEDED`

```json
{
  "success": false,
  "statusCode": 429,
  "message": "Terlalu banyak permintaan. Silakan coba lagi dalam 42 detik.",
  "data": null,
  "error": {
    "code": "RATE_LIMIT_EXCEEDED",
    "details": {
      "retryAfterSeconds": 42,
      "tier": "mutation"
    }
  },
  "meta": {
    "timestamp": "2026-11-24T11:11:00.000Z",
    "path": "/api/v1/blog/articles/review-gadgeton-ultraphone-15-pro-content-creator/views",
    "requestId": "req-err-429"
  }
}
```

---

### 2. Exception Bawaan NestJS (Raw `HttpException`)

> [!WARNING] Implementation Note
> Karena `GlobalExceptionFilter.resolveErrorCode()` (`src/core/exceptions/GlobalExceptionFilter.ts` baris 16–25) memprioritaskan `payload.error` sebelum `payload.code`, exception standar NestJS (yang menyertakan `error: "Bad Request"` atau `error: "Internal Server Error"`) **tidak** dipetakan ke enum `ErrorCode` (`VALIDATION_ERROR`/`BAD_REQUEST`/`INTERNAL_SERVER_ERROR`), melainkan tampil apa adanya sebagai *title-case string* pada `error.code`:

| HTTP Status | `error.code` Aktual di JSON | Sumber | Contoh `message` | Aksi Pemulihan UI |
|---|---|---|---|---|
| `400` | `"Bad Request"` | `ValidationPipe` (global di `src/main.ts`) | `"title should not be empty, status must be one of the following values: DRAFT, PUBLISHED, ARCHIVED"` (array digabung koma oleh `normalizeErrorMessage()`) | Pecah pesan per field atau tampilkan ringkasan validasi form. |
| `400` | `"Bad Request"` | `ParseIntPipe` pada query `page`/`limit` | `"Validation failed (numeric string is expected)"` | Reset parameter `page`/`limit` ke default (`1`/`10`). |
| `400` | `"Bad Request"` | `FileUploaderService.uploadImageFromRequest()` | `"Request harus berupa multipart/form-data"`, `"File tidak ditemukan dalam form-data"`, `"Hanya file gambar yang diperbolehkan"` | Pastikan `FormData` valid dan tipe file berupa gambar (`image/jpeg`, `image/png`, `image/webp`). |
| `400` | `"Bad Request"` | `FileGatewayAdapter.uploadFile()` | Pesan `result.message` dari File Gateway atau `"Failed to upload file to File Gateway"` | Tampilkan pesan kesalahan unggah dan izinkan pengguna memilih ulang file. |
| `500` | `"Internal Server Error"` | `FileGatewayAdapter.handleError()` | `"Gagal mengunggah file ke File Gateway"` | Tampilkan notifikasi layanan media sedang sibuk; tawarkan tombol *retry* unggah. |

---

### 3. Kebocoran Error Mentah Prisma (Raw HTTP 500)

`blog-module` tidak memiliki *Prisma error mapper* khusus sehingga exception PrismaClient jatuh langsung ke cabang unhandled HTTP **500 `INTERNAL_SERVER_ERROR`** pada `GlobalExceptionFilter`:

| Kode / Kelas Prisma | Pemicu Aktual di `blog-module` | Dampak & Rekomendasi |
|---|---|---|
| `PrismaClientValidationError` | 1. Mengirim nilai `status` ilegal atau huruf kecil pada `GET /api/v1/admin/blog/articles?status=published`.<br>2. Mengirim `page < 0` atau `limit < 0` pada endpoint daftar/featured/related/tags. | Klien menerima 500 alih-alih 400. Validasi enum (`ParseEnumPipe`) dan angka positif (`≥ 1`) di frontend & backend. |
| `P2002` (Unique Constraint) | 1. Mengirim `tags` dengan dua string yang menghasilkan slug sama setelah `slugify()` (mis. `["Gadget", "gadget"]`) → bentrok `@@id([articleId, tagId])`.<br>2. Mengirim `productEmbeds` duplikat (mis. `["prd_1", "prd_1"]`) → bentrok `@@unique([articleId, productId])`.<br>3. *Race condition* pembuatan `slug` artikel/kategori secara bersamaan (TOCTOU antara `findUnique` dan `create`). | Frontend wajib melakukan deduplikasi array `tags` dan `productEmbeds` sebelum submit. |
| `P2003` (Foreign Key) | Skenario *race condition* sangat jarang jika kategori dihapus di level DB tepat setelah pengecekan `blogCategory.findUnique()`. | Muat ulang kategori dan tampilkan pesan error generik. |

---

## Bagian B: Internal Module Boundaries & Events

`blog-module` beroperasi sebagai **modul mandiri yang terisolasi penuh (*standalone bounded context*)** di dalam Larisin Monolith.

```mermaid
flowchart LR
    subgraph BlogModule["BlogModule (Standalone Bounded Context)"]
        BC["BlogController / CategoriesController / TagsController"]
        BMC["BlogMediaController"]
        BS["BlogService / CategoriesService / TagsService"]
        CONTRACT["contract/ (0 files - Empty)"]
        BC --> BS
    end

    AUTH["AuthModule (JwtAuthGuard)"] -.->|"Guard DI"| BC
    PG[("PostgreSQL: larisin_blogs")]
    FG["External File Gateway (:8001)"]
    EE["EventEmitter2 Bus (Global)"]
    ORPHAN["0 Listeners di Seluruh src/"]

    BS --> PG
    BMC -->|"FileUploaderService (Legacy)"| FG
    BS -->|"5 Events (Sync Emit)"| EE
    EE -.->|"Tidak Ada Consumer"| ORPHAN
```

### 1. Ringkasan Inventaris Integrasi Internal

| Kategori Batas Modul | Jumlah Aktual | Detail Code-Verified |
|---|:---:|---|
| **Exported Contracts** | **0** | Direktori `src/modules/blog/contract/` ada namun **kosong (0 file)**. `BlogModule` tidak memiliki properti `exports: [...]`. |
| **Consumed Contracts** | **0** | `BlogModule` tidak mengonsumsi `USER_CONTRACT`, `PRODUCT_CONTRACT`, maupun kontrak modul lain. `authorId`/`authorName` didenormalisasi dari JWT; `productEmbeds` disimpan sebagai `string[]` logis dan dihidrasi oleh frontend via `product-catalog`. |
| **Emitted `EventEmitter2` Events** | **5** | Seluruhnya dipancarkan dari `BlogService` via `this.eventEmitter.emit(...)`. **Semua 5 event berstatus ORPHAN (0 listener di seluruh `src/`)**. |
| **`@OnEvent` Listeners** | **0** | Tidak ada file listener di `src/modules/blog/`. |
| **`@Cron` Schedulers** | **0** | Tidak ada scheduler terjadwal (belum ada *scheduled publishing*, *view batch flush*, atau pembersihan *orphan media*). |
| **External HTTP Adapter** | **1** | `FileGatewayModule.register('BLOG_FILE_GATEWAY_TOKEN')` menuju `FILE_GATEWAY_BASE_URL` (`:8001`). |

### 2. Spesifikasi 5 Emitted `EventEmitter2` Events (All Orphan)

Seluruh event berikut dipancarkan secara sinkron melalui `EventEmitter2` (`EventEmitterModule.forRoot({ wildcard: true })` di `src/app.module.ts`):

| No | Nama Event | Sumber Method (`blog.service.ts`) | Payload Aktual | Listener Aktif di `src/` |
|---|---|---|---|---|
| 1 | `article.viewed` | `incrementViews()` (baris 56) | `{ articleId: string, slug: string, timestamp: string }` | **0 (Orphan)** |
| 2 | `article.created` | `create()` (baris 106) | `{ articleId: string, title: string, slug: string, status: ArticleStatus, timestamp: string }` | **0 (Orphan)** |
| 3 | `article.published` | `create()` **SAJA** (baris 107, saat `status === 'PUBLISHED'`) | `{ articleId: string, title: string, slug: string, publishedAt: Date \| null, timestamp: string }` | **0 (Orphan)** |
| 4 | `article.updated` | `update()` (baris 120) | `{ articleId: string, title: string, slug: string, status: ArticleStatus, timestamp: string }` | **0 (Orphan)** |
| 5 | `article.deleted` | `delete()` (baris 128) | `{ articleId: string, slug: string, timestamp: string }` | **0 (Orphan)** |

#### Contoh Payload Event

```json
{
  "event": "article.published",
  "payload": {
    "articleId": "cm3art0026",
    "title": "Panduan Memilih Kopi Arabika Gayo 2026",
    "slug": "panduan-memilih-kopi-arabika-gayo-2026",
    "publishedAt": "2026-11-24T10:45:00.000Z",
    "timestamp": "2026-11-24T10:45:00.000Z"
  }
}
```

> [!WARNING] Implementation Note
>
> 1. **Seluruh 5 Event Berstatus Orphan**: Verifikasi lintas seluruh codebase `src/` memastikan tidak ada satu pun dekorator `@OnEvent('article.*')` yang mendengarkan kelima event tersebut (termasuk di `notification-module` maupun `product-catalog-module`). Event saat ini hanya bersifat *extension hook* untuk integrasi masa depan (mis. invalidasi ISR cache, indexing pencarian, atau notifikasi push — lihat peta lengkap orphan events di [Katalog Notifikasi Lintas Modul](../../notification-module/20-business-flows/cross-module-notification-catalog.md)).
> 2. **Ketidakkonsistenan `article.published`**: Event `article.published` **hanya** dipancarkan ketika artikel dibuat langsung berstatus `PUBLISHED` pada `BlogService.create()` (baris 107). Ketika artikel dibuat sebagai `DRAFT` lalu diterbitkan melalui `PUT /api/v1/admin/blog/articles/:id` (`BlogService.update()`), hanya `article.updated` yang dipancarkan — `article.published` **tidak pernah terpanggil**. Jika listener baru ditambahkan di masa depan (mis. untuk revalidasi ISR atau broadcast newsletter), pastikan `BlogService.update()` diperbaiki agar turut memancarkan `article.published` saat transisi `non-PUBLISHED → PUBLISHED`.

---

## Navigasi Terkait

- [Kembali ke Indeks Referensi API](./README.md)
- [API Publik Blog & Taksonomi](./public-blog-and-taxonomy.md)
- [API Admin Artikel & Kategori](./admin-articles-and-categories.md)
- [API Unggah Media Blog](./blog-media-upload.md)
- [Arsitektur Blog Module](../00-overview/architecture.md)
- [Jebakan Umum & Troubleshooting](../50-guides/common-pitfalls.md)
