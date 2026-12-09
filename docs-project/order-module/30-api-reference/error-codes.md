---
title: "API Reference — Error Codes & Exception Handling"
module: order-module
doc_type: api-reference
status: active
owner: backend-order-team
last_reviewed: 2026-12-09
source_of_truth:
  - src/core/exceptions/error-codes.ts
  - src/core/exceptions/app.exception.ts
  - src/core/exceptions/GlobalExceptionFilter.ts
  - src/core/guards/permissions.guard.ts
  - src/core/security/api-rate-limit.guard.ts
  - src/modules/order/domain/cart-availability.policy.ts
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

Digunakan oleh `CartService`, legacy `OrderService`, `PermissionsGuard`, dan `ApiRateLimitGuard`. Data pada `error.details` dapat berisi identifier internal untuk diagnosis; UI hanya menampilkan `message` yang aman dan tidak mengekspos detail tersebut:

| `error.code` | HTTP | Sumber di Codebase | Contoh Penyebab | Recommended UI Action |
| --- | --- | --- | --- | --- |
| `CART_EMPTY` | `400` | `OrderService.createOrderFromCart` | Keranjang belanja kosong saat checkout legacy | Redirect ke katalog / tampilkan empty state keranjang |
| `CART_PRODUCT_UNAVAILABLE` | `400` | `CartService.addItemToCart` / `updateCartItem` | Produk terhapus atau nonaktif; `details` dapat berisi `productId` dan `reason` | Pertahankan line pada cart read, tandai tidak tersedia, dan arahkan ke produk serupa |
| `CART_SHOP_UNAVAILABLE` | `400` | `CartService.addItemToCart` / `updateCartItem` | Toko tidak aktif; `details` memuat `productId`, `shopId`, `shopStatus` | Tampilkan status toko; jangan retry otomatis |
| `CART_OUT_OF_STOCK` | `400` | `CartService.addItemToCart` / `updateCartItem` | Stok efektif nol; `details` memuat stok `0` dan jumlah yang diminta | Tampilkan stok habis; item existing tetap tersimpan dan dapat pulih setelah restock |
| `CART_INSUFFICIENT_STOCK` | `400` | `CartService.addItemToCart` / `updateCartItem` | Kuantitas melebihi stok; `details` memuat `availableStock`, `requestedQuantity`, dan bila add line existing, `existingQuantity` | Tawarkan aksi eksplisit untuk sesuaikan qty ke stok tersedia |
| `CART_VARIANT_REQUIRED` | `400` | `CartService.addItemToCart` | Produk memiliki varian tetapi `variantId` tidak dikirim; `details.productId` | Arahkan ke PDP untuk memilih varian |
| `CART_VARIANT_UNAVAILABLE` | `400` | `CartService.addItemToCart` / `updateCartItem` | Varian dihapus atau tidak lagi terdaftar; `details` dapat memuat `productId` dan `variantId` | Tandai varian tidak tersedia; tawarkan produk/varian alternatif |
| `CART_LIMIT_REACHED` | `409` | `CartService.addItemToCart` | Batas 100 line unik tercapai; `details` memuat `limit` dan `currentCount` | Minta pembeli menghapus line sebelum menambah produk |
| `BAD_REQUEST` | `400` | `CartService`, `OrderService` | Toko pada payload cart tidak cocok dengan toko kanonis produk, alamat default tidak ditemukan, atau kurir tidak tersedia | Tampilkan pesan validasi yang aman; refresh data jika state toko/produk berubah |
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
### Contoh 5: Standardized Cart Error (`400 CART_INSUFFICIENT_STOCK`)

```json
{
  "success": false,
  "statusCode": 400,
  "message": "Jumlah produk melebihi stok tersedia (1 unit, termasuk 2 di keranjang)",
  "data": null,
  "error": {
    "code": "CART_INSUFFICIENT_STOCK",
    "details": {
      "productId": "prod_laptop_01",
      "variantId": "var_16gb_512",
      "availableStock": 1,
      "requestedQuantity": 3,
      "existingQuantity": 2
    }
  },
  "meta": {
    "timestamp": "2026-12-09T00:15:00.000Z",
    "path": "/api/v1/cart/items",
    "requestId": "req-err-cart"
  }
}
```
