---
title: "API Reference — Vouchers & Promos"
module: order-module
doc_type: api-reference
status: active
owner: backend-order-team
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/order/controller/voucher.controller.ts
  - src/modules/order/dto/voucher.dto.ts
  - src/modules/order/service/parent-order.service.ts
---

# API Reference — Vouchers & Promos

Dokumen ini mendokumentasikan seluruh **8 handler method** pada `VoucherController` (`src/modules/order/controller/voucher.controller.ts`) yang mengelola katalog voucher platform, klaim voucher per akun (`UserVoucher`), validasi kelayakan keranjang, serta CRUD voucher oleh admin (`promotion:manage`).

Seluruh voucher platform di Larisin mengikuti kebijakan **100% Platform-Funded Subsidy**: potongan diskon mengurangi `BuyerPaid` pembeli, tetapi **tidak** mengurangi `NetPayout` penjual (`NetPayout = Subtotal + Shipping - AdminFee`).

## Matriks Multi-Route Alias

`VoucherController` menggunakan `@Controller()` (tanpa prefix) dan mendaftarkan banyak path alias di setiap decorator demi kompatibilitas lintas portal (Storefront, Order API, Admin Panel, dan legacy `/api/*`). Karena global prefix aplikasi di `src/main.ts` adalah `api/v1`, alias yang diawali `api/...` menghasilkan URL ber-prefix ganda `/api/v1/api/...`.

| No | Handler Method | HTTP | Canonical Route (Disarankan) | Seluruh Alias Terdaftar (di bawah `/api/v1/`) | Guard & Permission | Rate Limit Tier |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `getActiveVouchers` | `GET` | `/api/v1/vouchers` | `vouchers`, `orders/vouchers`, `admin/vouchers`, `api/vouchers`, `api/orders/vouchers`, `api/admin/vouchers` | Publik | `public_read` (240/m) |
| 2 | `getVoucherById` | `GET` | `/api/v1/vouchers/:id` | `vouchers/:id`, `orders/vouchers/:id`, `admin/vouchers/:id`, `api/vouchers/:id`, `api/orders/vouchers/:id`, `api/admin/vouchers/:id` | Publik | `public_read` (240/m) |
| 3 | `validateVoucher` | `POST` | `/api/v1/vouchers/validate` | `vouchers/validate`, `orders/vouchers/validate`, `api/vouchers/validate`, `api/orders/vouchers/validate` | Publik | `transactional_write` (30/m) |
| 4 | `createVoucher` | `POST` | `/api/v1/admin/vouchers` | `vouchers`, `orders/vouchers`, `admin/vouchers`, `api/vouchers`, `api/orders/vouchers`, `api/admin/vouchers` | `JwtAuthGuard`, `PermissionsGuard` (`promotion:manage`) | `transactional_write` (30/m) |
| 5 | `updateVoucher` | `PUT` | `/api/v1/admin/vouchers/:id` | `vouchers/:id`, `orders/vouchers/:id`, `admin/vouchers/:id`, `api/vouchers/:id`, `api/orders/vouchers/:id`, `api/admin/vouchers/:id` | `JwtAuthGuard`, `PermissionsGuard` (`promotion:manage`) | `transactional_write` (30/m) |
| 6 | `deleteVoucher` | `DELETE` | `/api/v1/admin/vouchers/:id` | `vouchers/:id`, `orders/vouchers/:id`, `admin/vouchers/:id`, `api/vouchers/:id`, `api/orders/vouchers/:id`, `api/admin/vouchers/:id` | `JwtAuthGuard`, `PermissionsGuard` (`promotion:manage`) | `transactional_write` (30/m) |
| 7 | `getMyVouchers` | `GET` | `/api/v1/vouchers/my` | `vouchers/my`, `orders/vouchers/my`, `api/vouchers/my`, `api/orders/vouchers/my` | `OptionalJwtAuthGuard` | `public_read` (240/m) |
| 8 | `claimVoucher` | `POST` | `/api/v1/vouchers/:id/claim` | `vouchers/:id/claim`, `orders/vouchers/:id/claim`, `api/vouchers/:id/claim`, `api/orders/vouchers/:id/claim` | `OptionalJwtAuthGuard` | `transactional_write` (30/m) |

> [!WARNING] Implementation Note
> 1. **Celah Keamanan `OptionalJwtAuthGuard` (Untrusted `userId` Fallback)**: Pada `GET /vouchers/my` (`voucher.controller.ts:111-121`) dan `POST /vouchers/:id/claim` (`voucher.controller.ts:138-150`), jika client tidak mengirim JWT, controller jatuh ke fallback `queryUserId || bodyUserId || req.headers['x-user-id']`. Penyerang tanpa autentikasi dapat memalsukan `userId` orang lain untuk mengintip daftar voucher milik user lain maupun menguras kuota voucher (`quota`) dengan `userId` acak. Hardening yang disarankan: ganti ke `JwtAuthGuard` wajib dan baca hanya dari `req.user.id`.
> 2. **Urutan Deklarasi Route (`/:id` sebelum `/my`)**: Di `voucher.controller.ts`, `GET vouchers/:id` dideklarasikan di baris 38, **sebelum** `GET vouchers/my` di baris 105. Pada Fastify adapter (`find-my-way` radix router) route statis `/my` tetap diprioritaskan di atas parametric `/:id`, namun urutan ini melanggar praktik terbaik NestJS dan akan langsung rusak (mengembalikan 404 `"Voucher dengan ID 'my' tidak ditemukan"`) jika adapter diganti ke Express.
> 3. **Potensi Race Condition Kuota Klaim**: `ParentOrderService.claimVoucher()` (`parent-order.service.ts:6046-6060`) mengecek `tx.userVoucher.count()` lalu menjalankan `tx.userVoucher.create()` tanpa `SELECT ... FOR UPDATE` pada baris `vouchers`. Di bawah trafik tinggi (flash voucher), dua transaksi paralel dapat sama-sama lolos cek kuota dan melampaui batas `voucher.quota`.
> 4. **Fallback In-Memory Saat DB Kosong/Error**: Jika tabel `vouchers` kosong atau query gagal, `ParentOrderService` mengembalikan 2 voucher hardcoded di memori (`voucher-50k` / `GADGETON50K` dan `voucher-100k` / `PROMO100K`).

---

## 1. `GET /api/v1/vouchers`

Mengambil daftar voucher dengan dukungan pagination, pencarian, filter status masa berlaku, dan pengurutan.

### Query Parameters (`VoucherQueryDto`)

| Parameter | Tipe | Default | Validasi / Nilai | Keterangan |
| --- | --- | --- | --- | --- |
| `page` | `number` | `1` | `@Type(() => Number)`, `@Min(1)` | Nomor halaman |
| `limit` | `number` | `20` | `@Type(() => Number)`, `@Min(1)` (di-cap maks `100` di service) | Jumlah item per halaman |
| `search` | `string` | - | `@IsOptional()`, `@IsString()` | Pencarian case-insensitive pada `code` dan `description` |
| `status` | `string` | - | `active`, `expired`, `upcoming`, `inactive`, `all` | Filter status waktu/aktif |
| `sortBy` | `string` | `createdAt` (atau `expiresAt` jika `!includeAll`) | `createdAt`, `expiresAt`, `startsAt`, `code`, `discountAmount`, `minPurchase`, `quota` | Kolom pengurutan |
| `sortOrder` | `string` | `desc` (atau `asc` jika `!includeAll`) | `asc`, `desc` | Arah pengurutan |
| `all` | `string` | - | Any truthy string | Alias untuk `includeAll` (menampilkan seluruh voucher termasuk inactive/expired) |
| `includeAll` | `string` | - | Any truthy string | Jika tidak diset dan `status` kosong, hanya menampilkan voucher aktif (`isActive=true && startsAt <= now && expiresAt > now`) |

### Contoh cURL & Response `200 OK`

```bash
curl "http://localhost:8010/api/v1/vouchers?page=1&limit=10&status=active"
```

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": [
    {
      "id": "voucher-50k",
      "code": "GADGETON50K",
      "description": "Potongan Rp 50.000 untuk pembelian gadget minimal Rp 1.000.000.",
      "discountAmount": 50000,
      "minPurchase": 1000000,
      "quota": 500,
      "claimedCount": 42,
      "isActive": true,
      "startsAt": "2026-11-17T07:00:00.000Z",
      "expiresAt": "2027-11-24T07:00:00.000Z",
      "createdAt": "2026-11-17T07:00:00.000Z",
      "updatedAt": "2026-11-17T07:00:00.000Z"
    }
  ],
  "error": null,
  "meta": {
    "total": 4,
    "page": 1,
    "limit": 10,
    "totalPages": 1,
    "timestamp": "2026-11-24T07:25:00.000Z",
    "path": "/api/v1/vouchers?page=1&limit=10&status=active",
    "requestId": "req-v-1",
    "durationMs": 7
  }
}
```

---

## 2. `GET /api/v1/vouchers/:id`

Mengambil detail satu voucher berdasarkan ID (termasuk `claimedCount`).

- **Auth**: Publik.
- **Error**: `404 Not Found` (`"Voucher dengan ID \"<id>\" tidak ditemukan"`).

---

## 3. `POST /api/v1/vouchers/validate`

Mengevaluasi kelayakan voucher terhadap isi keranjang sebelum user menekan tombol checkout. Berbeda dengan `createParentOrder`, endpoint ini mengembalikan HTTP `201` dengan flag `isEligible: false` beserta pesan penjelasan jika syarat voucher tidak terpenuhi (kecuali bila `voucherId` tidak dikirim sama sekali → `400 Bad Request`).

> [!WARNING] Implementation Note
> Handler `validateVoucher(@Body() body: any)` di `voucher.controller.ts:56` menggunakan tipe `any` tanpa kelas DTO `class-validator`, sehingga tidak ada validasi tipe otomatis di `ValidationPipe` (hanya pengecekan manual `if (!body.voucherId)` di service).

### Request Body (Struktur Aktual di Service)

| Field | Tipe | Wajib | Keterangan |
| --- | --- | --- | --- |
| `voucherId` | `string` | Ya | ID voucher yang akan dievaluasi |
| `userId` | `string` | Opsional | Jika dikirim, mengecek apakah `UserVoucher` user sudah berstatus `isUsed: true` |
| `items` | `Array<{ productId, price, quantity, productName? }>` | Opsional | Daftar item keranjang untuk pencocokan aturan kategori (`getVoucherTargetCategory`) |
| `subtotal` | `number` | Opsional | Override subtotal; jika kosong dihitung dari `sum(price * quantity)` |

Aturan deteksi kategori otomatis (`getVoucherTargetCategory`) membaca kata kunci pada `code` dan `description`:
`Aksesoris` (`AKSESORIS`), `Smart Home` (`SMARTHOME`), `Audio & Sound` (`AUDIO`), `Komputer & Laptop` (`LAPTOP`), `Gadget & Elektronik` (`GADGET`/`elektronik` dengan daftar pengecualian fashion/kuliner/skincare/furnitur), atau default `Semua Produk`.

### Contoh cURL & Response `201 Created`

```bash
curl -X POST http://localhost:8010/api/v1/vouchers/validate \
  -H "Content-Type: application/json" \
  -d '{
    "voucherId": "voucher-50k",
    "userId": "usr_buyer_01",
    "items": [
      { "productId": "prod_laptop_01", "price": 12000000, "quantity": 1, "productName": "Laptop Pro 14" }
    ]
  }'
```

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Success",
  "data": {
    "isEligible": true,
    "discountAmount": 50000,
    "categoryDisplayName": "Gadget & Elektronik",
    "qualifyingSubtotal": 12000000,
    "shortfallAmount": 0,
    "message": "Voucher memenuhi syarat dan siap digunakan."
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T07:26:00.000Z",
    "path": "/api/v1/vouchers/validate",
    "requestId": "req-v-2",
    "durationMs": 11
  }
}
```

---

## 4. `GET /api/v1/vouchers/my`

Mengambil daftar voucher yang telah diklaim oleh user (`UserVoucher`). Jika `userId` tidak dapat di-resolve, mengembalikan array kosong `[]`.

- **Auth**: `OptionalJwtAuthGuard` (urutan resolusi: `req.user?.id || req.user?.userId || queryUserId || req.headers['x-user-id']`).
- **Query Parameters**:
  - `userId` (`string`, opsional): Fallback jika tanpa JWT.
  - `includeUsed` (`"true"` | `"1"`, opsional): Jika `false` (default), hanya menampilkan voucher aktif, belum terpakai (`isUsed = false`), dan dalam rentang `startsAt <= now < expiresAt`.

### Contoh cURL & Response `200 OK`

```bash
curl "http://localhost:8010/api/v1/vouchers/my?includeUsed=false" \
  -H "Authorization: Bearer <ACCESS_TOKEN>"
```

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": [
    {
      "id": "voucher-50k",
      "code": "GADGETON50K",
      "description": "Potongan Rp 50.000 untuk pembelian gadget minimal Rp 1.000.000.",
      "discountAmount": 50000,
      "minPurchase": 1000000,
      "quota": 500,
      "isActive": true,
      "startsAt": "2026-11-17T07:00:00.000Z",
      "expiresAt": "2027-11-24T07:00:00.000Z",
      "claimedAt": "2026-11-24T06:30:00.000Z",
      "userVoucherId": "uv_01j9abc",
      "isUsed": false
    }
  ],
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T07:26:30.000Z",
    "path": "/api/v1/vouchers/my?includeUsed=false",
    "requestId": "req-v-3",
    "durationMs": 6
  }
}
```

---

## 5. `POST /api/v1/vouchers/:id/claim`

Mengklaim voucher untuk satu akun (maksimal 1x klaim & 1x pemakaian per akun berkat unique constraint `(userId, voucherId)` pada `user_vouchers`).

- **Auth**: `OptionalJwtAuthGuard` (melempar `401 Unauthorized` jika `userId` tetap kosong setelah mengecek JWT, query, body, dan `x-user-id`).
- **Response `201 Created`**:

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Success",
  "data": {
    "message": "Voucher GADGETON50K berhasil diklaim. Gunakan saat checkout!",
    "voucherId": "voucher-50k",
    "discountAmount": 50000
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T07:27:00.000Z",
    "path": "/api/v1/vouchers/voucher-50k/claim",
    "requestId": "req-v-4",
    "durationMs": 14
  }
}
```

- **Error yang Mungkin Terjadi**:
  - `401 Unauthorized`: Pengguna tidak teridentifikasi (`Pengguna harus login untuk mengklaim voucher`).
  - `404 Not Found`: `Voucher tidak ditemukan`.
  - `400 Bad Request`: Voucher dinonaktifkan, belum masuk `startsAt`, sudah kedaluwarsa, sudah pernah diklaim/dipakai oleh akun ini, atau kuota klaim habis.

---

## 6. Admin CRUD Voucher (`POST`, `PUT`, `DELETE`)

Seluruh operasi mutasi voucher diproteksi oleh `JwtAuthGuard` + `PermissionsGuard` dengan `@RequirePermissions({ action: 'promotion:manage' })`.

### 6.1 `POST /api/v1/admin/vouchers`

Membuat voucher promo baru. `code` otomatis di-`trim().toUpperCase()`. Jika `startsAt` tidak diisi, default `now`; jika `expiresAt` tidak diisi, default `now + 30 hari`.

#### Request Body (`CreateVoucherDto`)

| Field | Tipe | Wajib | Validasi | Default di Service |
| --- | --- | --- | --- | --- |
| `code` | `string` | Ya | `@IsString()`, `@Matches(/^[A-Za-z0-9_-]+$/)` | Di-uppercase |
| `description` | `string` | Opsional | `@IsOptional()`, `@IsString()` | `"Diskon Voucher <CODE>"` |
| `discountAmount` | `number` | Ya | `@Type(() => Number)`, `@IsNumber()`, `@Min(1000)` | - |
| `minPurchase` | `number` | Opsional | `@Type(() => Number)`, `@IsNumber()`, `@Min(0)` | `0` |
| `quota` | `number` | Opsional | `@Type(() => Number)`, `@IsNumber()`, `@Min(1)` | `100` |
| `isActive` | `boolean` | Opsional | `@IsOptional()`, `@IsBoolean()` | `true` |
| `startsAt` | `string` | Opsional | `@IsOptional()`, `@IsDateString()` | `new Date()` |
| `expiresAt` | `string` | Opsional | `@IsOptional()`, `@IsDateString()` | `now + 30 hari` (wajib > `startsAt`) |

#### Contoh cURL

```bash
curl -X POST http://localhost:8010/api/v1/admin/vouchers \
  -H "Authorization: Bearer <ADMIN_ACCESS_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{
    "code": "HARBOLNAS2026",
    "description": "Potongan Rp 75.000 khusus Audio & Sound",
    "discountAmount": 75000,
    "minPurchase": 500000,
    "quota": 200,
    "isActive": true,
    "startsAt": "2026-12-01T00:00:00.000Z",
    "expiresAt": "2026-12-31T23:59:59.000Z"
  }'
```

### 6.2 `PUT /api/v1/admin/vouchers/:id`

Memperbarui data voucher yang sudah ada menggunakan `UpdateVoucherDto` (`PartialType(CreateVoucherDto)`). Memvalidasi keunikan `code` jika berubah serta memastikan `effectiveExpiresAt > effectiveStartsAt`.

- **Error**: `400 Bad Request` (kode duplikat atau tanggal invalid), `404 Not Found` (ID tidak ditemukan).

### 6.3 `DELETE /api/v1/admin/vouchers/:id`

Menghapus voucher secara permanen berdasarkan ID dan mengembalikan objek voucher yang terhapus dengan HTTP `200 OK`.

- **Error**: `404 Not Found` (`Voucher dengan ID "<id>" tidak ditemukan`).
