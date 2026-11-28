---
title: Referensi API Manajemen Pengguna & Panel Admin
module: user-module
doc_type: api-reference
status: active
owner: Core Platform / User & Identity Engineering
last_reviewed: 2026-11-23
source_of_truth:
  - src/modules/user/controller/admin-users.controller.ts
  - src/modules/user/controller/user.controller.ts
  - src/modules/user/service/user.service.ts
  - src/modules/user/dto/create-user.dto.ts
  - src/modules/user/entities/user.entity.ts
  - src/core/guards/permissions.guard.ts
---

# Referensi API Manajemen Pengguna & Admin (`/api/v1/admin/users` & `/api/v1/users`)

Dokumen ini mencakup **8 endpoint** untuk manajemen akun pengguna dan staf platform pada `AdminUsersController` (3 endpoint) dan `UserController` (5 endpoint).

## Peta Cepat Endpoint

| No | Method | Path | Guard & Permission | HTTP Sukses |
| :--- | :--- | :--- | :--- | :--- |
| 1 | `GET` | `/api/v1/admin/users` | `JwtAuthGuard` + `PermissionsGuard` (`user:read` atau `user:manage`) | `200 OK` |
| 2 | `PUT` | `/api/v1/admin/users/:id/status` | `JwtAuthGuard` + `PermissionsGuard` (`user:update` atau `user:manage`) | `200 OK` |
| 3 | `POST` | `/api/v1/admin/users/staff` | `JwtAuthGuard` + `PermissionsGuard` (`user:create` atau `user:manage`) | `201 Created` |
| 4 | `POST` | `/api/v1/users` | **Publik (Tanpa Guard — lihat Implementation Note)** | `201 Created` |
| 5 | `GET` | `/api/v1/users` | `JwtAuthGuard` + `PermissionsGuard` (`user:read` atau `user:manage`) | `200 OK` |
| 6 | `GET` | `/api/v1/users/:id` | `JwtAuthGuard` + `PermissionsGuard` (`user:read` atau `user:manage`) | `200 OK` |
| 7 | `PATCH` | `/api/v1/users/:id` | `JwtAuthGuard` + `PermissionsGuard` (`user:update` atau `user:manage`) | `200 OK` |
| 8 | `DELETE` | `/api/v1/users/:id` | `JwtAuthGuard` + `PermissionsGuard` (`user:delete` atau `user:manage`) | `200 OK` |

---

## 1. Panel Admin (`/api/v1/admin/users`)

Seluruh endpoint di bawah `/api/v1/admin/users` menggunakan `@UseGuards(JwtAuthGuard, PermissionsGuard)` dan idealnya diakses dari Admin Portal dengan header `X-Client-App: b2b-portal`.

### 1.1 Daftar Pengguna & Filter Lanjutan (`GET /api/v1/admin/users`)

Mengambil daftar seluruh pengguna yang belum di-soft-delete (`deletedAt: null`) dengan dukungan pencarian, filter peran, filter status, penyortiran aman (*whitelist*), serta penghitungan tab `statusCounts` secara paralel (`Promise.all`).

**Metadata Endpoint:**

- **Autentikasi**: Wajib (`JwtAuthGuard`)
- **Izin Diperlukan**: `user:read` **atau** `user:manage` (otomatis lolos untuk `SUPER_ADMIN` / `ADMIN`)
- **Rate Limit**: Global `ApiRateLimitGuard` (`public_read`: 240 req/60 dtk)

**Query Parameters:**

| Parameter | Tipe | Default | Keterangan |
| :--- | :--- | :--- | :--- |
| `page` | `number` | `1` | Nomor halaman (mulai dari 1). |
| `limit` | `number` | `20` | Jumlah data per halaman (dibatasi maksimal `100` via `Math.min(+limit \|\| 20, 100)`). |
| `search` | `string` | — | Pencarian *case-insensitive* pada kolom `name` atau `email`. |
| `role` | `string` | — | Filter exact match pada kolom `users.role` (abaikan jika `'ALL'`). |
| `excludeRole` | `string` | — | Mengecualikan peran tertentu (hanya dievaluasi jika `role` kosong dan `isStaff` tidak aktif). |
| `isStaff` | `'true' \| '1' \| 'false' \| '0'` | — | Jika `true`/`1`, mengecualikan `['CUSTOMER', 'Customer', 'VENDOR', 'Vendor', 'Vendor Owner', 'Vendor Staff']`. |
| `status` | `'ACTIVE' \| 'INACTIVE' \| 'SUSPENDED' \| 'ALL'` | — | Filter status aktif (`ACTIVE` → `isActive: true`; `INACTIVE`/`SUSPENDED` → `isActive: false`). Diabaikan jika `isActive` dikirim. |
| `isActive` | `'true' \| '1' \| 'false' \| '0'` | — | Filter boolean langsung pada kolom `isActive` (prioritas lebih tinggi daripada `status`). |
| `sortBy` | `string` | `'createdAt'` | **Whitelist kolom**: `id`, `name`, `email`, `role`, `isActive`, `status` (dipetakan ke `isActive`), `createdAt`, `updatedAt`. Nilai di luar whitelist fallback ke `createdAt`. |
| `sortOrder` | `string` | `'desc'` | `'asc'` atau `'ascend'` (kompatibel Ant Design Table) untuk urut naik; nilai lain urut turun (`'desc'`). |

**Contoh cURL:**

```bash
curl -X GET "http://localhost:8010/api/v1/admin/users?page=1&limit=20&isStaff=true&status=ACTIVE&sortBy=name&sortOrder=ascend" \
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
      "id": "usr_admin_001",
      "email": "admin@larisin.com",
      "name": "Pratama Super Admin",
      "role": "SUPER_ADMIN",
      "isActive": true,
      "createdAt": "2026-01-10T08:00:00.000Z",
      "updatedAt": "2026-11-23T09:00:00.000Z"
    }
  ],
  "error": null,
  "meta": {
    "total": 5,
    "page": 1,
    "limit": 20,
    "totalPages": 1,
    "hasNext": false,
    "hasPrev": false,
    "statusCounts": {
      "all": 6,
      "active": 5,
      "inactive": 1,
      "suspended": 1
    },
    "timestamp": "2026-11-23T11:20:00.000Z",
    "path": "/api/v1/admin/users?page=1&limit=20&isStaff=true&status=ACTIVE&sortBy=name&sortOrder=ascend",
    "requestId": "req-adm-usr-list",
    "durationMs": 21
  }
}
```

> [!NOTE] Cara Kerja `meta.statusCounts`
> `statusCounts` dihitung terhadap filter pencarian & peran yang sama (`baseWhere`), tetapi **menghapus filter `isActive`** agar badge jumlah pada tab "Semua / Aktif / Nonaktif / Ditangguhkan" di tabel Admin tetap akurat saat admin berpindah tab.

**Kemungkinan Error:**

| HTTP Status | `error.code` | Kondisi |
| :--- | :--- | :--- |
| `401` | `UNAUTHORIZED` / `INVALID_TOKEN` | Token tidak ada atau tidak valid. |
| `403` | `INSUFFICIENT_PERMISSION` | Pengguna tidak memiliki izin `user:read` atau `user:manage`. |

---

### 1.2 Ubah Status Aktif / Suspend Pengguna (`PUT /api/v1/admin/users/:id/status`)

Mengaktifkan kembali atau menangguhkan (*suspend*) akun pengguna dengan mengubah kolom `isActive`, lalu memancarkan event `user.status_updated` `[Orphan — Belum Ada Listener]`.

**Metadata Endpoint:**

- **Autentikasi**: Wajib (`JwtAuthGuard`)
- **Izin Diperlukan**: `user:update` **atau** `user:manage`
- **Rate Limit**: Global `ApiRateLimitGuard` (`mutation`: 90 req/60 dtk)

**Request Body:**

| Field | Tipe | Wajib | Keterangan |
| :--- | :--- | :--- | :--- |
| `isActive` | `boolean` | Ya | `false` untuk menonaktifkan/suspend akun, `true` untuk mengaktifkan kembali. |

**Contoh cURL:**

```bash
curl -X PUT http://localhost:8010/api/v1/admin/users/usr_clx9reg0001/status \
  -H "Content-Type: application/json" \
  -H "X-Client-App: b2b-portal" \
  -b b2b-cookies.txt \
  -d '{ "isActive": false }'
```

**Respons Sukses `200 OK`:**

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": {
    "id": "usr_clx9reg0001",
    "email": "budi.santoso@example.com",
    "name": "Budi Santoso",
    "role": "CUSTOMER",
    "isActive": false
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-23T11:21:00.000Z",
    "path": "/api/v1/admin/users/usr_clx9reg0001/status",
    "requestId": "req-adm-usr-stat",
    "durationMs": 19
  }
}
```

> [!WARNING] Implementation Note
> `UserService.updateStatus()` memancarkan event `user.status_updated`, namun saat ini **belum ada listener `@OnEvent('user.status_updated')`** yang secara otomatis mencabut Refresh Token milik pengguna di Redis (`auth:session:{userId}:*`). Pengguna yang di-suspend akan langsung gagal saat login baru atau saat melakukan `POST /auth/refresh` (karena `AuthClaimsService.loadUserWithClaims` mensyaratkan `isActive: true`), tetapi Access Token JWT yang sudah beredar tetap valid sampai masa berlakunya (maksimal 15 menit) berakhir.

**Kemungkinan Error:**

| HTTP Status | `error.code` | Kondisi |
| :--- | :--- | :--- |
| `401` | `UNAUTHORIZED` | Belum terautentikasi. |
| `403` | `INSUFFICIENT_PERMISSION` | Tidak memiliki izin `user:update` atau `user:manage`. |
| `404` | `USER_NOT_FOUND` | User dengan `:id` tidak ditemukan atau sudah di-soft-delete. |

---

### 1.3 Buat Akun Staf Platform (`POST /api/v1/admin/users/staff`)

Membuat akun staf internal platform secara atomik dalam `$transaction` (menulis tabel `users` dan `user_roles` dengan `tenantId: null`) serta memancarkan event `user.created` `[Orphan — Belum Ada Listener]`.

**Metadata Endpoint:**

- **Autentikasi**: Wajib (`JwtAuthGuard`)
- **Izin Diperlukan**: `user:create` **atau** `user:manage`
- **Rate Limit**: Global `ApiRateLimitGuard` (`mutation`: 90 req/60 dtk)
- **HTTP Status Sukses**: `201 Created`

**Request Body:**

| Field | Tipe | Wajib | Keterangan |
| :--- | :--- | :--- | :--- |
| `name` | `string` | Ya | Nama lengkap staf. |
| `email` | `string` | Ya | Email staf (dinormalisasi ke lowercase & trimmed). |
| `roleId` | `string` | Ya | UUID role yang sudah ada di tabel `roles`. |
| `password` | `string` | Tidak | Kata sandi awal. **Jika tidak dikirim, backend otomatis menggunakan nilai bawaan `'Larisin@2026'`.** |

> [!WARNING] Implementation Note
> 1. Parameter body pada `AdminUsersController.createStaff` saat ini dideklarasikan sebagai tipe TypeScript inline (bukan kelas DTO `class-validator`) dan mengisi fallback kata sandi bawaan `'Larisin@2026'` bila `password` dikosongkan. Pastikan panel admin selalu meminta atau menginstruksikan staf segera mengubah kata sandi setelah login pertama.
> 2. Karena `UserService.createStaff` mengembalikan `new UserEntity(user)` dari hasil `transaction.user.create()` tanpa `select` eksplisit, properti `password` (hash bcrypt) dan `deletedAt` ikut tersalin ke objek runtime sebelum diserialisasi. Jangan pernah merender seluruh objek respons mentah di UI.

**Contoh cURL:**

```bash
curl -X POST http://localhost:8010/api/v1/admin/users/staff \
  -H "Content-Type: application/json" \
  -H "X-Client-App: b2b-portal" \
  -b b2b-cookies.txt \
  -d '{
    "name": "Dewi CS Lead",
    "email": "dewi.cs@larisin.com",
    "password": "StaffStrongPassword2026!",
    "roleId": "a1b2c3d4-e5f6-7890-abcd-ef1234567890"
  }'
```

**Respons Sukses `201 Created`:**

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Success",
  "data": {
    "id": "usr_clx9staff01",
    "email": "dewi.cs@larisin.com",
    "name": "Dewi CS Lead",
    "role": "Customer Service",
    "isActive": true,
    "createdAt": "2026-11-23T11:25:00.000Z",
    "updatedAt": "2026-11-23T11:25:00.000Z"
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-23T11:25:00.000Z",
    "path": "/api/v1/admin/users/staff",
    "requestId": "req-adm-staff-create",
    "durationMs": 95
  }
}
```

**Kemungkinan Error:**

| HTTP Status | `error.code` | Kondisi |
| :--- | :--- | :--- |
| `400` | `USER_ALREADY_EXISTS` | Email sudah terdaftar di database. |
| `403` | `INSUFFICIENT_PERMISSION` | Tidak memiliki izin `user:create` atau `user:manage`. |
| `404` | `ROLE_NOT_FOUND` | `roleId` tidak ditemukan pada tabel `roles`. |

---

## 2. Manajemen Pengguna CRUD (`/api/v1/users`)

### 2.1 Buat Pengguna Langsung (`POST /api/v1/users`)

Membuat pengguna baru dengan peran bawaan `Customer` dan memancarkan event `user.created` `[Orphan — Belum Ada Listener]`.

> [!WARNING] Implementation Note
> Endpoint `POST /api/v1/users` pada `UserController` saat ini **tidak memiliki `@UseGuards(JwtAuthGuard, PermissionsGuard)`** (terbuka secara publik) dan **tidak** menjalankan rate limit pendaftaran per IP maupun alur verifikasi OTP seperti `POST /api/v1/auth/register`.
> - Untuk pendaftaran pelanggan dari Storefront/Mobile, **selalu gunakan `POST /api/v1/auth/register`**.
> - Untuk pembuatan akun internal dari Admin Panel, **selalu gunakan `POST /api/v1/admin/users/staff`**.
> - Pengamanan atau penghapusan endpoint ini dicatat sebagai *security technical debt*.

**Validasi Request Body (`CreateUserDto`):**

| Field | Tipe | Wajib | Aturan Validasi |
| :--- | :--- | :--- | :--- |
| `email` | `string` | Ya | Format email valid, maksimal 255 karakter, otomatis dinormalisasi (`normalizeEmail`). |
| `name` | `string` | Ya | String, panjang 2–100 karakter. |
| `password` | `string` | Ya | String, panjang 8–128 karakter, wajib huruf besar, huruf kecil, dan angka atau simbol. |

**Contoh cURL:**

```bash
curl -X POST http://localhost:8010/api/v1/users \
  -H "Content-Type: application/json" \
  -d '{
    "email": "andi.customer@example.com",
    "name": "Andi Customer",
    "password": "Password123!"
  }'
```

**Respons Sukses `201 Created`:**

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Success",
  "data": {
    "id": "usr_clx9usr001",
    "email": "andi.customer@example.com",
    "name": "Andi Customer",
    "role": "CUSTOMER",
    "isActive": true,
    "createdAt": "2026-11-23T11:30:00.000Z",
    "updatedAt": "2026-11-23T11:30:00.000Z"
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-23T11:30:00.000Z",
    "path": "/api/v1/users",
    "requestId": "req-usr-create",
    "durationMs": 88
  }
}
```

**Kemungkinan Error:** `400 VALIDATION_ERROR`, `400 USER_ALREADY_EXISTS`.

---

### 2.2 Daftar Pengguna Ringkas (`GET /api/v1/users`)

Versi ringkas dari daftar pengguna yang hanya menerima `page` dan `limit` (tanpa filter pencarian/role/status seperti `GET /api/v1/admin/users`).

**Metadata Endpoint:**

- **Autentikasi**: Wajib (`JwtAuthGuard`)
- **Izin Diperlukan**: `user:read` **atau** `user:manage`

**Query Parameters:**

| Parameter | Tipe | Default | Keterangan |
| :--- | :--- | :--- | :--- |
| `page` | `number` | `1` | Halaman aktif. |
| `limit` | `number` | `20` | Batas item per halaman (maksimal `100`). |

**Contoh cURL:**

```bash
curl -X GET "http://localhost:8010/api/v1/users?page=1&limit=10" \
  -H "X-Client-App: b2b-portal" \
  -b b2b-cookies.txt
```

**Respons Sukses `200 OK`:** Struktur identik dengan [1.1 `GET /api/v1/admin/users`](#11-daftar-pengguna--filter-lanjutan-get-apiv1adminusers), lengkap dengan `meta.hasNext`, `meta.hasPrev`, dan `meta.statusCounts`.

**Kemungkinan Error:** `401 UNAUTHORIZED`, `403 INSUFFICIENT_PERMISSION`.

---

### 2.3 Detail Pengguna Berdasarkan ID (`GET /api/v1/users/:id`)

Mengambil detail satu pengguna aktif (`deletedAt: null`) tanpa mengekspos kata sandi.

**Metadata Endpoint:**

- **Autentikasi**: Wajib (`JwtAuthGuard`)
- **Izin Diperlukan**: `user:read` **atau** `user:manage`

**Contoh cURL:**

```bash
curl -X GET http://localhost:8010/api/v1/users/usr_clx9reg0001 \
  -H "X-Client-App: b2b-portal" \
  -b b2b-cookies.txt
```

**Respons Sukses `200 OK`:**

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": {
    "id": "usr_clx9reg0001",
    "email": "budi.santoso@example.com",
    "name": "Budi Santoso",
    "role": "CUSTOMER",
    "isActive": true,
    "createdAt": "2026-11-20T08:00:00.000Z",
    "updatedAt": "2026-11-23T11:21:00.000Z"
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-23T11:32:00.000Z",
    "path": "/api/v1/users/usr_clx9reg0001",
    "requestId": "req-usr-one",
    "durationMs": 9
  }
}
```

**Kemungkinan Error:** `401 UNAUTHORIZED`, `403 INSUFFICIENT_PERMISSION`, `404 USER_NOT_FOUND`.

---

### 2.4 Perbarui Data Pengguna (`PATCH /api/v1/users/:id`)

Memperbarui `name` dan/atau `email` pengguna, lalu memancarkan event `user.updated` `[Orphan — Belum Ada Listener]`.

> [!IMPORTANT] Hanya Menerima `name` dan `email` (TIDAK Menerima `password`)
> `UpdateUserDto` hanya mendeklarasikan `name` dan `email`. Berkat global `ValidationPipe({ whitelist: true })`, field lain seperti `password`, `role`, atau `isActive` akan otomatis dibuang (*stripped*). Untuk mengubah kata sandi, gunakan endpoint pada [Autentikasi (`auth.md`)](./auth.md); untuk mengubah status aktif, gunakan `PUT /api/v1/admin/users/:id/status`.

**Metadata Endpoint:**

- **Autentikasi**: Wajib (`JwtAuthGuard`)
- **Izin Diperlukan**: `user:update` **atau** `user:manage`

**Validasi Request Body (`UpdateUserDto`):**

| Field | Tipe | Wajib | Aturan Validasi |
| :--- | :--- | :--- | :--- |
| `name` | `string` | Tidak | Panjang 2–100 karakter. |
| `email` | `string` | Tidak | Format email valid (`@IsEmail`), maksimal 255 karakter, otomatis dinormalisasi (`normalizeEmail`). |

**Contoh cURL:**

```bash
curl -X PATCH http://localhost:8010/api/v1/users/usr_clx9reg0001 \
  -H "Content-Type: application/json" \
  -H "X-Client-App: b2b-portal" \
  -b b2b-cookies.txt \
  -d '{
    "name": "Budi Santoso Updated",
    "email": "budi.updated@example.com"
  }'
```

**Respons Sukses `200 OK`:**

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": {
    "id": "usr_clx9reg0001",
    "email": "budi.updated@example.com",
    "name": "Budi Santoso Updated",
    "role": "CUSTOMER",
    "isActive": true,
    "createdAt": "2026-11-20T08:00:00.000Z",
    "updatedAt": "2026-11-23T11:35:00.000Z"
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-23T11:35:00.000Z",
    "path": "/api/v1/users/usr_clx9reg0001",
    "requestId": "req-usr-patch",
    "durationMs": 16
  }
}
```

**Kemungkinan Error:** `400 VALIDATION_ERROR`, `401 UNAUTHORIZED`, `403 INSUFFICIENT_PERMISSION`, `404 USER_NOT_FOUND`.

---

### 2.5 Hapus Pengguna / Soft Delete (`DELETE /api/v1/users/:id`)

Melakukan **soft delete** dengan mengisi `deletedAt = new Date()` dan `isActive = false`, lalu memancarkan event `user.deleted` `[Orphan — Belum Ada Listener]`.

**Metadata Endpoint:**

- **Autentikasi**: Wajib (`JwtAuthGuard`)
- **Izin Diperlukan**: `user:delete` **atau** `user:manage`

**Contoh cURL:**

```bash
curl -X DELETE http://localhost:8010/api/v1/users/usr_clx9reg0001 \
  -H "X-Client-App: b2b-portal" \
  -b b2b-cookies.txt
```

**Respons Sukses `200 OK`:**

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": {
    "message": "User usr_clx9reg0001 berhasil dihapus"
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-23T11:36:00.000Z",
    "path": "/api/v1/users/usr_clx9reg0001",
    "requestId": "req-usr-del",
    "durationMs": 14
  }
}
```

> [!WARNING] Implementation Note
> Sama seperti `PUT /api/v1/admin/users/:id/status`, saat ini **belum ada listener `@OnEvent('user.deleted')`** yang memanggil `AUTH_CONTRACT.revokeUserSessions(id)` di Redis. Refresh token berikutnya akan tetap ditolak karena query DB mengecek `deletedAt: null`, namun Access Token aktif masih berlaku sampai TTL 15 menit berakhir.

**Kemungkinan Error:** `401 UNAUTHORIZED`, `403 INSUFFICIENT_PERMISSION`, `404 USER_NOT_FOUND`.

---

## Dokumen Terkait

- [Referensi API RBAC (`roles-and-permissions.md`)](./roles-and-permissions.md)
- [Internal Contract & Domain Events (`internal-contract-and-events.md`)](./internal-contract-and-events.md)
- [Katalog Kode Error](./error-codes.md)
