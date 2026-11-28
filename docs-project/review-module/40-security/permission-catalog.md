---
title: "Permission Catalog & Authorization Audit (review-module)"
module: review-module
doc_type: reference
status: stable
owner: "@team-review"
last_reviewed: 2026-11-24
source_of_truth:
  - src/modules/review/controller/review.controller.ts
  - src/modules/review/controller/review-media.controller.ts
  - src/modules/review/controller/comment.controller.ts
  - src/modules/review/controller/admin.review.controller.ts
  - src/modules/review/service/review.service.ts
  - src/modules/review/service/comment.service.ts
  - src/modules/auth/jwt-auth.guard.ts
  - src/modules/auth/session/auth-claims.service.ts
  - src/core/guards/permissions.guard.ts
  - src/core/guards/require-permissions.decorator.ts
  - src/core/auth/portal-policy.ts
  - scripts/seed/seed-user.ts
---

# Permission Catalog & Authorization Audit

Dokumen ini merupakan referensi otoritatif untuk mekanisme autentikasi (AuthN), otorisasi (AuthZ), dan audit celah kontrol akses pada seluruh **18 HTTP endpoint** yang dikelola oleh `review-module` di `larisin-monolith`.

> [!WARNING] Implementation Note
> Saat dokumen ini disusun, **`review-module` belum menggunakan `PermissionsGuard` maupun `@RequirePermissions()`** pada satu pun controller-nya, dan terdapat **0 permission `review:*`** yang terdaftar di `scripts/seed/seed-user.ts`. Seluruh perlindungan saat ini hanya mengandalkan `JwtAuthGuard`, pengecekan kepemilikan manual (`userId`), serta pengecekan `req.user.primaryRole` / `req.user.role` secara inline yang mengandung **3 bug P0**.

---

## Ringkasan Model Autentikasi & JWT Claims

Seluruh endpoint terproteksi di `review-module` menggunakan `JwtAuthGuard` (`src/modules/auth/jwt-auth.guard.ts`). Guard ini membaca Access Token dari header `Authorization: Bearer <token>` atau HttpOnly cookie sesuai aplikasi klien (`b2c`, `seller`, `admin`), memverifikasi signature dan `aud`, lalu menempelkan objek `req.user` dengan struktur `SessionClaims` (`src/modules/auth/session/auth-claims.service.ts`):

```typescript
interface RequestUserFromJwt {
  sub: string;                                  // ID pengguna (UUID/CUID)
  id: string;                                   // Alias dari sub (diisi oleh JwtAuthGuard:64)
  userId: string;                               // Alias dari sub (diisi oleh JwtAuthGuard:64)
  email: string;
  primaryRole: string;                          // 'SUPER_ADMIN' | 'ADMIN' | 'CS' | 'STAFF_PROMO' | 'VENDOR_OWNER' | 'VENDOR_STAFF' | 'CUSTOMER'
  global_permissions: string[];                 // Daftar permission global (kosong untuk Customer & Vendor)
  tenant_permissions: Record<string, string[]>; // Map shopId -> permission toko (kosong untuk Admin/Staff Platform)
  typ?: 'access';
  aud?: string;
  // CATATAN: Properti `role` TIDAK ADA pada SessionClaims JWT!
}
```

> [!IMPORTANT]
> Perhatikan bahwa `AuthClaimsService.buildFromUser()` **tidak pernah mengisi properti `req.user.role`**. Field peran yang sah pada token JWT adalah `req.user.primaryRole`. Setiap kode yang membaca `req.user.role` akan selalu mendapatkan `undefined`.

---

## Matriks Proteksi Seluruh 18 HTTP Endpoint

Semua endpoint berada di bawah global prefix `/api/v1` (`src/main.ts:36`) dan melewati `ApiRateLimitGuard` global (`src/app.module.ts:47-50`).

### 1. ReviewController (`/api/v1/reviews` — 8 Endpoint)

Sumber: `src/modules/review/controller/review.controller.ts`

| # | Method | Path | Guard Aktif | Kontrol Akses Aktual (As-Is) | Rate Limit Tier | Status Audit |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| 1 | `GET` | `/api/v1/reviews/eligibilities` | `JwtAuthGuard` | Scope ketat ke `req.user.userId` (hanya melihat hak ulas milik sendiri) | `public_read` (240/60s) | Aman (Owner-scoped) |
| 2 | `GET` | `/api/v1/reviews/eligibility` | `JwtAuthGuard` | Alias dari endpoint #1; scope ketat ke `req.user.userId` | `public_read` (240/60s) | Aman (Owner-scoped) |
| 3 | `POST` | `/api/v1/reviews` | `JwtAuthGuard` | Verifikasi `eligibility.userId === userId` + Verified-Purchase via `ORDER_CONTRACT` | `mutation` (90/60s) | Celah validasi DTO (P0-06) |
| 4 | `PATCH` | `/api/v1/reviews/:id` | `JwtAuthGuard` | Verifikasi `review.userId === userId`, jendela 30 hari, kuota `editCount < 1` | `mutation` (90/60s) | TOCTOU race condition (P1-03) |
| 5 | `POST` | `/api/v1/reviews/:id/vote` | `JwtAuthGuard` | Semua user terautentikasi (unik per `[reviewId, userId]`); belum cegah self-vote | `mutation` (90/60s) | Cek eksistensi/self-vote (P3-02) |
| 6 | `GET` | `/api/v1/reviews/:id` | `JwtAuthGuard` | Semua user terautentikasi dapat membaca ulasan apa pun berdasarkan `id` | `public_read` (240/60s) | Bocor PII anonim & status `HIDDEN` (P1-01) |
| 7 | `GET` | `/api/v1/reviews` | Publik (Tanpa Guard) | Hanya status `PUBLISHED`; `userId` disamarkan menjadi `'***'` jika `isAnonymous` | `public_read` (240/60s) | Tanpa batas `limit` + N+1 (P1-04) |
| 8 | `GET` | `/api/v1/reviews/product/:productId` | Publik (Tanpa Guard) | Sama dengan endpoint #7 (via path param `productId`) | `public_read` (240/60s) | Tanpa batas `limit` + N+1 (P1-04) |

### 2. ReviewMediaController (`/api/v1/reviews/:reviewId/media` — 6 Endpoint)

Sumber: `src/modules/review/controller/review-media.controller.ts`

| # | Method | Path | Guard Aktif | Kontrol Akses Aktual (As-Is) | Rate Limit Tier | Status Audit |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| 9 | `POST` | `/api/v1/reviews/:reviewId/media/photo` | `JwtAuthGuard` | Cek `review.userId === req.user.userId` | `mutation` (90/60s) | Celah SVG XSS (P0-05) & tanpa `MediaUploadRateLimiter` (P1-02) |
| 10 | `POST` | `/api/v1/reviews/:reviewId/media/video/initiate` | `JwtAuthGuard` | Cek `review.userId === req.user.userId` | `mutation` (90/60s) | Tanpa `MediaUploadRateLimiter` & batas ukuran (P1-02) |
| 11 | `POST` | `/api/v1/reviews/:reviewId/media/video/part` | `JwtAuthGuard` | Cek `session.userId === req.user.userId && session.reviewId === reviewId` | `mutation` (90/60s) | Tanpa `MediaUploadRateLimiter` (P1-02) |
| 12 | `POST` | `/api/v1/reviews/:reviewId/media/video/abort` | `JwtAuthGuard` | Cek `session.userId === req.user.userId && session.reviewId === reviewId` | `mutation` (90/60s) | Aman (Owner-scoped) |
| 13 | `POST` | `/api/v1/reviews/:reviewId/media/video/complete` | `JwtAuthGuard` | Cek `session.userId === req.user.userId && session.reviewId === reviewId` | `mutation` (90/60s) | Tanpa validasi DTO `parts` (P2-06) |
| 14 | `DELETE` | `/api/v1/reviews/:reviewId/media/:mediaId` | `JwtAuthGuard` | Cek `review.userId === req.user.userId` dan `editableUntil >= now` | `mutation` (90/60s) | File fisik tidak dihapus (P1-06) |

### 3. CommentController (`/api/v1/reviews/:reviewId/comments` — 2 Endpoint)

Sumber: `src/modules/review/controller/comment.controller.ts`

| # | Method | Path | Guard Aktif | Kontrol Akses Aktual (As-Is) | Rate Limit Tier | Status Audit |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| 15 | `POST` | `/api/v1/reviews/:reviewId/comments` | `JwtAuthGuard` (Class) | Semua user terautentikasi boleh berkomentar; mapping `primaryRole === 'VENDOR'` salah & tanpa cek `shopId` | `mutation` (90/60s) | **Bug P0-03** (Role Seller salah & tanpa cek kepemilikan toko) |
| 16 | `DELETE` | `/api/v1/reviews/:reviewId/comments/:commentId` | `JwtAuthGuard` (Class) | Pemilik komentar (`comment.userId === userId`) atau `role === 'ADMIN'`, tetapi mengirim `req.user.role` (`undefined`) | `mutation` (90/60s) | **Bug P0-04** (Admin terkunci dari hapus komentar) |

### 4. AdminReviewController (`/api/v1/admin/reviews` — 2 Endpoint)

Sumber: `src/modules/review/controller/admin.review.controller.ts`

| # | Method | Path | Guard Aktif | Kontrol Akses Aktual (As-Is) | Rate Limit Tier | Status Audit |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| 17 | `GET` | `/api/v1/admin/reviews` | `JwtAuthGuard` (Class) | Inline `if (req.user.primaryRole !== 'ADMIN')` → menolak `SUPER_ADMIN` | `public_read` (240/60s) | **Bug P0-01** (`SUPER_ADMIN` terkunci) |
| 18 | `PUT` | `/api/v1/admin/reviews/:id/status` | `JwtAuthGuard` (Class) | Inline `if (req.user.primaryRole !== 'ADMIN')` → menolak `SUPER_ADMIN` | `mutation` (90/60s) | **Bug P0-01** + **Bug P0-02** (Aggregate tidak dihitung ulang) |

---

## Audit Ketiadaan Permission `review:*` di `scripts/seed/seed-user.ts`

Hasil verifikasi langsung terhadap `scripts/seed/seed-user.ts` (baris 1899–1961) membuktikan bahwa saat ini terdapat **39 global permissions** (`user:*`, `role:*`, `vendor:*`, `order:*`, `payment:*`, `product:*`, `category:*`, `promotion:*`, `wallet:*`, `setting:manage`, `dashboard:read`, `blog:*`, `report:*`) dan **19 tenant permissions** (`shop:*`, `product:*`, `order:*`, `wallet:*`, `promotion:manage`, `chat:*`, `report:read`, `staff:manage`), tetapi **0 permission dengan prefix `review:`**.

> [!WARNING] Implementation Note
> Jangan pernah menambahkan `@RequirePermissions({ action: 'review:manage' })` atau `@RequirePermissions({ action: 'review:moderate' })` ke controller **sebelum** permission tersebut ditambahkan ke `scripts/seed/seed-user.ts`, dijalankan ulang ke database `larisin_users`, dan di-assign ke role terkait. Catatan: `PermissionsGuard` memang memberi bypass otomatis untuk `SUPER_ADMIN` dan `ADMIN` (`isSuperAdminRole()` di `src/core/guards/permissions.guard.ts:92-94`), tetapi staf internal lain (seperti CS/Moderator) dan staf toko (`VENDOR_STAFF`, `Admin Toko`, `Layanan Pelanggan`) akan selalu ditolak dengan `403 INSUFFICIENT_PERMISSION` jika permission belum di-seed.

---

## Analisis Mendalam 3 Bug Role-Mapping P0

```mermaid
flowchart TD
    JWT["JWT SessionClaims (AuthClaimsService)"]
    JWT -->|"primaryRole: 'SUPER_ADMIN'"| AdminCtrl["AdminReviewController (lines 33, 69)"]
    AdminCtrl -->|"Cek: primaryRole !== 'ADMIN'"| Lockout1["403 Forbidden (Semua 5 Super Admin Terkunci!)"]

    JWT -->|"primaryRole: 'VENDOR_OWNER' / 'VENDOR_STAFF'"| CommentAdd["CommentController.addComment (lines 27-32)"]
    CommentAdd -->|"Cek: primaryRole === 'VENDOR'"| WrongRole["Disimpan sebagai role = 'BUYER' (Badge Penjual Hilang!)"]

    JWT -->|"req.user.role === undefined"| CommentDel["CommentController.deleteComment (line 46)"]
    CommentDel -->|"role !== 'ADMIN' di CommentService:76"| Lockout2["400 Bad Request / ErrorCode.FORBIDDEN (Admin Gagal Hapus Komentar!)"]
```

### Bug P0-01: `SUPER_ADMIN` Terkunci dari `AdminReviewController`

- **Lokasi kode:** `src/modules/review/controller/admin.review.controller.ts` baris 33 (`getReviews`) dan baris 69 (`updateStatus`).
- **Kode aktual:**

```typescript
if (req.user.primaryRole !== 'ADMIN') {
  throw new ForbiddenAppException(
    'Akses ditolak: Hanya admin yang diizinkan',
    ErrorCode.FORBIDDEN,
    { role: req.user?.role }, // juga selalu undefined!
  );
}
```

- **Akar masalah:** Seluruh 5 akun admin platform yang di-seed di `scripts/seed/seed-user.ts:15-169` (`admin@larisin.com`, `ops.lead@larisin.com`, `finance.lead@larisin.com`, `cs.supervisor@larisin.com`, `content.lead@larisin.com`) memiliki role `SUPER_ADMIN`. Di `AuthClaimsService.ROLE_PRIORITY` (`src/modules/auth/session/auth-claims.service.ts:59-67`), `SUPER_ADMIN` berada di urutan pertama, sehingga token mereka selalu membawa `primaryRole: 'SUPER_ADMIN'`.
- **Dampak:** Tidak ada satu pun akun Super Admin di lingkungan lokal, staging, maupun produksi yang bisa membuka daftar moderasi ulasan atau menyembunyikan ulasan spam/SARA.

### Bug P0-03: Role Penjual Selalu Jatuh ke `BUYER` di `CommentController.addComment()`

- **Lokasi kode:** `src/modules/review/controller/comment.controller.ts` baris 27–32.
- **Kode aktual:**

```typescript
const role =
  req.user.primaryRole === 'VENDOR'
    ? 'SELLER'
    : req.user.primaryRole === 'ADMIN'
      ? 'ADMIN'
      : 'BUYER';
```

- **Akar masalah:**
  1. Role toko aktual pada JWT adalah `VENDOR_OWNER` atau `VENDOR_STAFF` (serta role sistem/kustom toko lainnya seperti `ADMIN_TOKO`, `LAYANAN_PELANGGAN`) — bukan string `'VENDOR'`. Akibatnya balasan dari pemilik toko selalu tersimpan dengan `role: 'BUYER'`, sehingga badge **"Balasan Penjual"** di Storefront tidak pernah muncul.
  2. `SUPER_ADMIN` juga gagal mencocokkan `primaryRole === 'ADMIN'` sehingga komentarnya dicatat sebagai `'BUYER'`.
  3. Tidak ada verifikasi apakah pengguna tersebut benar-benar memiliki akses tenant ke `review.shopId` (`req.user.tenant_permissions?.[review.shopId]`). Akibatnya, penjual dari Toko A bisa membalas ulasan Toko B tanpa verifikasi kepemilikan.

### Bug P0-04: `req.user.role` Selalu `undefined` Memblokir Admin di `CommentController.deleteComment()`

- **Lokasi kode:** `src/modules/review/controller/comment.controller.ts` baris 46 dan `src/modules/review/service/comment.service.ts` baris 76–81.
- **Kode aktual:**

```typescript
// comment.controller.ts:45-48
const userId = req.user.userId;
const role = req.user.role; // SELALU undefined!
await this.commentService.deleteComment(commentId, userId, role);

// comment.service.ts:76-81
if (comment.userId !== userId && role !== 'ADMIN') {
  throw new BadRequestAppException(
    'Unauthorized to delete this comment',
    ErrorCode.FORBIDDEN,
    { commentId, userId, role },
  );
}
```

- **Dampak:**
  1. Baik `ADMIN` maupun `SUPER_ADMIN` tidak dapat menghapus komentar melanggar milik pengguna lain karena `role` bernilai `undefined`.
  2. `CommentService` melempar `BadRequestAppException` (HTTP `400`) dengan `ErrorCode.FORBIDDEN`, padahal secara semantik HTTP seharusnya `ForbiddenAppException` (HTTP `403`).

---

## Target RBAC Taxonomy & Strict Portal Segregation

Untuk menyelaraskan `review-module` dengan arsitektur RBAC global Larisin (`src/core/guards/permissions.guard.ts` dan `src/core/auth/portal-policy.ts`), berikut taksonomi permission target yang direkomendasikan untuk didaftarkan di `scripts/seed/seed-user.ts`:

### Daftar Permission Target

| Permission | Scope (`RoleType`) | Deskripsi | Role Sistem yang Menerima | Endpoint Target |
| :--- | :--- | :--- | :--- | :--- |
| `review:read` | `GLOBAL` & `TENANT` | Membaca daftar ulasan untuk dashboard moderasi Admin (`GLOBAL`) atau Seller Center (`TENANT`) | `Super Admin`, `CS`, `Vendor Owner`, `Admin Toko`, `Layanan Pelanggan` | `GET /api/v1/admin/reviews` (`isTenantSpecific: false`), endpoint listing ulasan toko di masa depan (`isTenantSpecific: true`) |
| `review:moderate` | `GLOBAL` | Mengubah status moderasi ulasan (`PUBLISHED`/`HIDDEN`/`DELETED`) & menghapus komentar melanggar | `Super Admin`, `CS` (Moderator) | `PUT /api/v1/admin/reviews/:id/status`, `DELETE /api/v1/reviews/:reviewId/comments/:commentId` (jalur moderasi admin) |
| `review:reply` | `TENANT` | Membalas ulasan pembeli atas nama toko (`role: SELLER`) hanya untuk `review.shopId` milik tenant sendiri | `Vendor Owner`, `Admin Toko`, `Layanan Pelanggan` | `POST /api/v1/reviews/:reviewId/comments` (saat bertindak sebagai Penjual) |

### Penegakan Strict Portal Segregation

Berdasarkan `src/core/auth/portal-policy.ts` (Shopee 2026 Compliance Standard):

1. **Portal Admin (`isPlatformAdminOrStaff(primaryRole, global_permissions) === true`):**
   - `SUPER_ADMIN`, `ADMIN`, `CS`, `MARKETING`, `STAFF_PROMO` beroperasi **eksklusif di Admin Panel** (`GET /api/v1/admin/reviews`, `PUT /api/v1/admin/reviews/:id/status`, moderasi komentar).
   - `PermissionsGuard` secara otomatis memblokir akun Admin/Staf Platform jika mengakses route bertanda `{ isTenantSpecific: true }` (`src/core/guards/permissions.guard.ts:73-75`).
   - `AuthClaimsService` secara eksplisit mengosongkan `tenant_permissions` untuk seluruh Admin/Staf Platform (`src/modules/auth/session/auth-claims.service.ts:165-170`).
2. **Portal Seller (`tenant_permissions[shopId]`):**
   - `VENDOR_OWNER`, `VENDOR_STAFF`, `Admin Toko`, dan `Layanan Pelanggan` **tidak pernah boleh** mengakses `/api/v1/admin/reviews/*`.
   - Saat membalas ulasan sebagai Penjual (`role: 'SELLER'`), sistem wajib mencocokkan `review.shopId` dengan kunci yang ada di `req.user.tenant_permissions` dan memastikan izin `review:reply` (atau fallback `chat:reply` sebelum migrasi permission selesai) tersedia pada tenant `review.shopId` tersebut.
3. **Portal Storefront B2C (`CUSTOMER`):**
   - Tidak membutuhkan permission RBAC khusus untuk membuat/mengedit ulasan atau mengunggah media; otorisasi ditegakkan melalui **Resource Ownership** (`eligibility.userId === req.user.userId` dan `review.userId === req.user.userId`) serta **Verified-Purchase Contract** ke `ORDER_CONTRACT`.

Lihat resep kode lengkap perbaikan guard dan controller pada [Panduan Memproteksi Endpoint Review](../50-guides/protecting-a-review-endpoint.md).

---

## Dokumen Terkait

- [Security Controls & Backlog P0–P3](./security-controls.md)
- [Data Privacy (UU PDP) & Operations Runbooks](./data-privacy-and-operations.md)
- [Panduan Memproteksi Endpoint Review](../50-guides/protecting-a-review-endpoint.md)
- [API Reference: Comments & Admin Moderation](../30-api-reference/comments-and-admin-moderation.md)
- [Audit Sejarah RBAC & Keamanan Review](../99-history/2026-review-security-and-rbac-gap-audit.md)
