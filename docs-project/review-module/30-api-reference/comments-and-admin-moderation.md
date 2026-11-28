---
title: API Komentar Ulasan & Moderasi Admin (CommentController & AdminReviewController)
module: review-module
doc_type: reference
status: stable
owner: "@team-review"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/review/controller/comment.controller.ts
  - src/modules/review/service/comment.service.ts
  - src/modules/review/controller/admin.review.controller.ts
  - src/modules/auth/jwt-auth.guard.ts
  - src/modules/auth/session/auth-claims.service.ts
  - scripts/seed/seed-user.ts
---

# API Komentar Ulasan & Moderasi Admin (`CommentController` & `AdminReviewController`)

Dokumen ini mendokumentasikan seluruh **4 endpoint** diskusi komentar ulasan dan moderasi admin pada `review-module`:

- **2 endpoint `CommentController`** (`@Controller('reviews/:reviewId/comments')`)
- **2 endpoint `AdminReviewController`** (`@Controller('admin/reviews')`)

Dokumen ini juga mengklarifikasi endpoint *legacy* yang **tidak ada** di codebase monolith saat ini serta mencatat secara transparan **4 bug otorisasi & moderasi prioritas P0** yang ditemukan langsung di kode sumber.

---

## Ringkasan Rute

| Method | Endpoint | Controller | Guard / Cek Otorisasi Aktual | Rate Tier | Status Sukses |
|---|---|---|---|---|---|
| `POST` | `/api/v1/reviews/:reviewId/comments` | `CommentController` | `JwtAuthGuard` | `mutation` | `201` |
| `DELETE` | `/api/v1/reviews/:reviewId/comments/:commentId` | `CommentController` | `JwtAuthGuard` (cek pemilik / `req.user.role === 'ADMIN'`) | `mutation` | `200` |
| `GET` | `/api/v1/admin/reviews` | `AdminReviewController` | `JwtAuthGuard` + `req.user.primaryRole === 'ADMIN'` | `public_read` | `200` |
| `PUT` | `/api/v1/admin/reviews/:id/status` | `AdminReviewController` | `JwtAuthGuard` + `req.user.primaryRole === 'ADMIN'` | `mutation` | `200` |

---

## 1. `POST /api/v1/reviews/:reviewId/comments`

Menambahkan komentar tingkat atas (*top-level*) atau balasan bertingkat maksimal **1 level** (`parentId`) pada suatu ulasan.

- **Autentikasi**: Wajib (`JwtAuthGuard`)
- **Rate Limit Tier**: `mutation` (90 req / 60 detik per IP)
- **HTTP Status Sukses**: `201 Created`

### Path & Request Body (`application/json`)

| Parameter | Lokasi | Tipe | Wajib | Deskripsi |
|---|---|---|---|---|
| `reviewId` | Path | `string` | **Ya** | ID ulasan target |
| `content` | Body | `string` | **Ya** | Isi teks komentar (tidak ada `class-validator` DTO) |
| `parentId` | Body | `string` | Tidak | ID komentar *top-level* yang dibalas. Harus berada pada `reviewId` yang sama dan memiliki `parentId === null` (maksimal kedalaman 1 level). |

### Contoh cURL

```bash
curl -X POST "http://localhost:8010/api/v1/reviews/rev_clx100/comments" \
  -H "Authorization: Bearer <ACCESS_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{
    "content": "Terima kasih sudah berbelanja di toko kami!",
    "parentId": null
  }'
```

### Contoh Response (`201 Created`)

```json
{
  "success": true,
  "statusCode": 201,
  "message": "Success",
  "data": {
    "id": "cmt_clx701",
    "reviewId": "rev_clx100",
    "userId": "usr_vendor_001",
    "role": "BUYER",
    "content": "Terima kasih sudah berbelanja di toko kami!",
    "parentId": null,
    "isDeleted": false,
    "createdAt": "2026-11-24T12:00:00.000Z",
    "updatedAt": "2026-11-24T12:00:00.000Z"
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T12:00:00.050Z",
    "path": "/api/v1/reviews/rev_clx100/comments",
    "requestId": "req-cmt-001",
    "durationMs": 17
  }
}
```

### Error Cases

- `404 REVIEW_NOT_FOUND`: Ulasan dengan `reviewId` tidak ditemukan.
- `400 BAD_REQUEST`: `parentId` tidak ditemukan, milik ulasan lain (`Invalid parent comment`), atau `parentComment.parentId` sudah terisi (`Nested replies are limited to 1 level deep (Reply to top level only)`).

> [!WARNING] Implementation Note
>
> 1. **P0 Bug — Mismatch Mapping Role `VENDOR` (`CommentController` baris 27–32)**: Controller menentukan `role` komentar dengan kode `req.user.primaryRole === 'VENDOR' ? 'SELLER' : req.user.primaryRole === 'ADMIN' ? 'ADMIN' : 'BUYER'`. Berdasarkan `AuthClaimsService.ROLE_PRIORITY` (`src/modules/auth/session/auth-claims.service.ts`), klaim `primaryRole` nyata untuk penjual adalah **`VENDOR_OWNER`** atau **`VENDOR_STAFF`** (tidak pernah `'VENDOR'`), dan untuk Super Admin adalah **`SUPER_ADMIN`**. Akibatnya, komentar dari penjual maupun Super Admin **selalu tersimpan dengan `role: 'BUYER'`**, sehingga badge "Penjual" pada UI tidak pernah muncul!
> 2. **Tanpa DTO `class-validator` & Tanpa Validasi Kepemilikan Toko**: `@Body() body: { content: string; parentId?: string }` adalah tipe TypeScript *inline* yang terhapus saat kompilasi. Jika `content` tidak dikirim (`undefined`), Prisma melempar `PrismaClientValidationError` HTTP 500; jika `content: ""`, komentar kosong tetap tersimpan. Selain itu, tidak ada verifikasi apakah vendor yang membalas memang pemilik `review.shopId`, dan komentar masih dapat ditambahkan ke ulasan berstatus `HIDDEN`/`DELETED` maupun membalas komentar induk yang sudah di-soft-delete (`isDeleted: true`).

---

## 2. `DELETE /api/v1/reviews/:reviewId/comments/:commentId`

Melakukan *soft-delete* komentar dengan mengubah kolom `ReviewComment.isDeleted` menjadi `true`. Mengembalikan HTTP **`200 OK`** secara eksplisit melalui dekorator `@HttpCode(HttpStatus.OK)`.

- **Autentikasi**: Wajib (`JwtAuthGuard`)
- **Rate Limit Tier**: `mutation` (90 req / 60 detik per IP)
- **HTTP Status Sukses**: `200 OK`

### Path Parameters

| Parameter | Tipe | Wajib | Deskripsi |
|---|---|---|---|
| `reviewId` | `string` | **Ya** (di path) | **Tidak diekstrak maupun diverifikasi** oleh controller/service |
| `commentId` | `string` | **Ya** | ID komentar yang akan di-*soft-delete* |

### Contoh cURL

```bash
curl -X DELETE "http://localhost:8010/api/v1/reviews/rev_clx100/comments/cmt_clx701" \
  -H "Authorization: Bearer <ACCESS_TOKEN>"
```

### Contoh Response (`200 OK`)

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": {
    "message": "Komentar berhasil dihapus"
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T12:05:00.000Z",
    "path": "/api/v1/reviews/rev_clx100/comments/cmt_clx701",
    "requestId": "req-cmtdel-001",
    "durationMs": 14
  }
}
```

### Error Cases

- `404 COMMENT_NOT_FOUND`: Komentar dengan `commentId` tidak ditemukan.
- `400 FORBIDDEN` (**Anomali HTTP Status!**): `comment.userId !== userId && role !== 'ADMIN'`.

> [!WARNING] Implementation Note
>
> 1. **P0 Bug — `req.user.role` Selalu `undefined` Memblokir Admin Delete**: `CommentController.deleteComment()` (baris 46) membaca `const role = req.user.role;`. Namun `SessionClaims` yang ditandatangani ke JWT (`src/modules/auth/session/auth-claims.service.ts` baris 7–13) hanya berisi `sub`, `email`, `primaryRole`, `global_permissions`, dan `tenant_permissions` — **tidak ada properti `role`**! Karena `role` selalu `undefined`, ekspresi `role !== 'ADMIN'` di `CommentService.deleteComment()` selalu bernilai `true`. Akibatnya, **Admin maupun Super Admin tidak pernah bisa menghapus komentar pengguna lain** — hanya pembuat komentar asli yang dapat menghapus komentarnya sendiri.
> 2. **Anomali HTTP 400 untuk `ErrorCode.FORBIDDEN`**: `CommentService.deleteComment()` (baris 77–81) melempar `new BadRequestAppException('Unauthorized to delete this comment', ErrorCode.FORBIDDEN, ...)` alih-alih `ForbiddenAppException`. Klien akan menerima **HTTP status `400`** dengan `error.code: "FORBIDDEN"`.
> 3. **Parameter `:reviewId` Tidak Diverifikasi**: Karena `@Param('reviewId')` tidak dibaca, `:commentId` milik ulasan A tetap dapat dihapus melalui URL ulasan B selama pemanggil adalah penulis komentar tersebut.

---

## 3. `GET /api/v1/admin/reviews`

Mengambil seluruh daftar ulasan lintas produk dan toko untuk panel moderasi admin, berurutan dari terbaru (`createdAt desc`), lengkap dengan relasi `media` dan metadata paginasi.

- **Autentikasi**: Wajib (`JwtAuthGuard`) + pemeriksaan manual `req.user.primaryRole === 'ADMIN'`
- **Rate Limit Tier**: `public_read` (240 req / 60 detik per IP)
- **HTTP Status Sukses**: `200 OK`

### Query Parameters

| Parameter | Tipe | Wajib | Default | Deskripsi |
|---|---|---|---|---|
| `page` | `integer` | Tidak | `1` | Nomor halaman (`ParseIntPipe`) |
| `limit` | `integer` | Tidak | `10` | Jumlah ulasan per halaman (`ParseIntPipe`, tanpa batas atas) |
| `status` | `'PUBLISHED'` \| `'HIDDEN'` \| `'DELETED'` | Tidak | — | Filter status moderasi (jika kosong, menampilkan semua status) |

### Contoh cURL

```bash
curl -X GET "http://localhost:8010/api/v1/admin/reviews?page=1&limit=20&status=PUBLISHED" \
  -H "Authorization: Bearer <ADMIN_ACCESS_TOKEN>"
```

### Contoh Response (`200 OK`)

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": [
    {
      "id": "rev_clx100",
      "eligibilityId": "elig_clx001",
      "userId": "usr_buyer_001",
      "productId": "prod_001",
      "shopId": "shop_001",
      "rating": 5,
      "title": "Switch sangat responsif",
      "content": "Pengiriman cepat, packing aman, build quality solid untuk kerja harian.",
      "isAnonymous": false,
      "helpfulVotes": 12,
      "helpfulCount": 0,
      "notHelpfulCount": 0,
      "isEdited": false,
      "editCount": 0,
      "editableUntil": "2026-12-24T10:30:00.000Z",
      "lastEditedAt": null,
      "status": "PUBLISHED",
      "createdAt": "2026-11-24T10:30:00.000Z",
      "updatedAt": "2026-11-24T10:30:00.000Z",
      "media": []
    }
  ],
  "error": null,
  "meta": {
    "total": 1,
    "page": 1,
    "limit": 20,
    "totalPages": 1,
    "timestamp": "2026-11-24T12:15:00.000Z",
    "path": "/api/v1/admin/reviews?page=1&limit=20&status=PUBLISHED",
    "requestId": "req-adm-001",
    "durationMs": 16
  }
}
```

### Error Cases

- `403 FORBIDDEN`: `req.user.primaryRole !== 'ADMIN'` (`Akses ditolak: Hanya admin yang diizinkan`).

> [!WARNING] Implementation Note
>
> 1. **P0 Bug — `SUPER_ADMIN` Lockout**: Pemeriksaan `if (req.user.primaryRole !== 'ADMIN')` pada baris 33 (`GET`) dan baris 69 (`PUT`) **memblokir semua akun `SUPER_ADMIN` dengan HTTP 403 `FORBIDDEN`**! Padahal seluruh 5 akun admin bawaan hasil seeding di `scripts/seed/seed-user.ts` (termasuk `admin@larisin.com` / `usr_admin_001`) memiliki role `SUPER_ADMIN`, dan `AuthClaimsService.ROLE_PRIORITY` menempatkan `SUPER_ADMIN` di prioritas tertinggi. Selain itu, payload detail error mencatat `{ role: req.user?.role }` yang selalu `undefined`.
> 2. **Tidak Ada Validasi Enum `status` & Unbounded `limit`**: Nilai `?status=INVALID` diteruskan langsung ke Prisma sehingga menyebabkan HTTP 500 `PrismaClientValidationError`, dan `?limit` tidak memiliki batas maksimal.

---

## 4. `PUT /api/v1/admin/reviews/:id/status`

Mengubah status moderasi satu ulasan menjadi `PUBLISHED`, `HIDDEN`, atau `DELETED`.

- **Autentikasi**: Wajib (`JwtAuthGuard`) + pemeriksaan manual `req.user.primaryRole === 'ADMIN'`
- **Rate Limit Tier**: `mutation` (90 req / 60 detik per IP)
- **HTTP Status Sukses**: `200 OK`

### Path & Query Parameters

| Parameter | Lokasi | Tipe | Wajib | Deskripsi |
|---|---|---|---|---|
| `id` | Path | `string` | **Ya** | ID ulasan yang akan dimoderasi |
| `status` | **Query** (bukan Body!) | `'PUBLISHED'` \| `'HIDDEN'` \| `'DELETED'` | **Ya** | Status moderasi baru |

### Contoh cURL

```bash
curl -X PUT "http://localhost:8010/api/v1/admin/reviews/rev_clx100/status?status=HIDDEN" \
  -H "Authorization: Bearer <ADMIN_ACCESS_TOKEN>"
```

### Contoh Response (`200 OK`)

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": {
    "id": "rev_clx100",
    "eligibilityId": "elig_clx001",
    "userId": "usr_buyer_001",
    "productId": "prod_001",
    "shopId": "shop_001",
    "rating": 5,
    "title": "Switch sangat responsif",
    "content": "Pengiriman cepat, packing aman, build quality solid untuk kerja harian.",
    "isAnonymous": false,
    "helpfulVotes": 12,
    "helpfulCount": 0,
    "notHelpfulCount": 0,
    "isEdited": false,
    "editCount": 0,
    "editableUntil": "2026-12-24T10:30:00.000Z",
    "lastEditedAt": null,
    "status": "HIDDEN",
    "createdAt": "2026-11-24T10:30:00.000Z",
    "updatedAt": "2026-11-24T12:20:00.000Z"
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-24T12:20:00.045Z",
    "path": "/api/v1/admin/reviews/rev_clx100/status?status=HIDDEN",
    "requestId": "req-admst-001",
    "durationMs": 15
  }
}
```

### Error Cases

- `403 FORBIDDEN`: `req.user.primaryRole !== 'ADMIN'` (termasuk `SUPER_ADMIN`!).
- `400 BAD_REQUEST`: Query `status` kosong atau bukan salah satu dari `PUBLISHED`, `HIDDEN`, `DELETED` (`Status tidak valid`).
- `500 INTERNAL_SERVER_ERROR`: `id` ulasan tidak ditemukan (raw Prisma `P2025`, lihat note di bawah).

> [!WARNING] Implementation Note
> **P0 Bugs pada `PUT /admin/reviews/:id/status`**:
>
> 1. **Lockout `SUPER_ADMIN`**: Sama seperti `GET /admin/reviews`, hanya menerima `primaryRole === 'ADMIN'` sehingga `SUPER_ADMIN` ditolak dengan HTTP 403.
> 2. **Status via Query Parameter (Bukan JSON Body)**: Handler menggunakan `@Query('status')`, bukan `@Body()`. Jika frontend mengirim `{ "status": "HIDDEN" }` di body tanpa query string, endpoint mengembalikan `400 BAD_REQUEST` (`Status tidak valid`).
> 3. **Melewatkan Hitung Ulang Rating (`recalculateProductAggregate`)**: `AdminReviewController` hanya menginjeksi `ReviewPrismaService` (tidak menginjeksi `ReviewService`) dan langsung menjalankan `prisma.review.update()`. Ketika admin menyembunyikan (`HIDDEN`) atau menghapus (`DELETED`) ulasan, **`ProductRatingAggregate` tidak dihitung ulang** dan event **`review.rating.updated` tidak pernah dipancarkan** ke `ProductCatalogModule`. Rating rata-rata dan jumlah ulasan produk akan menjadi basi (*stale*) hingga ada pembeli lain yang mengirim/menyunting ulasan pada produk yang sama!
> 4. **Raw Prisma `P2025` (HTTP 500) Saat ID Tidak Ada**: Tidak ada pengecekan `findUnique` sebelum `prisma.review.update()`. Jika `:id` tidak ditemukan di database, Prisma melempar `P2025` (*Record to update not found*) yang jatuh ke `GlobalExceptionFilter` sebagai **HTTP 500 `INTERNAL_SERVER_ERROR`** alih-alih `404 REVIEW_NOT_FOUND`.

---

## 5. Klarifikasi Endpoint Legacy yang Tidak Ada di Codebase

Beberapa dokumentasi historis atau asumsi klien lama menyebut endpoint berikut. Berdasarkan verifikasi langsung terhadap seluruh controller di `src/modules/review/controller/`, endpoint di bawah ini **TIDAK ADA** (akan mengembalikan HTTP `404 Not Found`):

| Endpoint Tidak Ada (Legacy / Asumsi) | Status Aktual | Alternatif Resmi Saat Ini |
|---|---|---|
| `GET /api/v1/reviews/:id/comments` | **Tidak Ada** | Komentar sudah disematkan (*eager-loaded*) dalam respons `GET /api/v1/reviews?productId=...` dan `GET /api/v1/reviews/product/:productId`. |
| `PATCH /api/v1/reviews/:id/comments/:commentId` | **Tidak Ada** | Komentar tidak mendukung penyuntingan; pengguna harus menghapus (`DELETE`) lalu mengirim komentar baru (`POST`). |
| `PATCH /api/v1/admin/reviews/:id/hide` | **Tidak Ada** | Gunakan `PUT /api/v1/admin/reviews/:id/status?status=HIDDEN`. |
| `PATCH /api/v1/admin/reviews/:id/show` | **Tidak Ada** | Gunakan `PUT /api/v1/admin/reviews/:id/status?status=PUBLISHED`. |
| `DELETE /api/v1/admin/reviews/:id/media/:fileId` | **Tidak Ada** | Admin belum memiliki endpoint penghapusan media ulasan; moderasi dilakukan pada level status ulasan (`HIDDEN` / `DELETED`). |

---

## Dokumen Terkait

- [Referensi API & Kontrak — Index](./README.md)
- [Katalog Kode Error](./error-codes.md)
- [Alur Bisnis Komentar, Vote & Moderasi](../20-business-flows/comments-votes-and-moderation.md)
- [Katalog Izin & Role](../40-security/permission-catalog.md)
- [Integrasi Frontend B2B — Vendor & Admin Review UI](../60-frontend-integration/b2b-vendor-and-admin-review-ui.md)
