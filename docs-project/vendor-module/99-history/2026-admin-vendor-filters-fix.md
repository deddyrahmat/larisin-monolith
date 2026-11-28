---
title: "Histori 2026-10: Perbaikan Server-Side Pagination, Filter, Search & Summary Badges pada Admin Vendor & Withdrawals"
module: vendor-module
doc_type: history
status: archived
owner: "@team-vendor"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/vendor/controller/admin-vendor.controller.ts
  - src/modules/vendor/controller/admin.withdrawal.controller.ts
  - src/modules/vendor/dto/admin-vendor-query.dto.ts
  - src/modules/vendor/service/vendor.service.ts
  - src/modules/vendor/service/withdrawal.service.ts
---

# Histori 2026-10: Perbaikan Server-Side Pagination, Filter, Search & Summary Badges pada Admin Vendor & Withdrawals

> **Tanggal Inisiatif**: Oktober 2026 | **Status**: Resolved  
> **Sumber Arsip Legacy**: `docs/vendor-module/fix-filter-vendor.md`  
> **Living Documentation Terkait**: [B2B Seller Center & Admin Workspace](../60-frontend-integration/b2b-seller-center-workspace.md), [API Shops & Onboarding](../30-api-reference/shops-and-onboarding.md), [API Withdrawals & Admin](../30-api-reference/withdrawals-and-admin.md)

---

## 1. Masalah yang Ditemukan Saat Audit

Audit komparatif antara `larisin-monolith` dan `b2b-workspace/apps/remote-admin` menemukan **3 cacat fungsional dan skalabilitas kritis** pada menu manajemen vendor (`/vendors`, `/vendors/approval`, dan `/withdrawals`):

1. **Unpaginated `GET /api/v1/admin/shops` & Client-Side Filtering (`VendorListPage.tsx`)**:
   - `VendorService.getAllShops()` sebelumnya mengeksekusi `prisma.shop.findMany()` tanpa `skip`/`take` dan mengembalikan seluruh baris toko sekaligus tanpa `meta` paginasi.
   - Frontend memfilter status di memori klien (`vendors.filter(...)`), tidak mendukung sort/search server-side, dan menampilkan `<Spin size="large" />` *full-screen blocking* saat memuat.
2. **Dead Search UI & Array Splitting (`VendorApprovalPage.tsx`)**:
   - Komponen `<DataTable searchPlaceholder="Cari berdasarkan nama toko..." />` merender kotak pencarian, tetapi **prop `onSearch` tidak pernah dipasang** sehingga mengetik kata kunci tidak menghasilkan reaksi apa pun (*Dead UI*).
   - Tab `Menunggu`, `Aktif`, dan `Suspend` memotong array tunggal di memori via `useMemo`, sehingga badge tab tidak mencerminkan total database.
3. **Pemotongan 20 Data (*False Slicing*) pada `GET /api/v1/admin/withdrawals` (`WithdrawalsPage.tsx`)**:
   - Backend membatasi `limit = 20` secara default, sementara frontend memanggil `getWithdrawals()` tanpa parameter `page`, `search`, `sortBy`, maupun `sortOrder`.
   - Akibatnya, pengajuan penarikan ke-21 dan seterusnya **tidak pernah bisa dilihat atau diproses Admin**, dan filter status lokal menghasilkan *false negative* bila tiket `PENDING_REVIEW` berada di halaman ke-2 database.

---

## 2. Solusi & Perubahan Kode Terverifikasi

### 2.1 Backend (`larisin-monolith`)

- **DTO Baru (`src/modules/vendor/dto/admin-vendor-query.dto.ts`)**:
  - `AdminShopQueryDto`: memvalidasi `page` (default `1`), `limit` (default `20`, maks `100`), `search` (maks 100 karakter), `status`, `verificationStatus`, `sortBy` (`name`, `category`, `status`, `verificationStatus`, `createdAt`, `updatedAt`), dan `sortOrder` (`asc` | `desc`).
  - `AdminWithdrawalQueryDto`: memvalidasi `page`, `limit` (maks `100`), `search`, `status`, `sortBy` (`amount`, `status`, `bankCode`, `createdAt`, `updatedAt`), dan `sortOrder`.
- **`VendorService.getAllShops()` & `AdminVendorController`**:
  - Menerapkan *backward-compatibility mapping* (`status=PENDING_APPROVAL` atau `PENDING_REVIEW` otomatis diarahkan ke `whereClause.verificationStatus = VerificationStatus.PENDING_REVIEW`).
  - Pencarian `search` *case-insensitive* lintas 5 kolom (`name`, `slug`, `category`, `city`, `province`).
  - Menjalankan `Promise.all` untuk mengambil data halaman, total terfilter (`createPaginationMeta`), dan agregat **top-level `summary`** (`{ pendingReview, activeVerified, suspended, total }`) agar angka badge seluruh tab di `VendorApprovalPage` selalu akurat tanpa menarik semua baris.
- **`WithdrawalService.getAllWithdrawals()` & `AdminWithdrawalController`**:
  - Menambahkan pencarian multi-kolom (`id`, `bankAccountName`, `bankAccountNumber`, `bankCode`, `shop.name`), filter `status`, *dynamic sorting* aman, dan paginasi `createPaginationMeta(total, safePage, safeLimit)`.

### 2.2 Frontend (`b2b-workspace/apps/remote-admin`)

- `VendorListPage.tsx`, `VendorApprovalPage.tsx`, dan `WithdrawalsPage.tsx` dipindahkan sepenuhnya ke **server-side pagination, debounced search `300ms`, sorting kolom dinamis, dan tombol Reset Filter**.
- `VendorApprovalPage.tsx` memasang handler `onSearch`, membaca badge tab langsung dari `response.summary`, memakai `staleTime: 10_000` + `refetchOnMount: 'always'` tanpa polling, dan menginvalidasi query `['admin', 'shops']` setiap kali Admin menyetujui/menolak verifikasi toko.
- Blocking full-screen `<Spin />` digantikan oleh *loading state* non-intrusif milik `<DataTable />`.
