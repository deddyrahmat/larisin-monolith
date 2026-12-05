---
title: Local Setup & Configuration Guide
module: product-catalog-module
doc_type: how-to
status: stable
owner: "@team-catalog"
last_reviewed: 2026-11-28
source_of_truth:
  - .env.example
  - package.json
  - src/main.ts
  - src/prisma/product-catalog/schema.prisma
  - src/modules/product-catalog/product-catalog.module.ts
  - src/modules/product-catalog/repository/product-prisma.service.ts
  - src/core/infrastructure/file-gateway/file-gateway.module.ts
  - scripts/seed/seed-product.ts
  - scripts/seed/seed-user.ts
---

# Local Setup & Configuration Guide

Panduan langkah demi langkah untuk menjalankan `ProductCatalogModule` di lingkungan lokal Larisin Monolith (Linux/macOS maupun Windows PowerShell), menyinkronkan schema Prisma `larisin_products`, menjalankan seed katalog lengkap, serta melakukan *smoke test* endpoint katalog, kategori, dan banner.

## Prasyarat

Pastikan perangkat lokal Anda telah memasang:

- **Node.js ≥ 22** (atau 24 sesuai `@types/node` di `package.json`) dan **pnpm**.
- **PostgreSQL 16** berjalan di `localhost:5433` (sesuai default `.env.example`) dengan database `larisin_products` (dan `larisin_users` + `larisin_vendors` jika ingin menguji endpoint terautentikasi/create product).
- **Redis** di `localhost:6379` (opsional untuk local dev — `ApiRateLimitGuard` otomatis fallback ke in-memory bounded FIFO bila Redis tidak berjalan).
- **File Gateway** di `http://127.0.0.1:8001/api/v1` (hanya dibutuhkan saat menguji upload gambar/video produk atau media banner).

## Langkah 1: Konfigurasi Variabel Environment (`.env`)

Salin `.env.example` menjadi `.env` pada root `larisin-monolith`, lalu pastikan blok konfigurasi berikut terisi dengan benar:

```bash
# Server & CORS
PORT=8010
NODE_ENV=development
FRONTEND_URL=http://localhost:3000
STOREFRONT_URL=http://localhost:3000
CORS_ORIGINS="http://localhost:3000,http://localhost:3001,http://localhost:4000,http://localhost:4001,http://localhost:4002"

# Database khusus Product Catalog Module
PRODUCT_DATABASE_URL="postgresql://postgres:postgres@localhost:5433/larisin_products?schema=public"

# Connection Pool Tuning (Asymmetric Pool - ProductCatalog terbesar di monolith)
DB_POOL_MAX_DEFAULT=2
DB_POOL_MIN_DEFAULT=1
DB_POOL_MAX_PRODUCT_CATALOG=6
DB_POOL_MIN_PRODUCT_CATALOG=1
DB_POOL_IDLE_TIMEOUT_MS=30000
DB_POOL_CONNECTION_TIMEOUT_MS=5000
DB_SLOW_QUERY_THRESHOLD_MS=150
DEBUG_QUERIES=false

# File Gateway (Upload Produk & Hero Banner)
FILE_GATEWAY_BASE_URL="http://127.0.0.1:8001/api/v1"
PRODUCT_FILE_GATEWAY_TOKEN="replace-with-valid-product-gateway-token"
```

> [!NOTE] Isolasi Token File Gateway (`P1-6`)
> `FileGatewayModule.register('PRODUCT_FILE_GATEWAY_TOKEN')` menerapkan *strict least-privilege token isolation* tanpa fallback lintas-modul dan akan melakukan *fail-fast* saat boot apabila `PRODUCT_FILE_GATEWAY_TOKEN` kosong. Pastikan variabel ini selalu terisi pada `.env` maupun environment staging/produksi.

## Langkah 2: Generate Prisma Client & Sinkronisasi Schema

`ProductCatalogModule` menggunakan **Prisma 7** dengan driver adapter `@prisma/adapter-pg`, output client terpisah di `node_modules/@prisma/client-product-catalog`, dan auto-resolver dinamis di `prisma.config.ts` (`src/core/database/prisma-config.resolver.ts`).

`prisma.config.ts` secara otomatis membaca argumen `--schema=src/prisma/<modul>/schema.prisma` dan mengambil URL database yang sesuai dari `process.env` terlebih dahulu (standar production 12-Factor) lalu fallback ke `.env` lokal — sehingga Anda **tidak perlu lagi menyetel `PRISMA_DB_URL` secara manual** (tetap didukung sebagai override eksplisit bila diperlukan).

### Bash (Linux / macOS / Git Bash)

```bash
# 1. Generate seluruh Prisma Client (termasuk @prisma/client-product-catalog)
pnpm run prisma:generate

# 2. Push schema khusus product-catalog (otomatis membaca PRODUCT_DATABASE_URL)
pnpm exec prisma db push --schema=src/prisma/product-catalog/schema.prisma

# Atau dorong seluruh skema monolith di local dev (auto-discover semua modul di src/prisma/):
node scripts/push-schemas.mjs
# Filter 1 modul via helper:
node scripts/push-schemas.mjs --only=product-catalog
```

### Windows PowerShell

```powershell
# 1. Generate seluruh Prisma Client
pnpm run prisma:generate

# 2. Push schema khusus product-catalog (otomatis membaca PRODUCT_DATABASE_URL)
npx.cmd prisma db push --schema=src/prisma/product-catalog/schema.prisma

# Atau dorong seluruh skema monolith di local dev:
node scripts/push-schemas.mjs
```

## Langkah 3: Menjalankan Seed Katalog (`scripts/seed/seed-product.ts`)

Skrip `scripts/seed/seed-product.ts` bersifat **idempotent** (`upsert`) dan akan mengisi data realistis Indonesia ke `larisin_products`:

- **44 Kategori** (**9 kategori induk** + **35 subkategori**): `cat_electronics`, `cat_fashion_pria`, `cat_fashion_wanita`, `cat_kuliner`, `cat_kecantikan`, `cat_rumah_tangga`, `cat_hobi_olahraga`, `cat_ibu_bayi`, `cat_buku_pet`.
- **5 Active Hero Banners** (`sequence` 1–5):
  - `bnr_mega_gadget_fair` (seq 1)
  - `bnr_festival_kopi_nusantara` (seq 2)
  - `bnr_fashion_streetwear_fest` (seq 3)
  - `bnr_super_skincare_day` (seq 4)
  - `bnr_scandinavian_home_living` (seq 5)
- **~480 Produk** tersebar di **30 vendor** (`shp_vendor_001` s.d. `shp_vendor_030`), lengkap dengan `ProductImage`, `ProductVariant` (dengan `attributes` JSON), `variantTypes`, serta skor Bayesian `ratingScore`.

### Menjalankan Seed Khusus Product Catalog

```bash
# Bash
npx tsx --env-file=.env scripts/seed/seed-product.ts
```

```powershell
# Windows PowerShell
npx.cmd tsx --env-file=.env scripts/seed/seed-product.ts
```

> [!TIP]
> Jika Anda juga ingin menguji endpoint terautentikasi (`POST /api/v1/products`, `POST /api/v1/categories`, `GET /api/v1/admin/banners`), jalankan seed menyeluruh (`pnpm run seed`) agar akun dev seperti `admin@larisin.com` dan `owner.gadgeton@larisin.com` (password standar `Password123!`) beserta 30 toko vendor ikut tersedia.

## Langkah 4: Jalankan Aplikasi & Smoke Tests

Jalankan backend monolith di port `8010`:

```bash
pnpm run start:dev
```

Setelah log `Server is running on http://localhost:8010` muncul, verifikasi endpoint katalog dengan salah satu blok perintah di bawah ini.

### Smoke Tests — Bash (cURL)

```bash
# 1. Daftar produk publik (paginated + MappedProduct)
curl -s "http://localhost:8010/api/v1/products?page=1&limit=5&sort=popular" | jq '{success, total: .meta.total, firstProduct: .data[0] | {id, name, basePrice, finalPrice, shopName}}'

# 2. Pohon kategori 3 level
curl -s "http://localhost:8010/api/v1/categories/tree" | jq '{success, rootCount: (.data | length), firstRoot: .data[0].name}'

# 3. Hero banner aktif (urutan ASC)
curl -s "http://localhost:8010/api/v1/banners" | jq '{success, bannerCount: (.data | length), titles: [.data[].title]}'

# 4. Pencarian cepat (search)
curl -s "http://localhost:8010/api/v1/products/search?q=gadgeton&limit=3" | jq '{success, count: (.data | length)}'

# 5. Verifikasi route proteksi admin tanpa token harus 401 UNAUTHORIZED
curl -i -s "http://localhost:8010/api/v1/admin/banners" | head -n 12
```

### Smoke Tests — Windows PowerShell

```powershell
# 1. Daftar produk publik
$prodRes = Invoke-RestMethod -Uri "http://localhost:8010/api/v1/products?page=1&limit=5&sort=popular" -Method Get
[PSCustomObject]@{
  Success      = $prodRes.success
  Total        = $prodRes.meta.total
  FirstProduct = $prodRes.data[0].name
  FinalPrice   = $prodRes.data[0].finalPrice
}

# 2. Pohon kategori
$catRes = Invoke-RestMethod -Uri "http://localhost:8010/api/v1/categories/tree" -Method Get
"Root categories: $($catRes.data.Count)"

# 3. Hero banner aktif
$bnrRes = Invoke-RestMethod -Uri "http://localhost:8010/api/v1/banners" -Method Get
$bnrRes.data | Select-Object id, sequence, status, title | Format-Table -AutoSize

# 4. Pencarian cepat
$searchRes = Invoke-RestMethod -Uri "http://localhost:8010/api/v1/products/search?q=gadgeton&limit=3" -Method Get
"Search hits: $($searchRes.data.Count)"

# 5. Verifikasi 401 tanpa token pada admin banners
try {
  Invoke-RestMethod -Uri "http://localhost:8010/api/v1/admin/banners" -Method Get
} catch {
  "Expected auth block -> Status: $($_.Exception.Response.StatusCode.value__)"
}
```

## Troubleshooting Umum Local Setup

| Gejala Error | Penyebab | Solusi |
| --- | --- | --- |
| `Cannot find module '@prisma/client-product-catalog'` | Client Prisma belum di-generate | Jalankan `pnpm run prisma:generate` |
| `FILE_GATEWAY_BASE_URL is not defined in environment variables` | `.env` belum disalin atau variabel `FILE_GATEWAY_BASE_URL` kosong | Pastikan `FILE_GATEWAY_BASE_URL` dan `PRODUCT_FILE_GATEWAY_TOKEN` ada di `.env` |
| `P1001: Can't reach database server at localhost:5433` | Container PostgreSQL belum jalan atau port berbeda (5432 vs 5433) | Sesuaikan port di `PRODUCT_DATABASE_URL` atau jalankan service PostgreSQL |
| `400 Shop is not active` saat `POST /api/v1/products` | Data toko belum di-seed di `larisin_vendors` atau status toko bukan `ACTIVE_VERIFIED`/`ACTIVE_BASIC` | Jalankan `pnpm run seed` dan gunakan `shopId: "shp_vendor_001"` |

## Dokumen Terkait

- [Testing Guide & QA Acceptance Matrix](./testing.md)
- [Protecting a Catalog Endpoint](./protecting-a-catalog-endpoint.md)
- [Integrating Product Contract & Events](./integrating-product-contract-and-events.md)
- [Permission Catalog](../40-security/permission-catalog.md)
- [Seeding & Master Data (9-DB Pipeline & Docker AUTO_SEED)](../../platform-core/10-data-model/seeding-and-master-data.md)
- [Database Pooling & Performa 9-DB](../../platform-core/10-data-model/database-pooling-and-performance.md)
- [3-Layer Rate Limiting & Cyber Defense](../../platform-core/40-security/rate-limiting-and-cyber-defense.md)
- [Media Engine & File Gateway](../../platform-core/20-business-flows/media-upload-and-file-gateway-pipeline.md)
- [9 Aturan Media Frontend](../../platform-core/60-frontend-integration/universal-media-and-api-client-standards.md)
