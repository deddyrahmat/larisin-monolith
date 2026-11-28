---
title: "Histori 2026-09 & 2026-11: Redesain RBAC Vendor, 5 Preset Role & Kebijakan Strict Portal Segregation"
module: vendor-module
doc_type: history
status: archived
owner: "@security-team"
last_reviewed: 2026-11-24
source_of_truth:
  - src/core/guards/permissions.guard.ts
  - src/core/auth/portal-policy.ts
  - src/modules/vendor/domain/vendor-preset-roles.ts
  - src/modules/vendor/controller/vendor.controller.ts
  - src/modules/vendor/controller/admin-vendor.controller.ts
  - src/modules/vendor/controller/wallet.controller.ts
  - src/modules/vendor/controller/withdrawal.controller.ts
  - src/modules/vendor/controller/admin.withdrawal.controller.ts
  - src/modules/vendor/controller/bank-account.controller.ts
  - src/modules/vendor/controller/vendor-staff.controller.ts
  - src/modules/vendor/guards/shop-ownership.guard.ts
---

# Histori 2026-09 & 2026-11: Redesain RBAC Vendor, 5 Preset Role & Kebijakan Strict Portal Segregation

> **Tanggal Inisiatif**: 30 September 2026 (Audit & Redesain RBAC) dan 13 November 2026 (Strict Portal Segregation) | **Status**: Resolved  
> **Sumber Arsip Legacy**: `docs/rbac-redesign/01-audit-temuan.md`, `docs/rbac-redesign/03-impact-analysis.md`, `docs/vendor-module/06-vendor-staff-and-audit-flow.md`  
> **Living Documentation Terkait**: [Katalog Permission Vendor](../40-security/permission-catalog.md), [Kontrol Keamanan](../40-security/security-controls.md), [ADR-0005](../90-decisions/ADR-0005-multi-tenant-staff-subaccounts-and-pg-audit-logs.md)

---

## 1. Temuan Audit RBAC (30 September 2026)

Audit menyeluruh terhadap seluruh controller dan `scripts/seed/seed-user.ts` mengungkap tiga cacat kritis yang langsung memengaruhi `VendorModule`:

1. **`PermissionsGuard` Non-Aktif (Bypass 100%)**:
   - `src/core/guards/permissions.guard.ts` sebelumnya hanya berisi `canActivate() { return true; }` sehingga seluruh dekorator `@RequirePermissions(...)` di 12 controller tidak pernah ditegakkan.
2. **Massive Permission Naming Mismatch**:
   - Dari 28 string permission unik di codebase, 14 tidak terdaftar di seed (`seed-user.ts`), menyebabkan kegagalan `403 Forbidden` massal begitu guard diaktifkan.
3. **Role Staf Terlalu Kasar**:
   - Sebelumnya hanya ada 2 role tenant (`Vendor Owner` dan `Vendor Staff` dengan 2 izin baca) tanpa pemisahan operasional gudang, CS, admin katalog, dan keuangan.

### Matriks Standardisasi Rename Permission Vendor

| File Controller / Service | Permission Legacy (Dihapus) | Permission Kanonik Baru (Aktif) | Scope |
|---|---|---|---|
| `admin-vendor.controller.ts` | `shop:read` | `vendor:read` | Global (Admin) |
| `vendor.controller.ts` (`PUT /:shopId/approve`) | `shop:approve` | `vendor:approve` | Global (Admin) |
| `vendor.controller.ts` (`PUT /:shopId/verify`) | `shop:verify` | `vendor:verify` | Global (Admin) |
| `vendor.controller.ts` (`DELETE /:shopId`) | `shop:delete` | `vendor:delete` | Global (Admin) |
| `vendor.controller.ts` (`PATCH /:shopId`) | `vendor:update` | `shop:update` | Tenant (Vendor) |
| `vendor.controller.ts` (`POST /:shopId/couriers`) | `courier:manage` | `shop:courier:manage` | Tenant (Vendor) |
| `wallet.controller.ts` (manual admin check) | `shop:approve` | `vendor:approve` | Global (Admin) |
| `withdrawal.controller.ts` (`POST /`, `POST /otp/send`) | `wallet:withdraw` | `wallet:withdrawal:request` | Tenant (Vendor) |
| `withdrawal.controller.ts` & `admin.withdrawal.controller.ts` | `wallet:withdraw_approve` / `withdrawal:approve` | `wallet:withdrawal:approve` | Global (Admin) |
| `bank-account.controller.ts` (mutasi rekening) | *(baru)* | `wallet:bank:manage` | Tenant (Eksklusif Owner) |
| `vendor-staff.controller.ts` (staf & peran kustom) | `staff:read` | `shop:read` & `staff:manage` | Tenant (Vendor) |

---

## 2. Peluncuran 5 Preset Role Vendor & Custom Roles Terisolasi

Sebagai bagian dari implementasi sub-akun pegawai (`src/modules/vendor/domain/vendor-preset-roles.ts` dan `VendorStaffService`), sistem memperkenalkan **5 preset role vendor**:

1. **Vendor Owner** (19 izin penuh, termasuk 2 izin *System-Guarded*: `wallet:bank:manage` dan `staff:manage`).
2. **Admin Toko** (15 izin operasional: produk, promosi, order, chat, profil, kurir, laporan).
3. **Operasional Gudang** (6 izin logistik & stok: `shop:read`, `product:read`, `product:update`, `order:read`, `order:process`, `order:ship`).
4. **Layanan Pelanggan** (5 izin CS: `shop:read`, `product:read`, `order:read`, `chat:read`, `chat:reply`).
5. **Keuangan Toko** (5 izin finansial: `shop:read`, `order:read`, `wallet:read`, `wallet:withdrawal:request`, `report:read`).

Pemilik toko juga diberikan fitur **Peran Kustom Multi-Tenant** yang dibatasi ketat pada **17 izin whitelist** (memblokir `wallet:bank:manage`, `staff:manage`, dan seluruh izin global admin).

---

## 3. Kebijakan Strict Portal Segregation (13 November 2026)

Menindaklanjuti pembelajaran insiden kepemilikan toko oleh `usr_admin_001` (2026-10-03) dan standar kepatuhan *anti-conflict-of-interest* Shopee 2026, seluruh modul mengadopsi `isPlatformAdminOrStaff()` dari `src/core/auth/portal-policy.ts`:

- **Titik Penegakan di Vendor Module**:
  1. `VendorService.registerShop()`, `getMyOnboarding()`, `getShopByUserId()` → melempar `403 SELLER_CENTER_NOT_ELIGIBLE`.
  2. `VendorStaffService.getShopContext()`, `acceptInvitation()` → melempar `403 SELLER_CENTER_NOT_ELIGIBLE`; `inviteStaff()` menolak mengundang akun Admin/Staf Platform dengan `403 FORBIDDEN`.
  3. `ShopOwnershipGuard` → menolak akses endpoint tenant oleh Admin/Staf Platform dengan `403 SHOP_ACCESS_DENIED`.
  4. `MediaController` (`vendor-onboarding-*`) & `VendorMediaController` → menolak upload berkas onboarding oleh Admin/Staf Platform dengan `403 SELLER_CENTER_NOT_ELIGIBLE`.
- **Dampak UI**: Portal Switcher antara Admin Panel dan Seller Center dihapus total bagi akun Platform Admin/Staf.

---

## 4. Catatan Audit Sisa Endpoint Tanpa `@RequirePermissions`

Meskipun `PermissionsGuard` kini aktif penuh di seluruh aplikasi, verifikasi kode saat ini mencatat 3 titik yang belum memasang dekorator `@RequirePermissions`:

- `AdminBankAccountController` (`src/modules/vendor/controller/admin.bank-account.controller.ts`) — belum memasang `JwtAuthGuard` maupun `PermissionsGuard`.
- `WithdrawalController.getWithdrawal()` (`GET /wallets/withdrawals/:withdrawalId`) dan `WithdrawalController.cancelWithdrawal()` (`PUT /wallets/withdrawals/:withdrawalId/cancel`) — memakai `JwtAuthGuard` tanpa `@RequirePermissions` (`cancelWithdrawal` tetap memeriksa kepemilikan `shop.userId === userId`).
- `ProductStockController.updateStock()` (`POST /vendor/products/:productId/stock`) — hanya memakai `JwtAuthGuard` tanpa `PermissionsGuard` (`product:update`).
