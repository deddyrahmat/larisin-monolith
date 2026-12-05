---
title: "Integrasi B2B Vendor: Seller Center Katalog, Varian & Promosi Toko"
module: product-catalog-module
doc_type: how-to
status: stable
owner: "@team-catalog"
last_reviewed: 2026-12-05
source_of_truth:
  - src/modules/product-catalog/controller/product-catalog.controller.ts
  - src/modules/product-catalog/controller/product-media.controller.ts
  - src/modules/product-catalog/controller/banner.controller.ts
  - src/modules/product-catalog/service/product-catalog.service.ts
  - src/modules/product-catalog/service/banner.service.ts
  - src/modules/product-catalog/dto/product.dto.ts
  - src/modules/vendor/service/vendor.service.ts
  - scripts/seed/seed-user.ts
---

# Integrasi B2B Vendor: Seller Center Katalog, Varian & Promosi Toko

Panduan ini ditujukan bagi engineer frontend **`remote-vendor`** (`b2b-workspace/apps/remote-vendor`) dalam membangun pengalaman pengelolaan produk, varian dinamis, media terpisah, tabel *Vendor Sovereignty*, halaman Promosi Toko 3-Tab (`/promotions`), serta *RBAC UI Gating* untuk 5 peran preset toko.

---

## 1. Langkah Onboarding `FIRST_PRODUCT` (`≥ 1 Produk`)

Pada alur onboarding Seller Center, langkah **`FIRST_PRODUCT`** menandai apakah toko sudah menerbitkan minimal satu produk (`≥ 1 produk`) dan mengarahkan vendor ke rute `/products/new`.

- **Prasyarat Status Toko di Backend**: `ProductCatalogService.create()` memvalidasi status toko lewat `VENDOR_CONTRACT.getShopById(vendorId)` dan **mengizinkan** toko berstatus **`ACTIVE_VERIFIED`** maupun **`ACTIVE_BASIC`** (menolak status lain seperti `PENDING` atau `SUSPENDED` dengan `400 BAD_REQUEST`).
- **Tampilan Checklist UI**: Jika toko belum diizinkan membuat produk (misalnya status belum aktif), kunci tombol langkah `FIRST_PRODUCT` dengan tooltip alasan yang ramah.

> [!WARNING] Implementation Note
> Pada `VendorService.getMyOnboarding()` (`src/modules/vendor/service/vendor.service.ts` baris 227), field `checklist` saat ini masih mengembalikan array kosong (`checklist: [] // Mock checklist`), sedangkan `ProductContractImpl.countProductsByVendor(vendorId)` belum memfilter `deletedAt: null`. Frontend `remote-vendor` disarankan memverifikasi jumlah produk aktif toko melalui `meta.statusCounts.active` dari `GET /api/v1/products?shopId=:shopId&limit=1` hingga checklist backend selesai dihidrasi penuh.

---

## 2. Editor Produk Pure JSON, Varian Dinamis & Upload Media Terpisah

Backend `product-catalog-module` menggunakan **Pure JSON** pada `POST /api/v1/products` dan `PATCH /api/v1/products/:id` (tanpa `multipart/form-data`). Unggah biner gambar dan video dipisahkan ke `ProductMediaController`:

```mermaid
sequenceDiagram
    autonumber
    actor Seller as "Vendor / Admin Toko (remote-vendor)"
    participant MediaAPI as "ProductMediaController (/products/:id/media/*)"
    participant ProdAPI as "ProductCatalogController (/products)"

    Seller->>MediaAPI: "1. POST /api/v1/products/:draftOrProductId/media/image (multipart)"
    MediaAPI-->>Seller: "201 Created { data: { public_url, file_id, ... } }"
    Note over Seller: "Kumpulkan seluruh URL publik ke array images[]"
    Seller->>ProdAPI: "2. POST /api/v1/products (application/json + X-Shop-Id)"
    Note right of Seller: "{ name, slug, price, stock, categoryId, shopId, images[], variantTypes[], variants[] }"
    ProdAPI-->>Seller: "201 Created { success: true, data: MappedProduct }"
```

### 2.1 Aturan Form Produk & Varian Dinamis (`CreateProductDto` / `UpdateProductDto`)

- **Validasi Dasar**: `price` antara `1000..MAX_CATALOG_PRICE` (default Rp 1.000.000.000, dapat dikonfigurasi dinamis via env `MAX_CATALOG_PRICE`), `priceOffset` varian dibatasi `±MAX_CATALOG_PRICE` hingga 2 angka desimal, `stock ≥ 0`, `discountPercent` antara `0..100` (mutasi diskon dilindungi izin `promotion:manage` di UI `ProductFormPage.tsx` maupun backend), `slug` wajib sesuai regex `^[a-z0-9]+(?:-[a-z0-9]+)*$`, dan `description` disanitasi dengan tokenizer allowlist *zero-dependency* di backend (`sanitizeProductDescriptionHtml`) serta shared frontend utility `@larisin-b2b/shared-utils` (`sanitizeRichTextHtml`), tanpa perbedaan DOMParser antara SSR dan browser.
- **Varian Dinamis (`variantTypes` & `variants`)**:
  - Mendukung struktur fleksibel, misalnya `variantTypes: [{ name: "RAM", options: ["8GB", "16GB"] }, { name: "Warna", options: ["Hitam", "Silver"] }]`.
  - Setiap entri pada `variants[]` menyimpan `{ name, attributes, priceOffset, stock, sku }`.
  - Jika `variants` dikirim tanpa `stock` produk induk, backend otomatis menghitung `stock = SUM(variant.stock)`. Jika `price` induk kosong/0, backend menggunakan `min(priceOffset)` atau fallback `1000`.
- **Update Gambar & Varian**: `PATCH /api/v1/products/:id` mengganti seluruh daftar `images` dan `variants` secara *replace-all* (`deleteMany: {}` + `create`) apabila properti tersebut dikirim dalam payload JSON. **Jangan kirim properti `images` atau `variants` jika hanya memperbarui harga, diskon, atau status aktif.**
- **Toggle Status Cepat**: Gunakan `PATCH /api/v1/products/:id/status` dengan body `{ "isActive": true | false, "status": "ACTIVE" | "INACTIVE", "shopId": "<shopId>" }` dan header `X-Shop-Id` (tanpa header legacy `X-Tenant-Id` maupun query `shopId`).

> [!WARNING] Implementation Note
> **[P0 Security Gap — Backend Fix Wajib Sebelum Produksi]**: Seluruh 3 endpoint di `ProductMediaController` (`POST /products/:productId/media/image`, `video/initiate`, `video/complete`) saat ini **belum memasang `@UseGuards(JwtAuthGuard, PermissionsGuard)`** di backend (`src/modules/product-catalog/controller/product-media.controller.ts`). Tetap kirim header `Authorization: Bearer <accessToken>` dan `X-Shop-Id` dari `remote-vendor` agar frontend **siap tanpa perubahan** begitu patch P0 guard backend diterapkan (lihat [protecting-a-catalog-endpoint.md](../50-guides/protecting-a-catalog-endpoint.md)).

---

## 3. Tabel Manajemen Produk & Vendor Sovereignty (`statusCounts`)

Untuk halaman daftar produk Seller Center, selalu kirim header **`X-Shop-Id: <shopId>`** dan parameter **`shopId=<shopId>`** saat memanggil `GET /api/v1/products`:

```text
GET /api/v1/products?shopId=shop_001&status=ALL&page=1&limit=20&sort=latest
```

Backend mendeteksi konteks pemilik toko (*Vendor Sovereignty*) sehingga:

1. Vendor dapat melihat seluruh produk tokonya (`ACTIVE` maupun `INACTIVE`/draft/arsip) tanpa bocor ke katalog publik maupun admin.
2. Respons `meta` otomatis menyertakan **`statusCounts`** dari query `groupBy` tunggal:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": [],
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T10:00:00.000Z",
    "path": "/api/v1/products",
    "requestId": "req-abc123",
    "durationMs": 18,
    "total": 42,
    "page": 1,
    "limit": 20,
    "totalPages": 3,
    "statusCounts": {
      "all": 42,
      "active": 35,
      "inactive": 7,
      "promo": 12
    }
  }
}
```

Gunakan `meta.statusCounts` untuk merender badge angka pada tab **Semua (`all`)**, **Aktif (`active`)**, **Nonaktif (`inactive`)**, dan **Sedang Promo (`promo`)** secara real-time.

---

## 4. Halaman Promosi Toko 3-Tab (`/promotions`)

Halaman `/promotions` (`VendorPromotionsPage.tsx`) terdiri atas 3 tab dengan perilaku query independen:

| Tab | Sumber Endpoint | Fitur Filter, Search & Sort |
| --- | --- | --- |
| **Tab 1: Diskon Produk Toko** | `GET /api/v1/products?shopId=:shopId&hasDiscount=true` (atau `false` untuk harga normal) | Filter status promo (`hasDiscount`), pencarian nama, sort harga (`price_asc`/`price_desc`), stok (`stock_asc`/`stock_desc`), nama (`name_asc`/`name_desc`), dan diskon (`discount_desc`) |
| **Tab 2: Voucher Subsidi Platform** | `GET /api/v1/vouchers?page=1&limit=10&search=&type=&sortBy=&sortOrder=` | Paginasi server, debounce 300ms cari kode voucher, filter tipe (`ALL`, `PERCENTAGE`, `FIXED_AMOUNT`), sort potongan/min. belanja/kuota/masa berlaku |
| **Tab 3: Banner & Kampanye Marketplace** | `GET /api/v1/banners?page=1&limit=10&search=&status=&sortBy=&sortOrder=` | DataTable interaktif (bukan teks statis): preview thumbnail desktop/mobile, judul kampanye, target tautan, urutan tampilan (`sequence`), periode tayang, status (`ACTIVE`/`SCHEDULED`), search judul, & sort server |

> [!NOTE] Status Pembaruan (2026-12-05 — `SYNC-04`)
> Enum `SortOption` di backend kini mendukung **`discount_desc`** maupun **`discount_asc`** (serta `sortBy=discount|discountPercent`), sehingga seluruh opsi urutan di `VendorPromotionsPage.tsx` dan `ProductsPage.tsx` berjalan tanpa error validasi. Tombol mutasi diskon di Tab 1 juga telah dilindungi RBAC `promotion:manage`.

> [!NOTE]
> Sesuai prinsip *Separation of Concerns*, vendor cukup mengatur `discountPercent` pada produknya (Tab 1) tanpa perlu meminta tautan manual ke Admin. Produk berdiskon (`discountPercent > 0`) otomatis memenuhi syarat halaman `/promo` Web dan kurasi Flash Sale Mobile.

---

## 5. RBAC UI Gating untuk 5 Peran Preset Toko

Gunakan hook permission tenant (`useTenantPermission`) di `remote-vendor` untuk menyembunyikan atau menonaktifkan tombol mutasi secara sopan sesuai 5 peran preset resmi yang diverifikasi pada `scripts/seed/seed-user.ts`:

| Peran Preset Toko | Permission Katalog & Promo | Akses UI Seller Center |
| --- | --- | --- |
| **Vendor Owner** | `product:read`, `product:create`, `product:update`, `product:delete`, `promotion:manage` (+ seluruh izin toko) | Akses penuh katalog, hapus produk, atur diskon & promosi |
| **Admin Toko** | `product:read`, `product:create`, `product:update`, `product:delete`, `promotion:manage` | Akses penuh katalog produk & tab promosi toko (tanpa pengelolaan staf/wallet) |
| **Operasional Gudang** | `product:read`, `product:update` | Dapat melihat daftar produk dan memperbarui stok/data produk; tombol **Tambah Produk** (`product:create`), **Hapus** (`product:delete`), dan mutasi diskon di `/promotions` dinonaktifkan |
| **Layanan Pelanggan (CS)** | `product:read` | Mode **Read-Only** pada katalog (untuk menjawab pertanyaan pembeli); seluruh tombol buat, edit, toggle status, dan hapus disembunyikan/dinonaktifkan |
| **Keuangan Toko** | *(tidak memiliki izin `product:*` maupun `promotion:manage`)* | Menu Katalog Produk & Promosi disembunyikan dari sidebar navigasi |

---

## Tautan Terkait

- Alur Siklus Hidup Produk & Audit Staf: [product-lifecycle-and-audit.md](../20-business-flows/product-lifecycle-and-audit.md)
- Alur Discovery & Vendor Sovereignty: [catalog-discovery-search-and-sovereignty.md](../20-business-flows/catalog-discovery-search-and-sovereignty.md)
- Referensi API Produk: [products-and-search.md](../30-api-reference/products-and-search.md)
- Referensi API Media Upload: [media-uploads.md](../30-api-reference/media-uploads.md)
- Katalog Permission & Audit RBAC: [permission-catalog.md](../40-security/permission-catalog.md)
- Sejarah Perbaikan Paginasi Banner Promosi Vendor: [2026-catalog-performance-benchmark-and-banner-pagination.md](../99-history/2026-catalog-performance-benchmark-and-banner-pagination.md)
