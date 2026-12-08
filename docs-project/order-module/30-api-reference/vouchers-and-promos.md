---
title: "API Reference — Vouchers & Promos"
module: order-module
doc_type: api-reference
status: active
owner: backend-order-team
last_reviewed: 2026-12-08
source_of_truth:
  - src/modules/order/controller/admin.voucher.controller.ts
  - src/modules/order/controller/voucher.controller.ts
  - src/modules/order/dto/voucher.dto.ts
  - src/modules/order/service/voucher.service.ts
  - src/modules/order/presenter/voucher.presenter.ts
  - src/core/exceptions/error-codes.ts
---

# API Reference — Vouchers & Promos

Dokumen ini mendokumentasikan seluruh endpoint resmi untuk manajemen voucher platform (`AdminVoucherController`) dan katalog/dompet voucher pembeli (`VoucherController`). Seluruh rute legacy ber-prefix ganda `/api/v1/api/*` dan `OptionalJwtAuthGuard` yang rentan IDOR telah dihapus.

Seluruh voucher platform di Larisin mengikuti kebijakan **100% Platform-Funded Subsidy**: potongan diskon mengurangi `BuyerPaid` pembeli, tetapi **tidak** mengurangi `NetPayout` penjual.

---

## 1. Peta Endpoint Kanonik

### A. Admin Voucher Endpoints (`AdminVoucherController` — `/api/v1/admin/vouchers`)

Semua endpoint di bawah ini diproteksi `JwtAuthGuard` + `PermissionsGuard` dengan **`isGlobalOnly: true`** (memblokir tegas akun Vendor/Tenant yang hanya memiliki `promotion:manage` di tokonya).

| Method | Path | Permission | Rate Limit Tier | Fungsi |
| --- | --- | --- | --- | --- |
| `GET` | `/api/v1/admin/vouchers` | `promotion:read` (`isGlobalOnly: true`) | `public_read` (240/m) | Daftar voucher berpaginasi + `summary` agregasi SQL *single-pass* |
| `GET` | `/api/v1/admin/vouchers/:id` | `promotion:read` (`isGlobalOnly: true`) | `public_read` (240/m) | Detail lengkap 1 voucher (`PresentedVoucher` audience `ADMIN`) |
| `POST` | `/api/v1/admin/vouchers` | `promotion:manage` (`isGlobalOnly: true`) | `transactional_write` (30/m) | Terbitkan voucher baru (`FIXED_AMOUNT` / `PERCENTAGE`, `PUBLIC` / `PRIVATE`, `ALL_PRODUCTS` / `CATEGORY`) |
| `PUT` | `/api/v1/admin/vouchers/:id` | `promotion:manage` (`isGlobalOnly: true`) | `transactional_write` (30/m) | Ubah ketentuan voucher (dilindungi `SELECT ... FOR UPDATE`; field inti hanya dikunci jika `claimedCount > 0 \|\| usedCount > 0` atau status `ENDED`/`EXPIRED`) |
| `PATCH` | `/api/v1/admin/vouchers/:id/status` | `promotion:manage` (`isGlobalOnly: true`) | `transactional_write` (30/m) | Jeda (`isActive: false`) atau aktifkan kembali (`isActive: true`) |
| `POST` | `/api/v1/admin/vouchers/:id/end` | `promotion:manage` (`isGlobalOnly: true`) | `transactional_write` (30/m) | Akhiri kampanye permanen (`endedAt = NOW()`, arsip *read-only*) |
| `DELETE` | `/api/v1/admin/vouchers/:id` | `promotion:manage` (`isGlobalOnly: true`) | `transactional_write` (30/m) | *Soft-delete* voucher (hanya diizinkan bila `claimedCount === 0 && usedCount === 0`) |

### B. Buyer & Public Voucher Endpoints (`VoucherController` — `/api/v1/vouchers`)

> **Jaminan Urutan Rute**: `GET /vouchers/my` dideklarasikan **sebelum** `GET /vouchers/:id` sehingga aman lintas adapter HTTP (Fastify & Express).

| Method | Path | Auth Guard | Rate Limit Tier | Fungsi |
| --- | --- | --- | --- | --- |
| `GET` | `/api/v1/vouchers` | Publik | `public_read` (240/m) | Katalog voucher `PUBLIC` (dipakai B2C `/promo`, beranda, & B2B Vendor Tab 2) |
| `GET` | `/api/v1/vouchers/my` | **`JwtAuthGuard` wajib** | `public_read` (240/m) | Dompet voucher akun login (`userId` eksklusif dari `req.user.id`, anti-IDOR) |
| `GET` | `/api/v1/vouchers/:id` | Publik | `public_read` (240/m) | Detail 1 voucher `PUBLIC` (`PRIVATE` mengembalikan `404` untuk anti-enumerasi) |
| `POST` | `/api/v1/vouchers/claim-by-code` | **`JwtAuthGuard` wajib** | `transactional_write` (30/m) | Klaim voucher `PUBLIC` atau `PRIVATE` via kode (idempoten, `alreadyClaimed`) |
| `POST` | `/api/v1/vouchers/:id/claim` | **`JwtAuthGuard` wajib** | `transactional_write` (30/m) | Klaim voucher `PUBLIC` via ID (atomik `SELECT ... FOR UPDATE`) |
| `POST` | `/api/v1/vouchers/validate` | `OptionalJwtAuthGuard` | `@RateLimitTier('mutation')` (90/m) | Pra-validasi keranjang *Zero-Trust* (harga & `categoryId` ditimpa dari DB Product Catalog; `PRIVATE` ditolak `404` bila anonim/belum diklaim) |

---

## 2. Kontrak Detail Endpoint Utama

### 2.1 `GET /api/v1/admin/vouchers`

Query parameters (`AdminVoucherQueryDto`):
- `page` (default `1`), `limit` (default `10`, maks `100`)
- `search` (pencarian `code`, `name`, `description`)
- `status`: `'all' | 'active' | 'upcoming' | 'paused' | 'exhausted' | 'expired' | 'ended'`
- `discountType`: `'FIXED_AMOUNT' | 'PERCENTAGE'`
- `visibility`: `'PUBLIC' | 'PRIVATE'`
- `scopeType`: `'ALL_PRODUCTS' | 'CATEGORY'`
- `sortBy`: `'createdAt' | 'code' | 'discountAmount' | 'minPurchase' | 'quota' | 'claimedCount' | 'usedCount' | 'startsAt' | 'expiresAt'`
- `sortOrder`: `'asc' | 'desc'`

Response `200 OK` menyertakan top-level `summary` (diteruskan otomatis oleh `ResponseInterceptor`):

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": [
    {
      "id": "voucher-flash-15pct",
      "name": "Flash Sale Diskon 15%",
      "code": "FLASH15PCT",
      "description": "Berlaku untuk seluruh produk pilihan selama periode Flash Sale.",
      "termsSummary": "Diskon 15% s/d Rp 75.000 · Min. belanja Rp 300.000",
      "discountHeadline": "Diskon 15%",
      "discountSubHeadline": "Maks. Rp 75.000",
      "discountType": "PERCENTAGE",
      "discountAmount": 0,
      "discountPercent": 15,
      "maxDiscountAmount": 75000,
      "minPurchase": 300000,
      "minPurchaseBasis": "ELIGIBLE_ITEMS",
      "visibility": "PUBLIC",
      "scopeType": "ALL_PRODUCTS",
      "targetCategoryIds": [],
      "resolvedCategoryIds": [],
      "targetCategories": [],
      "quota": 300,
      "claimQuota": null,
      "claimedCount": 12,
      "usedCount": 4,
      "remainingQuota": 296,
      "remainingClaimQuota": null,
      "usagePercent": 1,
      "isClaimFull": false,
      "redemptionRate": 33.3,
      "maxUsagePerUser": 1,
      "isActive": true,
      "lifecycleStatus": "ACTIVE",
      "isCoreFieldsLocked": true,
      "canDelete": false,
      "maxSubsidyExposure": 22500000,
      "startsAt": "2026-12-01T00:00:00.000Z",
      "expiresAt": "2027-01-01T16:59:00.000Z",
      "endedAt": null
    }
  ],
  "summary": {
    "statusCounts": {
      "all": 7,
      "active": 7,
      "upcoming": 0,
      "paused": 0,
      "exhausted": 0,
      "expired": 0,
      "ended": 0
    },
    "publicCount": 6,
    "privateCount": 1,
    "totalQuota": 2500,
    "totalClaimed": 48,
    "totalUsed": 10,
    "activeMaxSubsidyExposure": 125000000
  },
  "meta": { "total": 7, "page": 1, "limit": 10, "totalPages": 1 }
}
```

### 2.2 `POST /api/v1/admin/vouchers` (`CreateVoucherDto`)

| Field | Tipe | Wajib | Aturan Validasi |
| --- | --- | --- | --- |
| `code` | `string` | Ya | 4–32 karakter, `/^[A-Za-z0-9_-]+$/`, otomatis uppercase & unik |
| `name` | `string` | Ya | 3–80 karakter |
| `description` | `string` | Opsional | Catatan tambahan opsional (maks. 300 karakter, default `""`). Baris utama promo di-generate otomatis oleh server di `termsSummary`. |
| `discountType` | `'FIXED_AMOUNT' \| 'PERCENTAGE'` | Ya | Default `'FIXED_AMOUNT'` |
| `discountAmount` | `number` | Kondisional | Wajib `>= 1000` jika `FIXED_AMOUNT` |
| `discountPercent` | `number` | Kondisional | Wajib integer `1..90` jika `PERCENTAGE` |
| `maxDiscountAmount` | `number` | Kondisional | Wajib `>= 1000` jika `PERCENTAGE` |
| `minPurchase` | `number` | Ya | `>= 0` |
| `minPurchaseBasis` | `'ELIGIBLE_ITEMS' \| 'CART_TOTAL'` | Opsional | Default `'ELIGIBLE_ITEMS'`; relevan bila `scopeType = 'CATEGORY'` |
| `quota` | `number` | Ya | **Kuota Pakai (Redeem)** — integer `1..1000000` (dasar `EXHAUSTED` & `maxSubsidyExposure`) |
| `claimQuota` | `number \| null` | Opsional | **Batas Klaim** — `null` = Unlimited (default ala Shopee), atau integer `>= quota` |
| `maxUsagePerUser` | `number` | Opsional | Integer `1` (dikunci `@Max(1)` konsisten dengan `@@unique([userId, voucherId])`) |
| `visibility` | `'PUBLIC' \| 'PRIVATE'` | Opsional | Default `'PUBLIC'` |
| `scopeType` | `'ALL_PRODUCTS' \| 'CATEGORY'` | Opsional | Default `'ALL_PRODUCTS'` |
| `targetCategoryIds` | `string[]` | Kondisional | Wajib minimal 1 ID kategori valid jika `scopeType = 'CATEGORY'` |
| `startsAt` / `expiresAt` | ISO-8601 | Ya | `expiresAt - startsAt >= 1 menit`, `expiresAt > now` |
| `isActive` | `boolean` | Opsional | Default `true` |

### 2.3 `POST /api/v1/vouchers/claim-by-code` (`ClaimVoucherByCodeDto`)

- Request: `{ "code": "VIPEXTRA50K" }`
- Response `201 Created`:

```json
{
  "success": true,
  "statusCode": 201,
  "data": {
    "alreadyClaimed": false,
    "voucher": { "id": "voucher-vip-extra-50k", "code": "VIPEXTRA50K", "visibility": "PRIVATE", "...": "..." },
    "message": "Voucher VIPEXTRA50K berhasil diklaim. Gunakan saat checkout!"
  }
}
```

- Jika pembeli sudah pernah mengklaim kode tersebut dan belum terpakai (`isUsed === false`), endpoint mengembalikan `alreadyClaimed: true` secara **idempoten** tanpa melempar error agar B2C langsung dapat memasangnya di checkout.

### 2.4 `POST /api/v1/vouchers/validate` (`ValidateVoucherDto`)

- Request: `{ "voucherId": "...", "items": [{ "productId": "...", "quantity": 2 }] }` (atau `{ "code": "..." }`).
- Harga & `categoryId` dari klien **diabaikan** dan diganti data otoritatif dari `PRODUCT_CONTRACT.getProductsBatch()`.
- Response `200 OK`: `{ isEligible, discountAmount, categoryDisplayName, qualifyingSubtotal, shortfallAmount, minPurchaseBasis, termsSummary, message, isUsed?, errorCode? }`.

---

## 3. Katalog 19 Canonical Error Codes (`ErrorCode`)

| `error.code` | HTTP Status | Makna |
| --- | --- | --- |
| `VOUCHER_NOT_FOUND` | `404` | Voucher tidak ditemukan, sudah dihapus, atau `PRIVATE` diakses anonim |
| `VOUCHER_CODE_DUPLICATE` | `409` | Kode voucher sudah terdaftar |
| `VOUCHER_INVALID_SCHEDULE` | `400` | `expiresAt <= startsAt` (< 1 menit) atau di masa lalu |
| `VOUCHER_INVALID_DISCOUNT_CONFIG` | `400` | Nominal < 1.000, persen di luar 1–90%, atau `maxDiscountAmount` kosong |
| `VOUCHER_INVALID_CATEGORIES` | `400` | `targetCategoryIds` kosong atau mengandung ID kategori tidak valid |
| `VOUCHER_FIELD_LOCKED` | `409` | Mencoba mengubah ketentuan inti pada voucher yang sudah diklaim/dipakai (`claimedCount > 0 \|\| usedCount > 0`) atau berstatus `ENDED`/`EXPIRED` |
| `VOUCHER_QUOTA_BELOW_CLAIMED` | `400` | `claimQuota` baru lebih kecil dari `claimedCount` saat ini |
| `VOUCHER_QUOTA_BELOW_USED` | `400` | `quota` (kuota pakai) baru lebih kecil dari `usedCount` (atau diturunkan saat sudah ada klaim) |
| `VOUCHER_CLAIM_QUOTA_BELOW_REDEEM` | `400` | `claimQuota` yang diisi lebih kecil dari `quota` (kuota pakai) |
| `VOUCHER_CLAIM_QUOTA_EXHAUSTED` | `409` | Batas klaim opsional (`claimQuota`) sudah penuh meski kuota pakai masih ada |
| `VOUCHER_CANNOT_DELETE_CLAIMED` | `409` | Mencoba menghapus voucher yang sudah pernah diklaim/terpakai |
| `VOUCHER_ALREADY_ENDED` | `409` | Voucher sudah diakhiri permanen (*read-only*) |
| `VOUCHER_INACTIVE` | `400` | Voucher sedang dijeda admin (`PAUSED`) |
| `VOUCHER_NOT_STARTED` | `400` | Waktu sekarang belum mencapai `startsAt` (`UPCOMING`) |
| `VOUCHER_EXPIRED` | `400` | Masa berlaku sudah lewat (`EXPIRED`) |
| `VOUCHER_QUOTA_EXHAUSTED` | `400` / `409` | **Kuota pakai (redeem)** habis (`usedCount >= quota`, `EXHAUSTED`) saat klaim, validasi, atau checkout atomik |
| `VOUCHER_ALREADY_CLAIMED` | `409` | Pembeli sudah mengklaim voucher ini pada `POST /:id/claim` |
| `VOUCHER_ALREADY_USED` | `400` / `409` | Voucher sudah dipakai pada pesanan sebelumnya |
| `VOUCHER_NOT_ELIGIBLE` | `400` | Keranjang tidak memenuhi syarat kategori atau minimum belanja |
