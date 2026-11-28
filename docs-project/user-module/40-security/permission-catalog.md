---
title: Katalog Taksonomi Permission & Tata Kelola RBAC
module: user-module
doc_type: reference
status: stable
owner: "@security-team"
last_reviewed: 2026-11-28
source_of_truth:
  - scripts/seed/seed-user.ts
  - src/core/guards/permissions.guard.ts
  - src/core/auth/portal-policy.ts
  - src/modules/user/service/roles.service.ts
  - src/modules/user/contract/user-contract.impl.ts
  - src/modules/vendor/domain/vendor-preset-roles.ts
  - src/modules/vendor/service/vendor-staff.service.ts
---

# Katalog Taksonomi Permission & Tata Kelola RBAC

Dokumen ini merupakan referensi otoritatif (*Single Source of Truth*) untuk seluruh *permission string*, matriks peran bawaan (*System Roles*), tata kelola peran kustom multi-tenant, serta kebijakan *Strict Portal Segregation* pada Larisin Monolith. Seluruh isi dokumen ini disinkronkan 100% dengan skrip seeding `scripts/seed/seed-user.ts` dan implementasi guard di `src/`.

## 1. Konvensi Penamaan & Evaluasi Super-Permission

Larisin menggunakan taksonomi permission terstruktur agar pemisahan antara operasi platform global (Admin Panel) dan operasi toko spesifik (Seller Center) dapat diaudit dengan mudah:

```text
# Pola 2-segmen (standar CRUD / aksi domain)
<resource>:<action>

# Pola 3-segmen (sub-resource sensitif / workflow bertingkat)
<resource>:<sub_resource>:<action>

# Pola platform-wide global (sufiks _all untuk membedakan dari scope tenant)
<resource>:<action>_all
```

Aturan utama yang wajib dipatuhi:

- **Format karakter**: huruf kecil seluruhnya (*lowercase*), gunakan titik dua (`:`) sebagai pemisah segmen dan garis bawah (`_`) hanya untuk kata majemuk dalam satu segmen (misalnya `read_all`, `manage_all`, `dispute_resolve`, `mark_paid`, `export_all`).
- **Ringkasan Master Seed**: terdapat **56 permission unik** yang di-seed oleh `scripts/seed/seed-user.ts` — terdiri dari **39 Global Permissions** dan **19 Tenant Permissions**, dengan **2 permission overlap** (`promotion:manage` dan `report:read`) yang dipakai baik di level platform maupun level toko.
- **Domain Super-Permission (`PermissionsGuard`)**:
  - Di level **Global**, memiliki `<domain>:manage` atau `<domain>:manage_all` otomatis memenuhi aksi spesifik di domain yang sama (contoh: `user:manage` memenuhi `user:read`, `user:create`, `user:update`, `user:delete`; `order:manage_all` memenuhi `order:read_all`).
  - Di level **Tenant** (`isTenantSpecific: true`), memiliki `<domain>:manage` (contoh: `promotion:manage`, `staff:manage`) atau super-permission tingkat toko `shop:manage` otomatis memenuhi aksi di domain/toko tersebut pada `shopId` yang cocok.

> [!WARNING] Catatan Overlap, Deskripsi Seed & P0 Security Gap Langkah 5
> Karena kolom `permissions.name` bersifat `@unique` di PostgreSQL dan `scripts/seed/seed-user.ts` mengeksekusi `upsert` secara berurutan (`[...globalPermissions, ...tenantPermissions]`), dua permission yang overlap (`promotion:manage` dan `report:read`) akan menyimpan deskripsi versi tenant pada tabel `permissions` setelah seeding selesai.
>
> **Penting (Perilaku Aktual Runtime vs Desain)**: Secara desain, klaim JWT memisahkan `global_permissions` dan `tenant_permissions[shopId]`. Namun pada implementasi runtime aktual `PermissionsGuard` (`src/core/guards/permissions.guard.ts:108-110`), **Langkah 5 (Any-Tenant Fallback)** tetap menelusuri `Object.values(tenantPermissions)` bahkan pada rute admin global non-tenant. Akibatnya, `Vendor Owner` atau `Admin Toko` yang memegang `promotion:manage` atau `report:read` di tokonya saat ini dapat lolos guard pada rute admin global (`/api/v1/admin/banners*`, `/api/v1/vouchers*`, `/api/v1/admin/reports/*`) — sebuah **P0 security gap** yang dilacak di [security-controls.md](./security-controls.md).

## 2. Katalog Global Permissions (39 Izin Platform)

Global permissions dikaitkan pada peran bertipe `RoleType.GLOBAL` (`tenantId: null`) dan disuntikkan ke klaim JWT `global_permissions`. Izin ini eksklusif untuk Admin & Staf internal platform di Admin Panel.

| Domain | Permission String | Deskripsi Resmi (`seed-user.ts`) | Catatan Evaluasi |
| :--- | :--- | :--- | :--- |
| **User** | `user:read` | Read platform users | Baca daftar & detail akun pengguna |
| | `user:create` | Create platform users | Buat pengguna / staf internal platform |
| | `user:update` | Update platform users | Ubah profil, status aktif, atau role user |
| | `user:delete` | Delete or suspend platform users | Soft-delete (`deletedAt`) atau nonaktifkan user |
| | `user:manage` | Manage all platform users | Super-permission domain `user` |
| **Role** | `role:read` | Read roles and permissions | Baca daftar peran & katalog permission |
| | `role:create` | Create roles | Buat peran baru (global/tenant) |
| | `role:update` | Update roles | Ubah susunan permission peran non-sistem |
| | `role:delete` | Delete roles | Hapus peran non-sistem |
| | `role:manage` | Manage all roles and permissions | Super-permission domain `role` |
| **Vendor** | `vendor:read` | Read all platform vendors | Baca daftar seluruh toko & status KYC |
| | `vendor:approve` | Approve vendor registrations | Setujui pengajuan pendaftaran toko baru |
| | `vendor:verify` | Verify vendor documents | Verifikasi dokumen KYC & legalitas merchant |
| | `vendor:suspend` | Suspend platform vendors | Bekukan operasional toko pelanggar kebijakan |
| | `vendor:delete` | Delete platform vendors | Hapus / arsipkan entitas vendor |
| **Order** | `order:read_all` | Read all platform orders | Baca pesanan lintas seluruh toko |
| | `order:manage_all` | Manage all platform orders | Super-permission global domain `order` |
| | `order:dispute_resolve` | Resolve order disputes | Keputusan resolusi sengketa pembeli vs penjual |
| | `order:mark_paid` | Reconcile payment status to paid | Rekonsiliasi manual status pembayaran lunas |
| **Payment** | `payment:read` | Read platform payments | Baca transaksi pembayaran & log webhook |
| | `payment:refund` | Process payment refunds | Proses pengembalian dana ke pembeli |
| **Product** | `product:read_all` | Read all platform products | Moderasi & baca katalog produk seluruh toko |
| | `product:manage_all` | Manage all platform products | Super-permission global domain `product` |
| **Category** | `category:read` | Read product categories | Baca hierarki kategori katalog global |
| | `category:manage` | Manage product categories | Super-permission CRUD kategori katalog |
| **Promotion** | `promotion:read` | Read platform promotions | Baca kampanye voucher & promo platform |
| | `promotion:manage` | Manage platform promotions | Overlap dengan tenant; super-permission `promotion` |
| **Wallet** | `wallet:read_all` | Read all platform wallets | Audit saldo & mutasi dompet seluruh toko |
| | `wallet:withdrawal:approve` | Approve vendor withdrawals | Persetujuan pencairan dana merchant (3-segmen) |
| **Setting** | `setting:manage` | Manage platform settings | Ubah `PlatformSettings` (kuota staf, fee, dll.) |
| **Dashboard** | `dashboard:read` | Read platform dashboard data | Baca metrik GMV & ringkasan Admin Panel |
| **Blog** | `blog:read_all` | Read all blog articles in admin | Baca seluruh artikel (draft/published) di Admin |
| | `blog:create` | Create blog articles | Buat artikel editorial baru |
| | `blog:update` | Update blog articles | Sunting konten & metadata artikel |
| | `blog:delete` | Delete blog articles | Hapus artikel blog |
| | `blog:manage` | Manage all blog content | Super-permission domain `blog` |
| **Report** | `report:read` | Read platform reports | Overlap dengan tenant; laporan dasar |
| | `report:read_all` | Read all platform reports and vendor financial summaries | Ringkasan finansial & laporan seluruh vendor |
| | `report:export_all` | Export platform reports and financial audit data | Ekspor CSV/Excel laporan & audit finansial |

## 3. Katalog Tenant Permissions (19 Izin Toko / Merchant)

Tenant permissions dikaitkan pada peran bertipe `RoleType.TENANT` (`user_roles.tenantId = shopId`) dan disuntikkan ke klaim JWT `tenant_permissions[shopId]`. Setiap endpoint Seller Center wajib menandai `@RequirePermissions({ action: '...', isTenantSpecific: true })`.

| Domain | Permission String | Deskripsi Resmi (`seed-user.ts`) | Boleh di Custom Role Toko? |
| :--- | :--- | :--- | :--- |
| **Shop** | `shop:read` | Read shop details and statistics | Ya |
| | `shop:update` | Update shop profile | Ya |
| | `shop:courier:manage` | Manage shop couriers | Ya |
| **Product** | `product:read` | Read shop products | Ya |
| | `product:create` | Create shop products | Ya |
| | `product:update` | Update shop products | Ya |
| | `product:delete` | Delete shop products | Ya |
| **Order** | `order:read` | Read shop orders | Ya |
| | `order:process` | Process pending shop orders | Ya |
| | `order:ship` | Ship shop orders with tracking information | Ya |
| | `order:cancel` | Cancel eligible shop orders | Ya |
| **Wallet** | `wallet:read` | Read shop wallet | Ya |
| | `wallet:bank:manage` | Manage shop bank accounts with OTP verification | **Tidak (Owner-Only, System-Guarded)** |
| | `wallet:withdrawal:request` | Request a shop withdrawal | Ya |
| **Promotion** | `promotion:manage` | Manage shop promotions and product discounts | Ya *(overlap global)* |
| **Chat** | `chat:read` | Read customer chat messages and conversations | Ya |
| | `chat:reply` | Reply to customer chat messages | Ya |
| **Report** | `report:read` | Read shop reports | Ya *(overlap global)* |
| **Staff** | `staff:manage` | Manage shop staff | **Tidak (Owner-Only, System-Guarded)** |

> [!TIP] Kategori Filter di `RolesService.findAllPermissions`
> Endpoint `GET /api/v1/permissions?category=...` memetakan kategori dari prefix sebelum tanda `:` (contoh: `wallet:bank:manage` berkategori `wallet`). Khusus filter `category=vendor` atau `category=shop` menggabungkan prefix `vendor:` dan `shop:`, sedangkan `category=system` menggabungkan prefix `manage_` dan `setting:`.

## 4. Matriks Default Role-to-Permission (8 System Roles)

Seluruh 8 peran sistem di bawah ini dibuat otomatis oleh `scripts/seed/seed-user.ts` dengan flag `isSystem: true` sehingga tidak dapat diubah atau dihapus lewat API.

### 4.1 Peran Global (2 System Roles)

| System Role | `RoleType` | Jumlah Izin | Cakupan Akses |
| :--- | :--- | :--- | :--- |
| **Super Admin** | `GLOBAL` | 39 | Seluruh 39 Global Permissions (bagian 2). Akses penuh Admin Panel; **diblokir total** dari seluruh rute `isTenantSpecific: true` (Strict Portal Segregation). |
| **Customer** | `GLOBAL` | 0 | Baseline pembeli B2C. Mengakses rute yang hanya dijaga `JwtAuthGuard` (profil, alamat, wishlist, keranjang, pesanan pribadi) dengan validasi kepemilikan (*anti-IDOR*). |

### 4.2 Peran Tenant / Toko (6 System Roles)

| Permission Tenant | Vendor Owner (19) | Admin Toko (15) | Vendor Staff (7) | Operasional Gudang (6) | Layanan Pelanggan (5) | Keuangan Toko (5) |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| `shop:read` | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| `shop:update` | ✅ | ✅ | — | — | — | — |
| `shop:courier:manage` | ✅ | ✅ | — | — | — | — |
| `product:read` | ✅ | ✅ | ✅ | ✅ | ✅ | — |
| `product:create` | ✅ | ✅ | ✅ | — | — | — |
| `product:update` | ✅ | ✅ | ✅ | ✅ | — | — |
| `product:delete` | ✅ | ✅ | — | — | — | — |
| `order:read` | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| `order:process` | ✅ | ✅ | ✅ | ✅ | — | — |
| `order:ship` | ✅ | ✅ | ✅ | ✅ | — | — |
| `order:cancel` | ✅ | ✅ | — | — | — | — |
| `wallet:read` | ✅ | — | — | — | — | ✅ |
| `wallet:bank:manage` | ✅ *(OTP)* | — | — | — | — | — |
| `wallet:withdrawal:request` | ✅ | — | — | — | — | ✅ |
| `promotion:manage` | ✅ | ✅ | — | — | — | — |
| `chat:read` | ✅ | ✅ | — | — | ✅ | — |
| `chat:reply` | ✅ | ✅ | — | — | ✅ | — |
| `report:read` | ✅ | ✅ | — | — | — | ✅ |
| `staff:manage` | ✅ | — | — | — | — | — |

> [!NOTE] Peran `Vendor Staff` vs 4 Preset Operasional
> Peran `Vendor Staff` merupakan preset kompatibilitas dasar (7 izin) yang tetap di-seed di database, sedangkan antarmuka Seller Center modern (`VENDOR_PRESET_ROLES` di `src/modules/vendor/domain/vendor-preset-roles.ts`) menyajikan **4 preset staf siap pakai** (`Admin Toko`, `Operasional Gudang`, `Layanan Pelanggan`, `Keuangan Toko`) di samping peran `Vendor Owner`.

## 5. Tata Kelola Peran Kustom Multi-Tenant (Custom Role Governance)

Merchant berskala menengah–besar dapat membuat peran kustom khusus toko melalui Seller Center (`POST /api/v1/vendors/:shopId/roles`) dengan 4 pilar keamanan berikut:

1. **Isolasi Ruang Nama & Tenant (*Strict Namespace Isolation*)**:
   - Setiap peran kustom disimpan dengan `type: 'TENANT'`, `isSystem: false`, dan `tenantId: shopId`.
   - Pengecekan duplikasi nama di `UserContractImpl.createTenantCustomRole()` dan `updateTenantCustomRole()` hanya dilakukan pada `{ type: 'TENANT', tenantId: shopId }`.
   - Peran staf internal platform (`type: 'GLOBAL', tenantId: null`, misalnya peran Admin Panel bernama `"Marketing"` atau `"Customer Care"`) **tidak memblokir** toko untuk membuat peran kustom dengan nama yang sama. Demikian pula Toko A tidak memengaruhi ruang nama Toko B.
2. **Proteksi Nama Peran Sistem (*Reserved System Roles*)**:
   - `UserContractImpl` (`SYSTEM_RESERVED_ROLE_NAMES`) memblokir 8 nama peran sistem dengan `409 CONFLICT`: `Vendor Owner`, `Vendor Staff`, `Admin Toko`, `Operasional Gudang`, `Layanan Pelanggan`, `Keuangan Toko`, `Super Admin`, `Customer`.
   - `VendorStaffService` menambahkan proteksi lapis awal (`400 BAD_REQUEST`) yang juga memblokir nama `Admin` secara case-insensitive.
3. **System-Guarded Permissions (Whitelist 17 Izin)**:
   - `VendorStaffService` memvalidasi setiap array `permissions` terhadap whitelist `ALLOWED_VENDOR_PERMISSIONS` (17 izin tenant operasional).
   - Izin kedaulatan pemilik toko **`wallet:bank:manage`** (rekening bank pencairan dana, wajib Step-Up OTP) dan **`staff:manage`** (rekrut/pecat staf & kelola peran), serta seluruh 39 izin global platform **dilarang keras** dimasukkan ke peran kustom (`400 BAD_REQUEST`).
4. **Kuota, Sinkronisasi Cascade & Siklus JWT**:
   - Kuota default adalah **5 peran kustom per toko** (`PlatformSettings.maxCustomRolesPerShop`), dapat di-override per toko melalui `Shop.maxCustomRolesQuota`.
   - Perubahan nama peran kustom melakukan sinkronisasi cascade pada `shop_members.roleNameSnapshot` dan tercatat pada `shop_activity_logs` (kategori `STAFF`).
   - Karena izin disimpan di Access Token JWT berumur 15 menit, perubahan izin pada peran kustom langsung berlaku saat refresh token berikutnya (maksimal 15 menit) atau segera setelah staf melakukan refresh sesi/login ulang.

## 6. Strict Portal Segregation & Urutan Evaluasi `PermissionsGuard`

Sesuai kebijakan anti-konflik-kepentingan (*Anti-Conflict-of-Interest*) di `src/core/auth/portal-policy.ts`, akun **Admin/Staf Platform** dipisahkan secara ketat dari akun **Merchant/Seller**:

- `isPlatformAdminOrStaff(primaryRole, globalPermissions)` mengembalikan `true` jika `primaryRole` tidak termasuk `NON_PLATFORM_ROLES` (`CUSTOMER`, `VENDOR`, `VENDOR_OWNER`, `VENDOR_STAFF`, `USER`, `GUEST`, `''`) **ATAU** jika user memiliki minimal satu item pada `global_permissions`.
- Penegakan berlaku di **3 titik**:
  1. `PermissionsGuard`: menolak `403 INSUFFICIENT_PERMISSION` jika Admin/Staf Platform (termasuk `SUPER_ADMIN`) memanggil rute `isTenantSpecific: true`.
  2. `RolesService.assignRoleToUser` & `UserContractImpl.assignTenantRole`: menolak pemberian peran tenant kepada Admin/Staf Platform dan sebaliknya menolak pemberian peran global non-Customer kepada pengguna yang memiliki peran tenant.
  3. `AuthService.ssoHandoff` & `ssoExchange`: menolak `403 SELLER_CENTER_NOT_ELIGIBLE` jika Admin/Staf Platform mencoba masuk ke Seller Center.

```mermaid
flowchart TD
    A["Request masuk ke PermissionsGuard"] --> B{"Ada metadata @RequirePermissions?"}
    B -- "Tidak" --> ALLOW["Izinkan Akses (true)"]
    B -- "Ya" --> C{"request.user ada?"}
    C -- "Tidak" --> DENY_AUTH["Tolak 403 FORBIDDEN"]
    C -- "Ya" --> D{"Langkah 1: isTenantSpecific && isPlatformAdminOrStaff?"}
    D -- "Ya (Strict Portal Segregation)" --> DENY_PERM["Tolak 403 INSUFFICIENT_PERMISSION"]
    D -- "Tidak" --> E{"Langkah 2: isTenantSpecific && shopId ditemukan?"}
    E -- "Ya" --> F{"tenant_permissions[shopId] memuat action / domain:manage / shop:manage?"}
    F -- "Ya" --> ALLOW
    F -- "Tidak" --> DENY_PERM
    E -- "Tidak" --> G{"Langkah 3: isSuperAdminRole (SUPER_ADMIN / ADMIN)?"}
    G -- "Ya" --> ALLOW
    G -- "Tidak" --> H{"Langkah 4: global_permissions memuat action / domain:manage / domain:manage_all?"}
    H -- "Ya" --> ALLOW
    H -- "Tidak" --> I{"Langkah 5: Salah satu tenant_permissions memuat action / domain:manage?"}
    I -- "Ya" --> ALLOW
    I -- "Tidak" --> DENY_PERM
```

Urutan resolusi `shopId` pada Langkah 2 (`extractShopId`, `src/core/guards/permissions.guard.ts:113-121`) **hanya** memeriksa: `request.params.shopId` → `request.body.shopId` → header `x-shop-id` (`request.query.shopId` dan header `x-tenant-id` **tidak** diperiksa). Jika endpoint mencantumkan beberapa requirement (`@RequirePermissions(reqA, reqB)`), `PermissionsGuard` menggunakan logika **OR** (`requirements.some(...)`).

> [!WARNING] Implementation Note — Perilaku Aktual Langkah 5 & Raw Exceptions
> 1. **Fallback Any-Tenant Tanpa Fail-Closed (`permissions.guard.ts:80-90,108-110`)**: Apabila rute dengan `isTenantSpecific: true` dipanggil tanpa `shopId` (atau dikirim via `query.shopId`/`x-tenant-id`), guard **tidak fail-closed** melainkan jatuh ke Langkah 5 (`Object.values(tenantPermissions)`). Selain itu, karena Langkah 5 juga tereksekusi pada rute admin global non-tenant, permission overlap (`promotion:manage` dan `report:read`) membuat `Vendor Owner` / `Admin Toko` dapat lolos guard pada `/api/v1/admin/banners*`, `/api/v1/vouchers*`, dan `/api/v1/admin/reports/*` (**P0 security gap** yang dilacak di [security-controls.md](./security-controls.md)).
> 2. **Raw NestJS Exceptions di `RolesService`**: Beberapa error di `src/modules/user/service/roles.service.ts` (`createRole`, `updateRolePermissions`, `assignRoleToUser`) saat ini masih melempar `BadRequestException` dan `NotFoundException` bawaan NestJS alih-alih `BadRequestAppException` / `NotFoundAppException`. `GlobalExceptionFilter` tetap membungkusnya ke error envelope standar, namun nilai `error.code` jatuh ke fallback HTTP status (`VALIDATION_ERROR` atau `NOT_FOUND`) alih-alih kode domain spesifik seperti `ROLE_NOT_FOUND`.

## Referensi Terkait

- [Arsitektur Otorisasi RBAC & Hybrid Claims](../20-business-flows/rbac-authorization.md)
- [Panduan Mengamankan Endpoint (Guard & Decorator)](../50-guides/protecting-an-endpoint.md)
- [Panduan Menambahkan Permission Baru](../50-guides/adding-a-new-permission.md)
- [Referensi API Roles & Permissions](../30-api-reference/roles-and-permissions.md)
- [Platform Security Controls & Backlog](../../platform-core/40-security/security-controls.md)
- [Rate Limiting & Cyber Defense](../../platform-core/40-security/rate-limiting-and-cyber-defense.md)
