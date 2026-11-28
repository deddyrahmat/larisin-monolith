---
title: "2026: Status RFC Promo Banner Ordering & Baseline Audit Keamanan P0-P3"
module: product-catalog-module
doc_type: history
status: open
owner: "@team-catalog"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/product-catalog/controller/product-media.controller.ts
  - src/modules/product-catalog/controller/banner.controller.ts
  - src/modules/product-catalog/controller/product-catalog.controller.ts
  - src/modules/product-catalog/service/banner.service.ts
  - src/modules/product-catalog/service/product-catalog.service.ts
  - src/modules/product-catalog/service/product-event.listener.ts
  - src/modules/product-catalog/contract/product-contract.impl.ts
  - src/core/guards/permissions.guard.ts
  - src/prisma/product-catalog/schema.prisma
---

# 2026: Status RFC Promo Banner Ordering & Baseline Audit Keamanan P0–P3

Catatan historis berstatus **`open`** ini mendokumentasikan dua baseline strategis per **2026-11-24**: (1) status paket perencanaan RFC **`promo-banner-ordering-2026` v1.0** yang siap dieksekusi, dan (2) baseline audit forensik keamanan, integritas stok, dan konsistensi data (**P0–P3**) pada `src/modules/product-catalog/`.

---

## 1. Status RFC `promo-banner-ordering-2026` (Planned / RFC v1.0)

Paket spesifikasi 14 dokumen di arsip legacy `docs/promo-banner-ordering-2026/` telah dikonsolidasikan secara *promotion-ready* ke living documentation (`banner-management-and-ordering.md`, `banners-and-promos.md`, `error-codes.md`, `b2b-admin-banner-and-category-ui.md`, dan `ADR-0007`).

### 1.1 Ringkasan Kontrak & Target Implementasi (3 Hari Sprint Brief #1)

| Komponen Target | Status Per 2026-11-24 | Spesifikasi Kunci yang Dibekukan |
| --- | :---: | --- |
| **Backend `PATCH /api/v1/admin/banners/:id/sequence`** | Belum diimplementasikan | `ReorderBannerSequenceDto` (`UP` \| `DOWN`), pure policy `domain/banner-sequence.policy.ts`, `SELECT pg_advisory_xact_lock(735202601)`, `orderBy: [sequence ASC, createdAt ASC, id ASC]`, auto-healing `1..N` saat swap & delete |
| **ErrorCode Baru (`error-codes.ts`)** | Belum diimplementasikan | `BANNER_NOT_FOUND` (404), `BANNER_SEQUENCE_OUT_OF_BOUNDS` (400), `BANNER_SEQUENCE_CONFLICT` (400/409) |
| **Frontend `remote-admin`** | Belum diimplementasikan | `<BannerSequenceCell />` (`width: 124`, tombol `▲/▼` `26×26`, WCAG `aria-label`, disabled Tooltip `<span>`), `useReorderBannerSequence` (same-page optimistic vs cross-page defer + rollback), fix sort `HeroSliderPreview.tsx`, kamus 12 string Bahasa Indonesia |
| **Database Target** | Terkoreksi di Living Docs | Nama database terkoreksi dari arsip lama menjadi **`larisin_products`** (`PRODUCT_DATABASE_URL`) |

### 1.2 Kriteria Promosi Dokumentasi Saat Fitur Selesai

Ketika PR implementasi `promo-banner-ordering-2026` telah digabungkan dan lulus seluruh 9 skenario simulasi swap/auto-healing + pengujian konkurensi:

1. Hapus callout `> [!NOTE] Status: Planned / RFC v1.0` pada `20-business-flows/banner-management-and-ordering.md`, `30-api-reference/banners-and-promos.md`, `30-api-reference/error-codes.md`, dan `60-frontend-integration/b2b-admin-banner-and-category-ui.md`.
2. Ubah status [ADR-0007](../90-decisions/ADR-0007-planned-banner-sequence-ordering-advisory-lock.md) dari `proposed` menjadi `accepted`.
3. Perbarui bagian ini menjadi `status: resolved` setelah item P0 di bawah juga tertangani.

---

## 2. Baseline Audit Forensik Keamanan & Inventori (2026-11-24)

Audit kode menyeluruh terhadap seluruh 17 file `src/modules/product-catalog/` dan interaksi guard/listener lintas modul mencatat **4 temuan P0 kritis** beserta ringkasan kelompok **P1–P3** (rincian lengkap seluruh 23 temuan serta rencana remediasi terdapat pada [security-controls.md](../40-security/security-controls.md)):

### 2.1 Daftar 4 Temuan P0 (Blocker Produksi)

| ID | Temuan P0 | Lokasi Kode Aktual | Dampak Bisnis & Keamanan | Aksi Remediasi |
| :---: | --- | --- | --- | --- |
| **P0-1** | **Unguarded `ProductMediaController`** | `src/modules/product-catalog/controller/product-media.controller.ts` | Seluruh 3 rute upload gambar & video multipart dapat diakses **tanpa autentikasi JWT dan tanpa otorisasi toko** (potensi penyalahgunaan storage MinIO publik). | Pasang `@UseGuards(JwtAuthGuard, PermissionsGuard)`, `@RequirePermissions({ action: 'product:update', isTenantSpecific: true })`, validasi kepemilikan `productId`, dan `MediaUploadRateLimiter`. |
| **P0-2** | **Vendor Banner Takeover** | `src/modules/product-catalog/controller/banner.controller.ts` + `src/core/guards/permissions.guard.ts` (L108–110) + `scripts/seed/seed-user.ts` (L1956, L1994) | Akun `Vendor Owner` / `Admin Toko` memiliki `promotion:manage` di `tenant_permissions`, yang lolos fallback `PermissionsGuard` ke seluruh endpoint `/api/v1/admin/banners*` (dapat mengambil alih Hero Banner global platform). | Tambahkan pembatasan *Platform-Only* (`global_permissions` saja) di `PermissionsGuard` atau guard khusus admin untuk seluruh rute `/admin/banners*`. |
| **P0-3** | **Bypass Vendor Sovereignty via `X-Shop-Id` Spoofing** | `src/modules/product-catalog/controller/product-catalog.controller.ts` (L53–59, L76–82, L102–108) | Pengguna terautentikasi biasa (`req.user` ada tanpa `shopId` di token) dapat mengirim header `X-Shop-Id: <targetShopId>` pada `GET /products`, `by-slug`, dan `:id` untuk memicu `isOwnerVendor = true` dan membaca produk draft/nonaktif milik toko lain. | Tolak fallback header `x-shop-id` untuk `isOwnerVendor` kecuali `shopId` terverifikasi ada di `req.user.tenant_permissions` atau `req.user.shopId` dari JWT. |
| **P0-4** | **Stock Overselling & Variant Stock Desync** | `src/modules/product-catalog/service/product-event.listener.ts` (L53–94) + `src/modules/product-catalog/contract/product-contract.impl.ts` (L44–52) | `handleParentOrderCreated` melakukan `stock: { decrement }` tanpa guard `stock >= quantity` (stok bisa negatif), tanpa memperbarui `ProductVariant.stock`, tanpa idempotency, dan `ParentOrderService` tidak memanggil `checkStockAvailability()`. | Terapkan reservasi stok atomik berbasis transaksi/kondisi `WHERE stock >= qty`, sinkronkan `ProductVariant.stock`, dan aktifkan validasi `isActive && !deletedAt` pada `checkStockAvailability()`. |

### 2.2 Ringkasan Kelompok Temuan P1–P3 (Tercatat pada Baseline)

- **Prioritas P1 (Keamanan, Crash & Integritas Data)**:
  - `GET /api/v1/banners?status=INACTIVE|SCHEDULED|all` membocorkan banner arsip/terjadwal dan crash `500` untuk nilai non-enum (`BannersService.getActiveBanners`).
  - `CreateBannerDto.description` memicu Prisma `500` karena kolom `description` tidak ada di `model Banner`.
  - `DELETE /api/v1/categories/:id` melakukan *hard delete* dengan `onDelete: Cascade` ke `products` tanpa guard anak/produk.
  - `ProductCatalogService` mengirim payload `ShopAuditPublisher` (`targetName`/`summary`/`diff`) yang tidak cocok dengan `ShopActivityAuditListener` (`targetType`/`targetLabel`/`changes`).
  - `getDiscountedProducts()` dan `countProductsByVendor()` lupa menyaring `deletedAt: null`; `BannersService` collision guard belum transaksional & belum memvalidasi `startDate < endDate` untuk `SCHEDULED`.
- **Prioritas P2 (Cache, Rate Limit, Privasi & Konsistensi API)**:
  - `catalogCache` key collision (`minRating`/`slug` absen di key publik; 7 filter absen di key vendor) dan tidak diinvalidasi oleh `ProductEventListener` maupun `CategoriesService`.
  - Asimetri rate limit `/promos/:id/click` (30/60s) vs `/banners/:id/click` (90/60s), serta `MediaUploadRateLimiter` belum terpasang.
  - Potensi kebocoran PII staf (`createdByName`/`updatedByName`/`promoUpdatedByName` berisi fallback email) melalui spread `...p` di `toPublicProduct()`.
  - Bentuk raw `{ items, total }` pada `/admin/products/discounts` dan ketiadaan listener `vendor.shop_name_updated`.
- **Prioritas P3 (Tech Debt & Testing)**:
  - 0 unit/integration test otomatis untuk `product-catalog-module`, 6 domain event berstatus orphan, dead method `updateProductStock()`, ketiadaan `discount_asc` di `SortOption`, dan perluasan kategori `resolveCategoryIds()` yang baru mencakup 1 level anak.

---

## Tautan Living Documentation Terkait

- Katalog Lengkap 23 Temuan & Backlog: [security-controls.md](../40-security/security-controls.md)
- Katalog Permission & Portal Segregation: [permission-catalog.md](../40-security/permission-catalog.md)
- Resep Patch P0/P1 Siap Pakai: [protecting-a-catalog-endpoint.md](../50-guides/protecting-a-catalog-endpoint.md)
- Alur Banner & RFC `promo-banner-ordering-2026`: [banner-management-and-ordering.md](../20-business-flows/banner-management-and-ordering.md)
- ADR Pengurutan Banner & Advisory Lock: [ADR-0007](../90-decisions/ADR-0007-planned-banner-sequence-ordering-advisory-lock.md)
