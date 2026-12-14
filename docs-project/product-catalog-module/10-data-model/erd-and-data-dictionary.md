---
title: ERD & Kamus Data Product Catalog Module
module: product-catalog-module
doc_type: reference
status: stable
owner: "@team-catalog"
last_reviewed: 2026-11-24
source_of_truth:
  - src/prisma/product-catalog/schema.prisma
  - src/modules/product-catalog/repository/product-prisma.service.ts
  - scripts/seed/seed-product.ts
  - .env.example
---

# ERD & Kamus Data Product Catalog Module (`larisin_products`)

Dokumen ini merupakan spesifikasi penuh skema PostgreSQL **`larisin_products`** yang dikelola oleh `ProductPrismaService` (Prisma 7 dengan `@prisma/adapter-pg`, output client `@prisma/client-product-catalog`), diverifikasi 100% langsung terhadap `src/prisma/product-catalog/schema.prisma`.

> [!NOTE]
> Direktori `src/prisma/product-catalog/` saat ini **tidak memiliki folder `migrations/`** — sinkronisasi skema dilakukan memakai `prisma db push` (melalui `scripts/push-schemas.mjs`).

---

## 1. Entity Relationship Diagram (ERD)

```mermaid
erDiagram
    Category ||--o{ Category : "Self-hierarchy parentId (3 levels)"
    Category ||--o{ Product : "1:N (FK onDelete: Cascade - DANGER P1)"
    Product ||--o{ ProductImage : "1:N (FK onDelete: Cascade)"
    Product ||--o{ ProductVariant : "1:N (FK onDelete: Cascade)"

    Category {
        String id PK "cuid()"
        String name UK "Unique nama kategori"
        String slug UK "Unique slug URL"
        String description "Nullable deskripsi"
        String parentId FK "Nullable self-FK (NO index)"
        DateTime createdAt "Default: now()"
        DateTime updatedAt "Auto-updated"
    }

    Product {
        String id PK "cuid()"
        String name "Nama produk"
        String slug UK "Unique slug URL"
        String description "Nullable deskripsi"
        Decimal price "Harga dasar IDR"
        Int stock "Default: 0 (Available-to-Sell, CHECK >= 0)"
        Int reservedStock "Default: 0 (Ditahan checkout, CHECK >= 0)"
        Int discountPercent "Default: 0 (0..90)"
        Int totalSold "Default: 0"
        Float rating "Arithmetic Mean UI (Default: 0)"
        Float ratingScore "Bayesian Score Sort (Default: 0)"
        Int reviewCount "Default: 0"
        String categoryId FK "-> categories.id (Cascade)"
        String shopId "Nullable logical ref ke larisin_vendors"
        String shopName "Denormalized (Default: Toko)"
        Int weight "Gram (Default: 300)"
        Int length "Nullable cm"
        Int width "Nullable cm"
        Int height "Nullable cm"
        Boolean isActive "Default: true"
        DateTime deletedAt "Nullable soft-delete timestamp"
        String createdByUserId "Nullable staff attribution"
        String createdByName "Nullable staff attribution"
        String updatedByUserId "Nullable staff attribution"
        String updatedByName "Nullable staff attribution"
        String deletedByUserId "Nullable staff attribution"
        String promoUpdatedByUserId "Nullable promo attribution"
        String promoUpdatedByName "Nullable promo attribution"
        DateTime promoUpdatedAt "Nullable promo timestamp"
        Unsupported searchVector "tsvector placeholder (unused)"
        Json variantTypes "Nullable dynamic variant groups"
        DateTime createdAt "Default: now()"
        DateTime updatedAt "Auto-updated"
    }

    ProductImage {
        String id PK "cuid()"
        String productId FK "-> products.id (Cascade, indexed)"
        String url "Public image URL"
        String publicId "File Gateway ID / URL fallback"
        DateTime createdAt "Default: now()"
        DateTime updatedAt "Auto-updated"
    }

    ProductVariant {
        String id PK "cuid()"
        String productId FK "-> products.id (Cascade, indexed)"
        String name "Nullable label lengkap"
        String color "Nullable backward-compat"
        String size "Nullable backward-compat"
        Json attributes "Nullable dynamic JSON map"
        Decimal priceOffset "Default: 0"
        Int stock "Default: 0 (Available-to-Sell, CHECK >= 0)"
        Int reservedStock "Default: 0 (Ditahan checkout, CHECK >= 0)"
        String sku "Nullable SKU (NO index / NO unique)"
        DateTime createdAt "Default: now()"
        DateTime updatedAt "Auto-updated"
    }

    Banner {
        String id PK "cuid()"
        String title "Alt text & judul banner"
        String imageUrl "Desktop 16:6 URL"
        String mobileImageUrl "Nullable Mobile 2:1 URL"
        String clickUrl "Target URL klik"
        BannerStatus status "Default: ACTIVE"
        DateTime startDate "Nullable jadwal mulai"
        DateTime endDate "Nullable jadwal selesai"
        Int sequence "Default: 0 (ASC)"
        Int clickCount "Default: 0 (CTR)"
        DateTime createdAt "Default: now()"
        DateTime updatedAt "Auto-updated"
    }

    StockReservation {
        String id PK "cuid()"
        String orderId UK "ParentOrder.id / Order.id"
        String orderType "PARENT_ORDER | LEGACY_ORDER"
        String userId "Nullable"
        StockReservationStatus status "ACTIVE | CONFIRMED | RELEASED | EXPIRED"
        DateTime expiresAt "Batas hold reservasi"
    }

    StockReservationItem {
        String id PK "cuid()"
        String reservationId FK "-> stock_reservations.id"
        String subOrderId "Nullable SubOrder.id"
        String productId "Product.id"
        String variantId "Nullable ProductVariant.id"
        Int quantity "Qty ditahan"
        Int releasedQty "Default: 0 (idempotent release)"
    }
```

---

## 2. Kamus Data Per Tabel (5 Model)

### 2.1 `Category` (`@@map("categories")`)

| Kolom | Tipe Prisma | Constraint / Default | Klasifikasi PII (UU PDP) | Deskripsi & Penggunaan Aktual |
|---|---|---|---|---|
| `id` | `String` | `@id @default(cuid())` | Non-PII | Primary key kategori. |
| `name` | `String` | `@unique` | Non-PII | Nama tampil kategori (dicek duplikat oleh `CategoriesService`). |
| `slug` | `String` | `@unique` | Non-PII | Slug URL *(catatan P1: tidak dicek duplikat sebelum insert → `P2002` 500)*. |
| `description` | `String?` | Nullable | Non-PII | Deskripsi singkat kategori. *(Catatan: tidak ada kolom `iconUrl`)*. |
| `parentId` | `String?` | Self-FK (`"CategoryToParent"`) | Non-PII | ID kategori induk untuk pohon hingga 3 tingkat *(belum memiliki `@@index([parentId])`)*. |
| `createdAt` / `updatedAt` | `DateTime` | `@default(now())` / `@updatedAt` | Non-PII | Timestamp pembuatan & pembaruan. |

### 2.2 `Product` (`@@map("products")`)

| Kolom | Tipe Prisma | Constraint / Default | Klasifikasi PII (UU PDP) | Deskripsi & Penggunaan Aktual |
|---|---|---|---|---|
| `id` | `String` | `@id @default(cuid())` | Non-PII | Primary key unik produk. |
| `name` / `slug` / `description` | `String` / `String @unique` / `String?` | `slug` unik | Konten Publik | Identitas & deskripsi produk; pencarian `ILIKE` memindai `name` & `description`. |
| `price` / `discountPercent` | `Decimal` / `Int` | `discountPercent @default(0)` | Non-PII | Harga dasar IDR (`Decimal`) & diskon `0–90%` untuk hitung `finalPrice` di `ProductPresenter`. |
| `stock` / `totalSold` | `Int` / `Int` | `@default(0)` | Non-PII | Stok induk *(tanpa `CHECK (stock >= 0)`)* & akumulasi terjual dari event `suborder.completed`. |
| `rating` / `ratingScore` / `reviewCount` | `Float` / `Float` / `Int` | `@default(0)` | Non-PII | `rating` = Arithmetic Mean (tampilan UI), `ratingScore` = Bayesian Score (sortir katalog), `reviewCount` = total ulasan; diperbarui oleh `review.rating.updated`. |
| `categoryId` | `String` | FK → `categories.id` (**`onDelete: Cascade`**), `@@index` | Non-PII | Relasi wajib kategori. **Peringatan P1**: menghapus kategori ikut menghapus permanen seluruh produk di dalamnya! |
| `shopId` / `shopName` | `String?` / `String?` | `@@index([shopId])`, default `"Toko"` | Non-PII | Referensi logis toko di `larisin_vendors` + snapshot nama toko *(tidak otomatis berubah jika toko ganti nama)*. |
| `weight` / `length` / `width` / `height` | `Int` / `Int?` | `weight @default(300)` | Non-PII | Dimensi pengiriman (gram & cm) untuk kalkulasi ongkir di `OrderModule`. |
| `isActive` / `deletedAt` | `Boolean` / `DateTime?` | `isActive @default(true)` | Non-PII | Kontrol visibilitas & *soft delete*. |
| `createdByUserId`, `createdByName`, `updatedByUserId`, `updatedByName`, `deletedByUserId`, `promoUpdatedByUserId`, `promoUpdatedByName`, `promoUpdatedAt` | `String?` / `DateTime?` | Nullable | **PII Internal Staf** | 8 kolom atribusi staf toko (*Vendor Staff Audit*) untuk melacak siapa membuat, mengubah, menghapus, atau menyetel diskon produk. |
| `searchVector` | `Unsupported("tsvector")?` | `@map("search_vector")` | Non-PII | *Placeholder* Full-Text Search (belum ada DB trigger maupun kueri aktif). |
| `variantTypes` | `Json?` | Nullable | Non-PII | Definisi grup varian dinamis (mis. `[{ name: "Warna", options: ["Hitam", "Putih"] }]`). |
| `createdAt` / `updatedAt` | `DateTime` | `@default(now())` / `@updatedAt` | Non-PII | Jejak waktu produk. |

**13 Indeks Eksplisit `Product`**:
`[categoryId]`, `[shopId]`, `[categoryId, price]`, `[totalSold DESC]`, `[ratingScore DESC]`, `[createdAt DESC]`, `[stock]`, `[isActive]`, `[price]`, `[deletedAt, isActive, createdAt DESC]` *(hot path publik)*, `[shopId, deletedAt, isActive]`, `[shopId, deletedAt, createdAt DESC]`, dan `[shopId, deletedAt, isActive, createdAt DESC]` *(hot path Seller Center)*.

### 2.3 `ProductImage` (`@@map("product_images")`)

| Kolom | Tipe Prisma | Constraint / Default | Deskripsi & Penggunaan Aktual |
|---|---|---|---|
| `id` | `String` | `@id @default(cuid())` | Primary key gambar produk. |
| `productId` | `String` | FK → `products.id` (`onDelete: Cascade`), `@@index` | Relasi ke produk induk. |
| `url` / `publicId` | `String` / `String` | Required | URL publik CDN/File Gateway & identifier file *(saat `update()`, `publicId` saat ini diisi `url` alih-alih `file_id`)*. |

### 2.4 `ProductVariant` (`@@map("product_variants")`)

| Kolom | Tipe Prisma | Constraint / Default | Deskripsi & Penggunaan Aktual |
|---|---|---|---|
| `id` | `String` | `@id @default(cuid())` | Primary key varian *(hancur & berubah ID tiap kali `PATCH /products/:id` mengirim `variants[]` karena memakai `deleteMany` + `create`)*. |
| `productId` | `String` | FK → `products.id` (`onDelete: Cascade`), `@@index` | Relasi ke produk induk. |
| `name` / `color` / `size` | `String?` | Nullable | Label varian & field kompatibilitas mundur pakaian. |
| `attributes` | `Json?` | Nullable | Peta atribut dinamis (mis. `{ "RAM": "16GB", "Storage": "512GB" }`). |
| `priceOffset` | `Decimal` | `@default(0)` | Selisih harga tambahan terhadap `Product.price`. |
| `stock` | `Int` | `@default(0)` | Stok per varian *(P0: belum dikurangi/dikembalikan oleh `ProductEventListener` saat checkout/batal)*. |
| `sku` | `String?` | Nullable *(tanpa indeks & tanpa unique)* | Kode SKU penjual (dicari oleh `GET /admin/products/discounts?search=`). |

### 2.5 `Banner` (`@@map("banners")`) & Enum `BannerStatus`

**Enum `BannerStatus`**: `ACTIVE` | `INACTIVE` | `SCHEDULED`.

| Kolom | Tipe Prisma | Constraint / Default | Deskripsi & Penggunaan Aktual |
|---|---|---|---|
| `id` | `String` | `@id @default(cuid())` | Primary key banner. |
| `title` | `String` | Required | Nama banner & `alt` text SEO. *(Catatan P1: kolom `description` **tidak ada** di skema meski tertera di `CreateBannerDto`)*. |
| `imageUrl` / `mobileImageUrl` | `String` / `String?` | Desktop 16:6 / Mobile 2:1 | URL gambar banner dari File Gateway (`banners/desktop` & `banners/mobile`). |
| `clickUrl` | `String` | Required | URL tujuan klik (internal `/shop?...` atau eksternal `https://...`). |
| `status` | `BannerStatus` | `@default(ACTIVE)`, `@@index` | Status siklus banner. |
| `startDate` / `endDate` | `DateTime?` | Nullable | Rentang waktu tampil untuk status `SCHEDULED` *(belum divalidasi `startDate < endDate` di kode)*. |
| `sequence` | `Int` | `@default(0)` | Urutan tampil menaik (`ASC`). Validasi unik `ACTIVE` baru di level aplikasi (belum ada partial unique index DB). |
| `clickCount` | `Int` | `@default(0)` | Penghitung klik kumulatif (CTR). |

**4 Indeks Eksplisit `Banner`**: `[status]`, `[status, sequence]`, `[status, startDate, endDate]`, `[status, sequence, startDate, endDate]`.

---

## 3. Database Pool, Seeding & Indeks yang Belum Ada

### Konfigurasi Pool (`ProductPrismaService`)

| Parameter | Env Var | Nilai `.env.example` | Fallback Kode (`product-prisma.service.ts`) |
|---|---|---|---|
| **Database URL** | `PRODUCT_DATABASE_URL` | `postgresql://.../larisin_products?schema=public` | — |
| **Max Connections** | `DB_POOL_MAX_PRODUCT_CATALOG` | `6` | `defaultMax: 6` *(bukan `DB_POOL_MAX_PRODUCT`!)* |
| **Min Connections** | `DB_POOL_MIN_PRODUCT_CATALOG` | `1` | `defaultMin: 1` |
| **Idle / Connect Timeout** | `DB_POOL_IDLE_TIMEOUT_MS` / `DB_POOL_CONNECTION_TIMEOUT_MS` | `30000` ms / `5000` ms | `30000` ms / `5000` ms |
| **Slow Query Logger** | `DB_SLOW_QUERY_THRESHOLD_MS` | `150` ms | `200` ms (`prisma-client.factory.ts`) |

### Data Awal (`scripts/seed/seed-product.ts`)

Berjalan sebagai urutan ke-4 di `scripts/seed/run-all.ts` dengan `upsert` idempoten:

- **44 Kategori** (9 kategori induk + 35 sub-kategori, ID deterministik `cat_*` / `cat_sub_*`).
- **5 Hero Banner Aktif** (`bnr_mega_gadget_fair` s/d `bnr_scandinavian_home_living`, urutan `1..5`).
- **~480 Produk** tersebar di 30 toko vendor (`shp_vendor_001`..`shp_vendor_030`, 16 produk/toko) lengkap dengan gambar (`img_*`), varian dinamis (`var_*` + `variantTypes`), dan `ratingScore` Bayesian awal.

> [!WARNING] Implementation Note
> **Indeks & Constraint yang Belum Terpasang**:
> 1. `categories(parentId)`, `product_variants(sku)`, `products(discountPercent)`, `products(shopId, deletedAt, discountPercent)`, GIN index `products(search_vector)`, serta *partial unique index* `banners(sequence) WHERE status = 'ACTIVE'`.
> 2. `CHECK (stock >= 0)` pada `products` dan `product_variants` untuk mencegah stok negatif akibat race condition checkout.
