---
title: API Reference — Rekening Bank Toko & Admin Bank
module: vendor-module
doc_type: api-reference
status: active
owner: Core Platform / Vendor & Fintech Engineering
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/vendor/controller/bank-account.controller.ts
  - src/modules/vendor/controller/admin.bank-account.controller.ts
  - src/modules/vendor/dto/bank-account.dto.ts
  - src/modules/vendor/service/bank-account.service.ts
  - src/prisma/vendor/schema.prisma
---

# API Reference: Rekening Bank Toko & Admin Bank

Dokumen ini mencakup **10 endpoint** manajemen rekening pencairan (*payout bank accounts*) dari dua controller:

- `BankAccountController` (`/api/v1/vendors/:shopId/bank-accounts`, 7 endpoint) — Pendaftaran rekening bank (maksimal 3 rekening aktif/tertunda), verifikasi OTP, pengamanan *freeze period* 48 jam di produksi, penetapan rekening utama, penonaktifan, dan riwayat perubahan (`BankAccountChangeLog`).
- `AdminBankAccountController` (`/api/v1/admin/shops`, 3 endpoint) — Inspeksi rekening bank toko tanpa masking, daftar rekening baru (48 jam terakhir / *flagged*), dan pemblokiran rekening oleh Admin.

---

## Ringkasan 10 Endpoint

| # | Method | Path (`/api/v1/...`) | Controller | Guards & Permission | Rate Tier |
| :--- | :--- | :--- | :--- | :--- | :--- |
| 1 | `GET` | `/vendors/:shopId/bank-accounts` | `BankAccountController` | `JwtAuthGuard`, `PermissionsGuard` (`wallet:read`, Tenant) | `public_read` (240/m) |
| 2 | `GET` | `/vendors/:shopId/bank-accounts/change-logs` | `BankAccountController` | `JwtAuthGuard`, `PermissionsGuard` (`wallet:read`, Tenant) | `public_read` (240/m) |
| 3 | `POST` | `/vendors/:shopId/bank-accounts` | `BankAccountController` | `JwtAuthGuard`, `PermissionsGuard` (`wallet:bank:manage`, Tenant) | `mutation` (90/m) |
| 4 | `POST` | `/vendors/:shopId/bank-accounts/:id/verify-otp` | `BankAccountController` | `JwtAuthGuard`, `PermissionsGuard` (`wallet:bank:manage`, Tenant) | `mutation` (90/m) |
| 5 | `POST` | `/vendors/:shopId/bank-accounts/:id/resend-otp` | `BankAccountController` | `JwtAuthGuard`, `PermissionsGuard` (`wallet:bank:manage`, Tenant) — **STUB** | `mutation` (90/m) |
| 6 | `PUT` | `/vendors/:shopId/bank-accounts/:id/set-primary` | `BankAccountController` | `JwtAuthGuard`, `PermissionsGuard` (`wallet:bank:manage`, Tenant) | `mutation` (90/m) |
| 7 | `DELETE` | `/vendors/:shopId/bank-accounts/:id` | `BankAccountController` | `JwtAuthGuard`, `PermissionsGuard` (`wallet:bank:manage`, Tenant) | `mutation` (90/m) |
| 8 | `GET` | `/admin/shops/:shopId/bank-accounts` | `AdminBankAccountController` | **TIDAK ADA GUARD** (lihat peringatan keamanan!) | `public_read` (240/m) |
| 9 | `GET` | `/admin/shops/bank-accounts/flagged` | `AdminBankAccountController` | **TIDAK ADA GUARD** (lihat peringatan keamanan!) | `public_read` (240/m) |
| 10 | `PUT` | `/admin/shops/:shopId/bank-accounts/:id/block` | `AdminBankAccountController` | **TIDAK ADA GUARD** (lihat peringatan keamanan!) | `mutation` (90/m) |

---

## Siklus Status Rekening Bank (`BankAccountStatus`)

```mermaid
stateDiagram-v2
    [*] --> PENDING_VERIFICATION : "POST /bank-accounts (kirim OTP)"
    PENDING_VERIFICATION --> ACTIVE : "verify-otp (NODE_ENV=production, freeze 48 jam)"
    PENDING_VERIFICATION --> READY : "verify-otp (NODE_ENV!=production, freeze 0 jam)"
    ACTIVE --> READY : "Lazy promotion saat activeAt <= now"
    READY --> INACTIVE : "DELETE /bank-accounts/:id (tanpa withdrawal aktif)"
    ACTIVE --> INACTIVE : "DELETE /bank-accounts/:id"
    PENDING_VERIFICATION --> BLOCKED : "Admin block"
    ACTIVE --> BLOCKED : "Admin block"
    READY --> BLOCKED : "Admin block"
```

---

## Bagian A: Endpoint Penjual (`BankAccountController`)

### 1. Daftar Rekening Bank Toko (`GET /api/v1/vendors/:shopId/bank-accounts`)

Mengambil daftar rekening bank toko. Secara otomatis menjalankan *lazy promotion* (`promoteActiveToReady()`) untuk mempromosikan rekening `ACTIVE` yang telah melewati `activeAt` menjadi `READY`. Nomor rekening **di-masking** menjadi format `***XXXX` (4 digit terakhir).

- **Permission**: `wallet:read` (`isTenantSpecific: true`)
- **Query Opsional**: `status` (`PENDING_VERIFICATION | ACTIVE | READY | INACTIVE | BLOCKED`). Jika tidak diisi, mengembalikan semua status **kecuali `INACTIVE`**.

```bash
curl -X GET "http://localhost:8010/api/v1/vendors/cm3abc1230001/bank-accounts" \
  -H "Authorization: Bearer <ACCESS_TOKEN>"
```

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": [
    {
      "id": "ba_01",
      "shopId": "cm3abc1230001",
      "bankCode": "BCA",
      "bankName": "Bank Central Asia (BCA)",
      "bankAccountNumber": "***7890",
      "bankAccountName": "Budi Santoso",
      "status": "READY",
      "isPrimary": true,
      "isBlocked": false,
      "blockedReason": null,
      "verifiedAt": "2026-11-20T04:00:00.000Z",
      "activeAt": "2026-11-22T04:00:00.000Z",
      "addedByIp": "127.0.0.1",
      "verifiedByOtp": true,
      "lastUsedAt": "2026-11-24T09:01:00.000Z",
      "deactivatedAt": null,
      "createdAt": "2026-11-20T03:55:00.000Z",
      "updatedAt": "2026-11-24T09:01:00.000Z"
    }
  ],
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T09:10:00.000Z",
    "path": "/api/v1/vendors/cm3abc1230001/bank-accounts",
    "requestId": "req-ba-01",
    "durationMs": 9
  }
}
```

---

### 2. Riwayat Perubahan Rekening (`GET /api/v1/vendors/:shopId/bank-accounts/change-logs`)

Mengembalikan **20 entri terbaru** dari `BankAccountChangeLog` milik toko (`createdAt DESC`).

- **Permission**: `wallet:read` (`isTenantSpecific: true`)

```bash
curl -X GET "http://localhost:8010/api/v1/vendors/cm3abc1230001/bank-accounts/change-logs" \
  -H "Authorization: Bearer <ACCESS_TOKEN>"
```

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": [
    {
      "id": "bcl_01",
      "shopId": "cm3abc1230001",
      "bankAccountId": "ba_01",
      "action": "OTP_VERIFIED",
      "performedBy": "cm3abc1230001",
      "performedByRole": "VENDOR",
      "ipAddress": "127.0.0.1",
      "userAgent": null,
      "metadata": null,
      "createdAt": "2026-11-20T04:00:00.000Z"
    }
  ],
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T09:11:00.000Z",
    "path": "/api/v1/vendors/cm3abc1230001/bank-accounts/change-logs",
    "requestId": "req-ba-02",
    "durationMs": 6
  }
}
```

---

### 3. Tambah Rekening Bank Baru (`POST /api/v1/vendors/:shopId/bank-accounts`)

Mendaftarkan rekening bank baru berstatus `PENDING_VERIFICATION` (maksimal **3 rekening** non-`INACTIVE`/non-`BLOCKED` per toko), mencatat log `ADDED`, dan mengirim OTP 6 digit (`OtpPurpose.WITHDRAWAL`) ke email pemilik toko. Jika ini rekening pertama, `isPrimary` otomatis `true`.

- **Permission**: `wallet:bank:manage` (`isTenantSpecific: true`)
- **Resolusi `bankName` Otomatis**: `BCA`, `MANDIRI`, `BNI`, `BRI`, `BSI`, `CIMB`, `PERMATA`, `DANAMON`, `JAGO`, `SEABANK` (kode lain memakai nilai `bankCode` apa adanya).

#### Request Body (`CreateBankAccountDto`)

| Field | Tipe | Wajib? | Aturan Validasi |
| :--- | :--- | :--- | :--- |
| `bankCode` | `string` | Ya | `@IsString() @IsNotEmpty()`. |
| `bankAccountNumber` | `string` | Ya | `@Length(6, 20)` dan `@Matches(/^[0-9]+$/)` (6–20 digit angka). |
| `bankAccountName` | `string` | Ya | `@Length(3, 100)`. |

```bash
curl -X POST "http://localhost:8010/api/v1/vendors/cm3abc1230001/bank-accounts" \
  -H "Authorization: Bearer <ACCESS_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{
    "bankCode": "MANDIRI",
    "bankAccountNumber": "1370009876543",
    "bankAccountName": "Budi Santoso"
  }'
```

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Rekening bank berhasil didaftarkan",
  "data": {
    "id": "ba_02",
    "status": "PENDING_VERIFICATION",
    "message": "Kode OTP verifikasi telah dikirim ke email terdaftar Anda (budi@example.com). Berlaku selama 5 menit."
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T09:12:00.000Z",
    "path": "/api/v1/vendors/cm3abc1230001/bank-accounts",
    "requestId": "req-ba-03",
    "durationMs": 48
  }
}
```

- **Error**: `400 BAD_REQUEST` (batas 3 rekening tercapai, email pemilik tidak ditemukan), `409 CONFLICT` (kombinasi `bankCode` + `bankAccountNumber` non-`INACTIVE` sudah terdaftar), `404 NOT_FOUND` (shop tidak ada), plus error OTP (`400 OTP_COOLDOWN_ACTIVE`, `400 OTP_HOURLY_LIMIT_EXCEEDED`, `403 OTP_LOCKED`).

---

### 4. Verifikasi OTP Rekening Bank (`POST /api/v1/vendors/:shopId/bank-accounts/:id/verify-otp`)

Memverifikasi OTP (`OtpPurpose.WITHDRAWAL`) untuk rekening berstatus `PENDING_VERIFICATION`.

- Pada `NODE_ENV === 'production'`: status menjadi `ACTIVE` dengan `activeAt = now + 48 jam` (`freezePeriodHours: 48`).
- Pada `NODE_ENV !== 'production'`: status langsung menjadi `READY` dengan `activeAt = now` (`freezePeriodHours: 0`).

- **Permission**: `wallet:bank:manage` (`isTenantSpecific: true`)

#### Request Body (`VerifyOtpDto`)

| Field | Tipe | Wajib? | Aturan Validasi |
| :--- | :--- | :--- | :--- |
| `otp` | `string` | Ya | `@Length(6, 6)` dan `@Matches(/^[0-9]+$/)` (6 digit angka). |

```bash
curl -X POST "http://localhost:8010/api/v1/vendors/cm3abc1230001/bank-accounts/ba_02/verify-otp" \
  -H "Authorization: Bearer <ACCESS_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{ "otp": "619402" }'
```

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Verifikasi OTP rekening berhasil",
  "data": {
    "id": "ba_02",
    "status": "READY",
    "activeAt": "2026-11-24T09:13:00.000Z",
    "freezePeriodHours": 0,
    "message": "Rekening berhasil diverifikasi dan langsung siap digunakan untuk penarikan dana!"
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T09:13:00.000Z",
    "path": "/api/v1/vendors/cm3abc1230001/bank-accounts/ba_02/verify-otp",
    "requestId": "req-ba-04",
    "durationMs": 29
  }
}
```

- **Error**: `404 NOT_FOUND`, `400 BAD_REQUEST` (status bukan `PENDING_VERIFICATION`), `400 OTP_EXPIRED_OR_NOT_FOUND`, `400 OTP_INVALID_CODE`, `400 OTP_MAX_ATTEMPTS_EXCEEDED`, `403 OTP_LOCKED`.

---

### 5. Kirim Ulang OTP Rekening Bank (`POST /api/v1/vendors/:shopId/bank-accounts/:id/resend-otp`)

- **Permission**: `wallet:bank:manage` (`isTenantSpecific: true`)

> [!WARNING] Implementation Note
> Endpoint `POST /api/v1/vendors/:shopId/bank-accounts/:id/resend-otp` saat ini masih berupa **STUB** di `BankAccountController` (baris 75–86). Handler mengabaikan parameter `_shopId` dan `_accountId`, **tidak memanggil `OtpService.sendOtp()` maupun mengirim email apa pun**, dan hanya mengembalikan timestamp statis `canResendAt = Date.now() + 60000`. Jangan bergantung pada endpoint ini di produksi sebelum diintegrasikan dengan `BankAccountService` dan `OtpService`.

```bash
curl -X POST "http://localhost:8010/api/v1/vendors/cm3abc1230001/bank-accounts/ba_02/resend-otp" \
  -H "Authorization: Bearer <ACCESS_TOKEN>"
```

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Kode OTP baru telah dikirim ke nomor pemilik toko.",
  "data": {
    "canResendAt": "2026-11-24T09:14:30.000Z"
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T09:13:30.000Z",
    "path": "/api/v1/vendors/cm3abc1230001/bank-accounts/ba_02/resend-otp",
    "requestId": "req-ba-05",
    "durationMs": 2
  }
}
```

---

### 6. Jadikan Rekening Utama (`PUT /api/v1/vendors/:shopId/bank-accounts/:id/set-primary`)

Menetapkan rekening berstatus `READY` sebagai rekening utama (`isPrimary: true`), mencabut `isPrimary` pada rekening utama sebelumnya dalam transaksi Prisma, dan mencatat log `SET_PRIMARY`.

- **Permission**: `wallet:bank:manage` (`isTenantSpecific: true`)

```bash
curl -X PUT "http://localhost:8010/api/v1/vendors/cm3abc1230001/bank-accounts/ba_02/set-primary" \
  -H "Authorization: Bearer <ACCESS_TOKEN>"
```

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Rekening bank utama berhasil diperbarui",
  "data": {
    "id": "ba_02",
    "isPrimary": true,
    "message": "Rekening utama berhasil diubah."
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T09:14:00.000Z",
    "path": "/api/v1/vendors/cm3abc1230001/bank-accounts/ba_02/set-primary",
    "requestId": "req-ba-06",
    "durationMs": 17
  }
}
```

- **Error**: `404 NOT_FOUND`, `400 BAD_REQUEST` (rekening masih `ACTIVE` dalam freeze 48 jam atau status bukan `READY`).

---

### 7. Nonaktifkan Rekening Bank (`DELETE /api/v1/vendors/:shopId/bank-accounts/:id`)

Menonaktifkan rekening (`status = INACTIVE`, mengisi `deactivatedAt`) dan mencatat log `DEACTIVATED`. Ditolak jika rekening masih `PENDING_VERIFICATION` (`400`) atau sedang dipakai oleh penarikan aktif `PENDING`/`PENDING_REVIEW`/`APPROVED`/`PROCESSING` (`409 CONFLICT`).

- **Permission**: `wallet:bank:manage` (`isTenantSpecific: true`)

```bash
curl -X DELETE "http://localhost:8010/api/v1/vendors/cm3abc1230001/bank-accounts/ba_02" \
  -H "Authorization: Bearer <ACCESS_TOKEN>"
```

Respons `200 OK` mengembalikan `message: "Rekening bank berhasil dinonaktifkan"` dan record `ShopBankAccount` terbaru pada `data`.

---

## Bagian B: Endpoint Admin Bank (`AdminBankAccountController`)

> [!WARNING] Implementation Note
> **CELAH KEAMANAN KRITIS PADA KODE SAAT INI**: `AdminBankAccountController` (`src/modules/vendor/controller/admin.bank-account.controller.ts`) saat ini **TIDAK MEMILIKI `@UseGuards(JwtAuthGuard, PermissionsGuard)` MAUPUN `@RequirePermissions(...)`** pada level controller maupun method! Artinya:
>
> 1. Ketiga endpoint di bawah ini dapat dipanggil **tanpa token autentikasi** dan mengembalikan `bankAccountNumber` **UNMASKED (nomor rekening lengkap secara terang-terangan)**!
> 2. Pada `PUT /api/v1/admin/shops/:shopId/bank-accounts/:id/block`, `adminId` jatuh ke fallback `'sys-admin'` karena `req.user` bernilai `undefined`, dan `bankAccountService.blockAccount()` tidak memverifikasi `account.shopId === shopId` sebelum mengeksekusi `update({ where: { id: accountId } })`.
> 3. **Rekomendasi remediasi segera**: Pasang `@UseGuards(JwtAuthGuard, PermissionsGuard)` dan `@RequirePermissions({ action: 'vendor:read' })` / `@RequirePermissions({ action: 'vendor:approve' })` pada controller ini, serta verifikasi `shopId` pada `blockAccount()`.

### 8. Daftar Rekening Bank Toko — Unmasked (`GET /api/v1/admin/shops/:shopId/bank-accounts`)

Mengembalikan seluruh rekening bank toko (termasuk `INACTIVE` dan `BLOCKED`) dengan **`bankAccountNumber` penuh tanpa masking**.

```bash
curl -X GET "http://localhost:8010/api/v1/admin/shops/cm3abc1230001/bank-accounts"
```

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": [
    {
      "id": "ba_01",
      "shopId": "cm3abc1230001",
      "bankCode": "BCA",
      "bankName": "Bank Central Asia (BCA)",
      "bankAccountNumber": "1234567890",
      "bankAccountName": "Budi Santoso",
      "status": "READY",
      "isPrimary": true,
      "isBlocked": false
    }
  ],
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T09:15:00.000Z",
    "path": "/api/v1/admin/shops/cm3abc1230001/bank-accounts",
    "requestId": "req-aba-01",
    "durationMs": 7
  }
}
```

---

### 9. Rekening Bank Baru / Flagged 48 Jam Terakhir (`GET /api/v1/admin/shops/bank-accounts/flagged`)

Mengembalikan seluruh rekening bank lintas toko yang dibuat dalam **48 jam terakhir** (anti-fraud dasar), lengkap dengan `bankAccountNumber` tanpa masking dan relasi `shop: { name, status }`.

```bash
curl -X GET "http://localhost:8010/api/v1/admin/shops/bank-accounts/flagged"
```

Respons `200 OK` mengembalikan array `ShopBankAccount & { shop: { name, status } }` pada `data`.

---

### 10. Blokir Rekening Bank oleh Admin (`PUT /api/v1/admin/shops/:shopId/bank-accounts/:id/block`)

Memblokir rekening (`isBlocked: true`, `blockedReason: dto.reason`, `status: BLOCKED`) dan mencatat `BankAccountChangeLog` dengan aksi `BLOCKED_BY_ADMIN`.

#### Request Body (`BlockBankAccountDto`)

| Field | Tipe | Wajib? | Aturan Validasi |
| :--- | :--- | :--- | :--- |
| `reason` | `string` | Ya | `@IsString() @IsNotEmpty()`. |

```bash
curl -X PUT "http://localhost:8010/api/v1/admin/shops/cm3abc1230001/bank-accounts/ba_02/block" \
  -H "Content-Type: application/json" \
  -d '{ "reason": "Indikasi rekening pihak ketiga / fraud" }'
```

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": {
    "id": "ba_02",
    "shopId": "cm3abc1230001",
    "status": "BLOCKED",
    "isBlocked": true,
    "blockedReason": "Indikasi rekening pihak ketiga / fraud"
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T09:16:00.000Z",
    "path": "/api/v1/admin/shops/cm3abc1230001/bank-accounts/ba_02/block",
    "requestId": "req-aba-03",
    "durationMs": 15
  }
}
```
