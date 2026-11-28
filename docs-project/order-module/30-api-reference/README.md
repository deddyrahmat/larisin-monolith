---
title: "API Reference — Order Module"
module: order-module
doc_type: api-reference
status: active
owner: backend-order-team
last_reviewed: 2026-11-24
source_of_truth:
  - src/main.ts
  - src/core/interceptors/ResponseInterceptor.ts
  - src/core/exceptions/GlobalExceptionFilter.ts
  - src/core/security/api-rate-limit.guard.ts
  - src/core/guards/permissions.guard.ts
  - src/core/utils/pagination.ts
  - src/modules/order/order.module.ts
---

# API Reference — Order Module

Dokumentasi ini adalah referensi resmi seluruh REST API, kontrak internal antar-modul, dan katalog event yang disediakan oleh `OrderModule` pada Larisin Monolith (NestJS 12 + Fastify Adapter + Prisma 7). Seluruh endpoint, DTO, guard, header, status code, dan response envelope diverifikasi 100% langsung terhadap source code di `src/modules/order/` dan `src/core/`.

## Base URL dan Konvensi Global

Seluruh route HTTP di Larisin Monolith menggunakan global prefix `/api/v1` yang dikonfigurasi di `src/main.ts`:

- **Development Base URL**: `http://localhost:8010/api/v1` (nilai default `.env.example`: `PORT=8010`; fallback di `src/main.ts` bila `PORT` tidak diset adalah `8000`).
- **Global ValidationPipe**: `new ValidationPipe({ whitelist: true, transform: true })`. Field JSON yang tidak terdaftar di DTO akan dihapus otomatis (tanpa melempar error karena `forbidNonWhitelisted` tidak diaktifkan), dan tipe primitive di query string dikonversi via `class-transformer`.
- **Multipart Upload Limit**: Fastify `@fastify/multipart` dikonfigurasi secara global dengan batas `fileSize: 50 * 1024 * 1024` (50 MB).

### Request dan Response Headers

| Arah | Header | Wajib | Deskripsi |
| --- | --- | --- | --- |
| Request | `Authorization` | Ya (endpoint terproteksi) | Format `Bearer <access_token>` (JWT HS256 terverifikasi oleh `JwtAuthGuard`) |
| Request | `Content-Type` | Ya (POST/PUT/PATCH) | `application/json` untuk payload standar, atau `multipart/form-data` untuk upload media sengketa |
| Request | `X-Shop-Id` | Opsional | Fallback identifikasi tenant pada `PermissionsGuard` bila `:shopId` tidak berada di URL param atau body |
| Request | `X-Trace-Id` | Opsional | Trace ID dari client/gateway; akan di-echo kembali di header response `x-trace-id` dan field `meta.requestId` |
| Request | `X-Request-ID` | Opsional | Diizinkan oleh CORS (`src/main.ts`), tidak dipakai sebagai fallback `requestId` oleh `ResponseInterceptor` |
| Response | `x-trace-id` | Selalu ada | ID pelacakan request (`request.headers['x-trace-id']` atau `request.id` dari Fastify) |
| Response | `x-response-time` | JSON response | Durasi eksekusi handler dalam milidetik (contoh: `14ms`). Request >= 1000ms mencetak `[SLOW REQUEST]` di log server |
| Response | `X-RateLimit-Limit` | Selalu ada | Batas maksimum request per jendela waktu (default 60 detik) untuk tier endpoint tersebut |
| Response | `X-RateLimit-Remaining` | Selalu ada | Sisa kuota request pada jendela waktu berjalan |
| Response | `X-RateLimit-Reset` | Selalu ada | Unix timestamp (detik) saat kuota rate limit akan reset |
| Response | `Retry-After` | Saat HTTP `429` | Detik tunggu sebelum client boleh mengulang request (standar RFC 9110) |
| Response | `Content-Disposition` | Export XLSX/CSV | `attachment; filename="<nama-file>.xlsx"` atau `.csv` pada endpoint `StreamableFile` |

> [!WARNING] Implementation Note
> Meskipun `Idempotency-Key` dan `X-Idempotency-Key` terdaftar di CORS `allowedHeaders` pada `src/main.ts`, `OrderModule` saat ini **belum** mengimplementasikan idempotency guard/store pada `POST /api/v1/orders/parent` maupun endpoint write lainnya. Lihat detailnya di [orders-checkout-and-buyer.md](./orders-checkout-and-buyer.md).

## Standar Response Envelope

### Success Envelope (`ResponseInterceptor`)

Setiap response HTTP non-streaming, non-binary, dan non-204 dibungkus otomatis oleh `src/core/interceptors/ResponseInterceptor.ts`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": { "...": "..." },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T07:15:00.000Z",
    "path": "/api/v1/orders/user/summary",
    "requestId": "req-1",
    "durationMs": 12
  }
}
```

Variasi resmi yang didukung oleh `ResponseInterceptor`:

1. **Top-Level `summary` (Opsional)**: Apabila service mengembalikan objek berbentuk `{ data, meta, summary }` (seperti pada `GET /shops/:shopId/orders`, `GET /admin/reports/ledger`, `GET /admin/reports/vendors-summary`, `GET /admin/reports/top-products`, dan `GET /shops/:shopId/reports/top-products`), `ResponseInterceptor` menyertakan properti `summary` pada root JSON di samping `data` dan `meta`.
2. **Metadata Agregasi pada `meta`**: Endpoint list tertentu menyisipkan objek tambahan ke dalam `meta`, seperti `meta.statusCounts` (pada `GET /orders/parent/user/:userId` dan `GET /admin/orders`) serta `meta.totalGmv` (pada `GET /admin/orders`).
3. **Pass-through untuk `StreamableFile` dan `Buffer`**: Endpoint ekspor laporan (`.xlsx` dan `.csv`) mengembalikan `new StreamableFile(buffer, ...)` sehingga **tidak** dibungkus JSON envelope melainkan langsung mengirim binary stream dengan `Content-Type` dan `Content-Disposition` yang sesuai.
4. **HTTP `204 No Content`**: Endpoint `DELETE /cart/items/:itemId`, `DELETE /cart`, dan `DELETE /orders/:orderId` menggunakan `@HttpCode(HttpStatus.NO_CONTENT)`.

### Error Envelope (`GlobalExceptionFilter`)

Setiap exception HTTP maupun unexpected error ditangani oleh `src/core/exceptions/GlobalExceptionFilter.ts`:

```json
{
  "success": false,
  "statusCode": 400,
  "message": "Produk prod-001 tidak tersedia atau stok tidak mencukupi",
  "data": null,
  "error": {
    "code": "BAD_REQUEST",
    "details": {
      "productId": "prod-001"
    }
  },
  "meta": {
    "timestamp": "2026-11-24T07:15:05.000Z",
    "path": "/api/v1/cart/items",
    "requestId": "req-2"
  }
}
```

Lihat katalog lengkap kode error beserta perbedaan antara `AppException` vs raw NestJS exception di [error-codes.md](./error-codes.md).

## Rate Limiting (`ApiRateLimitGuard`)

`ApiRateLimitGuard` (`src/core/security/api-rate-limit.guard.ts`) berjalan sebagai global `APP_GUARD` menggunakan Redis atomic `INCR`/`EXPIRE` dengan fallback in-memory bounded FIFO (maksimal 20.000 key). Karena dijalankan sebelum route `JwtAuthGuard`, key utama terikat pada trusted client IP (`ratelimit:api:<tier>:ip:<clientIp>`), atau `u:<userId>:<clientIp>` bila `request.user` sudah terisi upstream.

Klasifikasi otomatis berdasarkan HTTP Method dan URL path pada `OrderModule`:

| Tier | Default Limit / 60s | Env Variable Override | Contoh Endpoint OrderModule yang Terkena |
| --- | --- | --- | --- |
| `transactional_write` | 30 request / menit | `API_RATE_LIMIT_TRANSACTIONAL_MAX` | Semua `POST`/`PUT`/`PATCH`/`DELETE` yang path-nya mengandung `/orders`, `/vouchers`, atau `/checkout` (termasuk checkout, cancel, complete, dispute, dispute media upload, voucher claim/validate/CRUD, dan `POST /shops/:shopId/orders/export`) |
| `mutation` | 90 request / menit | `API_RATE_LIMIT_MUTATION_MAX` | Semua `POST`/`PUT`/`PATCH`/`DELETE` lainnya: `/cart/*`, `/shipping/*`, `/admin/settings`, `/admin/reports/*/export`, `/shops/:shopId/reports/top-products/export`, `/shops/:shopId/dashboard/top-products/export` |
| `public_read` | 240 request / menit | `API_RATE_LIMIT_PUBLIC_READ_MAX` | Semua endpoint `GET` (cart, shipping, order list/detail, voucher list/my, vendor dashboard, admin reports, settings) |
| `skip` | Tidak dibatasi | `API_RATE_LIMIT_ENABLED=false` | `OPTIONS` preflight, `/health`, `/metrics` |

## Standar Pagination

OrderModule memiliki dua format `meta` pagination yang digunakan tergantung endpoint:

1. **Format `createPaginationMeta` (`src/core/utils/pagination.ts`)**: Dipakai di `GET /vouchers`, `GET /orders` (legacy), `GET /shops/:shopId/reports/top-products`, `GET /admin/reports/vendors-summary`, dan `GET /admin/reports/top-products`.

```json
{
  "total": 42,
  "page": 1,
  "limit": 10,
  "totalPages": 5,
  "timestamp": "2026-11-24T07:15:00.000Z",
  "path": "/api/v1/vouchers",
  "requestId": "req-3",
  "durationMs": 9
}
```

2. **Format Extended Pagination (`hasNext` & `hasPrev`)**: Dipakai di `GET /orders/parent/user/:userId`, `GET /admin/orders`, `GET /shops/:shopId/orders`, dan `GET /admin/reports/ledger` (beserta alias `GET /orders/reports/ledger`).

```json
{
  "total": 42,
  "page": 1,
  "limit": 10,
  "totalPages": 5,
  "hasNext": true,
  "hasPrev": false,
  "timestamp": "2026-11-24T07:15:00.000Z",
  "path": "/api/v1/shops/shop-001/orders",
  "requestId": "req-4",
  "durationMs": 18
}
```

## Master Endpoint Index (Seluruh 12 Controller)

Total terdapat **12 controller class** dengan **71 handler method** (72 primary route + 34 alias tambahan pada `VoucherController`, total 106 route path terdaftar) di `OrderModule`.

| No | Controller Class | Prefix | Jumlah Handler | Dokumen Referensi |
| --- | --- | --- | --- | --- |
| 1 | `CartController` | `/api/v1/cart` | 5 | [cart-and-shipping.md](./cart-and-shipping.md) |
| 2 | `ShippingController` | `/api/v1/shipping` | 7 | [cart-and-shipping.md](./cart-and-shipping.md) |
| 3 | `OrderController` | `/api/v1/orders` | 16 (17 route) | [orders-checkout-and-buyer.md](./orders-checkout-and-buyer.md) & [admin-orders-reports-and-settings.md](./admin-orders-reports-and-settings.md) |
| 4 | `VoucherController` | `/api/v1/` (multi-alias) | 8 (42 route) | [vouchers-and-promos.md](./vouchers-and-promos.md) |
| 5 | `VendorOrderController` | `/api/v1/shops` | 3 | [vendor-orders-and-dashboard.md](./vendor-orders-and-dashboard.md) |
| 6 | `VendorSubOrderController` | `/api/v1/orders/suborder` | 5 | [vendor-orders-and-dashboard.md](./vendor-orders-and-dashboard.md) |
| 7 | `VendorDashboardController` | `/api/v1/shops` | 7 | [vendor-orders-and-dashboard.md](./vendor-orders-and-dashboard.md) |
| 8 | `AdminOrderController` | `/api/v1/admin/orders` | 3 | [admin-orders-reports-and-settings.md](./admin-orders-reports-and-settings.md) |
| 9 | `AdminDashboardController` | `/api/v1/admin/dashboard` | 3 | [admin-orders-reports-and-settings.md](./admin-orders-reports-and-settings.md) |
| 10 | `AdminReportController` | `/api/v1/admin/reports` | 6 | [admin-orders-reports-and-settings.md](./admin-orders-reports-and-settings.md) |
| 11 | `SettingsController` | `/api/v1/admin/settings` | 2 | [admin-orders-reports-and-settings.md](./admin-orders-reports-and-settings.md) |
| 12 | `DisputeMediaController` | `/api/v1/orders/suborder/:subOrderId/dispute/media` | 6 | [dispute-media.md](./dispute-media.md) |

### Navigasi Lengkap Folder `30-api-reference/`

- [cart-and-shipping.md](./cart-and-shipping.md) — Keranjang belanja (5 endpoint) & ongkos kirim / logistik (7 endpoint).
- [orders-checkout-and-buyer.md](./orders-checkout-and-buyer.md) — Multi-vendor Split Checkout, buyer lifecycle, dispute buyer, dan 5 endpoint legacy `/orders`.
- [vouchers-and-promos.md](./vouchers-and-promos.md) — Voucher publik, claim, validasi keranjang, admin CRUD, matriks multi-alias, dan catatan keamanan `OptionalJwtAuthGuard`.
- [vendor-orders-and-dashboard.md](./vendor-orders-and-dashboard.md) — Manajemen SubOrder toko, respons komplain penjual, dashboard stats (dengan aturan revenue masking), grafik, top products, dan ekspor file.
- [admin-orders-reports-and-settings.md](./admin-orders-reports-and-settings.md) — Admin orders, arbitrase sengketa, platform dashboard, 3 tab laporan keuangan + ekspor, ledger alias, dan Platform Settings.
- [dispute-media.md](./dispute-media.md) — Upload bukti foto, media serbaguna, dan 4-step multipart video unboxing via `ORDER_FILE_GATEWAY_TOKEN`.
- [error-codes.md](./error-codes.md) — Katalog seluruh `ErrorCode`, perilaku raw NestJS exception pada `GlobalExceptionFilter`, dan rekomendasi UI action.
- [internal-contract-and-events.md](./internal-contract-and-events.md) — `ORDER_CONTRACT`, `PLATFORM_SETTINGS_CONTRACT`, ekspor `OrderPrismaService`, 13 emitted events, 2 listened events, dan status 0 `@Cron`.
