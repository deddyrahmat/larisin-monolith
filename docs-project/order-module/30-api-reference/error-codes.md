---
title: "API Reference — Error Codes & Exception Handling"
module: order-module
doc_type: api-reference
status: active
owner: backend-order-team
last_reviewed: 2026-11-24
source_of_truth:
  - src/core/exceptions/error-codes.ts
  - src/core/exceptions/app.exception.ts
  - src/core/exceptions/GlobalExceptionFilter.ts
  - src/core/guards/permissions.guard.ts
  - src/core/security/api-rate-limit.guard.ts
  - src/modules/order/service/cart.service.ts
  - src/modules/order/service/order.service.ts
  - src/modules/order/service/parent-order.service.ts
  - src/modules/order/controller/dispute-media.controller.ts
---

# API Reference — Error Codes & Exception Handling

Dokumen ini menjadi panduan resmi bagi tim Frontend dan Backend untuk menangani seluruh error HTTP yang berasal dari `OrderModule` serta memahami perilaku aktual `GlobalExceptionFilter` (`src/core/exceptions/GlobalExceptionFilter.ts`).

## Cara Kerja `GlobalExceptionFilter`

Saat exception dilempar di controller, guard, pipe, atau service, `GlobalExceptionFilter` membungkusnya ke envelope seragam berikut dan menambahkan header `x-trace-id` (serta `Retry-After` pada HTTP `429`):

```json
{
  "success": false,
  "statusCode": 400,
  "message": "Pesan error yang dapat dibaca",
  "data": null,
  "error": {
    "code": "KODE_ERROR",
    "details": null
  },
  "meta": {
    "timestamp": "2026-11-24T07:45:00.000Z",
    "path": "/api/v1/...",
    "requestId": "req-err-1"
  }
}
```

### Resolusi `error.code` (Perbedaan `AppException` vs Raw NestJS Exception)

Fungsi `resolveErrorCode()` (`src/core/exceptions/GlobalExceptionFilter.ts:16-37`) mengevaluasi `exception.getResponse()` dengan urutan prioritas berikut:

1. Jika `errorResponse.error` bertipe `string` non-kosong → kembalikan `errorResponse.error`.
2. Jika `errorResponse.code` bertipe `string` non-kosong → kembalikan `errorResponse.code` (jalur yang dipakai oleh seluruh subclass `AppException`).
3. Jika tidak keduanya → fallback berdasarkan HTTP status (`400` → `VALIDATION_ERROR`, `401` → `UNAUTHORIZED`, `403` → `FORBIDDEN`, `404` → `NOT_FOUND`, `409` → `CONFLICT`, `422` → `UNPROCESSABLE_ENTITY`, `429` → `RATE_LIMIT_EXCEEDED`, `>=500` → `INTERNAL_SERVER_ERROR`).

> [!WARNING] Implementation Note
> **Perilaku Penting pada Raw NestJS Exceptions**: Di NestJS, `new BadRequestException('msg')` menghasilkan payload internal `{ statusCode: 400, message: 'msg', error: 'Bad Request' }`. Karena `resolveErrorCode()` mengecek `payload.error` **lebih dulu** daripada `payload.code` dan status fallback, seluruh raw NestJS exception (yang banyak dilempar di `ParentOrderService`, `VoucherController`, `ShippingService`, `InternalShippingService`, `DisputeMediaController`, serta `ValidationPipe`) akan menghasilkan `error.code` berupa Title Case seperti `"Bad Request"`, `"Not Found"`, `"Forbidden"`, atau `"Unauthorized"`, **bukan** enum UPPER_SNAKE_CASE `ErrorCode`! Frontend **wajib** menangani kedua pola atau mengutamakan HTTP `statusCode` + pengecekan `error.code` case-insensitive sampai seluruh service dimigrasi ke `AppException`.

---

## Bagian 1 — Katalog Standardized `ErrorCode` (`AppException`)

Digunakan oleh `CartService`, legacy `OrderService`, `PermissionsGuard`, dan `ApiRateLimitGuard`:

| `error.code` | HTTP | Sumber di Codebase | Contoh Penyebab | Recommended UI Action |
| --- | --- | --- | --- | --- |
| `CART_EMPTY` | `400` | `OrderService.createOrderFromCart` | Keranjang belanja kosong saat checkout legacy | Redirect ke katalog / tampilkan empty state keranjang |
| `BAD_REQUEST` | `400` | `CartService`, `OrderService` | Stok produk tidak mencukupi saat add/update cart, alamat default tidak ditemukan, atau kurir tidak tersedia | Tampilkan toast peringatan & perbarui batas stok di UI |
| `VALIDATION_ERROR` | `400` | `ValidationAppException` / fallback HTTP 400 | Input tidak sesuai aturan validasi | Highlight field form yang bermasalah |
| `UNAUTHORIZED` | `401` | `UnauthorizedAppException` / `JwtAuthGuard` | Token hilang atau kedaluwarsa | Jalankan silent refresh token atau redirect ke login |
| `FORBIDDEN` | `403` | `PermissionsGuard` (`!user`) | User tidak terautentikasi di context guard | Redirect ke halaman login |
| `INSUFFICIENT_PERMISSION` | `403` | `PermissionsGuard` | Role/staf tidak memiliki permission yang disyaratkan (`details.required`) | Tampilkan pesan "Akses terbatas" & sembunyikan tombol aksi |
| `NOT_FOUND` | `404` | `CartService.updateCartItem` / `removeCartItem` | `cartItemId` tidak ditemukan di keranjang user | Refresh state keranjang (`GET /cart`) |
| `ORDER_NOT_FOUND` | `404` | `OrderService.getOrderById` / `updatePaymentStatus` | Legacy `Order` tidak ditemukan atau milik user lain | Tampilkan halaman "Pesanan tidak ditemukan" |
| `USER_NOT_FOUND` | `404` | `OrderService.createOrderFromCart` | Data user tidak ditemukan di `USER_CONTRACT` | Logout paksa & minta user login ulang |
| `PRODUCT_NOT_FOUND` | `409` | `OrderService.createOrderFromCart` | Produk non-aktif atau dihapus saat checkout legacy | Hapus item dari keranjang & beri tahu pembeli |
| `CONFLICT` | `409` | `OrderService.cancelOrder` | Mencoba membatalkan legacy order yang sudah `PAID` | Muat ulang detail pesanan & arahkan ke menu komplain |
| `UNPROCESSABLE_ENTITY` | `409` | `OrderService.createOrderFromCart` (`ConflictAppException`) | Stok produk tidak mencukupi saat checkout legacy | Kurangi kuantitas item sesuai stok tersedia |
| `RATE_LIMIT_EXCEEDED` | `429` | `ApiRateLimitGuard` | Melebihi kuota tier (30/m transactional, 90/m mutation, 240/m read) | Tahan retry sesuai header `Retry-After` / `details.retryAfterSeconds` |
| `INTERNAL_SERVER_ERROR` | `500` | `GlobalExceptionFilter` | Unhandled error / Prisma connection failure | Tampilkan fallback error + sertakan `meta.requestId` untuk CS |

---

## Bagian 2 — Katalog Raw NestJS Exceptions di `OrderModule`

Digunakan oleh `ParentOrderService`, `VoucherController`, `OrderController`, `ShippingService`, `InternalShippingService`, dan `DisputeMediaController`:

| NestJS Exception | HTTP | `error.code` Aktual | Sumber Utama | Contoh Pesan Aktual | Recommended UI Action |
| --- | --- | --- | --- | --- | --- |
| `BadRequestException` (dari `ValidationPipe`) | `400` | `"Bad Request"` | Semua endpoint ber-DTO | `"quantity must not be less than 1, price must be a number..."` (`string[]` digabung koma) | Tampilkan validasi field pada form |
| `BadRequestException` | `400` | `"Bad Request"` | `ParentOrderService`, `InternalShippingService`, `DisputeMediaController` | Toko tidak aktif; selisih ongkir > Rp 500; syarat kategori/minimum voucher gagal; kuota voucher habis; status order tidak valid untuk cancel/complete/dispute; masa garansi 7 hari berakhir; resi wajib diisi saat `SHIPPED`; video > 50 MB | Tampilkan alert / modal dengan pesan `message` dari backend (sudah berbahasa Indonesia ramah pengguna) |
| `UnauthorizedException` | `401` | `"Unauthorized"` | `VoucherController.claimVoucher`, `JwtAuthGuard` | `"Pengguna harus login untuk mengklaim voucher"` | Buka modal login / redirect ke halaman login |
| `ForbiddenException` | `403` | `"Forbidden"` | `OrderController`, `ParentOrderService`, `DisputeMediaController` | `"Akses ditolak: Anda hanya dapat melihat pesanan Anda sendiri"`, `"Akses ditolak: Anda tidak memiliki izin untuk mengubah status pesanan toko ini"` | Tampilkan halaman 403 / kembalikan ke daftar pesanan |
| `NotFoundException` | `404` | `"Not Found"` | `ParentOrderService`, `ShippingService`, `DisputeMediaController` | `"Pesanan tidak ditemukan"`, `"SubOrder tidak ditemukan"`, `"Data komplain tidak ditemukan"`, `"Voucher dengan ID \"...\" tidak ditemukan"`, `"Shipping details not found"` | Tampilkan state 404 & tombol kembali |

---

## Bagian 3 — Contoh Full JSON Error Envelopes

### Contoh 1: Standardized `AppException` (`403 INSUFFICIENT_PERMISSION`)

```json
{
  "success": false,
  "statusCode": 403,
  "message": "Akses ditolak: izin \"setting:manage\" diperlukan",
  "data": null,
  "error": {
    "code": "INSUFFICIENT_PERMISSION",
    "details": {
      "required": "setting:manage"
    }
  },
  "meta": {
    "timestamp": "2026-11-24T07:46:00.000Z",
    "path": "/api/v1/admin/settings",
    "requestId": "req-err-perm"
  }
}
```

### Contoh 2: Rate Limit (`429 RATE_LIMIT_EXCEEDED` + Header `Retry-After`)

```json
{
  "success": false,
  "statusCode": 429,
  "message": "Terlalu banyak permintaan. Silakan coba lagi dalam 42 detik.",
  "data": null,
  "error": {
    "code": "RATE_LIMIT_EXCEEDED",
    "details": {
      "retryAfterSeconds": 42,
      "tier": "transactional_write"
    }
  },
  "meta": {
    "timestamp": "2026-11-24T07:46:15.000Z",
    "path": "/api/v1/vouchers/voucher-50k/claim",
    "requestId": "req-err-429"
  }
}
```

### Contoh 3: Raw NestJS `BadRequestException` dari `ParentOrderService`

```json
{
  "success": false,
  "statusCode": 400,
  "message": "Syarat voucher GADGETON50K belum terpenuhi: Total belanja produk kategori \"Gadget & Elektronik\" minimal Rp 1.000.000 (kurang Rp 250.000).",
  "data": null,
  "error": {
    "code": "Bad Request",
    "details": null
  },
  "meta": {
    "timestamp": "2026-11-24T07:46:30.000Z",
    "path": "/api/v1/orders/parent",
    "requestId": "req-err-voucher"
  }
}
```

### Contoh 4: Raw NestJS `BadRequestException` dari `ValidationPipe`

```json
{
  "success": false,
  "statusCode": 400,
  "message": "Kurir tidak valid. Pilih dari: jne, pos, tiki, jnt, sicepat, anteraja, standard",
  "data": null,
  "error": {
    "code": "Bad Request",
    "details": null
  },
  "meta": {
    "timestamp": "2026-11-24T07:46:45.000Z",
    "path": "/api/v1/orders/parent",
    "requestId": "req-err-pipe"
  }
}
```
