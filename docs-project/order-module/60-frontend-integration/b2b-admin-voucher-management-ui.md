---
title: Integrasi Frontend B2B — Manajemen Voucher Platform (Admin & Vendor)
module: order-module
doc_type: how-to
status: stable
owner: "@team-order"
last_reviewed: 2026-12-08
source_of_truth:
  - src/modules/order/controller/admin.voucher.controller.ts
  - src/modules/order/service/voucher.service.ts
  - src/modules/order/presenter/voucher.presenter.ts
---

# Integrasi Frontend B2B — Manajemen Voucher Platform (Admin & Vendor)

Dokumen ini memetakan integrasi antarmuka B2B (`microfrontend-gadgeton/b2b-workspace`) pada **Admin Portal (`remote-admin`)** dan **Vendor Portal (`remote-vendor`)** terhadap `AdminVoucherController` dan `VoucherController`.

---

## 1. Arsitektur Modular Admin Portal (`remote-admin`)

Seluruh manajemen voucher dipisahkan dari `adminOrders.service.ts` ke service dan sub-komponen khusus:

| Komponen / Modul | Path (`b2b-workspace/apps/remote-admin/src/...`) | Tanggung Jawab |
|---|---|---|
| **Shared Types** | `packages/shared-types/src/order.types.ts` | Tipe kanonik `VoucherRecord` (termasuk `termsSummary`, `discountHeadline`, `discountSubHeadline`, `minPurchaseBasis`, `claimQuota`, `remainingClaimQuota`, `usagePercent`, `isClaimFull`), `VoucherMinPurchaseBasis`, `OrderItemRecord.allocatedDiscount`, `AdminVoucherSummary`, payload Create/Update (`description` opsional). |
| **WIB Timezone Helper** | `lib/dayjs.ts` | Plugin `utc` + `timezone` (`WIB_TIMEZONE = 'Asia/Jakarta'`), `nowWib()`, `toWib()`, `formatWibDateTime()`. |
| **API Service** | `services/adminVouchers.service.ts` | Memanggil `/api/v1/admin/vouchers*` (CRUD, `PATCH /:id/status`, `POST /:id/end`, dukungan `AbortSignal`, preserves top-level `summary` via `extractList()`). |
| **Query & Mutations Hook** | `pages/promotions/hooks/useAdminVouchers.ts` | `useResilientQuery` + 5 mutasi (`create`, `update`, `toggleStatus`, `endNow`, `delete`) + error mapping bebas jargon. |
| **Error Mapper** | `pages/promotions/utils/voucherErrorMap.ts` | Memetakan 19 `VOUCHER_*` `ErrorCode` backend (termasuk `VOUCHER_QUOTA_BELOW_USED`, `VOUCHER_CLAIM_QUOTA_BELOW_REDEEM`, `VOUCHER_CLAIM_QUOTA_EXHAUSTED`) ke pesan Bahasa Indonesia ramah staf + highlight field AntD Form. |
| **Pure Formatters** | `pages/promotions/utils/voucherFormatters.ts` | Headline `FIXED_AMOUNT` vs `PERCENTAGE`, `formatVoucherTermsSummary()` (mirror SSOT backend), `formatMinPurchaseBasisLabel()`, `hasConflictingDiscountNumbersInNote()` (warning non-blocking jika admin mengetik `%` / `Rp` di catatan), 6 status badge (`UPCOMING`..`ENDED`), generator kode acak tanpa karakter ambigu (`O/0/I/1`), kalkulasi eksposur subsidi dari kuota pakai, preset Akhir Bulan WIB aman. |
| **1:1 Buyer Card Preview** | `pages/promotions/components/BuyerVoucherCardPreview.tsx` | Mirror visual 1:1 terhadap `BuyerVoucherCard` B2C (tiket border dashed, auto-generated `termsSummary`, chip kategori, Smart Urgency `≥ 70%`, footer `Berlaku 1x · Tidak dapat digabung`, tanpa teks internal `100% Subsidi`). |
| **KPI Summary Cards** | `pages/promotions/components/VoucherStatsCards.tsx` | 4 kartu KPI dari `summary` DB (*single-pass SQL*): Total Voucher (Publik/Rahasia), Aktif & Terjadwal, Terpakai / Kuota Pakai + Total Klaim, Maks. Eksposur Subsidi Aktif (berbasis kuota pakai). |
| **2-Column Form Modal** | `pages/promotions/components/VoucherFormModal.tsx` | Form 4 bagian di kiri: (1) Identitas, kotak pratinjau auto-summary `termsSummary`, kolom `Catatan Tambahan (Opsional)` + warning konflik angka, Visibilitas `PUBLIC`/`PRIVATE`; (2) Skema Diskon Rp / % + Cap wajib, **`Kuota Pakai (Redeem)`** (`quota`), toggle opsional **`Batas Klaim`** (`claimQuota`, default Unlimited), `Batas per Pembeli` terkunci `1`; (3) Cakupan `<TreeSelect treeCheckable>` 3 tingkat + radio **`Basis Min. Belanja`** (`ELIGIBLE_ITEMS` vs `CART_TOTAL`) saat `CATEGORY`; (4) Jadwal WIB + preset cepat. Panel kanan sticky menampilkan `BuyerVoucherCardPreview` (1:1) & Ringkasan Dampak Finansial. |
| **Detail & Guide Drawers** | `components/VoucherDetailDrawer.tsx` & `VoucherGuideDrawer.tsx` | Detail metrik **Terpakai / Kuota Pakai** & **Total Klaim / Batas Klaim**, `termsSummary`, basis min. belanja, jejak audit (`createdByName`/`updatedByName`), tombol cepat Duplikat/Jeda/Akhiri, serta SOP First-Pay First-Served & aturan 1 transaksi = 1 voucher. |
| **Orchestrator Page** | `pages/promotions/VouchersPage.tsx` | 7 status tabs dengan live badge count, kolom tabel menampilkan `termsSummary` + `Terpakai X / Y` + `Diklaim N`, filter tipe diskon & visibilitas, pagination/sorting/search server-side via `DataTable`, dibungkus `ServiceBoundary`. |

---

## 2. RBAC & Dynamic Core-Field Locking

- **Sidebar & Akses Read-Only**: Menu `/promotions/vouchers` di `AdminSidebar.tsx` mensyaratkan `promotion:read` sehingga staf pemantau/analis dapat membuka halaman secara *read-only*. Seluruh tombol mutasi (`Tambah Voucher`, `Ubah`, `Duplikat`, `Jeda`, `Akhiri Sekarang`, `Hapus`) digate dengan `usePermission('promotion:manage')`.
- **Dynamic Field Locking saat Edit**: Field inti hanya dikunci (`editingRecord.isCoreFieldsLocked === true`) bila **`claimedCount > 0 || usedCount > 0`** (atau status `ENDED`/`EXPIRED`). Selama belum ada satu pun pembeli yang mengklaim, admin tetap bebas memperbaiki salah ketik pada skema diskon, minimal belanja, basis minimal belanja, maupun cakupan kategori! Saat terkunci, `VoucherFormModal.tsx` menonaktifkan kolom inti dengan ikon gembok + tooltip, menegakkan batas minimum `quota` (`>= usedCount`) & `claimQuota` (`>= max(quota, claimedCount)`), dan **hanya mengirim kolom mutable** (`name`, `description`, `visibility`, `quota`, `claimQuota`, `expiresAt`, `isActive`) pada payload `PUT`.

---

## 3. Sinkronisasi Vendor Portal (`remote-vendor`)

Pada `apps/remote-vendor/src/pages/promotions/VendorPromotionsPage.tsx` (Tab 2 — *Voucher Subsidi Platform*):
- Mengonsumsi `GET /api/v1/vouchers` (hanya menampilkan voucher `PUBLIC`, sehingga voucher `PRIVATE` tidak pernah bocor ke penjual).
- Kolom **Potongan Diskon** menampilkan baik `FIXED_AMOUNT` (`Rp 50.000`) maupun `PERCENTAGE` (`Diskon 15%` + `Maks. Rp 75.000`).
- Kolom **Deskripsi & Cakupan** menampilkan judul kampanye, `termsSummary` (auto-generated SSOT) + catatan opsional, tag kategori relasional (`Semua Produk` atau daftar `targetCategories`), serta statistik kuota pakai (`Terpakai X / Y`) dan total klaim (`Diklaim N`).
