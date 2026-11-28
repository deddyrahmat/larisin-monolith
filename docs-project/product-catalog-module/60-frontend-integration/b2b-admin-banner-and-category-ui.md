---
title: "Integrasi B2B Admin: Manajemen Kategori, Diskon & Hero Banner"
module: product-catalog-module
doc_type: how-to
status: stable
owner: "@team-catalog"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/product-catalog/controller/category.controller.ts
  - src/modules/product-catalog/service/category.service.ts
  - src/modules/product-catalog/controller/admin-product.controller.ts
  - src/modules/product-catalog/controller/banner.controller.ts
  - src/modules/product-catalog/service/banner.service.ts
  - src/modules/product-catalog/dto/banner.dto.ts
  - src/core/guards/permissions.guard.ts
---

# Integrasi B2B Admin: Manajemen Kategori, Diskon & Hero Banner

Panduan ini menjelaskan kontrak dan pola UI untuk portal **`remote-admin`** (`b2b-workspace/apps/remote-admin`, port `:4001` di balik host `:4000`) dalam mengelola pohon kategori 3-level, katalog produk berdiskon admin, serta Hero Banner beranda — termasuk spesifikasi *promotion-ready* **`[Planned / RFC v1.0]`** untuk fitur shortcut urutan banner `▲/▼`.

---

## 1. Manajemen Pohon Kategori 3-Level

Portal admin mengonsumsi endpoint pada `CategoriesController`:

| Operasi UI | Endpoint | Permission Wajib | Catatan |
| --- | --- | --- | --- |
| Muat Tree 3-Level | `GET /api/v1/categories/tree` (atau `?tree=true`) | Publik / Admin | Mengembalikan Level 1 → Level 2 → Level 3 terurut `name ASC` |
| Buat Kategori | `POST /api/v1/categories` | `category:manage` | `name` dan `slug` wajib unik; `parentId` opsional |
| Edit Kategori | `PATCH /api/v1/categories/:id` | `category:manage` | Validasi duplikasi `name`; cegah pemilihan diri sendiri sebagai `parentId` di UI |
| Hapus Kategori | `DELETE /api/v1/categories/:id` | `category:manage` | **Hard Delete!** Lihat peringatan Cascade Delete di bawah |

> [!CAUTION]
> **Peringatan Cascade Delete pada `DELETE /api/v1/categories/:id`**:
> Pada `src/prisma/product-catalog/schema.prisma`, relasi `Product.category` menggunakan **`onDelete: Cascade`**. Menghapus kategori yang masih memiliki produk akan **menghapus permanen (hard delete) seluruh produk, gambar, dan varian di bawah kategori tersebut** di database PostgreSQL! Selain itu, `CategoriesService.remove()` belum mengecek apakah kategori masih memiliki sub-kategori anak atau produk. Portal `remote-admin` **wajib** menampilkan modal konfirmasi berisiko tinggi (*danger confirm modal* dengan peringatan dampak produk) sebelum memanggil `DELETE`.

---

## 2. Daftar Produk Berdiskon Admin (`/admin/products/discounts`)

Halaman kurasi promo admin memanggil **`GET /api/v1/admin/products/discounts?page=1&limit=20&search=`** (membutuhkan permission **`product:read_all`**).

> [!WARNING] Implementation Note
> Dua *quirk* aktual pada `ProductCatalogService.getDiscountedProducts()` (`src/modules/product-catalog/service/product-catalog.service.ts` baris 866–907) wajib ditangani secara defensif di `remote-admin`:
>
> 1. **Bentuk Payload Mentah (`items`, bukan `data` array langsung)**: Method mengembalikan `{ items, total, page, limit, totalPages }` yang dibungkus oleh `ResponseInterceptor` menjadi `{ success: true, data: { items: [...], total, page, limit, totalPages }, meta: { timestamp, path, requestId, durationMs } }`. Selain itu, item di dalam `items` **belum melalui `toPublicProduct()`** (masih raw Prisma `Product` dengan `images` & `variants`, tanpa `finalPrice` atau `imageUrl`). Hitung `finalPrice` di normalizer frontend!
> 2. **Tanpa Filter `deletedAt: null`**: Query `where` hanya menyaring `{ discountPercent: { gt: 0 }, isActive: true }` tanpa `deletedAt: null`. Walaupun soft-delete normal juga mengatur `isActive: false`, frontend tetap disarankan menyaring `!item.deletedAt` secara defensif.

---

## 3. Manajemen Hero Banner (Implementasi Aktual)

### 3.1 Alur Unggah Media & Pembuatan Banner

1. **Inisialisasi Urutan Otomatis**: Saat membuka modal *"Tambah Banner Promo"*, panggil **`GET /api/v1/admin/banners/next-sequence`** (`promotion:read`) untuk mengisi field `sequence` awal dengan `data.nextSequence`.
2. **Upload Terpisah Desktop & Mobile**:
   - Desktop (`16:6`, ideal `1600×600`): `POST /api/v1/admin/banners/media?target=desktop`
   - Mobile (`2:1`, ideal `800×400`): `POST /api/v1/admin/banners/media?target=mobile`
   - Validasi MIME: `image/jpeg`, `image/png`, `image/webp`, `image/avif`, maksimal **5 MB**.
   - Jika rasio gambar melenceng `> 10%`, komponen upload menyediakan 3 pilihan: **Auto-Fit Utuh** (default, kanvas `#e2e8f0` + ambient blur), **Center Crop**, atau **Asli** (ditangani *Smart Aspect-Aware* di B2C).
3. **Destination Type Selector (Anti Broken Link)**:
   - `PRODUCT` → pilih dari produk aktif berdiskon → otomatis menghasilkan `/products/:slug` (atau `/product/:slug`).
   - `CATEGORY` → pilih dari pohon kategori → otomatis menghasilkan `/shop?category=:slug`.
   - `DEALS` → otomatis `/shop?productType=_deals`.
   - `VOUCHER` → otomatis `/promo`.
   - `CUSTOM` → input URL eksternal valid (`https://...`).
4. **Simpan Banner Pure JSON**: Kirim `POST /api/v1/admin/banners` atau `PUT`/`PATCH /api/v1/admin/banners/:id` (`promotion:manage`).

> [!WARNING] Implementation Note
> Tiga catatan kritis pada manajemen banner aktual yang wajib diperhatikan tim `remote-admin`:
>
> 1. **Jangan Kirim Field `description` pada Create/Update Banner**: Meskipun `CreateBannerDto` mencantumkan `description?: string`, tabel `banners` di `schema.prisma` **tidak memiliki kolom `description`**, sehingga mengirim `description` akan memicu `500 INTERNAL_SERVER_ERROR` dari Prisma!
> 2. **Zero Background Polling di Admin Table**: Hindari `refetchInterval` agresif (seperti polling 10 detik terus-menerus) pada tabel `/promotions/promos` agar tidak memboroskan kuota koneksi DB `DB_POOL_MAX_PRODUCT_CATALOG=6` dan rate limit `public_read` (240 req/60s). Gunakan `refetchOnWindowFocus: true` + tombol **Segarkan** manual + invalidasi pasca-mutasi.
> 3. **[P0 Security — Vendor Banner Takeover]**: Karena `PermissionsGuard` (`src/core/guards/permissions.guard.ts` baris 108–110) memiliki fallback ke `tenant_permissions` saat `isTenantSpecific` tidak diset, akun `Vendor Owner` / `Admin Toko` yang memiliki `promotion:manage` secara teknis masih dapat mengakses `/api/v1/admin/banners*` hingga backend menerapkan pembatasan *Platform-Only*. Jangan mengandalkan penyembunyian menu UI sebagai satu-satunya kontrol keamanan!

---

## 4. Shortcut Urutan Banner `▲/▼` & UX Copywriting

> [!NOTE] Status: Planned / RFC v1.0 (`promo-banner-ordering-2026`)
> Spesifikasi pada bagian ini berstatus **Planned / RFC v1.0** (belum diimplementasikan pada codebase `larisin-monolith` maupun `b2b-workspace` per 2026-11-24). Begitu implementasi digabungkan ke kode produksi, promosikan bagian ini ke spesifikasi aktif cukup dengan menghapus kotak status ini.
>
> ### 4.1 Pemisahan Layer & Komponen (`apps/remote-admin/src/pages/promotions/`)
>
> Untuk menghindari pembengkakan *God Component* `PromosPage.tsx`, ekstrak seluruh logika urutan ke 3 modul ketat (*Zero `any`*):
>
> - **`components/BannerSequenceCell.tsx`** (`≤ 120` baris): Menampilkan badge angka urutan (`minWidth: 28px`, `height: 28px`, `tabular-nums`) dan pasangan tombol shortcut **`▲`** (`UpOutlined`) serta **`▼`** (`DownOutlined`) berukuran **`26px × 26px`**. Lebar kolom tabel `Urutan` diubah menjadi **`width: 124`**.
> - **`hooks/useReorderBannerSequence.ts`** (`≤ 115` baris): TanStack Query `useMutation` memanggil `PATCH /api/v1/admin/banners/:id/sequence` dengan payload `{ direction: 'UP' | 'DOWN' }`.
> - **`utils/bannerSequenceErrorMap.ts`** (`≤ 50` baris): Pemetaan kode error mesin (`BANNER_NOT_FOUND`, `BANNER_SEQUENCE_OUT_OF_BOUNDS`, `BANNER_SEQUENCE_CONFLICT`, `INSUFFICIENT_PERMISSION`) ke Bahasa Indonesia ramah awam.
>
> ### 4.2 Aksesibilitas & 5 Lapis Pengaman `<BannerSequenceCell />`
>
> - **WCAG 2.1 AA**: Setiap tombol wajib memiliki `aria-label` kontekstual (`Geser naik urutan promo ${title}` dan `Geser turun urutan promo ${title}`).
> - **Ant Design Disabled Tooltip Wrapper**: Setiap `<Button disabled />` di dalam `<Tooltip>` **wajib dibungkus `<span style={{ display: 'inline-flex' }}>`** agar event hover tooltip tetap tampil saat tombol nonaktif.
> - **Urutan Evaluasi Guardrails** (dari paling umum ke spesifik):
>   1. **RBAC Guard (`!usePermission('promotion:manage')`)**: Nonaktifkan `▲` dan `▼`.
>   2. **Filter/Search Guard (`isFilterActive`)**: Nonaktifkan saat filter status atau pencarian aktif.
>   3. **Sort Context Guard (`isNonDefaultSort`)**: Nonaktifkan jika tabel diurutkan selain `sequence ASC`.
>   4. **Global Boundary Guard**: Hitung `globalIndex = (page - 1) * limit + rowIndex`. Nonaktifkan `▲` bila `globalIndex <= 0`; nonaktifkan `▼` bila `globalIndex >= meta.total - 1` (lintas halaman paginasi tetap aktif!).
>   5. **Single-Flight Mutation Lock (`isPending`)**: Kunci seluruh tombol `▲/▼` saat satu mutasi berjalan dan tampilkan `loading={true}` hanya pada tombol yang diklik.
>
> ### 4.3 Strategi Mutasi `useReorderBannerSequence` & Perbaikan `HeroSliderPreview`
>
> - **Jalur A — Same-Page Optimistic Swap (`0 ms`)**: Bila tetangga (`neighborIdx`) berada di dalam array halaman aktif saat ini (`0 <= neighborIdx < items.length`), simpan snapshot `previousData` lalu tukar urutan di cache `queryClient.setQueryData(['admin-banners', page, limit], ...)` seketika.
> - **Jalur B — Cross-Page Defer**: Bila tetangga berada di halaman sebelah (`neighborIdx < 0` di baris pertama Hal. 2 atau `neighborIdx >= items.length` di baris terakhir Hal. 1), **jangan** memodifikasi array lokal; biarkan spinner tombol aktif hingga `onSettled` meng-invalidate `['admin-banners']`.
> - **Auto-Rollback**: Pada `onError`, pulihkan `context.previousData`, tampilkan toast ramah dari `bannerSequenceErrorMap`, lalu invalidate query (khususnya saat `404 BANNER_NOT_FOUND` atau `400 BANNER_SEQUENCE_OUT_OF_BOUNDS`) agar sinkron dengan database.
> - **Perbaikan `HeroSliderPreview.tsx`**: Wajib menyalin dan mengurutkan ulang secara eksplisit agar slide #1 pratinjau langsung ikut berubah saat *optimistic swap*:
>
> ```typescript
> const activePromos = [...promos]
>   .filter((p) => p.status === 'ACTIVE')
>   .sort((a, b) => (a.sequence || 0) - (b.sequence || 0));
> ```
>
> ### 4.4 Kamus 12 String Bahasa Indonesia Ramah Awam (UX Copywriting Dictionary)
>
> Dilarang menampilkan kode mesin (`BANNER_SEQUENCE_OUT_OF_BOUNDS`, `PATCH`, `400`, `Prisma`) ke layar Admin. Gunakan persis 12 teks resmi berikut:
>
> | # | Kondisi / Kode | Lokasi Tampil | Teks Bahasa Indonesia Resmi |
> | :---: | --- | --- | --- |
> | 1 | Tombol **Naik (`▲`)** aktif | Tooltip Tombol `▲` | `Geser naik ke urutan #{sequence - 1}` *(fallback: `Geser naik satu posisi`)* |
> | 2 | Tombol **Turun (`▼`)** aktif | Tooltip Tombol `▼` | `Geser turun ke urutan #{sequence + 1}` |
> | 3 | Baris paling atas (`globalIndex === 0`) | Tooltip `▲` (`disabled`) | `Sudah berada di urutan paling atas` |
> | 4 | Baris paling bawah (`globalIndex === total - 1`) | Tooltip `▼` (`disabled`) | `Sudah berada di urutan paling bawah` |
> | 5 | Tabel di-sort kolom lain / urutan `descend` | Tooltip `▲` & `▼` (`disabled`) | `Urutkan tabel berdasarkan kolom Urutan (kecil ke besar) untuk menggeser posisi slide` |
> | 6 | Filter status atau pencarian sedang aktif | Tooltip `▲` & `▼` (`disabled`) | `Hapus filter atau pencarian terlebih dahulu untuk mengubah urutan slide` |
> | 7 | Staf hanya punya izin `promotion:read` | Tooltip `▲` & `▼` (`disabled`) | `Anda tidak memiliki izin untuk mengubah urutan promo` |
> | 8 | Sukses menggeser urutan (`200 OK`) | Toast (`message.success`) | `Urutan promo "{movedBanner.title}" berhasil dipindahkan ke posisi #{movedBanner.currentSequence}` |
> | 9 | Error `BANNER_SEQUENCE_OUT_OF_BOUNDS` | Toast (`message.warning`) | `Posisi promo sudah berada di batas urutan paling ujung.` |
> | 10 | Error `BANNER_NOT_FOUND` | Toast (`message.error`) | `Banner promo tidak ditemukan atau baru saja dihapus. Memuat ulang daftar...` |
> | 11 | Error `INSUFFICIENT_PERMISSION` / `FORBIDDEN` | Toast (`message.error`) | `Anda tidak memiliki izin untuk mengubah urutan banner promo.` |
> | 12 | Gagal jaringan / server offline / fallback | Toast (`message.error`) | `Gagal memperbarui urutan promo karena kendala jaringan. Posisi telah dikembalikan.` |

---

## Tautan Terkait

- Alur Manajemen Banner & Pengurutan: [banner-management-and-ordering.md](../20-business-flows/banner-management-and-ordering.md)
- Alur Hierarki Kategori 3-Level: [category-hierarchy-management.md](../20-business-flows/category-hierarchy-management.md)
- Referensi API Banner & Promo: [banners-and-promos.md](../30-api-reference/banners-and-promos.md)
- Referensi Kode Error: [error-codes.md](../30-api-reference/error-codes.md)
- ADR Pengurutan Banner & Advisory Lock: [ADR-0007](../90-decisions/ADR-0007-planned-banner-sequence-ordering-advisory-lock.md)
