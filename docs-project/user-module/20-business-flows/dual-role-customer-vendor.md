---
title: Manajemen Identitas Dual Role (Konsumen & Penjual)
module: user-module
doc_type: explanation
status: stable
owner: "@team-identity"
last_reviewed: 2026-12-07
source_of_truth:
  - src/modules/auth/session/auth-claims.service.ts
  - src/modules/auth/auth.service.ts
  - src/modules/auth/session/client-app.ts
  - src/core/auth/portal-policy.ts
  - src/modules/user/contract/user-contract.impl.ts
  - src/modules/user/service/roles.service.ts
---

# Manajemen Identitas Dual Role (Konsumen & Penjual)

Dokumen ini menjelaskan prinsip **Single Identity, Dual Context** pada Larisin: bagaimana satu akun pengguna dapat berbelanja sebagai `CUSTOMER` di B2C Storefront sekaligus mengelola satu atau lebih toko sebagai `VENDOR_OWNER` / `VENDOR_STAFF` di B2B Seller Center, bagaimana upgrade peran terjadi tanpa re-login, serta bagaimana kebijakan **Strict Portal Segregation** memisahkan akun Admin/Staf Platform secara mutlak dari ekosistem Seller.

---

## 1. Konteks, Aktor & Prakondisi

- **Tujuan Bisnis**: Mengikuti standar Shopee & Tokopedia, pembeli tidak perlu membuat akun atau email terpisah ketika ingin membuka toko atau diundang menjadi staf operasional toko. Pada saat yang sama, demi kepatuhan anti-konflik kepentingan (*Anti-Conflict-of-Interest*), karyawan internal/Admin Platform **dilarang keras** memiliki toko, menjadi staf toko, atau masuk ke Seller Center menggunakan akun adminnya.
- **Aktor Terlibat**:
  - **Customer**: Memiliki 1 akun di tabel `users` dengan role global `Customer` (`tenantId: null`).
  - **Customer → Vendor Owner**: Customer yang mendaftar toko baru lewat onboarding Vendor; tetap bisa berbelanja di B2C sekaligus mengelola toko di B2B.
  - **Multi-Shop Staff (`VENDOR_STAFF` / Custom Tenant Role)**: Pengguna yang diundang ke lebih dari satu toko (`tenant_permissions` memiliki beberapa kunci `shopId`).
  - **Platform Admin / Staf (`SUPER_ADMIN`, `ADMIN`, `CS`, `STAFF_PROMO`, dll.)**: Terbatas secara eksklusif pada Admin Panel; tidak dapat memiliki `tenant_permissions` dan diblokir dari Seller Center.
- **Prakondisi**:
  - Pengguna sudah terdaftar pada tabel `users` (khusus undangan staf via `assignUserRoleToTenant`, jika email belum ada, sistem otomatis membuat akun `CUSTOMER` baru dan memancarkan event `user.staff_invited`).
  - Klien B2C mengirim `x-client-app: b2c-storefront` (atau kosong/default); klien B2B mengirim `x-client-app: b2b-portal`.

---

## 2. Diagram Alur (Sequence Diagram)

### 2.1 Upgrade Customer Menjadi Vendor Owner & Penyegaran Claims

```mermaid
sequenceDiagram
    autonumber
    actor User as Customer (di Seller Center Onboarding)
    participant B2B as Seller Center (B2B)
    participant Vendor as VendorModule (Onboarding)
    participant Contract as UserContractImpl (USER_CONTRACT)
    participant DB as PostgreSQL (larisin_users)
    participant Auth as AuthController / TokenService

    User->>B2B: Submit Formulir Buka Toko
    B2B->>Vendor: POST /api/v1/vendors/register (Access Token B2B lama: primaryRole=CUSTOMER)
    Vendor->>Contract: assignTenantRole({ userId, roleName: "Vendor Owner", tenantId: shopId })
    Contract->>Contract: Cek isPlatformAdminOrStaff(userId)
    alt Akun Admin/Staf Platform
        Contract-->>Vendor: { success: false, reason: "PLATFORM_ADMIN_FORBIDDEN" }
        Vendor-->>B2B: 403 Forbidden
    else Akun Customer / Non-Platform
        Contract->>DB: userRole.upsert({ userId, roleId: VendorOwner, tenantId: shopId })
        Contract-->>Vendor: { success: true }
        Vendor-->>B2B: 201 Created { shop }
    end

    Note over B2B,Auth: Access Token lama belum memuat tenant_permissions[shopId] (stateless 15m)

    B2B->>Auth: POST /api/v1/auth/refresh (x-client-app: b2b-portal)
    Auth->>DB: claimsService.loadUserWithClaims(userId)
    Auth-->>B2B: 200 OK + Set-Cookie lrs_b2b_at baru (primaryRole=VENDOR_OWNER, tenant_permissions[shopId]=[...])
    B2B->>Auth: GET /api/v1/auth/me (x-client-app: b2b-portal)
    Auth-->>B2B: 200 OK { id, name, role, avatarUrl, sub, email, primaryRole, global_permissions, tenant_permissions }
```

---

## 3. Tahapan Eksekusi & Aturan Bisnis

### 3.1 Struktur Aktual Respons `GET /api/v1/auth/me`

Endpoint `GET /api/v1/auth/me` (`AuthService.getCurrentUser()`) **hanya mengembalikan identitas pengguna dan klaim RBAC dari database `larisin_users`**. Endpoint ini **tidak** melakukan query lintas modul ke database Vendor dan **tidak** menyertakan objek `shop`.

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": {
    "id": "usr-uuid-001",
    "name": "Budi Santoso",
    "role": "VENDOR_OWNER",
    "avatarUrl": "https://cdn.larisin.com/files/users/usr-uuid-001/avatar/photo.webp",
    "sub": "usr-uuid-001",
    "email": "budi.santoso@example.com",
    "primaryRole": "VENDOR_OWNER",
    "global_permissions": [],
    "tenant_permissions": {
      "shop-uuid-a": ["shop:manage", "product:manage", "order:manage", "staff:manage"],
      "shop-uuid-b": ["order:read", "order:process"]
    }
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-23T16:35:00.000Z",
    "path": "/api/v1/auth/me",
    "requestId": "req-me-1",
    "durationMs": 9
  }
}
```

Untuk memperoleh detail toko (nama toko, logo, status verifikasi KYC), frontend Seller Center memanggil endpoint milik **Vendor Module** menggunakan daftar `shopId` yang tersedia di `Object.keys(user.tenant_permissions)`.

### 3.2 Prioritas Resolusi `primaryRole` (`AuthClaimsService.buildFromUser`)

`AuthClaimsService.buildFromUser()` terlebih dahulu memisahkan role dan permission global dari tenant-scoped role; izin role tenant tidak pernah masuk ke `global_permissions`. Bila akun tidak memiliki global Platform role/permission tetapi memiliki tenant access, ia ditandai sebagai Vendor berdasarkan role tenant:

```text
tenant role VENDOR_OWNER -> primaryRole VENDOR_OWNER
tenant role apa pun selain VENDOR_OWNER (preset atau custom) -> primaryRole VENDOR_STAFF
```

Jika ada Platform role/permission global, prioritas `SUPER_ADMIN > ADMIN > CS > STAFF_PROMO` menentukan `primaryRole` dan `tenant_permissions` dikosongkan. Tanpa akses tenant, service memakai role global yang tersedia atau fallback `user.role`.

### 3.3 Multi-Shop Staff Switching (`x-shop-id`)

Seorang pengguna dapat bekerja di beberapa toko sekaligus (misalnya `Vendor Owner` di Toko A dan `Operasional Gudang` di Toko B). Seluruh izinnya dirangkum sebagai peta per `tenantId` pada `tenant_permissions`:

- Saat frontend berpindah toko di *Shop Switcher*, aplikasi cukup mengubah header `x-shop-id: <shopId>` (atau parameter rute `:shopId` / `body.shopId`) tanpa perlu login ulang atau refresh token.
- `PermissionsGuard` dan decorator `@CurrentActor()` otomatis mengevaluasi izin spesifik pada `tenant_permissions[shopId]`.

### 3.4 Matriks Keputusan Dual-Role & Strict Portal Segregation

Kebijakan tunggal di `src/core/auth/portal-policy.ts` menormalkan preset dan custom tenant role melalui role sintetis `VENDOR_STAFF`. `VENDOR_ROLES` mencakup `VENDOR`, `VENDOR_OWNER`, `VENDOR_STAFF`, `ADMIN_TOKO`, `OPERASIONAL_GUDANG`, `LAYANAN_PELANGGAN`, dan `KEUANGAN_TOKO`. `isPlatformAdminOrStaff(primaryRole, globalPermissions)` bernilai `true` apabila:

- `primaryRole` (dinormalisasi huruf besar) bukan customer/vendor/non-platform role, **ATAU**
- array `global_permissions` memiliki minimal 1 elemen (`globalPermissions.length > 0`).

| Tipe Pengguna | B2C Storefront (`b2c-storefront`) | B2B Seller Center (`b2b-portal`) | Admin Panel (Global Endpoints) | `tenant_permissions` di JWT | Boleh Diberi Role Toko? |
|---|---|---|---|---|---|
| **Customer Murni** | Diizinkan | Boleh SSO → `/onboarding` buka toko | Ditolak (`403`) | `{}` | Ya (`assignTenantRole`) |
| **Customer + Vendor Owner / Staff** | Diizinkan (cookie `lrs_b2c_*`) | Diizinkan (cookie `lrs_b2b_*`) | Ditolak (`403`) | `{ [shopId]: [...] }` | Ya (bisa multi-shop) |
| **Platform Admin / Staf (`SUPER_ADMIN`, `ADMIN`, `CS`, `STAFF_PROMO`, dll.)** | Dapat login jika diperlukan, tetapi bukan seller | **Diblokir keras** (`403 SELLER_CENTER_NOT_ELIGIBLE` pada SSO & `403 INSUFFICIENT_PERMISSION` pada semua endpoint `isTenantSpecific: true`) | Diizinkan sesuai `global_permissions` | **Selalu dikosongkan (`{}`)** oleh `AuthClaimsService` | **Ditolak** (`PLATFORM_ADMIN_FORBIDDEN` / `400 BadRequestException`) |

### 3.5 Isolasi Cookie Lintas Tab Browser

Karena B2C dan B2B memakai prefix cookie terpisah (`lrs_b2c_*` vs `lrs_b2b_*`), satu pengguna dapat membuka tab belanja B2C dan tab pengelolaan toko B2B secara bersamaan di browser yang sama tanpa konflik token maupun bentrok `aud`.

---

## 4. Matriks Edge Cases, Kegagalan & Rollback

| Skenario / Edge Case | Perilaku Sistem | HTTP Status & `error.code` | Dampak / Rollback |
|---|---|---|---|
| Admin Platform mencoba buka toko (`assignTenantRole`) | `UserContractImpl.assignTenantRole()` memeriksa `isPlatformAdminOrStaff(userId)` | Return `{ success: false, reason: 'PLATFORM_ADMIN_FORBIDDEN' }` (diterjemahkan Vendor Module ke `403`) | `UserRole` tidak dibuat |
| Admin Platform mencoba assign role global non-Customer ke pengguna yang sudah punya role toko (`RolesService.assignRoleToUser`) | Ditolak oleh pengecekan anti-konflik kepentingan | `400 BAD_REQUEST` | Role user tidak berubah |
| Pengguna dengan `tenantId` yang tidak cocok dengan `role.tenantId` (data korup lintas tenant) | `AuthClaimsService.buildFromUser()` melewati entri tersebut (`if (userRole.role.tenantId && userRole.role.tenantId !== userRole.tenantId) continue`) | Izin tidak dibocorkan ke JWT | Isolasi multi-tenant tetap utuh |
| Pengguna baru selesai onboarding toko tetapi langsung memanggil endpoint toko sebelum refresh token | Access Token lama belum punya `tenant_permissions[shopId]` | `403 INSUFFICIENT_PERMISSION` | Frontend wajib memanggil `POST /auth/refresh` setelah onboarding |
| Undangan staf toko ke email yang belum pernah daftar (`assignUserRoleToTenant`) | Otomatis membuat user `CUSTOMER` dengan password acak (`DEFAULT_STAFF_PASSWORD` atau CSPRNG), assign `UserRole`, dan emit `user.staff_invited` | Return `{ success: true }` | Staf dapat mengatur kata sandi via alur pemulihan/undangan |

---

## 5. Concurrency & Race Conditions

1. **Penugasan Role Tenant Ganda Paralel (`assignTenantRole` / `assignUserRoleToTenant`)**:
   - Kedua method memakai Prisma `userRole.upsert` pada composite unique key `userId_roleId_tenantId`, sehingga pemanggilan paralel atau retry dari Vendor Module bersifat **idempoten** tanpa memicu duplikasi atau error `P2002`.
2. **Staleness Claims di JWT Selama 15 Menit**:
   - Jika seorang staf dicabut aksesnya dari Toko B melalui `revokeTenantRole()`, JWT miliknya yang masih aktif tetap memuat izin lama hingga maksimum 15 menit (atau sampai `/auth/refresh` berikutnya).

---

## 6. Observability, Audit & Domain Events

- **Domain Events (`EventEmitter2`)**:
  - `user.staff_invited`: Dipancarkan oleh `UserContractImpl.assignUserRoleToTenant()` ketika email staf baru belum ada di tabel `users` dan baru saja dibuat otomatis.
    - Payload: `{ userId, email, roleName, shopId, timestamp }`.
- **Kontrak Internal (`USER_CONTRACT`)**:
  - `assignTenantRole`, `assignUserRoleToTenant`, `hasTenantRole`, `revokeTenantRole`, `isPlatformAdminOrStaff`.
- **Sinyal Monitoring Produksi**:
  - Pantau penolakan `PLATFORM_ADMIN_FORBIDDEN` dan `403 SELLER_CENTER_NOT_ELIGIBLE` sebagai indikator audit kepatuhan *Portal Segregation*.

---

## 7. Referensi Silang

- Detail Evaluasi Guard RBAC: [RBAC Authorization](./rbac-authorization.md)
- Perpindahan Sesi B2C ke B2B: [SSO Handoff B2C ke B2B](./sso-b2c-to-b2b.md)
- Kontrak Internal & Events: [Internal Contract & Events](../30-api-reference/internal-contract-and-events.md)
- Keputusan Arsitektur Hybrid RBAC: [ADR-0002 Hybrid RBAC Global & Tenant](../90-decisions/ADR-0002-hybrid-rbac-global-and-tenant.md)
