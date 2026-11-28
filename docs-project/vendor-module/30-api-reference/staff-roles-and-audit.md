---
title: API Reference — Staf Toko, Peran Kustom & Audit Trail
module: vendor-module
doc_type: api-reference
status: active
owner: Core Platform / Vendor & Seller Operations Engineering
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/vendor/controller/vendor-staff.controller.ts
  - src/modules/vendor/dto/vendor-staff.dto.ts
  - src/modules/vendor/service/vendor-staff.service.ts
  - src/modules/vendor/domain/vendor-preset-roles.ts
  - src/modules/vendor/service/shop-activity-audit.listener.ts
  - src/core/audit/shop-audit.publisher.ts
---

# API Reference: Staf Toko, Peran Kustom & Audit Trail

Dokumen ini mencakup seluruh **17 endpoint** pada `VendorStaffController` (`/api/v1/vendors`) yang mengatur:

- Resolusi konteks sesi multi-toko untuk Seller Center (`/vendors/me/context`).
- Alur undangan staf (verifikasi publik, aktivasi mandiri + auto-login cookie `b2b-portal`, penerimaan undangan akun lama, kirim ulang, dan pencabutan).
- Manajemen **5 Preset Role** sistem dan **Custom Role** terisolasi per tenant (`shopId`).
- Manajemen anggota staf (`ACTIVE`, `SUSPENDED`, `REVOKED`, pemberhentian).
- Riwayat audit aktivitas toko (`ShopActivityLog`) dan ekspor laporan binary XLSX/CSV.

---

## Ringkasan 17 Endpoint

| # | Method | Path (`/api/v1/...`) | Guards & Permission | Rate Tier | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| 1 | `GET` | `/vendors/me/context` | `JwtAuthGuard` (non-Admin Platform) | `public_read` (240/m) | `200 OK` |
| 2 | `GET` | `/vendors/staff/invitations/verify` | Publik | `public_read` (240/m) | `200 OK` |
| 3 | `POST` | `/vendors/staff/invitations/activate` | Publik (menulis cookie `b2b-portal`) | `mutation` (90/m) | `200 OK` |
| 4 | `POST` | `/vendors/staff/invitations/accept` | `JwtAuthGuard` (non-Admin Platform) | `mutation` (90/m) | `200 OK` |
| 5 | `GET` | `/vendors/:shopId/roles` | `JwtAuthGuard`, `PermissionsGuard` (`shop:read`, Tenant) | `public_read` (240/m) | `200 OK` |
| 6 | `POST` | `/vendors/:shopId/roles` | `JwtAuthGuard`, `PermissionsGuard` (`staff:manage`, Tenant) | `mutation` (90/m) | `201 Created` |
| 7 | `PATCH` | `/vendors/:shopId/roles/:roleId` | `JwtAuthGuard`, `PermissionsGuard` (`staff:manage`, Tenant) | `mutation` (90/m) | `200 OK` |
| 8 | `DELETE` | `/vendors/:shopId/roles/:roleId` | `JwtAuthGuard`, `PermissionsGuard` (`staff:manage`, Tenant) | `mutation` (90/m) | `200 OK` |
| 9 | `GET` | `/vendors/:shopId/staff` | `JwtAuthGuard`, `PermissionsGuard` (`staff:manage`, Tenant) | `public_read` (240/m) | `200 OK` |
| 10 | `GET` | `/vendors/:shopId/staff/invitations` | `JwtAuthGuard`, `PermissionsGuard` (`staff:manage`, Tenant) | `public_read` (240/m) | `200 OK` |
| 11 | `POST` | `/vendors/:shopId/staff/invitations` | `JwtAuthGuard`, `PermissionsGuard` (`staff:manage`, Tenant) | `mutation` (90/m) | `201 Created` |
| 12 | `POST` | `/vendors/:shopId/staff/invitations/:inviteId/resend` | `JwtAuthGuard`, `PermissionsGuard` (`staff:manage`, Tenant) | `mutation` (90/m) | `200 OK` |
| 13 | `DELETE` | `/vendors/:shopId/staff/invitations/:inviteId` | `JwtAuthGuard`, `PermissionsGuard` (`staff:manage`, Tenant) | `mutation` (90/m) | `200 OK` |
| 14 | `PATCH` | `/vendors/:shopId/staff/:memberId` | `JwtAuthGuard`, `PermissionsGuard` (`staff:manage`, Tenant) | `mutation` (90/m) | `200 OK` |
| 15 | `DELETE` | `/vendors/:shopId/staff/:memberId` | `JwtAuthGuard`, `PermissionsGuard` (`staff:manage`, Tenant) | `mutation` (90/m) | `200 OK` |
| 16 | `GET` | `/vendors/:shopId/activity-logs` | `JwtAuthGuard`, `PermissionsGuard` (`shop:read`, Tenant) | `public_read` (240/m) | `200 OK` |
| 17 | `GET` | `/vendors/:shopId/activity-logs/export` | `JwtAuthGuard`, `PermissionsGuard` (`report:read`, Tenant) | `public_read` (240/m) | `200 OK` (Binary) |

---

## Preset Roles & Whitelist Permission Custom Role

### 5 Preset Role Sistem (`VENDOR_PRESET_ROLES`)

| Nama Peran | Kategori | Daftar Permission |
| :--- | :--- | :--- |
| `Vendor Owner` | `OWNER` | Seluruh 19 izin: `shop:read`, `shop:update`, `shop:courier:manage`, `product:{read,create,update,delete}`, `order:{read,process,ship,cancel}`, `wallet:read`, `wallet:bank:manage`, `wallet:withdrawal:request`, `promotion:manage`, `chat:{read,reply}`, `report:read`, `staff:manage`. |
| `Admin Toko` | `ADMIN` | 15 izin: seluruh izin operasional kecuali `wallet:*` dan `staff:manage`. |
| `Operasional Gudang` | `WAREHOUSE` | 6 izin: `shop:read`, `product:read`, `product:update`, `order:read`, `order:process`, `order:ship`. |
| `Layanan Pelanggan` | `CS` | 5 izin: `shop:read`, `product:read`, `order:read`, `chat:read`, `chat:reply`. |
| `Keuangan Toko` | `FINANCE` | 5 izin: `shop:read`, `order:read`, `wallet:read`, `wallet:withdrawal:request`, `report:read`. |

### Whitelist Permission untuk Custom Role (17 Izin)

Peran kustom hanya boleh memilih izin dari daftar berikut (izin `wallet:bank:manage` dan `staff:manage` secara sengaja **dikecualikan** agar hanya pemilik toko yang dapat mengelola rekening bank dan struktur staf):

- `shop:read`, `shop:update`, `shop:courier:manage`
- `product:read`, `product:create`, `product:update`, `product:delete`
- `order:read`, `order:process`, `order:ship`, `order:cancel`
- `promotion:manage`, `chat:read`, `chat:reply`
- `wallet:read`, `wallet:withdrawal:request`, `report:read`

---

## Bagian A: Konteks Sesi & Alur Undangan Staf

### 1. Konteks Sesi Toko Pengguna (`GET /api/v1/vendors/me/context`)

Mengembalikan daftar seluruh toko yang dapat diakses pengguna (sebagai Owner maupun Staf `ACTIVE`), toko aktif terpilih (berdasarkan query opsional `?shopId=...`, fallback ke indeks `0`), serta batas kuota efektif dari `PlatformSettingsContract`.

- **Query Opsional**: `shopId` (string) — memilih toko aktif pada multi-toko.

```bash
curl -X GET "http://localhost:8010/api/v1/vendors/me/context?shopId=cm3abc1230001" \
  -H "Authorization: Bearer <ACCESS_TOKEN>"
```

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": {
    "hasShop": true,
    "activeShop": {
      "shopId": "cm3abc1230001",
      "shopName": "Toko Berkah Elektronik",
      "shopSlug": "toko-berkah-elektronik-a7k2",
      "logoUrl": "https://cdn.larisin.com/vendors/cm3abc1230001/logo/logo.png",
      "status": "ACTIVE_VERIFIED",
      "isOwner": true,
      "roleName": "Vendor Owner",
      "permissions": ["shop:read", "shop:update", "staff:manage"],
      "limits": {
        "maxStaff": 10,
        "maxCustomRoles": 5,
        "inviteExpiryHours": 72,
        "retentionDays": 180
      }
    },
    "accessibleShops": [
      {
        "shopId": "cm3abc1230001",
        "shopName": "Toko Berkah Elektronik",
        "shopSlug": "toko-berkah-elektronik-a7k2",
        "logoUrl": "https://cdn.larisin.com/vendors/cm3abc1230001/logo/logo.png",
        "status": "ACTIVE_VERIFIED",
        "isOwner": true,
        "roleName": "Vendor Owner",
        "permissions": ["shop:read", "shop:update", "staff:manage"]
      }
    ]
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T08:40:00.000Z",
    "path": "/api/v1/vendors/me/context?shopId=cm3abc1230001",
    "requestId": "req-stf-01",
    "durationMs": 11
  }
}
```

> [!NOTE] Pengguna Tanpa Toko
> Jika pengguna belum memiliki toko dan bukan staf aktif mana pun, respons mengembalikan `data: { "hasShop": false, "activeShop": null, "accessibleShops": [] }`. Jika pemanggil adalah Admin/Staf Platform, mengembalikan `403 SELLER_CENTER_NOT_ELIGIBLE`.

---

### 2. Verifikasi Token Undangan Publik (`GET /api/v1/vendors/staff/invitations/verify`)

Memvalidasi raw token undangan (di-hash dengan SHA-256 terhadap `ShopStaffInvitation.tokenHash`) untuk menampilkan preview halaman aktivasi/penerimaan undangan di frontend B2B. Mengembalikan `userExists` agar UI tahu apakah harus mengarahkan ke `/activate` (pengguna baru) atau login + `/accept` (pengguna lama).

- **Query Wajib**: `token` (string 64 karakter hex).

```bash
curl -X GET "http://localhost:8010/api/v1/vendors/staff/invitations/verify?token=<RAW_INVITE_TOKEN>"
```

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": {
    "isValid": true,
    "shop": {
      "id": "cm3abc1230001",
      "name": "Toko Berkah Elektronik",
      "logoUrl": "https://cdn.larisin.com/vendors/cm3abc1230001/logo/logo.png",
      "city": "Jakarta Selatan"
    },
    "email": "staf.gudang@example.com",
    "name": "Rina Wijaya",
    "roleName": "Operasional Gudang",
    "expiresAt": "2026-11-27T08:00:00.000Z",
    "userExists": false
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T08:41:00.000Z",
    "path": "/api/v1/vendors/staff/invitations/verify?token=...",
    "requestId": "req-stf-02",
    "durationMs": 9
  }
}
```

- **Error**: `404 NOT_FOUND` (token tidak valid), `400 BAD_REQUEST` (status bukan `PENDING` atau sudah kedaluwarsa — otomatis diperbarui ke `EXPIRED`).

---

### 3. Aktivasi Akun Staf Baru (`POST /api/v1/vendors/staff/invitations/activate`)

Endpoint publik untuk calon staf yang **belum memiliki akun** di Larisin. Membuat akun baru via `userContract.createStaffUser()`, membuat `ShopMember` berstatus `ACTIVE`, menyinkronkan tenant role, mencatat audit `STAFF_INVITATION_ACCEPTED`, menerbitkan token sesi audience `b2b-portal`, dan **menulis HttpOnly cookies `b2b-portal`** via `AuthCookieService.write(response, 'b2b-portal', ...)`.

#### Request Body (`ActivateStaffInvitationDto`)

| Field | Tipe | Wajib? | Aturan Validasi |
| :--- | :--- | :--- | :--- |
| `token` | `string` | Ya | `@IsString() @IsNotEmpty()`. |
| `password` | `string` | Ya | `@IsString() @IsNotEmpty()` (di-hash bcryptjs cost 10). |
| `name` | `string` | Opsional | Override nama staf (fallback ke `invitation.name` atau prefix email). |
| `phoneNumber` | `string` | Opsional | Nomor telepon staf baru. |

```bash
curl -X POST "http://localhost:8010/api/v1/vendors/staff/invitations/activate" \
  -H "Content-Type: application/json" \
  -d '{
    "token": "<RAW_INVITE_TOKEN>",
    "password": "PasswordKuat#2026",
    "name": "Rina Wijaya",
    "phoneNumber": "081234567890"
  }'
```

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": {
    "message": "Selamat! Akun staf Anda berhasil diaktifkan.",
    "user": {
      "id": "usr_stf_01",
      "email": "staf.gudang@example.com",
      "name": "Rina Wijaya",
      "role": "CUSTOMER",
      "primaryRole": "Operasional Gudang",
      "shopId": "cm3abc1230001",
      "shopName": "Toko Berkah Elektronik"
    },
    "tokens": {
      "accessToken": "<JWT_ACCESS_TOKEN>",
      "refreshToken": "<JWT_REFRESH_TOKEN>"
    }
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T08:42:00.000Z",
    "path": "/api/v1/vendors/staff/invitations/activate",
    "requestId": "req-stf-03",
    "durationMs": 118
  }
}
```

- **Error**: `404 NOT_FOUND` (token salah), `400 BAD_REQUEST` (tidak `PENDING` / kedaluwarsa), `409 CONFLICT` (email sudah terdaftar — arahkan ke login + `/accept`).

---

### 4. Terima Undangan Akun Existing (`POST /api/v1/vendors/staff/invitations/accept`)

Untuk calon staf yang sudah memiliki akun Larisin dan sedang login. Memastikan `actor.email === invitation.email` (case-insensitive) dan pemanggil bukan Admin/Staf Platform.

#### Request Body (`AcceptStaffInvitationDto`)

| Field | Tipe | Wajib? | Aturan Validasi |
| :--- | :--- | :--- | :--- |
| `token` | `string` | Ya | `@IsString() @IsNotEmpty()`. |
| `password` | `string` | Opsional | Diterima DTO namun tidak dipakai oleh `acceptInvitation`. |

```bash
curl -X POST "http://localhost:8010/api/v1/vendors/staff/invitations/accept" \
  -H "Authorization: Bearer <ACCESS_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{ "token": "<RAW_INVITE_TOKEN>" }'
```

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": {
    "message": "Selamat! Anda telah resmi bergabung sebagai staf toko.",
    "shopId": "cm3abc1230001",
    "roleName": "Operasional Gudang"
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T08:43:00.000Z",
    "path": "/api/v1/vendors/staff/invitations/accept",
    "requestId": "req-stf-04",
    "durationMs": 32
  }
}
```

- **Error**: `403 SELLER_CENTER_NOT_ELIGIBLE` (Admin/Staf Platform), `403 FORBIDDEN` (email login tidak cocok dengan email undangan), `404 NOT_FOUND`, `400 BAD_REQUEST` (tidak `PENDING` / kedaluwarsa).

---

## Bagian B: Manajemen Peran (Preset & Custom Roles)

### 5. Daftar Peran Tersedia (`GET /api/v1/vendors/:shopId/roles`)

Mengembalikan 5 preset sistem (`isCustom: false`) digabung dengan seluruh peran kustom yang terikat pada `tenantId = shopId` (`isCustom: true`).

- **Permission**: `shop:read` (`isTenantSpecific: true`)

```bash
curl -X GET "http://localhost:8010/api/v1/vendors/cm3abc1230001/roles" \
  -H "Authorization: Bearer <ACCESS_TOKEN>"
```

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": [
    {
      "name": "Vendor Owner",
      "category": "OWNER",
      "description": "Pemilik Toko dengan akses penuh ke seluruh fitur, rekening bank, dan staf.",
      "isSystem": true,
      "isCustom": false,
      "tenantId": null,
      "id": "Vendor Owner",
      "permissions": ["shop:read", "shop:update", "staff:manage"]
    },
    {
      "name": "Kasir Shift Malam",
      "category": "CUSTOM",
      "description": "Khusus cek order dan balas chat malam",
      "isSystem": false,
      "isCustom": true,
      "tenantId": "cm3abc1230001",
      "id": "role_custom_01",
      "permissions": ["shop:read", "order:read", "chat:read", "chat:reply"]
    }
  ],
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T08:44:00.000Z",
    "path": "/api/v1/vendors/cm3abc1230001/roles",
    "requestId": "req-stf-05",
    "durationMs": 14
  }
}
```

---

### 6. Buat Peran Kustom (`POST /api/v1/vendors/:shopId/roles`)

Membuat peran kustom terisolasi pada `shopId` melalui `userContract.createTenantCustomRole()`. Memvalidasi kuota `maxCustomRolesQuota`, melarang 8 nama peran sistem yang dilindungi (`Vendor Owner`, `Admin Toko`, `Operasional Gudang`, `Layanan Pelanggan`, `Keuangan Toko`, `Super Admin`, `Admin`, `Customer`), dan memvalidasi whitelist 17 izin.

- **Permission**: `staff:manage` (`isTenantSpecific: true`)

#### Request Body (`CreateCustomRoleDto`)

| Field | Tipe | Wajib? | Aturan Validasi |
| :--- | :--- | :--- | :--- |
| `name` | `string` | Ya | `@IsString() @IsNotEmpty()`, tidak boleh sama dengan nama sistem. |
| `permissions` | `string[]` | Ya | `@IsArray() @ArrayMinSize(1) @IsString({ each: true })`, harus subset dari 17 izin whitelist. |
| `description` | `string` | Opsional | Deskripsi peran. |

```bash
curl -X POST "http://localhost:8010/api/v1/vendors/cm3abc1230001/roles" \
  -H "Authorization: Bearer <ACCESS_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "Kasir Shift Malam",
    "description": "Khusus cek order dan balas chat malam",
    "permissions": ["shop:read", "order:read", "chat:read", "chat:reply"]
  }'
```

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Success",
  "data": {
    "message": "Peran kustom berhasil dibuat untuk toko Anda",
    "role": {
      "id": "role_custom_01",
      "tenantId": "cm3abc1230001",
      "name": "Kasir Shift Malam",
      "description": "Khusus cek order dan balas chat malam",
      "permissions": ["shop:read", "order:read", "chat:read", "chat:reply"],
      "category": "CUSTOM",
      "isCustom": true
    }
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T08:45:00.000Z",
    "path": "/api/v1/vendors/cm3abc1230001/roles",
    "requestId": "req-stf-06",
    "durationMs": 28
  }
}
```

---

### 7. Perbarui Peran Kustom (`PATCH /api/v1/vendors/:shopId/roles/:roleId`)

Memperbarui nama, deskripsi, atau daftar izin peran kustom toko. Jika nama berubah, otomatis melakukan *cascade update* pada `ShopMember.roleNameSnapshot` dan `ShopStaffInvitation.roleId` (status `PENDING`).

- **Permission**: `staff:manage` (`isTenantSpecific: true`)
- **Request Body (`UpdateCustomRoleDto`)**: `name?`, `permissions?`, `description?` (semua opsional).

```bash
curl -X PATCH "http://localhost:8010/api/v1/vendors/cm3abc1230001/roles/role_custom_01" \
  -H "Authorization: Bearer <ACCESS_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "CS Shift Malam",
    "permissions": ["shop:read", "order:read", "chat:read", "chat:reply", "product:read"]
  }'
```

Respons `200 OK` mengembalikan `data: { message, role: { ...updated, category: "CUSTOM", isCustom: true } }`.

---

### 8. Hapus Peran Kustom (`DELETE /api/v1/vendors/:shopId/roles/:roleId`)

Menghapus peran kustom milik `shopId` (pencarian mendukung `role.id` maupun `role.name`). Ditolak (`400 BAD_REQUEST`) jika masih digunakan oleh staf `ACTIVE` atau undangan `PENDING`.

- **Permission**: `staff:manage` (`isTenantSpecific: true`)

```bash
curl -X DELETE "http://localhost:8010/api/v1/vendors/cm3abc1230001/roles/role_custom_01" \
  -H "Authorization: Bearer <ACCESS_TOKEN>"
```

Respons `200 OK`: `data: { "message": "Peran kustom \"CS Shift Malam\" berhasil dihapus dari toko Anda" }`.

---

## Bagian C: Manajemen Staf & Undangan Toko

### 9. Daftar Anggota Staf Toko (`GET /api/v1/vendors/:shopId/staff`)

Mengembalikan daftar anggota staf toko yang diperkaya profil user (`name`, `email`, `phoneNumber`) dan daftar `permissionsList` efektif.

- **Permission**: `staff:manage` (`isTenantSpecific: true`)
- **Query (`StaffQueryDto`)**: `page` (default `1`), `limit` (default `20`, max `100`), `status` (`ACTIVE | SUSPENDED | REVOKED`), `search?` (string).

```bash
curl -X GET "http://localhost:8010/api/v1/vendors/cm3abc1230001/staff?page=1&limit=20&status=ACTIVE" \
  -H "Authorization: Bearer <ACCESS_TOKEN>"
```

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": {
    "items": [
      {
        "id": "mem_01",
        "shopId": "cm3abc1230001",
        "userId": "usr_stf_01",
        "name": "Rina Wijaya",
        "email": "staf.gudang@example.com",
        "phoneNumber": "081234567890",
        "roleName": "Operasional Gudang",
        "jobTitle": "Kepala Gudang",
        "isOwner": false,
        "permissionsList": ["shop:read", "product:read", "product:update", "order:read", "order:process", "order:ship"],
        "status": "ACTIVE",
        "joinedAt": "2026-11-24T08:42:00.000Z"
      }
    ],
    "total": 1,
    "page": 1,
    "limit": 20,
    "totalPages": 1
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T08:46:00.000Z",
    "path": "/api/v1/vendors/cm3abc1230001/staff?page=1&limit=20&status=ACTIVE",
    "requestId": "req-stf-09",
    "durationMs": 18
  }
}
```

---

### 10. Daftar Undangan Staf Pending (`GET /api/v1/vendors/:shopId/staff/invitations`)

Mengembalikan seluruh undangan berstatus `PENDING` milik toko, diurutkan terbaru (`createdAt DESC`).

- **Permission**: `staff:manage` (`isTenantSpecific: true`)

```bash
curl -X GET "http://localhost:8010/api/v1/vendors/cm3abc1230001/staff/invitations" \
  -H "Authorization: Bearer <ACCESS_TOKEN>"
```

Respons `200 OK` mengembalikan `data: Array<{ id, shopId, email, name, roleName, jobTitle, status, expiresAt, createdAt }>`.

---

### 11. Kirim Undangan Staf Baru (`POST /api/v1/vendors/:shopId/staff/invitations`)

Membuat undangan staf baru, membatalkan undangan `PENDING` sebelumnya untuk email yang sama, menyimpan SHA-256 hash token di database, mencatat audit `STAFF_INVITED`, dan memancarkan event `user.staff_invited` untuk pengiriman email.

- **Permission**: `staff:manage` (`isTenantSpecific: true`)

#### Request Body (`CreateStaffInvitationDto`)

| Field | Tipe | Wajib? | Aturan Validasi |
| :--- | :--- | :--- | :--- |
| `email` | `string` | Ya | `@IsEmail() @IsNotEmpty()`. |
| `roleName` | `string` | Ya | Harus cocok dengan salah satu preset atau peran kustom milik `shopId` ini. |
| `name` | `string` | Opsional | Fallback ke bagian sebelum `@` pada email. |
| `jobTitle` | `string` | Opsional | Jabatan internal opsional. |
| `permissionsList` | `string[]` | Opsional | Diterima DTO, tidak digunakan oleh service (lihat Implementation Note). |

```bash
curl -X POST "http://localhost:8010/api/v1/vendors/cm3abc1230001/staff/invitations" \
  -H "Authorization: Bearer <ACCESS_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{
    "email": "staf.baru@example.com",
    "name": "Andi Pratama",
    "roleName": "Admin Toko",
    "jobTitle": "Store Manager"
  }'
```

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Success",
  "data": {
    "message": "Undangan staf berhasil dibuat",
    "invitation": {
      "id": "inv_01",
      "email": "staf.baru@example.com",
      "name": "Andi Pratama",
      "roleName": "Admin Toko",
      "expiresAt": "2026-11-27T08:47:00.000Z",
      "token": "9f86d081884c7d659a2feaa0c55ad015...",
      "inviteUrl": "http://localhost:4000/accept-invite?token=9f86d081884c7d659a2feaa0c55ad015..."
    }
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T08:47:00.000Z",
    "path": "/api/v1/vendors/cm3abc1230001/staff/invitations",
    "requestId": "req-stf-11",
    "durationMs": 36
  }
}
```

- **Error**: `400 BAD_REQUEST` (kuota penuh, role tidak valid, email adalah pemilik toko), `403 FORBIDDEN` (email adalah Admin/Staf Platform), `409 CONFLICT` (sudah menjadi staf aktif), `404 SHOP_NOT_FOUND`.

---

### 12. Kirim Ulang Undangan (`POST /api/v1/vendors/:shopId/staff/invitations/:inviteId/resend`)

Menghasilkan token baru, mereset `expiresAt` (`inviteExpiryHours`, default 72 jam) serta `status: PENDING`, mengirim ulang event `user.staff_invited`, dan mencatat audit `STAFF_INVITATION_RESENT`. Ditolak (`400`) jika undangan sudah `ACCEPTED`.

- **Permission**: `staff:manage` (`isTenantSpecific: true`)

```bash
curl -X POST "http://localhost:8010/api/v1/vendors/cm3abc1230001/staff/invitations/inv_01/resend" \
  -H "Authorization: Bearer <ACCESS_TOKEN>"
```

Respons `200 OK` memiliki bentuk yang sama dengan `inviteStaff`, dengan `data.message: "Undangan staf berhasil diperbarui dan dikirim ulang"` serta `token` dan `inviteUrl` baru.

---

### 13. Batalkan / Cabut Undangan (`DELETE /api/v1/vendors/:shopId/staff/invitations/:inviteId`)

Mengubah status undangan dari `PENDING` menjadi `CANCELLED` dan mencatat audit `STAFF_INVITATION_REVOKED`.

- **Permission**: `staff:manage` (`isTenantSpecific: true`)

```bash
curl -X DELETE "http://localhost:8010/api/v1/vendors/cm3abc1230001/staff/invitations/inv_01" \
  -H "Authorization: Bearer <ACCESS_TOKEN>"
```

Respons `200 OK`: `data: { "message": "Undangan berhasil dibatalkan" }`.

---

### 14. Perbarui Peran atau Status Staf (`PATCH /api/v1/vendors/:shopId/staff/:memberId`)

Mengubah `roleName` (preset/custom milik toko ini) atau `status` (`ACTIVE`, `SUSPENDED`, `REVOKED`) anggota staf, menyinkronkan peran tenant di `UserModule`, dan mencatat audit `STAFF_UPDATED`.

- **Permission**: `staff:manage` (`isTenantSpecific: true`)
- **Request Body (`UpdateStaffMemberDto`)**: `roleName?`, `status?`, `permissionsList?` (tidak dipakai di service).

```bash
curl -X PATCH "http://localhost:8010/api/v1/vendors/cm3abc1230001/staff/mem_01" \
  -H "Authorization: Bearer <ACCESS_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{
    "roleName": "Admin Toko",
    "status": "ACTIVE"
  }'
```

Respons `200 OK` mengembalikan record `ShopMember` yang telah diperbarui.

---

### 15. Hapus / Berhentikan Staf (`DELETE /api/v1/vendors/:shopId/staff/:memberId`)

Menghapus record `ShopMember`, mencabut peran tenant via `userContract.revokeTenantRole()`, dan mencatat audit `STAFF_REMOVED`.

- **Permission**: `staff:manage` (`isTenantSpecific: true`)

```bash
curl -X DELETE "http://localhost:8010/api/v1/vendors/cm3abc1230001/staff/mem_01" \
  -H "Authorization: Bearer <ACCESS_TOKEN>"
```

Respons `200 OK`: `data: { "message": "Anggota staf berhasil diberhentikan dari toko" }`.

---

## Bagian D: Audit Trail & Ekspor Laporan

### 16. Riwayat Log Aktivitas Toko (`GET /api/v1/vendors/:shopId/activity-logs`)

Mengambil log audit toko (`ShopActivityLog`) terpaginasi. Apabila `startDate` dan `endDate` tidak dikirim, query otomatis membatasi ke **30 hari terakhir**.

- **Permission**: `shop:read` (`isTenantSpecific: true`)

#### Query Parameters (`ActivityLogQueryDto`)

| Parameter | Tipe | Default | Keterangan |
| :--- | :--- | :--- | :--- |
| `page` | `number` | `1` | Minimal `1`. |
| `limit` | `number` | `20` | Range `1..100`. |
| `category` | `ActivityLogCategory` | — | `PRODUCT`, `PROMOTION`, `ORDER`, `STAFF`, `SHOP`, `FINANCE`. |
| `actorUserId` | `string` | — | Filter berdasarkan ID pelaku. |
| `startDate` | `string` | 30 hari lalu | Tanggal awal ISO/YYYY-MM-DD. |
| `endDate` | `string` | — | Tanggal akhir (jika `<= 10` karakter otomatis di-set ke `23:59:59.999`). |
| `search` | `string` | — | Pencarian case-insensitive pada `action`, `targetLabel`, `actorNameSnapshot`, `actorEmailSnapshot`. |

```bash
curl -X GET "http://localhost:8010/api/v1/vendors/cm3abc1230001/activity-logs?category=STAFF&page=1&limit=20" \
  -H "Authorization: Bearer <ACCESS_TOKEN>"
```

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": {
    "items": [
      {
        "id": "log_01",
        "shopId": "cm3abc1230001",
        "actorUserId": "usr_01",
        "actorNameSnapshot": "Budi Santoso",
        "actorEmailSnapshot": "budi@example.com",
        "actorRoleSnapshot": "Vendor Owner",
        "category": "STAFF",
        "action": "STAFF_INVITED",
        "targetType": "STAFF_INVITATION",
        "targetId": "inv_01",
        "targetLabel": "staf.baru@example.com",
        "changes": null,
        "ipAddress": "127.0.0.1",
        "userAgent": "Mozilla/5.0...",
        "traceId": "req-stf-11",
        "createdAt": "2026-11-24T08:47:00.120Z"
      }
    ],
    "total": 1,
    "page": 1,
    "limit": 20,
    "totalPages": 1
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T08:48:00.000Z",
    "path": "/api/v1/vendors/cm3abc1230001/activity-logs?category=STAFF&page=1&limit=20",
    "requestId": "req-stf-16",
    "durationMs": 12
  }
}
```

---

### 17. Ekspor Log Aktivitas ke Excel/CSV (`GET /api/v1/vendors/:shopId/activity-logs/export`)

Menghasilkan file binary in-memory (`StreamableFile`) berisi maksimal **5.000 baris** log aktivitas toko (default 30 hari terakhir jika tanggal tidak diisi) tanpa menyimpan file sementara di MinIO. **Respons ini melewati `ResponseInterceptor`** sehingga langsung berupa stream binary.

- **Permission**: `report:read` (`isTenantSpecific: true`)
- **Query Tambahan**: `format` — `'xlsx'` (default) atau `'csv'`, ditambah filter `category`, `actorUserId`, `startDate`, `endDate`.
- **Kolom Ekspor**: `Waktu (WIB)`, `Nama Pelaku`, `Email Pelaku`, `Peran`, `Kategori`, `Aksi`, `Keterangan Target`, `Alamat IP`.

```bash
curl -X GET "http://localhost:8010/api/v1/vendors/cm3abc1230001/activity-logs/export?format=xlsx&category=STAFF" \
  -H "Authorization: Bearer <ACCESS_TOKEN>" \
  -o audit-log.xlsx
```

- **Response Headers**: `Content-Type` (`application/vnd.openxmlformats-officedocument.spreadsheetml.sheet` atau `text/csv; charset=utf-8`), `Content-Disposition: attachment; filename="AuditLog_<ShopName>_....xlsx"`, `Content-Length`.

---

> [!WARNING] Implementation Note
> 1. **Field DTO Tidak Digunakan**: `StaffQueryDto.search`, `CreateStaffInvitationDto.permissionsList`, `UpdateStaffMemberDto.permissionsList`, `AcceptStaffInvitationDto.password`, dan `ActivityLogQueryDto.search` pada endpoint `/export` saat ini divalidasi oleh DTO tetapi **tidak digunakan** di query/logika `VendorStaffService`.
> 2. **Eksposur Raw Token di Respons Invite & Resend**: `POST /staff/invitations` dan `POST /staff/invitations/:inviteId/resend` mengembalikan raw `token` dan `inviteUrl` di body JSON respons (untuk fitur *copy invite link* di Seller Center). Pastikan akses endpoint ini tetap terbatas pada pemegang `staff:manage` dan respons tidak dicatat dalam log akses publik.
> 3. **Audit Field Mismatch (`diff` vs `changes`)**: `VendorStaffService` dan `VendorService` memancarkan properti `diff` pada `ShopAuditPublisher.emit()`, sedangkan `ShopActivityAuditListener` hanya membaca properti `changes` saat menyimpan ke `ShopActivityLog`. Akibatnya, kolom `changes` di database bernilai `null` untuk aksi yang hanya mengirim `diff`.
> 4. **Cookie Sesi pada Activate**: `POST /vendors/staff/invitations/activate` secara eksplisit menulis cookie sesi `b2b-portal` ke respons Fastify sekaligus mengembalikan objek `tokens` di body JSON.
