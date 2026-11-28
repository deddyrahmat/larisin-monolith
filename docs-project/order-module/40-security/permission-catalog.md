---
title: Katalog Permission & Tata Kelola RBAC Order
module: order-module
doc_type: reference
status: stable
owner: "@team-order"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/order/controller/admin.order.controller.ts
  - src/modules/order/controller/admin.report.controller.ts
  - src/modules/order/controller/order.controller.ts
  - src/modules/order/controller/settings.controller.ts
  - src/modules/order/controller/vendor.dashboard.controller.ts
  - src/modules/order/controller/vendor.order.controller.ts
  - src/modules/order/controller/voucher.controller.ts
  - src/modules/order/controller/dispute-media.controller.ts
  - src/modules/order/service/parent-order.service.ts
  - src/core/guards/permissions.guard.ts
  - src/core/auth/portal-policy.ts
  - scripts/seed/seed-user.ts
---

# Katalog Permission & Tata Kelola RBAC Order

Dokumen ini menjadi *Single Source of Truth* (SSOT) untuk seluruh *permission string*, pola proteksi *guard*, **Hybrid Guard Pattern** pada rute `SubOrder`, mekanisme **Revenue Masking** dasbor penjual, serta kebijakan **Strict Portal Segregation** yang benar-benar ditegakkan di `OrderModule`.

Untuk referensi taksonomi RBAC platform secara menyeluruh dan pemetaan *preset role* toko, lihat [Katalog Permission User Module](../../user-module/40-security/permission-catalog.md) dan [Katalog Permission Vendor Module](../../vendor-module/40-security/permission-catalog.md).

## 1. Global Permissions (Admin & Staf Internal Platform)

*Permission* bertipe `GLOBAL` hanya diberikan kepada akun **Admin / Staf Internal Platform** (seperti `Super Admin`, Finance Ops, Promo Ops, dan CS Arbitrase) melalui klaim JWT `global_permissions`. Seluruh definisi *permission* diverifikasi dari `scripts/seed/seed-user.ts` dan penegakan dekorator `@RequirePermissions(...)` di controller `OrderModule`.

| Permission | Scope | Status Penegakan | Deskripsi Bisnis | Endpoint yang Dilindungi di `OrderModule` |
| --- | --- | --- | --- | --- |
| `order:manage_all` | `GLOBAL` | Aktif di Controller & Service | Melihat seluruh pesanan lintas toko, melakukan arbitrase mediasi sengketa, dan bypass kepemilikan *sub-order* | `GET /api/v1/admin/orders`, `GET /api/v1/admin/orders/:id`, `POST /api/v1/admin/orders/suborder/:id/dispute/mediate`, serta pengecekan admin di `OrderController` & `ParentOrderService` |
| `order:mark_paid` | `GLOBAL` | Aktif di Controller | Menandai `ParentOrder` & seluruh `SubOrder` terkait sebagai `PAID` secara manual/rekonsiliasi | `POST /api/v1/orders/parent/:parentOrderId/mark-paid` |
| `dashboard:read` | `GLOBAL` | Aktif di Controller | Membaca metrik GMV platform, grafik penjualan global, dan distribusi status pesanan | `GET /api/v1/admin/dashboard/stats`, `GET /api/v1/admin/dashboard/sales-chart`, `GET /api/v1/admin/dashboard/status-distribution` |
| `report:read_all` | `GLOBAL` | Aktif di Controller (OR) | Membaca laporan rekapitulasi keuangan lintas vendor, buku besar (*ledger*), dan produk terlaris global | `GET /api/v1/admin/reports/vendors-summary`, `GET /api/v1/admin/reports/ledger`, `GET /api/v1/admin/reports/top-products`, `GET /api/v1/orders/reports/ledger` |
| `report:export_all` | `GLOBAL` | Aktif di Controller (OR) | Mengekspor laporan finansial global ke format binary XLSX / CSV (maks. 5.000 baris) | `POST /api/v1/admin/reports/vendors-summary/export`, `POST /api/v1/admin/reports/ledger/export`, `POST /api/v1/admin/reports/top-products/export` |
| `wallet:read_all` | `GLOBAL` | Aktif di Controller (OR) | Alternatif *permission* (tim Finance) untuk membaca laporan rekap vendor, ledger, dan top products | `GET /api/v1/admin/reports/vendors-summary`, `GET /api/v1/admin/reports/ledger`, `GET /api/v1/admin/reports/top-products`, `GET /api/v1/orders/reports/ledger` |
| `promotion:manage` | `GLOBAL` *(juga dimiliki preset Vendor Owner & Admin Toko di `tenant_permissions`!)* | Aktif di Controller (**P0 Cross-Portal Escalation**) | Membuat, memperbarui, dan menghapus voucher promo resmi platform | `POST /api/v1/vouchers` (+ alias `/admin/vouchers`), `PUT /api/v1/vouchers/:id` (+ alias), `DELETE /api/v1/vouchers/:id` (+ alias) — **Peringatan**: lihat Implementation Note di bawah |
| `setting:manage` | `GLOBAL` | Aktif di Controller | Membaca dan mengubah konfigurasi singleton `PlatformSettings` (komisi 2%, minimal withdraw, kuota staf/role/retensi) | `GET /api/v1/admin/settings`, `PUT /api/v1/admin/settings` |
| `order:read_all` | `GLOBAL` | **Seeded, belum dipasang di dekorator Controller** | Didefinisikan di `seed-user.ts` untuk baca pesanan global *read-only* | Dicek secara manual di `OrderController.getUserParentOrders` (L102) dan `ParentOrderService.getSubOrderById` (L2620), tetapi belum dipakai pada `@RequirePermissions` di `AdminOrderController` |
| `order:dispute_resolve` | `GLOBAL` | **Seeded, belum dipakai di Controller maupun Service** | Didefinisikan di `seed-user.ts` khusus untuk arbitrase sengketa | Belum dihubungkan ke `POST /api/v1/admin/orders/suborder/:id/dispute/mediate` (saat ini masih memakai `order:manage_all`) |

> [!WARNING] Implementation Note — Celah Cross-Portal Escalation (`promotion:manage` & `report:read`) & Permission Belum Terhubung
> 1. **P0 Cross-Portal Escalation pada `VoucherController` (`promotion:manage`)**: `POST/PUT/DELETE /api/v1/vouchers` (beserta seluruh alias `/api/v1/admin/vouchers` dan `/api/v1/orders/vouchers`) menggunakan `@RequirePermissions({ action: 'promotion:manage' })` tanpa `isTenantSpecific: true`. Karena `PermissionsGuard` (`src/core/guards/permissions.guard.ts:108-110`) melakukan fallback memindai `Object.values(user.tenant_permissions)` pada rute non-tenant, dan peran **`Vendor Owner` maupun `Admin Toko`** memiliki `promotion:manage` di `tenant_permissions`, **akun Vendor saat ini BISA lolos guard dan membuat/mengubah/menghapus voucher global platform!** Ini merupakan akar masalah P0 yang sama dengan `report:read` pada `/admin/reports/*` dan `promotion:manage` pada `/admin/banners*`.
> 2. **Cross-Portal Escalation pada `AdminReportController` (`report:read`)**: Pada `AdminReportController` (`src/modules/order/controller/admin.report.controller.ts`) dan `OrderController.getLedgerReports`, dekorator `@RequirePermissions` menyertakan `{ action: 'report:read' }` (tanpa `isTenantSpecific: true`) bersama `report:read_all` / `report:export_all` / `wallet:read_all`. Akibat fallback `PermissionsGuard:108-110`, pengguna **Vendor** yang memiliki `report:read` di salah satu tokonya juga dapat lolos *guard* ke endpoint `/admin/reports/*`. Lihat daftar *Security Backlog* pada [40-security/security-controls.md](./security-controls.md).
> 3. `order:read_all` dan `order:dispute_resolve` sudah ter-*seed* di `scripts/seed/seed-user.ts` (baris 1915 dan 1917), tetapi endpoint baca di `AdminOrderController` dan endpoint mediasi sengketa masih mengunci pada `order:manage_all`. Selain itu, nama *permission* pengaturan platform yang aktual adalah **`setting:manage`** (bukan `platform:manage`).

### Evaluasi Domain Super-Permission pada `PermissionsGuard`

Berdasarkan `src/core/guards/permissions.guard.ts` (baris 92–106), untuk rute **non-tenant** (`isTenantSpecific` bernilai `false` atau `undefined`):

1. Peran `SUPER_ADMIN` dan `ADMIN` (`isSuperAdminRole`) otomatis diizinkan mengakses seluruh rute non-tenant.
2. Pemilik *global permission* `<domain>:manage` atau `<domain>:manage_all` otomatis memenuhi aksi lain dalam domain yang sama (contoh: `order:manage_all` memenuhi `order:mark_paid`).

---

## 2. Tenant Permissions (Seller Center & Staf Toko)

Seluruh aksi operasional toko oleh pemilik (`Vendor Owner`) dan staf toko (`Admin Toko`, `Operasional Gudang`, `Layanan Pelanggan`, `Keuangan Toko`, maupun *custom role*) dikendalikan menggunakan **5 *Tenant Permissions*** di lingkup `OrderModule` yang bersumber dari klaim JWT `tenant_permissions[shopId]`.

| Tenant Permission | Deskripsi Bisnis | Preset Role Toko yang Memiliki (`seed-user.ts`) | Endpoint di `OrderModule` |
| --- | --- | --- | --- |
| `order:read` | Melihat daftar pesanan toko, ringkasan badge, ekspor pesanan toko, detail *sub-order*, dan statistik operasional dasbor | Vendor Owner, Vendor Staff, Admin Toko, Operasional Gudang, Layanan Pelanggan, Keuangan Toko | `GET /api/v1/shops/:shopId/orders`, `GET /api/v1/shops/:shopId/orders/summary`, `POST /api/v1/shops/:shopId/orders/export`, `GET /api/v1/shops/:shopId/dashboard/stats`, `GET /api/v1/orders/suborder/:id` |
| `order:process` | Memproses pesanan ke `PROCESSING` / `PACKED`, merespons komplain retur, dan mengonfirmasi penerimaan barang retur | Vendor Owner, Vendor Staff, Admin Toko, Operasional Gudang | `PUT /api/v1/orders/suborder/:id/status` (untuk status `PROCESSING` & `PACKED`), `POST /api/v1/orders/suborder/:id/dispute/respond`, `POST /api/v1/orders/suborder/:id/dispute/confirm-receipt` |
| `order:ship` | Mengubah status pesanan ke `SHIPPED` beserta pengisian nomor resi pengiriman | Vendor Owner, Vendor Staff, Admin Toko, Operasional Gudang | `PUT /api/v1/orders/suborder/:id/status` (wajib saat target status `SHIPPED`) |
| `order:cancel` | Membatalkan pesanan toko yang masih berstatus `PAID`, `PROCESSING`, atau `PACKED` | Vendor Owner, Admin Toko | `POST /api/v1/orders/suborder/:id/vendor-cancel` |
| `report:read` | Membuka nilai pendapatan (*revenue*) pada dasbor, grafik penjualan, laporan produk terlaris, kategori laporan, serta ekspor produk terlaris toko | Vendor Owner, Admin Toko, Keuangan Toko | `GET /api/v1/shops/:shopId/dashboard/sales-chart`, `GET /api/v1/shops/:shopId/reports/top-products`, `GET /api/v1/shops/:shopId/dashboard/top-products`, `GET /api/v1/shops/:shopId/reports/categories`, `POST /api/v1/shops/:shopId/reports/top-products/export`, `POST /api/v1/shops/:shopId/dashboard/top-products/export`, serta membuka angka revenue pada `GET /api/v1/shops/:shopId/dashboard/stats` |

> [!NOTE] Wildcard Tenant Permission
> Pada `PermissionsGuard` (baris 85–87), apabila `isTenantSpecific: true` aktif dan `shopId` terdeteksi dari `params.shopId`, `body.shopId`, atau header `x-shop-id`, maka kepemilikan `<domain>:manage` (misalnya `order:manage`) atau `shop:manage` di `tenant_permissions[shopId]` juga memenuhi izin aksi tersebut.

---

## 3. Pola Hybrid Guard pada `VendorSubOrderController`

Rute-rute pada `VendorOrderController` (`/api/v1/shops/:shopId/orders*`) memiliki `:shopId` langsung di URL, sehingga `PermissionsGuard` dapat mengekstrak `shopId` secara langsung dengan `{ isTenantSpecific: true }`.

Sebaliknya, rute-rute pada **`VendorSubOrderController`** (`src/modules/order/controller/vendor.order.controller.ts`, prefix `/api/v1/orders/suborder`) hanya menerima `:id` (`subOrderId`) di parameter URL dan **tidak** membawa `:shopId`. Oleh karena itu, `OrderModule` menerapkan **Hybrid Guard Pattern** 2 lapis:

```mermaid
sequenceDiagram
    autonumber
    actor Staff as Vendor Staff / Owner
    participant Guard as PermissionsGuard (Lapis 1)
    participant Ctrl as VendorSubOrderController
    participant Svc as ParentOrderService (Lapis 2)
    participant DB as PostgreSQL (sub_orders)
    participant UserC as USER_CONTRACT

    Staff->>Guard: PUT /api/v1/orders/suborder/:id/status (JWT)
    Note over Guard: isTenantSpecific: false<br/>Cek apakah user punya order:process / order:ship di minimal 1 toko atau global
    Guard-->>Ctrl: Lolos Pre-Filter
    Ctrl->>Svc: updateSubOrderStatus(id, status, trackingNumber, req.user)
    Svc->>DB: findUnique(subOrder.id) -> ambil subOrder.shopId
    Svc->>Svc: Cek user.tenant_permissions?.[subOrder.shopId]?.includes(requiredPerm)
    alt JWT tidak memuat klaim (token lama / stale)
        Svc->>UserC: validateUserPermissions(user.userId, [requiredPerm], subOrder.shopId)
        UserC-->>Svc: { is_authorized: boolean }
    end
    alt isGlobalAdmin || isShopOwner
        Svc->>DB: Update status subOrder
        Svc-->>Staff: 200 OK
    else Tidak berhak atas shopId tersebut
        Svc-->>Staff: 403 ForbiddenException
    end
```

Ringkasan detail implementasi di `ParentOrderService`:

1. **Lapis 1 (Controller Pre-Filter)**: `@RequirePermissions({ action: 'order:process', isTenantSpecific: false }, { action: 'order:ship', isTenantSpecific: false })` menolak pengguna yang sama sekali tidak punya kapabilitas operasional pesanan di toko mana pun.
2. **Lapis 2 (Service Ownership & Live Fallback)**:
   - `getSubOrderById` (baris 2618–2644): mengecek `isGlobalAdmin`, `user.tenant_permissions?.[subOrder.shopId]?.includes('order:read')`, atau `isBuyer`, lalu *fallback* ke `userContract.validateUserPermissions(user.userId, ['order:read'], subOrder.shopId)`.
   - `updateSubOrderStatus` (baris 2698–2728): menentukan `requiredPermission = status === 'SHIPPED' ? 'order:ship' : 'order:process'`, mengecek `tenant_permissions[subOrder.shopId]`, lalu *fallback* ke `userContract.validateUserPermissions`.
   - `vendorCancelSubOrder` (baris 2981–3003): mengecek `order:cancel` pada `tenant_permissions[subOrder.shopId]` dengan *fallback* `userContract.validateUserPermissions`.

> [!WARNING] Implementation Note — Ketidakkonsistenan Cek `user?.shopId` pada Metode Dispute
> Berbeda dari 3 metode di atas, metode sengketa **`getSubOrderDispute`** (baris 4607), **`respondSubOrderDispute`** (baris 4641), **`confirmSubOrderReturnReceived`** (baris 4779), dan **`DisputeMediaController.validateAccess`** (baris 38) masih memeriksa `const isSeller = subOrder.shopId === user?.shopId;` alih-alih mengecek `user.tenant_permissions?.[subOrder.shopId]` atau `userContract.validateUserPermissions`. Akibatnya, staf/pemilik multi-toko yang JWT-nya tidak memiliki properti top-level `user.shopId` yang cocok bisa menerima `403 Forbidden` saat merespons sengketa. Panduan perbaikan pola ini tersedia di [50-guides/protecting-an-order-endpoint.md](../50-guides/protecting-an-order-endpoint.md) dan [50-guides/common-pitfalls.md](../50-guides/common-pitfalls.md).

---

## 4. Revenue Masking di `VendorDashboardController`

Pada `GET /api/v1/shops/:shopId/dashboard/stats` (`src/modules/order/controller/vendor.dashboard.controller.ts`, baris 29–53), endpoint cukup dilindungi oleh `{ action: 'order:read', isTenantSpecific: true }` agar staf operasional gudang (`Operasional Gudang`) dan CS toko (`Layanan Pelanggan`) tetap bisa memantau antrean pesanan (`pendingOrders`, `processingOrders`, dsb.).

Namun, data finansial toko disembunyikan (*masked to zero*) di level controller apabila aktor bukan pemilik toko (`actor.isOwner`) dan tidak memiliki *permission* `report:read` untuk `shopId` tersebut:

```ts
const hasReportPerm =
  actor.isOwner ||
  (actor.tenantPermissions?.[shopId]?.includes('report:read') ?? false);

if (!hasReportPerm) {
  return {
    ...stats,
    todayRevenue: 0,
    todayGrossRevenue: 0,
    totalRevenue: 0,
    grossRevenue: 0,
    totalAdminFee: 0,
    escrowRevenue: 0,
  };
}
```

| Field Metrik Dasbor | Vendor Owner / Admin Toko / Keuangan Toko (`report:read`) | Operasional Gudang / Layanan Pelanggan (Tanpa `report:read`) |
| --- | --- | --- |
| Penghitung antrean pesanan (`totalOrders`, `pendingOrders`, `processingOrders`, dsb.) | Nilai aktual | Nilai aktual |
| `todayRevenue` & `todayGrossRevenue` | Nilai aktual | `0` (disamarkan) |
| `totalRevenue` & `grossRevenue` | Nilai aktual | `0` (disamarkan) |
| `totalAdminFee` & `escrowRevenue` | Nilai aktual | `0` (disamarkan) |
| Endpoint `/sales-chart`, `/reports/top-products`, `/reports/categories`, `/export` | `200 OK` | `403 Forbidden` (`INSUFFICIENT_PERMISSION`) |

---

## 5. Strict Portal Segregation (Anti-Conflict-of-Interest)

Mengacu pada `src/core/auth/portal-policy.ts` dan `src/core/guards/permissions.guard.ts` (baris 72–75), Larisin menerapkan kebijakan pemisahan portal secara ketat:

```ts
// src/core/guards/permissions.guard.ts (L72-75)
if (isTenantSpecific && isPlatformAdminOrStaff(effectiveRole, user.global_permissions)) {
  return false;
}
```

Artinya:

1. **Platform Admin & Staf Internal (`SUPER_ADMIN`, `ADMIN`, atau pengguna mana pun yang memiliki `global_permissions.length > 0`) DILARANG KERAS mengakses seluruh endpoint tenant `/api/v1/shops/:shopId/*`** di `VendorOrderController` dan `VendorDashboardController`. Permintaan akan langsung ditolak dengan `403 Forbidden` (`INSUFFICIENT_PERMISSION`), bahkan oleh `SUPER_ADMIN` sekalipun.
2. Untuk mengaudit atau mengelola pesanan lintas toko, Admin Platform wajib menggunakan jalur terpisah:
   - `GET /api/v1/admin/orders` & `GET /api/v1/admin/orders/:id`
   - `GET /api/v1/admin/dashboard/*`
   - `GET /api/v1/admin/reports/*` & `POST /api/v1/admin/reports/*/export`
   - `POST /api/v1/admin/orders/suborder/:id/dispute/mediate`
3. Sebaliknya, akun `CUSTOMER`, `VENDOR`, `VENDOR_OWNER`, dan `VENDOR_STAFF` tidak memiliki `global_permissions`, sehingga secara rancangan tidak dapat mengakses rute global khusus platform (`order:manage_all`, `setting:manage`, `dashboard:read`, `order:mark_paid`). **Pengecualian bug P0 di kode aktual**: karena `PermissionsGuard` (baris 108–110) memindai `tenant_permissions` pada rute non-tenant, akun `Vendor Owner` / `Admin Toko` yang memegang `promotion:manage` atau `report:read` di `tenant_permissions` **saat ini masih dapat lolos guard** pada `POST/PUT/DELETE /api/v1/vouchers` (`/admin/vouchers`) dan `/api/v1/admin/reports/*` (selaras dengan celah P0 pada `/admin/banners*`).

## Referensi Terkait

- [40-security/security-controls.md](./security-controls.md) — Rate limiting, verifikasi finansial server-side, dan daftar *Security Backlog*.
- [50-guides/protecting-an-order-endpoint.md](../50-guides/protecting-an-order-endpoint.md) — Resep kode proteksi endpoint untuk Buyer, Vendor Tenant, Hybrid SubOrder, dan Admin.
- [30-api-reference/README.md](../30-api-reference/README.md) — Daftar lengkap 12 controller dan seluruh endpoint `OrderModule`.
