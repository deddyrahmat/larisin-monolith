---
title: Arsitektur Otorisasi RBAC Multi-Tenant
module: user-module
doc_type: explanation
status: stable
owner: "@tech-lead"
last_reviewed: 2026-11-23
source_of_truth:
  - src/core/guards/permissions.guard.ts
  - src/core/guards/require-permissions.decorator.ts
  - src/core/decorators/current-actor.decorator.ts
  - src/core/auth/portal-policy.ts
  - src/modules/user/service/roles.service.ts
  - src/modules/user/contract/user-contract.impl.ts
---

# Arsitektur Otorisasi RBAC Multi-Tenant

Dokumen ini menjelaskan secara presisi mekanisme otorisasi **Hybrid RBAC (Global + Tenant)** di Larisin: urutan evaluasi aktual di dalam `PermissionsGuard`, semantik `OR` untuk multi-permission, resolusi konteks aktor melalui `@CurrentActor()`, isolasi namespace peran kustom antar-toko (*custom role isolation*), perlindungan nama peran sistem, serta implikasi *JWT 15-minute staleness*.

---

## 1. Konteks, Aktor & Prakondisi

- **Tujuan Bisnis**: Menjamin bahwa setiap endpoint bisnis dilindungi secara deklaratif (`@RequirePermissions`), mencegah akses lintas toko (*cross-tenant access / IDOR*), serta menegakkan **Strict Portal Segregation** sehingga bahkan `SUPER_ADMIN` tidak dapat mengakses rute operasional spesifik toko milik Seller.
- **Aktor Terlibat**:
  - **Platform Admin / Staf**: Mengakses endpoint global menggunakan `global_permissions` (atau bypass `isSuperAdminRole` khusus endpoint non-tenant-specific).
  - **Vendor Owner / Staff Toko**: Mengakses endpoint spesifik toko (`isTenantSpecific: true`) menggunakan `tenant_permissions[shopId]`.
  - **Developer Backend**: Memasang `@UseGuards(JwtAuthGuard, PermissionsGuard)` dan `@RequirePermissions(...)` pada controller, serta membaca konteks aktor via `@CurrentActor()`.
- **Prakondisi**:
  - `JwtAuthGuard` **wajib** dijalankan sebelum `PermissionsGuard` agar `request.user` telah terisi dengan claims `{ sub, email, primaryRole, global_permissions, tenant_permissions }`.
  - Untuk endpoint bertanda `isTenantSpecific: true`, `shopId` hendaknya tersedia di `request.params.shopId`, `request.body.shopId`, atau header `x-shop-id`.

### Dua Dimensi Otorisasi (Hybrid RBAC)

```text
+-----------------------------------------------------------------------------+
|                  MODEL OTORISASI DUA DIMENSI (HYBRID RBAC)                  |
+-----------------------------------------------------------------------------+
|  [ DIMENSI 1: GLOBAL PERMISSIONS ]                                          |
|  Berlaku untuk administrasi platform (tenantId = null):                     |
|  Contoh: user:read, user:manage, role:create, wallet:withdrawal:approve     |
|                                                                             |
|  [ DIMENSI 2: TENANT PERMISSIONS ]                                          |
|  Berlaku ketat di lingkup toko target saat shopId terdeteksi di guard:      |
|  Contoh: product:create, order:process, wallet:bank:manage, staff:manage    |
|  Catatan: User yang memiliki order:process di Toko A DITOLAK di Toko B      |
|  selama shopId dikirim via params.shopId, body.shopId, atau x-shop-id!      |
+-----------------------------------------------------------------------------+
```

---

## 2. Diagram Alur (Urutan Evaluasi `PermissionsGuard`)

Diagram berikut mencerminkan **urutan baris-per-baris aktual** pada `PermissionsGuard.canActivate()` dan `PermissionsGuard.checkPermission()` (`src/core/guards/permissions.guard.ts`).

```mermaid
flowchart TD
    Start["Request Masuk ke PermissionsGuard"] --> HasMeta{"Ada metadata @RequirePermissions?"}
    HasMeta -- "Tidak" --> Allow["IZINKAN (return true)"]
    HasMeta -- "Ya" --> HasUser{"request.user ada?"}
    HasUser -- "Tidak" --> DenyNoUser["TOLAK: 403 FORBIDDEN"]
    HasUser -- "Ya" --> LoopReq["Evaluasi requirements.some() (Semantik OR)"]

    LoopReq --> Step1{"1. Strict Portal Segregation: isTenantSpecific && isPlatformAdminOrStaff?"}
    Step1 -- "Ya (Termasuk SUPER_ADMIN!)" --> ReqFalse["Requirement = FALSE"]
    Step1 -- "Tidak" --> Step2{"2. isTenantSpecific && shopId diekstrak?"}

    Step2 -- "Ya" --> CheckTenant["Cek tenant_permissions[shopId]: action ATAU {domain}:manage ATAU shop:manage"]
    CheckTenant -- "Cocok" --> Allow
    CheckTenant -- "Tidak Cocok" --> ReqFalse

    Step2 -- "Tidak" --> Step2b{"2. isTenantSpecific && request shopId kosong?"}
    Step2b -- "Ya" --> InferShop{"Pakai user.shopId terverifikasi atau tepat satu tenant?"}
    InferShop -- "Tidak" --> ReqFalse
    InferShop -- "Ya" --> CheckInferredShop["Cek tenant_permissions[shopId]"]
    CheckInferredShop -- "Cocok" --> Allow
    CheckInferredShop -- "Tidak Cocok" --> ReqFalse
    Step2b -- "Bukan tenant-specific" --> Step3{"3. isSuperAdminRole (SUPER_ADMIN / ADMIN)?"}
    Step3 -- "Ya" --> Allow
    Step3 -- "Tidak" --> Step4{"4. Cek global_permissions: action ATAU {domain}:manage ATAU {domain}:manage_all?"}
    Step4 -- "Ya" --> Allow
    Step4 -- "Tidak" --> ReqFalse["Tidak ada izin pada cakupan yang sesuai"]

    ReqFalse --> AnyMore{"Masih ada requirement lain di @RequirePermissions?"}
    AnyMore -- "Ya" --> LoopReq
    AnyMore -- "Tidak (Semua FALSE)" --> Deny403["TOLAK: 403 INSUFFICIENT_PERMISSION"]
```

---

## 3. Tahapan Eksekusi & Aturan Bisnis

### 3.1 Urutan Evaluasi `PermissionsGuard`

1. **Langkah 1 — Strict Portal Segregation (Prioritas Tertinggi)**:
   - Jika `isTenantSpecific === true` **dan** `isPlatformAdminOrStaff(effectiveRole, user.global_permissions)` bernilai `true` → **langsung ditolak (`false`)**, **bahkan untuk `SUPER_ADMIN` dan `ADMIN`!**
   - Mengapa diletakkan paling atas? Untuk menjamin secara struktural bahwa Admin Platform tidak bisa melewati batasan toko menggunakan wildcard `isSuperAdminRole`.
2. **Langkah 2 — Pengecekan Tenant Spesifik (`isTenantSpecific && shopId`)**:
   - `extractShopId()` (`src/core/guards/permissions.guard.ts:113-121`) **hanya** mengekstrak `shopId` dengan urutan prioritas:
     1. `request.params.shopId`
     2. `request.body.shopId`
     3. `request.headers['x-shop-id']`
   - **Penting**: `request.query.shopId` dan header `x-tenant-id` **TIDAK** diperiksa oleh `extractShopId()`.
   - Jika `shopId` ditemukan, guard membaca `perms = tenant_permissions[shopId] || []` dan mengizinkan akses bila terdapat salah satu dari:
     - `action` persis (misal `'order:process'`),
     - `${domain}:manage` (misal `'order:manage'`), atau
     - `'shop:manage'` (super-permission pemilik toko pada tenant tersebut).
   - Jika `shopId` ditemukan tetapi izin tidak cocok, guard **langsung `return false`** (tidak jatuh ke pengecekan toko lain!).
   - Jika `shopId` request tidak tersedia, guard hanya menggunakan `user.shopId` yang terdaftar pada klaim atau satu-satunya tenant. Jika tidak ada konteks toko yang aman atau user memiliki beberapa toko tanpa pilihan eksplisit, requirement ditolak.
3. **Langkah 3 — Bypass `isSuperAdminRole`**:
   - Jika `effectiveRole` adalah `'SUPER_ADMIN'` atau `'ADMIN'` (pada endpoint non-tenant-specific) → langsung diizinkan (`true`).
4. **Langkah 4 — Pengecekan Global Permissions**:
   - Mengizinkan jika `user.global_permissions` memuat:
     - `action` persis, atau
     - `${domain}:manage`, atau
     - `${domain}:manage_all`.
5. **Default Deny**: Jika permission tidak cocok di cakupan yang benar, requirement ditolak. Permission tenant tidak dapat memberi akses ke endpoint global; endpoint platform-only sebaiknya menandai `isGlobalOnly: true`.

### 3.2 Semantik `OR` pada Multi-Permission

`@RequirePermissions(...)` menerima *rest parameters* (`...permissions: PermissionRequirement[]`) dan dievaluasi memakai `requirements.some(...)` (**logika OR**):

```ts
@UseGuards(JwtAuthGuard, PermissionsGuard)
@RequirePermissions(
  { action: 'order:read', isTenantSpecific: true },
  { action: 'order:read_all' }, // global admin dapat membaca lintas toko
)
@Get(':shopId/orders')
async listOrders(@CurrentActor() actor: ActorContext) {
  // Diizinkan jika user adalah staf toko terkait ATAU admin platform berizin order:read_all
}
```

### 3.3 Ekstraksi Konteks Aktor dengan `@CurrentActor()`

Decorator `@CurrentActor()` (`src/core/decorators/current-actor.decorator.ts`) menyediakan objek `ActorContext` yang seragam untuk audit log dan logika bisnis:

- `userId`, `email`, `name`, `roleName`
- `shopId`: resolusi berurutan dari `params.shopId → body.shopId → headers['x-shop-id'] → user.shopId → Object.keys(user.tenant_permissions)[0]`
- `isOwner`: `true` jika `primaryRole === 'VENDOR_OWNER'` atau `role === 'VENDOR_OWNER'` atau `tenant_permissions[shopId]` mengandung `'staff:manage'`
- `ipAddress` (via `resolveTrustedClientIp` anti-XFF-spoofing), `userAgent`, `traceId` (`x-trace-id` / `request.id`), dan `tenantPermissions`.

### 3.4 Isolasi Namespace Custom Role & Perlindungan System Role

Pada `UserContractImpl` (`createTenantCustomRole`, `updateTenantCustomRole`, `deleteTenantCustomRole`):

- **Isolasi Multi-Tenant**: Setiap peran kustom toko disimpan dengan `type: 'TENANT'`, `tenantId: shopId`, dan `isSystem: false`. Toko A dan Toko B boleh sama-sama membuat peran kustom bernama `"Kasir Shift Pagi"` tanpa bentrok, dan Toko A tidak pernah bisa melihat/mengubah/menghapus peran kustom milik Toko B.
- **Daftar Nama Peran Sistem yang Dilindungi (`SYSTEM_RESERVED_ROLE_NAMES`)**: `Vendor Owner`, `Vendor Staff`, `Admin Toko`, `Operasional Gudang`, `Layanan Pelanggan`, `Keuangan Toko`, `Super Admin`, `Customer`. Mencoba membuat atau mengganti nama peran kustom ke salah satu nama di atas ditolak dengan `409 Conflict` (`CONFLICT`).
- **Peran Sistem Imutabel (`isSystem: true`)**: `RolesService.updateRolePermissions()` menolak modifikasi peran sistem dengan `400 BadRequestException('Cannot modify system roles')`.

### 3.5 JWT 15-Minute Permission Staleness

Karena `PermissionsGuard` bersifat **100% stateless** (membaca `global_permissions` dan `tenant_permissions` langsung dari payload JWT tanpa query DB/Redis), perubahan peran atau pencabutan izin di database baru berlaku pada request klien setelah:

1. Access Token kedaluwarsa (maksimum **15 menit**) dan klien memanggil `POST /api/v1/auth/refresh`, **atau**
2. Klien secara eksplisit memanggil `POST /api/v1/auth/refresh` / login ulang.

---

## 4. Matriks Edge Cases, Kegagalan & Rollback

| Skenario / Edge Case | Perilaku Sistem | HTTP Status & `error.code` | Dampak / Rollback |
|---|---|---|---|
| `PermissionsGuard` dipasang tanpa `JwtAuthGuard` sehingga `request.user` kosong | Ditolak sebelum evaluasi permission | `403 FORBIDDEN` | Akses diblokir |
| `SUPER_ADMIN` memanggil endpoint bertanda `isTenantSpecific: true` | Ditolak pada Langkah 1 (*Strict Portal Segregation*) | `403 INSUFFICIENT_PERMISSION` | Mencegah admin platform menyentuh rute khusus seller |
| Staff Toko A mengirim `x-shop-id: shop-B` | `tenant_permissions['shop-B']` kosong → Langkah 2 mengembalikan `false` | `403 INSUFFICIENT_PERMISSION` | Akses lintas toko (IDOR) dicegah |
| Endpoint `isTenantSpecific: true` dipanggil tanpa `shopId` yang eksplisit | Guard menggunakan klaim `user.shopId` terdaftar atau satu-satunya tenant; jika tidak, menolak akses | `403 INSUFFICIENT_PERMISSION` untuk konteks ambigu/tidak tersedia | Controller sebaiknya tetap mengirim `shopId` melalui path, body, atau header `x-shop-id` |
| Vendor mengakses route global dengan permission yang hanya ada di `tenant_permissions` | Requirement global hanya memeriksa `global_permissions`; tidak ada fallback antar-tenant | `403 INSUFFICIENT_PERMISSION` | Pisahkan requirement tenant dan global dengan `isTenantSpecific` / `isGlobalOnly` yang tepat |
| Pembuatan peran kustom memakai nama reserved system role | Ditolak oleh `UserContractImpl.createTenantCustomRole()` | `409 CONFLICT` | Role tidak dibuat |
| Mengubah izin peran `isSystem: true` lewat `RolesService` | Ditolak oleh `updateRolePermissions()` | `400 BAD_REQUEST` | Role sistem tetap utuh |
| Mengirim nama permission tidak dikenal ke `RolesService.createRole` / `updateRolePermissions` | Ditolak sebelum transaksi DB | `400 BAD_REQUEST` | Tidak ada perubahan DB |

> [!WARNING] Implementation Note: Raw NestJS Exceptions di `RolesService`
> `RolesService` (`src/modules/user/service/roles.service.ts`) saat ini masih melempar `BadRequestException` dan `NotFoundException` bawaan NestJS (bukan `BadRequestAppException` / `NotFoundAppException` dengan `ErrorCode.ROLE_NOT_FOUND` atau `ErrorCode.USER_NOT_FOUND`). `GlobalExceptionFilter` tetap membungkusnya ke amplop standar dengan `error.code: "BAD_REQUEST"` atau `"NOT_FOUND"`, namun belum spesifik ke `ROLE_NOT_FOUND`.

---

## 5. Concurrency & Race Conditions

1. **Pembaruan Izin Peran Kustom (`RolesService.updateRolePermissions` vs `UserContractImpl.updateTenantCustomRole`)**:
   - `RolesService.updateRolePermissions()` membungkus `role.update` + `rolePermission.deleteMany` + `rolePermission.createMany` di dalam Prisma `$transaction` sehingga atomik.
   - Sebaliknya, `UserContractImpl.updateTenantCustomRole()` (`user-contract.impl.ts` baris 501–521) menjalankan `deleteMany`, `createMany`, dan `role.update` secara **sekuensial tanpa `$transaction`**; pemanggilan paralel untuk role yang sama berpotensi menimbulkan kondisi balap sementara.
2. **Assign Global Role (`RolesService.assignRoleToUser`)**:
   - Menggunakan `$transaction` untuk menghapus mapping global lama (`deleteMany({ where: { userId, tenantId: null } })`), membuat mapping baru, dan menyinkronkan kolom `users.role` secara atomik.

---

## 6. Observability, Audit & Domain Events

- **Audit Log**: Modul Roles/Permissions sendiri tidak menulis ke `SecurityAuditService` (audit aksi bisnis dicatat oleh masing-masing modul domain memakai `@CurrentActor()` yang sudah membawa `traceId`, `ipAddress`, `userAgent`, `shopId`, dan `roleName`).
- **Domain Events**: Tidak ada domain event khusus dari `PermissionsGuard` maupun `RolesService`.
- **Sinyal Monitoring Produksi**:
  - Lonjakan `403 INSUFFICIENT_PERMISSION` dengan `details.required` tertentu dapat mengindikasikan upaya akses tidak sah atau ketidaksinkronan permission seed setelah deployment.

---

## 7. Referensi Silang

- Katalog Lengkap Permission: [Permission Catalog](../40-security/permission-catalog.md)
- Panduan Melindungi Endpoint Baru: [Protecting an Endpoint](../50-guides/protecting-an-endpoint.md)
- Panduan Menambah Permission Baru: [Adding a New Permission](../50-guides/adding-a-new-permission.md)
- Referensi API Roles & Permissions: [API Reference — Roles & Permissions](../30-api-reference/roles-and-permissions.md)
- Keputusan Redesign Taksonomi Permission: [ADR-0008 Permission Taxonomy Redesign](../90-decisions/ADR-0008-permission-taxonomy-redesign.md)
