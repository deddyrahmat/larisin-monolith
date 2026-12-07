---
title: Referensi API Role & Permission (RBAC)
module: user-module
doc_type: api-reference
status: active
owner: Core Platform / User & Identity Engineering
last_reviewed: 2026-11-23
source_of_truth:
  - src/modules/user/controller/roles.controller.ts
  - src/modules/user/service/roles.service.ts
  - src/modules/user/dto/roles.dto.ts
  - src/core/guards/permissions.guard.ts
  - src/core/auth/portal-policy.ts
  - scripts/seed/seed-user.ts
---

# Referensi API Role & Permission RBAC

Dokumen ini mencakup **5 endpoint** manajemen RBAC pada `RolesController`. Seluruh endpoint dilindungi oleh `@UseGuards(JwtAuthGuard, PermissionsGuard)` dan mendukung rute alias legacy dengan prefix ganda `/api/v1/api/...` demi kompatibilitas klien lama.

## Peta Cepat Endpoint RBAC

| No | Method | Path Kanonis | Alias Legacy | Permission Diperlukan | HTTP Sukses |
| :--- | :--- | :--- | :--- | :--- | :--- |
| 1 | `GET` | `/api/v1/permissions` | `/api/v1/api/permissions` | `role:read` atau `role:manage` | `200 OK` |
| 2 | `GET` | `/api/v1/roles` | `/api/v1/api/roles` | `role:read` atau `role:manage` | `200 OK` |
| 3 | `POST` | `/api/v1/roles` | `/api/v1/api/roles` | `role:create` atau `role:manage` | `201 Created` |
| 4 | `PUT` | `/api/v1/roles/:id` | `/api/v1/api/roles/:id` | `role:update` atau `role:manage` | `200 OK` |
| 5 | `POST` | `/api/v1/users/assign-role` | `/api/v1/api/users/assign-role` | `role:manage`, `user:manage`, atau `user:update` | `201 Created` |

## Urutan Evaluasi `PermissionsGuard`

Sebagai konteks penting saat menguji izin pada seluruh API Larisin, `PermissionsGuard` (`src/core/guards/permissions.guard.ts`) mengevaluasi izin sesuai urutan tetap berikut:

1. **Strict Portal Segregation**: Jika endpoint ditandai `isTenantSpecific: true` dan pengguna adalah Platform Admin/Staff (`isPlatformAdminOrStaff`), akses **langsung ditolak (`403 INSUFFICIENT_PERMISSION`)** — termasuk `SUPER_ADMIN`.
2. **Evaluasi Tenant**: Jika `isTenantSpecific: true` dan `shopId` ditemukan (dari `params.shopId`, `body.shopId`, atau header `X-Shop-Id`), memeriksa `tenant_permissions[shopId]` terhadap exact match, `${domain}:manage`, atau `shop:manage`.
3. **Bypass Super Admin**: Jika `isSuperAdminRole(primaryRole)` (`SUPER_ADMIN` atau `ADMIN`), akses **diizinkan** (untuk endpoint non-tenant-specific).
4. **Evaluasi Global**: Memeriksa `global_permissions` terhadap exact match, `${domain}:manage`, atau `${domain}:manage_all`.
5. **Default Deny**: Jika requirement tenant/global tidak cocok pada cakupan yang sesuai, akses ditolak; izin dari toko lain tidak menjadi fallback untuk requirement global.

> [!WARNING] Implementation Note
> `RolesService` (`src/modules/user/service/roles.service.ts`) saat ini melempar raw NestJS `BadRequestException` dan `NotFoundException` (belum bermigrasi ke `BadRequestAppException` / `NotFoundAppException`). Karena `GlobalExceptionFilter.resolveErrorCode()` memprioritaskan `payload.error` dari exception bawaan NestJS, respons error dari `RolesService` saat ini mengembalikan `error.code: "Bad Request"` (HTTP `400`) atau `error.code: "Not Found"` (HTTP `404`), bukan enum `ErrorCode.BAD_REQUEST` / `ErrorCode.ROLE_NOT_FOUND` / `ErrorCode.USER_NOT_FOUND`. Klien disarankan memeriksa `statusCode` dan `message` di samping `error.code` untuk endpoint RBAC ini.

---

## 1. Daftar Permission Terdaftar (`GET /api/v1/permissions`)

**Rute Alias Legacy**: `GET /api/v1/api/permissions`

Mengambil daftar seluruh permission sistem yang di-seed (saat ini berjumlah **`total: 56`** permission di `scripts/seed/seed-user.ts`) dengan dukungan pencarian, filter kategori, penyortiran, dan paginasi.

**Metadata Endpoint:**

- **Autentikasi**: Wajib (`JwtAuthGuard`)
- **Izin Diperlukan**: `role:read` **atau** `role:manage`
- **Rate Limit**: Global `ApiRateLimitGuard` (`public_read`: 240 req/60 dtk)

**Query Parameters (`PermissionQueryDto`):**

| Parameter | Tipe | Default | Aturan & Keterangan |
| :--- | :--- | :--- | :--- |
| `page` | `number` | `1` | Integer minimal `1`. |
| `limit` | `number` | `20` | Integer `1` sampai `100`. |
| `search` | `string` | — | Pencarian *case-insensitive* pada kolom `name` atau `description`. |
| `category` | `string` | — | Filter kategori. `'ALL'` menonaktifkan filter. `'vendor'` atau `'shop'` mencocokkan prefix `vendor:` dan `shop:`. `'system'` mencocokkan prefix `manage_` dan `setting:`. Nilai lain mencocokkan prefix `${category}:` (contoh: `user`, `role`, `product`, `order`, `wallet`). |
| `sortBy` | `string` | `'name'` | Whitelist: `'name'`, `'description'`, `'id'`. Nilai lain fallback ke `'name'`. |
| `sortOrder` | `'asc' \| 'desc'` | `'asc'` | Arah pengurutan (`@IsIn(['asc', 'desc'])`). |

**Contoh cURL:**

```bash
curl -X GET "http://localhost:8010/api/v1/permissions?page=1&limit=20&category=user&sortBy=name&sortOrder=asc" \
  -H "X-Client-App: b2b-portal" \
  -b b2b-cookies.txt
```

**Respons Sukses `200 OK`:**

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": [
    {
      "id": "perm-uuid-001",
      "name": "user:create",
      "description": "Membuat akun pengguna atau staf baru",
      "category": "user"
    },
    {
      "id": "perm-uuid-002",
      "name": "user:delete",
      "description": "Menghapus (soft-delete) akun pengguna",
      "category": "user"
    },
    {
      "id": "perm-uuid-003",
      "name": "user:manage",
      "description": "Kontrol penuh seluruh operasi manajemen pengguna",
      "category": "user"
    },
    {
      "id": "perm-uuid-004",
      "name": "user:read",
      "description": "Melihat daftar dan detail pengguna",
      "category": "user"
    },
    {
      "id": "perm-uuid-005",
      "name": "user:update",
      "description": "Memperbarui profil dan status pengguna",
      "category": "user"
    }
  ],
  "error": null,
  "meta": {
    "total": 5,
    "page": 1,
    "limit": 20,
    "totalPages": 1,
    "timestamp": "2026-11-23T11:40:00.000Z",
    "path": "/api/v1/permissions?page=1&limit=20&category=user&sortBy=name&sortOrder=asc",
    "requestId": "req-perm-list",
    "durationMs": 12
  }
}
```

> [!NOTE] Total Permission Tanpa Filter
> Jika dipanggil tanpa parameter `search` dan `category` (`GET /api/v1/permissions?page=1&limit=100`), `meta.total` mengembalikan **`56`** (seluruh taksonomi permission yang di-seed).

**Kemungkinan Error:** `400 VALIDATION_ERROR`, `401 UNAUTHORIZED`, `403 INSUFFICIENT_PERMISSION`.

---

## 2. Daftar Role (`GET /api/v1/roles`)

**Rute Alias Legacy**: `GET /api/v1/api/roles`

Mengambil daftar role beserta seluruh relasi permission-nya.

**Perilaku Filtering Aktual (`RolesService.findTenantRoles`):**

Query Prisma yang dijalankan adalah:

- Seluruh role bertipe `GLOBAL` (seperti `Super Admin`, `Customer`, `Customer Service`, `Staff Promo`), **DAN**
- Seluruh role bertipe `TENANT` bawaan sistem (`tenantId: null`, seperti `Vendor Owner`, `Vendor Staff`, `Admin Toko`), **DAN**
- Role bertipe `TENANT` kustom yang kolom `tenantId`-nya sama persis dengan query `tenantId` (jika dikirim).

**Metadata Endpoint:**

- **Autentikasi**: Wajib (`JwtAuthGuard`)
- **Izin Diperlukan**: `role:read` **atau** `role:manage`

**Query Parameters:**

| Parameter | Tipe | Wajib | Keterangan |
| :--- | :--- | :--- | :--- |
| `tenantId` | `string` | Tidak | ID toko (shop/vendor) untuk ikut menyertakan role kustom milik tenant tersebut. |

**Contoh cURL:**

```bash
curl -X GET "http://localhost:8010/api/v1/roles?tenantId=shop_001" \
  -H "X-Client-App: b2b-portal" \
  -b b2b-cookies.txt
```

**Respons Sukses `200 OK`:**

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": [
    {
      "id": "role-uuid-superadmin",
      "name": "Super Admin",
      "isSystem": true,
      "type": "GLOBAL",
      "tenantId": null,
      "permissions": [
        {
          "roleId": "role-uuid-superadmin",
          "permissionId": "perm-uuid-003",
          "permission": {
            "id": "perm-uuid-003",
            "name": "user:manage",
            "description": "Kontrol penuh seluruh operasi manajemen pengguna"
          }
        }
      ]
    },
    {
      "id": "role-uuid-custom-01",
      "name": "Kepala Gudang",
      "isSystem": false,
      "type": "TENANT",
      "tenantId": "shop_001",
      "permissions": [
        {
          "roleId": "role-uuid-custom-01",
          "permissionId": "perm-uuid-order-read",
          "permission": {
            "id": "perm-uuid-order-read",
            "name": "order:read",
            "description": "Melihat daftar dan detail pesanan"
          }
        }
      ]
    }
  ],
  "error": null,
  "meta": {
    "timestamp": "2026-11-23T11:41:00.000Z",
    "path": "/api/v1/roles?tenantId=shop_001",
    "requestId": "req-role-list",
    "durationMs": 17
  }
}
```

**Kemungkinan Error:** `401 UNAUTHORIZED`, `403 INSUFFICIENT_PERMISSION`.

---

## 3. Buat Role Baru (`POST /api/v1/roles`)

**Rute Alias Legacy**: `POST /api/v1/api/roles`

Membuat role non-sistem baru (`isSystem: false`) bertipe `GLOBAL` atau `TENANT` beserta pemetaan `role_permissions` secara atomik dalam `$transaction`.

**Metadata Endpoint:**

- **Autentikasi**: Wajib (`JwtAuthGuard`)
- **Izin Diperlukan**: `role:create` **atau** `role:manage`
- **HTTP Status Sukses**: `201 Created`

**Validasi Request Body (`CreateRoleDto`):**

| Field | Tipe | Wajib | Aturan Validasi |
| :--- | :--- | :--- | :--- |
| `name` | `string` | Ya | Tidak boleh kosong (`@IsNotEmpty`). |
| `type` | `'GLOBAL' \| 'TENANT'` | Ya | Enum `@IsEnum(['GLOBAL', 'TENANT'])`. |
| `permissions` | `string[]` | Ya | Array nama permission (contoh: `["user:read", "order:read"]`). Seluruh nama harus valid di tabel `permissions`. |
| `tenantId` | `string` | Tidak | Hanya disimpan bila `type === 'TENANT'`. Otomatis dipaksa `null` bila `type === 'GLOBAL'`. |

**Contoh cURL:**

```bash
curl -X POST http://localhost:8010/api/v1/roles \
  -H "Content-Type: application/json" \
  -H "X-Client-App: b2b-portal" \
  -b b2b-cookies.txt \
  -d '{
    "name": "Finance Auditor",
    "type": "GLOBAL",
    "permissions": ["user:read", "order:read", "wallet:read"]
  }'
```

**Respons Sukses `201 Created`:**

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Success",
  "data": {
    "id": "role-uuid-fin-auditor",
    "name": "Finance Auditor",
    "isSystem": false,
    "type": "GLOBAL",
    "tenantId": null,
    "permissions": [
      {
        "roleId": "role-uuid-fin-auditor",
        "permissionId": "perm-uuid-004",
        "permission": {
          "id": "perm-uuid-004",
          "name": "user:read",
          "description": "Melihat daftar dan detail pengguna"
        }
      }
    ]
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-23T11:42:00.000Z",
    "path": "/api/v1/roles",
    "requestId": "req-role-create",
    "durationMs": 29
  }
}
```

**Kemungkinan Error:**

| HTTP Status | `error.code` (Aktual) | Kondisi |
| :--- | :--- | :--- |
| `400` | `VALIDATION_ERROR` | Payload DTO tidak valid. |
| `400` | `"Bad Request"` *(raw NestJS)* | Satu atau lebih nama permission tidak ditemukan (`Invalid permissions: ...`). |
| `403` | `INSUFFICIENT_PERMISSION` | Tidak memiliki izin `role:create` atau `role:manage`. |

---

## 4. Perbarui Nama & Permission Role (`PUT /api/v1/roles/:id`)

**Rute Alias Legacy**: `PUT /api/v1/api/roles/:id`

Memperbarui nama dan mengganti seluruh daftar permission milik role kustom (`isSystem: false`) dalam `$transaction`. Role bawaan sistem (`isSystem: true`) dilindungi dan tidak dapat dimodifikasi.

**Metadata Endpoint:**

- **Autentikasi**: Wajib (`JwtAuthGuard`)
- **Izin Diperlukan**: `role:update` **atau** `role:manage`

**Validasi Request Body (`UpdateRoleDto`):**

| Field | Tipe | Wajib | Aturan Validasi |
| :--- | :--- | :--- | :--- |
| `name` | `string` | Tidak | Nama baru role (jika kosong, mempertahankan `role.name` lama). |
| `permissions` | `string[]` | Ya | Daftar lengkap permission baru (menggantikan seluruh pemetaan lama via `deleteMany` + `createMany`). |

**Contoh cURL:**

```bash
curl -X PUT http://localhost:8010/api/v1/roles/role-uuid-fin-auditor \
  -H "Content-Type: application/json" \
  -H "X-Client-App: b2b-portal" \
  -b b2b-cookies.txt \
  -d '{
    "name": "Senior Finance Auditor",
    "permissions": ["user:read", "order:read", "wallet:read", "withdrawal:read"]
  }'
```

**Respons Sukses `200 OK`:**

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": {
    "id": "role-uuid-fin-auditor",
    "name": "Senior Finance Auditor",
    "isSystem": false,
    "type": "GLOBAL",
    "tenantId": null,
    "permissions": [
      {
        "roleId": "role-uuid-fin-auditor",
        "permissionId": "perm-uuid-004",
        "permission": {
          "id": "perm-uuid-004",
          "name": "user:read",
          "description": "Melihat daftar dan detail pengguna"
        }
      }
    ]
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-23T11:43:00.000Z",
    "path": "/api/v1/roles/role-uuid-fin-auditor",
    "requestId": "req-role-update",
    "durationMs": 31
  }
}
```

**Kemungkinan Error:**

| HTTP Status | `error.code` (Aktual) | Kondisi |
| :--- | :--- | :--- |
| `400` | `"Bad Request"` *(raw NestJS)* | Role adalah system role (`Cannot modify system roles`) atau terdapat nama permission tidak valid. |
| `403` | `INSUFFICIENT_PERMISSION` | Tidak memiliki izin `role:update` atau `role:manage`. |
| `404` | `"Not Found"` *(raw NestJS)* | Role dengan `:id` tidak ditemukan (`Role with ID ... not found`). |

---

## 5. Tetapkan Role ke Pengguna (`POST /api/v1/users/assign-role`)

**Rute Alias Legacy**: `POST /api/v1/api/users/assign-role`

Menetapkan role `GLOBAL` atau `TENANT` kepada seorang pengguna dengan penegakan ketat **Strict Portal Segregation (Anti-Conflict-of-Interest Policy)**:

- Pengguna yang memiliki role `TENANT` (Pemilik/Staf Toko) **ditolak** saat akan diberi role `GLOBAL` selain `CUSTOMER`.
- Pengguna yang memiliki role `GLOBAL` selain `CUSTOMER` (Admin/Staf Platform) **ditolak** saat akan diberi role `TENANT`.
- Untuk role `GLOBAL`, pemetaan role global lama dihapus terlebih dahulu dan kolom `users.role` langsung diperbarui agar peran baru aktif efektif pada penerbitan token berikutnya.

**Metadata Endpoint:**

- **Autentikasi**: Wajib (`JwtAuthGuard`)
- **Izin Diperlukan**: `role:manage`, `user:manage`, **atau** `user:update`
- **HTTP Status Sukses**: `201 Created`

**Validasi Request Body (`AssignRoleDto`):**

| Field | Tipe | Wajib | Aturan Validasi |
| :--- | :--- | :--- | :--- |
| `userId` | `string` | Ya | ID pengguna target (`@IsNotEmpty`). |
| `roleId` | `string` | Ya | UUID role target (`@IsNotEmpty`). |
| `tenantId` | `string` | Wajib jika `role.type === 'TENANT'` | ID toko/vendor. Otomatis diset `null` jika `role.type === 'GLOBAL'`. |

**Contoh cURL:**

```bash
curl -X POST http://localhost:8010/api/v1/users/assign-role \
  -H "Content-Type: application/json" \
  -H "X-Client-App: b2b-portal" \
  -b b2b-cookies.txt \
  -d '{
    "userId": "usr_clx9staff01",
    "roleId": "role-uuid-fin-auditor"
  }'
```

**Respons Sukses `201 Created`:**

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Success",
  "data": {
    "id": "ur-uuid-9001",
    "userId": "usr_clx9staff01",
    "roleId": "role-uuid-fin-auditor",
    "tenantId": null,
    "role": {
      "id": "role-uuid-fin-auditor",
      "name": "Senior Finance Auditor",
      "isSystem": false,
      "type": "GLOBAL",
      "tenantId": null
    },
    "user": {
      "id": "usr_clx9staff01",
      "email": "dewi.cs@larisin.com",
      "name": "Dewi CS Lead"
    }
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-23T11:45:00.000Z",
    "path": "/api/v1/users/assign-role",
    "requestId": "req-role-assign",
    "durationMs": 27
  }
}
```

**Contoh Error Envelope (`400` — Pelanggaran Strict Portal Segregation):**

```json
{
  "success": false,
  "statusCode": 400,
  "message": "Akun Admin/Staf Platform tidak diperbolehkan memiliki peran toko (Vendor/Staf).",
  "data": null,
  "error": {
    "code": "Bad Request",
    "details": null
  },
  "meta": {
    "timestamp": "2026-11-23T11:45:20.000Z",
    "path": "/api/v1/users/assign-role",
    "requestId": "req-role-seg"
  }
}
```

**Kemungkinan Error:**

| HTTP Status | `error.code` (Aktual) | Kondisi |
| :--- | :--- | :--- |
| `400` | `VALIDATION_ERROR` | `userId` atau `roleId` kosong. |
| `400` | `"Bad Request"` *(raw NestJS)* | Role bertipe `TENANT` tanpa `tenantId`, atau melanggar kebijakan Strict Portal Segregation. |
| `403` | `INSUFFICIENT_PERMISSION` | Tidak memiliki izin `role:manage`, `user:manage`, atau `user:update`. |
| `404` | `"Not Found"` *(raw NestJS)* | User atau Role tidak ditemukan. |

---

## Dokumen Terkait

- [Alur Otorisasi RBAC](../20-business-flows/rbac-authorization.md)
- [Katalog 56 Permission](../40-security/permission-catalog.md)
- [Panduan Melindungi Endpoint](../50-guides/protecting-an-endpoint.md)
- [Panduan Menambah Permission Baru](../50-guides/adding-a-new-permission.md)
