---
title: Katalog Permission & Tata Kelola RBAC Vendor
module: vendor-module
doc_type: reference
status: stable
owner: "@vendor-engineering"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/vendor/domain/vendor-preset-roles.ts
  - src/modules/vendor/service/vendor-staff.service.ts
  - src/modules/vendor/guards/shop-ownership.guard.ts
  - src/core/guards/permissions.guard.ts
  - src/core/auth/portal-policy.ts
  - src/modules/user/contract/user-contract.impl.ts
  - src/modules/order/service/settings.service.ts
  - scripts/seed/seed-user.ts
---

# Katalog Permission & Tata Kelola RBAC Vendor

Dokumen ini merupakan referensi otoritatif (*Single Source of Truth*) untuk seluruh *permission string* yang dipakai oleh `VendorModule`, matriks **5 Peran Bawaan Toko (*Preset Vendor Roles*)**, aturan tata kelola **Peran Kustom Multi-Tenant (*Custom Role Governance*)**, serta mekanisme interaksi antara `ShopOwnershipGuard`, `PermissionsGuard`, dan kebijakan **Strict Portal Segregation**.

Untuk referensi taksonomi RBAC lintas seluruh modul platform, lihat pula [Katalog Taksonomi Permission (User Module)](../../user-module/40-security/permission-catalog.md).

## 1. Global Vendor & Wallet Admin Permissions

*Permission* bertipe `GLOBAL` hanya boleh dimiliki oleh akun **Admin / Staf Internal Platform** (seperti `Super Admin`, operasional KYC, atau tim Finance) yang beroperasi di Admin Panel. Seluruh definisi berikut diverifikasi dari `scripts/seed/seed-user.ts`.

| Permission | Scope | Deskripsi Bisnis | Contoh Endpoint yang Dilindungi |
| --- | --- | --- | --- |
| `vendor:read` | `GLOBAL` | Membaca daftar seluruh toko beserta ringkasan status KYC dan dompet | `GET /api/v1/admin/shops` |
| `vendor:approve` | `GLOBAL` | Menyetujui status toko (`ACTIVE_VERIFIED`) atau mensuspensi toko (`SUSPENDED`) | `PUT /api/v1/vendors/:shopId/approve` |
| `vendor:verify` | `GLOBAL` | Memverifikasi atau menolak berkas KYC (`KTP`/`NPWP`) toko | `PUT /api/v1/vendors/:shopId/verify` |
| `vendor:suspend` | `GLOBAL` | Mensuspensi operasional toko yang melanggar kebijakan platform | Disediakan untuk alur moderasi toko admin |
| `vendor:delete` | `GLOBAL` | Menghapus entitas toko dari platform secara permanen | `DELETE /api/v1/vendors/:shopId` |
| `wallet:read_all` | `GLOBAL` | Membaca seluruh saldo dan mutasi dompet penjual di platform | Akses audit keuangan lintas toko (Admin Finance) |
| `wallet:withdrawal:approve` | `GLOBAL` | Melihat antrean penarikan tertunda, menyetujui (`approve` / `approve-all`), atau menolak (`reject`) penarikan dana | `GET /api/v1/admin/withdrawals`, `PUT /api/v1/admin/withdrawals/:id/approve`, `PUT /api/v1/admin/withdrawals/:id/reject`, `PUT /api/v1/admin/withdrawals/approve-all`, `GET /api/v1/wallets/withdrawals/admin/pending`, `PUT /api/v1/wallets/withdrawals/:withdrawalId/approve` |

> [!NOTE] Evaluasi Domain Super-Permission pada `PermissionsGuard`
> Pada `src/core/guards/permissions.guard.ts`, jika seorang pengguna memiliki peran `SUPER_ADMIN` atau `ADMIN` (`isSuperAdminRole`), maka semua pemeriksaan *permission* **non-tenant** (`isTenantSpecific` tidak `true`) otomatis bernilai `true`. Selain itu, untuk *permission* berformat `<domain>:<action>`, kepemilikan `<domain>:manage` atau `<domain>:manage_all` pada `global_permissions` otomatis memenuhi aksi lain pada domain yang sama.

## 2. Katalog 19 Tenant Shop Permissions

Seluruh aksi di dalam Seller Center dirancang untuk dibatasi pada konteks toko spesifik (`shopId`) melalui klaim JWT `tenant_permissions[shopId]` dan dievaluasi dengan `{ isTenantSpecific: true }` (penguncian ketat berlaku ketika `extractShopId()` menemukan `shopId` pada `params.shopId`, `body.shopId`, atau header `x-shop-id`; lihat peringatan *Step 5 Any-Tenant Fallback* di bawah). Terdapat tepat **19 *Tenant Shop Permissions*** yang didefinisikan pada `scripts/seed/seed-user.ts` dan `VENDOR_PRESET_ROLES['Vendor Owner']`:

| No | Permission | Domain | Boleh di Custom Role? | Deskripsi Bisnis |
| --- | --- | --- | --- | --- |
| 1 | `shop:read` | Shop | Ya | Membaca detail profil toko, statistik, daftar peran, dan log aktivitas toko |
| 2 | `shop:update` | Shop | Ya | Memperbarui profil toko (nama, deskripsi, alamat, logo, banner) |
| 3 | `shop:courier:manage` | Shop | Ya | Mengaktifkan atau menonaktifkan kurir pengiriman toko |
| 4 | `product:read` | Product | Ya | Melihat daftar dan detail produk milik toko |
| 5 | `product:create` | Product | Ya | Menambahkan produk baru ke katalog toko |
| 6 | `product:update` | Product | Ya | Memperbarui detail, harga, dan stok produk toko |
| 7 | `product:delete` | Product | Ya | Menghapus produk dari katalog toko |
| 8 | `order:read` | Order | Ya | Membaca daftar dan detail pesanan (*sub-order*) toko |
| 9 | `order:process` | Order | Ya | Menerima dan memproses pesanan masuk (*packing*) |
| 10 | `order:ship` | Order | Ya | Memasukkan nomor resi dan mengirim pesanan |
| 11 | `order:cancel` | Order | Ya | Membatalkan pesanan toko yang memenuhi syarat pembatalan |
| 12 | `wallet:read` | Wallet | Ya | Melihat saldo dompet, riwayat mutasi ledger, daftar rekening bank (ter-masking), dan riwayat penarikan |
| 13 | `wallet:bank:manage` | Wallet | **Tidak (System-Guarded)** | Menambah, memverifikasi OTP, mengubah rekening utama, atau menonaktifkan rekening bank pencairan toko |
| 14 | `wallet:withdrawal:request` | Wallet | Ya | Meminta OTP penarikan dan mengajukan penarikan dana (*withdrawal*) ke rekening berstatus `READY` |
| 15 | `promotion:manage` | Promotion | Ya | Mengelola promosi dan diskon produk toko |
| 16 | `chat:read` | Chat | Ya | Membaca daftar percakapan dan pesan pelanggan |
| 17 | `chat:reply` | Chat | Ya | Membalas pesan obrolan pelanggan |
| 18 | `report:read` | Report | Ya | Membaca laporan operasional toko dan mengekspor log aktivitas ke Excel/CSV |
| 19 | `staff:manage` | Staff | **Tidak (System-Guarded)** | Mengundang, mengubah peran, memberhentikan staf, serta mengelola peran kustom toko |

> [!WARNING] Hati-Hati dengan Wildcard Domain di `PermissionsGuard`
> Di `src/core/guards/permissions.guard.ts` (baris 85), saat `isTenantSpecific: true` dan `shopId` berhasil diekstrak, kepemilikan `<domain>:manage` atau `shop:manage` otomatis memenuhi seluruh aksi di domain tersebut. Oleh karena itu, permission `wallet:bank:manage` memiliki domain `wallet` (segmen pertama sebelum `:`), bukan `wallet:manage`, sehingga **tidak** secara tidak sengaja meloloskan `wallet:read` atau `wallet:withdrawal:request`, dan sebaliknya `promotion:manage` hanya berlaku untuk domain `promotion`.

Selain aturan wildcard domain tersebut, terdapat perilaku aktual pada *fallback* evaluasi tenant di `PermissionsGuard` yang berdampak lintas portal:

> [!CAUTION] Celah P0 Lintas Portal — `PermissionsGuard` Step 5 *Any-Tenant Fallback* (`promotion:manage` & `report:read`)
> Pada `src/core/guards/permissions.guard.ts` baris 108–110, apabila sebuah route **tidak** menyetel `isTenantSpecific: true` (misalnya route global Admin Panel) **atau** `extractShopId()` tidak menemukan `shopId` di `params.shopId`, `body.shopId`, maupun header `x-shop-id`, guard akan jatuh ke **Step 5 (*Any-Tenant Fallback*)** yang memindai seluruh nilai `user.tenant_permissions` di semua toko.
>
> Akibatnya pada kode berjalan saat ini, akun **Vendor Owner / Admin Toko / Keuangan Toko** yang memegang tenant permission `promotion:manage` atau `report:read` secara tidak sengaja dapat lolos otorisasi pada route global admin yang memakai nama permission sama — yaitu `/api/v1/admin/banners*`, `/api/v1/vouchers*`, dan `/api/v1/admin/reports/*`. Lihat rincian remediasi P0 di [Kontrol Keamanan & Security Backlog](./security-controls.md).

## 3. Matriks 5 Peran Bawaan Toko (Preset Vendor Roles)

Sumber kebenaran tunggal untuk peran bawaan toko adalah `VENDOR_PRESET_ROLES` pada `src/modules/vendor/domain/vendor-preset-roles.ts` (dan disinkronkan saat seeding pada `scripts/seed/seed-user.ts`). Seluruh 5 peran ini bertipe `TENANT` dengan `isSystem: true` dan `tenantId: null` di database `larisin_users`.

| Permission | Vendor Owner (`OWNER`) | Admin Toko (`ADMIN`) | Operasional Gudang (`WAREHOUSE`) | Layanan Pelanggan (`CS`) | Keuangan Toko (`FINANCE`) |
| --- | :---: | :---: | :---: | :---: | :---: |
| `shop:read` | Ya | Ya | Ya | Ya | Ya |
| `shop:update` | Ya | Ya | - | - | - |
| `shop:courier:manage` | Ya | Ya | - | - | - |
| `product:read` | Ya | Ya | Ya | Ya | - |
| `product:create` | Ya | Ya | - | - | - |
| `product:update` | Ya | Ya | Ya | - | - |
| `product:delete` | Ya | Ya | - | - | - |
| `order:read` | Ya | Ya | Ya | Ya | Ya |
| `order:process` | Ya | Ya | Ya | - | - |
| `order:ship` | Ya | Ya | Ya | - | - |
| `order:cancel` | Ya | Ya | - | - | - |
| `wallet:read` | Ya | - | - | - | Ya |
| `wallet:bank:manage` | **Ya** | - | - | - | - |
| `wallet:withdrawal:request` | Ya | - | - | - | Ya |
| `promotion:manage` | Ya | Ya | - | - | - |
| `chat:read` | Ya | Ya | - | Ya | - |
| `chat:reply` | Ya | Ya | - | Ya | - |
| `report:read` | Ya | Ya | - | - | Ya |
| `staff:manage` | **Ya** | - | - | - | - |
| **Total Permissions** | **19** | **15** | **6** | **5** | **5** |

> [!NOTE] Fallback `resolvePermissionsForRole()` & Legacy Role `Vendor Staff`
> 1. Pada `src/modules/vendor/domain/vendor-preset-roles.ts`, fungsi `resolvePermissionsForRole(roleName, customPermissions)` akan mengembalikan `customPermissions` jika array tidak kosong, lalu mencari di `VENDOR_PRESET_ROLES[roleName]`, dan jika tidak cocok mengembalikan fallback aman `['shop:read', 'product:read', 'order:read']`.
> 2. Di `scripts/seed/seed-user.ts`, masih terdapat peran legacy `Vendor Staff` (7 permission: `shop:read`, `product:read`, `product:create`, `product:update`, `order:read`, `order:process`, `order:ship`) untuk kompatibilitas mundur, tetapi endpoint `GET /api/v1/vendors/:shopId/roles` hanya mengekspos **5 peran preset** dari `VENDOR_PRESET_ROLES` ditambah peran kustom milik `shopId` tersebut.

## 4. Tata Kelola Peran Kustom Multi-Tenant (Custom Role Governance)

Pemilik toko (yang memiliki izin `staff:manage`) dapat membuat peran kustom (*Custom Role*) yang terisolasi khusus untuk tokonya sendiri melalui endpoint `POST/PATCH/DELETE /api/v1/vendors/:shopId/roles`. Mekanisme pengamanan pada `VendorStaffService` dan `UserContractImpl` menegakkan 5 pagar tata kelola berikut:

### 4.1 Whitelist 17 Permission (`ALLOWED_VENDOR_PERMISSIONS`)

Baik `createCustomRole()` maupun `updateCustomRole()` di `src/modules/vendor/service/vendor-staff.service.ts` memvalidasi setiap elemen `dto.permissions` terhadap whitelist tetap berisi **17 *permission***:

```ts
const ALLOWED_VENDOR_PERMISSIONS = [
  'shop:read',
  'shop:update',
  'shop:courier:manage',
  'product:read',
  'product:create',
  'product:update',
  'product:delete',
  'order:read',
  'order:process',
  'order:ship',
  'order:cancel',
  'promotion:manage',
  'chat:read',
  'chat:reply',
  'wallet:read',
  'wallet:withdrawal:request',
  'report:read',
];
```

Jika request menyertakan *permission* di luar daftar di atas (misalnya `vendor:approve`, `user:manage`, atau 2 *system-guarded permissions*), backend langsung menolak dengan `400 BAD_REQUEST`.

### 4.2 Dua System-Guarded Permissions (Eksklusif Vendor Owner)

Dua *tenant permission* paling sensitif sengaja **dikecualikan** dari `ALLOWED_VENDOR_PERMISSIONS` agar tidak pernah bisa didelegasikan lewat peran kustom atau disalahgunakan dalam skenario *privilege escalation*:

1. **`wallet:bank:manage`** — Mengubah rekening bank tujuan pencairan dana merupakan risiko *account takeover* tertinggi. Hanya `Vendor Owner` yang dapat menambah, memverifikasi OTP, mengganti rekening utama, atau menonaktifkan rekening bank.
2. **`staff:manage`** — Mencegah staf mengundang akun lain, mengubah hak akses sendiri, atau membuat peran kustom baru tanpa persetujuan pemilik toko.

### 4.3 Proteksi Nama Peran Sistem (Reserved System Roles)

Nama peran kustom tidak boleh meniru nama peran bawaan (pencocokan *case-insensitive* + `.trim()`):

- **Validasi Layer `VendorStaffService` (`400 BAD_REQUEST`)**: `Vendor Owner`, `Admin Toko`, `Operasional Gudang`, `Layanan Pelanggan`, `Keuangan Toko`, `Super Admin`, `Admin`, `Customer`.
- **Validasi Layer `UserContractImpl` (`409 CONFLICT`)**: `Vendor Owner`, `Vendor Staff`, `Admin Toko`, `Operasional Gudang`, `Layanan Pelanggan`, `Keuangan Toko`, `Super Admin`, `Customer`.

### 4.4 Isolasi Namespace Multi-Tenant (`tenantId = shopId`)

Setiap peran kustom disimpan pada tabel `roles` di database `larisin_users` dengan `type: 'TENANT'`, `tenantId: shopId`, dan `isSystem: false`:

- **Anti-Tabrakan Antar Toko**: Toko A (`shp_vendor_001`) dan Toko B (`shp_vendor_002`) sama-sama dapat membuat peran bernama `"Kasir Shift Malam"` tanpa konflik, karena pengecekan duplikasi nama dibatasi pada `{ type: 'TENANT', tenantId }`.
- **Anti-Kebocoran Lintas Toko**:
  - `getTenantCustomRoles(shopId)` memfilter secara ketat `where: { type: 'TENANT', tenantId: shopId, isSystem: false }`.
  - `inviteStaff()` dan `updateStaffMember()` memverifikasi bahwa `dto.roleName` ada di hasil `getAvailableRoles(shopId)` sehingga staf Toko A tidak mungkin diberi peran kustom milik Toko B.
  - `updateTenantCustomRole()` dan `deleteTenantCustomRole()` mewajibkan `tenantId` cocok dan `isSystem: false`.
  - `validateUserPermissions()` di `UserContractImpl` secara eksplisit mengabaikan peran yang memiliki `role.tenantId !== tenantId`.
- **Guard Penghapusan & Cascade Rename**:
  - Peran kustom tidak dapat dihapus (`400 BAD_REQUEST`) selama masih digunakan oleh `ShopMember` berstatus `ACTIVE` atau `ShopStaffInvitation` berstatus `PENDING`.
  - Jika nama peran kustom diubah melalui `updateCustomRole()`, `VendorStaffService` otomatis melakukan *cascade update* pada `shop_members.roleNameSnapshot` dan `shop_staff_invitations.roleId` (status `PENDING`).

### 4.5 Tata Kelola Kuota Peran Kustom & Staf

Batas kuota dievaluasi secara dinamis oleh `IPlatformSettingsContract.getEffectiveShopLimits()`:

```ts
maxQuota = shop.maxCustomRolesQuota ?? limits.maxCustomRoles;
```

- **Override Per Toko**: Admin Platform dapat menetapkan batas khusus pada kolom `shops.maxCustomRolesQuota` (misalnya `5` peran kustom untuk toko standar atau angka lebih besar untuk toko enterprise) dan `shops.maxStaffQuota`.
- **Nilai Default Global (`src/modules/order/service/settings.service.ts` & `src/prisma/order/schema.prisma`)**:
  - `maxCustomRolesPerShop`: default sistem **`10`** (dapat diturunkan menjadi `5` di konfigurasi `PlatformSettings` production atau per toko melalui `Shop.maxCustomRolesQuota`).
  - `maxStaffPerShop`: default sistem **`20`** (menghitung gabungan `ACTIVE` `ShopMember` + `PENDING` `ShopStaffInvitation`).
  - `staffInviteExpiryHours`: default **`72`** jam.
  - `shopAuditRetentionDays`: default **`180`** hari.

## 5. Interaksi ShopOwnershipGuard, PermissionsGuard, dan Strict Portal Segregation

Untuk endpoint mutasi toko, urutan guard standar yang direkomendasikan adalah:

```ts
@UseGuards(JwtAuthGuard, ShopOwnershipGuard, PermissionsGuard)
@RequirePermissions({ action: 'shop:update', isTenantSpecific: true })
```

Alur evaluasi permintaan digambarkan pada diagram berikut:

```mermaid
flowchart TD
    A["HTTP Request + Bearer JWT / Cookie"] --> B["JwtAuthGuard: Verifikasi HS256 (typ/aud) & isi request.user"]
    B --> C{"isPlatformAdminOrStaff?"}
    C -- "Ya (Admin / Internal Staff)" --> D["403 SHOP_ACCESS_DENIED atau INSUFFICIENT_PERMISSION"]
    C -- "Tidak (Vendor / Customer)" --> E["ShopOwnershipGuard: Query shops by :shopId"]
    E --> F{"Shop ditemukan di DB?"}
    F -- "Tidak" --> G["return false → NestJS 403 Forbidden (Implementation Note)"]
    F -- "Ya" --> H{"shop.userId === user.sub ATAU tenant_permissions[shopId].length > 0?"}
    H -- "Tidak" --> I["403 SHOP_ACCESS_DENIED"]
    H -- "Ya" --> J["PermissionsGuard: extractShopId() (params / body / x-shop-id)"]
    J --> J2{"shopId ditemukan?"}
    J2 -- "Ya" --> K{"Cek tenant_permissions[shopId]: action / domain:manage / shop:manage?"}
    J2 -- "Tidak (Step 5 Fallback L108-110)" --> FB["Scan global_permissions lalu semua tenant_permissions (Any-Tenant Fallback)"]
    FB --> K2{"Cocok di global atau salah satu toko?"}
    K -- "Tidak" --> L["403 INSUFFICIENT_PERMISSION"]
    K -- "Ya" --> M["Controller Handler Dieksekusi"]
    K2 -- "Tidak" --> L
    K2 -- "Ya" --> M
```

### 5.1 Kebijakan Strict Portal Segregation (`src/core/auth/portal-policy.ts`)

Sesuai standar *anti-conflict-of-interest* (Shopee 2026 Compliance Standard), akun internal platform **dilarang keras** membuka toko, menerima undangan staf toko, atau mengakses endpoint Seller Center:

- Fungsi `isPlatformAdminOrStaff(primaryRole, globalPermissions)` menganggap akun sebagai **Admin/Staf Platform** apabila:
  1. `primaryRole` (setelah normalisasi uppercase + underscore) **bukan** salah satu dari `CUSTOMER`, `VENDOR`, `VENDOR_OWNER`, `VENDOR_STAFF`, `USER`, `GUEST`, atau string kosong `''`; **ATAU**
  2. Array `global_permissions` memiliki minimal 1 elemen (`globalPermissions.length > 0`).
- **Titik Penegakan di `VendorModule`**:
  - `VendorService.assertNotPlatformAdminOrStaff()` (`registerShop`, `getMyOnboarding`, `getShopByUserId`) → `403 SELLER_CENTER_NOT_ELIGIBLE`.
  - `VendorStaffService.assertNotPlatformAdminOrStaff()` (`acceptInvitation`, `getShopContext`) → `403 SELLER_CENTER_NOT_ELIGIBLE`.
  - `VendorStaffService.inviteStaff()` (saat email yang diundang adalah akun Admin/Staf Platform) → `403 FORBIDDEN`.
  - `VendorMediaController.uploadOnboarding()` → `403 SELLER_CENTER_NOT_ELIGIBLE`.
  - `ShopOwnershipGuard.canActivate()` → `403 SHOP_ACCESS_DENIED`.
  - `PermissionsGuard.checkPermission()` (setiap route dengan `isTenantSpecific: true`) → `403 INSUFFICIENT_PERMISSION`.

> [!WARNING] Implementation Note — Perilaku `ShopOwnershipGuard` Saat `shopId` Tidak Ditemukan
> Pada `src/modules/vendor/guards/shop-ownership.guard.ts` baris 34–36 terdapat kode:
>
> ```ts
> if (!shop) {
>   return false; // Let controller handle 404
> }
> ```
>
> Secara aktual di NestJS, mengembalikan `false` dari `CanActivate` **tidak** meneruskan eksekusi ke controller, melainkan langsung melempar `ForbiddenException` bawaan NestJS (**HTTP `403`** dengan `error.code: "FORBIDDEN"`). Jika tim menginginkan respons `404 SHOP_NOT_FOUND` (dengan risiko minor *shop ID enumeration*) atau konsisten `403 SHOP_ACCESS_DENIED` untuk mencegah *enumeration*, perilaku ini harus diselaraskan secara eksplisit di guard tersebut.

> [!WARNING] Implementation Note — Perbedaan Penggunaan `ShopOwnershipGuard` Antar Controller
> Tidak seluruh controller tenant di `VendorModule` memasang `ShopOwnershipGuard`:
>
> - `VendorController` (`PATCH /vendors/:shopId`, `POST /vendors/:shopId/couriers`) menggunakan `JwtAuthGuard, ShopOwnershipGuard, PermissionsGuard`.
> - `VendorStaffController`, `BankAccountController`, `WalletController`, dan `WithdrawalController` mengandalkan `JwtAuthGuard, PermissionsGuard` dengan `{ isTenantSpecific: true }` (bergantung pada klaim `tenant_permissions[shopId]` di JWT).
> - `VendorMediaController` (`POST /vendors/:shopId/media/:kind`) menggunakan `JwtAuthGuard` + `ShopOwnershipGuard` **tanpa** `PermissionsGuard` — detail celah ini dicatat pada [Kontrol Keamanan & Security Backlog](./security-controls.md).

## 6. Dokumen Terkait

- [Kontrol Keamanan, Anti-Fraud & Security Backlog](./security-controls.md)
- [Privasi Data (UU PDP), Observabilitas & Production Runbooks](./data-privacy-and-operations.md)
- [Panduan Melindungi Endpoint Vendor](../50-guides/protecting-a-vendor-endpoint.md)
- [Katalog Taksonomi Permission Global (User Module)](../../user-module/40-security/permission-catalog.md)
