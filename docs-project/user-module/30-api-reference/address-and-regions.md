---
title: Referensi API Buku Alamat & Wilayah Indonesia
module: user-module
doc_type: api-reference
status: active
owner: Core Platform / User & Identity Engineering
last_reviewed: 2026-11-23
source_of_truth:
  - src/modules/address/address.controller.ts
  - src/modules/address/address.service.ts
  - src/modules/address/dto/create-address.dto.ts
  - src/modules/address/entities/address.entity.ts
  - src/modules/regions/regions.controller.ts
  - src/modules/regions/regions.service.ts
  - src/prisma/user/schema.prisma
---

# Referensi API Buku Alamat & Wilayah (`/api/v1/address` & `/api/v1/regions`)

Dokumen ini mendokumentasikan **7 endpoint** Buku Alamat terproteksi JWT (`AddressController`, termasuk alias `PUT /address/:id` ↔ `PATCH /address/:id`) dan **4 endpoint** referensi administratif 4-tingkat wilayah Indonesia (`RegionsController`).

## Peta Cepat Endpoint

| No | Method | Path | Autentikasi | HTTP Sukses |
| :--- | :--- | :--- | :--- | :--- |
| 1 | `POST` | `/api/v1/address` | `JwtAuthGuard` | `201 Created` |
| 2 | `GET` | `/api/v1/address` | `JwtAuthGuard` | `200 OK` |
| 3 | `GET` | `/api/v1/address/default` | `JwtAuthGuard` | `200 OK` |
| 4 | `GET` | `/api/v1/address/:id` | `JwtAuthGuard` | `200 OK` |
| 5 | `PATCH` / `PUT` | `/api/v1/address/:id` | `JwtAuthGuard` | `200 OK` |
| 6 | `PATCH` | `/api/v1/address/:id/default` | `JwtAuthGuard` | `200 OK` |
| 7 | `DELETE` | `/api/v1/address/:id` | `JwtAuthGuard` | `200 OK` |
| 8 | `GET` | `/api/v1/regions/provinces` | Publik | `200 OK` |
| 9 | `GET` | `/api/v1/regions/regencies/:provinceCode` | Publik | `200 OK` |
| 10 | `GET` | `/api/v1/regions/districts/:regencyCode` | Publik | `200 OK` |
| 11 | `GET` | `/api/v1/regions/villages/:districtCode` | Publik | `200 OK` |

---

## 1. Buku Alamat Pengguna (`/api/v1/address`)

Seluruh endpoint di bawah `/api/v1/address` dilindungi oleh `@UseGuards(JwtAuthGuard)` dan memvalidasi kepemilikan (*anti-IDOR*) secara ketat menggunakan `userId` dari JWT (`req.user.sub || req.user.userId`).

> [!WARNING] Implementation Note
> Pada `AddressService` (`create`, `update`, dan `setPrimaryAddress`), operasi menonaktifkan alamat utama lama (`updateMany({ isDefault: false })`) dan menyimpan alamat utama baru (`create`/`update`) saat ini dijalankan secara **sekuensial tanpa `prisma.$transaction`**. Pada skenario *race condition* (misal dua request paralel dari pengguna yang sama), secara teoritis dimungkinkan lebih dari satu alamat berstatus `isDefault: true` sementara. Pembungkusan dalam transaksi atomik dicatat sebagai perbaikan backlog.

### 1.1 Tambah Alamat Baru (`POST /api/v1/address`)

Membuat alamat pengiriman baru untuk pengguna aktif. Jika `isDefault: true`, seluruh alamat utama sebelumnya akan diubah ke `isDefault: false`.

**Metadata Endpoint:**

- **Autentikasi**: Wajib (`JwtAuthGuard`)
- **Guards**: `JwtAuthGuard`, Global `ApiRateLimitGuard` (`mutation`: 90 req/60 dtk)
- **HTTP Status Sukses**: `201 Created`

**Validasi Request Body (`CreateAddressDto`):**

| Field | Tipe | Wajib | Keterangan |
| :--- | :--- | :--- | :--- |
| `label` | `string` | Ya | Label alamat (contoh: `"Rumah"`, `"Kantor"`, `"Gudang"`). |
| `fullName` | `string` | Ya | Nama lengkap penerima paket. |
| `phoneNumber` | `string` | Ya | Nomor telepon penerima. |
| `province` | `string` | Ya | Nama provinsi (dari `/regions/provinces`). |
| `city` | `string` | Ya | Nama kabupaten/kota (dari `/regions/regencies/:provinceCode`). |
| `district` | `string` | Ya | Nama kecamatan (dari `/regions/districts/:regencyCode`). |
| `village` | `string` | Ya | Nama kelurahan/desa (dari `/regions/villages/:districtCode`). |
| `postalCode` | `string` | Ya | Kode pos 5 digit (dapat di-autofill dari `postalCode` pada `/regions/villages`). |
| `detail` | `string` | Ya | Alamat lengkap (jalan, nomor rumah, RT/RW, gedung). |
| `provinceCode` | `string` | Tidak | Kode BPS provinsi (contoh: `"31"`). |
| `cityCode` | `string` | Tidak | Kode BPS kabupaten/kota (contoh: `"3174"`). |
| `districtCode` | `string` | Tidak | Kode BPS kecamatan (contoh: `"317402"`). |
| `villageCode` | `string` | Tidak | Kode BPS kelurahan/desa (contoh: `"3174021001"`). |
| `shippingGatewayCityId` | `string` | Tidak | ID kota gateway ekspedisi (dari field `shippingGatewayCityId` pada `/regions/regencies`). **Catatan**: pada multi-store checkout aktif, frontend wajib meneruskan nilai ini (bukan `cityCode` 4-digit Kemendagri) ke `shippingAddressCityCode` agar cocok dengan `Shop.shippingGatewayCityId` pada kalkulator mock `InternalShippingService`. |
| `note` | `string` | Tidak | Patokan tambahan untuk kurir (contoh: `"Pagar hitam dekat masjid"`). |
| `isDefault` | `boolean` | Tidak | Set `true` untuk langsung menjadikan alamat utama (default DB: `false`). |

**Contoh cURL:**

```bash
curl -X POST http://localhost:8010/api/v1/address \
  -H "Content-Type: application/json" \
  -H "X-Client-App: b2c-storefront" \
  -b cookies.txt \
  -d '{
    "label": "Rumah",
    "fullName": "Budi Santoso",
    "phoneNumber": "+6281234567890",
    "province": "DKI Jakarta",
    "city": "Kota Administrasi Jakarta Selatan",
    "district": "Setiabudi",
    "village": "Karet Semanggi",
    "provinceCode": "31",
    "cityCode": "3174",
    "districtCode": "317402",
    "villageCode": "3174021001",
    "shippingGatewayCityId": "153",
    "postalCode": "12930",
    "detail": "Jl. Jend. Sudirman Kav. 52-53, RT 05/RW 03",
    "note": "Titipkan di resepsionis lobby selatan",
    "isDefault": true
  }'
```

**Respons Sukses `201 Created`:**

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Success",
  "data": {
    "id": "adr_clx9addr0001",
    "userId": "usr_clx9reg0001",
    "label": "Rumah",
    "fullName": "Budi Santoso",
    "phoneNumber": "+6281234567890",
    "province": "DKI Jakarta",
    "city": "Kota Administrasi Jakarta Selatan",
    "district": "Setiabudi",
    "village": "Karet Semanggi",
    "provinceCode": "31",
    "cityCode": "3174",
    "districtCode": "317402",
    "villageCode": "3174021001",
    "shippingGatewayCityId": "153",
    "postalCode": "12930",
    "detail": "Jl. Jend. Sudirman Kav. 52-53, RT 05/RW 03",
    "note": "Titipkan di resepsionis lobby selatan",
    "isDefault": true,
    "createdAt": "2026-11-23T11:50:00.000Z",
    "updatedAt": "2026-11-23T11:50:00.000Z"
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-23T11:50:00.000Z",
    "path": "/api/v1/address",
    "requestId": "req-addr-create",
    "durationMs": 22
  }
}
```

**Kemungkinan Error:**

| HTTP Status | `error.code` | Kondisi |
| :--- | :--- | :--- |
| `400` | `VALIDATION_ERROR` | Salah satu field wajib tidak diisi atau tipe salah. |
| `400` | `USER_NOT_FOUND` | Akun pengguna tidak ditemukan di database. |
| `401` | `UNAUTHORIZED` / `INVALID_TOKEN` | Belum terautentikasi. |

---

### 1.2 Daftar Semua Alamat (`GET /api/v1/address`)

Mengambil seluruh alamat milik pengguna, diurutkan dengan alamat utama (`isDefault: true`) selalu berada di urutan teratas (`orderBy: { isDefault: 'desc' }`).

**Contoh cURL:**

```bash
curl -X GET http://localhost:8010/api/v1/address \
  -H "X-Client-App: b2c-storefront" \
  -b cookies.txt
```

**Respons Sukses `200 OK`:**

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": [
    {
      "id": "adr_clx9addr0001",
      "userId": "usr_clx9reg0001",
      "label": "Rumah",
      "fullName": "Budi Santoso",
      "phoneNumber": "+6281234567890",
      "province": "DKI Jakarta",
      "city": "Kota Administrasi Jakarta Selatan",
      "district": "Setiabudi",
      "village": "Karet Semanggi",
      "provinceCode": "31",
      "cityCode": "3174",
      "districtCode": "317402",
      "villageCode": "3174021001",
      "shippingGatewayCityId": "153",
      "postalCode": "12930",
      "detail": "Jl. Jend. Sudirman Kav. 52-53, RT 05/RW 03",
      "note": "Titipkan di resepsionis lobby selatan",
      "isDefault": true,
      "createdAt": "2026-11-23T11:50:00.000Z",
      "updatedAt": "2026-11-23T11:50:00.000Z"
    }
  ],
  "error": null,
  "meta": {
    "timestamp": "2026-11-23T11:51:00.000Z",
    "path": "/api/v1/address",
    "requestId": "req-addr-list",
    "durationMs": 8
  }
}
```

**Kemungkinan Error:** `401 UNAUTHORIZED`, `401 INVALID_TOKEN`.

---

### 1.3 Ambil Alamat Utama (`GET /api/v1/address/default`)

Mengambil satu alamat yang ditandai `isDefault: true` (digunakan saat prapengisian halaman Checkout). Mengembalikan `data: null` bila pengguna belum menetapkan alamat utama.

**Contoh cURL:**

```bash
curl -X GET http://localhost:8010/api/v1/address/default \
  -H "X-Client-App: b2c-storefront" \
  -b cookies.txt
```

**Respons Sukses `200 OK`:** Mengembalikan objek `AddressEntity` di `data` (atau `data: null` jika belum ada alamat utama).

**Kemungkinan Error:** `401 UNAUTHORIZED`, `401 INVALID_TOKEN`.

---

### 1.4 Detail Satu Alamat (`GET /api/v1/address/:id`)

Mengambil detail satu alamat berdasarkan ID dengan validasi kepemilikan ketat (`where: { id, userId }`).

**Contoh cURL:**

```bash
curl -X GET http://localhost:8010/api/v1/address/adr_clx9addr0001 \
  -H "X-Client-App: b2c-storefront" \
  -b cookies.txt
```

**Respons Sukses `200 OK`:** Mengembalikan objek `AddressEntity` pada `data`.

**Kemungkinan Error:**

| HTTP Status | `error.code` | Kondisi |
| :--- | :--- | :--- |
| `401` | `UNAUTHORIZED` | Belum terautentikasi. |
| `404` | `NOT_FOUND` | Alamat tidak ditemukan atau milik pengguna lain (`details: { addressId, userId }`). |

---

### 1.5 Perbarui Alamat (`PATCH /api/v1/address/:id` ↔ `PUT /api/v1/address/:id`)

Memperbarui sebagian atau seluruh field alamat milik pengguna. Baik `PATCH` maupun `PUT` mengarah ke `AddressService.update()` menggunakan `UpdateAddressDto` (seluruh 16 field dari `CreateAddressDto` bersifat opsional). Jika `isDefault: true`, alamat utama lain milik pengguna otomatis diset `false`.

**Contoh cURL:**

```bash
curl -X PATCH http://localhost:8010/api/v1/address/adr_clx9addr0001 \
  -H "Content-Type: application/json" \
  -H "X-Client-App: b2c-storefront" \
  -b cookies.txt \
  -d '{
    "label": "Kantor Pusat",
    "note": "Hubungi WA sebelum tiba"
  }'
```

**Respons Sukses `200 OK`:** Mengembalikan `AddressEntity` terbaru pada `data`.

**Kemungkinan Error:** `400 VALIDATION_ERROR`, `401 UNAUTHORIZED`, `404 NOT_FOUND`.

---

### 1.6 Jadikan Alamat Utama (`PATCH /api/v1/address/:id/default`)

Menetapkan alamat `:id` sebagai alamat pengiriman utama (`isDefault: true`) dan menonaktifkan status utama pada alamat lainnya. Tidak memerlukan request body.

**Contoh cURL:**

```bash
curl -X PATCH http://localhost:8010/api/v1/address/adr_clx9addr0002/default \
  -H "X-Client-App: b2c-storefront" \
  -b cookies.txt
```

**Respons Sukses `200 OK`:** Mengembalikan `AddressEntity` dengan `"isDefault": true` pada `data`.

**Kemungkinan Error:** `401 UNAUTHORIZED`, `404 NOT_FOUND`.

---

### 1.7 Hapus Alamat (`DELETE /api/v1/address/:id`)

Menghapus alamat milik pengguna secara permanen (*hard delete*) dari tabel `addresses`.

**Contoh cURL:**

```bash
curl -X DELETE http://localhost:8010/api/v1/address/adr_clx9addr0002 \
  -H "X-Client-App: b2c-storefront" \
  -b cookies.txt
```

**Respons Sukses `200 OK`:**

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": {
    "message": "Alamat berhasil dihapus"
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-23T11:55:00.000Z",
    "path": "/api/v1/address/adr_clx9addr0002",
    "requestId": "req-addr-del",
    "durationMs": 13
  }
}
```

**Kemungkinan Error:** `401 UNAUTHORIZED`, `404 NOT_FOUND`.

---

## 2. Master Wilayah Indonesia (`/api/v1/regions`)

Seluruh endpoint di bawah `/api/v1/regions` bersifat **Publik** (tanpa JWT) untuk mendukung *cascading dropdown* (Provinsi → Kabupaten/Kota → Kecamatan → Kelurahan/Desa) pada form alamat dan registrasi toko.

### Arsitektur High-Performance In-Memory Cache

`RegionsService` (`src/modules/regions/regions.service.ts`) menerapkan strategi dua lapis agar jalur checkout bebas dari *single-point-of-failure* pihak ketiga:

1. **Lapisan 1 — In-Memory Memoization**: `provincesCache`, `regenciesCache`, `districtsCache`, dan `villagesCache` (total footprint < 1 MB per proses Node.js) menyajikan respons *sub-millisecond* setelah pembacaan pertama.
2. **Lapisan 2 — Database Lokal PostgreSQL (`REGION_DATA_SOURCE=DATABASE`, default)**: membaca tabel `regions_provinces`, `regions_regencies`, `regions_districts`, dan `regions_villages` di `larisin_users`, diurutkan alfabetis (`orderBy: { name: 'asc' }`).
3. **Fallback Proxy**: hanya bila `REGION_DATA_SOURCE=PROXY` atau query DB kosong/gagal, sistem fallback memanggil `https://wilayah.id/api/*.json`.

### 2.1 Daftar Provinsi (`GET /api/v1/regions/provinces`)

**Contoh cURL:**

```bash
curl -X GET http://localhost:8010/api/v1/regions/provinces
```

**Respons Sukses `200 OK`:**

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": [
    {
      "code": "11",
      "name": "Aceh"
    },
    {
      "code": "31",
      "name": "DKI Jakarta"
    }
  ],
  "error": null,
  "meta": {
    "timestamp": "2026-11-23T12:00:00.000Z",
    "path": "/api/v1/regions/provinces",
    "requestId": "req-reg-prov",
    "durationMs": 1
  }
}
```

---

### 2.2 Daftar Kabupaten/Kota (`GET /api/v1/regions/regencies/:provinceCode`)

Mengembalikan daftar kabupaten/kota pada provinsi terkait, termasuk field **`shippingGatewayCityId`** yang diteruskan oleh frontend saat checkout untuk kalkulasi ongkos kirim.

> [!NOTE] Hubungan dengan Ongkir Dummy OrderModule
> Jalur multi-store checkout aktif di `OrderModule` saat ini menggunakan kalkulator mock deterministik `InternalShippingService` — **bukan** panggilan HTTP live ke RajaOngkir/Biteship — dengan perbandingan string murni `origin !== destination`. Frontend harus meneruskan `shippingGatewayCityId` (bukan `code` 4-digit Kemendagri) ke field `shippingAddressCityCode` agar cocok dengan `Shop.shippingGatewayCityId`. Sementara itu, jalur legacy `OrderService` bahkan meneruskan teks nama kota (`addressData.city`) alih-alih `shippingGatewayCityId`. Detail lengkap ada di [Kalkulator Ongkir & Pesanan Legacy (`order-module`)](../../order-module/20-business-flows/shipping-calculator-and-legacy-orders.md).

**Contoh cURL:**

```bash
curl -X GET http://localhost:8010/api/v1/regions/regencies/31
```

**Respons Sukses `200 OK`:**

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": [
    {
      "code": "3171",
      "provinceCode": "31",
      "name": "Kota Administrasi Jakarta Pusat",
      "shippingGatewayCityId": "152"
    },
    {
      "code": "3174",
      "provinceCode": "31",
      "name": "Kota Administrasi Jakarta Selatan",
      "shippingGatewayCityId": "153"
    }
  ],
  "error": null,
  "meta": {
    "timestamp": "2026-11-23T12:00:05.000Z",
    "path": "/api/v1/regions/regencies/31",
    "requestId": "req-reg-city",
    "durationMs": 1
  }
}
```

---

### 2.3 Daftar Kecamatan (`GET /api/v1/regions/districts/:regencyCode`)

**Contoh cURL:**

```bash
curl -X GET http://localhost:8010/api/v1/regions/districts/3174
```

**Respons Sukses `200 OK`:**

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": [
    {
      "code": "317402",
      "regencyCode": "3174",
      "name": "Setiabudi"
    },
    {
      "code": "317403",
      "regencyCode": "3174",
      "name": "Kebayoran Baru"
    }
  ],
  "error": null,
  "meta": {
    "timestamp": "2026-11-23T12:00:10.000Z",
    "path": "/api/v1/regions/districts/3174",
    "requestId": "req-reg-dist",
    "durationMs": 1
  }
}
```

---

### 2.4 Daftar Kelurahan/Desa (`GET /api/v1/regions/villages/:districtCode`)

Mengembalikan daftar kelurahan/desa beserta **`postalCode`** (jika tersedia pada master wilayah) untuk fitur *autofill* kode pos di form alamat.

**Contoh cURL:**

```bash
curl -X GET http://localhost:8010/api/v1/regions/villages/317402
```

**Respons Sukses `200 OK`:**

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": [
    {
      "code": "3174021001",
      "districtCode": "317402",
      "name": "Karet Semanggi",
      "postalCode": "12930"
    }
  ],
  "error": null,
  "meta": {
    "timestamp": "2026-11-23T12:00:15.000Z",
    "path": "/api/v1/regions/villages/317402",
    "requestId": "req-reg-vil",
    "durationMs": 1
  }
}
```

---

## Dokumen Terkait

- [Alur Bisnis Buku Alamat & Wilayah](../20-business-flows/address-book-and-regions.md)
- [ERD & Kamus Data](../10-data-model/erd-and-data-dictionary.md)
- [Katalog Kode Error](./error-codes.md)
