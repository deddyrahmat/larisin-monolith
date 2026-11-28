---
title: API Reference — Toko, Onboarding, KYC, Kurir & Stok Produk
module: vendor-module
doc_type: api-reference
status: active
owner: Core Platform / Vendor & Seller Operations Engineering
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/vendor/controller/vendor.controller.ts
  - src/modules/vendor/controller/admin-vendor.controller.ts
  - src/modules/vendor/controller/product-stock.controller.ts
  - src/modules/vendor/service/vendor.service.ts
  - src/modules/vendor/service/product-stock.service.ts
  - src/modules/vendor/dto/register-shop.dto.ts
  - src/modules/vendor/dto/submit-verification.dto.ts
  - src/modules/vendor/dto/vendor.dto.ts
  - src/modules/vendor/dto/admin-vendor-query.dto.ts
  - src/modules/vendor/dto/update-stock.dto.ts
  - src/modules/vendor/presenter/shop.presenter.ts
  - src/modules/vendor/domain/vendor-onboarding.policy.ts
  - src/modules/vendor/guards/shop-ownership.guard.ts
---

# API Reference: Toko, Onboarding, KYC, Kurir & Stok Produk

Dokumen ini mencakup **14 endpoint** dari tiga controller:

- `VendorController` (`/api/v1/vendors`, 12 endpoint) — Registrasi toko, status onboarding, pengajuan verifikasi KYC, profil publik/pemilik, pembaruan profil toko, approval/verifikasi/hapus oleh Admin, dan manajemen kurir.
- `AdminVendorController` (`/api/v1/admin/shops`, 1 endpoint) — Daftar seluruh toko beserta ringkasan agregat (*summary*) untuk Panel Admin.
- `ProductStockController` (`/api/v1/vendor/products`, 1 endpoint) — Validasi pesanan aktif saat penjual mengosongkan stok produk ke `0`.

Lihat [Panduan Standar API Vendor Module](./README.md) untuk penjelasan envelope `ResponseInterceptor`, `GlobalExceptionFilter`, dan rate limiter.

---

## Ringkasan 14 Endpoint

| # | Method | Path (`/api/v1/...`) | Guards & Permission | Rate Limit Tier | Status Sukses |
| :--- | :--- | :--- | :--- | :--- | :--- |
| 1 | `POST` | `/vendors/register` | `JwtAuthGuard` (blokir Admin/Staf Platform) | `transactional_write` (30/m) | `201 Created` |
| 2 | `GET` | `/vendors/me/onboarding` | `JwtAuthGuard` (blokir Admin/Staf Platform) | `public_read` (240/m) | `200 OK` |
| 3 | `GET` | `/vendors/me` | `JwtAuthGuard` (blokir Admin/Staf Platform) | `public_read` (240/m) | `200 OK` |
| 4 | `POST` | `/vendors/me/verification` | `JwtAuthGuard` (Owner toko) | `mutation` (90/m) | `201 Created` |
| 5 | `GET` | `/vendors/:shopId` | Publik | `public_read` (240/m) | `200 OK` |
| 6 | `PATCH` | `/vendors/:shopId` | `JwtAuthGuard`, `ShopOwnershipGuard`, `PermissionsGuard` (`shop:update`, Tenant) | `mutation` (90/m) | `200 OK` |
| 7 | `PUT` | `/vendors/:shopId/approve` | `JwtAuthGuard`, `PermissionsGuard` (`vendor:approve`) | `mutation` (90/m) | `200 OK` |
| 8 | `PUT` | `/vendors/:shopId/verify` | `JwtAuthGuard`, `PermissionsGuard` (`vendor:verify`) | `mutation` (90/m) | `200 OK` |
| 9 | `DELETE` | `/vendors/:shopId` | `JwtAuthGuard`, `PermissionsGuard` (`vendor:delete`) | `mutation` (90/m) | `200 OK` |
| 10 | `GET` | `/vendors/:shopId/couriers` | Publik | `public_read` (240/m) | `200 OK` |
| 11 | `POST` | `/vendors/:shopId/couriers` | `JwtAuthGuard`, `ShopOwnershipGuard`, `PermissionsGuard` (`shop:courier:manage`, Tenant) | `mutation` (90/m) | `201 Created` |
| 12 | `GET` | `/vendors/:shopId/couriers/active` | Publik | `public_read` (240/m) | `200 OK` |
| 13 | `GET` | `/admin/shops` | `JwtAuthGuard`, `PermissionsGuard` (`vendor:read`) | `public_read` (240/m) | `200 OK` |
| 14 | `POST` | `/vendor/products/:productId/stock` | `JwtAuthGuard` | `mutation` (90/m) | `201 Created` |

---

## 1. Registrasi Toko Baru (`POST /api/v1/vendors/register`)

Mendaftarkan toko baru untuk pengguna yang sedang login. Pembuatan toko langsung mengaktifkan status `ACTIVE_BASIC` dengan `verificationStatus: PENDING_REVIEW` (karena dokumen KTP wajib dilampirkan), membuat `SellerWallet` tier `BASIC` (saldo `0`, limit tarik bulanan `Rp 5.000.000`), menyinkronkan peran `Vendor Owner` via `VendorRoleReconciler` (dengan kompensasi penghapusan toko & dompet jika sinkronisasi peran gagal), lalu memancarkan event `vendor.created` dan `vendor.verification_requested`.

- **Auth & Guards**: `JwtAuthGuard` + `assertNotPlatformAdminOrStaff`
- **Rate Limit**: `transactional_write` (30 req/menit)
- **Header Opsional**: `Idempotency-Key` — menyimpan hasil di Redis `idem:vendor-register:{ownerId}:{key}` selama 24 jam (86.400 detik).

### Request Body (`RegisterShopDto`)

| Field | Tipe | Wajib? | Aturan Validasi |
| :--- | :--- | :--- | :--- |
| `name` | `string` | Ya | Panjang 3–60 karakter (`@Length(3, 60)`). Slug dihasilkan otomatis (`kebab-case-xxxx`). |
| `description` | `string` | Ya | Panjang 20–1000 karakter (`@Length(20, 1000)`). |
| `category` | `string` | Ya | Salah satu dari: `ELECTRONICS`, `FASHION`, `FOOD`, `HOME`, `BEAUTY`, `OTHER`. |
| `bankCode` | `string` | Ya | Salah satu dari: `BCA`, `MANDIRI`, `BNI`, `BRI`, `BSI`, `PERMATA`, `CIMB`. |
| `bankAccountNumber` | `string` | Ya | Regex `/^\d{8,20}$/` (8–20 digit angka). |
| `bankAccountName` | `string` | Ya | Panjang 3–100 karakter (`@Length(3, 100)`). |
| `addressCity` | `string` | Ya | Panjang 2–100 karakter (`@Length(2, 100)`). |
| `addressProvince` | `string` | Opsional | String bebas. |
| `addressStreet` | `string` | Opsional | String bebas. |
| `addressPostalCode` | `string` | Opsional | Regex `/^\d{5}$/` (5 digit angka). |
| `ktpUrl` | `string` | Kondisional | Maks 1000 karakter, `@IsSafeStorageUrl()`. Minimal satu URL KTP sah wajib tersedia (prioritas resolusi: `ktpUrl` → `documentKtpUrl` → `documentUrl` → `ktpFileId`). |
| `documentKtpUrl` | `string` | Opsional | Alias legacy untuk `ktpUrl` (`@IsSafeStorageUrl()`). |
| `documentUrl` | `string` | Opsional | Alias legacy untuk `ktpUrl` (`@IsSafeStorageUrl()`). |
| `ktpFileId` | `string` | Opsional | Legacy field (`@IsSafeStorageUrl({ allowUuid: true })`), namun di service **UUID mentah tetap ditolak** oleh `pickSafeStorageUrl(..., { allowUuid: false })` sehingga harus berupa URL storage sah. |
| `logoUrl` / `logoFileId` | `string` | Opsional | URL logo toko (`@IsSafeStorageUrl()`, maks 1000 karakter). |
| `bannerUrl` / `bannerFileId` | `string` | Opsional | URL banner toko (`@IsSafeStorageUrl()`, maks 1000 karakter). |

### Contoh Request (cURL)

```bash
curl -X POST "http://localhost:8010/api/v1/vendors/register" \
  -H "Authorization: Bearer <ACCESS_TOKEN>" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: reg-shop-20261124-001" \
  -d '{
    "name": "Toko Berkah Elektronik",
    "description": "Menjual perlengkapan elektronik rumah tangga bergaransi resmi dengan pengiriman cepat.",
    "category": "ELECTRONICS",
    "bankCode": "BCA",
    "bankAccountNumber": "1234567890",
    "bankAccountName": "Budi Santoso",
    "addressCity": "Jakarta Selatan",
    "addressProvince": "DKI Jakarta",
    "addressStreet": "Jl. Kemang Raya No. 12",
    "addressPostalCode": "12730",
    "ktpUrl": "https://cdn.larisin.com/vendors/pending/usr_01/ktp/ktp.jpg",
    "logoUrl": "https://cdn.larisin.com/vendors/pending/usr_01/logo/logo.png"
  }'
```

### Respons Sukses (`201 Created`)

Menggunakan presenter `toOwnerShopSummary(shop)` dan `resolveOnboarding(shop)`:

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Success",
  "data": {
    "shop": {
      "id": "cm3abc1230001",
      "name": "Toko Berkah Elektronik",
      "slug": "toko-berkah-elektronik-a7k2",
      "logoUrl": "https://cdn.larisin.com/vendors/pending/usr_01/logo/logo.png",
      "bannerUrl": null,
      "category": "ELECTRONICS",
      "city": "Jakarta Selatan",
      "province": "DKI Jakarta",
      "address": "Jl. Kemang Raya No. 12",
      "status": "ACTIVE_BASIC",
      "verificationStatus": "PENDING_REVIEW",
      "rejectionReason": null,
      "bank": {
        "code": "BCA",
        "accountName": "Budi Santoso",
        "accountNumberMasked": "••••7890"
      },
      "wallet": {
        "tier": "BASIC",
        "balance": "0"
      }
    },
    "onboarding": {
      "state": "KYC_PENDING",
      "nextAction": "WAIT_REVIEW",
      "sellerCenterEligible": true
    }
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T08:20:00.000Z",
    "path": "/api/v1/vendors/register",
    "requestId": "req-001",
    "durationMs": 45
  }
}
```

### Error yang Mungkin Terjadi

| HTTP | `error.code` | Kondisi |
| :--- | :--- | :--- |
| `400` | `Bad Request` | Validasi DTO gagal (`ValidationPipe`). |
| `400` | `KYC_DOCUMENT_REQUIRED` | Tidak ada URL KTP yang lolos `pickSafeStorageUrl` (misal kosong atau hanya mengirim UUID mentah). |
| `403` | `SELLER_CENTER_NOT_ELIGIBLE` | Pemanggil adalah Admin/Staf Platform. |
| `409` | `VENDOR_ALREADY_REGISTERED` | User sudah memiliki toko. `error.details` menyertakan `{ onboarding }`. |
| `429` | `RATE_LIMIT_EXCEEDED` | Melebihi 30 req/menit (`transactional_write`). |
| `503` | `VENDOR_ROLE_SYNC_FAILED` | Gagal menyinkronkan peran `Vendor Owner` ke `UserModule` (toko & wallet di-rollback). |

---

## 2. Status Onboarding Penjual (`GET /api/v1/vendors/me/onboarding`)

Mengembalikan state onboarding toko milik pengguna (atau toko tempat pengguna terdaftar sebagai staf `ACTIVE`). Jika pengguna adalah pemilik toko, endpoint ini juga menjalankan *self-healing* `roleReconciler.ensureOwnerRole(ownerId, shop.id)` secara otomatis.

- **Auth & Guards**: `JwtAuthGuard` + `assertNotPlatformAdminOrStaff`
- **Rate Limit**: `public_read` (240 req/menit)

### Pemetaan State Onboarding (`resolveOnboarding`)

| Kondisi Toko | `state` | `nextAction` | `sellerCenterEligible` |
| :--- | :--- | :--- | :--- |
| Belum punya toko / bukan staf aktif | `NOT_REGISTERED` | `REGISTER_SHOP` | `false` |
| `shop.status === 'SUSPENDED'` | `SUSPENDED` | `CONTACT_SUPPORT` | `true` |
| `verificationStatus === 'VERIFIED'` | `VERIFIED` | `OPEN_SELLER_CENTER` | `true` |
| `verificationStatus === 'PENDING_REVIEW'` | `KYC_PENDING` | `WAIT_REVIEW` | `true` |
| `verificationStatus === 'REJECTED'` | `KYC_REJECTED` | `RESUBMIT_KYC` | `true` |
| Lainnya (`UNVERIFIED`) | `KYC_REQUIRED` | `SUBMIT_KYC` | `true` |

### Contoh Request & Respons (`200 OK`)

```bash
curl -X GET "http://localhost:8010/api/v1/vendors/me/onboarding" \
  -H "Authorization: Bearer <ACCESS_TOKEN>"
```

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": {
    "state": "VERIFIED",
    "nextAction": "OPEN_SELLER_CENTER",
    "sellerCenterEligible": true,
    "shop": {
      "id": "cm3abc1230001",
      "name": "Toko Berkah Elektronik",
      "slug": "toko-berkah-elektronik-a7k2",
      "logoUrl": "https://cdn.larisin.com/vendors/cm3abc1230001/logo/logo.png",
      "bannerUrl": null,
      "category": "ELECTRONICS",
      "city": "Jakarta Selatan",
      "province": "DKI Jakarta",
      "address": "Jl. Kemang Raya No. 12",
      "status": "ACTIVE_VERIFIED",
      "verificationStatus": "VERIFIED",
      "rejectionReason": null,
      "bank": {
        "code": "BCA",
        "accountName": "Budi Santoso",
        "accountNumberMasked": "••••7890"
      },
      "wallet": {
        "tier": "VERIFIED",
        "balance": "1250000"
      }
    },
    "checklist": []
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T08:21:00.000Z",
    "path": "/api/v1/vendors/me/onboarding",
    "requestId": "req-002",
    "durationMs": 9
  }
}
```

### Error yang Mungkin Terjadi

| HTTP | `error.code` | Kondisi |
| :--- | :--- | :--- |
| `401` | `UNAUTHORIZED` | Token JWT tidak ada/tidak valid. |
| `403` | `SELLER_CENTER_NOT_ELIGIBLE` | Pemanggil adalah Admin/Staf Platform. |
| `503` | `VENDOR_ROLE_SYNC_FAILED` | Self-healing role gagal saat menyinkronkan `Vendor Owner`. |

---

## 3. Detail Toko Milik Sendiri (`GET /api/v1/vendors/me`)

Endpoint backward-compatible yang mengembalikan record penuh entitas `Shop` (beserta relasi `couriers` dan `wallet`) milik pengguna yang login, atau toko tempat pengguna terdaftar sebagai staf `ACTIVE`.

- **Auth & Guards**: `JwtAuthGuard` + `assertNotPlatformAdminOrStaff`
- **Rate Limit**: `public_read` (240 req/menit)

### Contoh Request & Respons (`200 OK`)

```bash
curl -X GET "http://localhost:8010/api/v1/vendors/me" \
  -H "Authorization: Bearer <ACCESS_TOKEN>"
```

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": {
    "id": "cm3abc1230001",
    "userId": "usr_01",
    "name": "Toko Berkah Elektronik",
    "slug": "toko-berkah-elektronik-a7k2",
    "description": "Menjual perlengkapan elektronik rumah tangga bergaransi resmi.",
    "category": "ELECTRONICS",
    "status": "ACTIVE_VERIFIED",
    "verificationStatus": "VERIFIED",
    "documentKtpUrl": "https://cdn.larisin.com/vendors/pending/usr_01/ktp/ktp.jpg",
    "documentNpwpUrl": null,
    "logoUrl": "https://cdn.larisin.com/vendors/cm3abc1230001/logo/logo.png",
    "bannerUrl": null,
    "address": "Jl. Kemang Raya No. 12",
    "city": "Jakarta Selatan",
    "province": "DKI Jakarta",
    "postalCode": "12730",
    "bankCode": "BCA",
    "bankAccountNumber": "1234567890",
    "bankAccountName": "Budi Santoso",
    "couriers": [
      {
        "id": "cour_01",
        "shopId": "cm3abc1230001",
        "courierName": "JNE",
        "isActive": true
      }
    ],
    "wallet": {
      "id": "wal_01",
      "shopId": "cm3abc1230001",
      "tier": "VERIFIED",
      "balance": "1250000",
      "frozenBalance": "0",
      "totalEarnings": "5000000",
      "totalWithdrawn": "3750000",
      "monthlyWithdrawalLimit": null,
      "monthlyWithdrawnAmount": "0"
    }
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T08:22:00.000Z",
    "path": "/api/v1/vendors/me",
    "requestId": "req-003",
    "durationMs": 8
  }
}
```

### Error yang Mungkin Terjadi

| HTTP | `error.code` | Kondisi |
| :--- | :--- | :--- |
| `403` | `SELLER_CENTER_NOT_ELIGIBLE` | Pemanggil adalah Admin/Staf Platform. |
| `404` | `SHOP_NOT_FOUND` | Pengguna belum memiliki toko dan bukan staf aktif toko mana pun. |

---

## 4. Ajukan / Kirim Ulang Verifikasi KYC (`POST /api/v1/vendors/me/verification`)

Mengunggah ulang dokumen KTP (wajib) dan NPWP (opsional) untuk verifikasi KYC toko milik pengguna. Mengubah `verificationStatus` menjadi `PENDING_REVIEW` dan memancarkan event `vendor.verification_requested`.

- **Auth & Guards**: `JwtAuthGuard` (service memverifikasi `shop.userId === user.sub`, sehingga staf toko tidak dapat mengajukan KYC atas nama pemilik).
- **Rate Limit**: `mutation` (90 req/menit)

### Request Body (`SubmitVerificationDto`)

| Field | Tipe | Wajib? | Aturan Validasi |
| :--- | :--- | :--- | :--- |
| `ktpUrl` | `string` | Ya | Tidak boleh kosong, maks 1000 karakter, `@IsSafeStorageUrl()`. |
| `npwpUrl` | `string` | Opsional | Maks 1000 karakter, `@IsSafeStorageUrl()`. |

### Contoh Request & Respons (`201 Created`)

```bash
curl -X POST "http://localhost:8010/api/v1/vendors/me/verification" \
  -H "Authorization: Bearer <ACCESS_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{
    "ktpUrl": "https://cdn.larisin.com/vendors/cm3abc1230001/ktp/ktp-v2.jpg",
    "npwpUrl": "https://cdn.larisin.com/vendors/cm3abc1230001/npwp/npwp.pdf"
  }'
```

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Success",
  "data": {
    "id": "cm3abc1230001",
    "userId": "usr_01",
    "name": "Toko Berkah Elektronik",
    "verificationStatus": "PENDING_REVIEW",
    "documentKtpUrl": "https://cdn.larisin.com/vendors/cm3abc1230001/ktp/ktp-v2.jpg",
    "documentNpwpUrl": "https://cdn.larisin.com/vendors/cm3abc1230001/npwp/npwp.pdf"
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T08:23:00.000Z",
    "path": "/api/v1/vendors/me/verification",
    "requestId": "req-004",
    "durationMs": 22
  }
}
```

### Error yang Mungkin Terjadi

| HTTP | `error.code` | Kondisi |
| :--- | :--- | :--- |
| `400` | `Bad Request` / `BAD_REQUEST` | `ktpUrl` kosong atau URL tidak lolos `@IsSafeStorageUrl()`. |
| `403` | `SELLER_CENTER_NOT_ELIGIBLE` | Pemanggil adalah Admin/Staf Platform. |
| `403` | `FORBIDDEN` | Pemanggil adalah staf toko (bukan `shop.userId`). |
| `404` | `SHOP_NOT_FOUND` | Toko tidak ditemukan untuk pengguna. |

---

## 5. Profil Publik Toko (`GET /api/v1/vendors/:shopId`)

Mengambil informasi publik toko yang aman ditampilkan di storefront B2C (menggunakan presenter `toPublicShop` tanpa mengekspos KTP, NPWP, atau nomor rekening).

- **Auth & Guards**: Publik (tanpa autentikasi)
- **Rate Limit**: `public_read` (240 req/menit)

### Contoh Request & Respons (`200 OK`)

```bash
curl -X GET "http://localhost:8010/api/v1/vendors/cm3abc1230001"
```

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": {
    "id": "cm3abc1230001",
    "name": "Toko Berkah Elektronik",
    "slug": "toko-berkah-elektronik-a7k2",
    "logoUrl": "https://cdn.larisin.com/vendors/cm3abc1230001/logo/logo.png",
    "bannerUrl": null,
    "description": "Menjual perlengkapan elektronik rumah tangga bergaransi resmi.",
    "city": "Jakarta Selatan",
    "province": "DKI Jakarta",
    "address": "Jl. Kemang Raya No. 12",
    "status": "ACTIVE_VERIFIED",
    "verificationStatus": "VERIFIED",
    "isVerified": true,
    "rating": 4.9,
    "createdAt": "2026-11-20T03:00:00.000Z"
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T08:24:00.000Z",
    "path": "/api/v1/vendors/cm3abc1230001",
    "requestId": "req-005",
    "durationMs": 5
  }
}
```

### Error yang Mungkin Terjadi

| HTTP | `error.code` | Kondisi |
| :--- | :--- | :--- |
| `404` | `SHOP_NOT_FOUND` | `shopId` tidak ditemukan di tabel `shops`. |

---

## 6. Perbarui Profil Toko (`PATCH /api/v1/vendors/:shopId`)

Memperbarui informasi toko oleh pemilik atau staf dengan izin `shop:update`. Jika terdapat perubahan pada field profil (`name`, `description`, `category`, `address`, `city`, `province`, `postalCode`), service memancarkan audit event `SHOP_INFO_UPDATED` melalui `ShopAuditPublisher`.

- **Auth & Guards**: `JwtAuthGuard`, `ShopOwnershipGuard`, `PermissionsGuard`
- **Permission**: `shop:update` (`isTenantSpecific: true`)
- **Rate Limit**: `mutation` (90 req/menit)

> [!WARNING] Implementation Note
> Pada `ShopOwnershipGuard` (`src/modules/vendor/guards/shop-ownership.guard.ts`), ketika `shopId` tidak ditemukan di database, guard mengembalikan `false` (baris 34–36). Di NestJS, guard yang mengembalikan `false` otomatis melempar `ForbiddenException` (**HTTP `403`**), bukan meneruskan ke controller untuk menghasilkan `404 SHOP_NOT_FOUND` seperti yang tertulis pada komentar kode.

### Request Body (`UpdateShopDto`)

| Field | Tipe | Wajib? | Aturan Validasi |
| :--- | :--- | :--- | :--- |
| `name` | `string` | Opsional | String. |
| `description` | `string` | Opsional | String. |
| `category` | `string` | Opsional | String. |
| `address` | `string` | Opsional | String. |
| `city` | `string` | Opsional | String. |
| `province` | `string` | Opsional | String. |
| `postalCode` | `string` | Opsional | String. |
| `logoUrl` | `string` | Opsional | Maks 1000 karakter, `@IsSafeStorageUrl()`. |
| `bannerUrl` | `string` | Opsional | Maks 1000 karakter, `@IsSafeStorageUrl()`. |
| `bankCode` | `string` | Opsional | String (legacy field pada tabel `shops`). |
| `bankAccountNumber` | `string` | Opsional | String (legacy field pada tabel `shops`). |
| `bankAccountName` | `string` | Opsional | String (legacy field pada tabel `shops`). |

### Contoh Request & Respons (`200 OK`)

```bash
curl -X PATCH "http://localhost:8010/api/v1/vendors/cm3abc1230001" \
  -H "Authorization: Bearer <ACCESS_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{
    "description": "Toko elektronik resmi dengan layanan purnajual 24 jam.",
    "city": "Jakarta Pusat"
  }'
```

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": {
    "id": "cm3abc1230001",
    "name": "Toko Berkah Elektronik",
    "description": "Toko elektronik resmi dengan layanan purnajual 24 jam.",
    "city": "Jakarta Pusat",
    "updatedAt": "2026-11-24T08:25:00.000Z"
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T08:25:00.000Z",
    "path": "/api/v1/vendors/cm3abc1230001",
    "requestId": "req-006",
    "durationMs": 19
  }
}
```

### Error yang Mungkin Terjadi

| HTTP | `error.code` | Kondisi |
| :--- | :--- | :--- |
| `400` | `Bad Request` | URL `logoUrl`/`bannerUrl` tidak valid. |
| `403` | `SHOP_ACCESS_DENIED` | Pemanggil adalah Admin/Staf Platform atau bukan pemilik/staf toko tersebut. |
| `403` | `Forbidden` | `shopId` tidak ditemukan (akibat `ShopOwnershipGuard` mengembalikan `false`). |
| `403` | `INSUFFICIENT_PERMISSION` | Staf toko tidak memiliki izin `shop:update`. |

---

## 7. Approval atau Penangguhan Toko oleh Admin (`PUT /api/v1/vendors/:shopId/approve`)

Mengubah status toko oleh Admin Platform. Jika `status: ACTIVE_VERIFIED`, sistem juga menaikkan tier `SellerWallet` menjadi `VERIFIED` (`monthlyWithdrawalLimit: null`), menyinkronkan peran `Vendor Owner`, dan memancarkan event `vendor.approved`. Jika `status: SUSPENDED`, sistem menyimpan `rejectionReason` dan memancarkan `vendor.suspended`.

- **Auth & Guards**: `JwtAuthGuard`, `PermissionsGuard`
- **Permission**: `vendor:approve` (Global)
- **Rate Limit**: `mutation` (90 req/menit)

### Request Body (`ApproveShopDto`)

| Field | Tipe | Wajib? | Aturan Validasi |
| :--- | :--- | :--- | :--- |
| `status` | `ShopStatus` | Ya | Enum: `ACTIVE_BASIC`, `ACTIVE_VERIFIED`, `SUSPENDED`, `INACTIVE`. |
| `approvalNotes` | `string \| null` | Opsional | Catatan persetujuan atau alasan penangguhan. |
| `adminId` | `string` | Ya (di DTO) | `@IsString() @IsNotEmpty()` pada DTO (walaupun controller menimpa `approveShopDto.adminId = user.sub` setelah validasi, klien **tetap harus mengirim `adminId` tidak kosong** agar lolos `ValidationPipe`). |

### Contoh Request & Respons (`200 OK`)

```bash
curl -X PUT "http://localhost:8010/api/v1/vendors/cm3abc1230001/approve" \
  -H "Authorization: Bearer <ADMIN_ACCESS_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{
    "status": "ACTIVE_VERIFIED",
    "approvalNotes": "Dokumen lengkap dan sesuai.",
    "adminId": "adm_01"
  }'
```

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": {
    "id": "cm3abc1230001",
    "status": "ACTIVE_VERIFIED",
    "verificationStatus": "VERIFIED",
    "verifiedBy": "adm_01",
    "verifiedAt": "2026-11-24T08:26:00.000Z",
    "couriers": [],
    "wallet": {
      "id": "wal_01",
      "tier": "VERIFIED",
      "monthlyWithdrawalLimit": null
    }
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T08:26:00.000Z",
    "path": "/api/v1/vendors/cm3abc1230001/approve",
    "requestId": "req-007",
    "durationMs": 31
  }
}
```

### Error yang Mungkin Terjadi

| HTTP | `error.code` | Kondisi |
| :--- | :--- | :--- |
| `400` | `Bad Request` | `status` tidak valid atau `adminId` tidak dikirim. |
| `403` | `INSUFFICIENT_PERMISSION` | Admin tidak memiliki izin `vendor:approve`. |
| `404` | `SHOP_NOT_FOUND` | Toko tidak ditemukan. |

> [!WARNING] Implementation Note
> `VendorService.approveShop()` (`src/modules/vendor/service/vendor.service.ts:524–583`) belum menggunakan *optimistic locking* maupun *status transition guard*, serta hanya menaikkan `SellerWallet` secara **satu arah** (`ACTIVE_VERIFIED` → `tier = VERIFIED`, `monthlyWithdrawalLimit = null`). Menurunkan status toko ke `ACTIVE_BASIC` atau `SUSPENDED` **tidak** menurunkan `SellerWallet` kembali ke `BASIC` (`Rp 5.000.000`), sementara `WithdrawalService` hanya memeriksa `wallet.tier` (tidak memeriksa `shop.verificationStatus`). Lihat detail di [Alur Verifikasi KYC (Bagian 5)](../20-business-flows/kyc-verification-and-admin-review.md#5-concurrency--race-conditions) dan [Security Backlog](../40-security/security-controls.md).

---

## 8. Verifikasi Dokumen KYC oleh Admin (`PUT /api/v1/vendors/:shopId/verify`)

Menyetujui (`APPROVE`) atau menolak (`REJECT`) dokumen KTP/NPWP toko dalam transaksi Prisma:

- `APPROVE`: `verificationStatus = VERIFIED`, `status = ACTIVE_VERIFIED`, `wallet.tier = VERIFIED`, `wallet.monthlyWithdrawalLimit = null`, sinkron peran `Vendor Owner`, emit `vendor.verified`.
- `REJECT`: `verificationStatus = REJECTED`, `status = ACTIVE_BASIC`, simpan `rejectionReason`, emit `vendor.verification_rejected`.

- **Auth & Guards**: `JwtAuthGuard`, `PermissionsGuard`
- **Permission**: `vendor:verify` (Global)
- **Rate Limit**: `mutation` (90 req/menit)

### Request Body (`VerifyShopDto`)

| Field | Tipe | Wajib? | Aturan Validasi |
| :--- | :--- | :--- | :--- |
| `action` | `'APPROVE' \| 'REJECT'` | Ya | `@IsEnum(['APPROVE', 'REJECT'])`. |
| `reason` | `string` | Opsional | Alasan penolakan (disarankan diisi saat `action: 'REJECT'`). |

### Contoh Request & Respons (`200 OK`)

```bash
curl -X PUT "http://localhost:8010/api/v1/vendors/cm3abc1230001/verify" \
  -H "Authorization: Bearer <ADMIN_ACCESS_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{
    "action": "REJECT",
    "reason": "Foto KTP buram dan NIK tidak terbaca jelas."
  }'
```

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": {
    "id": "cm3abc1230001",
    "status": "ACTIVE_BASIC",
    "verificationStatus": "REJECTED",
    "rejectionReason": "Foto KTP buram dan NIK tidak terbaca jelas.",
    "verifiedAt": null,
    "verifiedBy": null
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T08:27:00.000Z",
    "path": "/api/v1/vendors/cm3abc1230001/verify",
    "requestId": "req-008",
    "durationMs": 27
  }
}
```

### Error yang Mungkin Terjadi

| HTTP | `error.code` | Kondisi |
| :--- | :--- | :--- |
| `400` | `Bad Request` | `action` bukan `APPROVE` atau `REJECT`. |
| `403` | `INSUFFICIENT_PERMISSION` | Tidak memiliki izin `vendor:verify`. |
| `404` | `SHOP_NOT_FOUND` | Toko tidak ditemukan. |

> [!WARNING] Implementation Note
> `VendorService.verifyShop()` (`src/modules/vendor/service/vendor.service.ts:588–651`) belum menerapkan *optimistic locking* atau *status guard* (mis. `where: { id: shopId, verificationStatus: 'PENDING_REVIEW' }`). Jika dua Admin memanggil `APPROVE` dan `REJECT` secara bersamaan (*race condition*), cabang `APPROVE` menaikkan `SellerWallet` satu arah ke `VERIFIED` (`monthlyWithdrawalLimit = null`), sedangkan cabang `REJECT` **tidak pernah** menurunkan dompet kembali ke `BASIC` — meninggalkan toko berstatus `REJECTED`/`ACTIVE_BASIC` dengan dompet tanpa batas bulanan (terlebih karena `WithdrawalService` hanya memeriksa `wallet.tier`). Lihat [Alur Verifikasi KYC (Bagian 5)](../20-business-flows/kyc-verification-and-admin-review.md#5-concurrency--race-conditions).

---

## 9. Hapus Toko oleh Admin (`DELETE /api/v1/vendors/:shopId`)

Menghapus record toko secara permanen (relasi anak seperti `couriers`, `wallet`, `withdrawals`, `bankAccounts`, `members`, `staffInvitations`, `activityLogs` ikut terhapus melalui `onDelete: Cascade`).

- **Auth & Guards**: `JwtAuthGuard`, `PermissionsGuard`
- **Permission**: `vendor:delete` (Global)
- **Rate Limit**: `mutation` (90 req/menit)

### Contoh Request & Respons (`200 OK`)

```bash
curl -X DELETE "http://localhost:8010/api/v1/vendors/cm3abc1230001" \
  -H "Authorization: Bearer <ADMIN_ACCESS_TOKEN>"
```

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": {
    "id": "cm3abc1230001",
    "name": "Toko Berkah Elektronik"
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T08:28:00.000Z",
    "path": "/api/v1/vendors/cm3abc1230001",
    "requestId": "req-009",
    "durationMs": 16
  }
}
```

### Error yang Mungkin Terjadi

| HTTP | `error.code` | Kondisi |
| :--- | :--- | :--- |
| `403` | `INSUFFICIENT_PERMISSION` | Tidak memiliki izin `vendor:delete`. |
| `404` | `SHOP_NOT_FOUND` | Toko tidak ditemukan. |

---

## 10. Daftar Semua Kurir Toko (`GET /api/v1/vendors/:shopId/couriers`)

Mengambil seluruh konfigurasi `ShopCourier` (aktif maupun nonaktif) milik suatu toko, diurutkan berdasarkan `createdAt ASC`.

- **Auth & Guards**: Publik
- **Rate Limit**: `public_read` (240 req/menit)

### Contoh Request & Respons (`200 OK`)

```bash
curl -X GET "http://localhost:8010/api/v1/vendors/cm3abc1230001/couriers"
```

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": [
    {
      "id": "cour_01",
      "shopId": "cm3abc1230001",
      "courierName": "JNE",
      "isActive": true,
      "createdAt": "2026-11-20T03:05:00.000Z",
      "updatedAt": "2026-11-20T03:05:00.000Z"
    }
  ],
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T08:29:00.000Z",
    "path": "/api/v1/vendors/cm3abc1230001/couriers",
    "requestId": "req-010",
    "durationMs": 6
  }
}
```

---

## 11. Atur / Upsert Kurir Toko (`POST /api/v1/vendors/:shopId/couriers`)

Mengaktifkan atau menonaktifkan kurir untuk toko tertentu (upsert berdasarkan kunci unik `(shopId, courierName)`).

- **Auth & Guards**: `JwtAuthGuard`, `ShopOwnershipGuard`, `PermissionsGuard`
- **Permission**: `shop:courier:manage` (`isTenantSpecific: true`)
- **Rate Limit**: `mutation` (90 req/menit)

### Request Body (`SetupCourierDto`)

| Field | Tipe | Wajib? | Aturan Validasi |
| :--- | :--- | :--- | :--- |
| `courierName` | `CourierName` | Ya | Enum: `JNE`, `J_T`, `SICEPAT`, `TIKI`, `POS`, `GRAB`, `GOJEK`. |
| `isActive` | `boolean` | Opsional | Default `true` apabila tidak dikirim. |

### Contoh Request & Respons (`201 Created`)

```bash
curl -X POST "http://localhost:8010/api/v1/vendors/cm3abc1230001/couriers" \
  -H "Authorization: Bearer <ACCESS_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{
    "courierName": "SICEPAT",
    "isActive": true
  }'
```

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Success",
  "data": {
    "id": "cour_02",
    "shopId": "cm3abc1230001",
    "courierName": "SICEPAT",
    "isActive": true,
    "createdAt": "2026-11-24T08:30:00.000Z",
    "updatedAt": "2026-11-24T08:30:00.000Z"
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T08:30:00.000Z",
    "path": "/api/v1/vendors/cm3abc1230001/couriers",
    "requestId": "req-011",
    "durationMs": 12
  }
}
```

---

## 12. Daftar Nama Kurir Aktif (`GET /api/v1/vendors/:shopId/couriers/active`)

Mengembalikan array string nama kurir yang berstatus `isActive: true` untuk toko tersebut. Tidak melempar `404` jika toko belum punya kurir (mengembalikan `[]`).

- **Auth & Guards**: Publik
- **Rate Limit**: `public_read` (240 req/menit)

### Contoh Request & Respons (`200 OK`)

```bash
curl -X GET "http://localhost:8010/api/v1/vendors/cm3abc1230001/couriers/active"
```

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": ["JNE", "SICEPAT"],
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T08:31:00.000Z",
    "path": "/api/v1/vendors/cm3abc1230001/couriers/active",
    "requestId": "req-012",
    "durationMs": 4
  }
}
```

---

## 13. Daftar Seluruh Toko untuk Admin (`GET /api/v1/admin/shops`)

Mengambil daftar toko terpaginasi lengkap dengan `couriers`, `wallet`, dan objek `summary` di level root (pending review/unverified, active verified, suspended, total).

- **Controller**: `AdminVendorController`
- **Auth & Guards**: `JwtAuthGuard`, `PermissionsGuard`
- **Permission**: `vendor:read` (Global)
- **Rate Limit**: `public_read` (240 req/menit)

### Query Parameters (`AdminShopQueryDto`)

| Parameter | Tipe | Default | Aturan Validasi & Perilaku |
| :--- | :--- | :--- | :--- |
| `page` | `number` | `1` | Integer `>= 1`. |
| `limit` | `number` | `20` | Integer `1..100`. |
| `search` | `string` | — | Maks 100 karakter; pencarian case-insensitive pada `name`, `slug`, `category`, `city`, `province`. |
| `status` | `string` | — | `ALL`, `ACTIVE_BASIC`, `ACTIVE_VERIFIED`, `SUSPENDED`, `INACTIVE`, atau alias `PENDING_APPROVAL` / `PENDING_REVIEW` (memfilter `verificationStatus = PENDING_REVIEW`). |
| `verificationStatus` | `string` | — | `ALL`, `UNVERIFIED`, `PENDING_REVIEW`, `VERIFIED`, `REJECTED`. |
| `sortBy` | `string` | `createdAt` | `name`, `category`, `status`, `verificationStatus`, `createdAt`, `updatedAt`. |
| `sortOrder` | `string` | `desc` | `asc` atau `desc`. |

### Contoh Request & Respons (`200 OK`)

```bash
curl -X GET "http://localhost:8010/api/v1/admin/shops?page=1&limit=20&verificationStatus=PENDING_REVIEW&sortBy=createdAt&sortOrder=desc" \
  -H "Authorization: Bearer <ADMIN_ACCESS_TOKEN>"
```

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": [
    {
      "id": "cm3abc1230001",
      "name": "Toko Berkah Elektronik",
      "slug": "toko-berkah-elektronik-a7k2",
      "status": "ACTIVE_BASIC",
      "verificationStatus": "PENDING_REVIEW",
      "couriers": [],
      "wallet": {
        "id": "wal_01",
        "tier": "BASIC",
        "balance": "0"
      }
    }
  ],
  "summary": {
    "pendingReview": 4,
    "activeVerified": 21,
    "suspended": 2,
    "total": 30
  },
  "error": null,
  "meta": {
    "total": 4,
    "page": 1,
    "limit": 20,
    "totalPages": 1,
    "timestamp": "2026-11-24T08:32:00.000Z",
    "path": "/api/v1/admin/shops?page=1&limit=20&verificationStatus=PENDING_REVIEW&sortBy=createdAt&sortOrder=desc",
    "requestId": "req-013",
    "durationMs": 24
  }
}
```

---

## 14. Perbarui / Cek Stok Produk Penjual (`POST /api/v1/vendor/products/:productId/stock`)

Endpoint guard stok yang memeriksa apakah terdapat pesanan aktif di `OrderModule` (melalui `eventEmitter.emitAsync('stock.check-active-orders', { productId, vendorId })` — *kode aktual*: hanya memeriksa status `['PENDING', 'PROCESSING']`, **bukan** `PAID`/`PACKED`) sebelum mengizinkan stok disetel ke `0`. Jika tidak ada pesanan aktif dan `stock === 0`, endpoint memancarkan event `product-stock-depleted` `[Orphan — Belum Ada Listener]`.

- **Controller**: `ProductStockController`
- **Auth & Guards**: `JwtAuthGuard`
- **Rate Limit**: `mutation` (90 req/menit)

### Request Body (`UpdateStockDto`)

| Field | Tipe | Wajib? | Aturan Validasi |
| :--- | :--- | :--- | :--- |
| `stock` | `number` | Ya | `@IsInt()` dan `@Min(0)` (bilangan bulat non-negatif). |

### Contoh Request & Respons (`201 Created`)

```bash
curl -X POST "http://localhost:8010/api/v1/vendor/products/prod_001/stock" \
  -H "Authorization: Bearer <ACCESS_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{ "stock": 0 }'
```

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Success",
  "data": {
    "message": "Stok berhasil diperbarui",
    "productId": "prod_001",
    "newStock": 0
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T08:33:00.000Z",
    "path": "/api/v1/vendor/products/prod_001/stock",
    "requestId": "req-014",
    "durationMs": 14
  }
}
```

### Error yang Mungkin Terjadi

| HTTP | `error.code` | Kondisi |
| :--- | :--- | :--- |
| `400` | `Bad Request` | `stock` bukan integer atau bernilai negatif. |
| `403` | `SELLER_CENTER_NOT_ELIGIBLE` | Saat `stock === 0` dan pemanggil adalah Admin/Staf Platform. |
| `404` | `SHOP_NOT_FOUND` | Saat `stock === 0` dan pemanggil tidak memiliki toko. |
| `409` | `CONFLICT` | Terdapat pesanan aktif yang sedang diproses untuk produk ini (dilempar sebagai raw `HttpException(..., HttpStatus.CONFLICT)`). |

> [!WARNING] Implementation Note
>
> 1. `ProductStockController` hanya memakai `@UseGuards(JwtAuthGuard)` tanpa `PermissionsGuard` / `@RequirePermissions({ action: 'product:update', isTenantSpecific: true })`. Jika `dto.stock > 0`, controller bahkan tidak memverifikasi kepemilikan toko atau keberadaan produk.
> 2. Endpoint ini **tidak** mengubah stok di database `ProductCatalogModule` secara langsung, dan event `product-stock-depleted` yang dipancarkan berstatus **`[Orphan — Belum Ada Listener]`** (belum ada satu pun `@OnEvent('product-stock-depleted')` di repositori).
> 3. **Celah Query Status & *Fail-Open* pada `stock.check-active-orders`**: Listener `OrderEventHandler` (`src/modules/order/service/order-event.handler.ts:74`) hanya memeriksa `SubOrder.status IN ['PENDING', 'PROCESSING']` (melewatkan status `PAID` & `PACKED`). Selain itu, blok `try/catch` pada `order-event.handler.ts:79–82` menelan DB error dan mengembalikan **`false`** (**fail-open** → HTTP `201`), sehingga meniadakan fallback *fail-closed* `catch { return true }` milik `ProductStockService`. Di `OrderModule` juga terdapat duplikasi kontrak sinkron `ORDER_CONTRACT.checkActiveOrders` yang saat ini menganggur (`0 callers`).
> 4. Error `409` menggunakan `new HttpException('...', HttpStatus.CONFLICT)` alih-alih `ConflictAppException`, sehingga `error.code` di-resolve oleh `GlobalExceptionFilter` menjadi `"CONFLICT"` dan `error.details` bernilai `null`.
