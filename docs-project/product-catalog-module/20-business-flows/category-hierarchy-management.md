---
title: Manajemen Hierarki Kategori 3 Tingkat
module: product-catalog-module
doc_type: explanation
status: stable
owner: "@team-catalog"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/product-catalog/controller/category.controller.ts
  - src/modules/product-catalog/service/category.service.ts
  - src/modules/product-catalog/dto/category.dto.ts
  - src/modules/product-catalog/service/product-catalog.service.ts
  - src/prisma/product-catalog/schema.prisma
  - scripts/seed/seed-product.ts
---

# Manajemen Hierarki Kategori 3 Tingkat

## 1. Ringkasan, Aktor & Prasyarat

Alur ini menjelaskan struktur, pembacaan, dan operasi CRUD hierarki kategori produk pada `product-catalog-module`. Model `Category` menggunakan relasi *self-referencing* (`parentId → categories.id`) untuk mendukung pohon kategori hingga 3 tingkat (*Root Level 1 → Sub-Category Level 2 → Leaf Level 3*) yang digunakan oleh mega-menu Storefront B2C, filter katalog, formulir pembuatan produk Vendor, dan manajemen taksonomi Platform Admin.

- **Tujuan Bisnis**: Menyediakan taksonomi katalog yang terstruktur, konsisten, dan mudah dinavigasi (seeding awal memuat 44 kategori lintas level) sehingga pembeli dapat menyaring produk berdasarkan kategori induk maupun sub-kategori, serta Platform Admin dapat mengelola struktur kategori secara terpusat.
- **Aktor Terlibat**:
  - **Guest / Customer / Vendor (Publik)**: Mengakses daftar kategori datar (`GET /api/v1/categories`), pohon kategori 3 tingkat (`GET /api/v1/categories/tree` atau `GET /api/v1/categories?tree=true|1`), dan detail kategori (`GET /api/v1/categories/:id`).
  - **Platform Admin (`category:manage`)**: Membuat (`POST`), memperbarui (`PATCH`), dan menghapus (`DELETE`) kategori melalui Panel Admin.
- **Prasyarat**:
  - Endpoint baca bersifat publik (dilindungi global `ApiRateLimitGuard` tier `public_read`: `240 req/60s`).
  - Endpoint tulis (`POST`, `PATCH`, `DELETE`) mewajibkan JWT valid (`JwtAuthGuard`) dan izin `category:manage` (`PermissionsGuard`, tier `mutation`: `90 req/60s`).

---

## 2. Diagram Alur (Sequence Diagram)

Diagram berikut menggambarkan alur pembacaan pohon kategori 3 tingkat dan alur mutasi CRUD kategori oleh Platform Admin.

```mermaid
sequenceDiagram
    autonumber
    actor Public as "Storefront / Seller Center"
    actor Admin as "Platform Admin"
    participant Ctrl as "CategoriesController & Guards"
    participant Svc as "CategoriesService"
    participant DB as "PostgreSQL (larisin_products)"
    participant EE as "EventEmitter2"

    rect rgb(235, 245, 255)
        note over Public,DB: "Alur 1: Pembacaan Pohon 3 Tingkat & Daftar Datar"
        Public->>Ctrl: "GET /api/v1/categories/tree (atau /categories?tree=true|1)"
        Ctrl->>Svc: "getTree()"
        Svc->>DB: "category.findMany(where: { parentId: null }, include L2 -> L3, orderBy name ASC)"
        DB-->>Svc: "CategoryTree[] (maks 3 tingkat)"
        Svc-->>Public: "200 OK (ResponseInterceptor Envelope)"

        Public->>Ctrl: "GET /api/v1/categories (flat) atau GET /api/v1/categories/:id"
        Ctrl->>Svc: "findAll(false) / findOne(id)"
        Svc->>DB: "category.findMany / findUnique (+ 1-level children)"
        DB-->>Svc: "Category / Category[]"
        Svc-->>Public: "200 OK (atau 404 CATEGORY_NOT_FOUND)"
    end

    rect rgb(245, 250, 235)
        note over Admin,EE: "Alur 2: Admin CRUD Kategori (category:manage)"
        Admin->>Ctrl: "POST /api/v1/categories { name, slug, description?, parentId? }"
        Ctrl->>Ctrl: "JwtAuthGuard -> PermissionsGuard (category:manage)"
        Ctrl->>Svc: "create(createCategoryDto)"
        Svc->>DB: "category.findUnique({ where: { name } })"
        alt "Nama kategori sudah dipakai"
            Svc-->>Admin: "400 BAD_REQUEST"
        else "Nama unik"
            Svc->>DB: "category.create({ data: createCategoryDto })"
            DB-->>Svc: "Created Category"
            Svc->>EE: "emit('category.created', { categoryId, name, slug, parentId }) [Orphan — Belum Ada Listener]"
            Svc-->>Admin: "201 Created"
        end

        Admin->>Ctrl: "PATCH /api/v1/categories/:id"
        Ctrl->>Svc: "update(id, updateCategoryDto)"
        Svc->>DB: "Cek eksistensi (404) + cek duplikasi name (400) + category.update()"
        Svc->>EE: "emit('category.updated', ...) [Orphan — Belum Ada Listener]"
        Svc-->>Admin: "200 OK"

        Admin->>Ctrl: "DELETE /api/v1/categories/:id"
        Ctrl->>Svc: "remove(id)"
        Svc->>DB: "Cek eksistensi (404) + category.delete() [CASCADE ke products!]"
        Svc->>EE: "emit('category.deleted', { categoryId }) [Orphan — Belum Ada Listener]"
        Svc-->>Admin: "200 OK { message }"
    end
```

---

## 3. Langkah-Langkah Detail & Alur Eksekusi

### 3.1 Pembacaan Hierarki & Detail Kategori (Publik)

1. **Pohon Kategori 3 Tingkat (`GET /api/v1/categories/tree` dan `GET /api/v1/categories?tree=true` atau `?tree=1`)**:
   - `CategoriesController.findAll()` mengonversi `tree === 'true' || tree === '1'` dan mendelegasikan ke `CategoriesService.getTree()`.
   - `getTree()` mengeksekusi `prisma.category.findMany({ where: { parentId: null }, orderBy: { name: 'asc' }, include: { children: { orderBy: { name: 'asc' }, include: { children: { orderBy: { name: 'asc' } } } } } })`.
   - Menghasilkan struktur bersarang hingga kedalaman 3 tingkat (Level 1 → Level 2 → Level 3) terurut alfabetis berdasarkan `name`.
2. **Daftar Kategori Datar (`GET /api/v1/categories`)**:
   - Mengembalikan seluruh baris tabel `categories` diurutkan `name: 'asc'`, masing-masing menyertakan `children` langsung (kedalaman 1 tingkat).
3. **Detail Kategori (`GET /api/v1/categories/:id`)**:
   - Mengambil satu baris berdasarkan `id` beserta `children` langsung; jika tidak ditemukan, melempar `NotFoundAppException` (`404 CATEGORY_NOT_FOUND`).

### 3.2 Pembuatan Kategori (`POST /api/v1/categories`)

1. `JwtAuthGuard` dan `PermissionsGuard` memverifikasi izin `category:manage`.
2. `ValidationPipe` memvalidasi `CreateCategoryDto` (`name` wajib string, `slug` wajib string, `description` dan `parentId` opsional string).
3. `CategoriesService.create()` memeriksa keunikan `name` lewat `prisma.category.findUnique({ where: { name } })`. Jika sudah ada → `400 BAD_REQUEST` (`'Kategori dengan nama ini sudah ada'`).
4. Menyimpan baris baru via `prisma.category.create({ data: createCategoryDto })`.
5. Memancarkan event `category.created` `[Orphan — Belum Ada Listener]` via `EventEmitter2` dan mengembalikan objek `Category`.

### 3.3 Pembaruan Kategori (`PATCH /api/v1/categories/:id`)

1. Memverifikasi eksistensi kategori target; jika tidak ada → `404 CATEGORY_NOT_FOUND`.
2. Bila `updateCategoryDto.name` dikirim dan berbeda dari `category.name`, memeriksa apakah nama baru sudah dipakai kategori lain (`400 BAD_REQUEST`).
3. Menjalankan `prisma.category.update({ where: { id }, data: updateCategoryDto })`.
4. Memancarkan event `category.updated` `[Orphan — Belum Ada Listener]` via `EventEmitter2`.

### 3.4 Penghapusan Kategori (`DELETE /api/v1/categories/:id`)

1. Memverifikasi eksistensi kategori target; jika tidak ada → `404 CATEGORY_NOT_FOUND`.
2. Menjalankan **hard delete** lewat `prisma.category.delete({ where: { id } })`.
3. Memancarkan event `category.deleted` `[Orphan — Belum Ada Listener]` dan mengembalikan `{ message: 'Kategori ${id} berhasil dihapus' }`.

---

## 4. Aturan Bisnis & Validasi

### 4.1 Skema Data & Aturan Validasi DTO (`CreateCategoryDto` & `UpdateCategoryDto`)

| Field | Tipe Prisma (`categories`) | Validasi DTO | Keterangan |
|---|---|---|---|
| `id` | `String @id @default(cuid())` | *(dibuat otomatis)* | Primary key CUID |
| `name` | `String @unique` | `@IsString()` (wajib pada Create) | Unik secara global; dicek eksplisit di service |
| `slug` | `String @unique` | `@IsString()` (wajib pada Create) | Unik secara global di DB; dipakai oleh filter `?categorySlug=` |
| `description` | `String?` | `@IsOptional() @IsString()` | Deskripsi kategori untuk SEO / katalog |
| `parentId` | `String?` (FK → `categories.id`) | `@IsOptional() @IsString()` | `null` menandakan kategori akar (Level 1) |

### 4.2 Interaksi dengan Filter Katalog

- Ketika B2C Storefront memfilter `GET /api/v1/products?category=<slug-atau-id>`, `ProductCatalogService.resolveCategoryIds()` mencari kategori berdasarkan `id` atau `slug`, lalu mengumpulkan `[cat.id, ...cat.children.map(c => c.id)]`.
- Ketika Vendor Dashboard memanggil `PRODUCT_CONTRACT.getVendorCategories(shopId)`, kontrak membaca kategori aktual dari produk aktif/non-deleted toko lalu mengurutkannya berdasarkan jumlah produk terbanyak.

---

## 5. Edge Cases & Error Handling

### 5.1 Matriks Penanganan Error

| Skenario / Edge Case | Perilaku Sistem | HTTP Status & `error.code` | Dampak / Rollback |
|---|---|---|---|
| `name` sudah digunakan kategori lain (saat Create/Update) | Service melempar `BadRequestAppException` | `400 BAD_REQUEST` | Tidak ada mutasi DB |
| `id` tidak ditemukan (saat `findOne`, `update`, `remove`) | Service melempar `NotFoundAppException` | `404 CATEGORY_NOT_FOUND` | Tidak ada mutasi DB |
| Aktor tanpa `category:manage` memanggil `POST`/`PATCH`/`DELETE` | Ditolak `PermissionsGuard` | `403 INSUFFICIENT_PERMISSION` | Tidak ada mutasi DB |
| `slug` duplikat saat Create/Update | Menabrak constraint `@unique` Prisma (`P2002`) | `500 INTERNAL_SERVER_ERROR` | Insert/Update gagal di DB |
| `parentId` tidak ditemukan di tabel `categories` | Menabrak FK constraint Prisma (`P2003`) | `500 INTERNAL_SERVER_ERROR` | Insert/Update gagal di DB |
| Menghapus kategori induk yang masih memiliki sub-kategori (`children`) | Menabrak FK self-relation (`P2003`) karena tidak ada cascade antar-kategori | `500 INTERNAL_SERVER_ERROR` | Delete dibatalkan DB |
| Menghapus kategori yang masih memiliki produk (`Product`) | PostgreSQL menjalankan **`ON DELETE CASCADE`**! | `200 OK` | **Semua produk di kategori tersebut terhapus permanen!** |

### 5.2 Concurrency & Race Conditions

- **Create Paralel dengan `name` Sama**: Pengecekan *check-then-act* `findUnique({ where: { name } })` diikuti `create()` rentan *race condition*; request kedua yang lolos pengecekan awal akan menabrak `@unique` PostgreSQL dan gagal dengan HTTP `500` (`P2002`).
- **Delete Kategori Saat Vendor Membuat Produk**: Jika admin menghapus kategori tepat setelah `ProductCatalogService.create()` memvalidasi kategori dan sebelum `prisma.product.create()`, pembuatan produk gagal dengan FK violation (`P2003` → `500`), atau produk yang baru masuk langsung terhapus oleh cascade.

---

## 6. Catatan Implementasi Aktual (Implementation Notes)

> [!WARNING] Implementation Note — Risiko P1 Destruktif & Celah Validasi Kategori
> Audit langsung pada `src/prisma/product-catalog/schema.prisma` dan `src/modules/product-catalog/service/category.service.ts` menemukan 7 masalah kritis:
>
> 1. **[P1 Destructive Data Loss] `onDelete: Cascade` pada Relasi `Category → Product`**: Pada `schema.prisma` baris 68, relasi produk didefinisikan sebagai `category Category @relation(fields: [categoryId], references: [id], onDelete: Cascade)`. Akibatnya, memanggil `DELETE /api/v1/categories/:id` akan **menghapus permanen (hard delete) seluruh baris `Product`, `ProductImage`, dan `ProductVariant`** yang terhubung ke kategori tersebut — melewati mekanisme *soft delete* serta merusak referensi `productId` pada riwayat pesanan dan wishlist! Seharusnya diubah ke `onDelete: Restrict` disertai validasi `productCount === 0` sebelum hapus.
> 2. **Tidak Ada Pengecekan Duplikasi `slug` (Bocor Prisma `P2002` → HTTP 500)**: `CategoriesService.create()` dan `update()` hanya mengecek keunikan `name`, tidak mengecek `slug`. Mengirim `slug` yang sudah ada langsung memicu error Prisma `P2002` yang keluar sebagai `500 INTERNAL_SERVER_ERROR` alih-alih `409 CONFLICT`. Selain itu, DTO tidak memiliki validasi regex format `slug` (`^[a-z0-9]+(?:-[a-z0-9]+)*$`).
> 3. **Tidak Ada Validasi Eksistensi `parentId` (Bocor Prisma `P2003` → HTTP 500)**: Baik `create()` maupun `update()` tidak memverifikasi apakah `parentId` benar-benar ada di tabel `categories`, sehingga ID induk fiktif langsung melempar `500 INTERNAL_SERVER_ERROR`.
> 4. **Rentan Siklus Hierarki (`parentId === id`) & Tanpa Batas Kedalaman**: `update()` tidak mencegah kategori menunjuk dirinya sendiri (`parentId === id`) maupun membentuk siklus (`A → B → A`). Selain itu, tidak ada batas kedalaman 3 tingkat saat tulis; kategori Level 4+ bisa tersimpan di DB tetapi tidak akan pernah muncul pada `GET /api/v1/categories/tree`.
> 5. **Tidak Ada Invalidasi `catalogCache`**: `CategoriesService` tidak menginjeksi `ProductCatalogService` dan tidak memanggil `invalidateCatalogCache()` saat kategori diubah atau dihapus, sehingga cache listing produk dapat menampilkan nama/slug kategori lama selama hingga 30 detik.
> 6. **Tidak Ada Kolom `iconUrl`**: Model `Category` di `schema.prisma` hanya memiliki kolom `id`, `name`, `slug`, `description`, `parentId`, `createdAt`, `updatedAt`. Tidak ada kolom `iconUrl` atau gambar kategori (ikon kategori di storefront dirender dari pemetaan sisi frontend).
> 7. **Ketidakcocokan dengan `resolveCategoryIds` 1 Tingkat**: Seperti dicatat di [catalog-discovery-search-and-sovereignty.md](./catalog-discovery-search-and-sovereignty.md), filter produk hanya mengambil 1 level `children`, sedangkan pohon kategori mendukung 3 level.

---

## 7. Observability, Domain Events & Referensi Silang

### 7.1 Domain Events & Observability

- **Orphan Domain Events (`EventEmitter2`)**:
  - `category.created` `[Orphan — Belum Ada Listener]` → `{ categoryId, name, slug, description, parentId, timestamp }`
  - `category.updated` `[Orphan — Belum Ada Listener]` → `{ categoryId, name, slug, description, parentId, timestamp }`
  - `category.deleted` `[Orphan — Belum Ada Listener]` → `{ categoryId, timestamp }`
  - *(Catatan: Per audit kode 2026-11-24, belum ada listener internal yang berlangganan ketiga event kategori ini, dan operasi CRUD kategori tidak menulis ke audit log terpisah.)*
- **Sinyal Monitoring yang Disarankan**:
  - Peringatan ketat (*alert*) pada setiap panggilan `DELETE /api/v1/categories/:id` di produksi selama relasi `onDelete: Cascade` belum dimigrasikan ke `Restrict`.
  - Rasio error HTTP `500` pada `POST`/`PATCH`/`DELETE /api/v1/categories` (indikasi `P2002` slug atau `P2003` `parentId`/child FK).

### 7.2 Referensi Silang

- Kontrak API Kategori: [categories.md](../30-api-reference/categories.md)
- Skema Tabel `categories` & Relasi Cascade: [erd-and-data-dictionary.md](../10-data-model/erd-and-data-dictionary.md)
- Alur Filter Kategori pada Listing Produk: [catalog-discovery-search-and-sovereignty.md](./catalog-discovery-search-and-sovereignty.md)
- Integrasi UI Admin Kategori & Banner: [b2b-admin-banner-and-category-ui.md](../60-frontend-integration/b2b-admin-banner-and-category-ui.md)
- Katalog Izin RBAC (`category:manage`): [permission-catalog.md](../40-security/permission-catalog.md)
