---
title: Referensi API Wishlist Pelanggan
module: user-module
doc_type: api-reference
status: active
owner: Core Platform / User & Identity Engineering
last_reviewed: 2026-11-23
source_of_truth:
  - src/modules/wishlist/controller/wishlist.controller.ts
  - src/modules/wishlist/service/wishlist.service.ts
  - src/modules/wishlist/dto/wishlist.dto.ts
  - src/modules/wishlist/presenter/wishlist.presenter.ts
  - src/prisma/user/schema.prisma
---

# Referensi API Wishlist (`/api/v1/wishlist`)

Dokumen ini mendokumentasikan **4 endpoint** Wishlist pelanggan (Auth-Only). Seluruh endpoint menggunakan `@UseGuards(JwtAuthGuard)` dan mengambil kepemilikan akun secara ketat dari klaim JWT (`req.user.id || req.user.sub || req.user.userId`).

## Mengapa Menggunakan Semantik Idempotent `PUT` / `DELETE`?

Larisin sengaja memilih `PUT /wishlist/:productId` (simpan) dan `DELETE /wishlist/:productId` (hapus) alih-alih endpoint `POST /toggle`:

- **Anti-Desync Optimistic UI**: Jika pengguna melakukan *double-click* cepat pada tombol Love atau interceptor HTTP mengulang request setelah silent refresh token, hasil akhir state di server tetap konsisten dan dapat diprediksi.
- **Database-per-Module Rule**: Tabel `wishlist_items` berada di `larisin_users` dan hanya menyimpan `productId` (tanpa foreign key lintas database ke `product-catalog`). Hidrasi detail produk pada `GET /wishlist` dilakukan dalam **satu batch call** lewat `PRODUCT_CONTRACT.getPublicProductsBatch()` (zero N+1 query).
- **Batas Maksimal**: Maksimal **500 produk** per akun (`WISHLIST_MAX_ITEMS = 500`).

## Peta Cepat Endpoint

| No | Method | Path | Guard | HTTP Sukses |
| :--- | :--- | :--- | :--- | :--- |
| 1 | `GET` | `/api/v1/wishlist` | `JwtAuthGuard` | `200 OK` |
| 2 | `GET` | `/api/v1/wishlist/ids` | `JwtAuthGuard` | `200 OK` |
| 3 | `PUT` | `/api/v1/wishlist/:productId` | `JwtAuthGuard` | `200 OK` |
| 4 | `DELETE` | `/api/v1/wishlist/:productId` | `JwtAuthGuard` | `200 OK` |

---

## 1. Daftar Wishlist Terhidrasi (`GET /api/v1/wishlist`)

Mengambil daftar produk wishlist milik pengguna dengan paginasi standar serta objek produk terhidrasi dari katalog.

**Metadata Endpoint:**

- **Autentikasi**: Wajib (`JwtAuthGuard`)
- **Rate Limit**: Global `ApiRateLimitGuard` (`public_read`: 240 req/60 dtk)

**Query Parameters (`ListWishlistQueryDto`):**

| Parameter | Tipe | Default | Aturan Validasi |
| :--- | :--- | :--- | :--- |
| `page` | `number` | `1` | Integer minimal `1` (`@IsInt()`, `@Min(1)`). |
| `limit` | `number` | `20` | Integer `1` sampai **`100`** (`@Min(1)`, `@Max(100)`). |

**Contoh cURL:**

```bash
curl -X GET "http://localhost:8010/api/v1/wishlist?page=1&limit=20" \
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
      "id": "wsh_clx9wsh0001",
      "productId": "prod_clx9elec001",
      "wishlistedAt": "2026-11-22T14:30:00.000Z",
      "isAvailable": true,
      "product": {
        "id": "prod_clx9elec001",
        "name": "Headphone Bluetooth ANC Pro",
        "slug": "headphone-bluetooth-anc-pro",
        "price": 1299000,
        "thumbnail": "/files/public/products/prod_clx9elec001/cover.webp",
        "status": "ACTIVE"
      }
    },
    {
      "id": "wsh_clx9wsh0002",
      "productId": "prod_clx9deleted",
      "wishlistedAt": "2026-11-20T09:15:00.000Z",
      "isAvailable": false,
      "product": null
    }
  ],
  "error": null,
  "meta": {
    "total": 2,
    "page": 1,
    "limit": 20,
    "totalPages": 1,
    "timestamp": "2026-11-23T12:10:00.000Z",
    "path": "/api/v1/wishlist?page=1&limit=20",
    "requestId": "req-wsh-list",
    "durationMs": 24
  }
}
```

> [!NOTE] Penanganan Produk Tidak Tersedia (`isAvailable: false`)
> Jika penjual menonaktifkan atau menghapus produk setelah pelanggan menyimpannya ke wishlist, item tetap tampil agar pelanggan tidak bingung dengan `isAvailable: false` (dan `product: null` bila terhapus). UI direkomendasikan menampilkan badge **"Tidak tersedia"** dan tombol **"Hapus dari Wishlist"**.

**Kemungkinan Error:**

| HTTP Status | `error.code` | Kondisi |
| :--- | :--- | :--- |
| `400` | `VALIDATION_ERROR` | `page < 1` atau `limit < 1` atau `limit > 100`. |
| `401` | `UNAUTHORIZED` / `INVALID_TOKEN` | Belum terautentikasi. |

---

## 2. Daftar ID Produk Wishlist (`GET /api/v1/wishlist/ids`)

Mengembalikan array `productId` saja tanpa hidrasi katalog — payload sangat ringan untuk mengisi *Set* state tombol Love pada seluruh kartu produk (PLP/PDP/Search) segera setelah pengguna login.

**Metadata Endpoint:**

- **Autentikasi**: Wajib (`JwtAuthGuard`)
- **Rate Limit**: Global `ApiRateLimitGuard` (`public_read`: 240 req/60 dtk)

**Contoh cURL:**

```bash
curl -X GET http://localhost:8010/api/v1/wishlist/ids \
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
    "prod_clx9elec001",
    "prod_clx9elec002",
    "prod_clx9fash010"
  ],
  "error": null,
  "meta": {
    "total": 3,
    "timestamp": "2026-11-23T12:11:00.000Z",
    "path": "/api/v1/wishlist/ids",
    "requestId": "req-wsh-ids",
    "durationMs": 5
  }
}
```

**Kemungkinan Error:** `401 UNAUTHORIZED`, `401 INVALID_TOKEN`.

---

## 3. Simpan Produk ke Wishlist (`PUT /api/v1/wishlist/:productId`)

Menyimpan produk ke wishlist secara **idempotent**:

- Jika produk **sudah ada** di wishlist pengguna: langsung mengembalikan `200 OK` dengan `message: "Produk sudah ada di Wishlist"` dan timestamp `wishlistedAt` asli (tanpa error dan tanpa memanggil katalog).
- Jika produk **belum ada**: memverifikasi ketersediaan produk melalui `PRODUCT_CONTRACT.getProductById()` + `isProductPurchasable()`, memeriksa kuota `WISHLIST_MAX_ITEMS = 500`, lalu menyimpan via `upsert`.

**Metadata Endpoint:**

- **Autentikasi**: Wajib (`JwtAuthGuard`)
- **Rate Limit**: Global `ApiRateLimitGuard` (`mutation`: 90 req/60 dtk)

**Contoh cURL:**

```bash
curl -X PUT http://localhost:8010/api/v1/wishlist/prod_clx9elec001 \
  -H "X-Client-App: b2c-storefront" \
  -b cookies.txt
```

**Respons Sukses `200 OK` (Baru Disimpan):**

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Produk disimpan ke Wishlist",
  "data": {
    "productId": "prod_clx9elec001",
    "isWishlisted": true,
    "wishlistedAt": "2026-11-23T12:12:00.000Z"
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-23T12:12:00.000Z",
    "path": "/api/v1/wishlist/prod_clx9elec001",
    "requestId": "req-wsh-put",
    "durationMs": 18
  }
}
```

**Contoh Error Envelope (`404 PRODUCT_NOT_FOUND`):**

```json
{
  "success": false,
  "statusCode": 404,
  "message": "Produk tidak ditemukan atau sudah tidak tersedia",
  "data": null,
  "error": {
    "code": "PRODUCT_NOT_FOUND",
    "details": {
      "productId": "prod_invalid_999"
    }
  },
  "meta": {
    "timestamp": "2026-11-23T12:12:15.000Z",
    "path": "/api/v1/wishlist/prod_invalid_999",
    "requestId": "req-wsh-404"
  }
}
```

**Contoh Error Envelope (`409 WISHLIST_LIMIT_REACHED`):**

```json
{
  "success": false,
  "statusCode": 409,
  "message": "Wishlist sudah penuh (maksimal 500 produk). Hapus beberapa produk terlebih dahulu.",
  "data": null,
  "error": {
    "code": "WISHLIST_LIMIT_REACHED",
    "details": {
      "limit": 500
    }
  },
  "meta": {
    "timestamp": "2026-11-23T12:12:30.000Z",
    "path": "/api/v1/wishlist/prod_clx9new501",
    "requestId": "req-wsh-409"
  }
}
```

**Kemungkinan Error:**

| HTTP Status | `error.code` | Kondisi |
| :--- | :--- | :--- |
| `401` | `UNAUTHORIZED` / `INVALID_TOKEN` | Belum terautentikasi. |
| `404` | `PRODUCT_NOT_FOUND` | Produk tidak ada, dinonaktifkan, atau tidak layak beli (`!isProductPurchasable`). |
| `409` | `WISHLIST_LIMIT_REACHED` | Jumlah item wishlist pengguna sudah mencapai batas `500`. |

---

## 4. Hapus Produk dari Wishlist (`DELETE /api/v1/wishlist/:productId`)

Menghapus produk dari wishlist secara **idempotent**. Meskipun `:productId` sudah tidak ada di wishlist pengguna, endpoint tetap mengembalikan `200 OK` dengan `isWishlisted: false` dan `wishlistedAt: null`.

**Metadata Endpoint:**

- **Autentikasi**: Wajib (`JwtAuthGuard`)
- **Rate Limit**: Global `ApiRateLimitGuard` (`mutation`: 90 req/60 dtk)

**Contoh cURL:**

```bash
curl -X DELETE http://localhost:8010/api/v1/wishlist/prod_clx9elec001 \
  -H "X-Client-App: b2c-storefront" \
  -b cookies.txt
```

**Respons Sukses `200 OK`:**

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Produk dihapus dari Wishlist",
  "data": {
    "productId": "prod_clx9elec001",
    "isWishlisted": false,
    "wishlistedAt": null
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-23T12:13:00.000Z",
    "path": "/api/v1/wishlist/prod_clx9elec001",
    "requestId": "req-wsh-del",
    "durationMs": 10
  }
}
```

**Kemungkinan Error:** `401 UNAUTHORIZED`, `401 INVALID_TOKEN`.

---

## Dokumen Terkait

- [Alur Bisnis Wishlist](../20-business-flows/wishlist.md)
- [ERD & Kamus Data](../10-data-model/erd-and-data-dictionary.md)
- [Katalog Kode Error](./error-codes.md)
